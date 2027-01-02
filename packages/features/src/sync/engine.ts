import { randomUUID } from 'node:crypto'
import { appendFile, chmod, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { hostname, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { InputError } from '@loamium/server/src/errors'
import type { Context } from 'cordis'
import { picksOf, settle } from './conflicts'
import type { SyncCode, SyncConfigRequest, SyncConflict, SyncPick, SyncProblem, SyncResult, SyncStatus } from './contract'
import { git, GitMissingError, redact, TIMED_OUT, type GitResult } from './git'

/**
 * vault を git の同期先とそろえる (task #37 / ADR-0032)。
 *
 * 守っていること:
 * - **vault 自身がリポジトリのときだけ動く。** 親のフォルダがリポジトリでも、そちらには触らない
 * - **`.loamium/` は送らない・受け取らない。** API キーやエージェントの権限、会話が入っている
 * - **取り込めると分かってから vault を変える。** rebase は一時フォルダで済ませ、できあがりだけを
 *   一度に反映する。ぶつかったときは、手元のノートには何もしない
 * - 履歴は消さない (force push もしない)
 */

const TOKEN_ENV = 'LOAMIUM_SYNC_TOKEN'
const TOKEN_FILE = 'sync-credentials.json'
const STATE_FILE = 'sync.json'
const AUTO_FILE = 'sync-auto.json'
/** 送る直前に、ほかの端末が先に送っていることがある */
const PUSH_TRIES = 3
const NO_HOOKS = ['-c', 'core.hooksPath=/dev/null']

class SyncError extends Error {
  override readonly name = 'SyncError'
  constructor(readonly code: SyncCode, message: string, readonly detail = '', readonly conflicts: string[] = []) { super(message) }
}

const problemOf = (error: unknown): SyncProblem => {
  if (error instanceof SyncError) {
    return { code: error.code, message: error.message, ...(error.detail === '' ? {} : { detail: error.detail }) }
  }
  if (error instanceof GitMissingError) return { code: 'no_git', message: 'git が見つかりません。サーバーを動かしているマシンに git を入れてください' }
  return { code: 'failed', message: '同期できませんでした', detail: redact(error instanceof Error ? error.message : String(error)) }
}

const split0 = (text: string): string[] => text.split('\0').filter((item) => item !== '')
const isPrivate = (path: string): boolean => path.split('/')[0]?.toLowerCase() === '.loamium'

/** 使えない同期先なら理由を返す */
export function remoteProblem(url: string): string | null {
  if (url === '') return '同期先の URL を入れてください'
  // `-` で始まると git のオプションに、`名前::` で始まると外部コマンドになる
  if (/[\s\p{Cc}]/u.test(url) || url.startsWith('-') || /^[\w+.-]+::/.test(url)) return '同期先の URL の書き方が違います'
  if (/^\w+:\/\/[^/@]*:[^/@]*@/.test(url)) return 'URL にパスワードやトークンを書かないでください。トークンは専用の欄に入れます'
  const known = /^(https?|ssh|git|file):\/\/./.test(url) || /^[^/\\:]+:.+/.test(url) || /^([/~]|[A-Za-z]:[\\/])/.test(url)
  return known ? null : 'https:// か git@ で始まる URL を入れてください'
}

/** 届かなかった・断られた理由を、git の文から見分ける */
function networkError({ code, stderr }: GitResult): SyncError {
  const detail = redact(stderr.trim())
  const has = (pattern: RegExp): boolean => pattern.test(stderr)
  if (code !== TIMED_OUT && has(/authentication failed|permission denied|could not read (username|password)|terminal prompts disabled|host key verification failed|error: 40[13]|access denied/i)) {
    return new SyncError('auth', '同期先に入れませんでした。アクセストークンを設定するか、サーバーを動かしているマシンで git push が通るようにしてください', detail)
  }
  if (has(/repository .*not found|does not appear to be a git repository|does not exist/i)) {
    return new SyncError('not_found', '同期先のリポジトリが見つかりません。URL と、見る権限があるかを確かめてください', detail)
  }
  if (code === TIMED_OUT || has(/could not resolve|unable to access|failed to connect|connection (refused|timed out|reset|closed)|network is unreachable|no route to host|operation timed out/i)) {
    return new SyncError('offline', '同期先につながりません。変更は手元に記録してあるので、つながるときにもう一度同期してください', detail)
  }
  return new SyncError('failed', '同期先とやり取りできませんでした', detail)
}

interface Repo { branch: string; remoteUrl: string; upstream: string }

export class Sync {
  private running: Promise<SyncResult> | null = null
  private autoOn: boolean | null = null
  /** 最後の同期の結果 */
  last: SyncResult | null = null
  /** 最後の同期が終わった時刻 (ミリ秒)。起動してからまだなら 0 */
  lastRunAt = 0

  constructor(private ctx: Context) {}

  get isRunning(): boolean { return this.running !== null }
  private get root(): string { return this.ctx.vault.config.root }
  private get home(): string { return join(this.root, '.loamium') }

  private async git(args: readonly string[], options: { cwd?: string; env?: Record<string, string> } = {}): Promise<GitResult> {
    const root = await realpath(this.root)
    return git(args, {
      cwd: options.cwd ?? root,
      // vault がリポジトリでないとき、親のリポジトリを見つけてしまわないようにする
      env: { GIT_CEILING_DIRECTORIES: dirname(root), ...options.env },
    })
  }

  /** 成功するはずのもの。だめなら投げる */
  private async must(args: readonly string[], options: { cwd?: string; env?: Record<string, string> } = {}): Promise<string> {
    const result = await this.git(args, options)
    if (result.code !== 0) throw new SyncError('failed', '同期できませんでした', redact(result.stderr.trim() || `git ${args[0] ?? ''}: ${String(result.code)}`))
    return result.stdout
  }

  private async commitOf(name: string): Promise<string | null> {
    const { code, stdout } = await this.git(['rev-parse', '--verify', '--quiet', `${name}^{commit}`])
    return code === 0 ? stdout.trim() : null
  }

  // ---------------------------------------------------------------- 準備ができているか

  private async assertRepo(): Promise<void> {
    const { code, stdout, stderr } = await this.git(['rev-parse', '--show-toplevel'])
    if (/dubious ownership/.test(stderr)) {
      throw new SyncError('no_repo', 'vault のフォルダの持ち主が違うため、git が使わせてくれません', redact(stderr.trim()))
    }
    if (code !== 0 || await realpath(resolve(stdout.trim())) !== await realpath(this.root)) {
      throw new SyncError('no_repo', 'vault が git のリポジトリになっていません。vault のフォルダで git init を実行してください')
    }
  }

  private async remoteUrl(): Promise<string> {
    return (await this.git(['config', '--get', 'remote.origin.url'])).stdout.trim()
  }

  private async branch(): Promise<string> {
    return (await this.git(['symbolic-ref', '--quiet', '--short', 'HEAD'])).stdout.trim()
  }

  private async repo(): Promise<Repo> {
    await this.assertRepo()
    const [remoteUrl, branch] = await Promise.all([this.remoteUrl(), this.branch()])
    if (remoteUrl === '') throw new SyncError('no_remote', '同期先が決まっていません。同期先の URL を設定してください')
    if (branch === '') throw new SyncError('no_branch', 'git がどのブランチにもいません。git switch でブランチに戻してください')
    for (const name of ['rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD']) {
      const path = (await this.must(['rev-parse', '--git-path', name])).trim()
      if (await stat(resolve(this.root, path)).then(() => true, () => false)) {
        throw new SyncError('in_progress', 'git の操作 (merge や rebase) が途中です。終わらせるか取り消してから、同期してください')
      }
    }
    return { branch, remoteUrl, upstream: `refs/remotes/origin/${branch}` }
  }

  async status(): Promise<SyncStatus> {
    const token = await this.token()
    const status: SyncStatus = {
      ready: false, remoteUrl: '', branch: '', hasToken: token !== '', tokenFromEnv: (process.env[TOKEN_ENV] ?? '') !== '',
      auto: await this.auto(), running: this.isRunning, changed: 0, unsent: 0, lastSyncAt: await this.lastSyncAt(), last: this.last,
    }
    try {
      await this.assertRepo()
      status.remoteUrl = redact(await this.remoteUrl())
      status.branch = await this.branch()
      status.changed = await this.changed()
      status.unsent = await this.unsent(`refs/remotes/origin/${status.branch}`)
      await this.repo()
      status.ready = true
    } catch (error: unknown) {
      status.problem = problemOf(error)
    }
    return status
  }

  /** まだ送っていないものがあるか。通信はしない */
  async hasUnsent(): Promise<boolean> {
    const { upstream } = await this.repo()
    return await this.changed() > 0 || await this.unsent(upstream) > 0
  }

  private async changed(): Promise<number> {
    // 見るだけなので index を書き直さない (同期の途中とぶつかる)
    const text = await this.must(['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all'], { env: { GIT_OPTIONAL_LOCKS: '0' } })
    return split0(text).filter((line) => !isPrivate(line.slice(3))).length
  }

  private async unsent(upstream: string): Promise<number> {
    if (await this.commitOf('HEAD') === null) return 0
    const known = await this.commitOf(upstream) !== null
    return Number(await this.must(['rev-list', '--count', 'HEAD', ...(known ? [`^${upstream}`] : [])]))
  }

  // ---------------------------------------------------------------- 同期

  /** 同時に頼まれたら、走っているものの結果を一緒に待つ */
  async now(): Promise<SyncResult> {
    await this.ctx.vault.assertMode('sync', '', 'change')
    this.running ??= this.run().finally(() => { this.running = null })
    return this.running
  }

  /** 選んだとおりに直して同期する (task #82) */
  async resolve(raw: unknown): Promise<SyncResult> {
    await this.ctx.vault.assertMode('sync', '', 'change')
    const picks = picksOf(raw)
    // 走っているものは、この選び方を知らない
    while (this.running !== null) await this.running
    this.running = this.run(picks).finally(() => { this.running = null })
    return this.running
  }

  /** いま取り込もうとすると、ぶつかるファイル。vault は変えず、通信もしない */
  async conflicts(): Promise<SyncConflict[]> {
    const repo = await this.repo().catch(() => null)
    if (repo === null) return [] // 取り込める状態でない。理由は status と同期の結果に出る
    try {
      const { upstream } = repo
      const [mine, theirs] = [await this.commitOf('HEAD'), await this.commitOf(upstream)]
      if (mine === null || theirs === null) return []
      return await this.scratch(mine, async (dir) => (await this.merge(dir, theirs, [])).left)
    } catch (error: unknown) {
      const { code, message } = problemOf(error)
      throw new InputError(code, message)
    }
  }

  private async run(picks: readonly SyncPick[] = []): Promise<SyncResult> {
    const result: SyncResult = { ok: false, committed: false, pulled: [], pushed: false, conflicts: [] }
    try {
      await this.steps(await this.repo(), result, picks)
      result.ok = true
      await this.writeHome(STATE_FILE, { lastSyncAt: new Date().toISOString() })
    } catch (error: unknown) {
      result.problem = problemOf(error)
      if (error instanceof SyncError) result.conflicts = error.conflicts
    }
    // git は vault のサービスを通らずにファイルを変えるので、したことをここで残す (ADR-0032)
    // 自動の同期は何度も来るので、何もせず、前と同じ結果だったものは書かない
    const idle = !result.committed && !result.pushed && result.pulled.length === 0
    if (!idle || this.last === null || result.problem?.code !== this.last.problem?.code) {
      await this.ctx.vault.audit('sync', '', {
        committed: result.committed, pulled: result.pulled.length, pushed: result.pushed,
        ...(picks.length === 0 ? {} : { picked: picks.map(({ path }) => path) }),
        ...(result.problem === undefined ? {} : { failed: result.problem.code }),
      })
    }
    this.last = result
    this.lastRunAt = Date.now()
    return result
  }

  private async steps(repo: Repo, result: SyncResult, picks: readonly SyncPick[]): Promise<void> {
    await this.ignorePrivate()
    const auth = await this.authEnv(repo.remoteUrl)
    for (let tries = 1; ; tries += 1) {
      // つながらなくても、手元の記録はしておく
      const fetched = await this.fetch(repo, auth).then(() => null, (error: unknown) => error)
      // ここから反映まで、Loamium からの書き込みを待たせる (途中の状態を記録しない・上書きしない)
      await this.ctx.vault.exclusive(async () => {
        if (await this.commit()) result.committed = true
        if (fetched !== null) throw fetched
        const changes = await this.integrate(repo.upstream, picks)
        for (const { path, op } of changes) {
          if (!result.pulled.includes(path)) result.pulled.push(path)
          if (!path.split('/').some((name) => name.startsWith('.'))) this.ctx.emit('vault/change', path, op)
        }
      })
      if (await this.unsent(repo.upstream) === 0) return
      const sent = await this.git(['push', '--quiet', 'origin', `HEAD:refs/heads/${repo.branch}`], { env: auth })
      if (sent.code === 0) { result.pushed = true; return }
      const behind = /non-fast-forward|fetch first|cannot lock ref/i.test(sent.stderr)
      if (behind && tries < PUSH_TRIES) continue
      if (/rejected|declined/i.test(sent.stderr)) {
        throw new SyncError('rejected', behind ? 'ほかの端末の同期と重なりました。少し待ってもう一度同期してください' : '同期先が受け取りませんでした', redact(sent.stderr.trim()))
      }
      throw networkError(sent)
    }
  }

  /** このリポジトリだけの除外に足す (ノートと一緒に送られる `.gitignore` は書き換えない) */
  private async ignorePrivate(): Promise<void> {
    if ((await this.git(['check-ignore', '--quiet', '--no-index', '.loamium/agent.json'])).code === 0) return
    const file = resolve(this.root, (await this.must(['rev-parse', '--git-path', 'info/exclude'])).trim())
    await this.ctx.vault.ensureDir(dirname(file))
    await appendFile(file, '\n# Loamium の設定・鍵・会話 (同期しない)\n/.loamium/\n', 'utf8')
  }

  private async fetch({ branch, upstream }: Repo, env: Record<string, string>): Promise<void> {
    const result = await this.git(['fetch', '--quiet', '--no-tags', 'origin', `+refs/heads/${branch}:${upstream}`], { env })
    if (result.code === 0) return
    // まだ何も送っていない同期先
    if (/couldn't find remote ref/i.test(result.stderr)) {
      await this.git(['update-ref', '-d', upstream])
      return
    }
    throw networkError(result)
  }

  private async commit(): Promise<boolean> {
    const head = await this.commitOf('HEAD')
    await this.must(['add', '--all'])
    // `.gitignore` で許してあると入ってしまうので外す (add で除くと、無視しているときに失敗する)
    await this.must(head === null
      ? ['rm', '-r', '--quiet', '--cached', '--ignore-unmatch', '--', ':(icase).loamium']
      : ['reset', '--quiet', '--', ':(icase).loamium'])
    if (split0(await this.must(['ls-files', '-z'])).some(isPrivate)) throw privateError('この vault の git')
    const staged = head === null
      ? (await this.must(['ls-files', '-z'])) !== ''
      : (await this.git(['diff', '--cached', '--quiet'])).code !== 0
    if (!staged) return false
    await this.must([...await this.identity(), 'commit', '--quiet', '-m', `sync: ${hostname()} ${new Date().toISOString()}`])
    return true
  }

  /** 名前が決まっていないと git は記録を断る。無いときだけ補う */
  private async identity(): Promise<string[]> {
    const { code } = await this.git(['config', '--get', 'user.email'])
    return code === 0 ? [] : ['-c', 'user.name=Loamium', '-c', 'user.email=loamium@localhost']
  }

  /** 同期先の変更を取り込む。変わったファイルを返す */
  private async integrate(upstream: string, picks: readonly SyncPick[]): Promise<{ path: string; op: 'upsert' | 'remove' }[]> {
    const theirs = await this.commitOf(upstream)
    if (theirs === null) return []
    // 受け取ると、こちらの鍵やエージェントの権限が上書きされる
    if (split0(await this.must(['ls-tree', '-z', '--name-only', theirs])).some(isPrivate)) throw privateError('同期先')
    const before = await this.commitOf('HEAD')
    if (before === null) {
      await this.must([...NO_HOOKS, 'merge', '--quiet', '--ff-only', theirs])
      return split0(await this.must(['ls-tree', '-r', '-z', '--name-only', theirs])).map((path) => ({ path, op: 'upsert' }))
    }
    const base = await this.git(['merge-base', before, theirs])
    if (base.code !== 0) {
      throw new SyncError('unrelated', '同期先に、この vault とつながりのない別の履歴があります。空のリポジトリを同期先にするか、同期先を clone したフォルダを vault にしてください')
    }
    if (base.stdout.trim() === theirs) return []
    const after = base.stdout.trim() === before ? theirs : await this.rebased(before, theirs, picks)
    // ⚠️ `--keep` は、記録していない変更のあるファイルを変えるくらいなら失敗する (`--hard` は黙って消す)
    const applied = await this.git(['reset', '--quiet', '--keep', after])
    if (applied.code !== 0) {
      throw new SyncError('failed', '取り込む間にファイルが書き換えられました。もう一度同期してください', redact(applied.stderr.trim()))
    }
    const fields = split0(await this.must(['diff', '--name-status', '--no-renames', '-z', before, after]))
    return fields.flatMap((path, index) => (index % 2 === 0 ? [] : [{ path, op: fields[index - 1] === 'D' ? 'remove' as const : 'upsert' as const }]))
  }

  /** 手元の記録と同期先を合わせたもの。**一時フォルダで作る**ので、失敗しても vault はそのまま */
  private async rebased(mine: string, theirs: string, picks: readonly SyncPick[]): Promise<string> {
    return this.scratch(mine, async (dir) => {
      const done = async (): Promise<string> => (await this.must(['rev-parse', 'HEAD'], { cwd: dir })).trim()
      // ⚠️ rebase は merge の記録を捨てるので、前に選んで直した結果が黙って消えることがある
      const resolved = await this.must(['rev-list', '--merges', '--count', `${theirs}..${mine}`])
      if (Number(resolved) === 0) {
        if ((await this.git([...NO_HOOKS, ...await this.identity(), 'rebase', '--quiet', theirs], { cwd: dir })).code === 0) return done()
        // rebase は記録を 1 つずつ積み直すので、あとの記録で直してあっても途中でぶつかる。
        // 最後の形どうしなら合うことがある (合わなければ、本当に同じ場所を変えている)
        await this.git(['rebase', '--abort'], { cwd: dir })
        await this.must(['reset', '--quiet', '--hard', mine], { cwd: dir })
      }
      const { left } = await this.merge(dir, theirs, picks)
      if (left.length > 0) {
        throw new SyncError('conflict', 'ほかの端末と同じ場所を変えていたので、取り込めませんでした。手元のノートはそのままです', '', left.map(({ path }) => path))
      }
      return done()
    })
  }

  /** 一時フォルダの中で合流する。決まらないものが残ったら、記録せずに返す */
  private async merge(dir: string, theirs: string, picks: readonly SyncPick[]): Promise<{ left: SyncConflict[] }> {
    const as = [...NO_HOOKS, ...await this.identity(), '-c', 'rerere.enabled=false']
    const merged = await this.git([...as, 'merge', '--quiet', '--no-edit', theirs], { cwd: dir })
    if (merged.code === 0) return { left: [] }
    const { found, left } = await settle((args) => this.must(args, { cwd: dir }), picks)
    if (found === 0) throw new SyncError('failed', '同期先の変更を取り込めませんでした', redact(merged.stderr.trim()))
    if (left.length === 0) await this.must([...as, 'commit', '--quiet', '-m', `sync: merge ${hostname()} ${new Date().toISOString()}`], { cwd: dir })
    return { left }
  }

  /** `at` の中身を一時フォルダに広げて使い、終わったら消す */
  private async scratch<T>(at: string, work: (dir: string) => Promise<T>): Promise<T> {
    const dir = await mkdtemp(join(tmpdir(), 'loamium-sync-'))
    try {
      await this.must(['worktree', 'prune'])
      await this.must([...NO_HOOKS, 'worktree', 'add', '--quiet', '--detach', dir, at])
      return await work(dir)
    } finally {
      await rm(dir, { recursive: true, force: true })
      await this.git(['worktree', 'prune'])
    }
  }

  // ---------------------------------------------------------------- 設定

  async configure(request: SyncConfigRequest): Promise<SyncStatus> {
    await this.ctx.vault.assertMode('sync_config', '.loamium', 'change')
    for (const key of ['remoteUrl', 'token'] as const) {
      if (request[key] !== undefined && typeof request[key] !== 'string') throw new InputError('invalid_config', `${key} は文字で書いてください`)
    }
    if (request.auto !== undefined && typeof request.auto !== 'boolean') throw new InputError('invalid_config', 'auto は true か false で書いてください')
    const url = request.remoteUrl?.trim()
    const token = request.token?.trim()
    if (token !== undefined && /[\s\p{Cc}]/u.test(token)) throw new InputError('invalid_config', 'アクセストークンの書き方が違います')
    if (url !== undefined) {
      const problem = remoteProblem(url)
      if (problem !== null) throw new InputError('invalid_remote', problem)
      try {
        await this.assertRepo()
      } catch (error: unknown) {
        const { code, message } = problemOf(error)
        throw new InputError(code, message)
      }
      const before = await this.remoteUrl()
      // 同期先を差し替えるだけで、保存してあるトークンを別の所へ送らせない
      if (before !== '' && before !== url && token === undefined && await this.savedToken() !== '') {
        throw new InputError('token_required', '同期先を変えるときは、アクセストークンも入れ直してください')
      }
      await this.must(before === '' ? ['remote', 'add', 'origin', url] : ['remote', 'set-url', 'origin', url])
      // 前の同期先で見たものは、新しい同期先には当てはまらない
      if (before !== url) {
        const refs = (await this.must(['for-each-ref', '--format=%(refname)', 'refs/remotes/origin'])).split('\n').filter((ref) => ref !== '')
        for (const ref of refs) await this.must(['update-ref', '--no-deref', '-d', ref])
        await rm(join(this.home, STATE_FILE), { force: true })
        this.last = null
      }
    }
    if (token === '') await rm(join(this.home, TOKEN_FILE), { force: true })
    else if (token !== undefined) await this.writeHome(TOKEN_FILE, { token })
    // 直したかもしれないので、休んでいた自動の同期をまた始める
    if (token !== undefined) this.last = null
    if (request.auto !== undefined) await this.setAuto(request.auto)
    await this.ctx.vault.audit('sync_config', '.loamium', request.auto === undefined ? {} : { auto: request.auto })
    return this.status()
  }

  async auto(): Promise<boolean> {
    this.autoOn ??= await this.readHome(AUTO_FILE, 'auto') === true
    return this.autoOn
  }

  private async setAuto(on: boolean): Promise<void> {
    if (on) {
      try {
        await this.repo()
      } catch (error: unknown) {
        const { code, message } = problemOf(error)
        throw new InputError(code, message)
      }
      // 入れたらすぐ 1 回目を始める
      if (!await this.auto()) this.lastRunAt = 0
    }
    await this.writeHome(AUTO_FILE, { auto: on })
    this.autoOn = on
  }

  /** 途中で落ちても壊れたファイルを残さない。本人だけが読める */
  private async writeHome(name: string, value: unknown): Promise<void> {
    await this.ctx.vault.ensureDir(this.home)
    const temporary = join(this.home, `${name}.${randomUUID()}.tmp`)
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    await chmod(temporary, 0o600)
    await rename(temporary, join(this.home, name))
  }

  private async readHome(name: string, key: string): Promise<unknown> {
    try {
      const value: unknown = JSON.parse(await readFile(join(this.home, name), 'utf8'))
      return typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined
    } catch {
      return undefined // 無い・壊れている
    }
  }
  private async readText(name: string, key: string): Promise<string> {
    const value = await this.readHome(name, key)
    return typeof value === 'string' ? value : ''
  }

  private savedToken(): Promise<string> { return this.readText(TOKEN_FILE, 'token') }
  private async token(): Promise<string> { return process.env[TOKEN_ENV] || await this.savedToken() }
  private async lastSyncAt(): Promise<string | null> { return await this.readText(STATE_FILE, 'lastSyncAt') || null }

  /**
   * トークンの渡し方。**引数にも `.git/config` にも書かない** (引数は `ps` で、設定はほかの道具から見える)。
   * その同期先の https にだけ付ける。無ければ git の認証の仕組みに任せる
   */
  private async authEnv(remoteUrl: string): Promise<Record<string, string>> {
    const token = await this.token()
    if (token === '' || !remoteUrl.startsWith('https://')) return {}
    return {
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: `http.${new URL(remoteUrl).origin}/.extraHeader`,
      GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`,
    }
  }
}

const privateError = (where: string): SyncError => new SyncError(
  'private_tracked',
  `${where}に .loamium/ が入っています。鍵やエージェントの権限が含まれるので、同期を止めました。git rm -r --cached .loamium で外して記録してください`,
)

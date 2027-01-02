import { Service, type Context } from 'cordis'
import type { Stats } from 'node:fs'
import { mkdir, readFile, writeFile, readdir, appendFile, rename, rm, stat } from 'node:fs/promises'
import { join, relative, dirname } from 'node:path'
import {
  followAttachment, isAttachment, normalizeForSave, normalizeVaultPath, preferredWikiTarget, resolveAttachment,
  resolveWikiLink, rewriteWikiLinks,
  VaultPathError, type ServerMode,
} from '@loamium/shared'
import { resolveVaultPath } from '@loamium/shared/src/vault-path.node'
import { assertAgentMayWrite, isAgent, isHidden, seeingAll } from '../agent-scope'
import { CapabilityError, ModeError, VaultConflictError, VaultNotFoundError } from '../errors'
import { PathLock } from '../path-lock'

export interface VaultConfig { root: string; mode: ServerMode }

/**
 * ノートとして数えるもの: `.md` で、どの階層も `.` で始まらない。
 * 起動時の走査 (`list`) と書き込みごとの索引の更新で**同じ基準を使う** (task #54)。
 */
export function isNotePath(rel: string): boolean {
  return rel.endsWith('.md') && !rel.split('/').some((name) => name.startsWith('.'))
}

/** 添付の一覧の並び */
const byPath = (a: string, b: string): number => a.localeCompare(b, 'ja')

/** ツリー 1 ノード。フォルダは children を持つ (空フォルダも children: []) */
export interface TreeNode {
  name: string
  /** vault 相対パス (`/` 区切り) */
  path: string
  type: 'folder' | 'note' | 'file'
  children?: TreeNode[]
}

/**
 * vault = Markdown ファイルの正本。
 * **ファイルに触る経路はすべてこのサービスを通す** (パス検証・正規化・監査を一箇所に集約するため)。
 */
export class VaultService extends Service {
  static readonly inject = []
  /** 書き込みはすべてここに並ぶ。公開メソッドで取り、`put` は取ったあとに呼ぶ */
  private readonly lock = new PathLock()

  constructor(ctx: Context, public config: VaultConfig) {
    super(ctx, 'vault')
  }

  /**
   * 書いてよいかを確かめる。**書き込みは必ずここを通す。** だめなら記録して投げる。
   *
   * - エージェントなら、書ける場所 (`agent-scope.ts`)
   * - 誰であっても、サーバーのモード。`add` は新しく作る・足す、`change` は今あるものを変える・消す
   */
  private async assertMayWrite(op: string, rel: string, kind: 'file' | 'folder', effect?: 'add' | 'change'): Promise<void> {
    try {
      assertAgentMayWrite(rel, kind)
    } catch (error: unknown) {
      return this.refuse(op, rel, error)
    }
    if (effect !== undefined) await this.assertMode(op, rel, effect)
  }

  async assertMode(op: string, path: string, effect: 'add' | 'change'): Promise<void> {
    const { mode } = this.config
    if (mode === 'full' || (mode === 'append-only' && effect === 'add')) return
    await this.refuse(op, path, new ModeError(mode === 'read-only'
      ? 'このサーバーは読み取り専用 (LOAMIUM_MODE=read-only) で動いているので、書き込めません'
      : 'このサーバーは追記のみ (LOAMIUM_MODE=append-only) で動いているので、今あるものの変更・移動・削除はできません'))
  }

  /** vault 全体を止めて動かす。終わるまで、ほかの書き込みは待つ。⚠️ 中で vault の書き込みを呼ばないこと (自分を待って固まる) */
  exclusive<T>(task: () => Promise<T>): Promise<T> {
    return this.lock.run([''], task)
  }

  /** 断ったことを監査ログに残してから投げる */
  async refuse(op: string, path: string, error: unknown): Promise<never> {
    await this.audit(op, path, { denied: error instanceof Error ? error.message : String(error) })
    throw error
  }

  /**
   * bun on Windows では既存ディレクトリへの mkdir(recursive) が EEXIST を投げる
   * (Node/tsx・bun-linux では再現しない)。書き込み系はすべてこれを経由すること。
   */
  async ensureDir(dir: string): Promise<void> {
    try {
      await mkdir(dir, { recursive: true })
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException)?.code !== 'EEXIST') throw err
    }
  }

  async list(): Promise<string[]> {
    await this.ensureDir(this.config.root)
    const out: string[] = []
    const walk = async (dir: string): Promise<void> => {
      for (const e of await readdir(dir, { withFileTypes: true })) {
        if (e.name.startsWith('.')) continue
        const p = join(dir, e.name)
        if (isHidden(this.toRel(p))) continue
        if (e.isDirectory()) await walk(p)
        else if (isNotePath(this.toRel(p))) out.push(this.toRel(p))
      }
    }
    await walk(this.config.root)
    return out
  }

  /**
   * 受け取ったパスを整える。**`.` で始まる名前は、読むのも書くのも断る。**
   * `.loamium/` にはエージェントの権限と API キーがあり、ノートの API から届くと権限を自分で広げられる
   *
   * **エージェントに見せない場所もここで断る** (ADR-0018)。ファイルがあるかどうかは答えない
   */
  private relOf(path: string): string {
    const rel = normalizeVaultPath(path)
    if (rel.split('/').some((name) => name.startsWith('.'))) {
      throw new VaultPathError(`「.」で始まる名前は使えません: ${path}`)
    }
    if (isHidden(rel)) throw new CapabilityError(`エージェントに見せない設定の場所です: ${rel}`)
    return rel
  }

  private fullOf(path: string): string {
    return resolveVaultPath(this.config.root, this.relOf(path))
  }

  /** 絶対パス → vault 相対パス (`/` 区切り)。Windows の `\` もここで吸収する */
  private toRel(full: string): string {
    return relative(this.config.root, full).split(/[\\/]/).join('/')
  }

  private async statOrNull(full: string): Promise<Stats | null> {
    try {
      return await stat(full)
    } catch {
      return null
    }
  }

  /** 見せない場所を含むフォルダは、丸ごと動かす・消すのも断る (動かすと、隠れていた場所から出てしまう) */
  private async assertNothingHidden(relDir: string): Promise<void> {
    if (!isAgent()) return
    const inside = await seeingAll(async () => [...await this.list(), ...(await this.listFiles()).map((file) => file.path)])
    // 大文字小文字を区別しないファイルシステムでは、違う書き方でも同じフォルダになる
    const key = (path: string): string => path.normalize('NFC').toLowerCase()
    if (inside.some((path) => key(path).startsWith(`${key(relDir)}/`) && isHidden(path))) {
      throw new CapabilityError(`エージェントに見せない設定のものが入っているので、フォルダごとは変えられません: ${relDir}`)
    }
  }

  /** フォルダ配下の .md を列挙する (移動・削除でイベントを撒く対象) */
  private async notesUnder(relDir: string): Promise<string[]> {
    const prefix = relDir === '' ? '' : `${relDir}/`
    return (await this.list()).filter((p) => p.startsWith(prefix))
  }

  /**
   * サイドバー用のフォルダツリー。**空フォルダも残す** (作った直後に消えると混乱するため)。
   * インデックス (`noteIndex`) はパスの平坦な集合しか持たないので、階層はここで組む。
   */
  async tree(): Promise<TreeNode[]> {
    await this.ensureDir(this.config.root)
    const walk = async (dir: string): Promise<TreeNode[]> => {
      const nodes: TreeNode[] = []
      for (const e of await readdir(dir, { withFileTypes: true })) {
        if (e.name.startsWith('.')) continue
        const full = join(dir, e.name)
        const rel = this.toRel(full)
        if (isHidden(rel)) continue
        if (e.isDirectory()) {
          nodes.push({ name: e.name, path: rel, type: 'folder', children: await walk(full) })
        } else if (e.name.endsWith('.md')) {
          nodes.push({ name: e.name, path: rel, type: 'note' })
        } else {
          // 添付も出す。**見えないと消せない** (assets/ が空に見えるという報告があった)
          nodes.push({ name: e.name, path: rel, type: 'file' })
        }
      }
      // フォルダ先 → 名前順 (日本語を辞書順に並べる)
      // フォルダ → ノート → 添付 の順。同じ種類なら名前順 (日本語を辞書順に)
      // 拡張子まで比べると `名前_2.md` が `名前.md` より前に来る
      const stem = (node: TreeNode): string => (node.type === 'note' ? node.name.slice(0, -'.md'.length) : node.name)
      const rank = (t: TreeNode['type']): number => (t === 'folder' ? 0 : t === 'note' ? 1 : 2)
      return nodes.sort((a, b) =>
        rank(a.type) === rank(b.type) ? stem(a).localeCompare(stem(b), 'ja') : rank(a.type) - rank(b.type))
    }
    return walk(this.config.root)
  }

  async exists(path: string): Promise<boolean> {
    try {
      await stat(this.fullOf(path))
      return true
    } catch {
      return false
    }
  }

  /** 新規作成。**既存を黙って壊さない** ため、あれば VaultConflictError */
  async create(path: string, body = ''): Promise<string> {
    const rel = this.relOf(path)
    await this.assertMayWrite('write', rel, 'file', 'add')
    return this.lock.run([rel], async () => {
      if (await this.exists(rel)) throw new VaultConflictError(`すでに存在します: ${rel}`)
      await this.put(rel, body)
      return rel
    })
  }

  /** 新しく作る。同じ名前があれば `_2` `_3` … を付ける。上書きはしない */
  async createNumbered(path: string, body: string): Promise<string> {
    for (let n = 1; ; n += 1) {
      try {
        return await this.create(n === 1 ? path : path.replace(/\.md$/i, `_${String(n)}.md`), body)
      } catch (error: unknown) {
        if (!(error instanceof VaultConflictError)) throw error
      }
    }
  }

  /**
   * ノートか添付を複製する。`to` を省くと同じフォルダに `名前_2` の形で作る。**上書きはしない。**
   * 添付は中身を解釈せずに写す
   */
  async copy(path: string, to?: string): Promise<string> {
    const rel = this.relOf(path)
    const info = await this.statOrNull(this.fullOf(rel))
    if (info === null) throw new VaultNotFoundError(`存在しません: ${rel}`)
    if (info.isDirectory()) throw new VaultPathError(`フォルダは複製できません: ${rel}`)
    const write = async (target: string): Promise<string> => (rel.endsWith('.md')
      ? this.create(target, await this.read(rel))
      : this.writeBytes(target, await this.readBytes(rel), { createOnly: true }))
    if (to !== undefined) return write(to)
    // 拡張子の前に番号を付ける。`.` で始まる名前は relOf で断っている
    const [, stem = rel, ext = ''] = /^(.*?[^/])(\.[^./]*)?$/.exec(rel) ?? []
    for (let n = 2; ; n += 1) {
      try {
        return await write(`${stem}_${String(n)}${ext}`)
      } catch (error: unknown) {
        if (!(error instanceof VaultConflictError)) throw error
      }
    }
  }

  async remove(path: string): Promise<string> {
    const rel = this.relOf(path)
    return this.lock.run([rel], () => this.removeLocked(rel))
  }

  private async removeLocked(rel: string): Promise<string> {
    const full = this.fullOf(rel)
    const info = await this.statOrNull(full)
    if (info === null) throw new VaultNotFoundError(`存在しません: ${rel}`)
    await this.assertMayWrite(info.isDirectory() ? 'remove_folder' : 'remove', rel, info.isDirectory() ? 'folder' : 'file', 'change')
    if (info.isDirectory()) await this.assertNothingHidden(rel)
    // フォルダは中身ごと消す。消えたノートはすべてイベントで撒く (index / SSE がそれで畳む)
    const gone = info.isDirectory() ? await this.notesUnder(rel) : [rel]
    await rm(full, { recursive: true, force: true })
    await this.audit(info.isDirectory() ? 'remove_folder' : 'remove', rel)
    for (const p of gone) this.ctx.emit('vault/change', p, 'remove')
    return rel
  }

  /** リネーム / 移動。ノートでもフォルダでも同じ入口を使う */
  async move(from: string, to: string): Promise<{ from: string; to: string; linksUpdated: string[] }> {
    const relFrom = this.relOf(from)
    const relTo = this.relOf(to)
    const moved = await this.lock.run([relFrom, relTo], () => this.moveLocked(relFrom, relTo))
    // リンクの書き換えは 1 ファイルずつ並び直す (移動のロックを握ったままにしない)
    // 見せない場所のリンクも直す (直さないと、人のノートのリンクが切れる)。直したことは知らせない
    const linksUpdated = await seeingAll(() => this.followLinks(moved))
    if (relFrom !== relTo) await this.ctx.parallel('vault/move', relFrom, relTo)
    return { from: relFrom, to: relTo, linksUpdated: linksUpdated.filter((path) => !isHidden(path)) }
  }

  /** 動かしたファイル (ノートと添付) の 移動前 → 移動後 を返す */
  private async moveLocked(relFrom: string, relTo: string): Promise<Map<string, string>> {
    const fullFrom = this.fullOf(relFrom)
    const fullTo = this.fullOf(relTo)
    const info = await this.statOrNull(fullFrom)
    if (info === null) throw new VaultNotFoundError(`存在しません: ${relFrom}`)
    for (const rel of [relFrom, relTo]) await this.assertMayWrite('move', rel, info.isDirectory() ? 'folder' : 'file', 'change')
    if (relFrom === relTo) return new Map()
    if (info.isDirectory()) await this.assertNothingHidden(relFrom)
    if (await this.exists(relTo)) throw new VaultConflictError(`すでに存在します: ${relTo}`)
    if (info.isDirectory() && (relTo + '/').startsWith(relFrom + '/')) {
      throw new VaultConflictError(`フォルダを自分の中には移動できません: ${relFrom} → ${relTo}`)
    }

    const before = info.isDirectory()
      ? [...await this.notesUnder(relFrom), ...(await this.listFiles()).map((file) => file.path).filter((path) => path.startsWith(`${relFrom}/`))]
      : [relFrom]
    await this.ensureDir(dirname(fullTo))
    await rename(fullFrom, fullTo)
    await this.audit('move', relFrom, { to: relTo })
    const moved = new Map(before.map((p) => [p, relTo + p.slice(relFrom.length)]))
    for (const [from_, to_] of moved) {
      this.ctx.emit('vault/change', from_, 'remove')
      this.ctx.emit('vault/change', to_, 'upsert')
    }
    return moved
  }

  /**
   * リネーム・移動に本文の `[[リンク]]` と、添付の `![[図.png]]` を追従させる (task #5・#64)。
   *
   * **move() の中で必ず呼ぶ。** UI・CLI・エージェントのどの経路から移動しても
   * 同じように追いつかせるため、ルート側ではなくサービス層に置く。
   *
   * 書き方は保つ: 元が `[[フォルダ/ノート]]` ならフォルダ付きのまま、
   * `[[ノート]]` なら (名前が一意な限り) ノート名のまま。見出しと表示名も保つ。
   */
  private async followLinks(moved: ReadonlyMap<string, string>): Promise<string[]> {
    if (moved.size === 0) return []
    const after = await this.list()
    const toOld = new Map([...moved].map(([from_, to_]) => [to_, from_]))
    // 移動前のパス集合。リンクは「移動前の書き方」で書かれているのでこれで解決する
    const beforeAll = after.map((p) => toOld.get(p) ?? p)
    // 同じ名前の添付は一覧の並びで先のものが選ばれるので、移動前の並びに戻してから解決する
    const filesAfter = (await this.listFiles()).map((file) => file.path)
    const filesBefore = filesAfter.map((p) => toOld.get(p) ?? p).sort(byPath)

    const changed: string[] = []
    for (const path of after) {
      const selfBefore = toOld.get(path) ?? path
      const rewrite = (content: string): string => rewriteWikiLinks(content, (link) => {
        // 画面と同じ順で見る: 添付の埋め込みは添付が先、ほかはノートが先 (`[[v1.2]]` はノートの名前)
        const file = isAttachment(link.target) ? resolveAttachment(link.target, filesBefore) : null
        const note = file !== null && link.embed ? null : resolveWikiLink(link.target, beforeAll, selfBefore)
        if (note === null) return file === null ? null : followAttachment(link.target, filesBefore, filesAfter, moved)
        const moveTo = moved.get(note)
        if (moveTo === undefined) return null
        // 元がフォルダ付きならフォルダ付きのまま書く
        return link.target.includes('/')
          ? moveTo.replace(/\.md$/i, '')
          : preferredWikiTarget(moveTo, after)
      })
      try {
        if ((await this.edit(path, rewrite)).changed) changed.push(path)
      } catch (err: unknown) {
        if (!(err instanceof VaultNotFoundError)) throw err
        // 走査中に消えたファイルで移動全体を落とさない
      }
    }
    if (changed.length > 0) {
      this.ctx.logger('vault').info('links followed: %d ファイル', changed.length)
    }
    return changed
  }

  async createFolder(path: string): Promise<string> {
    const rel = this.relOf(path)
    await this.assertMayWrite('create_folder', rel, 'folder', 'add')
    return this.lock.run([rel], async () => {
      if (await this.exists(rel)) throw new VaultConflictError(`すでに存在します: ${rel}`)
      await this.ensureDir(this.fullOf(rel))
      await this.audit('create_folder', rel)
      return rel
    })
  }

  /**
   * 添付ファイル (.md 以外) の一覧。ノートの索引には入れない —
   * `noteIndex` は Markdown の索引で、画像を混ぜるとリンク解決が壊れる。
   */
  async listFiles(): Promise<{ path: string; size: number; mtime: string }[]> {
    return (await this.measure((name) => !name.endsWith('.md'))).sort((a, b) => byPath(a.path, b.path))
  }

  /** ノートと添付を、大きさと更新時刻つきで全部 (ファイルの一覧の画面) */
  async entries(): Promise<{ path: string; type: 'note' | 'file'; size: number; mtime: string }[]> {
    return (await this.measure(() => true))
      .map((file) => ({ ...file, type: file.path.endsWith('.md') ? 'note' as const : 'file' as const }))
      .sort((a, b) => byPath(a.path, b.path))
  }

  private async measure(wanted: (name: string) => boolean): Promise<{ path: string; size: number; mtime: string }[]> {
    await this.ensureDir(this.config.root)
    const out: { path: string; size: number; mtime: string }[] = []
    const walk = async (dir: string): Promise<void> => {
      for (const e of await readdir(dir, { withFileTypes: true })) {
        if (e.name.startsWith('.')) continue
        const full = join(dir, e.name)
        if (isHidden(this.toRel(full))) continue
        if (e.isDirectory()) { await walk(full); continue }
        if (!wanted(e.name)) continue
        const info = await this.statOrNull(full)
        if (info === null) continue
        out.push({ path: this.toRel(full), size: info.size, mtime: info.mtime.toISOString() })
      }
    }
    await walk(this.config.root)
    return out
  }

  /** 最終更新時刻 (ISO 8601)。クエリの並べ替えに使う。取れなければ null */
  async mtime(path: string): Promise<string | undefined> {
    const info = await this.statOrNull(this.fullOf(path))
    return info?.mtime.toISOString()
  }

  /** 添付をそのまま読む (画像・PDF)。テキストとして解釈しない */
  async readBytes(path: string): Promise<Uint8Array> {
    const full = this.fullOf(path)
    return new Uint8Array(await readFile(full).catch((error: unknown) => { throw this.readFailure(path, error) }))
  }

  /**
   * 添付を書く。**normalizeForSave は通さない** (Markdown ではないため)。
   * `createOnly` なら、すでにあるときは書かずに VaultConflictError
   */
  async writeBytes(path: string, data: Uint8Array, options: { createOnly?: boolean } = {}): Promise<string> {
    const rel = this.relOf(path)
    if (rel.endsWith('.md')) throw new VaultPathError('添付として .md は書けません')
    await this.assertMayWrite('upload', rel, 'file')
    const full = this.fullOf(rel)
    return this.lock.run([rel], async () => {
      const exists = await this.exists(rel)
      if (options.createOnly === true && exists) throw new VaultConflictError(`すでに存在します: ${rel}`)
      await this.assertMode('upload', rel, exists ? 'change' : 'add')
      await this.ensureDir(dirname(full))
      await writeFile(full, data)
      await this.audit('upload', rel, { bytes: data.byteLength })
      this.ctx.emit('vault/change', rel, 'upsert')
      return rel
    })
  }

  /** fs の失敗の文にはサーバーの絶対パスが入る。エージェントを通して外の LLM に渡るので、vault の中の言い方に直す */
  private readFailure(path: string, error: unknown): unknown {
    const code = (error as NodeJS.ErrnoException)?.code
    if (code === 'ENOENT' || code === 'ENOTDIR') return new VaultNotFoundError(`存在しません: ${this.relOf(path)}`)
    if (code === 'EISDIR') return new VaultPathError(`フォルダなので読めません: ${this.relOf(path)}`)
    return error
  }

  async read(path: string): Promise<string> {
    // vault 脱出の検証込み。URL エンコードされた `..` もデコード後にここで弾かれる
    const full = this.fullOf(path)
    return readFile(full, 'utf8').catch((error: unknown) => { throw this.readFailure(path, error) })
  }

  /** 全文を書く。**今の中身をもとに直すなら `update` を使う** (`read` → `write` は間の変更を消す) */
  async write(path: string, body: string): Promise<void> {
    const rel = this.relOf(path)
    await this.assertMayWrite('write', rel, 'file')
    await this.lock.run([rel], async () => {
      await this.assertMode('write', rel, await this.exists(rel) ? 'change' : 'add')
      await this.put(rel, body)
    })
  }

  /**
   * 読んで、直して、書く。間にほかの書き込みを挟ませない (task #55)。
   *
   * `edit` が同じ中身を返したら書かない。投げたら何も変えずにそのまま伝える。
   * 無いファイルは VaultNotFoundError。`initial` を渡せば、それを元に作る。
   * `adds` は、`edit` が**今ある行を変えずに足すだけ**のときに渡す (追記のみのモードでも通る)。
   * `edit` を同期関数に限っているのは、中からほかの書き込みを待って固まるのを防ぐため。
   */
  async update(
    path: string, edit: (current: string) => string, options: { initial?: string; adds?: boolean } = {},
  ): Promise<{ path: string; content: string; created: boolean; changed: boolean }> {
    const rel = this.relOf(path)
    await this.assertMayWrite('write', rel, 'file')
    return this.edit(rel, edit, options)
  }

  /** `update` の中身。**権限は見ない** (移動に付いてくるリンクの書き換えは、移動の一部として通す) */
  private async edit(
    rel: string, edit: (current: string) => string, options: { initial?: string; adds?: boolean } = {},
  ): Promise<{ path: string; content: string; created: boolean; changed: boolean }> {
    return this.lock.run([rel], async () => {
      const created = !(await this.exists(rel))
      if (created && options.initial === undefined) throw new VaultNotFoundError(`存在しません: ${rel}`)
      const current = created ? options.initial ?? '' : await this.read(rel)
      const next = edit(current)
      if (!created && next === current) return { path: rel, content: current, created, changed: false }
      await this.assertMode('write', rel, created || options.adds === true ? 'add' : 'change')
      return { path: rel, content: await this.put(rel, next), created, changed: true }
    })
  }

  /** 実際に書く。**ロックを取ったあとにだけ呼ぶ。** 書いた中身 (正規化後) を返す */
  private async put(rel: string, body: string): Promise<string> {
    const full = this.fullOf(rel)
    // **書き戻しは必ず normalizeForSave を通す** (エディタとサーバーの正規形を一致させる)
    const content = rel.endsWith('.md') ? normalizeForSave(body) : body
    await this.ensureDir(dirname(full))
    await writeFile(full, content, 'utf8')
    await this.audit('write', rel, { bytes: content.length })
    // 単一コールバックスロットではなく、イベントとして撒く
    this.ctx.emit('vault/change', rel, 'upsert')
    return content
  }

  /**
   * vault 全体を正規形へ揃える (ADR-0035 が前提にしている「初回の正規化コミット」)。
   * これを一度通しておけば、以後 1 文字編集の diff は 1 行で済む。
   */
  async fmt(options: { dryRun?: boolean } = {}): Promise<{ scanned: number; changed: string[] }> {
    if (options.dryRun !== true) await this.assertMode('fmt', '', 'change')
    const changed: string[] = []
    const paths = await this.list()
    for (const rel of paths) {
      const before = await this.read(rel)
      const after = normalizeForSave(before)
      if (before === after) continue
      changed.push(rel)
      if (options.dryRun !== true) await this.update(rel, normalizeForSave)
    }
    this.ctx.logger('vault').info(
      'fmt: %d/%d 件を正規化%s', changed.length, paths.length, options.dryRun === true ? ' (dry-run)' : '',
    )
    return { scanned: paths.length, changed }
  }

  /** 書き込みと、断った書き込み (`denied`) を監査ログに残す。vault を通らずにファイルを変えた機能 (同期) も、ここに残す */
  async audit(op: string, path: string, extra: Record<string, unknown> = {}): Promise<void> {
    const dir = join(this.config.root, '.loamium')
    const line = JSON.stringify({ ts: new Date().toISOString(), op, path, ...(isAgent() ? { by: 'agent' } : {}), ...extra }) + '\n'
    try {
      await this.ensureDir(dir)
      await appendFile(join(dir, 'audit.log'), line, 'utf8')
    } catch (err: unknown) {
      // 監査の失敗で書き込み自体を落とさない (ログには残す)
      this.ctx.logger('vault').warn('audit append failed: %s', String(err))
    }
  }
}

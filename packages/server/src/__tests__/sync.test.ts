/** @vitest-environment node */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, truncate, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from 'cordis'
import { remoteProblem } from '@loamium/features/sync/engine'
import { redact } from '@loamium/features/sync/git'
import type { SyncConflict, SyncPick, SyncResult, SyncStatus } from '@loamium/features/sync/contract'
import { pickSide } from '@loamium/features/sync/picks'
import { createApp } from '../app'

/** 本物の git で、同期先 (bare) と端末 2 台ぶんの vault を作って確かめる */
let base: string
let remote: string
let root: string
let other: string
let ctx: Context

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const call = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: unknown }> => {
  const res = await ctx.http.fetch(new Request(`http://test${path}`, {
    method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
  })) as Response
  return { status: res.status, body: await res.json() }
}
const sync = async (): Promise<SyncResult> => (await call('POST', '/api/sync/now')).body as SyncResult
const status = async (): Promise<SyncStatus> => (await call('GET', '/api/sync/status')).body as SyncStatus
const read = (path: string, where = root): Promise<string> => readFile(join(where, path), 'utf8')
const put = async (path: string, text: string, where = root): Promise<void> => writeFile(join(where, path), text)
const start = async (mode: 'full' | 'append-only' = 'full'): Promise<void> => {
  ctx = await createApp({ vaultRoot: root, port: 0, hostname: '127.0.0.1', logLevel: 0, mode })
}
/** もう 1 台が変えて送る */
const fromOther = async (path: string, text: string | null): Promise<void> => {
  git(other, 'pull', '--quiet', '--rebase', 'origin', 'main')
  if (text === null) await rm(join(other, path))
  else await put(path, text, other)
  git(other, 'add', '-A')
  git(other, 'commit', '-qm', 'other')
  git(other, 'push', '-q', 'origin', 'HEAD:main')
}

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'loamium-sync-test-')))
  // 動かす人の git の設定 (名前・署名など) に左右されないようにする
  vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null')
  vi.stubEnv('GIT_CONFIG_SYSTEM', '/dev/null')
  remote = join(base, 'remote.git')
  root = join(base, 'vault')
  other = join(base, 'other')
  git(base, 'init', '-q', '--bare', '-b', 'main', remote)
  git(base, 'init', '-q', '-b', 'main', root)
  await put('a.md', '# A\n\n1\n\n2\n\n3\n')
  await put('日本語 ノート.md', '# 日本語\n')
  await start()
  expect((await call('PUT', '/api/sync/config', { remoteUrl: remote })).status).toBe(200)
})
afterEach(async () => {
  await ctx.fiber.dispose()
  vi.unstubAllEnvs()
  await rm(base, { recursive: true, force: true })
})

/** 1 回送って、もう 1 台に同じものを用意する */
const pair = async (): Promise<void> => {
  expect(await sync()).toMatchObject({ ok: true, committed: true, pushed: true })
  git(base, 'clone', '-q', remote, other)
}

describe('同期', () => {
  it('手元の変更を送り、ほかの端末の変更を受け取る', async () => {
    expect(await status()).toMatchObject({ ready: true, changed: 2, unsent: 0, lastSyncAt: null })
    await pair()
    expect(await read('日本語 ノート.md', other)).toBe('# 日本語\n')
    expect(await status()).toMatchObject({ ready: true, changed: 0, unsent: 0, lastSyncAt: expect.any(String) as unknown })

    await fromOther('b.md', '# B\n')
    await fromOther('日本語 ノート.md', null)
    const changes: string[] = []
    ctx.on('vault/change', (path, op) => { changes.push(`${op} ${path}`) })
    await put('c.md', '# C\n')
    const result = await sync()
    expect(result).toMatchObject({ ok: true, committed: true, pushed: true, conflicts: [] })
    expect(result.pulled.sort()).toEqual(['b.md', '日本語 ノート.md'])
    expect(await read('b.md')).toBe('# B\n')
    await expect(stat(join(root, '日本語 ノート.md'))).rejects.toThrow()
    // 応答が返った時点で、索引と画面に伝わっている
    expect(changes).toEqual(expect.arrayContaining(['upsert b.md', 'remove 日本語 ノート.md']))
    expect(git(remote, 'ls-tree', '--name-only', 'main').split('\n')).toContain('c.md')
  })

  it('変わっていなければ、何も記録しない', async () => {
    await pair()
    const before = git(root, 'rev-parse', 'HEAD')
    expect(await sync()).toMatchObject({ ok: true, committed: false, pushed: false, pulled: [] })
    expect(git(root, 'rev-parse', 'HEAD')).toBe(before)
  })

  it('同じノートの別の場所なら、両方の変更が残る', async () => {
    await pair()
    await fromOther('a.md', '# A\n\n1 相手\n\n2\n\n3\n')
    await put('a.md', '# A\n\n1\n\n2\n\n3 自分\n')
    expect(await sync()).toMatchObject({ ok: true })
    expect(await read('a.md')).toBe('# A\n\n1 相手\n\n2\n\n3 自分\n')
  })

  it('同じ場所を変えていたら、手元を変えずに知らせる。直せば次は通る', async () => {
    await pair()
    await fromOther('a.md', '# A\n\n1 相手\n\n2\n\n3\n')
    await put('a.md', '# A\n\n1 自分\n\n2\n\n3\n')
    const result = await sync()
    expect(result).toMatchObject({ ok: false, pushed: false, conflicts: ['a.md'], problem: { code: 'conflict' } })
    expect(await read('a.md')).toBe('# A\n\n1 自分\n\n2\n\n3\n')
    expect(git(root, 'status', '--porcelain')).toBe('')
    expect(git(root, 'worktree', 'list').trim().split('\n')).toHaveLength(1)
    expect(git(remote, 'show', 'main:a.md')).toContain('1 相手')
    expect(await status()).toMatchObject({ unsent: 1, last: { conflicts: ['a.md'] } })

    await put('a.md', '# A\n\n1 相手\n\n2 自分\n\n3\n')
    expect(await sync()).toMatchObject({ ok: true, pushed: true })
    expect(git(remote, 'show', 'main:a.md')).toBe('# A\n\n1 相手\n\n2 自分\n\n3\n')
  })

  it('つながらなくても記録は残り、つながったら送る', async () => {
    await pair()
    git(root, 'remote', 'set-url', 'origin', 'http://127.0.0.1:1/x.git')
    await put('c.md', '# C\n')
    expect(await sync()).toMatchObject({ ok: false, committed: true, problem: { code: 'offline' } })
    expect(await status()).toMatchObject({ changed: 0, unsent: 1 })
    git(root, 'remote', 'set-url', 'origin', remote)
    expect(await sync()).toMatchObject({ ok: true, committed: false, pushed: true })
    expect(git(remote, 'show', 'main:c.md')).toBe('# C\n')
  })

  it('同期している間の書き込みを失わない。同時に頼んでも 1 回だけ動く', async () => {
    await pair()
    await fromOther('a.md', '# A\n\n1 相手\n\n2\n\n3\n')
    const [first, second] = await Promise.all([
      sync(), sync(),
      ...Array.from({ length: 20 }, (_, n) => ctx.vault.write(`n${String(n)}.md`, `# ${String(n)}\n`)),
      ctx.vault.update('a.md', (now) => now.replace('3', '3 自分')),
    ]) as SyncResult[]
    expect(first).toEqual(second)
    expect(await sync()).toMatchObject({ ok: true })
    expect(await read('a.md')).toBe('# A\n\n1 相手\n\n2\n\n3 自分\n')
    for (let n = 0; n < 20; n += 1) expect(git(remote, 'show', `main:n${String(n)}.md`)).toBe(`# ${String(n)}\n`)
  })
})

describe('ぶつかったものを選んで直す', () => {
  const conflicts = async (): Promise<SyncConflict[]> => ((await call('GET', '/api/sync/conflicts')).body as { conflicts: SyncConflict[] }).conflicts
  const resolve = async (files: SyncPick[]): Promise<SyncResult> => (await call('POST', '/api/sync/resolve', { files })).body as SyncResult
  const seen = ({ path, mine, theirs }: SyncConflict): { path: string; mine: string | null; theirs: string | null } =>
    ({ path, mine: mine?.oid ?? null, theirs: theirs?.oid ?? null })
  const remoteText = (path: string): string => git(remote, 'show', `main:${path}`)
  const only = async (): Promise<SyncConflict> => {
    const all = await conflicts()
    expect(all).toHaveLength(1)
    return all[0] as SyncConflict
  }

  it('両方の文を見せ、決めた文にして送る。もう 1 台もそのまま受け取れる', async () => {
    await pair()
    expect(await conflicts()).toEqual([])
    await fromOther('a.md', '# A\n\n1 相手\n\n2\n\n3\n')
    await put('a.md', '# A\n\n1 自分\n\n2\n\n3\n')
    await put('c.md', '# C\n')
    expect(await sync()).toMatchObject({ problem: { code: 'conflict' } })
    const head = git(root, 'rev-parse', 'HEAD')
    const file = await only()
    expect(file).toMatchObject({ path: 'a.md', base: '# A\n\n1\n\n2\n\n3\n', mine: { text: '# A\n\n1 自分\n\n2\n\n3\n' }, theirs: { text: '# A\n\n1 相手\n\n2\n\n3\n' } })
    // 見ただけでは何も変わらない
    expect(git(root, 'rev-parse', 'HEAD')).toBe(head)
    expect(git(root, 'status', '--porcelain')).toBe('')

    const text = '# A\n\n1 自分\n\n1 相手\n\n2\n\n3\n'
    expect(await resolve([{ ...seen(file), text }])).toMatchObject({ ok: true, pushed: true, pulled: ['a.md'], conflicts: [] })
    expect(await read('a.md')).toBe(text)
    expect(remoteText('a.md')).toBe(text)
    expect(remoteText('c.md')).toBe('# C\n')
    expect(git(root, 'worktree', 'list').trim().split('\n')).toHaveLength(1)
    git(other, 'pull', '--quiet', '--ff-only', 'origin', 'main')
    expect(await read('a.md', other)).toBe(text)
    expect(await conflicts()).toEqual([])
  })

  it('見たあとに変わったもの・決めていないものがあれば、何も変えない', async () => {
    await pair()
    await fromOther('a.md', '# A 相手\n')
    await fromOther('日本語 ノート.md', '# 相手\n')
    await put('a.md', '# A 自分\n')
    await put('日本語 ノート.md', '# 自分\n')
    await sync()
    const files = await conflicts()
    expect(files).toHaveLength(2)
    const picks = files.map((file): SyncPick => ({ ...seen(file), take: 'mine' }))
    expect(await resolve(picks.slice(0, 1))).toMatchObject({ ok: false, conflicts: [files[1]?.path] })

    await fromOther('a.md', '# A 相手がまた変えた\n')
    expect(await resolve(picks)).toMatchObject({ ok: false, conflicts: ['a.md'] })
    await put('日本語 ノート.md', '# 自分がまた変えた\n')
    expect(await resolve(picks)).toMatchObject({ ok: false, conflicts: ['a.md', '日本語 ノート.md'] })
    expect(await read('a.md')).toBe('# A 自分\n')
    expect(remoteText('a.md')).toBe('# A 相手がまた変えた\n')

    expect(await resolve((await conflicts()).map((file) => ({ ...seen(file), take: 'theirs' })))).toMatchObject({ ok: true })
    expect(await read('a.md')).toBe('# A 相手がまた変えた\n')
  })

  it('片方が消したノートは、残すか消すかを選ぶ', async () => {
    await pair()
    await fromOther('a.md', null)
    await put('a.md', '# A 書き足した\n')
    await sync()
    const file = await only()
    expect(file).toMatchObject({ mine: { text: '# A 書き足した\n' }, theirs: null })
    expect(file.base).toBeUndefined()
    expect(await resolve([{ ...seen(file), take: 'theirs' }])).toMatchObject({ ok: true, pulled: ['a.md'] })
    await expect(stat(join(root, 'a.md'))).rejects.toThrow()

    await fromOther('日本語 ノート.md', '# 相手が書き足した\n')
    await rm(join(root, '日本語 ノート.md'))
    await sync()
    expect(await resolve([{ ...seen(await only()), take: 'theirs' }])).toMatchObject({ ok: true })
    expect(await read('日本語 ノート.md')).toBe('# 相手が書き足した\n')
  })

  it('画像は丸ごと選び、両方残すと同期先のものに別の名前が付く', async () => {
    await put('図.png', 'PNG\0 元')
    await put('図 (同期先).png', '前からある')
    await pair()
    await fromOther('図.png', 'PNG\0 相手')
    await put('図.png', 'PNG\0 自分')
    await sync()
    const file = await only()
    expect(file.mine?.text).toBeUndefined()
    expect(file.base).toBeUndefined()
    expect(await resolve([{ ...seen(file), take: 'both' }])).toMatchObject({ ok: true, pushed: true })
    expect(await read('図.png')).toBe('PNG\0 自分')
    expect(await read('図 (同期先).png')).toBe('前からある')
    expect(await read('図 (同期先 2).png')).toBe('PNG\0 相手')
  })

  it('隣り合う行や、両方で作った同じ日のノートは、聞かずに合わせる', async () => {
    await put('todo.md', '- [ ] 牛乳\n- [ ] 卵\n')
    await pair()
    await fromOther('todo.md', '- [x] 牛乳\n- [ ] 卵\n')
    await fromOther('day.md', '# 1日\n\n## メモ\n\n## 予定\n\n- 相手\n')
    await put('todo.md', '- [ ] 牛乳\n- [x] 卵\n')
    await put('day.md', '# 1日\n\n## メモ\n\n- 自分\n\n## 予定\n')
    expect(await sync()).toMatchObject({ ok: true, pushed: true })
    expect(await read('todo.md')).toBe('- [x] 牛乳\n- [x] 卵\n')
    expect(await read('day.md')).toBe('# 1日\n\n## メモ\n\n- 自分\n\n## 予定\n\n- 相手\n')
  })

  it('両方で同じプロパティを足していたら、2 つ並べずに聞く', async () => {
    await pair()
    await fromOther('p.md', '---\nb: 2\na: 3\n---\n\nx\n')
    await put('p.md', '---\na: 1\nb: 2\n---\n\nx\n')
    expect(await sync()).toMatchObject({ ok: false, conflicts: ['p.md'] })
  })

  it('選んで直したあと、送る前にまた届いても、直した結果が残る', async () => {
    await pair()
    await fromOther('a.md', '# A\n\n1 相手\n\n2\n\n3\n')
    await put('a.md', '# A\n\n1 自分\n\n2\n\n3\n')
    await sync()
    await writeFile(join(remote, 'hooks/pre-receive'), '#!/bin/sh\nexit 1\n')
    await chmod(join(remote, 'hooks/pre-receive'), 0o755)
    const text = '# A\n\n両方の話\n\n2\n\n3\n'
    expect(await resolve([{ ...seen(await only()), text }])).toMatchObject({ ok: false, problem: { code: 'rejected' } })
    await rm(join(remote, 'hooks/pre-receive'))
    // 相手が元に戻すと、積み直し (rebase) なら「1 自分」がきれいに当たってしまう
    await fromOther('a.md', '# A\n\n1\n\n2\n\n3\n')
    expect(await sync()).toMatchObject({ ok: false, conflicts: ['a.md'] })
    expect(await read('a.md')).toBe(text)
  })

  it('同期先から来たリンクをたどって、外には書かない', async () => {
    const outside = join(base, 'outside')
    await writeFile(outside, '外')
    await pair()
    await symlink(outside, join(other, 'l.md'))
    git(other, 'add', '-A'); git(other, 'commit', '-qm', 'l'); git(other, 'push', '-q', 'origin', 'HEAD:main')
    await put('l.md', '# 自分\n')
    await sync()
    const files = await conflicts()
    expect(files.length).toBeGreaterThan(0)
    expect(JSON.stringify(files)).not.toContain('外')
    expect(await resolve(files.map((file) => ({ ...seen(file), take: file.mine === null ? 'theirs' : 'mine' })))).toMatchObject({ ok: true })
    expect(await readFile(outside, 'utf8')).toBe('外')
  })

  it('書き方の違う選び方は断る', async () => {
    for (const body of [null, {}, { files: [{ path: 'a.md' }] }, { files: [{ path: 'a.md', mine: null, theirs: null, take: 'x' }] }, { files: [{ path: 'a.md', mine: 'x', theirs: 'y', take: 'mine', text: 'z' }] }]) {
      expect((await call('POST', '/api/sync/resolve', body)).status).toBe(400)
    }
  })
})

describe('初めてつなぐ', () => {
  const link = (body: unknown = { remoteUrl: remote }): Promise<{ status: number; body: unknown }> => call('POST', '/api/sync/link', body)
  /** git のリポジトリになっていない vault で始め直す */
  const plain = async (files: Record<string, string>): Promise<void> => {
    await ctx.fiber.dispose()
    root = join(base, 'plain')
    await mkdir(root)
    for (const [path, text] of Object.entries(files)) await put(path, text)
    await start()
  }
  /** 同期先に、別に作られたノートを置いておく */
  const seed = async (files: Record<string, string>, branch = 'main'): Promise<void> => {
    git(base, 'init', '-q', '-b', branch, other)
    git(other, 'remote', 'add', 'origin', remote)
    for (const [path, text] of Object.entries(files)) await put(path, text, other)
    git(other, 'add', '-A'); git(other, 'commit', '-qm', 'seed'); git(other, 'push', '-q', remote, `HEAD:${branch}`)
  }
  const exists = (path: string): Promise<boolean> => stat(join(root, path)).then(() => true, () => false)
  const inRemote = (path: string): string => git(remote, 'show', `main:${path}`)

  it('空の同期先: git の用意からする。鍵は送らない', async () => {
    await plain({ 'a.md': '# A\n' })
    await mkdir(join(root, '.loamium'), { recursive: true })
    await put('.loamium/agent.json', '{"apiKey":"SECRET"}')
    expect(await link()).toMatchObject({ status: 200, body: { ok: true, committed: true, pushed: true, pulled: [] } })
    expect(inRemote('a.md')).toBe('# A\n')
    expect(git(remote, 'ls-tree', '-r', '--name-only', 'main')).not.toContain('.loamium')
    expect(await status()).toMatchObject({ ready: true, remoteUrl: remote, branch: 'main', changed: 0, unsent: 0 })
    expect(git(root, 'branch', '--list', 'backup/*')).toBe('')
  })

  it('空の vault: 同期先のブランチに合わせて、中身を受け取る', async () => {
    await seed({ 'x.md': '# X\n' }, 'trunk')
    git(remote, 'symbolic-ref', 'HEAD', 'refs/heads/trunk')
    await plain({})
    expect(await link()).toMatchObject({ body: { ok: true, pulled: ['x.md'] } })
    expect(await read('x.md')).toBe('# X\n')
    expect((await status()).branch).toBe('trunk')
  })

  it('両方にノートがある: どちらも消さずに合わせ、前の様子を残す', async () => {
    await seed({ 'x.md': '# X\n', 'same.md': '同じ\n', 'j.md': '# 日記\n\n相手\n' })
    await plain({ 'a.md': '# A\n', 'same.md': '同じ\n', 'j.md': '自分\n\n# 日記\n' })
    const { body } = await link()
    expect(body).toMatchObject({ ok: true, pushed: true, conflicts: [], backup: expect.stringMatching(/^backup\/pre-link-\d{14}$/) as unknown })
    for (const path of ['a.md', 'x.md', 'same.md', 'j.md']) expect(inRemote(path)).toBe(await read(path))
    expect(await read('j.md')).toBe('自分\n\n# 日記\n\n相手\n')
    const { backup = '' } = body as SyncResult
    expect(git(root, 'ls-tree', '--name-only', backup).trim().split('\n')).toEqual(['a.md', 'j.md', 'same.md'])
    expect(git(remote, 'branch')).not.toContain('backup')
    // このあとは、ふつうの同期
    await fromOther('x.md', '# X 2\n')
    expect(await sync()).toMatchObject({ ok: true, pulled: ['x.md'] })
  })

  it('同じ名前で中身が違う: 選ぶまで何も変えず、選ぶとつながる', async () => {
    await seed({ 'a.md': '相手\n', 'b.png': 'THEIRS', 'x.md': '# X\n' })
    await plain({ 'a.md': '自分\n', 'b.png': 'MINE' })
    expect(await link()).toMatchObject({ status: 200, body: { ok: false, pushed: false, conflicts: ['a.md', 'b.png'], problem: { code: 'conflict' } } })
    expect(await read('a.md')).toBe('自分\n')
    expect(await exists('x.md')).toBe(false)
    const { conflicts } = (await call('GET', '/api/sync/conflicts')).body as { conflicts: SyncConflict[] }
    const files = conflicts.map((file) => pickSide(file, 'both'))
    expect((await call('POST', '/api/sync/resolve', { files })).body).toMatchObject({ ok: true, pushed: true })
    expect(await read('a.md')).toBe('自分\n\n相手\n')
    expect([await read('b.png'), await read('b (同期先).png')]).toEqual(['MINE', 'THEIRS'])
    expect(inRemote('x.md')).toBe('# X\n')
  })

  it('大文字小文字や文字の組み立てだけが違う名前は、手元の名前の 1 つのノートにする', async () => {
    const [nfc, nfd] = ['が.md'.normalize('NFC'), 'が.md'.normalize('NFD')]
    await seed({ 'Note.md': '相手\n', [nfd]: '同じ\n' })
    await plain({ 'note.md': '自分\n', [nfc]: '同じ\n' })
    expect(await link()).toMatchObject({ body: { ok: false, conflicts: ['note.md'] } })
    const { conflicts } = (await call('GET', '/api/sync/conflicts')).body as { conflicts: SyncConflict[] }
    expect((await call('POST', '/api/sync/resolve', { files: conflicts.map((file) => pickSide(file, 'both')) })).body).toMatchObject({ ok: true })
    expect((await readdir(root)).filter((name) => name.endsWith('.md')).sort()).toEqual(['note.md', nfc].sort())
    expect(await read('note.md')).toBe('自分\n\n相手\n')
  })

  it('ふつうの同期で止まったあとでも、URL を入れ直さずに合わせられる', async () => {
    await seed({ 'x.md': '# X\n' })
    expect(await sync()).toMatchObject({ problem: { code: 'unrelated' } })
    expect(await link({})).toMatchObject({ body: { ok: true, pushed: true } })
    expect(await exists('x.md')).toBe(true)
    // 合わせてよいと決めたのは 1 回だけ。同期先の中身が入れ替わったら、また聞く
    await rm(join(other, '.git'), { recursive: true })
    git(other, 'init', '-q', '-b', 'main')
    git(other, 'add', '-A'); git(other, 'commit', '-qm', 'again'); git(other, 'push', '-qf', remote, 'HEAD:main')
    expect(await sync()).toMatchObject({ problem: { code: 'unrelated' } })
  })

  it('届かない・断るときは、vault に何もしない', async () => {
    await plain({ 'a.md': '# A\n' })
    expect(await link({ remoteUrl: join(base, 'nowhere.git') })).toMatchObject({ status: 400, body: { error: 'not_found' } })
    expect(await link({ remoteUrl: 'http://127.0.0.1:1/v.git' })).toMatchObject({ status: 400, body: { error: 'offline' } })
    expect(await link({ remoteUrl: 'ext::sh -c x' })).toMatchObject({ status: 400, body: { error: 'invalid_remote' } })
    expect(await link({})).toMatchObject({ status: 400, body: { error: 'invalid_remote' } })
    expect(await exists('.git')).toBe(false)
  })

  it('GitHub に送れない大きさのファイルは、記録する前に知らせる', async () => {
    await plain({ 'a.md': '# A\n', '動画.mp4': '' })
    await truncate(join(root, '動画.mp4'), 100 * 1024 * 1024 + 1)
    vi.stubEnv('GIT_CONFIG_COUNT', '1')
    vi.stubEnv('GIT_CONFIG_KEY_0', `url.${remote}.insteadOf`)
    vi.stubEnv('GIT_CONFIG_VALUE_0', 'https://github.com/me/v.git')
    const url = { remoteUrl: 'https://github.com/me/v.git' }
    expect(await link(url)).toMatchObject({ status: 400, body: { error: 'too_large', message: expect.stringContaining('動画.mp4') as unknown } })
    expect(git(root, 'count-objects')).toMatch(/^0 objects/)
    await put('.gitignore', '*.mp4\n')
    expect(await link(url)).toMatchObject({ body: { ok: true, pushed: true } })
  })

  it('記録のある vault とブランチの名前が違うときは、勝手に変えずに直し方を言う', async () => {
    await seed({ 'x.md': '# X\n' })
    git(root, 'add', '-A'); git(root, 'commit', '-qm', 'a'); git(root, 'branch', '-m', 'master')
    expect(await link()).toMatchObject({ status: 400, body: { error: 'branch_differs', message: expect.stringContaining('git branch -m main') as unknown } })
    expect(git(remote, 'branch').trim()).toBe('* main')
  })

  it('ほかのリポジトリの中の vault は、つながない', async () => {
    await ctx.fiber.dispose()
    git(base, 'init', '-q', join(base, 'parent'))
    root = join(base, 'parent', 'vault')
    await mkdir(root)
    await start()
    expect(await link()).toMatchObject({ status: 400, body: { error: 'nested_repo' } })
    expect(await exists('.git')).toBe(false)
  })

  it('書き込みを制限したサーバーでは、つながない', async () => {
    await plain({})
    await ctx.fiber.dispose()
    await start('append-only')
    expect((await link()).status).toBe(403)
    expect(await exists('.git')).toBe(false)
  })
})

describe('触ってはいけないもの', () => {
  it('親のフォルダがリポジトリでも、そちらには何もしない', async () => {
    const parent = join(base, 'parent')
    git(base, 'init', '-q', '-b', 'main', parent)
    await ctx.fiber.dispose()
    root = join(parent, 'vault')
    await mkdir(root)
    await put('a.md', '# A\n')
    await start()
    expect(await status()).toMatchObject({ ready: false, problem: { code: 'no_repo' } })
    expect(await sync()).toMatchObject({ ok: false, problem: { code: 'no_repo' } })
    expect(await call('PUT', '/api/sync/config', { remoteUrl: remote })).toMatchObject({ status: 400, body: { error: 'no_repo' } })
    expect(git(parent, 'status', '--porcelain', '-uall')).toContain('vault/a.md')
    expect(git(parent, 'remote')).toBe('')
  })

  it('.loamium は、.gitignore で許してあっても送らない', async () => {
    await mkdir(join(root, '.loamium'), { recursive: true })
    await put('.loamium/agent.json', '{"apiKey":"SECRET"}')
    await put('.gitignore', '!.loamium/\n')
    expect(await sync()).toMatchObject({ ok: true })
    expect(git(remote, 'ls-tree', '-r', '--name-only', 'main')).not.toContain('.loamium')
    // ノートと一緒に送られるファイルは書き換えない
    expect(await read('.gitignore')).toBe('!.loamium/\n')
  })

  it('.loamium がもう git に入っていたら、送らずに止める', async () => {
    await mkdir(join(root, '.loamium'), { recursive: true })
    await put('.loamium/agent.json', '{"apiKey":"SECRET"}')
    git(root, 'add', '-f', '.loamium/agent.json')
    git(root, 'commit', '-qm', 'うっかり')
    expect(await sync()).toMatchObject({ ok: false, pushed: false, problem: { code: 'private_tracked' } })
    expect(git(remote, 'branch')).toBe('')
  })

  it('同期先の .loamium は受け取らない (権限を書き換えられない)', async () => {
    await pair()
    await put('.loamium/agent.json', '{"permissions":["read"]}')
    await mkdir(join(other, '.loamium'))
    await fromOther('.loamium/agent.json', '{"permissions":"full"}')
    expect(await sync()).toMatchObject({ ok: false, problem: { code: 'private_tracked' } })
    expect(await read('.loamium/agent.json')).toBe('{"permissions":["read"]}')
  })

  it('つながりのない履歴どうしは混ぜない', async () => {
    git(base, 'init', '-q', '-b', 'main', other)
    git(other, 'remote', 'add', 'origin', remote)
    await put('x.md', '# X\n', other)
    git(other, 'add', '-A'); git(other, 'commit', '-qm', 'x'); git(other, 'push', '-q', 'origin', 'main')
    expect(await sync()).toMatchObject({ ok: false, pushed: false, problem: { code: 'unrelated' } })
    await expect(stat(join(root, 'x.md'))).rejects.toThrow()
    expect(git(remote, 'ls-tree', '--name-only', 'main')).toBe('x.md\n')
  })

  it('空の vault なら、同期先の中身がそのまま入る', async () => {
    await pair()
    await ctx.fiber.dispose()
    root = join(base, 'empty')
    git(base, 'init', '-q', '-b', 'main', root)
    await start()
    await call('PUT', '/api/sync/config', { remoteUrl: remote })
    const result = await sync()
    expect(result).toMatchObject({ ok: true, committed: false, pushed: false })
    expect(result.pulled).toContain('日本語 ノート.md')
    expect(await read('日本語 ノート.md')).toBe('# 日本語\n')
  })

  it('人の git の操作が途中なら、手を出さない', async () => {
    await pair()
    await writeFile(join(root, '.git/MERGE_HEAD'), git(root, 'rev-parse', 'HEAD'))
    await put('c.md', '# C\n')
    expect(await sync()).toMatchObject({ ok: false, committed: false, problem: { code: 'in_progress' } })
  })

  it('同期先が断ったら、その理由を出す', async () => {
    await writeFile(join(remote, 'hooks/pre-receive'), '#!/bin/sh\necho "大きすぎます" >&2\nexit 1\n')
    await chmod(join(remote, 'hooks/pre-receive'), 0o755)
    const result = await sync()
    expect(result).toMatchObject({ ok: false, pushed: false, problem: { code: 'rejected' } })
    expect(result.problem?.detail).toContain('大きすぎます')
  })
})

describe('設定', () => {
  it('使えない同期先は断る', async () => {
    for (const url of ['', '--upload-pack=x', 'ext::sh -c id', 'https://me:secret@example.com/v.git', 'a b', 'vault']) {
      expect(remoteProblem(url), url).not.toBeNull()
      expect((await call('PUT', '/api/sync/config', { remoteUrl: url })).status, url).toBe(400)
    }
    for (const url of ['https://github.com/me/v.git', 'https://me@example.com/v.git', 'git@github.com:me/v.git', 'ssh://git@h/v', 'file:///x/v.git', '/x/v.git']) {
      expect(remoteProblem(url), url).toBeNull()
    }
    expect(redact("fatal: 'https://me:secret@example.com/v.git'")).toBe("fatal: 'https://me:***@example.com/v.git'")
  })

  it('トークンは本人だけが読めるファイルに置き、応答にも .git/config にも出さない', async () => {
    const saved = await call('PUT', '/api/sync/config', { remoteUrl: 'https://example.com/v.git', token: 'tok-123' })
    expect(saved.body).toMatchObject({ hasToken: true, remoteUrl: 'https://example.com/v.git' })
    expect(JSON.stringify(saved.body)).not.toContain('tok-123')
    expect((await stat(join(root, '.loamium/sync-credentials.json'))).mode & 0o777).toBe(0o600)
    expect(await read('.git/config')).not.toContain('tok-123')
    // 同期先だけを差し替えて、トークンを別の所へ送らせることはできない
    expect(await call('PUT', '/api/sync/config', { remoteUrl: 'https://evil.example/v.git' })).toMatchObject({ status: 400, body: { error: 'token_required' } })
    expect((await call('PUT', '/api/sync/config', { token: '' })).body).toMatchObject({ hasToken: false })
    expect(await readdir(join(root, '.loamium'))).not.toContain('sync-credentials.json')
  })

  it('認証で断られたら、つながらないのとは分けて知らせる。http にはトークンを送らない', async () => {
    const seen: (string | undefined)[] = []
    const server = createServer((req, res) => {
      seen.push(req.headers.authorization)
      res.writeHead(401, { 'www-authenticate': 'Basic realm="x"' }).end()
    })
    await new Promise<void>((done) => { server.listen(0, '127.0.0.1', done) })
    try {
      await call('PUT', '/api/sync/config', { remoteUrl: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/v.git`, token: 'tok-123' })
      expect(await sync()).toMatchObject({ ok: false, problem: { code: 'auth' } })
      expect(seen.length).toBeGreaterThan(0)
      expect(seen.filter((value) => value !== undefined)).toEqual([])
    } finally {
      server.close()
    }
  })
})

describe('権限と記録', () => {
  it('エージェントは「同期する」の権限があるときだけ動かせ、同期先は変えられない', async () => {
    await expect(ctx.tools.invoke('sync_now', {}, ['read', 'note_edit'])).rejects.toThrow('権限がありません')
    expect(await ctx.tools.invoke('sync_now', {}, ['read', 'sync'])).toMatchObject({ ok: true, pushed: true })
    expect(JSON.stringify(await ctx.tools.invoke('sync_status', {}, ['read']))).not.toContain('remote')
    expect(ctx.tools.list().map((tool) => tool.name).filter((name) => name.startsWith('sync'))).toEqual(['sync_status', 'sync_now'])
  })

  it('見せない場所の名前は、エージェントへの結果に出さない', async () => {
    await pair()
    await put('.loamium/agent-privacy.json', '{"deny":["秘密"]}')
    await mkdir(join(other, '秘密'))
    await fromOther('秘密/x.md', '# X\n')
    expect(await ctx.tools.invoke('sync_now', {}, ['read', 'sync'])).toMatchObject({ ok: true, pulled: [] })
    expect(await read('秘密/x.md')).toBe('# X\n')
    expect(JSON.stringify(await ctx.tools.invoke('sync_status', {}, ['read']))).not.toContain('秘密')
  })

  it('full でなければ同期しない。したことは監査ログに残る', async () => {
    await pair()
    expect(await read('.loamium/audit.log')).toMatch(/"op":"sync","path":"","committed":true,"pulled":0,"pushed":true/)
    await ctx.fiber.dispose()
    await start('append-only')
    expect((await call('POST', '/api/sync/now')).status).toBe(403)
    expect((await call('POST', '/api/sync/resolve', { files: [] })).status).toBe(403)
    expect((await call('PUT', '/api/sync/config', { token: 'x' })).status).toBe(403)
  })
})

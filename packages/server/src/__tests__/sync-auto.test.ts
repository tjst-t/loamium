/** @vitest-environment node */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from 'cordis'
import { AutoSync, PULL_MS, QUIET_MS, RETRY_MS } from '@loamium/features/sync/auto'
import { syncOf } from '@loamium/features/sync/server'
import { createApp } from '../app'

/** 本物の git と、進めた時刻で確かめる。時計 (setInterval) は止めて、手で刻む */
let base: string
let remote: string
let root: string
let other: string
let ctx: Context
const autos: AutoSync[] = []

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const start = async (mode: 'full' | 'read-only' = 'full'): Promise<void> => {
  autos.length = 0
  ctx = await createApp({ vaultRoot: root, port: 0, hostname: '127.0.0.1', logLevel: 0, mode })
  // 外からの変更の監視が始まる前に書くと、起動したときの走査とまざる
  await new Promise<void>((done) => { ctx.inject(['watcher'], (c) => { void c.watcher.ready.then(done) }) })
}
const tick = async (later = 0): Promise<void> => { await autos[0]?.tick(Date.now() + later) }
const sent = (path: string): string | null => {
  try { return git(remote, 'show', `main:${path}`) } catch { return null }
}
const other2 = async (path: string, text: string): Promise<void> => {
  git(other, 'pull', '-q', '--rebase', 'origin', 'main')
  await writeFile(join(other, path), text)
  git(other, 'add', '-A')
  git(other, 'commit', '-qm', 'other')
  git(other, 'push', '-q', 'origin', 'HEAD:main')
}
const runs = (): ReturnType<typeof vi.spyOn> => vi.spyOn(syncOf(ctx), 'now')

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setInterval'] })
  vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null')
  vi.stubEnv('GIT_CONFIG_SYSTEM', '/dev/null')
  const original = AutoSync.prototype.start
  vi.spyOn(AutoSync.prototype, 'start').mockImplementation(function (this: AutoSync) { autos.push(this); original.call(this) })
  base = await realpath(await mkdtemp(join(tmpdir(), 'loamium-auto-test-')))
  remote = join(base, 'remote.git')
  root = join(base, 'vault')
  other = join(base, 'other')
  git(base, 'init', '-q', '--bare', '-b', 'main', remote)
  git(base, 'init', '-q', '-b', 'main', root)
  git(root, 'remote', 'add', 'origin', remote)
  await writeFile(join(root, 'a.md'), '# A\n\n1\n')
  await start()
})
afterEach(async () => {
  await ctx.fiber.dispose()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.useRealTimers()
  await rm(base, { recursive: true, force: true })
})

/** 自動を入れて、1 回目を済ませる */
const on = async (): Promise<void> => {
  await syncOf(ctx).configure({ auto: true })
  await tick()
  git(base, 'clone', '-q', remote, other)
}

describe('自動の同期', () => {
  it('既定は切。入れるとすぐ始まり、起動し直しても続く', async () => {
    await tick(PULL_MS * 10)
    expect(sent('a.md')).toBeNull()
    await on()
    expect(sent('a.md')).toBe('# A\n\n1\n')
    await other2('b.md', '# B\n')
    await ctx.fiber.dispose()
    await start()
    await tick()
    expect(await readFile(join(root, 'b.md'), 'utf8')).toBe('# B\n')
  })

  it('編集が止まったら送る。書いている間は待つ', async () => {
    await on()
    await ctx.vault.write('c.md', '# C\n')
    await tick(QUIET_MS - 5000)
    expect(sent('c.md')).toBeNull()
    await tick(QUIET_MS + 1000)
    expect(sent('c.md')).toBe('# C\n')
  })

  it('受け取った変更で、また同期を始めない', async () => {
    await on()
    await other2('b.md', '# B\n')
    await tick(PULL_MS + 1000)
    expect(await readFile(join(root, 'b.md'), 'utf8')).toBe('# B\n')
    // 監視からも同じ変更が届く
    await new Promise((done) => { setTimeout(done, 500) })
    const now = runs()
    await tick(QUIET_MS + 1000)
    await tick(QUIET_MS + 6000)
    expect(now).not.toHaveBeenCalled()
  })

  it('ぶつかったら休み、そのノートを直すとやり直す', async () => {
    await on()
    await other2('a.md', '# A\n\n相手\n')
    await ctx.vault.write('a.md', '# A\n\n自分\n')
    await new Promise((done) => { setTimeout(done, 500) }) // 監視からの知らせも届き終わるまで
    await tick(QUIET_MS + 1000)
    expect(syncOf(ctx).last?.problem?.code).toBe('conflict')

    const now = runs()
    await ctx.vault.write('別.md', '# 別\n')
    await tick(PULL_MS * 10)
    expect(now).not.toHaveBeenCalled()
    await ctx.vault.write('a.md', '# A\n\n相手\n')
    await tick(QUIET_MS + 1000)
    expect(syncOf(ctx).last?.ok).toBe(true)
    expect(sent('別.md')).toBe('# 別\n')
  })

  it('つながらないときは間隔を空けてやり直し、つながったら送る', async () => {
    await on()
    git(root, 'remote', 'set-url', 'origin', 'http://127.0.0.1:1/x.git')
    await ctx.vault.write('c.md', '# C\n')
    await tick(QUIET_MS + 1000)
    expect(syncOf(ctx).last?.problem?.code).toBe('offline')
    const now = runs()
    await tick(RETRY_MS - 5000)
    expect(now).toHaveBeenCalledTimes(0)
    await tick(RETRY_MS + 1000)
    expect(now).toHaveBeenCalledTimes(1)
    await tick(RETRY_MS + 1000) // 2 回目は倍待つ
    expect(now).toHaveBeenCalledTimes(1)
    git(root, 'remote', 'set-url', 'origin', remote)
    await tick(RETRY_MS * 2 + 1000)
    expect(sent('c.md')).toBe('# C\n')
  })

  it('終わるときに、残りを送る', async () => {
    await on()
    await ctx.vault.write('c.md', '# C\n')
    await ctx.fiber.dispose()
    expect(sent('c.md')).toBe('# C\n')
  })

  it('エージェントが書いた変更も、人の同期として送る', async () => {
    await on()
    await ctx.tools.invoke('write_note', { path: 'a.md', content: '# AI\n' }, ['read', 'note_create', 'note_edit'])
    await tick(QUIET_MS + 1000)
    expect(sent('a.md')).toBe('# AI\n')
    const log = (await readFile(join(root, '.loamium/audit.log'), 'utf8')).trim().split('\n')
    expect(log.filter((line) => line.includes('"op":"sync"')).at(-1)).not.toContain('agent')
  })

  it('何も無い同期は、監査ログに書き足さない', async () => {
    await on()
    const before = await readFile(join(root, '.loamium/audit.log'), 'utf8')
    await tick(PULL_MS + 1000)
    await tick(PULL_MS * 2)
    expect(await readFile(join(root, '.loamium/audit.log'), 'utf8')).toBe(before)
  })

  it('full でなければ動かない。同期先が無いと入れられない', async () => {
    await on()
    git(root, 'remote', 'remove', 'origin')
    await expect(syncOf(ctx).configure({ auto: true })).rejects.toThrow('同期先')
    git(root, 'remote', 'add', 'origin', remote)
    await ctx.fiber.dispose()
    await start('read-only')
    await writeFile(join(root, 'e.md'), '# E\n')
    await tick(PULL_MS * 10)
    expect(sent('e.md')).toBeNull()
  })
})

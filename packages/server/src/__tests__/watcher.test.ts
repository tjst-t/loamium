/** @vitest-environment node */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from 'cordis'
import { createApp } from '../app'

let root: string
let ctx: Context
let seen: string[]

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'loamium-watch-'))
  await writeFile(join(root, 'a.md'), '# a\n')
  ctx = await createApp({ vaultRoot: root, port: 0, hostname: '127.0.0.1', logLevel: 0 })
  await ctx.watcher.ready
  seen = []
  ctx.on('vault/change', (path, op) => { seen.push(`${op} ${path}`) })
})
afterEach(async () => {
  await ctx.fiber.dispose()
  await rm(root, { recursive: true, force: true })
})
const until = (check: () => void): Promise<void> => vi.waitFor(check, { timeout: 4000, interval: 30 })

describe('vault の外からの変更 (task #46)', () => {
  it('足す・書き換える・名前を変える・消すのすべてに索引が追従する', async () => {
    await mkdir(join(root, '日誌'))
    await writeFile(join(root, '日誌/外.md'), '# 外\n')
    await until(() => { expect(ctx.noteIndex.paths().sort()).toEqual(['a.md', '日誌/外.md']) })
    await writeFile(join(root, 'a.md'), '# 書き換え\n')
    await until(() => { expect(seen).toContain('upsert a.md') })
    await rename(join(root, 'a.md'), join(root, 'b.md'))
    await until(() => { expect(ctx.noteIndex.paths().sort()).toEqual(['b.md', '日誌/外.md']) })
    await rm(join(root, '日誌'), { recursive: true })
    await until(() => { expect(ctx.noteIndex.paths()).toEqual(['b.md']) })
  })

  it('隠しフォルダ (監査ログ・git) では起きない', async () => {
    await mkdir(join(root, '.git'))
    await writeFile(join(root, '.git/HEAD'), 'x')
    await ctx.vault.createFolder('印') // 監査ログに追記される
    await until(() => { expect(seen).toContain('upsert 印') })
    expect(seen.filter((line) => line.includes('/.') || line.includes(' .'))).toEqual([])
  })

  it('GET /api/events に流れ、切れたら後始末する', async () => {
    const abort = new AbortController()
    const res = await (ctx.http.fetch(
      new Request('http://test/api/events', { signal: abort.signal })) as Promise<Response>)
    expect(res.headers.get('content-type')).toContain('text/event-stream')
    const reader = (res.body as ReadableStream<Uint8Array>).getReader()
    let text = ''
    const read = (async () => {
      while (!text.includes('外.md')) {
        const { value, done } = await reader.read()
        if (done) return
        text += new TextDecoder().decode(value)
      }
    })()
    await writeFile(join(root, '外.md'), '# 外\n')
    await read
    expect(text).toContain('data: {"type":"notes_changed","path":"外.md","op":"upsert"}\n\n')
    expect(ctx.sse.clientCount).toBe(1)
    await reader.cancel()
    abort.abort()
    await until(() => { expect(ctx.sse.clientCount).toBe(0) })
  })
})

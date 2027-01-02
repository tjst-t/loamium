import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import type { Context } from 'cordis'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../app'
import { findUi } from '../plugins/ui-files'

/** 画面を API と同じサーバーから配る (task #48) */
let base: string
let ctx: Context
const get = (path: string, init?: RequestInit): Promise<Response> =>
  Promise.resolve(ctx.http.fetch(new Request(`http://localhost${path}`, init)))

beforeAll(async () => {
  base = mkdtempSync(join(tmpdir(), 'loamium-ui-'))
  mkdirSync(join(base, 'ui/assets'), { recursive: true })
  mkdirSync(join(base, 'vault'))
  writeFileSync(join(base, 'ui/index.html'), '<div id="root"></div>')
  writeFileSync(join(base, 'ui/assets/app-1a2b.js'), 'console.log("画面")')
  writeFileSync(join(base, 'ui/icon.png'), new Uint8Array([137, 80, 78, 71]))
  writeFileSync(join(base, 'ui/.env'), 'SECRET=1')
  writeFileSync(join(base, 'vault/秘密.md'), '外の中身')
  writeFileSync(join(base, 'outside.txt'), '外の中身')
  ctx = await createApp({ vaultRoot: join(base, 'vault'), port: 0, hostname: '127.0.0.1', logLevel: 0, uiDir: join(base, 'ui') })
})
afterAll(async () => {
  await ctx.fiber.dispose()
  rmSync(base, { recursive: true, force: true })
})

describe('画面を配る', () => {
  it('/ は index.html。更新がすぐ出るように、毎回確かめさせる', async () => {
    const res = await get('/?path=a.md')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(res.headers.get('cache-control')).toBe('no-cache')
    expect(await res.text()).toContain('id="root"')
  })

  it('assets/ は長く控えさせ、種類を付ける', async () => {
    const res = await get('/assets/app-1a2b.js')
    expect(res.headers.get('cache-control')).toContain('immutable')
    expect(res.headers.get('content-type')).toContain('text/javascript')
    expect(await res.text()).toBe('console.log("画面")')
  })

  it('縮めて送れる相手には縮める。画像はそのまま', async () => {
    const gz = { headers: { 'accept-encoding': 'gzip, br' } }
    const js = await get('/assets/app-1a2b.js', gz)
    expect(js.headers.get('content-encoding')).toBe('gzip')
    expect(gunzipSync(new Uint8Array(await js.arrayBuffer())).toString()).toBe('console.log("画面")')
    const png = await get('/icon.png', gz)
    expect(png.headers.get('content-encoding')).toBeNull()
    expect((await png.arrayBuffer()).byteLength).toBe(4)
  })

  it('変わっていなければ 304。作り直したら新しいものを返す', async () => {
    const first = await get('/')
    const etag = first.headers.get('etag') ?? ''
    expect((await get('/', { headers: { 'if-none-match': etag } })).status).toBe(304)
    writeFileSync(join(base, 'ui/index.html'), '<div id="root">新しい画面</div>')
    const next = await get('/', { headers: { 'if-none-match': etag } })
    expect(next.status).toBe(200)
    expect(await next.text()).toContain('新しい画面')
  })

  it.each([
    '/%2e%2e%2foutside.txt', '/..%2foutside.txt', '/assets/..%2f..%2foutside.txt', '/%2e%2e%5coutside.txt',
    '/.env', '/%2eenv', '/assets', '/%00', '/%zz', '/assets/app-old.js', '/秘密.md',
  ])('画面のフォルダの外・隠しファイル・無いものは 404: %s', async (path) => {
    const res = await get(path)
    expect(res.status).toBe(404)
    expect(await res.text()).not.toMatch(/外の中身|SECRET/)
  })

  it('API はそのまま。無い API に画面を返さない', async () => {
    expect(await (await get('/api/health')).json()).toMatchObject({ ok: true, version: expect.any(String) as string })
    expect((await get('/api/nothing')).status).toBe(404)
    expect((await get('/', { method: 'POST' })).status).toBe(404)
  })
})

describe('画面の場所', () => {
  it('指定 → 実行ファイルの隣の ui/ → 無し (API だけ)', () => {
    expect(findUi(join(base, 'ui'), '/nowhere/bun')).toBe(join(base, 'ui'))
    expect(findUi(undefined, join(base, 'loamium-server'))).toBe(join(base, 'ui'))
    expect(findUi('', '/nowhere/bun')).toBeNull()
  })

  it('指定した場所に画面が無ければ、黙って続けない', () => {
    expect(() => findUi(join(base, 'vault'), '/nowhere/bun')).toThrow('LOAMIUM_UI_DIST')
  })
})

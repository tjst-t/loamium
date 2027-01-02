import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from 'cordis'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../app'
import { hostAllowed, parseAllowedHosts } from '../plugins/guard'

/** ほかのサイトの画面から触らせない (task #91) */
let root: string
let ctx: Context
const send = (method: string, path: string, headers: Record<string, string>): Promise<Response> =>
  Promise.resolve(ctx.http.fetch(new Request(`http://localhost:3000${path}`, {
    method, headers, ...(method === 'GET' ? {} : { body: 'x' }),
  })))

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'loamium-guard-'))
  writeFileSync(join(root, 'a.md'), '秘密')
  ctx = await createApp({ vaultRoot: root, port: 0, hostname: '127.0.0.1', logLevel: 0, allowedHosts: ['notes.example.com'] })
})
afterAll(async () => {
  await ctx.fiber.dispose()
  rmSync(root, { recursive: true, force: true })
})

describe('開いてよい名前', () => {
  it.each([
    'localhost:3000', 'LOCALHOST', 'localhost.', 'app.localhost:3000', '127.0.0.1:3000', '192.168.1.5', '[::1]:3000', hostname(), `${hostname()}.local:3000`,
  ])('%s は設定なしで開ける', (host) => { expect(hostAllowed(host, [])).toBe(true) })

  it.each(['evil.example', 'localhost.evil.example', '127.0.0.1.evil.example', 'evillocalhost', '', 'a b'])(
    '%s は開けない', (host) => { expect(hostAllowed(host, [])).toBe(false) })

  it('許した名前だけが増える。先頭の . はその下の全部', () => {
    const allowed = parseAllowedHosts(' Notes.example.com , .ts.net,')
    for (const host of ['notes.example.com', 'ts.net', 'my.tail.ts.net:443']) expect(hostAllowed(host, allowed)).toBe(true)
    for (const host of ['example.com', 'x.notes.example.com', 'evilts.net']) expect(hostAllowed(host, allowed)).toBe(false)
    expect(hostAllowed('何でも.example', parseAllowedHosts('all'))).toBe(true)
    expect(parseAllowedHosts(undefined)).toEqual([])
  })

  it('知らない名前では、中身も画面も返さない。直し方を出す', async () => {
    const res = await send('GET', '/api/notes/a.md', { host: 'evil.example' })
    expect(res.status).toBe(403)
    const text = await res.text()
    expect(text).toContain('LOAMIUM_ALLOWED_HOSTS=evil.example')
    expect(text).not.toContain('秘密')
    expect((await send('GET', '/', { host: 'evil.example' })).status).toBe(403)
    expect((await send('GET', '/api/notes/a.md', { host: 'notes.example.com' })).status).toBe(200)
  })
})

describe('ほかのサイトの画面', () => {
  const other = 'https://evil.example'
  it.each([
    ['POST', '/api/notes/x.md', { 'sec-fetch-site': 'cross-site', origin: other }],
    ['POST', '/api/notes/x.md', { 'sec-fetch-site': 'same-site' }],
    ['POST', '/api/notes/x.md', { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' }],
    ['POST', '/api/notes/x.md', { origin: other }],
    ['POST', '/api/notes/x.md', { origin: 'null' }],
    ['POST', '/api/notes/x.md', { origin: 'http://localhost:9999' }],
    ['DELETE', '/api/notes/a.md', { origin: other }],
    ['GET', '/api/journal', { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'no-cors' }],
  ])('%s %s %o は断り、何も変えない', async (method, path, headers) => {
    const res = await send(method, path, { host: 'localhost:3000', ...headers })
    expect(res.status).toBe(403)
    expect(await res.json()).toMatchObject({ error: 'forbidden_origin' })
    expect(existsSync(join(root, 'x.md'))).toBe(false)
    expect(existsSync(join(root, 'a.md'))).toBe(true)
    expect(existsSync(join(root, 'journals'))).toBe(false)
  })

  it.each<[string, Record<string, string>]>([
    ['CLI や curl (どちらのヘッダも無い)', {}],
    ['自分の画面', { 'sec-fetch-site': 'same-origin', origin: 'http://localhost:3000' }],
    ['自分の画面 (Sec-Fetch-Site が付かない LAN の http)', { host: '192.168.1.5:3000', origin: 'http://192.168.1.5:3000' }],
    ['Host を書き換える https のプロキシの後ろ', { 'sec-fetch-site': 'same-origin', origin: 'https://notes.example.com' }],
    ['Host を書き換える http のプロキシの後ろ', { origin: 'http://notes.example.com', 'x-forwarded-host': 'notes.example.com' }],
  ])('%s からは書ける', async (_name, headers) => {
    expect((await send('POST', '/api/notes/ok.md', { host: 'localhost:3000', ...headers })).status).toBe(200)
  })

  it('ほかのサイトに貼ったリンクからは開ける', async () => {
    const link = { host: 'localhost:3000', 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' }
    expect((await send('GET', '/api/notes/a.md', link)).status).toBe(200)
  })
})

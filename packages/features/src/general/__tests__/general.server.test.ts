/** @vitest-environment node */
/** 全体の設定 (task #87)。ほかの設定を壊さない / 変なものは保存しない / フォルダの移動に付いていく */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from 'cordis'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '@loamium/server/src/app'

let root: string
let ctx: Context
const call = async (path: string, method = 'GET', body?: unknown): Promise<{ status: number; body: unknown }> => {
  const response = await (ctx.http.fetch(new Request(`http://test${path}`, {
    method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  })) as Promise<Response>)
  return { status: response.status, body: await response.json() }
}
const get = async (): Promise<unknown> => (await call('/api/settings/general')).body
const put = (body: unknown): ReturnType<typeof call> => call('/api/settings/general', 'PUT', body)
const file = (): Promise<string> => readFile(join(root, 'system/settings.yaml'), 'utf8')
const write = (text: string): Promise<void> => writeFile(join(root, 'system/settings.yaml'), text)

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'loamium-general-'))
  await mkdir(join(root, 'system'))
  await mkdir(join(root, '箱/中'), { recursive: true })
  await writeFile(join(root, '箱/中/a.md'), '# a\n')
  ctx = await createApp({ vaultRoot: root, port: 0, hostname: '127.0.0.1', logLevel: 0 })
})
afterEach(async () => {
  await ctx.fiber.dispose()
  await rm(root, { recursive: true, force: true })
})

describe('全体の設定', () => {
  it('無くても壊れていても既定で読め、壊れたファイルは書き換えない', async () => {
    const fallback = { theme: 'system', newNoteFolder: null }
    expect(await get()).toEqual(fallback)
    await write('theme: [')
    expect(await get()).toEqual(fallback)
    expect((await put({ theme: 'dark' })).status).toBe(409)
    expect(await file()).toBe('theme: [')
    await write('theme: blue\ndefaultFolder: ../外\n')
    expect(await get()).toEqual(fallback)
  })

  it('渡したものだけを変え、ほかの設定とコメントを残す。既定に戻すと消える', async () => {
    await write('# 手で書いた\ntasks: {}\n')
    expect((await put({ theme: 'dark' })).body).toEqual({ theme: 'dark', newNoteFolder: null })
    expect((await put({ newNoteFolder: '/箱/中/' })).body).toEqual({ theme: 'dark', newNoteFolder: '箱/中' })
    expect(await file()).toBe('# 手で書いた\ntasks: {}\ntheme: dark\ndefaultFolder: 箱/中\n')
    expect((await put({ newNoteFolder: '' })).body).toEqual({ theme: 'dark', newNoteFolder: '' })
    await put({ theme: 'system', newNoteFolder: null })
    expect(await file()).toBe('# 手で書いた\ntasks: {}\n')
  })

  it('使えない値は断る', async () => {
    for (const body of [{}, null, { theme: 'blue' }, { newNoteFolder: '../外' }, { newNoteFolder: '.loamium' }, { newNoteFolder: 3 }]) {
      expect((await put(body)).status, JSON.stringify(body)).toBe(400)
    }
  })

  it('フォルダの名前を変えると付いていく。ほかのフォルダでは変わらない', async () => {
    await put({ newNoteFolder: '箱/中' })
    await call('/api/move', 'POST', { from: '箱', to: '棚' })
    expect(await get()).toMatchObject({ newNoteFolder: '棚/中' })
    await call('/api/move', 'POST', { from: '棚/中/a.md', to: '棚/b.md' })
    expect(await get()).toMatchObject({ newNoteFolder: '棚/中' })
  })
})

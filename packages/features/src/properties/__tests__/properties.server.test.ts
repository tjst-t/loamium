/** @vitest-environment node */
/**
 * frontmatter プロパティの REST (task #17)。
 * 肝は **1 キーずつ書く**こと: ノート全体を送らないので、別の書き手が足したキーを巻き戻さない。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from 'cordis'
import { createApp } from '@loamium/server/src/app'

let root: string
let ctx: Context
const call = (path: string, init?: RequestInit): Promise<Response> =>
  ctx.http.fetch(new Request(`http://test${path}`, init)) as Promise<Response>

const NOTE = '---\ntitle: 走り書き\ndone: false\n---\n\n本文。\n'

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'loamium-props-'))
  await writeFile(join(root, 'a.md'), NOTE)
  await writeFile(join(root, 'b.md'), '---\ntitle: b\n---\n')
  ctx = await createApp({ vaultRoot: root, port: 0, hostname: '127.0.0.1', logLevel: 0 })
})
afterEach(async () => {
  await ctx.fiber.dispose()
  await rm(root, { recursive: true, force: true })
})

const put = (body: unknown): Promise<Response> => call('/api/properties', {
  method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
})
const read = (name: string): Promise<string> => readFile(join(root, name), 'utf8')

describe('REST: properties', () => {
  it('GET /api/properties は型つきで返す', async () => {
    const body = (await (await call('/api/properties?path=a.md')).json()) as { properties: unknown }
    expect(body.properties).toEqual([
      { key: 'title', type: 'text', value: '走り書き' },
      { key: 'done', type: 'boolean', value: false },
    ])
  })

  it('GET /api/properties/keys は vault 全体のキーを多い順に返す', async () => {
    const body = (await (await call('/api/properties/keys')).json()) as { keys: { key: string; count: number }[] }
    expect(body.keys).toEqual([
      { key: 'title', type: 'text', count: 2 },
      { key: 'done', type: 'boolean', count: 1 },
    ])
  })

  it('PUT は 1 キーだけ書き換え、本文と他の行を残す', async () => {
    expect((await put({ path: 'a.md', key: 'done', type: 'boolean', value: true })).status).toBe(200)
    expect(await read('a.md')).toBe('---\ntitle: 走り書き\ndone: true\n---\n\n本文。\n')
  })

  it('PUT で追加・改名・削除ができる', async () => {
    await put({ path: 'a.md', key: 'count', type: 'number', value: 3 })
    expect(await read('a.md')).toContain('count: 3')
    await put({ path: 'a.md', key: 'count', renameTo: 'ページ数' })
    expect(await read('a.md')).toContain('ページ数: 3')
    await put({ path: 'a.md', key: 'ページ数', remove: true })
    expect(await read('a.md')).not.toContain('ページ数')
  })

  it('path と key は必須', async () => {
    expect((await put({ key: 'x' })).status).toBe(400)
    expect((await put({ path: 'a.md' })).status).toBe(400)
  })

  it('vault の外は触れない (%2e%2e%2f も含む)', async () => {
    expect((await put({ path: '../outside.md', key: 'x', type: 'text', value: 'y' })).status).toBeGreaterThanOrEqual(400)
    expect((await call(`/api/properties?path=${encodeURIComponent('../outside.md')}`)).status).toBeGreaterThanOrEqual(400)
  })
})

describe('REST: property-types (task #60)', () => {
  const save = (body: unknown): Promise<Response> => call('/api/property-types', {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  const types = async (): Promise<unknown> => ((await (await call('/api/property-types')).json()) as { types: unknown }).types
  const settings = (text: string): Promise<void> => mkdir(join(root, 'system'), { recursive: true }).then(() => writeFile(join(root, 'system/settings.yaml'), text))

  it('種類を決めると、どのノートでもその種類で返り、ノートのファイルは変わらない', async () => {
    expect((await save({ key: 'title', type: 'select', options: ['b', { value: 'c', color: 'red' }] })).status).toBe(200)
    const body = (await (await call('/api/properties?path=b.md')).json()) as { properties: unknown }
    expect(body.properties).toEqual([{ key: 'title', type: 'select', value: 'b' }])
    expect(await read('a.md')).toBe(NOTE)
    expect(await read('system/settings.yaml')).toBe(
      'properties:\n  title:\n    type: select\n    options:\n      - b\n      - value: c\n        color: red\n')
  })

  it('ほかの設定・コメント・読めない定義は残る', async () => {
    await settings('# 語彙\ntasks:\n  status:\n    - { key: a, label: A }\nproperties:\n  x: { type: 未来の種類 } # 後で\n')
    await save({ key: 'y', type: 'star' })
    const text = await read('system/settings.yaml')
    for (const part of ['# 語彙', '- { key: a, label: A }', 'x: { type: 未来の種類 } # 後で', 'y:\n    type: star']) expect(text).toContain(part)
  })

  it('コメントだけの設定ファイルにも足せる', async () => {
    await settings('# ここに設定を書く\n')
    expect((await save({ key: 'y', type: 'star' })).status).toBe(200)
    expect(await read('system/settings.yaml')).toContain('# ここに設定を書く')
    expect(await types()).toEqual({ y: { type: 'star' } })
  })

  it('種類だけを変えても選択肢は残り、空を渡せば消える。null で定義ごと消える', async () => {
    await save({ key: 'k', type: 'select', options: ['a'] })
    await save({ key: 'k', type: 'multi-select' })
    expect(await types()).toEqual({ k: { type: 'multi-select', options: [{ value: 'a' }] } })
    await save({ key: 'k', type: 'select', options: [] })
    expect(await types()).toEqual({ k: { type: 'select' } })
    await save({ key: 'k', type: null })
    expect(await types()).toEqual({})
  })

  it('旧版の定義を読み、初めて書くときに一緒に移す', async () => {
    await mkdir(join(root, '.loamium'), { recursive: true })
    await writeFile(join(root, '.loamium/property-types.json'), '{"済":{"type":"checkbox"},"格":{"type":"select","options":["甲"]}}')
    expect(await types()).toEqual({ 済: { type: 'boolean' }, 格: { type: 'select', options: [{ value: '甲' }] } })
    await save({ key: '済', type: null })
    expect(await types()).toEqual({ 格: { type: 'select', options: [{ value: '甲' }] } })
  })

  it('壊れた設定ファイルは上書きせずに断る。読むほうは使い続けられる', async () => {
    await settings('tasks: [\n')
    expect((await save({ key: 'y', type: 'star' })).status).toBe(409)
    expect(await read('system/settings.yaml')).toBe('tasks: [\n')
    expect(await types()).toEqual({})
  })

  it('知らない種類と空のキーは断る', async () => {
    expect((await save({ key: 'y', type: '謎' })).status).toBe(400)
    expect((await save({ type: 'star' })).status).toBe(400)
  })

  it('ノートリンクはバックリンクになり、リネームに付いていく', async () => {
    await put({ path: 'a.md', key: 'parent', type: 'note-link', value: 'b' })
    expect(await read('a.md')).toContain('parent: "[[b]]"')
    await call('/api/move', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"from":"b.md","to":"c.md"}' })
    expect(await read('a.md')).toContain('parent: "[[c]]"')
  })
})

describe('エージェントツール', () => {
  it('set_property / remove_property は監査済みサービス層を通る', async () => {
    await ctx.tools.invoke('set_property', { path: 'a.md', key: 'status', value: '進行中' }, ['note_edit'])
    expect(await read('a.md')).toContain('status: 進行中')
    await ctx.tools.invoke('remove_property', { path: 'a.md', key: 'status' }, ['note_edit'])
    expect(await read('a.md')).not.toContain('status')
  })

  it('種類を省くと今の種類か決めてある種類で書き、合わない値は文字のまま書く', async () => {
    const set = (key: string, value: string): Promise<unknown> => ctx.tools.invoke('set_property', { path: 'a.md', key, value }, ['note_edit'])
    await call('/api/property-types', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{"key":"種別","type":"multi-select"}' })
    for (const [key, value] of [['done', 'true'], ['種別', 'a, b'], ['count', '3']] as const) await set(key, value)
    const text = await read('a.md')
    for (const part of ['done: true\n', '種別:\n  - a\n  - b\n', 'count: "3"\n']) expect(text).toContain(part)
    await set('done', 'たぶん')
    expect(await read('a.md')).toContain('done: たぶん\n')
  })

  it('read だけでは書けない (ADR-0015)', async () => {
    await expect(ctx.tools.invoke('set_property', { path: 'a.md', key: 'x', value: 'y' }, ['read']))
      .rejects.toThrow(/権限がありません/)
  })
})

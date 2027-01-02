import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from 'cordis'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CAPABILITIES, type Capability } from '@loamium/shared'
import { createApp } from '../app'

/** エージェントが渡すノートの名前 (task #94) */
const ALL = CAPABILITIES.map((item) => item.id)
let root: string
let ctx: Context
const run = (name: string, args: Record<string, unknown>, granted: readonly Capability[] = ALL): Promise<unknown> => ctx.tools.invoke(name, args, granted)
const failure = async (name: string, args: Record<string, unknown>, granted?: readonly Capability[]): Promise<string> =>
  run(name, args, granted).then(() => '', (error: unknown) => (error as Error).message)
const read = (path: string): Promise<string> => ctx.vault.read(path)

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'loamium-names-'))
  ctx = await createApp({ vaultRoot: root, port: 0, hostname: '127.0.0.1', logLevel: 0 })
  await ctx.vault.write('旅行の計画.md', '# 旅行\n\n宿\n\n- [ ] 予約\n')
  await ctx.vault.write('仕事/議事録.md', '# 議事録\n')
})
afterEach(async () => {
  await ctx.fiber.dispose()
  rmSync(root, { recursive: true, force: true })
})

describe('拡張子を省いた名前', () => {
  it('.md を補って、読む・直す・調べる', async () => {
    expect(await run('read_note', { path: '旅行の計画' })).toMatchObject({ content: expect.stringContaining('宿') as string })
    expect(await run('list_tasks', { path: '旅行の計画' })).toMatchObject({ tasks: [{ path: '旅行の計画.md' }] })
    await run('note_patch', { path: '旅行の計画', old: '宿', new: 'いしかわ荘' })
    await run('set_property', { path: '旅行の計画', key: 'status', value: '済' })
    expect(await read('旅行の計画.md')).toMatch(/status: 済[\s\S]*いしかわ荘/)
    expect(existsSync(join(root, '旅行の計画'))).toBe(false)
  })

  it('同じ名前のフォルダがあれば、フォルダのこと', async () => {
    await ctx.vault.createFolder('旅行の計画')
    await run('note_delete', { path: '旅行の計画' })
    expect(existsSync(join(root, '旅行の計画'))).toBe(false)
    expect(existsSync(join(root, '旅行の計画.md'))).toBe(true)
  })

  it('作る・移す・写すときも、ノートのままにする', async () => {
    expect(await run('note_create', { path: 'メモ v1.2', content: 'x' })).toEqual({ path: 'メモ v1.2.md' })
    expect(await run('note_move', { from: '旅行の計画', to: '済/金沢' })).toMatchObject({ to: '済/金沢.md' })
    expect(await run('note_copy', { path: '済/金沢', to: '控え' })).toEqual({ path: '控え.md' })
    // フォルダの行き先には付けない
    expect(await run('note_move', { from: '済', to: '終わり' })).toMatchObject({ to: '終わり' })
    expect(await ctx.vault.exists('終わり/金沢.md')).toBe(true)
  })
})

describe('見つからないとき', () => {
  it('違うフォルダのものには読み替えず、近い名前を教える', async () => {
    const message = await failure('read_note', { path: '議事録' })
    expect(message).toContain('存在しません: 議事録')
    expect(message).toContain('仕事/議事録.md')
    await failure('note_append', { path: '議事録.md', text: 'x' })
    expect(await read('仕事/議事録.md')).toBe('# 議事録\n')
    expect(await failure('read_note', { path: 'まったく別.md' })).toContain('search')
  })

  it('サーバーの中の場所を出さない', async () => {
    mkdirSync(join(root, '仕事/folder.csv'))
    for (const [name, args] of [
      ['read_note', { path: '無い' }], ['read_note', { path: '仕事' }], ['read_note', { path: '旅行の計画.md/中' }],
      ['read_file', { path: '無い.csv' }], ['read_file', { path: '仕事/folder.csv' }], ['get_properties', { path: '無い' }],
      ['list_links', { path: '無い' }], ['check_export', { path: '無い.md' }], ['note_create', { path: '旅行の計画.md/中' }],
      ['write_file', { path: '仕事/folder.csv', content: 'x', overwrite: true }],
    ] as const) {
      const message = await failure(name, args)
      expect(message, name).not.toBe('')
      expect(message, name).not.toContain(root)
    }
  })

  it('見せない場所のノートも、読む権限が無いときの一覧も出さない', async () => {
    writeFileSync(join(root, '.loamium/agent-privacy.json'), '{"deny":["仕事"]}')
    expect(await failure('read_note', { path: '議事録' })).not.toContain('仕事')
    writeFileSync(join(root, '.loamium/agent-privacy.json'), '{"deny":[]}')
    expect(await failure('note_append', { path: '議事録.md', text: 'x' }, ['note_edit'])).not.toContain('仕事')
  })
})

it('人の API でも、無いノートや添付は 404', async () => {
  for (const path of ['/api/notes/x.md', '/api/files/x.png', '/api/properties?path=x.md', '/api/export?path=x.md']) {
    const res = await ctx.http.fetch(new Request(`http://localhost${path}`))
    expect(res.status, path).toBe(404)
  }
})

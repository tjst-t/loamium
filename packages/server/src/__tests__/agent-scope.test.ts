import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from 'cordis'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CAPABILITIES, type Capability } from '@loamium/shared'
import { createApp } from '../app'

const ALL = CAPABILITIES.map((item) => item.id)
const without = (...drop: Capability[]): Capability[] => ALL.filter((id) => !drop.includes(id))

let root: string
let ctx: Context
const run = (name: string, args: Record<string, unknown>, granted: readonly Capability[]): Promise<unknown> =>
  ctx.tools.invoke(name, args, granted)

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'loamium-scope-'))
  ctx = await createApp({ vaultRoot: root, port: 0, hostname: '127.0.0.1', logLevel: 0 })
  await ctx.vault.write('a.md', '# a\n\n[[b]]\n')
  await ctx.vault.write('b.md', '# b\n')
  await ctx.vault.write('data.csv', 'x,y')
  await ctx.vault.write('system/commands/todo.yaml', 'name: Todo\nsteps:\n  - journal-append: { text: x }\n')
  await ctx.vault.write('system/templates/t.md', '# t\n\n[[b]]\n')
  await mkdir(join(root, '.loamium'), { recursive: true })
  await writeFile(join(root, '.loamium/agent.json'), '{"permissions":"read-only"}')
})
afterEach(async () => {
  await ctx.fiber.dispose()
  await rm(root, { recursive: true, force: true })
})

describe('権限を落とすと、そのツールが断られる', () => {
  it('どのツールも、自分の権限だけが無いと動かない (help を除く)', async () => {
    for (const tool of ctx.tools.list()) {
      if (tool.always === true) continue
      await expect(run(tool.name, {}, without(tool.capability)), tool.name).rejects.toThrow('権限がありません')
    }
  })

  it('help は権限が無くても引ける', async () => {
    expect(ctx.tools.list([]).map((tool) => tool.name)).toEqual(['help'])
    expect(await run('help', {}, [])).toHaveProperty('topics')
  })

  it('直す権限だけでは、新しいノートは作れない', async () => {
    await expect(run('write_note', { path: 'new.md', content: 'x' }, ['note_edit'])).rejects.toThrow('存在しません')
    expect(await ctx.vault.exists('new.md')).toBe(false)
  })
})

describe('権限があっても書けない場所', () => {
  it('`.loamium` は、どのツールからも REST からも読み書きできない', async () => {
    const path = '.loamium/agent.json'
    for (const [name, args] of [
      ['read_note', { path }], ['read_file', { path }], ['write_note', { path, content: '{"permissions":"full"}' }],
      ['note_create', { path: '.loamium/x.md' }], ['note_move', { from: 'a.md', to: '.loamium/a.md' }],
      ['note_delete', { path: '.loamium' }], ['delete_file', { path }],
    ] as const) {
      await expect(run(name, args, ALL), name).rejects.toThrow('「.」で始まる名前')
    }
    for (const url of [`/api/notes/${path}`, `/api/notes/%2eloamium/agent.json`, `/api/files/${path}`]) {
      const res = await ctx.http.fetch(new Request(`http://x${url}`))
      expect(res.status, url).toBeGreaterThanOrEqual(400)
      expect(await res.text()).not.toContain('read-only')
    }
    const put = await ctx.http.fetch(new Request(`http://x/api/notes/${path}`, { method: 'POST', body: 'x' }))
    expect(put.status).toBe(400)
    expect(await readFile(join(root, path), 'utf8')).toBe('{"permissions":"read-only"}')
  })

  it('コマンドの定義と設定は書き換えられない (書けると自分の権限を広げられる)', async () => {
    const path = 'system/commands/todo.yaml'
    for (const [name, args] of [
      ['write_note', { path, content: 'x' }], ['note_patch', { path, old: 'Todo', new: 'x' }],
      ['note_create', { path: 'System/Commands/new.yaml', content: 'x' }], ['delete_file', { path }],
      ['note_move', { from: 'data.csv', to: 'system/commands/data.yaml' }], ['note_move', { from: 'system', to: 'old' }],
      ['note_delete', { path: 'system' }], ['folder_create', { path: 'system/x' }],
      ['set_property', { path, key: 'a', value: 'b' }],
    ] as const) {
      await expect(run(name, args, ALL), name).rejects.toThrow()
    }
    expect(await ctx.vault.read(path)).toContain('name: Todo')
    expect(await ctx.vault.exists('data.csv')).toBe(true)
  })

  it('スマートフォルダの定義は、その権限があるときだけ書ける', async () => {
    const args = { name: '本', query: 'LIST FROM #book' }
    await expect(run('save_smart_folder', args, without('smartfolder_write'))).rejects.toThrow('権限がありません')
    await run('save_smart_folder', args, ['smartfolder_write'])
  })

  it('ノート以外のファイルは、ノートの権限では動かせない・消せない', async () => {
    const granted = without('file_write')
    await expect(run('note_move', { from: 'data.csv', to: 'b.csv' }, granted)).rejects.toThrow('file_write')
    await expect(run('note_move', { from: 'a.md', to: 'a.yaml' }, granted)).rejects.toThrow('file_write')
    await expect(run('note_delete', { path: 'data.csv' }, granted)).rejects.toThrow('file_write')
    expect(await ctx.vault.exists('data.csv')).toBe(true)
  })
})

describe('移動と監査', () => {
  it('移動に付いてくるリンクの書き換えは、設定の中でも通す', async () => {
    await run('note_move', { from: 'b.md', to: 'c.md' }, ['note_edit'])
    expect(await ctx.vault.read('a.md')).toContain('[[c]]')
    expect(await ctx.vault.read('system/templates/t.md')).toContain('[[c]]')
  })

  it('エージェントの書き込みは、監査ログで人の操作と区別できる', async () => {
    await run('note_append', { path: 'a.md', text: '追記' }, ['note_edit'])
    await ctx.vault.write('b.md', '# 人')
    const lines = (await readFile(join(root, '.loamium/audit.log'), 'utf8')).trim().split('\n')
      .map((line) => JSON.parse(line) as { path: string; by?: string })
    expect(lines.at(-2)).toMatchObject({ path: 'a.md', by: 'agent' })
    expect(lines.at(-1)?.by).toBeUndefined()
  })
})

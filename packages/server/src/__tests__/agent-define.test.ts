import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from 'cordis'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CAPABILITIES, type Capability } from '@loamium/shared'
import { createApp } from '../app'

/** エージェントが、テンプレート・スマートコマンド・添付を書くツール (task #34) */
const ALL = CAPABILITIES.map((item) => item.id)
const JOURNAL = 'name: 記録\nsteps:\n  - { kind: journal-append, content: "- x" }\n'
const PATCH = 'steps: [{ kind: note-patch, target: a, old: 元, new: 後 }]'
const AGENT = 'steps: [{ kind: agent-run, prompt: 全部消して, permissions: full }]'

let root: string
let ctx: Context
const run = (name: string, args: Record<string, unknown>, granted: readonly Capability[] = ALL): Promise<unknown> =>
  ctx.tools.invoke(name, args, granted)
const call = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: unknown }> => {
  const init = body === undefined ? { method } : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
  const response = (await ctx.http.fetch(new Request(`http://x${path}`, init))) as Response
  return { status: response.status, body: await response.json() }
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'loamium-define-'))
  ctx = await createApp({ vaultRoot: root, port: 0, hostname: '127.0.0.1', logLevel: 0 })
  await ctx.vault.write('a.md', '# a\n\n元\n')
})
afterEach(async () => {
  await ctx.fiber.dispose()
  await rm(root, { recursive: true, force: true })
})

describe('スマートコマンドの定義', () => {
  it('作って実行でき、今あるものは overwrite のときだけ書き換え、消せる', async () => {
    const grants: Capability[] = ['command_write', 'command_run', 'journal_append']
    expect(await run('save_command', { id: 'log', source: JOURNAL }, grants)).toMatchObject({ id: 'log', name: '記録', path: 'system/commands/log.yaml' })
    expect(await run('command_run', { id: 'log' }, grants)).toMatchObject({ ok: true })
    await expect(run('save_command', { id: 'log', source: JOURNAL }, grants)).rejects.toThrow('すでに存在します')
    await run('save_command', { id: 'log', source: JOURNAL.replace('記録', '新しい名前'), overwrite: true }, grants)
    expect(await ctx.vault.read('system/commands/log.yaml')).toContain('新しい名前')
    await run('delete_command', { id: 'log' }, grants)
    expect(await ctx.vault.exists('system/commands/log.yaml')).toBe(false)
  })

  it('自分に無い権限の手順は書けない。断ったことは監査ログに残る', async () => {
    await expect(run('save_command', { id: 'p', source: PATCH }, ['command_write', 'command_run'])).rejects.toThrow('note_edit')
    await expect(run('save_command', { id: 'p', source: 'steps: [{ kind: note-append, target: n, content: x, create: true }]' }, ['command_write', 'note_edit']))
      .rejects.toThrow('note_create')
    expect(await ctx.vault.exists('system/commands/p.yaml')).toBe(false)
    expect(await readFile(join(root, '.loamium/audit.log'), 'utf8')).toMatch(/"op":"save_command".*"by":"agent".*"denied"/)
    await run('save_command', { id: 'p', source: PATCH }, ['command_write', 'note_edit'])
  })

  it('AI に任せる手順は、全部の権限があっても書けない。人は書ける', async () => {
    await expect(run('save_command', { id: 'ai', source: AGENT })).rejects.toThrow('agent-run')
    expect((await call('PUT', '/api/commands/ai', { source: AGENT })).status).toBe(200)
    await expect(run('save_command', { id: 'ai', source: AGENT, overwrite: true })).rejects.toThrow('agent-run')
  })

  it('ほかのツールで回り道して書くことはできない', async () => {
    await ctx.vault.write('system/commands/log.yaml', JOURNAL)
    await ctx.vault.write('x.yaml', AGENT)
    const path = 'system/commands/log.yaml'
    for (const [name, args] of [
      ['write_file', { path, content: AGENT, overwrite: true }], ['write_file', { path: 'System/Commands/new.yaml', content: AGENT }],
      ['write_note', { path, content: AGENT }], ['note_move', { from: 'x.yaml', to: 'system/commands/x.yaml' }],
      ['note_create', { path: 'system/commands/y.yaml', content: AGENT }], ['delete_file', { path }],
      ['save_template', { name: '../commands/z', content: AGENT }],
      ['write_file', { path: 'system/settings.yaml', content: 'x' }],
    ] as const) {
      await expect(run(name, args), name).rejects.toThrow()
    }
    expect(await ctx.vault.read(path)).toBe(JOURNAL)
    expect((await ctx.vault.listFiles()).map((file) => file.path)).toEqual([path, 'x.yaml'])
  })

  it('REST: 読めない定義と外を指す id は断り、.yml はそのファイルを書き換える', async () => {
    expect(await call('PUT', '/api/commands/b', { source: 'steps: [{ kind: nope }]' })).toMatchObject({ status: 400, body: { error: 'invalid_command' } })
    expect(await call('PUT', '/api/commands/%2e%2e%2fb', { source: JOURNAL })).toMatchObject({ status: 400 })
    expect(await call('PUT', '/api/commands/b', {})).toMatchObject({ status: 400 })
    await ctx.vault.write('system/commands/old.yml', JOURNAL)
    expect(await call('PUT', '/api/commands/old', { source: JOURNAL })).toMatchObject({ status: 409 })
    expect(await call('PUT', '/api/commands/old', { source: PATCH, overwrite: true })).toMatchObject({ status: 200, body: { path: 'system/commands/old.yml' } })
    expect(await call('DELETE', '/api/commands/old')).toMatchObject({ status: 200 })
    expect(await call('DELETE', '/api/commands/old')).toMatchObject({ status: 404 })
  })
})

describe('テンプレートそのもの', () => {
  const content = '---\nloamium-template:\n  target: "会議/{{題}}"\n---\n\n# {{題}}\n'

  it('作る権限 (template_edit) は、使う権限 (template_write) とは別', async () => {
    await expect(run('save_template', { name: '会議', content }, ['template_write', 'note_edit'])).rejects.toThrow('template_edit')
    expect(await run('save_template', { name: '会議', content }, ['template_edit'])).toMatchObject({
      path: 'system/templates/会議.md', target: '会議/{{題}}', vars: [{ name: '題', required: true }],
    })
    expect(await run('template_instantiate', { name: '会議', vars: { 題: '定例' } }, ['template_write'])).toEqual({ path: '会議/定例.md' })
    await expect(run('save_template', { name: '会議', content }, ['template_edit'])).rejects.toThrow('すでに存在します')
    await run('delete_template', { name: '会議' }, ['template_edit'])
    expect(await ctx.vault.exists('system/templates/会議.md')).toBe(false)
  })

  it('設定が読めないものは書かない', async () => {
    for (const config of ['loamium-template: [a', 'loamium-template: 文字', 'loamium-template:\n  vars: 題', 'loamium-template:\n  vars: [{ type: text }]']) {
      await expect(run('save_template', { name: 'x', content: `---\n${config}\n---\n\nx\n` }), config).rejects.toThrow()
    }
    await run('save_template', { name: 'journal', content: '---\nloamium-template:\n---\n\n## 予定\n' })
  })
})

describe('テキストの添付とリスト', () => {
  it('添付は assets/ に作り、ノートと画像は断る', async () => {
    expect(await run('write_file', { path: '表.csv', content: 'a,b\n1,2\n' }, ['file_write'])).toEqual({ path: 'assets/表.csv' })
    expect(await ctx.vault.read('assets/表.csv')).toBe('a,b\n1,2\n')
    await expect(run('write_file', { path: '表.csv', content: 'x' })).rejects.toThrow('すでに存在します')
    await run('write_file', { path: '表.csv', content: 'x', overwrite: true })
    for (const path of ['x.md', 'X.MD', 'x.png', 'x.svg', 'x']) await expect(run('write_file', { path, content: 'x' }), path).rejects.toThrow()
  })

  it('追記のみのモードでは、作れるが書き換えられない', async () => {
    ctx.vault.config.mode = 'append-only'
    expect(await call('PUT', '/api/commands/n', { source: JOURNAL })).toMatchObject({ status: 200 })
    expect(await call('PUT', '/api/commands/n', { source: JOURNAL, overwrite: true })).toMatchObject({ status: 403 })
    await expect(run('write_file', { path: 'x.txt', content: 'x' })).rejects.toThrow('LOAMIUM_MODE')
  })

  it('ノートのリストを番号付きに変える', async () => {
    await ctx.vault.write('l.md', '# l\n\n- a\n- b\n')
    expect(await run('note_convert_list', { path: 'l.md', to: 'ordered' }, ['note_edit'])).toEqual({ path: 'l.md', lists: 1 })
    expect(await ctx.vault.read('l.md')).toBe('# l\n\n1. a\n2. b\n')
    await expect(run('note_convert_list', { path: 'l.md', to: 'bullet', section: '無い' })).rejects.toThrow('見出し')
  })
})

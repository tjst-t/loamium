/** @vitest-environment node */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from 'cordis'
import { formatJournalDate, journalPath } from '@loamium/shared'
import { createApp } from '@loamium/server/src/app'
import type { CommandListResponse } from '../contract'

/** 同梱のサンプルで確かめる (サンプルが壊れても気づける) */
const SAMPLES = join(import.meta.dirname, '../../../../server/src/samples/system')

let root: string
let ctx: Context
const call = (path: string, init?: RequestInit): Promise<Response> =>
  ctx.http.fetch(new Request(`http://test${path}`, init)) as Promise<Response>
const post = async (path: string, body: unknown): Promise<{ status: number; body: unknown }> => {
  const response = await call(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  return { status: response.status, body: await response.json() }
}
const run = (id: string, params: Record<string, unknown> = {}): ReturnType<typeof post> => post('/api/commands/run', { id, params })
const file = (path: string): Promise<string> => readFile(join(root, path), 'utf8')
const define = (id: string, yaml: string): Promise<void> => writeFile(join(root, `system/commands/${id}.yaml`), yaml)
const today = (): string => journalPath(formatJournalDate(new Date()))

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'loamium-cmd-'))
  await cp(SAMPLES, join(root, 'system'), { recursive: true })
  await mkdir(join(root, 'projects'))
  await writeFile(join(root, 'projects/alpha.md'), '---\nstatus: 進行中 # 手で書いた\nold: 1\n---\n\n#project\n\n状態は未定\n')
  ctx = await createApp({ vaultRoot: root, port: 0, hostname: '127.0.0.1', logLevel: 0 })
})
afterEach(async () => {
  await ctx.fiber.dispose()
  await rm(root, { recursive: true, force: true })
})

describe('REST: commands', () => {
  it('一覧に、壊れた定義と実行できないものも理由つきで出す', async () => {
    await define('broken', 'steps: [{ kind: nope }]')
    const { commands } = (await (await call('/api/commands')).json()) as CommandListResponse
    expect(commands.map((item) => item.id).sort()).toEqual(['broken', 'log-memo', 'meeting-summary', 'todo-add'])
    const problem = (id: string): string | undefined => commands.find((item) => item.id === id)?.problem
    expect(problem('broken')).toContain('kind が違います')
    expect(problem('meeting-summary')).toContain('接続先が設定されていません')
    expect(problem('todo-add')).toBeUndefined()
  })

  it('サンプルの Todo を、今日のジャーナルの見出しの下に足す', async () => {
    expect(await run('todo-add', { task: '牛乳' })).toEqual({
      status: 200, body: { ok: true, results: [{ kind: 'journal-append', status: 'done', path: today() }] },
    })
    expect(await file(today())).toMatch(/今日の予定\n[\s\S]*- \[ \] 牛乳/)
  })

  it('足りない値は断り、何も書かない', async () => {
    expect(await run('todo-add')).toMatchObject({ status: 400, body: { error: 'invalid_params', vars: ['task'] } })
    await expect(file(today())).rejects.toThrow()
  })

  it('全部の種類の手順を順に行い、open のノートを返す', async () => {
    await define('all', `
params:
  - { name: note, type: note, required: true }
  - { name: score, type: number }
steps:
  - { kind: prop-set, target: "{{note}}", set: { status: 完了, score: "{{score}}", tags: "a, b" }, unset: [old] }
  - { kind: note-patch, target: "{{note}}", old: 状態は未定, new: 状態は確定 }
  - { kind: note-append, target: "{{note}}", section: 記録, content: "- 追記" }
  - { kind: note-append, target: 新しい/ログ, content: "1 行目", create: true }
  - { kind: note-create, target: 新しい/ログ, content: "別のノート", open: true }
  - { kind: template-instantiate, template: 読書メモ, vars: { 書名: "本 {{score}}", 著者: 私 } }
  - { kind: journal-append, content: "飛ばす", when: "" }`)
    const { body } = await run('all', { note: 'projects/alpha', score: 5 })
    expect(body).toMatchObject({ ok: true, open: '新しい/ログ_2.md' })
    expect((body as { results: { status: string }[] }).results.map((item) => item.status))
      .toEqual(['done', 'done', 'done', 'done', 'done', 'done', 'skipped'])
    const alpha = await file('projects/alpha.md')
    expect(alpha).toContain('score: 5')
    expect(alpha).toMatch(/tags:\n\s*- a\n\s*- b/)
    expect(alpha).not.toContain('old:')
    expect(alpha).toContain('状態は確定')
    expect(alpha).toMatch(/## 記録\n\n- 追記/)
    expect(await file('読書メモ/本 5.md')).toContain('# 本 5')
  })

  it('失敗したところで止まり、残りは行わない。終わった分は残る', async () => {
    await define('stop', `
steps:
  - { kind: note-create, target: 一, content: x }
  - { kind: note-patch, target: 一, old: 無い文字, new: y }
  - { kind: note-create, target: 三, content: x }`)
    const { status, body } = await run('stop')
    expect(status).toBe(200)
    expect(body).toMatchObject({ ok: false, results: [{ status: 'done' }, { status: 'failed' }, { status: 'waiting' }] })
    expect((await readdir(root)).sort()).toContain('一.md')
    await expect(file('三.md')).rejects.toThrow()
  })

  it('後ろの手順の書き込む先がおかしければ、最初の手順も行わない', async () => {
    await define('outside', `
steps:
  - { kind: note-create, target: 一, content: x }
  - { kind: note-create, target: "../外", content: x }`)
    expect(await run('outside')).toMatchObject({ status: 400, body: { error: 'invalid_path' } })
    await expect(file('一.md')).rejects.toThrow()
  })

  it('JSON と名乗らない要求は断る (ほかのサイトのページから送れてしまう)', async () => {
    const res = await call('/api/commands/run', { method: 'POST', body: '{"id":"log-memo","params":{"text":"x"}}' })
    expect(res.status).toBe(400)
    await expect(file(today())).rejects.toThrow()
  })

  it('id に .. を書いても、ほかのファイルは読めない', async () => {
    expect((await run('../smart-folders/todos')).status).toBe(404)
  })

  it('動く選択肢を返し、候補に無い値を断る。名前で選んだノートも書き込める', async () => {
    await define('pick', `
params: [{ name: p, type: select, required: true, optionsQuery: "LIST FROM #project" }]
steps: [{ kind: note-append, target: "{{p}}", content: "追記" }]`)
    expect((await post('/api/commands/options', { id: 'pick', param: 'p' })).body).toEqual({ options: ['alpha'], truncated: false })
    expect(await run('pick', { p: 'beta' })).toMatchObject({ status: 400, body: { error: 'invalid_option' } })
    expect((await run('pick', { p: 'alpha' })).body).toMatchObject({ ok: true, results: [{ path: 'projects/alpha.md' }] })
  })
})

describe('エージェントツール', () => {
  it('一覧は read、実行は command_run が要る', async () => {
    expect(await ctx.tools.invoke('commands_list', {}, ['read'])).toHaveProperty('commands')
    await expect(ctx.tools.invoke('command_run', { id: 'log-memo', params: { text: 'x' } }, ['read'])).rejects.toThrow('command_run')
    expect(await ctx.tools.invoke('command_run', { id: 'log-memo', params: { text: 'x' } }, ['command_run'])).toMatchObject({ ok: true })
  })
})

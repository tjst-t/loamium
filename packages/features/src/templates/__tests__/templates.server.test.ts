/** @vitest-environment node */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { cp, mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from 'cordis'
import { createApp } from '@loamium/server/src/app'
import type { TemplateListResponse } from '../contract'

/** 同梱のサンプルで確かめる (サンプルが壊れても気づける) */
const SAMPLES = join(import.meta.dirname, '../../../../server/src/samples/system')

let root: string
let ctx: Context
const call = (path: string, init?: RequestInit): Promise<Response> =>
  ctx.http.fetch(new Request(`http://test${path}`, init)) as Promise<Response>
const post = async (path: string, body: unknown): Promise<{ status: number; body: unknown }> => {
  const response = await call(path, { method: 'POST', body: JSON.stringify(body) })
  return { status: response.status, body: await response.json() }
}
const file = (path: string): Promise<string> => readFile(join(root, path), 'utf8')

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'loamium-tpl-'))
  await cp(SAMPLES, join(root, 'system'), { recursive: true })
  await mkdir(join(root, 'projects'))
  await writeFile(join(root, 'projects/alpha.md'), '#project\n')
  await writeFile(join(root, 'system/templates/epic.md'), `---
loamium-template:
  target: "projects/{{プロジェクト}}/{{名前}}"
  vars:
    - { name: プロジェクト, type: select, required: true, optionsQuery: "LIST FROM #project" }
---
# {{名前}}
`)
  ctx = await createApp({ vaultRoot: root, port: 0, hostname: '127.0.0.1', logLevel: 0 })
})
afterEach(async () => {
  await ctx.fiber.dispose()
  await rm(root, { recursive: true, force: true })
})

describe('REST: templates', () => {
  it('一覧に変数と保存先が出る。ジャーナル用は出さない', async () => {
    const { templates } = (await (await call('/api/templates')).json()) as TemplateListResponse
    expect(templates.map((item) => item.name).sort()).toEqual(['epic', '読書メモ', '議事録'])
    expect(templates.find((item) => item.name === 'epic')?.vars.map((item) => item.name)).toEqual(['プロジェクト', '名前'])
  })

  it('設定が読めないものは、理由をつけて一覧に出す', async () => {
    // 外から置いたファイルは、気づくまで一覧に出ないので API で作る
    const body = '---\nloamium-template:\n  vars: 名前\n---\n本文\n'
    expect((await call(`/api/notes/${encodeURIComponent('system/templates/壊れ.md')}`, { method: 'PUT', body })).status).toBeLessThan(300)
    const { templates } = (await (await call('/api/templates')).json()) as TemplateListResponse
    expect(templates.find((item) => item.name === '壊れ')?.problem).toContain('vars')
    expect(templates.find((item) => item.name === '議事録')).not.toHaveProperty('problem')
  })

  it('変数を埋めてノートを作る。同じ名前があれば番号を付け、上書きしない', async () => {
    const request = { name: '読書メモ', vars: { 書名: '失敗の科学', 著者: 'サイド' } }
    expect(await post('/api/templates/instantiate', request)).toEqual({ status: 200, body: { ok: true, path: '読書メモ/失敗の科学.md' } })
    const text = await file('読書メモ/失敗の科学.md')
    expect(text).toMatch(/^---\nstatus: "読書中"\ncreated: "\d{4}-\d\d-\d\d"\nrating: 0\n---\n# 失敗の科学\n/)
    expect(text).not.toContain('{{')
    expect((await post('/api/templates/instantiate', request)).body).toMatchObject({ path: '読書メモ/失敗の科学_2.md' })
  })

  it('足りない変数は名前を挙げて断り、何も作らない', async () => {
    const result = await post('/api/templates/instantiate', { name: '議事録', vars: {} })
    expect(result).toMatchObject({ status: 400, body: { error: 'missing_vars', vars: ['会議名'] } })
    expect(ctx.noteIndex.paths().some((path) => path.startsWith('議事録/'))).toBe(false)
  })

  it('無いテンプレートと、フォルダの外を指す名前は 404', async () => {
    for (const name of ['無い', '../../projects/alpha']) {
      expect((await post('/api/templates/instantiate', { name })).status).toBe(404)
    }
  })

  it('動く選択肢を返し、候補に無い値は断る', async () => {
    expect((await post('/api/templates/options', { name: 'epic', var: 'プロジェクト' })).body)
      .toEqual({ options: ['alpha'], truncated: false })
    const make = (project: string): ReturnType<typeof post> =>
      post('/api/templates/instantiate', { name: 'epic', vars: { プロジェクト: project, 名前: 'e1' } })
    expect(await make('beta')).toMatchObject({ status: 400, body: { error: 'invalid_option' } })
    expect((await make('alpha')).body).toMatchObject({ path: 'projects/alpha/e1.md' })
  })

  it('エージェントからも同じように作れる', async () => {
    expect(await ctx.tools.invoke('template_instantiate', { name: '議事録', vars: { 会議名: '定例', 参加者: ['a', 'b'] }, date: '2026-02-03' }, ['template_write']))
      .toEqual({ path: '議事録/2026/02/03_定例.md' })
    expect(await file('議事録/2026/02/03_定例.md')).toContain('- 参加者: a, b\n')
    await expect(ctx.tools.invoke('template_instantiate', { name: '議事録' }, ['template_write'])).rejects.toThrow('会議名')
  })
})

describe('ジャーナルのテンプレート', () => {
  it('新しい日は journal.md から作る。追記で作られるときも同じ', async () => {
    await call('/api/journal?date=2026-02-03')
    expect(await file('journals/2026/02/2026-02-03.md')).toMatch(/^# 2026-02-03\n\n## 今日の予定\n- \[ \]\n/)
    await post('/api/journal/append', { date: '2026-02-04', text: '書いた', section: 'メモ' })
    expect(await file('journals/2026/02/2026-02-04.md')).toContain('## メモ\n\n書いた\n\n## 明日へ')
  })

  it('もうある日は変えない', async () => {
    await mkdir(join(root, 'journals'))
    await writeFile(join(root, 'journals/2026-02-05.md'), '自分で書いた\n')
    await call('/api/journal?date=2026-02-05')
    expect(await file('journals/2026-02-05.md')).toBe('自分で書いた\n')
  })

  it('空のままの記入欄 (- [ ]) は、やり残しに数えない', async () => {
    await call('/api/journal?date=2026-02-03')
    const { body } = await post('/api/query', { query: 'LIST FROM "journals" WHERE file.open_tasks' })
    expect(body).toMatchObject({ result: { rows: [] } })
  })
})

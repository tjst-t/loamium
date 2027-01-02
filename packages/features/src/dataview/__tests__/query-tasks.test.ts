/**
 * TASK の結果 (task #63)。
 * 肝は **別のタスクを書き換えない**こと。画面が読んだあとに行がずれるのは普通に起きる。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { Editor, rootCtx, defaultValueCtx, editorViewCtx } from '@milkdown/kit/core'
import { commonmark } from '@milkdown/kit/preset/commonmark'
import { gfm } from '@milkdown/kit/preset/gfm'
import type { EditorView } from '@milkdown/kit/prose/view'
import { formatJournalDate, parseQuery, parseTasks, runQuery, setTaskChecked, setTaskField, shiftDays } from '@loamium/shared'
import { resetEditorEnv, setEditorEnv } from '@loamium/ui/src/editor/editor-env'
import { forgetQueries, queryBlock } from '../query-block'

const YESTERDAY = formatJournalDate(shiftDays(new Date(), -1))
const NOTE = [
  '# 計画',
  `- [ ] 設計 [status:: todo] [due:: ${YESTERDAY}]`,
  '  - [x] 調べる',
  '  - [ ] **図**を描く',
  '- [ ] 連絡',
  '',
].join('\n')

let note: string
let editor: Editor
let view: EditorView
let host: HTMLElement
let refuse: string | null
const open = vi.fn()

/** サーバーの代わり。行の照合まで本物と同じにする */
async function fakeFetch(url: string, init?: RequestInit): Promise<Response> {
  const json = (value: unknown, status = 200): Response =>
    new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
  const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<string, unknown>
  if (url.endsWith('/vocab')) {
    return json({ status: [{ key: 'todo', label: '未着手' }, { key: 'done', label: '完了', done: true }], priority: [{ key: 'high', label: '高' }] })
  }
  if (url.endsWith('/api/query')) return json({ result: runQuery(parseQuery(String(body['query'])), [{ path: '計画.md', content: note }]) })
  if (init?.method !== 'PATCH') return json({ tasks: parseTasks(note).map((task) => ({ ...task, path: '計画.md' })) })
  if (refuse !== null) return json({ error: 'forbidden', message: refuse }, 403)
  const line = Number(body['line'])
  if (note.split('\n')[line] !== body['raw']) return json({ error: 'conflict' }, 409)
  note = typeof body['checked'] === 'boolean'
    ? setTaskChecked(note, line, body['checked'])
    : setTaskField(note, line, String(body['key']), body['value'] as string | null)
  return json({ path: '計画.md', line, raw: note.split('\n')[line] })
}

async function show(query: string): Promise<void> {
  editor = await Editor.make()
    .config((ctx) => { ctx.set(rootCtx, host); ctx.set(defaultValueCtx, `\`\`\`dataview\n${query}\n\`\`\`\n`) })
    .use(commonmark).use(gfm).use(queryBlock)
    .create()
  editor.action((ctx) => { view = ctx.get(editorViewCtx) })
  await vi.waitFor(() => { expect(host.querySelector('.query-task, .query-empty')).not.toBeNull() })
}

beforeEach(() => {
  note = NOTE
  refuse = null
  forgetQueries()
  open.mockClear()
  vi.stubGlobal('fetch', vi.fn(fakeFetch))
  setEditorEnv({ notes: [], tags: [], currentPath: 'index.md', open, create: () => {}, openTag: () => {} })
  host = document.createElement('div')
  document.body.append(host)
})
afterEach(async () => {
  await editor.destroy()
  document.body.replaceChildren()
  resetEditorEnv()
  vi.unstubAllGlobals()
})

const row = (text: string): HTMLElement => {
  const found = [...host.querySelectorAll<HTMLElement>('.query-task')].find((el) => el.querySelector('.query-task-text')?.textContent === text)
  if (found === undefined) throw new Error(`行が無い: ${text}`)
  return found
}
const press = (el: Element | null | undefined): void => {
  if (el === null || el === undefined) throw new Error('押すものが無い')
  el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
}
const choose = (label: string): void => {
  press([...document.querySelectorAll('.task-menu-item')].find((el) => el.textContent === label))
}
const texts = (selector: string): (string | null)[] => [...host.querySelectorAll(selector)].map((el) => el.textContent)

describe('TASK の結果', () => {
  it('ピルから状態を変えると、元のノートのその行に入る', async () => {
    await show('TASK')
    await vi.waitFor(() => { expect(row('設計').querySelector('.is-status')?.textContent).toBe('未着手') })
    press(row('設計').querySelector('.is-status'))
    choose('完了')
    await vi.waitFor(() => { expect(row('設計').querySelector('.is-status')?.textContent).toBe('完了') })
    expect(note).toBe(NOTE.replace('status:: todo', 'status:: done'))
  })

  it('無いものは + から付けられ、期限は日付で入れる', async () => {
    await show('TASK')
    press(row('連絡').querySelector('.query-task-add'))
    choose('期限を付ける')
    const input = document.querySelector<HTMLInputElement>('.task-menu-input')
    if (input === null) throw new Error('日付の欄が無い')
    // 手で打っている途中の change では決めない
    input.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true, cancelable: true }))
    input.value = '0002-09-01'
    input.dispatchEvent(new Event('change'))
    input.value = '2999-09-01'
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await vi.waitFor(() => { expect(row('連絡').querySelector('.is-due')?.textContent).toBe('期限 2999-09-01') })
    expect(note.split('\n')[4]).toBe('- [ ] 連絡 [due:: 2999-09-01]')
    expect(document.querySelector('.task-menu')).toBeNull()
  })

  it('期限切れは言葉でも分かり、終わったものには付けない', async () => {
    await show('TASK')
    expect(row('設計').querySelector('.is-overdue')?.textContent).toBe(`期限切れ ${YESTERDAY}`)
    row('設計').querySelector<HTMLInputElement>('.check')?.click()
    await vi.waitFor(() => { expect(host.querySelector('.is-overdue')).toBeNull() })
  })

  it('子タスクは親の下に 1 回だけ出て、畳める', async () => {
    await show('TASK')
    expect(texts('.query-count')).toEqual(['結果 · 4 件'])
    expect(texts('.query-task-text')).toEqual(['設計', '調べる', '図を描く', '連絡'])
    const list = host.querySelector<HTMLElement>('.query-subtasks')
    expect(list?.hidden).toBe(false)
    press(row('設計').querySelector('.query-task-fold'))
    expect(list?.hidden).toBe(true)
    // 描き直しても畳んだまま
    row('連絡').querySelector<HTMLInputElement>('.check')?.click()
    await vi.waitFor(() => { expect(row('連絡').querySelector('.is-done')).not.toBeNull() })
    expect(host.querySelector<HTMLElement>('.query-subtasks')?.hidden).toBe(true)
  })

  it('当てはまらない子は畳んでおき、進み具合だけ見せる', async () => {
    await show('TASK WHERE status = "todo"')
    expect(row('設計').querySelector('.query-task-fold')?.textContent).toBe('1/2')
    expect(host.querySelector<HTMLElement>('.query-subtasks')?.hidden).toBe(true)
  })

  it('元のノートで行がずれていても、同じタスクを探して書く', async () => {
    await show('TASK')
    note = note.replace('- [ ] 連絡', '- [ ] 割り込み\n- [ ] 連絡')
    row('連絡').querySelector<HTMLInputElement>('.check')?.click()
    await vi.waitFor(() => { expect(row('連絡').querySelector('.is-done')).not.toBeNull() })
    expect(note).toContain('- [ ] 割り込み\n- [x] 連絡')
  })

  it('どれか決められないときは書かずに、読み直したことを伝える', async () => {
    await show('TASK')
    note = '- [ ] 連絡\n- [ ] 連絡\n'
    row('連絡').querySelector<HTMLInputElement>('.check')?.click()
    await vi.waitFor(() => { expect(texts('.is-notice').join()).toContain('もう一度押してください') })
    expect(note).toBe('- [ ] 連絡\n- [ ] 連絡\n')
    expect(host.querySelectorAll('.query-task')).toHaveLength(2)
  })

  it('断られたら理由を出し、チェックを元に戻す', async () => {
    refuse = '読み取り専用です'
    await show('TASK')
    row('連絡').querySelector<HTMLInputElement>('.check')?.click()
    await vi.waitFor(() => { expect(texts('.is-notice')).toEqual(['読み取り専用です']) })
    expect(row('連絡').querySelector<HTMLInputElement>('.check')?.checked).toBe(false)
  })

  it('続けて押しても、どちらも入る', async () => {
    await show('TASK')
    const target = row('連絡')
    target.querySelector<HTMLInputElement>('.check')?.click()
    press(target.querySelector('.query-task-add'))
    choose('優先度を付ける')
    choose('高')
    await vi.waitFor(() => { expect(note.split('\n')[4]).toBe('- [x] 連絡 [priority:: high]') })
  })

  it('本文を押すと、そのノートのその文へ移る', async () => {
    note = `${NOTE}- [ ] [[人/井上|井上]]に連絡する\n`
    await show('TASK')
    press(row('図を描く').querySelector('.query-task-text'))
    expect(open).toHaveBeenCalledWith('計画.md', '図を描く', 4)
    expect(view.state.doc.textContent).toBe('TASK')
    // リンクは、隠れている記号をまたがないように分けて探す
    press(row('井上に連絡する').querySelector('.query-task-text'))
    expect(open).toHaveBeenLastCalledWith('計画.md', '井上 に連絡する', note.split('\n').length - 1)
  })
})

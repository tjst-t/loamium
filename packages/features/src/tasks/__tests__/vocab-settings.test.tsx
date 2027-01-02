/** @vitest-environment jsdom */
/** 設定の画面の「タスク」の約束: 変えたほうだけを送る / 保存できないものは送らない / 見るだけのサーバーでは触れない */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ShellProvider, type Shell } from '@loamium/ui/src/feature'
import { readOnlyField } from '../task-fields'
import { VocabSettings } from '../vocab-settings'

const VOCAB = {
  status: [{ key: 'todo', label: '未着手' }, { key: 'done', label: '完了', done: true }],
  priority: [{ key: 'high', label: '高' }],
}
let root: Root
let sent: unknown[]

const field = (name: string): HTMLInputElement => document.querySelector(`[aria-label="${name}"]`) as HTMLInputElement
const type = (name: string, value: string): void => {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field(name), value)
    field(name).dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const press = async (name: string): Promise<void> => {
  const button = [...document.querySelectorAll('button')].find((item) => item.getAttribute('aria-label') === name || item.textContent?.trim() === name)
  if (button === undefined) throw new Error(`ボタンがない: ${name}`)
  await act(async () => { button.click(); await Promise.resolve() })
}
const open = async (mode = 'full'): Promise<void> => {
  await act(async () => { root.render(<ShellProvider value={{ mode } as unknown as Shell}><VocabSettings /></ShellProvider>) })
  await vi.waitFor(() => { expect(document.querySelector('form')).not.toBeNull() })
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  sent = []
  vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
    const change = init?.method === 'PUT' ? JSON.parse(String(init.body)) as object : {}
    if (init?.method === 'PUT') sent.push(change)
    return new Response(JSON.stringify({ ...VOCAB, ...change }), { headers: { 'content-type': 'application/json' } })
  })
  document.body.innerHTML = '<div id="app"></div>'
  root = createRoot(document.querySelector('#app') as HTMLElement)
})
afterEach(() => {
  act(() => { root.unmount() })
  vi.unstubAllGlobals()
})

describe('タスクの選択肢', () => {
  it('足して並べ替えると、変えたほうだけを送り、ピルの言葉もすぐ替わる', async () => {
    await open()
    await press('状態を足す')
    type('状態 3 の名前', 'レビュー待ち')
    type('状態 3 のファイルに書く値', 'review')
    await press('レビュー待ち を上へ')
    await press('保存')
    expect(sent).toEqual([{ status: [VOCAB.status[0], { key: 'review', label: 'レビュー待ち' }, VOCAB.status[1]] }])
    await vi.waitFor(() => { expect(document.querySelector('.settings-saved')?.textContent).toBe('保存しました') })
    expect(readOnlyField('status', 'review').textContent).toBe('レビュー待ち')
  })

  it('値を書かなければ名前がそのまま値になり、空の行は捨てる', async () => {
    await open()
    await press('優先度を足す')
    type('優先度 2 の名前', 'いつか')
    await press('優先度を足す')
    await press('保存')
    expect(sent).toEqual([{ priority: [{ key: 'high', label: '高' }, { key: 'いつか', label: 'いつか' }] }])
  })

  it('同じ値が 2 つあると、わけを出して保存させない', async () => {
    await open()
    type('状態 2 のファイルに書く値', 'todo')
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('todo')
    await press('保存')
    expect(sent).toEqual([])
  })

  it('完了の状態が無くなると知らせる', async () => {
    await open()
    await act(async () => { field('完了 を完了とみなす').click() })
    expect(document.querySelector('.dialog-warn')?.textContent).toContain('チェックを入れても状態は変わりません')
  })

  it('書き込めないサーバーでは変えられない', async () => {
    await open('read-only')
    expect(document.querySelector('fieldset')?.disabled).toBe(true)
  })
})

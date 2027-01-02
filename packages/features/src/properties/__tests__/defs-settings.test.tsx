/** @vitest-environment jsdom */
/** 設定の画面の「プロパティ」の約束: 1 キーだけを送る / 自動に戻せる / 失敗を隠さない / 見るだけのサーバーでは触れない */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PropertyDef } from '@loamium/shared'
import { ShellProvider, type Shell } from '@loamium/ui/src/feature'
import type { PropertyTypeChange } from '../contract'
import { DefsSettings } from '../defs-settings'

let root: Root
let sent: PropertyTypeChange[]
let types: Record<string, PropertyDef>
let broken: boolean

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const select = (key: string): HTMLSelectElement => document.querySelector(`[aria-label="${key} の種類"]`) as HTMLSelectElement
const choose = async (key: string, value: string): Promise<void> => {
  await act(async () => {
    select(key).value = value
    select(key).dispatchEvent(new Event('change', { bubbles: true }))
  })
}
const press = async (name: string): Promise<void> => {
  const button = [...document.querySelectorAll('button')].find((item) => item.getAttribute('aria-label') === name || item.textContent?.trim() === name)
  if (button === undefined) throw new Error(`ボタンがない: ${name}`)
  await act(async () => { button.click() })
}
const open = async (mode = 'full'): Promise<void> => {
  await act(async () => { root.render(<ShellProvider value={{ mode } as unknown as Shell}><DefsSettings /></ShellProvider>) })
  await vi.waitFor(() => { expect(document.querySelector('.def-list')).not.toBeNull() })
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  sent = []
  broken = false
  types = { genre: { type: 'multi-select', options: [{ value: 'SF', color: 'blue' }] } }
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'PUT') {
      if (broken) return json({ error: 'conflict', message: '設定のファイルが読めません' }, 409)
      const change = JSON.parse(String(init.body)) as PropertyTypeChange
      sent.push(change)
      const { [change.key]: old, ...rest } = types
      const options = change.options ?? old?.options
      types = change.type === null ? rest : { ...rest, [change.key]: { type: change.type, ...(options === undefined ? {} : { options }) } }
    }
    if (url.includes('/keys')) {
      return json({ keys: [
        { key: 'memo', type: types['memo']?.type ?? 'text', count: 3 },
        { key: 'status', type: 'select', count: 2, values: ['進行中', '完了'] },
        ...(types['genre'] === undefined ? [] : [{ key: 'genre', type: 'multi-select', count: 0, values: ['SF'] }]),
      ] })
    }
    return json({ types })
  })
  document.body.innerHTML = '<div id="app"></div>'
  root = createRoot(document.querySelector('#app') as HTMLElement)
})
afterEach(() => {
  act(() => { root.unmount() })
  vi.unstubAllGlobals()
})

describe('プロパティの種類と選択肢', () => {
  it('種類を選ぶと、そのキーだけをすぐ保存する', async () => {
    await open()
    expect(select('memo').selectedOptions[0]?.textContent).toBe('自動: テキスト')
    await choose('memo', 'url')
    expect(sent).toEqual([{ key: 'memo', type: 'url' }])
    await vi.waitFor(() => { expect(select('memo').closest('li')?.querySelector('[role="status"]')?.textContent).toBe('保存しました') })
    expect(select('memo').value).toBe('url')
  })

  it('自動に戻すと決めた種類を消し、どこにも無いキーは一覧からも消える', async () => {
    await open()
    expect(select('genre').closest('li')?.textContent).toContain('未使用')
    await choose('genre', 'auto')
    expect(sent).toEqual([{ key: 'genre', type: null }])
    await vi.waitFor(() => { expect(select('genre')).toBeNull() })
  })

  it('選択肢は、まだ決めていなければ使われている値から始め、見えている種類のまま保存する', async () => {
    await open()
    await press('status の選択肢を編集')
    await vi.waitFor(() => { expect(document.querySelectorAll('.option-list li')).toHaveLength(2) })
    await press('完了 を消す')
    await press('保存')
    expect(sent).toMatchObject([{ key: 'status', type: 'select', options: [{ value: '進行中' }] }])
    expect(sent[0]?.options).toHaveLength(1)
  })

  it('保存できなければ、わけを出して元の種類のままにする', async () => {
    await open()
    broken = true
    await choose('memo', 'url')
    await vi.waitFor(() => { expect(document.querySelector('[role="alert"]')?.textContent).toContain('設定のファイルが読めません') })
    expect(select('memo').value).toBe('auto')
    expect(document.querySelector('.settings-saved')).toBeNull()
  })

  it('書き込めないサーバーでは変えられない', async () => {
    await open('read-only')
    expect(document.querySelector('fieldset')?.disabled).toBe(true)
  })
})

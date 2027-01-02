/** @vitest-environment jsdom */
/** スマートコマンドの編集の約束: ほかで変わったものを上書きしない / 書いたものを黙って捨てない / 見るだけのサーバーでは触れない */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ShellProvider, type Shell } from '@loamium/ui/src/feature'
import type { SaveRequest } from '../contract'
import { CommandsSettings } from '../settings'

let root: Root
let onDisk: string
let sent: { path: string; body: SaveRequest }[]
const json = (body: unknown): Response => new Response(JSON.stringify(body))
const find = (name: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll('button')].find((item) => item.getAttribute('aria-label') === name || item.textContent?.trim() === name)
const press = async (name: string): Promise<void> => {
  const button = find(name)
  if (button === undefined) throw new Error(`ボタンがない: ${name}`)
  await act(async () => { button.click(); await new Promise((resolve) => { setTimeout(resolve, 5) }) })
}
const type = async (text: string): Promise<void> => {
  const area = document.querySelector('textarea') as HTMLTextAreaElement
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(area, text)
    area.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const open = async (mode = 'full'): Promise<void> => {
  await act(async () => { root.render(<ShellProvider value={{ mode } as unknown as Shell}><CommandsSettings /></ShellProvider>) })
  await vi.waitFor(() => { expect(find('記録 を編集')).toBeDefined() })
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  onDisk = 'name: 記録\n'
  sent = []
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    if (init?.method === 'PUT') { sent.push({ path, body: JSON.parse(String(init.body)) as SaveRequest }); return json({}) }
    if (path.startsWith('/api/files/')) return new Response(onDisk)
    return json({ commands: [{ id: 'log', name: '記録', path: 'system/commands/log.yaml', params: [], problem: '手順がありません' }] })
  })
  document.body.innerHTML = '<div id="app"></div>'
  root = createRoot(document.querySelector('#app') as HTMLElement)
})
afterEach(() => {
  act(() => { root.unmount() })
  vi.unstubAllGlobals()
})

describe('スマートコマンドの管理', () => {
  it('使えない理由を出し、直した全文を書き換えとして送る', async () => {
    await open()
    expect(document.body.textContent).toContain('手順がありません')
    await press('記録 を編集')
    await type('name: 新しい\n')
    await press('保存')
    expect(sent).toEqual([{ path: '/api/commands/log', body: { source: 'name: 新しい\n', overwrite: true } }])
    expect(document.querySelector('[role=dialog]')).toBeNull()
  })

  it('開いている間にほかで変わっていたら、上書きしない', async () => {
    await open()
    await press('記録 を編集')
    await type('name: 新しい\n')
    onDisk = 'name: 外で変えた\n'
    await press('保存')
    expect(sent).toEqual([])
    expect(document.querySelector('[role=alert]')?.textContent).toContain('ほかで書き換えられました')
  })

  it('書きかけで閉じようとすると確かめ、変えていなければそのまま閉じる', async () => {
    await open()
    await press('記録 を編集')
    await press('キャンセル')
    expect(document.querySelector('[role=dialog]')).toBeNull()
    await press('記録 を編集')
    await type('name: 新しい\n')
    await press('キャンセル')
    await press('キャンセル')
    expect(document.querySelector('textarea')?.value).toBe('name: 新しい\n')
    await press('保存せずに閉じる')
    expect(document.querySelector('[role=dialog]')).toBeNull()
    expect(sent).toEqual([])
  })

  it('書き込めないサーバーでは変えられない', async () => {
    await open('read-only')
    expect(document.querySelector('fieldset')?.disabled).toBe(true)
  })
})

/** @vitest-environment jsdom */
/** スマートコマンドの編集の約束: ほかで変わったものを上書きしない / 書いたものを黙って捨てない / 見るだけのサーバーでは触れない */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EditorView } from '@codemirror/view'
import { ShellProvider, type Shell } from '@loamium/ui/src/feature'
import type { SaveRequest } from '../contract'
import { CommandsSettings } from '../settings'

let root: Root
let onDisk: string
let ran: string[]
let sent: { path: string; body: SaveRequest }[]
const json = (body: unknown): Response => new Response(JSON.stringify(body))
const find = (name: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll('button')].find((item) => item.getAttribute('aria-label') === name || item.textContent?.trim() === name)
const press = async (name: string): Promise<void> => {
  const button = find(name)
  if (button === undefined) throw new Error(`ボタンがない: ${name}`)
  await act(async () => { button.click(); await new Promise((resolve) => { setTimeout(resolve, 5) }) })
}
const view = (): EditorView => {
  const found = EditorView.findFromDOM(document.querySelector('.yaml-editor') as HTMLElement)
  if (found === null) throw new Error('YAML の欄がない')
  return found
}
const type = async (text: string): Promise<void> => {
  await act(async () => { view().dispatch({ changes: { from: 0, to: view().state.doc.length, insert: text } }) })
}
/** 欄は編集を始めるときに読み込む */
const edit = async (): Promise<void> => {
  await press('記録 を編集')
  await act(async () => { await import('../yaml-editor') })
  await vi.waitFor(() => { expect(document.querySelector('.cm-editor')).not.toBeNull() })
}
const STEPS = 'steps:\n  - kind: journal-append\n    content: a\n'
const open = async (mode = 'full'): Promise<void> => {
  await act(async () => { root.render(<ShellProvider value={{ mode, notes: [], openNote: () => undefined } as unknown as Shell}><CommandsSettings run={(command) => { ran.push(command.id) }} /></ShellProvider>) })
  await vi.waitFor(() => { expect(find('記録 を編集')).toBeDefined() })
}

beforeEach(() => {
  // jsdom には文字の位置を測る手段が無い
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  onDisk = `name: 記録\n${STEPS}`
  sent = []
  ran = []
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    if (init?.method === 'PUT') { sent.push({ path, body: JSON.parse(String(init.body)) as SaveRequest }); return json({ id: 'log', name: '新しい', path: 'system/commands/log.yaml', params: [] }) }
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
    await edit()
    await type(`name: 新しい\n${STEPS}`)
    await press('保存')
    expect(sent).toEqual([{ path: '/api/commands/log', body: { source: `name: 新しい\n${STEPS}`, overwrite: true } }])
    expect(document.querySelector('[role=dialog]')).toBeNull()
  })

  it('開いている間にほかで変わっていたら、上書きしない', async () => {
    await open()
    await edit()
    await type(`name: 新しい\n${STEPS}`)
    onDisk = 'name: 外で変えた\n'
    await press('保存')
    expect(sent).toEqual([])
    expect(document.querySelector('[role=alert]')?.textContent).toContain('ほかで書き換えられました')
  })

  it('書きかけで閉じようとすると確かめ、変えていなければそのまま閉じる', async () => {
    await open()
    await edit()
    await press('キャンセル')
    expect(document.querySelector('[role=dialog]')).toBeNull()
    await edit()
    await type(`name: 新しい\n${STEPS}`)
    await press('キャンセル')
    await press('キャンセル')
    expect(view().state.doc.toString()).toBe(`name: 新しい\n${STEPS}`)
    await press('保存せずに閉じる')
    expect(document.querySelector('[role=dialog]')).toBeNull()
    expect(sent).toEqual([])
  })

  it('読めない間は理由を出して保存できず、直すと保存できる', async () => {
    await open()
    await edit()
    await type('name: 新しい\nsteps:\n  - kind: note-append\n    content: a\n')
    expect(document.querySelector('[role=alert]')?.textContent).toContain('1 番目に target がありません')
    expect([find('保存')?.disabled, find('保存して実行')?.disabled]).toEqual([true, true])
    await act(async () => { document.querySelector('form')?.requestSubmit() })
    expect(sent).toEqual([])
    // 最後に読めたものは残す
    expect(document.querySelector('.command-preview.is-stale')?.textContent).toContain('ジャーナルに追記')
    await type('name: 新しい\nsteps:\n  - kind: note-append\n    target: 買い物\n    content: a\n    sectoin: メモ\n')
    expect(find('保存')?.disabled).toBe(false)
    expect(document.querySelector('.command-preview')?.textContent).toContain('買い物')
    expect(document.body.textContent).toContain('使われない欄があります: steps の 1 番目の sectoin')
  })

  it('保存してから実行する。保存できなければ実行しない', async () => {
    await open()
    await edit()
    onDisk = 'name: 外で変えた\n'
    await press('保存して実行')
    expect([sent, ran]).toEqual([[], []])
    await press('キャンセル')
    await edit()
    await type(`name: 新しい\n${STEPS}`)
    await press('保存して実行')
    expect([sent.length, ran]).toEqual([1, ['log']])
    expect(document.querySelector('[role=dialog]')).toBeNull()
  })

  it('書き込めないサーバーでは変えられない', async () => {
    await open('read-only')
    expect(document.querySelector('fieldset')?.disabled).toBe(true)
  })
})

/** AI に任せるコマンドの約束: 画面をふさがない / 中止できる / 返事を読める / だめなら入れた値が残る */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ShellProvider, type Shell } from '@loamium/ui/src/feature'
import type { CommandSummary, RunResponse } from '../contract'
import feature from '../ui'

const command: CommandSummary = {
  id: 'sum', name: '要約', path: 'system/commands/sum.yaml', agent: true,
  params: [{ name: 'topic', type: 'string', label: '話題', required: true }],
}
const shell = { mode: 'full', notes: ['定例.md'], currentPath: null, openNote: vi.fn(), dismiss: vi.fn() } as unknown as Shell

let host: HTMLDivElement
let root: Root
let answer: (response: RunResponse) => void
let signal: AbortSignal | null | undefined
const settle = (): Promise<void> => act(async () => { await new Promise((resolve) => { setTimeout(resolve, 5) }) })
const button = (label: string): HTMLButtonElement | undefined => [...host.querySelectorAll('button')].find((item) => item.textContent === label)
const press = async (label: string): Promise<void> => {
  expect(button(label)).toBeDefined()
  await act(async () => { button(label)?.click() })
  await settle()
}
const input = (): HTMLInputElement | null => host.querySelector('input')
/** パレットから選んで、値を入れて実行する */
async function launch(): Promise<void> {
  const [item] = await feature.loadCommands?.(shell) ?? []
  await act(async () => { void item?.run() })
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input(), '会議')
    input()?.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await press('実行')
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', vi.fn((path: string, init?: RequestInit) => {
    if (path === '/api/commands') return Promise.resolve(new Response(JSON.stringify({ commands: [command] })))
    signal = init?.signal
    return new Promise<Response>((resolve, reject) => {
      answer = (response) => { resolve(new Response(`   ${JSON.stringify(response)}`)) }
      init?.signal?.addEventListener('abort', () => { reject(new DOMException('aborted', 'AbortError')) })
    })
  }))
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root.render(<ShellProvider value={shell}>{feature.overlay?.()}</ShellProvider>) })
})
afterEach(async () => {
  // 状態はモジュールにあるので、次のテストへ持ち越さない
  for (const label of ['中止', 'キャンセル', '閉じる']) await act(async () => { button(label)?.click() })
  await settle()
  await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="閉じる"]')?.click() })
  await act(async () => { root.unmount() })
  host.remove()
  vi.unstubAllGlobals()
})

describe('AI に任せるコマンド', () => {
  it('待つ間は画面をふさがず、終わったら返事を読める', async () => {
    await launch()
    expect(host.querySelector('[role="dialog"]')).toBeNull()
    expect(host.textContent).toContain('AI が作業しています')
    answer({ ok: true, results: [{ kind: 'agent-run', status: 'done', message: '**決定** は A 案 ([[定例]])' }] })
    await settle()
    expect(host.textContent).toContain('要約: 終わりました')
    await press('返事を読む')
    expect(host.querySelector('[role="dialog"] strong')?.textContent).toBe('決定')
    await press('定例')
    expect(shell.openNote).toHaveBeenCalledWith('定例.md')
    expect(host.querySelector('[role="dialog"]')).toBeNull()
  })

  it('中止すると接続を切り、そう知らせる', async () => {
    await launch()
    await press('中止')
    expect(signal?.aborted).toBe(true)
    expect(host.textContent).toContain('中止しました')
    expect(host.textContent).not.toContain('AI が作業しています')
  })

  it('失敗したら、入れた値のまま画面を出し直す', async () => {
    await launch()
    answer({ ok: false, results: [{ kind: 'agent-run', status: 'failed', message: '接続先につながりません' }] })
    await settle()
    expect(host.textContent).toContain('接続先につながりません')
    expect(input()?.value).toBe('会議')
  })
})

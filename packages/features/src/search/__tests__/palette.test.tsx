/** Ctrl+K のパレットに出るコマンドの約束: `>` で絞る / 使えないものは選べない / 検索中に先に実行しない */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { matchCommands, SearchPalette } from '../palette'
import type { UiCommand } from '@loamium/ui/src/feature'

const ran: string[] = []
const command = (id: string, title: string, more: Partial<UiCommand> = {}): UiCommand => ({ id, title, run: () => { ran.push(id) }, ...more })
const builtin = [command('a', '今日のジャーナル'), command('p', '検索パレット', { hidden: true })]
const smart = [command('m', 'メモを追記', { description: 'ジャーナルに足す' }), command('x', '壊れたもの', { disabled: 'steps がありません' })]

let host: HTMLDivElement
let root: Root
beforeEach(async () => {
  ran.length = 0
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  Element.prototype.scrollIntoView ??= () => { /* jsdom に無い */ }
  globalThis.ResizeObserver ??= class { observe(): void {} unobserve(): void {} disconnect(): void {} } as unknown as typeof ResizeObserver
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => { /* 返ってこない検索 */ })))
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root.render(<SearchPalette open onClose={() => {}} onPick={() => {}} onAdvanced={() => {}} commands={() => builtin} loadCommands={() => Promise.resolve([...builtin, ...smart])} />)
  })
})
afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
  vi.unstubAllGlobals()
})

const titles = (): (string | null)[] => [...host.querySelectorAll('.palette-item-title')].map((item) => item.textContent)
async function type(text: string): Promise<void> {
  const input = host.querySelector('input')
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, text)
    input?.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('パレットのコマンド', () => {
  it('名前と説明で絞る。語は全部入っていること', () => {
    expect(matchCommands(smart, 'ジャーナル 追記').map((item) => item.id)).toEqual(['m'])
    expect(matchCommands(builtin, '').map((item) => item.id)).toEqual(['a'])
  })

  it('開くと全部のコマンドが出る。使えないものは理由つきで、押しても動かない', async () => {
    expect(titles()).toEqual(['今日のジャーナル', 'メモを追記', '壊れたもの'])
    const items = [...host.querySelectorAll<HTMLElement>('.palette-item')]
    expect(items[2]?.textContent).toContain('steps がありません')
    await act(async () => { items[2]?.click() })
    expect(ran).toEqual([])
    await act(async () => { items[1]?.click() })
    expect(ran).toEqual(['m'])
  })

  it('`>` でコマンドだけになり、検索は投げない', async () => {
    await type('>メモ')
    expect(titles()).toEqual(['メモを追記'])
    expect(fetch).not.toHaveBeenCalled()
  })

  it('検索が返るまでコマンドを出さない (Enter でノートの代わりに実行しない)', async () => {
    await type('メモ')
    expect(titles()).toEqual([])
    expect(host.textContent).toContain('検索中')
  })

  it('綴りの近いノートは断りを付けて、名前の合ったコマンドより後に出す', async () => {
    vi.mocked(fetch).mockImplementation(() => Promise.resolve(new Response(JSON.stringify({
      truncated: false, loose: true,
      hits: [{ path: 'n.md', line: 1, snippet: 'あのメモー と帳', match: { start: 2, length: 3 }, also: [{ start: 7, length: 1 }], rank: 4, kind: 'body' }],
    }), { headers: { 'content-type': 'application/json' } })))
    await type('メモ')
    await vi.waitFor(async () => {
      await act(async () => { await Promise.resolve() })
      expect(titles()).toEqual(['メモを追記', 'n'])
    })
    expect(host.textContent).toContain('綴りの近いもの')
    expect([...host.querySelectorAll('mark')].map((mark) => mark.textContent)).toEqual(['メモー', '帳'])
  })
})

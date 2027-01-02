/** チャットの約束: 書いた文を失わない / 替えた会話に混ざらない / 人が書いていない HTML を動かさない */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ShellProvider, type Shell } from '@loamium/ui/src/feature'
import { applyEvent, chat } from '../chat'
import type { ChatMessage, SessionDetail } from '../contract'
import feature from '../ui'

const config = { ready: true, api: 'openai', baseUrl: 'http://x', model: 'm', hasKey: false, permissions: ['read'], searchUrl: '', hasSearchKey: false }
const detail = (id: string, messages: ChatMessage[] = [], running = false): SessionDetail =>
  ({ id, title: id, updatedAt: '2027-01-01T00:00:00Z', permissions: ['read'], messages, running })
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status })

let server: Map<string, SessionDetail>
let requests: { method: string; path: string; body: unknown }[]
/** 発言への応答。呼び出しごとに差し替える */
let onMessage: () => Response | Promise<Response>
let host: HTMLDivElement
let root: Root
const openNote = vi.fn()

const shell = { mode: 'full', notes: ['仕事/会議.md'], currentPath: 'メモ.md', openNote } as unknown as Shell
const settle = (): Promise<void> => act(async () => { await new Promise((resolve) => { setTimeout(resolve, 5) }) })
const button = (label: string): HTMLButtonElement | undefined => [...host.querySelectorAll('button')]
  .find((item) => item.getAttribute('aria-label') === label || item.textContent === label)
const press = async (label: string): Promise<void> => { await act(async () => { button(label)?.click() }); await settle() }
const textarea = (): HTMLTextAreaElement => host.querySelector('textarea') ?? document.createElement('textarea')
async function type(text: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(textarea(), text)
    textarea().dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function enter(more: KeyboardEventInit = {}): Promise<void> {
  await act(async () => { textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...more })) })
  await settle()
}
const sent = (): unknown[] => requests.filter((item) => item.path.endsWith('/messages')).map((item) => item.body)

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  Element.prototype.scrollTo = (() => {}) as typeof Element.prototype.scrollTo
  window.localStorage.clear()
  openNote.mockClear()
  server = new Map()
  requests = []
  vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    requests.push({ method, path, body: typeof init?.body === 'string' ? JSON.parse(init.body) : null })
    if (path === '/api/agent/config') return json(config)
    if (path === '/api/agent/privacy') return json(method === 'PUT' ? JSON.parse(String(init?.body)) : { deny: [] })
    if (path === '/api/agent/sessions' && method === 'POST') {
      const made = detail(`s${String(server.size + 1)}`)
      server.set(made.id, made)
      return json(made)
    }
    if (path === '/api/agent/sessions') return json({ sessions: [...server.values()] })
    if (path.endsWith('/messages')) return onMessage()
    const found = server.get(path.split('/')[4] ?? '')
    return found === undefined ? json({ message: 'ありません' }, 404) : json(found)
  }))
  chat.newChat()
  chat.setDraft('')
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root.render(<ShellProvider value={shell}>{feature.panelTab?.render()}</ShellProvider>) })
  await settle()
})
afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
  vi.unstubAllGlobals()
})

describe('設定の画面', () => {
  const pane = async (id: string, over: Partial<Shell> = {}): Promise<void> => {
    requests = []
    const found = feature.settings?.find((item) => item.id === id)
    await act(async () => { root.render(<ShellProvider value={{ ...shell, ...over }}>{found?.render()}</ShellProvider>) })
    await settle()
  }
  const field = (label: string): HTMLInputElement =>
    [...host.querySelectorAll('label')].find((item) => item.textContent?.startsWith(label))?.querySelector('input') as HTMLInputElement
  const puts = (): unknown[] => requests.filter(({ method }) => method === 'PUT').map(({ path, body }) => ({ path, body }))

  it('Web を付けると注意が出て、外すと消える。まとめて選んでも付かない', async () => {
    await pane('agent')
    const warning = (): Element | null => host.querySelector('.agent-web-warning')
    expect(warning()).toBeNull()
    await act(async () => { field('Web を調べる').click() })
    await settle()
    expect(warning()?.textContent).toContain('外へ送られる')
    await press('Web 以外のすべて')
    expect(warning()).toBeNull()
    expect(puts()).toEqual([
      { path: '/api/agent/config', body: { permissions: ['read', 'web'] } },
      { path: '/api/agent/config', body: { permissions: expect.not.arrayContaining(['web']) } },
    ])
  })

  it('接続先を保存しても開いたまま。保存したと出し、変えたらその表示を消す', async () => {
    await pane('agent')
    const write = (value: string): Promise<void> => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field('モデル'), value)
      field('モデル').dispatchEvent(new Event('input', { bubbles: true }))
    })
    await write('m2')
    await press('保存')
    expect(puts()).toEqual([{ path: '/api/agent/config', body: { api: 'openai', baseUrl: 'http://x', model: 'm2' } }])
    expect(host.textContent).toContain('保存しました')
    await write('m3')
    expect(host.textContent).not.toContain('保存しました')
  })

  it('新しい会話の権限は、押した順にすぐ保存する', async () => {
    await pane('agent')
    await act(async () => { field('ノートを作る').click() })
    await press('読み取りのみ')
    expect(puts()).toEqual([
      { path: '/api/agent/config', body: { permissions: ['read', 'note_create'] } },
      { path: '/api/agent/config', body: { permissions: ['read'] } },
    ])
  })

  it('今の設定を読めなかったら、空の欄を出さない (保存すると上書きになる)', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('down')))
    await pane('agent-privacy')
    expect(host.querySelector('textarea')).toBeNull()
    expect(host.textContent).toContain('サーバーにつながりません')
  })

  it('書き込めないサーバーでは変えられない', async () => {
    await pane('agent-privacy', { mode: 'append-only' })
    expect(textarea().matches(':disabled')).toBe(true)
    expect(button('保存')?.matches(':disabled')).toBe(true)
  })
})

describe('見せない場所', () => {
  it('いくつ隠れるかを見せて保存し、開いているノートが当たれば名前を出さない', async () => {
    const overlay = document.createElement('div')
    document.body.append(overlay)
    const second = createRoot(overlay)
    await act(async () => { second.render(<ShellProvider value={shell}>{feature.overlay?.()}</ShellProvider>) })
    expect(host.querySelector('.agent-context')?.textContent).toBe('メモ')
    await press('権限 (1 / 14)')
    await act(async () => { [...host.querySelectorAll('button')].find((item) => item.textContent === '見せない場所')?.click() })
    const box = document.querySelector<HTMLTextAreaElement>('.dialog textarea')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(box, '仕事\nメモ\nない')
      box?.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const status = document.querySelector('.dialog [role=status]')?.textContent
    expect(status).toContain('1 件が隠れます')
    expect(status).toContain('ない')
    await act(async () => { document.querySelector<HTMLButtonElement>('.dialog [type=submit]')?.click() })
    await settle()
    expect(requests.at(-1)).toMatchObject({ method: 'PUT', path: '/api/agent/privacy', body: { deny: ['仕事', 'メモ', 'ない'] } })
    expect(document.querySelector('.dialog')).toBeNull()
    expect(host.querySelector('.agent-context')?.textContent).toBe('開いているノートは、見せない設定です')
    await act(async () => { await chat.hide([]); second.unmount() })
    overlay.remove()
  })
})

describe('送る', () => {
  it('Enter で、開いているノートと一緒に送る。変換中と Shift+Enter では送らない', async () => {
    onMessage = () => {
      server.set('s1', detail('s1', [{ role: 'user', text: 'やあ' }, { role: 'assistant', text: 'はい', reasoning: '', tools: [] }]))
      return new Response('data: {"type":"assistant"}\n\ndata: {"type":"text","text":"は"}\n\ndata: {"type":"done"}\n\n')
    }
    await type('やあ')
    await enter({ isComposing: true })
    await enter({ shiftKey: true })
    expect(sent()).toEqual([])
    await enter()
    expect(sent()).toEqual([{ text: 'やあ', currentPath: 'メモ.md' }])
    expect(host.querySelector('.agent-reply')?.textContent).toBe('はい')
    expect(textarea().value).toBe('')
  })

  it('断られたら、理由を出して書いた文を残す', async () => {
    onMessage = () => json({ message: 'まだ応答の途中です' }, 409)
    await type('大事な長文')
    await enter()
    expect(host.querySelector('[role=alert]')?.textContent).toBe('まだ応答の途中です')
    expect(textarea().value).toBe('大事な長文')
    expect(host.querySelectorAll('.agent-ask')).toHaveLength(0)
  })

  it('応答の途中で別の会話に替えたら、続きを混ぜない', async () => {
    let push = (_: string): void => {}
    onMessage = () => new Response(new ReadableStream<Uint8Array>({
      start(controller) { push = (text) => { controller.enqueue(new TextEncoder().encode(text)) } },
    }))
    await type('長い話')
    await enter()
    await act(async () => { push('data: {"type":"assistant"}\n\ndata: {"type":"text","text":"一つ目の答え"}\n\n') })
    await settle()
    expect(host.textContent).toContain('一つ目の答え')
    await press('新しい会話')
    await act(async () => { push('data: {"type":"text","text":"の続き"}\n\n') })
    await settle()
    expect(host.querySelector('.agent-messages')?.textContent).not.toContain('答え')
  })

  it('発言の書き直しは、やめれば何も変わらない', async () => {
    server.set('s1', detail('s1', [
      { role: 'user', text: '一' }, { role: 'assistant', text: 'A', reasoning: '', tools: [] },
      { role: 'user', text: '二' }, { role: 'assistant', text: 'B', reasoning: '', tools: [] },
    ]))
    await act(async () => { await chat.open('s1') })
    const edit = (): HTMLButtonElement | undefined => [...host.querySelectorAll<HTMLButtonElement>('.agent-ask button')][1]
    await act(async () => { edit()?.click() })
    expect(textarea().value).toBe('二')
    await press('やめる')
    expect(textarea().value).toBe('')
    expect(host.querySelectorAll('.agent-ask')).toHaveLength(2)
    onMessage = () => new Response('data: {"type":"done"}\n\n')
    await act(async () => { edit()?.click() })
    await type('二改')
    await enter()
    expect(sent()).toEqual([{ text: '二改', currentPath: 'メモ.md', replaceFrom: 1 }])
  })
})

describe('応答の表示', () => {
  it('HTML・画像・危ないリンクは動かさず、[[リンク]] は開ける', async () => {
    const text = '<img src=x onerror=alert(1)>\n\n![a](https://e.example/?q=秘密) [b](javascript:alert(1)) [c](https://ok.example) [[会議|打ち合わせ]] [[無い]] `[[会議]]`'
    server.set('s1', detail('s1', [{ role: 'user', text: 'x' }, { role: 'assistant', text, reasoning: '', tools: [] }]))
    await act(async () => { await chat.open('s1') })
    expect(host.querySelectorAll('.markdown img')).toHaveLength(0)
    expect([...host.querySelectorAll('.markdown a')].map((item) => item.getAttribute('href'))).toEqual(['https://ok.example'])
    expect(host.querySelector('.markdown code')?.textContent).toBe('[[会議]]')
    expect(host.querySelector('.markdown-wikilink.is-broken')?.textContent).toBe('無い')
    await press('打ち合わせ')
    expect(openNote).toHaveBeenCalledWith('仕事/会議.md')
  })

  it('途中経過を、最後の発言に足していく', () => {
    const start: ChatMessage[] = [{ role: 'user', text: 'x' }]
    const end = [
      { type: 'assistant' } as const,
      { type: 'tool', id: '1', name: 'read_note', summary: 'a.md' } as const,
      { type: 'tool_end', id: '1', message: 'だめ' } as const,
      { type: 'assistant' } as const,
      { type: 'text', text: '終' } as const,
    ].reduce(applyEvent, start)
    expect(end).toEqual([
      { role: 'user', text: 'x' },
      { role: 'assistant', text: '', reasoning: '', tools: [{ id: '1', name: 'read_note', summary: 'a.md', status: 'failed', message: 'だめ' }] },
      { role: 'assistant', text: '終', reasoning: '', tools: [] },
    ])
  })
})

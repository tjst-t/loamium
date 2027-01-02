/** @vitest-environment jsdom */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { drafts } from '@loamium/ui/src/drafts'
import { ShellProvider, type Shell } from '@loamium/ui/src/feature'
import type { SyncStatus } from '../contract'
import feature, { SyncButton, syncStore } from '../ui'

const READY: SyncStatus = {
  ready: true, remoteUrl: 'https://example.com/v.git', branch: 'main', hasToken: true, tokenFromEnv: false,
  auto: false, running: false, changed: 2, unsent: 0, lastSyncAt: null, last: null,
}
let status: SyncStatus
let sent: { method: string; path: string; body: unknown }[]
let root: Root
const openNote = vi.fn()

const render = async (mode = 'full'): Promise<void> => {
  const shell = { mode, openNote, dismiss: () => {} } as unknown as Shell
  const Overlay = (): ReturnType<NonNullable<typeof feature.overlay>> => feature.overlay?.() ?? null
  await act(async () => { root.render(<ShellProvider value={shell}><SyncButton /><Overlay /></ShellProvider>); await Promise.resolve() })
}
const button = (name: string): HTMLButtonElement => {
  const found = [...document.querySelectorAll('button')].find((item) => item.textContent === name || item.getAttribute('aria-label')?.startsWith(name))
  if (found === undefined) throw new Error(`ボタンがない: ${name}`)
  return found
}
const press = async (name: string): Promise<void> => {
  await act(async () => { button(name).click(); await new Promise((done) => { setTimeout(done, 0) }) })
}
const type = (input: HTMLInputElement, value: string): void => {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  status = READY
  sent = []
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    if (method !== 'GET') sent.push({ method, path, body: typeof init?.body === 'string' ? JSON.parse(init.body) as unknown : null })
    return Promise.resolve(Response.json(path === '/api/sync/now' ? { ok: true, pulled: [], conflicts: [] } : status))
  })
  document.body.innerHTML = '<div id="app"></div>'
  root = createRoot(document.querySelector('#app') as HTMLElement)
})
afterEach(() => {
  act(() => { syncStore.close(); root.unmount() })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  openNote.mockReset()
})

describe('同期の画面', () => {
  it('送っていない変更を印で知らせ、打ちかけを保存してから同期する', async () => {
    const order: string[] = []
    vi.spyOn(drafts, 'flushAll').mockImplementation(() => { order.push(`flush ${String(sent.length)}`); return Promise.resolve(true) })
    await render()
    expect(button('同期').className).toContain('is-waiting')
    await press('同期')
    expect(document.body.textContent).toContain('2 ファイル')
    await press('今すぐ同期')
    expect(order).toEqual(['flush 0'])
    expect(sent).toEqual([{ method: 'POST', path: '/api/sync/now', body: null }])
  })

  it('保存できていないノートがあれば、同期しない', async () => {
    vi.spyOn(drafts, 'flushAll').mockResolvedValue(false)
    await render()
    await press('同期')
    await press('今すぐ同期')
    expect(sent).toEqual([])
    expect(document.querySelector('.dialog-error')?.textContent).toContain('保存できていないノート')
  })

  it('ぶつかったノートを出し、押すと開く', async () => {
    status = { ...READY, last: { ok: false, committed: true, pulled: [], pushed: false, conflicts: ['a.md'], problem: { code: 'conflict', message: 'ぶつかりました' } } }
    await render()
    await press('同期できていません')
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('ぶつかりました')
    await press('a.md')
    expect(openNote).toHaveBeenCalledWith('a.md')
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })

  it('同期先を決める。変えていない欄は送らない', async () => {
    status = { ...READY, ready: false, remoteUrl: '', hasToken: false, problem: { code: 'no_remote', message: '同期先が決まっていません' } }
    await render()
    expect(button('同期').className).not.toMatch(/is-waiting|is-trouble/)
    await press('同期')
    await press('同期先を決める')
    type(document.querySelector('input[type="text"]') as HTMLInputElement, 'git@example.com:me/v.git')
    status = READY
    await press('保存')
    expect(sent).toEqual([{ method: 'PUT', path: '/api/sync/config', body: { remoteUrl: 'git@example.com:me/v.git' } }])
    await press('同期先を変える')
    type(document.querySelector('input[type="password"]') as HTMLInputElement, 'tok')
    await press('保存')
    expect(sent[1]?.body).toEqual({ token: 'tok' })
  })

  it('自動で同期するかを選べる', async () => {
    await render()
    await press('同期')
    await act(async () => { document.querySelector<HTMLInputElement>('input[type="checkbox"]')?.click(); await Promise.resolve() })
    expect(sent).toEqual([{ method: 'PUT', path: '/api/sync/config', body: { auto: true } }])
  })

  it('自動なら、画面に戻ったときに受け取る。同期したばかり・休んでいるときはしない', async () => {
    const back = async (next: Partial<SyncStatus>): Promise<number> => {
      status = { ...READY, auto: true, ...next }
      sent = []
      await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await new Promise((done) => { setTimeout(done, 20) }) })
      return sent.filter((item) => item.path === '/api/sync/now').length
    }
    const old = new Date(Date.now() - 120_000).toISOString()
    status = { ...READY, auto: true, lastSyncAt: new Date().toISOString() }
    await render()
    expect(await back({ lastSyncAt: old })).toBe(1)
    expect(await back({ lastSyncAt: new Date().toISOString() })).toBe(0)
    const failed = { ok: false, committed: false, pulled: [], pushed: false, conflicts: [] }
    expect(await back({ lastSyncAt: old, last: { ...failed, problem: { code: 'auth', message: 'x' } } })).toBe(0)
    expect(await back({ lastSyncAt: old, last: { ...failed, problem: { code: 'offline', message: 'x' } } })).toBe(1)
    expect(await back({ lastSyncAt: old, auto: false })).toBe(0)
  })

  it('書き込みを制限したサーバーでは、同期も設定もできない', async () => {
    await render('read-only')
    await press('同期')
    expect(button('今すぐ同期').disabled).toBe(true)
    expect(document.body.textContent).not.toContain('同期先を変える')
  })
})

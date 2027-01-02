/** @vitest-environment jsdom */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { drafts } from '@loamium/ui/src/drafts'
import { ShellProvider, type Shell } from '@loamium/ui/src/feature'
import type { SyncConflict, SyncStatus } from '../contract'
import feature, { SyncButton, syncStore } from '../ui'

const READY: SyncStatus = {
  ready: true, remoteUrl: 'https://example.com/v.git', branch: 'main', hasToken: true, tokenFromEnv: false,
  auto: false, running: false, changed: 2, unsent: 0, lastSyncAt: null, last: null,
}
let status: SyncStatus
let sent: { method: string; path: string; body: unknown }[]
let root: Root
let conflicts: SyncConflict[]
let onResolve: () => void
const openNote = vi.fn()

const render = async (mode = 'full'): Promise<void> => {
  const shell = { mode, openNote, dismiss: () => {} } as unknown as Shell
  const Overlay = (): ReturnType<NonNullable<typeof feature.overlay>> => feature.overlay?.() ?? null
  await act(async () => { root.render(<ShellProvider value={shell}><SyncButton /><Overlay /></ShellProvider>); await Promise.resolve() })
}
const button = (name: string): HTMLButtonElement => {
  const found = [...document.querySelectorAll('button')].find((item) => item.textContent === name || item.getAttribute('aria-label')?.startsWith(name) || item.querySelector('strong')?.textContent === name)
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
  conflicts = []
  onResolve = () => { status = READY }
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    if (method !== 'GET') sent.push({ method, path, body: typeof init?.body === 'string' ? JSON.parse(init.body) as unknown : null })
    if (path === '/api/sync/conflicts') return Promise.resolve(Response.json({ conflicts }))
    if (path === '/api/sync/resolve') onResolve()
    return Promise.resolve(Response.json(path === '/api/sync/now' || path === '/api/sync/resolve' || path === '/api/sync/link' ? { ok: true, pulled: [], conflicts: [] } : status))
  })
  document.body.innerHTML = '<div id="app"></div>'
  root = createRoot(document.querySelector('#app') as HTMLElement)
})
afterEach(() => {
  act(() => { syncStore.close(); root.unmount() })
  syncStore.reset()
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

  describe('ぶつかったものを選ぶ', () => {
    const CONFLICT: SyncStatus = { ...READY, changed: 0, last: { ok: false, committed: true, pulled: [], pushed: false, conflicts: ['a.md', 'b.png'], problem: { code: 'conflict', message: 'ぶつかりました' } } }
    const NOTE: SyncConflict = { path: 'a.md', base: '1\n', mine: { oid: 'm1', size: 5, text: '自分\n' }, theirs: { oid: 't1', size: 5, text: '相手\n' } }
    const IMAGE: SyncConflict = { path: 'b.png', mine: { oid: 'm2', size: 2048 }, theirs: { oid: 't2', size: 10 } }
    const begin = async (): Promise<void> => {
      await render()
      await press('同期できていません')
      await press('違いを見て選ぶ')
    }

    it('1 つずつ決め、全部決まったらまとめて送る', async () => {
      status = CONFLICT
      conflicts = [NOTE, IMAGE]
      await begin()
      expect(document.querySelector('.dialog-sub')?.textContent).toBe('1 / 2  a.md')
      await press('両方残す')
      await press('これに決める')
      expect(document.querySelector('.dialog-sub')?.textContent).toBe('2 / 2  b.png')
      expect(document.body.textContent).toContain('2 KB')
      expect(sent).toEqual([])
      await press('両方残す (同期先のものは別の名前にする)')
      await press('これに決める')
      expect(sent).toEqual([{ method: 'POST', path: '/api/sync/resolve', body: { files: [
        { path: 'a.md', mine: 'm1', theirs: 't1', text: '自分\n\n相手\n' }, { path: 'b.png', mine: 'm2', theirs: 't2', take: 'both' },
      ] } }])
      expect(document.body.textContent).not.toContain('ぶつかりました')
    })

    it('設定の画面からでも選べる。選んでいる途中で画面を離れたら、選ぶ画面も消える', async () => {
      status = CONFLICT
      conflicts = [NOTE]
      const shell = { mode: 'full', openNote, dismiss: () => {} } as unknown as Shell
      const show = async (page: boolean): Promise<void> => {
        act(() => { root.render(<ShellProvider value={shell}>{page && feature.settings?.[0]?.render()}{feature.overlay?.()}</ShellProvider>) })
        // 開いてから読むので、届くまで待つ
        await act(async () => { await new Promise((done) => { setTimeout(done, 5) }) })
      }
      await show(true)
      expect(document.querySelector('[role="dialog"]')).toBeNull()
      await press('違いを見て選ぶ')
      expect(document.querySelector('[role="dialog"]')).not.toBeNull()
      await show(false)
      expect(document.querySelector('[role="dialog"]')).toBeNull()
    })

    it('残りをまとめて決められる', async () => {
      status = CONFLICT
      conflicts = [NOTE, IMAGE]
      await render()
      await press('同期できていません')
      await press('2 件をこれに決めて同期')
      expect(sent).toEqual([{ method: 'POST', path: '/api/sync/resolve', body: { files: [
        { path: 'a.md', mine: 'm1', theirs: 't1', text: '自分\n\n相手\n' }, { path: 'b.png', mine: 'm2', theirs: 't2', take: 'both' },
      ] } }])
    })

    it('途中でやめても決めたものは残り、選び直せる', async () => {
      status = CONFLICT
      conflicts = [NOTE, IMAGE]
      await begin()
      await press('両方残す')
      await press('これに決める')
      await press('あとで決める')
      expect(document.querySelector('.sync-files')?.textContent).toContain('a.md — 決めました')
      await press('違いを見て選ぶ')
      expect(document.querySelector('.dialog-sub')?.textContent).toContain('b.png')
      await press('あとで決める')
      await press('a.md を選び直す')
      expect(document.querySelector('.dialog-sub')?.textContent).toContain('a.md')
      expect(sent).toEqual([])
    })

    it('選んでいる間に変わったものだけ、もう一度聞く', async () => {
      status = CONFLICT
      conflicts = [{ ...NOTE, theirs: null, base: undefined } as unknown as SyncConflict, IMAGE]
      onResolve = () => { conflicts = [conflicts[0] as SyncConflict, { ...IMAGE, theirs: { oid: 't3', size: 11 } }] }
      await begin()
      expect(document.querySelector('[role="dialog"]')?.textContent).toContain('このファイルを消す')
      await press('この端末')
      await press('これに決める')
      await press('同期先')
      await press('これに決める')
      expect(document.querySelector('.dialog-error')?.textContent).toContain('もう一度選んで')
      expect(document.querySelector('.sync-files')?.textContent).toMatch(/a\.md — 決めました.*b\.png$/)
    })

    it('まだ記録していない変更があれば、先に同期して比べ直す', async () => {
      status = { ...CONFLICT, changed: 1 }
      conflicts = [IMAGE]
      await begin()
      expect(sent.map(({ path }) => path)).toEqual(['/api/sync/now'])
      expect(document.querySelector('.dialog-sub')?.textContent).toBe('b.png')
    })
  })

  it('git のリポジトリでない vault でも、つなげる。届かなければ入れた URL のまま直せる', async () => {
    status = { ...READY, ready: false, remoteUrl: '', branch: '', problem: { code: 'no_repo', message: 'まだ' } }
    await render()
    await press('同期')
    expect(document.querySelector('[role="alert"]')).toBeNull()
    await press('同期先を決める')
    type(document.querySelector('input[type="text"]') as HTMLInputElement, 'https://example.com/x.git')
    const before = fetch
    vi.stubGlobal('fetch', (path: string, init?: RequestInit) => (path === '/api/sync/link'
      ? Promise.resolve(Response.json({ error: 'not_found', message: '見つかりません' }, { status: 400 })) : before(path, init)))
    await press('つないで同期する')
    expect(document.querySelector('.dialog-error')?.textContent).toContain('見つかりません')
    expect(document.querySelector<HTMLInputElement>('input[type="text"]')?.value).toBe('https://example.com/x.git')
  })

  it('別々に作られたノートは、人が押してから合わせる', async () => {
    status = { ...READY, last: { ok: false, committed: true, pulled: [], pushed: false, conflicts: [], problem: { code: 'unrelated', message: '別のノート' } } }
    await render()
    await press('同期できていません')
    expect(sent).toEqual([])
    await press('両方のノートを合わせる')
    expect(sent).toEqual([{ method: 'POST', path: '/api/sync/link', body: {} }])
  })

  it('同期先を決める。変えていない欄は送らない', async () => {
    status = { ...READY, ready: false, remoteUrl: '', hasToken: false, problem: { code: 'no_remote', message: '同期先が決まっていません' } }
    await render()
    expect(button('同期').className).not.toMatch(/is-waiting|is-trouble/)
    await press('同期')
    await press('同期先を決める')
    type(document.querySelector('input[type="text"]') as HTMLInputElement, 'git@example.com:me/v.git')
    status = READY
    await press('つないで同期する')
    expect(sent).toEqual([{ method: 'POST', path: '/api/sync/link', body: { remoteUrl: 'git@example.com:me/v.git' } }])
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

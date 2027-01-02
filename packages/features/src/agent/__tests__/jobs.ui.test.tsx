import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ShellProvider, type Shell } from '@loamium/ui/src/feature'
import type { AgentJobsView, AgentJobView } from '../contract'
import { chat } from '../chat'
import feature from '../ui'

const base: AgentJobView = { name: '朝', schedule: '0 7 * * 1,3', prompt: 'まとめて', permissions: ['read'], enabled: true, maxTurns: 20, timeoutSec: 300, running: false, nextRunAt: '2027-01-04T00:00:00Z' }
let view: AgentJobsView
let requests: { method: string; path: string; body: unknown }[]
let refuse: string | null
let host: HTMLDivElement
let root: Root
const openPanel = vi.fn()
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status })
const settle = (): Promise<void> => act(async () => { await new Promise((resolve) => { setTimeout(resolve, 5) }) })
const button = (label: string): HTMLButtonElement | undefined => [...host.querySelectorAll('button')]
  .find((item) => item.getAttribute('aria-label') === label || item.textContent?.trim() === label)
const press = async (label: string): Promise<void> => { await act(async () => { button(label)?.click() }); await settle() }
const field = (label: string): HTMLInputElement => [...host.querySelectorAll('label')]
  .find((item) => item.textContent?.startsWith(label))?.querySelector('input, textarea') as HTMLInputElement
const write = (input: HTMLInputElement, value: string): Promise<void> => act(async () => {
  Object.getOwnPropertyDescriptor(input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value')?.set?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
})
const sent = (): unknown[] => requests.filter(({ method }) => method !== 'GET')
async function show(mode = 'full'): Promise<void> {
  const shell = { mode, notes: [], currentPath: null, openPanel } as unknown as Shell
  const pane = feature.settings?.find(({ id }) => id === 'agent-jobs')
  await act(async () => { root.render(<ShellProvider value={shell}>{pane?.render()}{feature.overlay?.()}</ShellProvider>) })
  await settle()
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  openPanel.mockClear()
  view = { jobs: [base], timeZone: 'Asia/Tokyo' }
  requests = []
  refuse = null
  vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    requests.push({ method, path, body: typeof init?.body === 'string' ? JSON.parse(init.body) : null })
    if (path === '/api/agent/config') return json({ permissions: ['read', 'journal_append'] })
    if (method !== 'GET' && refuse !== null) return json({ error: 'x', message: refuse }, 409)
    return path === '/api/agent/jobs' && method === 'GET' ? json(view) : json({})
  }))
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
  vi.unstubAllGlobals()
})

describe('定期実行の画面', () => {
  it('いつ動くか・前回どうなったかを見せ、失敗の理由も出す。会話を開ける', async () => {
    view.jobs = [{ ...base, last: { at: '2027-01-02T00:00:00Z', result: 'error', error: '接続先につながりません', sessionId: 's1' } }]
    await show()
    expect(host.textContent).toContain('毎週月・水 7:00 ・ 次は 1/4')
    expect(host.querySelector('.is-flag')?.textContent).toContain('失敗しました: 接続先につながりません')
    const open = vi.spyOn(chat, 'open').mockResolvedValue()
    await press('朝 の会話を開く')
    expect(open).toHaveBeenCalledWith('s1')
    expect(openPanel).toHaveBeenCalledWith('agent')
    open.mockRestore()
  })

  it('足すときは、新しい会話と同じ権限から始める', async () => {
    await show()
    await press('定期実行を足す')
    expect(button('保存')?.disabled).toBe(true)
    await write(field('名前'), '夜')
    await write(field('頼むこと'), '片付けて')
    await act(async () => { field('毎週').click() })
    await act(async () => { field('金').click() })
    await press('保存')
    expect(sent()).toEqual([{ method: 'POST', path: '/api/agent/jobs', body: { name: '夜', schedule: '0 7 * * 1,5', prompt: '片付けて', permissions: ['read', 'journal_append'], maxTurns: 20, timeoutSec: 300 } }])
    expect(host.querySelector('[role=dialog]')).toBeNull()
  })

  it('読めない予定は保存させない。断られたら、書いたものを残して理由を出す', async () => {
    await show()
    await press('朝 を変える')
    await act(async () => { field('自分で書く').click() })
    const cron = host.querySelector<HTMLInputElement>('.job-cron') as HTMLInputElement
    expect(cron.value).toBe('0 7 * * 1,3')
    await write(cron, '0 30 * * *')
    expect(host.querySelector('[role=dialog] .dialog-error')?.textContent).toContain('時は 0〜23')
    expect(button('保存')?.disabled).toBe(true)
    await write(cron, '0 0 30 2 *')
    expect(host.textContent).toContain('この日は来ません')
    await write(cron, '*/30 * * * *')
    refuse = '同じ名前の予定があります'
    await press('保存')
    expect(host.querySelector('[role=dialog]')?.textContent).toContain('同じ名前の予定があります')
    expect(field('頼むこと').value).toBe('まとめて')
  })

  it('止める・今すぐ動かす・消す。だめなら理由を出す', async () => {
    await show()
    await act(async () => { host.querySelector<HTMLInputElement>('.job-name input')?.click() })
    await settle()
    await press('朝 を今すぐ動かす')
    await press('朝 を削除')
    expect(sent()).toHaveLength(2)
    await press('削除')
    const path = `/api/agent/jobs/${encodeURIComponent('朝')}`
    expect(sent()).toEqual([
      { method: 'PUT', path, body: { enabled: false } }, { method: 'POST', path: `${path}/run`, body: {} }, { method: 'DELETE', path, body: null },
    ])
    refuse = 'エージェントの接続先が設定されていません'
    await press('朝 を今すぐ動かす')
    expect(host.querySelector('[role=alert]')?.textContent).toContain('接続先が設定されていません')
  })

  it('設定のファイルが壊れている間と、書き込めないサーバーでは、足せない', async () => {
    view = { jobs: [], timeZone: 'UTC', problem: '読めません' }
    await show()
    expect(host.textContent).toContain('直すまで、どの予定も動きません')
    expect(button('定期実行を足す')?.disabled).toBe(true)
    view = { jobs: [base], timeZone: 'UTC' }
    await act(async () => { root.render(null) })
    await show('read-only')
    expect(button('定期実行を足す')?.disabled).toBe(true)
    expect(button('朝 を変える')?.disabled).toBe(true)
  })
})

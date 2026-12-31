import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { VaultEvents, type ChangedPaths } from '../vault-events'

class FakeSource {
  static readonly CLOSED = 2
  static all: FakeSource[] = []
  readyState = 1
  onopen: (() => void) | null = null
  onmessage: ((e: { data: string }) => void) | null = null
  onerror: (() => void) | null = null
  constructor() { FakeSource.all.push(this) }
  close(): void { this.readyState = 2 }
}
let visible = 'visible'
let seen: (string[] | null)[]
let events: VaultEvents
let disconnect: () => void
const show = (state: string): void => { visible = state; document.dispatchEvent(new Event('visibilitychange')) }

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('EventSource', FakeSource)
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visible as DocumentVisibilityState)
  FakeSource.all = []
  visible = 'visible'
  seen = []
  events = new VaultEvents()
  events.subscribe((paths: ChangedPaths) => { seen.push(paths === null ? null : [...paths]) })
  disconnect = events.connect()
})
afterEach(() => { disconnect(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('vault の変更の知らせ', () => {
  it('続けて来たものは 1 回にまとめる。壊れた知らせは無視する', () => {
    const source = FakeSource.all[0]
    source?.onopen?.()
    source?.onmessage?.({ data: '{"path":"a.md","op":"upsert"}' })
    source?.onmessage?.({ data: '{"path":"b.md","op":"remove"}' })
    source?.onmessage?.({ data: 'こわれている' })
    vi.advanceTimersByTime(300)
    expect(seen).toEqual([['a.md', 'b.md']])
    expect(events.revision()).toBe(1)
  })

  it('つなぎ直したら、何が変わったか分からないものとして知らせる', () => {
    const source = FakeSource.all[0]
    source?.onopen?.()
    source?.onopen?.()
    vi.advanceTimersByTime(300)
    expect(seen).toEqual([null])
  })

  it('隠れたら切り、戻ったらつなぎ直して取り直す', () => {
    FakeSource.all[0]?.onopen?.()
    show('hidden')
    expect(FakeSource.all[0]?.readyState).toBe(2)
    show('visible')
    FakeSource.all[1]?.onopen?.()
    vi.advanceTimersByTime(300)
    expect(seen).toEqual([null])
  })

  it('断られてもつなぎ直し続ける', () => {
    const source = FakeSource.all[0]
    source?.close()
    source?.onerror?.()
    vi.advanceTimersByTime(5000)
    expect(FakeSource.all).toHaveLength(2)
  })
})

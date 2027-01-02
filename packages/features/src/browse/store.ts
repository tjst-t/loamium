import { useSyncExternalStore } from 'react'
import type { Sort } from './view'

/** 一覧の状態。ノートを開いて戻ってきても、同じ場所から続けられるように画面の外に持つ */
interface BrowseState {
  folder: string
  query: string
  sort: Sort
  /** 隣に出しているもの */
  picked: string | null
}

let state: BrowseState = { folder: '', query: '', sort: { key: 'updated', desc: true }, picked: null }
const listeners = new Set<() => void>()

export function setBrowse(change: Partial<BrowseState>): void {
  state = { ...state, ...change }
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export const useBrowse = (): BrowseState => useSyncExternalStore(subscribe, () => state)

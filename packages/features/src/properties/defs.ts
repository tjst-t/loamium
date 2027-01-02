import { useEffect, useSyncExternalStore } from 'react'
import { apiJson } from '@loamium/ui/src/api'
import type { PropertyDefs } from '@loamium/shared'
import { propertiesApi, type PropertyTypeChange, type PropertyTypes } from './contract'

/**
 * キーごとの種類と選択肢。編集欄と情報パネルが同じものを見るので、画面に 1 つだけ持つ。
 * 届くまで・取れないときは空 (値の形から当てた種類で見える)。
 */
let defs: PropertyDefs = {}
let latest = 0
const listeners = new Set<() => void>()

function accept(next: PropertyDefs): void {
  // 中身が同じなら入れ替えない (ノートを開くたびに描き直さない)
  if (JSON.stringify(next) === JSON.stringify(defs)) return
  defs = next
  for (const listener of listeners) listener()
}

/** 後から出した要求の答えだけを使う */
async function request(init?: RequestInit): Promise<void> {
  const turn = ++latest
  const { types } = await apiJson<PropertyTypes>(propertiesApi.types(), init)
  if (turn === latest) accept(types)
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** ノートを開くたびに取り直す (設定のファイルは、ほかのエディタや同期でも変わる) */
export function useDefs(path: string | null): PropertyDefs {
  useEffect(() => { request().catch(() => { /* 当てた種類で使える */ }) }, [path])
  return useKnownDefs()
}

/** 取り直して、届くまで待つ (設定の画面) */
export const loadDefs = (): Promise<void> => request()

/** いま届いているもの (取り直さない)。編集欄のほかで使う */
export const useKnownDefs = (): PropertyDefs => useSyncExternalStore(subscribe, () => defs)

export const saveDef = (change: PropertyTypeChange): Promise<void> =>
  request({ method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(change) })

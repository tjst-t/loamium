import { isSearchSort } from '@loamium/shared'
import type { SearchParams } from '@loamium/ui/src/route'

/**
 * 詳細検索の履歴 (task #66)。**この端末のブラウザにだけ**残す (vault には書かない)。
 * 打つたびに検索するので、残すのは Enter を押すか、結果を選んだときの条件だけ。
 */
const KEY = 'loamium.search-history'
const MAX = 12

/** 同じ条件か。並び順だけの違いは同じとみなす */
export const idOf = ({ q, tags, folder }: SearchParams): string => JSON.stringify([q.trim(), [...tags].sort(), folder])

function parse(value: unknown): SearchParams | null {
  if (typeof value !== 'object' || value === null) return null
  const { q, tags, folder, sort } = value as Record<string, unknown>
  if (typeof q !== 'string' || typeof folder !== 'string' || !Array.isArray(tags)) return null
  return { q, folder, tags: tags.filter((tag): tag is string => typeof tag === 'string'), sort: isSearchSort(sort) ? sort : 'relevance' }
}

export function readHistory(): SearchParams[] {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? '[]')
    return Array.isArray(value) ? value.flatMap((item) => parse(item) ?? []).slice(0, MAX) : []
  } catch {
    return []
  }
}

/** 先頭に足す。条件が空なら何もしない。戻り値は足したあとの全部 */
export function addHistory(params: SearchParams): SearchParams[] {
  const before = readHistory()
  if (isIdle(params)) return before
  const next = [{ ...params, q: params.q.trim() }, ...before.filter((item) => idOf(item) !== idOf(params))].slice(0, MAX)
  write(next)
  return next
}

export function clearHistory(): SearchParams[] {
  write([])
  return []
}

function write(items: readonly SearchParams[]): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(items))
  } catch {
    // 保存できないブラウザでも、検索そのものは使える
  }
}

/** 条件が何も無い */
export const isIdle = ({ q, tags, folder }: SearchParams): boolean => q.trim() === '' && tags.length === 0 && folder === ''

export const labelOf = ({ q, tags, folder }: SearchParams): string =>
  [q, ...tags.map((tag) => `#${tag}`), folder === '' ? '' : `${folder}/`].filter((part) => part !== '').join(' ')

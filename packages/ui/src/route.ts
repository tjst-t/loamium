import { useCallback, useEffect, useState } from 'react'
import { isSearchSort, type SearchSort } from '@loamium/shared'

/**
 * URL ルーティング (task #2)。
 *
 * 開いているノートを URL に載せる。ブラウザの戻る/進むがノート履歴になり、
 * URL をそのまま共有・ブックマークできる。ルータは入れない —
 * 状態は「開いているノートのパス」1 つだけなので History API で足りる。
 */
const PATH_PARAM = 'path'

/** 詳細検索ページの条件 (task #8)。1 つでも入っていれば検索ページを開く */
export interface SearchParams {
  q: string
  /** 全部が付いたノートだけ */
  tags: readonly string[]
  folder: string
  sort: SearchSort
}

export const EMPTY_SEARCH: SearchParams = { q: '', tags: [], folder: '', sort: 'relevance' }

export function searchParamsFromSearch(search: string): SearchParams | null {
  const params = new URLSearchParams(search)
  if (!['q', 'tag', 'folder'].some((key) => params.has(key))) return null
  const sort = params.get('sort')
  return {
    q: params.get('q') ?? '',
    tags: [...new Set(params.getAll('tag').filter((tag) => tag !== ''))],
    folder: params.get('folder') ?? '',
    sort: isSearchSort(sort) ? sort : 'relevance',
  }
}

export function searchForQuery(params: SearchParams): string {
  const query = new URLSearchParams()
  query.set('q', params.q)
  for (const tag of params.tags) query.append('tag', tag)
  if (params.folder !== '') query.set('folder', params.folder)
  if (params.sort !== 'relevance') query.set('sort', params.sort)
  return `?${query.toString()}`
}

/** URL の `?path=` から vault パスを取り出す。無ければ null */
export function pathFromSearch(search: string): string | null {
  const raw = new URLSearchParams(search).get(PATH_PARAM)
  if (raw === null) return null
  // 先頭の `/` は落とす (vault パスは常に相対)
  const path = raw.replace(/^\/+/, '').trim()
  return path === '' ? null : path
}

/** vault パスを `?path=…` へ。null なら空 (ルート) */
export function searchForPath(path: string | null): string {
  if (path === null) return ''
  return `?${new URLSearchParams({ [PATH_PARAM]: path }).toString()}`
}

/**
 * 履歴の何番目にいるかを `history.state` に載せる。ブラウザは「進めるか」を教えてくれないので、
 * 一番先まで行った番号をタブごとに憶えて比べる。
 */
const LAST_KEY = 'loamium.history-last'
const indexOf = (state: unknown): number => {
  if (typeof state !== 'object' || state === null) return 0
  const { index } = state as Record<string, unknown>
  return typeof index === 'number' ? index : 0
}
const lastIndex = (): number => Number(window.sessionStorage.getItem(LAST_KEY) ?? 0)

/** 番号の無い項目 = いま新しく開いた所。前に憶えた「先」はもう無い (再読み込みなら番号が残っている) */
function startIndex(): number {
  const state: unknown = window.history.state
  const now = indexOf(state)
  if (now === 0 && (typeof state !== 'object' || state === null || !('index' in state))) {
    window.history.replaceState({ index: 0 }, '')
    window.sessionStorage.setItem(LAST_KEY, '0')
  }
  return now
}

function writeHistory(url: string, replace: boolean): number {
  const now = indexOf(window.history.state)
  if (replace) {
    window.history.replaceState({ index: now }, '', url)
    return now
  }
  // 途中から新しく開くと、その先は消える
  window.history.pushState({ index: now + 1 }, '', url)
  window.sessionStorage.setItem(LAST_KEY, String(now + 1))
  return now + 1
}

export interface Route {
  canBack: boolean
  canForward: boolean
  path: string | null
  /** 詳細検索ページを開いているならその条件。ノートを開いているなら null */
  search: SearchParams | null
  /** 履歴に積んで移動する。`replace` なら積まずに置き換える (起動直後の着地など) */
  navigate: (path: string | null, options?: { replace?: boolean }) => void
  /** 詳細検索ページへ。条件を変えるたびに履歴を積むと戻るが使い物にならないので replace */
  navigateSearch: (params: Partial<SearchParams>, options?: { replace?: boolean }) => void
}

export function useRoute(): Route {
  const [path, setPath] = useState<string | null>(() => pathFromSearch(window.location.search))
  const [search, setSearch] = useState<SearchParams | null>(() => searchParamsFromSearch(window.location.search))
  const [index, setIndex] = useState(startIndex)

  // 戻る/進む
  useEffect(() => {
    const onPop = (event: PopStateEvent): void => {
      setIndex(indexOf(event.state))
      setPath(pathFromSearch(window.location.search))
      setSearch(searchParamsFromSearch(window.location.search))
    }
    window.addEventListener('popstate', onPop)
    return () => { window.removeEventListener('popstate', onPop) }
  }, [])

  const navigate = useCallback<Route['navigate']>((next, options) => {
    const url = `${window.location.pathname}${searchForPath(next)}`
    // 同じノートを開き直しても履歴は積まない (ツリーの二度押しで戻るが効かなくなるのを防ぐ)
    const replace = options?.replace === true || next === pathFromSearch(window.location.search)
    setIndex(writeHistory(url, replace))
    setPath(next)
    setSearch(null)
  }, [])

  const navigateSearch = useCallback<Route['navigateSearch']>((params, options) => {
    const next = { ...EMPTY_SEARCH, ...searchParamsFromSearch(window.location.search), ...params }
    const url = `${window.location.pathname}${searchForQuery(next)}`
    // 条件を 1 文字変えるたびに履歴を積むと戻るが使い物にならない。
    // 検索ページを**開く**ときだけ積み、条件の変更は置き換える
    const replace = options?.replace ?? searchParamsFromSearch(window.location.search) !== null
    setIndex(writeHistory(url, replace))
    setPath(null)
    setSearch(next)
  }, [])

  return { path, search, canBack: index > 0, canForward: index < lastIndex(), navigate, navigateSearch }
}

import type { SearchHit, SearchSort } from '@loamium/shared'

/** search 機能の REST 契約。**両側が import する**ので React も Node も含めない */
export interface SearchResult {
  hits: SearchHit[]
  truncated: boolean
  /** 打ったとおりの一致が無く、綴りの近いものを返した */
  loose?: true
  /** hits にあるノートの更新日時 (ISO 8601) */
  updated: Record<string, string>
}

export interface SearchFilters {
  /** 全部のタグが付いたノートだけ。親タグは子タグにも一致する */
  tags?: readonly string[]
  /** このフォルダ配下だけ */
  folder?: string
  /** 省くと一致の強い順 */
  sort?: SearchSort
  limit?: number
}

export const searchApi = {
  /** タグは `tag=` を並べて送る */
  search: (query: string, { tags = [], folder = '', sort = 'relevance', limit }: SearchFilters = {}): string => {
    const params = new URLSearchParams({ q: query })
    for (const tag of tags) params.append('tag', tag)
    if (folder !== '') params.set('folder', folder)
    if (sort !== 'relevance') params.set('sort', sort)
    if (limit !== undefined) params.set('limit', String(limit))
    return `/api/search?${params.toString()}`
  },
}

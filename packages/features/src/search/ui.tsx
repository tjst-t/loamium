import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type JSX } from 'react'
import { Search, X } from 'lucide-react'
import { isSearchSort, SEARCH_SORTS, type SearchSort } from '@loamium/shared'
import { apiJson, type SearchHit, type TreeNode } from '@loamium/ui/src/api'
import { defineUiFeature, useShell } from '@loamium/ui/src/feature'
import { EMPTY_SEARCH } from '@loamium/ui/src/route'
import { useIsMobile, useIsTablet } from '@loamium/ui/src/use-media'
import { useVaultRevision } from '@loamium/ui/src/vault-events'
import { searchApi, type SearchResult } from './contract'
import { tagsApi, type TagCount } from '../tags/contract'
import { addHistory, clearHistory, idOf, isIdle, labelOf, readHistory } from './history'
import { Preview, type Picked } from './preview'
import { highlight, LOOSE_NOTE, matchedText, SearchPalette } from './palette'

const baseNameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '')

/** ツリーからフォルダのパスだけを平坦に取り出す */
function foldersOf(tree: TreeNode[]): string[] {
  const out: string[] = []
  const walk = (nodes: TreeNode[]): void => {
    for (const node of nodes) {
      if (node.type !== 'folder') continue
      out.push(node.path)
      walk(node.children ?? [])
    }
  }
  walk(tree)
  return out
}

/** 1 ノート分のヒット */
interface Group {
  path: string
  hits: SearchHit[]
}

function groupByNote(hits: SearchHit[]): Group[] {
  const groups = new Map<string, Group>()
  for (const hit of hits) {
    const group = groups.get(hit.path) ?? { path: hit.path, hits: [] }
    group.hits.push(hit)
    groups.set(hit.path, group)
  }
  return [...groups.values()]
}

/** 更新日時。今年のものは年を省く */
function shortDate(iso: string): string {
  const at = new Date(iso)
  const day = `${String(at.getMonth() + 1)}/${String(at.getDate())}`
  if (at.getFullYear() !== new Date().getFullYear()) return `${String(at.getFullYear())}/${day}`
  return `${day} ${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`
}

const SORT_LABELS: Record<SearchSort, string> = { relevance: '一致の強い順', updated: '更新の新しい順', name: 'ノート名順' }

const NOTHING: SearchResult = { hits: [], truncated: false, updated: {} }

/**
 * 詳細検索ページ (task #8 / #66)。
 *
 * パレット (Ctrl+K) が「思い出したノートへ飛ぶ」ためのものなのに対し、こちらは
 * **条件で絞って見渡す**ための画面。条件は URL に載るので共有・ブックマークできる。
 * 幅があれば、結果を押すと隣で読める (一覧は残る)。狭い画面では、そのままノートを開く。
 */
function SearchPage(): JSX.Element {
  const { search, tree, setSearch: onChange, openHit: onOpen } = useShell()
  const params = search ?? EMPTY_SEARCH
  const [{ hits, truncated, loose, updated }, setResult] = useState<SearchResult>(NOTHING)
  const [loading, setLoading] = useState(false)
  const [tags, setTags] = useState<TagCount[]>([])
  const [history, setHistory] = useState(readHistory)
  const [picked, setPicked] = useState<Picked | null>(null)
  const narrow = [useIsMobile(), useIsTablet()].includes(true)
  const revision = useVaultRevision()
  const folders = useMemo(() => foldersOf(tree), [tree])
  const idle = isIdle(params)
  const url = searchApi.search(params.q, params)

  useEffect(() => {
    apiJson<{ tags: TagCount[] }>(tagsApi.list())
      .then((body) => { setTags(body.tags) })
      .catch(() => { setTags([]) })
  }, [revision])

  useEffect(() => {
    if (idle) {
      setResult(NOTHING)
      setLoading(false)
      return undefined
    }
    let live = true
    setLoading(true)
    const timer = setTimeout(() => {
      apiJson<SearchResult>(url)
        .catch(() => NOTHING)
        .then((result) => { if (live) { setResult(result); setLoading(false) } })
    }, 120)
    return () => { live = false; clearTimeout(timer) }
  }, [url, idle, revision])

  const groups = groupByNote(hits)
  const preview = narrow || idle ? null : picked
  const rest = tags.filter((entry) => !params.tags.includes(entry.tag))

  const pick = (path: string, needle: string, line?: number): void => {
    setHistory(addHistory(params))
    if (narrow) onOpen(path, needle, line)
    else setPicked({ path, needle, line })
  }
  const pickable = (path: string, needle: string, line?: number): { onClick: () => void; onDoubleClick: () => void } => ({
    onClick: () => { pick(path, needle, line) },
    onDoubleClick: () => { onOpen(path, needle, line) },
  })

  return (
    <div className="search-page is-advanced">
      <div className="search-bar">
        <label className="search-field">
          <Search size={14} />
          <input
            type="search"
            value={params.q}
            placeholder="キーワード (空白で区切ると全部を含む)"
            aria-label="キーワード"
            autoFocus
            onChange={(e) => { onChange({ q: e.target.value }) }}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) setHistory(addHistory(params)) }}
          />
        </label>
        {params.tags.map((tag) => (
          <button
            key={tag} type="button" className="search-tag" aria-label={`タグ ${tag} を外す`} title="外す"
            onClick={() => { onChange({ tags: params.tags.filter((item) => item !== tag) }) }}
          >
            #{tag}<X size={12} />
          </button>
        ))}
        <select value="" aria-label="タグで絞り込む" onChange={(e) => { onChange({ tags: [...params.tags, e.target.value] }) }}>
          <option value="">{params.tags.length === 0 ? 'すべてのタグ' : 'タグを足す'}</option>
          {rest.map((entry) => <option key={entry.tag} value={entry.tag}>#{entry.tag} ({entry.count})</option>)}
        </select>
        <select value={params.folder} aria-label="フォルダで絞り込む" onChange={(e) => { onChange({ folder: e.target.value }) }}>
          <option value="">すべてのフォルダ</option>
          {params.folder !== '' && !folders.includes(params.folder) && <option value={params.folder}>{params.folder}</option>}
          {folders.map((folder) => <option key={folder} value={folder}>{folder}</option>)}
        </select>
        <select value={params.sort} aria-label="並び順" onChange={(e) => { if (isSearchSort(e.target.value)) onChange({ sort: e.target.value }) }}>
          {SEARCH_SORTS.map((sort) => <option key={sort} value={sort}>{SORT_LABELS[sort]}</option>)}
        </select>
        <span className="search-count" role="status">
          {idle ? '' : loading ? '検索中…' : `${String(groups.length)} 件${truncated ? ' (多いので途中まで)' : ''}`}
        </span>
      </div>

      {history.length > 0 && (
        <div className="search-history" role="group" aria-label="最近の検索">
          <span>最近</span>
          {history.map((item) => (
            <button key={idOf(item)} type="button" title={`${labelOf(item)} (${SORT_LABELS[item.sort]})`} onClick={() => { onChange(item) }}>{labelOf(item)}</button>
          ))}
          <button type="button" className="search-history-clear" onClick={() => { setHistory(clearHistory()) }}>履歴を消す</button>
        </div>
      )}

      <div className="search-main">
        <div className="search-list">
          {idle && <p className="search-empty">キーワード・タグ・フォルダのどれかを指定してください</p>}
          {!idle && !loading && groups.length === 0 && <p className="search-empty">条件に合うノートはありません</p>}
          {!idle && !loading && loose === true && groups.length > 0 && <p className="search-empty">{LOOSE_NOTE}</p>}
          <ul className="search-results">
            {groups.map((group) => (
              <li key={group.path} aria-current={preview?.path === group.path ? 'true' : undefined}>
                <button type="button" className="search-result" {...pickable(group.path, params.q)}>
                  <span className="search-result-top">
                    <span className="search-result-title">{baseNameOf(group.path)}</span>
                    <span className="search-result-path">{group.path}</span>
                    {updated[group.path] !== undefined && <time className="search-result-date" title="更新日時">{shortDate(updated[group.path] ?? '')}</time>}
                  </span>
                </button>
                {group.hits.filter((hit) => hit.line > 0).map((hit) => (
                  <button
                    key={`${String(hit.line)}:${String(hit.match.start)}`}
                    type="button"
                    className="search-line"
                    {...pickable(hit.path, matchedText(hit), hit.line)}
                  >
                    <span className="search-line-no">L{hit.line}</span>
                    <span className="search-line-text">{highlight(hit)}</span>
                  </button>
                ))}
              </li>
            ))}
          </ul>
        </div>
        {preview !== null && <Preview picked={preview} onClose={() => { setPicked(null) }} />}
      </div>
    </div>
  )
}

/**
 * パレットの開閉。**機能が自分で持つ** (シェルは機能の内部状態を知らない)。
 * コマンドから開き、React 側は useSyncExternalStore で購読する。
 */
let paletteOpen = false
const listeners = new Set<() => void>()
const setPaletteOpen = (next: boolean): void => {
  paletteOpen = next
  for (const listener of listeners) listener()
}
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Ctrl+K のパレット。思い出したノートへ「飛ぶ」ためのもの */
function Palette(): JSX.Element {
  const open = useSyncExternalStore(subscribe, () => paletteOpen)
  const { openHit, openSearch, setSearch, commands, loadCommands } = useShell()
  const close = useCallback(() => { setPaletteOpen(false) }, [])
  return <SearchPalette open={open} onClose={close} onPick={(path, needle, line) => { close(); openHit(path, needle, line) }} onAdvanced={(q) => { close(); openSearch(); setSearch({ q }) }} commands={commands} loadCommands={loadCommands} />
}

/** ロゴの右の虫めがね。Ctrl+K と同じ */
function PaletteButton(): JSX.Element {
  return (
    <button type="button" className="icon-button" aria-label="検索" title="検索 (Ctrl+K)" onClick={() => { setPaletteOpen(true) }}>
      <Search size={15} />
    </button>
  )
}

/** 詳細検索ページ (task #8) */
export default defineUiFeature({
  name: 'search',
  requires: 'search',
  view: { title: '詳細検索', match: (route) => route.search !== null, render: () => <SearchPage /> },
  sidebarAction: () => <PaletteButton />,
  overlay: () => <Palette />,
  commands: (shell) => [
    { id: 'search.palette', title: '検索パレット', keys: 'Mod+k', hidden: true, run: () => { setPaletteOpen(!paletteOpen) } },
    { id: 'search.page', title: '詳細検索', keys: 'Mod+Shift+f', run: () => { setPaletteOpen(false); shell.openSearch() } },
  ],
})

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type JSX } from 'react'
import { Search } from 'lucide-react'
import { apiJson, type SearchHit, type TreeNode } from '@loamium/ui/src/api'
import { defineUiFeature, useShell } from '@loamium/ui/src/feature'
import { useVaultRevision } from '@loamium/ui/src/vault-events'
import { searchApi, type SearchResult } from './contract'
import { tagsApi, type TagCount } from '../tags/contract'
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

/**
 * 詳細検索ページ (task #8)。
 *
 * パレット (Ctrl+K) が「思い出したノートへ飛ぶ」ためのものなのに対し、こちらは
 * **条件で絞って見渡す**ための画面。条件は URL に載るので共有・ブックマークできる。
 */
function SearchPage(): JSX.Element {
  const { search, tree, setSearch: onChange, openHit: onOpen } = useShell()
  const params = search ?? { q: '', tag: '', folder: '' }
  const [hits, setHits] = useState<SearchHit[]>([])
  const [truncated, setTruncated] = useState(false)
  const [loose, setLoose] = useState(false)
  const [loading, setLoading] = useState(false)
  const [tags, setTags] = useState<TagCount[]>([])
  const revision = useVaultRevision()
  const folders = useMemo(() => foldersOf(tree), [tree])

  useEffect(() => {
    apiJson<{ tags: TagCount[] }>(tagsApi.list())
      .then((body) => { setTags(body.tags) })
      .catch(() => { setTags([]) })
  }, [revision])

  useEffect(() => {
    if (params.q.trim() === '' && params.tag === '' && params.folder === '') {
      setHits([])
      setTruncated(false)
      return undefined
    }
    let live = true
    setLoading(true)
    const timer = setTimeout(() => {
      apiJson<SearchResult>(
        searchApi.search(params.q, { tag: params.tag, folder: params.folder }),
      )
        .then((result) => {
          if (!live) return
          setHits(result.hits)
          setTruncated(result.truncated)
          setLoose(result.loose === true)
          setLoading(false)
        })
        .catch(() => { if (live) { setHits([]); setLoading(false) } })
    }, 120)
    return () => { live = false; clearTimeout(timer) }
  }, [params.q, params.tag, params.folder, revision])

  const groups = groupByNote(hits)
  const idle = params.q.trim() === '' && params.tag === '' && params.folder === ''

  return (
    <div className="search-page">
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
          />
        </label>
        <select value={params.tag} aria-label="タグで絞り込む" onChange={(e) => { onChange({ tag: e.target.value }) }}>
          <option value="">すべてのタグ</option>
          {/* 親タグで絞ることもできるので、一覧に無い値でも選ばれた状態で出す */}
          {params.tag !== '' && !tags.some((entry) => entry.tag === params.tag) && <option value={params.tag}>#{params.tag}</option>}
          {tags.map((entry) => <option key={entry.tag} value={entry.tag}>#{entry.tag} ({entry.count})</option>)}
        </select>
        <select value={params.folder} aria-label="フォルダで絞り込む" onChange={(e) => { onChange({ folder: e.target.value }) }}>
          <option value="">すべてのフォルダ</option>
          {folders.map((folder) => <option key={folder} value={folder}>{folder}</option>)}
        </select>
        <span className="search-count" role="status">
          {idle ? '' : loading ? '検索中…' : `${String(groups.length)} 件${truncated ? ' (多いので途中まで)' : ''}`}
        </span>
      </div>

      {idle && <p className="search-empty">キーワード・タグ・フォルダのどれかを指定してください</p>}
      {!idle && !loading && groups.length === 0 && <p className="search-empty">条件に合うノートはありません</p>}
      {!idle && !loading && loose && groups.length > 0 && <p className="search-empty">{LOOSE_NOTE}</p>}
      <ul className="search-results">
        {groups.map((group) => (
          <li key={group.path}>
            <button type="button" className="search-result" onClick={() => { onOpen(group.path, params.q) }}>
              <span className="search-result-top">
                <span className="search-result-title">{baseNameOf(group.path)}</span>
                <span className="search-result-path">{group.path}</span>
              </span>
            </button>
            {group.hits.filter((hit) => hit.line > 0).map((hit) => (
              <button
                key={`${String(hit.line)}:${String(hit.match.start)}`}
                type="button"
                className="search-line"
                onClick={() => { onOpen(hit.path, matchedText(hit)) }}
              >
                <span className="search-line-no">L{hit.line}</span>
                <span className="search-line-text">{highlight(hit)}</span>
              </button>
            ))}
          </li>
        ))}
      </ul>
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
  return <SearchPalette open={open} onClose={close} onPick={(path, needle) => { close(); openHit(path, needle) }} onAdvanced={(q) => { close(); openSearch(); setSearch({ q }) }} commands={commands} loadCommands={loadCommands} />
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

import { useEffect, useRef, useState, type JSX } from 'react'
import { Command } from 'cmdk'
import { FileText, Search, SlidersHorizontal } from 'lucide-react'
import { apiJson, type SearchHit } from '@loamium/ui/src/api'
import { searchApi } from './contract'

export interface SearchPaletteProps {
  open: boolean
  onClose: () => void
  /** 選択されたヒットを開く。needle は本文中で光らせる語 */
  onPick: (path: string, needle: string) => void
  /** 詳細検索の画面へ移る */
  onAdvanced: (query: string) => void
}

/** 入力のたびに投げない。打ち終わりを待ってから 1 回だけ問い合わせる */
const DEBOUNCE_MS = 120

/**
 * Cmd/Ctrl+K の検索パレット。ノート名と本文を横断する。
 * 一覧の絞り込みは**サーバー側の検索結果をそのまま使う** (cmdk 側の
 * フィルタは切る)。スニペットやランキングを二重に持たないため。
 */
export function SearchPalette(props: SearchPaletteProps): JSX.Element | null {
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<SearchHit[]>([])
  const [loading, setLoading] = useState(false)
  const seq = useRef(0)

  // 開くたびに入力を空に戻す (前回の検索語が残っていると意図しない結果を開きやすい)
  useEffect(() => {
    if (props.open) { setQuery(''); setHits([]) }
  }, [props.open])

  // Command.Dialog を使わず自前で重ねているので、Escape も自前で拾う
  useEffect(() => {
    if (!props.open) return undefined
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (e.key === 'Escape') { e.preventDefault(); props.onClose() }
    }
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('keydown', onKey) }
  }, [props])

  useEffect(() => {
    if (!props.open) return undefined
    if (query.trim() === '') { setHits([]); setLoading(false); return undefined }

    setLoading(true)
    const mine = ++seq.current
    const timer = setTimeout(() => {
      apiJson<{ hits: SearchHit[]; truncated: boolean }>(searchApi.search(query))
        .then((result) => {
          // 遅れて返ってきた古い結果で新しい結果を上書きしない
          if (mine !== seq.current) return
          setHits(result.hits)
          setLoading(false)
        })
        .catch(() => { if (mine === seq.current) { setHits([]); setLoading(false) } })
    }, DEBOUNCE_MS)
    return () => { clearTimeout(timer) }
  }, [props.open, query])

  if (!props.open) return null

  return (
    <div className="palette-backdrop" onPointerDown={props.onClose}>
      <div className="palette" onPointerDown={(e) => { e.stopPropagation() }}>
        <Command shouldFilter={false} loop label="ノートを検索">
          <div className="palette-input">
            <Search size={16} />
            <Command.Input
              autoFocus
              value={query}
              onValueChange={setQuery}
              placeholder="ノート名と本文を検索…"
            />
            <kbd>Esc</kbd>
          </div>

          <Command.List className="palette-list">
            {query.trim() === '' ? (
              <Command.Empty className="palette-empty">検索語を入力してください</Command.Empty>
            ) : loading ? (
              <Command.Loading className="palette-empty">検索中…</Command.Loading>
            ) : hits.length === 0 ? (
              <Command.Empty className="palette-empty">一致するノートはありません</Command.Empty>
            ) : (
              <>
                <HitGroup label="ノート" hits={hits.filter((hit) => hit.kind === 'title')} onPick={(path) => { props.onPick(path, query) }} />
                <HitGroup label="全文" hits={hits.filter((hit) => hit.kind === 'body')} onPick={(path) => { props.onPick(path, query) }} />
              </>
            )}
          </Command.List>
          <div className="palette-footer">
            <button type="button" onClick={() => { props.onAdvanced(query) }}>
              <SlidersHorizontal size={12} /> 詳細検索を開く
            </button>
            <span className="palette-keys"><kbd>↑</kbd><kbd>↓</kbd> 選ぶ</span>
            <span className="palette-keys"><kbd>Enter</kbd> 開く</span>
          </div>
        </Command>
      </div>
    </div>
  )
}

const baseNameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '')

function HitGroup({ label, hits, onPick }: {
  label: string
  hits: SearchHit[]
  onPick: (path: string) => void
}): JSX.Element | null {
  if (hits.length === 0) return null
  return (
    <Command.Group heading={<><span>{label}</span><span>{hits.length} 件</span></>} className="palette-group">
      {hits.map((hit) => (
        <Command.Item
          key={`${hit.path}:${String(hit.line)}:${String(hit.match.start)}`}
          value={`${hit.path}:${String(hit.line)}:${String(hit.match.start)}`}
          onSelect={() => { onPick(hit.path) }}
          className="palette-item"
        >
          <FileText size={14} />
          <span className="palette-item-body">
            <span className="palette-item-title">{baseNameOf(hit.path)}</span>
            {hit.kind === 'title'
              ? <span className="palette-item-path">{hit.path}</span>
              : <span className="palette-item-snippet">{highlight(hit.snippet, hit.match)}</span>}
          </span>
          {hit.line > 0 && <span className="palette-item-line">L{hit.line}</span>}
        </Command.Item>
      ))}
    </Command.Group>
  )
}

/** スニペット内のマッチ位置を <mark> で囲む。位置はサーバーが返した値をそのまま使う */
export function highlight(snippet: string, match: SearchHit['match']): JSX.Element {
  const end = match.start + match.length
  return (
    <>
      {snippet.slice(0, match.start)}
      <mark>{snippet.slice(match.start, end)}</mark>
      {snippet.slice(end)}
    </>
  )
}

import { Fragment, useEffect, useMemo, useRef, useState, type JSX } from 'react'
import { Command } from 'cmdk'
import { FileText, Search, SlidersHorizontal, SquareTerminal } from 'lucide-react'
import { foldForSearch, searchWords } from '@loamium/shared'
import { apiJson, type SearchHit } from '@loamium/ui/src/api'
import type { UiCommand } from '@loamium/ui/src/feature'
import { searchApi, type SearchResult } from './contract'

export interface SearchPaletteProps {
  open: boolean
  onClose: () => void
  /** 選択されたヒットを開く。needle は本文中で光らせる語、line はその行 (ノート名の一致なら無い) */
  onPick: (path: string, needle: string, line?: number) => void
  /** 詳細検索の画面へ移る */
  onAdvanced: (query: string) => void
  /** すぐ出せるコマンド */
  commands: () => UiCommand[]
  /** vault から読むコマンド (スマートコマンド) も足したもの */
  loadCommands: () => Promise<UiCommand[]>
}

/** 入力のたびに投げない。打ち終わりを待ってから 1 回だけ問い合わせる */
const DEBOUNCE_MS = 120

/** 打った語が全部、名前か説明に入っているもの。空なら全部 */
export function matchCommands(commands: readonly UiCommand[], query: string): UiCommand[] {
  const words = searchWords(query)
  return commands.filter((command) => command.hidden !== true
    && words.every((word) => foldForSearch(`${command.title} ${command.description ?? ''}`).includes(word)))
}

/**
 * Cmd/Ctrl+K のパレット。ノート名・本文・コマンドを横断する。`>` で始めるとコマンドだけになる (ADR-0019)。
 * 一覧の絞り込みは**サーバー側の検索結果をそのまま使う** (cmdk 側の
 * フィルタは切る)。スニペットやランキングを二重に持たないため。
 */
export function SearchPalette(props: SearchPaletteProps): JSX.Element | null {
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<SearchHit[]>([])
  const [loose, setLoose] = useState(false)
  const [loading, setLoading] = useState(false)
  const [commands, setCommands] = useState<UiCommand[]>([])
  const seq = useRef(0)
  const commandOnly = /^[>＞]/.test(query)
  const found = useMemo(() => matchCommands(commands, query.replace(/^[>＞]/, '')), [commands, query])

  // 開くたびに入力を空に戻す (前回の検索語が残っていると意図しない結果を開きやすい)
  useEffect(() => {
    if (props.open) { setQuery(''); setHits([]) }
  }, [props.open])

  const sources = useRef(props)
  sources.current = props
  useEffect(() => {
    if (!props.open) return undefined
    let live = true
    setCommands(sources.current.commands())
    void sources.current.loadCommands().then((all) => { if (live) setCommands(all) })
    return () => { live = false }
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
    if (query.trim() === '' || commandOnly) { seq.current += 1; setHits([]); setLoading(false); return undefined }

    setLoading(true)
    const mine = ++seq.current
    const timer = setTimeout(() => {
      apiJson<SearchResult>(searchApi.search(query))
        .then((result) => {
          // 遅れて返ってきた古い結果で新しい結果を上書きしない
          if (mine !== seq.current) return
          setHits(result.hits)
          setLoose(result.loose === true)
          setLoading(false)
        })
        .catch(() => { if (mine === seq.current) { setHits([]); setLoading(false) } })
    }, DEBOUNCE_MS)
    return () => { clearTimeout(timer) }
  }, [props.open, query, commandOnly])

  if (!props.open) return null

  const notes = (
    <>
      <HitGroup label="ノート" hits={hits.filter((hit) => hit.kind === 'title')} onPick={(hit) => { props.onPick(hit.path, query) }} />
      <HitGroup label="全文" hits={hits.filter((hit) => hit.kind === 'body')} onPick={(hit) => { props.onPick(hit.path, matchedText(hit), hit.line) }} />
    </>
  )

  return (
    <div className="palette-backdrop" onPointerDown={props.onClose}>
      <div className="palette" onPointerDown={(e) => { e.stopPropagation() }}>
        <Command shouldFilter={false} loop label="ノートとコマンドを検索">
          <div className="palette-input">
            <Search size={16} />
            <Command.Input
              autoFocus
              value={query}
              onValueChange={setQuery}
              placeholder="ノート・本文・コマンドを検索…"
            />
            <kbd>Esc</kbd>
          </div>

          <Command.List className="palette-list">
            {/* 検索中はコマンドも出さない。先に出すとそちらが選ばれ、Enter でノートの代わりに実行してしまう */}
            {loading ? <Command.Loading className="palette-empty">検索中…</Command.Loading> : (
              <>
                {hits.length + found.length === 0 && (
                  <div className="palette-empty">{commandOnly ? '当てはまるコマンドはありません' : '一致するノートもコマンドもありません'}</div>
                )}
                {!loose && notes}
                <CommandGroup commands={found} onPick={(command) => { props.onClose(); command.run() }} />
                {/* 綴りが近いだけのノートを、名前の合ったコマンドより先に選ばせない */}
                {loose && hits.length > 0 && <><p className="palette-note">{LOOSE_NOTE}</p>{notes}</>}
              </>
            )}
          </Command.List>
          <div className="palette-footer">
            <button type="button" onClick={() => { props.onAdvanced(query) }}>
              <SlidersHorizontal size={12} /> 詳細検索を開く
            </button>
            <span className="palette-keys"><kbd>↑</kbd><kbd>↓</kbd> 選ぶ</span>
            <span className="palette-keys"><kbd>Enter</kbd> 開く</span>
            <span className="palette-keys"><kbd>&gt;</kbd> コマンドだけ</span>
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
  onPick: (hit: SearchHit) => void
}): JSX.Element | null {
  if (hits.length === 0) return null
  return (
    <Command.Group heading={<><span>{label}</span><span>{hits.length} 件</span></>} className="palette-group">
      {hits.map((hit) => (
        <Command.Item
          key={`${hit.path}:${String(hit.line)}:${String(hit.match.start)}`}
          value={`${hit.path}:${String(hit.line)}:${String(hit.match.start)}`}
          onSelect={() => { onPick(hit) }}
          className="palette-item"
        >
          <FileText size={14} />
          <span className="palette-item-body">
            <span className="palette-item-title">{baseNameOf(hit.path)}</span>
            {hit.kind === 'title'
              ? <span className="palette-item-path">{hit.path}</span>
              : <span className="palette-item-snippet">{highlight(hit)}</span>}
          </span>
          {hit.line > 0 && <span className="palette-item-line">L{hit.line}</span>}
        </Command.Item>
      ))}
    </Command.Group>
  )
}

function CommandGroup({ commands, onPick }: { commands: UiCommand[]; onPick: (command: UiCommand) => void }): JSX.Element | null {
  if (commands.length === 0) return null
  return (
    <Command.Group heading={<><span>コマンド</span><span>{commands.length} 件</span></>} className="palette-group">
      {commands.map((command) => (
        <Command.Item
          key={command.id}
          value={`command:${command.id}`}
          disabled={command.disabled !== undefined}
          onSelect={() => { onPick(command) }}
          className="palette-item"
        >
          <SquareTerminal size={14} />
          <span className="palette-item-body">
            <span className="palette-item-title">{command.title}</span>
            {command.description !== undefined && <span className="palette-item-snippet">{command.description}</span>}
            {command.disabled !== undefined && <span className="palette-item-problem">{command.disabled}</span>}
          </span>
        </Command.Item>
      ))}
    </Command.Group>
  )
}

export const LOOSE_NOTE = '打ったとおりの一致は無いので、綴りの近いものを出しています'

const rangesOf = (hit: SearchHit): SearchHit['match'][] => [hit.match, ...(hit.also ?? [])]

/** 一致した文字そのもの。開いた先で探すのに使う (綴りの近い一致では、打った語は本文に無い) */
export const matchedText = (hit: SearchHit): string =>
  rangesOf(hit).map(({ start, length }) => hit.snippet.slice(start, start + length)).join(' ')

/** スニペット内のマッチ位置を <mark> で囲む。位置はサーバーが返した値をそのまま使う */
export function highlight(hit: SearchHit): JSX.Element {
  const ranges = rangesOf(hit)
  return (
    <>
      {hit.snippet.slice(0, hit.match.start)}
      {ranges.map(({ start, length }, i) => (
        <Fragment key={start}>
          <mark>{hit.snippet.slice(start, start + length)}</mark>
          {hit.snippet.slice(start + length, ranges[i + 1]?.start)}
        </Fragment>
      ))}
    </>
  )
}

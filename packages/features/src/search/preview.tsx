import { useEffect, useRef, useState, type JSX } from 'react'
import { FileText, X } from 'lucide-react'
import { clipMarkdown, splitFrontmatter } from '@loamium/shared'
import { readNote } from '@loamium/ui/src/api'
import { setEditorEnv } from '@loamium/ui/src/editor/editor-env'
import { useShell } from '@loamium/ui/src/feature'
import { scrollToText } from '@loamium/ui/src/scroll-to-text'
import { useVaultRevision } from '@loamium/ui/src/vault-events'
import { readOnlyNote } from '../embed/embed'

/** これより長いノートは途中まで描く (選ぶたびに画面が固まらないように) */
const MAX = 60_000

const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '')

/** 壊れリンクから作るノートの置き場所。`/` で始まれば vault の直下から、名前だけならリンク元の隣 */
function newPath(target: string, from: string): string {
  const clean = target.trim().replace(/\.md$/i, '')
  return clean.includes('/') ? clean.replace(/^\/+/, '') : `${from.slice(0, from.lastIndexOf('/') + 1)}${clean}`
}

export interface Picked {
  path: string
  /** 本文の中で見せたい文 */
  needle: string
  /** その文のある行 (ファイルの行番号)。ノートごと選んだときは無い */
  line?: number | undefined
}

/** 検索の一覧の隣に出す、読むだけのノート (task #66) */
export function Preview({ picked, onClose }: { picked: Picked; onClose: () => void }): JSX.Element {
  const { notes, tags, openNote, openHit, openTag, createEntry } = useShell()
  const { path } = picked
  const body = useRef<HTMLDivElement>(null)
  const [loaded, setLoaded] = useState<{ path: string; text: string | null } | null>(null)
  const revision = useVaultRevision()
  const current = loaded?.path === path ? loaded : null

  useEffect(() => {
    let live = true
    readNote(path).then(
      (text) => { if (live) setLoaded({ path, text }) },
      () => { if (live) setLoaded({ path, text: null }) },
    )
    return () => { live = false }
  }, [path, revision])

  // 中のリンクとタグは、エディタの中と同じ部品が同じ窓口から動かす
  const actions = useRef({ openNote, openHit, openTag, createEntry })
  actions.current = { openNote, openHit, openTag, createEntry }
  const text = current?.text ?? null
  useEffect(() => {
    if (body.current === null || text === null) return
    setEditorEnv({
      notes, tags, currentPath: path,
      open: (to, find, line) => { if (find === undefined) actions.current.openNote(to); else actions.current.openHit(to, find, line) },
      create: (target) => { actions.current.createEntry('', newPath(target, path), 'note') },
      openTag: (tag) => { actions.current.openTag(tag) },
    })
    const source = splitFrontmatter(text).body.trim()
    body.current.replaceChildren(source === '' ? '(空のノート)' : readOnlyNote(path, clipMarkdown(source, MAX).text))
  }, [path, text, notes, tags])

  // 選び直したときだけ動かす。中身の描き直しでは、読んでいる所から動かさない
  const ready = text !== null
  const source = useRef('')
  source.current = text ?? ''
  useEffect(() => {
    if (!ready || body.current === null) return
    const spot = { text: picked.needle, line: picked.line }
    if (picked.needle.trim() === '' || !scrollToText(body.current, spot, source.current)) body.current.parentElement?.scrollTo({ top: 0 })
  }, [picked, ready])

  return (
    <aside className="search-preview" aria-label="プレビュー">
      <header className="search-preview-head">
        <FileText size={15} />
        <span className="search-preview-title">
          <strong>{nameOf(path)}</strong>
          <small>{path}</small>
        </span>
        <button type="button" className="btn" onClick={() => { openHit(path, picked.needle, picked.line) }}>開く</button>
        <button type="button" className="icon-button" aria-label="プレビューを閉じる" title="プレビューを閉じる" onClick={onClose}><X size={15} /></button>
      </header>
      {text === null
        ? <p className="search-empty">{current === null ? '読み込んでいます…' : 'このノートは読み込めませんでした'}</p>
        : (
          <div key={path} className="search-preview-body milkdown">
            <div ref={body} className="ProseMirror" />
          </div>
        )}
      {text !== null && text.length > MAX && <p className="search-empty">長いノートなので途中までです。続きは開いて読めます</p>}
    </aside>
  )
}

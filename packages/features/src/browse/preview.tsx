import { useEffect, useRef, useState, type JSX } from 'react'
import { X } from 'lucide-react'
import { isTextual } from '@loamium/shared'
import { copyText } from '@loamium/ui/src/editor/clipboard'
import { useShell } from '@loamium/ui/src/feature'
import { filePreview } from '../files/attach'
import type { BrowseFile } from './contract'
import { KindIcon } from './icon'
import { dateText, kindOf, linkOf, nameOf, sizeText } from './view'

/** これより大きいテキストは、選んだだけでは読み込まない (画面が固まる) */
const MAX_TEXT = 1_000_000

/** 添付の中身を、一覧の隣で見る */
export function FilePane({ file, onClose }: { file: BrowseFile; onClose: () => void }): JSX.Element {
  const { openNote } = useShell()
  const body = useRef<HTMLDivElement>(null)
  const [copied, setCopied] = useState(false)
  const { path, mtime } = file
  const tooBig = isTextual(path) && file.size > MAX_TEXT

  useEffect(() => {
    if (!tooBig) body.current?.replaceChildren(filePreview(path))
  }, [path, mtime, tooBig])

  useEffect(() => {
    if (!copied) return undefined
    const timer = setTimeout(() => { setCopied(false) }, 2000)
    return () => { clearTimeout(timer) }
  }, [copied])

  return (
    <aside className="search-preview" aria-label="プレビュー">
      <header className="search-preview-head">
        <KindIcon file={file} />
        <span className="search-preview-title">
          <strong>{nameOf(file)}</strong>
          <small>{path}</small>
        </span>
        <button type="button" className="btn" onClick={() => { openNote(path) }}>開く</button>
        <button type="button" className="icon-button" aria-label="プレビューを閉じる" title="プレビューを閉じる" onClick={onClose}><X size={15} /></button>
      </header>
      <p className="browse-facts">
        <span>{kindOf(file)} · {sizeText(file.size)} · {dateText(mtime)}</span>
        <button type="button" className="btn" title={linkOf(file)} onClick={() => { void copyText(linkOf(file)).then(setCopied) }}>
          {copied ? 'コピーしました' : '![[…]] をコピー'}
        </button>
      </p>
      {tooBig
        ? <p className="search-empty">大きいファイルなので、ここには出していません。「開く」で別のタブに出せます</p>
        : (
          <div key={path} className="search-preview-body milkdown">
            <div className="ProseMirror"><div ref={body} className="embed-body" /></div>
          </div>
        )}
    </aside>
  )
}

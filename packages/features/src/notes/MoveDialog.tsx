import { useEffect, useId, useRef, useState, type JSX, type KeyboardEvent } from 'react'
import { Folder, FolderPlus } from 'lucide-react'
import type { TreeNode } from '@loamium/ui/src/api'
import { Dialog } from '@loamium/ui/src/components/Dialog'
import { destinations, type Destination } from './move'

const labelOf = ({ path, kind }: Destination): string =>
  (kind === 'new' ? `「${path}」を作って移動` : path === '' ? '一番上の階層' : path)

/** 移動先のフォルダを選ぶ。打って絞り、↑ ↓ と Enter でも選べる */
export function MoveDialog({ node, tree, showAll, onMove, onClose }: {
  node: TreeNode
  tree: readonly TreeNode[]
  showAll: boolean
  onMove: (folder: string) => void
  onClose: () => void
}): JSX.Element {
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<string | null>(null)
  const list = useRef<HTMLUListElement>(null)
  const id = useId()
  const items = destinations(tree, node, query, showAll)
  const choices = items.filter((item) => item.kind !== 'current')
  // 絞り込みで消えたら、残ったものの先頭に戻る
  const active = choices.find((item) => item.path === picked) ?? choices[0]

  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [active?.path])

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Enter') {
      event.preventDefault()
      if (active !== undefined) onMove(active.path)
      return
    }
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (step === 0 || active === undefined) return
    event.preventDefault()
    setPicked(choices[(choices.indexOf(active) + step + choices.length) % choices.length]?.path ?? null)
  }

  return (
    <Dialog title="移動" sub={node.path} onClose={onClose}>
      <input
        type="text"
        autoFocus
        value={query}
        placeholder="フォルダを絞り込む / 新しい名前を書く"
        role="combobox"
        aria-label="移動先のフォルダ"
        aria-expanded
        aria-controls={id}
        {...(active === undefined ? {} : { 'aria-activedescendant': `${id}-${String(items.indexOf(active))}` })}
        onChange={(event) => { setQuery(event.target.value); setPicked(null) }}
        onKeyDown={onKeyDown}
      />
      <ul ref={list} id={id} className="move-list" role="listbox" aria-label="移動先のフォルダ">
        {items.map((item, index) => (
          <li
            key={`${item.kind}:${item.path}`}
            id={`${id}-${String(index)}`}
            className="move-item"
            role="option"
            aria-selected={item === active}
            aria-disabled={item.kind === 'current'}
            onClick={() => { if (item.kind !== 'current') setPicked(item.path) }}
            onDoubleClick={() => { if (item.kind !== 'current') onMove(item.path) }}
          >
            {item.kind === 'new' ? <FolderPlus size={14} /> : <Folder size={14} />}
            <span>{labelOf(item)}</span>
            {item.kind === 'current' && <small>いまの場所</small>}
          </li>
        ))}
        {items.length === 0 && <li className="tree-note">当てはまるフォルダがありません</li>}
      </ul>
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={onClose}>キャンセル</button>
        <button type="button" className="btn is-primary" disabled={active === undefined} onClick={() => { if (active !== undefined) onMove(active.path) }}>移動</button>
      </div>
    </Dialog>
  )
}

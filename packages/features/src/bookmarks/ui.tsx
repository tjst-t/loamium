import { useCallback, useEffect, useState, type JSX } from 'react'
import { ChevronDown, ChevronRight, FileText, Star } from 'lucide-react'
import { apiJson, type TreeNode } from '@loamium/ui/src/api'
import { defineUiFeature, useShell } from '@loamium/ui/src/feature'
import { useVaultRevision } from '@loamium/ui/src/vault-events'
import { applyPropertyEdit, readProperties } from '@loamium/shared'
import { bookmarksApi, BOOKMARK_KEY, type Bookmark } from './contract'

/**
 * ブックマーク (task #18 / ADR-0004)。
 *
 * ★ はノートの frontmatter `bookmark: true` を付け外しするだけ。
 * 書き込みは properties と同じで **1 キーずつ**、画面はローカルで先に合わせる
 * (読み直すとエディタが作り直されてカーソルが飛ぶ)。
 */

/** 一覧を持つ小さなストア。★ を押した機能自身が更新を撒く (機能どうしは繋がない) */
let bookmarks: Bookmark[] = []
const listeners = new Set<() => void>()

function publish(next: Bookmark[]): void {
  bookmarks = next
  for (const listener of listeners) listener()
}

async function refresh(): Promise<void> {
  try {
    publish((await apiJson<{ bookmarks: Bookmark[] }>(bookmarksApi.list())).bookmarks)
  } catch {
    // 取れないだけ。編集は続けられる
  }
}

function useBookmarks(): Bookmark[] {
  const [, setTick] = useState(0)
  const revision = useVaultRevision()
  useEffect(() => { void refresh() }, [revision])
  useEffect(() => {
    const listener = (): void => { setTick((v) => v + 1) }
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }, [])
  return bookmarks
}

function StarButton({ path }: { path: string }): JSX.Element | null {
  const { content, patchContent, mode } = useShell()
  const on = content !== null && readProperties(content).find((p) => p.key === BOOKMARK_KEY)?.value === true

  const toggle = useCallback(() => {
    if (content === null) return
    const next = !on
    patchContent(applyPropertyEdit(content, next
      ? { key: BOOKMARK_KEY, value: { type: 'boolean', value: true } }
      : { key: BOOKMARK_KEY, remove: true }))
    apiJson(bookmarksApi.toggle(), {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path, bookmark: next }),
    }).then(refresh, () => { /* 失敗しても画面は戻さない (次に開けば実体が出る) */ })
  }, [content, on, patchContent, path])

  if (content === null) return null
  return (
    <button
      type="button"
      className={`icon-button star-button${on ? ' is-on' : ''}`}
      aria-pressed={on}
      disabled={mode !== 'full'}
      title={on ? 'ブックマークを外す' : 'ブックマークに入れる'}
      aria-label={on ? 'ブックマークを外す' : 'ブックマークに入れる'}
      onClick={toggle}
    >
      <Star size={16} fill={on ? 'currentColor' : 'none'} />
    </button>
  )
}

const hasBookmarksYaml = (nodes: readonly TreeNode[]): boolean => nodes.some((node) =>
  /^(system\/)?smart-folders\/bookmarks\.ya?ml$/.test(node.path) || hasBookmarksYaml(node.children ?? []))

/** スマートのタブに、フォルダと同じ形で並べる */
function BookmarkFolder(): JSX.Element | null {
  const { openNote, currentPath, tree } = useShell()
  const list = useBookmarks()
  const [open, setOpen] = useState(false)
  // 同じ中身のスマートフォルダ (サンプルの bookmarks.yaml) があれば、2 つ並べない
  const hasSmartFolder = hasBookmarksYaml(tree)
  if (list.length === 0 || hasSmartFolder) return null
  return (
    <ul className="tree-list">
      <li>
        <div className="tree-row">
          <button type="button" className="tree-label" aria-expanded={open} onClick={() => { setOpen((value) => !value) }}>
            {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            <Star size={14} />
            <span className="tree-name">ブックマーク</span>
            <span className="tree-count">{list.length}</span>
          </button>
        </div>
        {open && (
          <ul className="tree-children">
            {list.map((bookmark) => (
              <li key={bookmark.path} className="tree-row">
                <button
                  type="button"
                  className="tree-label"
                  aria-current={bookmark.path === currentPath}
                  title={bookmark.path}
                  onClick={() => { openNote(bookmark.path) }}
                >
                  <FileText size={14} />
                  <span className="tree-name">{bookmark.title}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </li>
    </ul>
  )
}

export default defineUiFeature({
  name: 'bookmarks',
  requires: 'bookmarks',
  noteAction: ({ path }) => <StarButton path={path} />,
  sidebarView: { tab: 'smart', render: () => <BookmarkFolder /> },
})

import { useSyncExternalStore } from 'react'
import type { TreeNode } from '@loamium/ui/src/api'
import type { MenuPoint } from '@loamium/ui/src/components/ContextMenu'

/** 開いているダイアログ */
export type TreeDialog =
  | { kind: 'create'; what: 'note' | 'folder'; parent: string }
  | { kind: 'rename'; node: TreeNode }
  | { kind: 'move'; node: TreeNode }
  | { kind: 'delete'; node: TreeNode }

/**
 * ツリーの状態。ボタン (サイドバーの見出し)・ツリー・ダイアログ (画面全体に重ねる) が
 * 別々の場所に描かれるので、コンポーネントの外に持つ。
 */
interface TreeState {
  /** 畳んでいるフォルダ。**既定は全部開く**ので、開いているほうではなくこちらを持つ */
  collapsed: ReadonlySet<string>
  /** 添付と設定のファイルも出すか。**既定は隠す** */
  showAll: boolean
  /** 最後に触ったフォルダ。新しく作るときの既定の置き場所 */
  folder: string
  dialog: TreeDialog | null
  menu: { node: TreeNode; at: MenuPoint } | null
  /** ドラッグしている行 */
  drag: TreeNode | null
  /** いま落とすと入るフォルダ (一番上の階層は空文字)。落とせない所なら null */
  dropFolder: string | null
  /** 「新規ノート」で作り方を選ぶメニュー */
  newNoteMenu: MenuPoint | null
}

const COLLAPSED_KEY = 'loamium.tree-collapsed'
const SHOW_ALL_KEY = 'loamium.tree-show-all'

function storedCollapsed(): Set<string> {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(COLLAPSED_KEY) ?? '[]')
    return new Set(Array.isArray(value) ? value.filter((item) => typeof item === 'string') : [])
  } catch {
    return new Set()
  }
}

let state: TreeState = {
  collapsed: storedCollapsed(),
  showAll: window.localStorage.getItem(SHOW_ALL_KEY) === 'true',
  folder: '',
  dialog: null,
  menu: null,
  drag: null,
  dropFolder: null,
  newNoteMenu: null,
}
const listeners = new Set<() => void>()

export function setTree(change: Partial<TreeState>): void {
  state = { ...state, ...change }
  if (change.collapsed !== undefined) {
    window.localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...change.collapsed]))
  }
  if (change.showAll !== undefined) window.localStorage.setItem(SHOW_ALL_KEY, String(change.showAll))
  for (const listener of listeners) listener()
}

export function toggleFolder(path: string): void {
  const collapsed = new Set(state.collapsed)
  if (!collapsed.delete(path)) collapsed.add(path)
  setTree({ collapsed, folder: path })
}

/** 途中のフォルダを開く (開いたノートがツリーで見えるように) */
export function revealPath(path: string): void {
  const parents = path.split('/').slice(0, -1).map((_, index, all) => all.slice(0, index + 1).join('/'))
  if (!parents.some((parent) => state.collapsed.has(parent))) return
  setTree({ collapsed: new Set([...state.collapsed].filter((folder) => !parents.includes(folder))) })
}

export const currentFolder = (): string => state.folder

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function useTree(): TreeState {
  return useSyncExternalStore(subscribe, () => state)
}

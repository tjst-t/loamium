import type { TreeNode } from '@loamium/ui/src/api'
import { visibleNodes } from './visible'

export const parentOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')))
export const joinPath = (parent: string, name: string): string => (parent === '' ? name : `${parent}/${name}`)

/** `folder` へ入れたときのパス。動かす意味が無い・動かせないとき (今の場所、自分の中) は null */
export function movedPath(node: TreeNode, folder: string): string | null {
  if (parentOf(node.path) === folder) return null
  if (node.type === 'folder' && `${folder}/`.startsWith(`${node.path}/`)) return null
  return joinPath(folder, node.name)
}

/** 移動先の候補。`path` が空文字なら一番上の階層 */
export interface Destination {
  path: string
  kind: 'folder' | 'current' | 'new'
}

/** 打ったフォルダ名の、前後の空白と余分な `/` を落とす */
const cleanFolder = (text: string): string =>
  text.split('/').map((part) => part.trim()).filter((part) => part !== '').join('/')

/**
 * 移動先に選べるフォルダ。`query` は空白区切りで、全部を含むものだけにする。
 * 同じ名前のフォルダが無ければ、最後に「作って移動」を足す。
 */
export function destinations(tree: readonly TreeNode[], node: TreeNode, query: string, showAll: boolean): Destination[] {
  // 添付しか無いフォルダはツリーに出ないが、添付の行き先にはなる
  const all = showAll || node.type === 'file'
  const inside = (nodes: readonly TreeNode[]): string[] => visibleNodes(nodes, all).flatMap((item) => (
    item.type !== 'folder' || (node.type === 'folder' && item.path === node.path) ? [] : [item.path, ...inside(item.children ?? [])]))
  const key = (text: string): string => text.normalize('NFKC').toLowerCase()
  // 末尾の `/` は書いても書かなくても同じ
  const words = key(query).split(/\s+/).map((word) => (word === '/' ? word : word.replace(/^\/+|\/+$/g, ''))).filter((word) => word !== '')
  const folders = inside(tree)
  const found: Destination[] = ['', ...folders]
    .filter((path) => words.every((word) => key(path === '' ? '/' : path).includes(word)))
    .map((path) => ({ path, kind: movedPath(node, path) === null ? 'current' : 'folder' }))
  const typed = cleanFolder(query)
  if (typed !== '' && !folders.some((path) => key(path) === key(typed)) && movedPath(node, typed) !== null) {
    found.push({ path: typed, kind: 'new' })
  }
  return found
}

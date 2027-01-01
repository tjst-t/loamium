import type { TreeNode } from '@loamium/ui/src/api'

/**
 * 設定を置くフォルダ。`system/` が本来の置き場所 (ADR-0010) で、
 * 直下の 3 つは置き場所を揃えるまで (#58) のもの。
 */
const SETTINGS_FOLDERS = new Set(['system', 'templates', 'smart-folders', 'commands'])

const isShown = (node: TreeNode): boolean => {
  if (node.type !== 'folder') return node.type === 'note'
  if (SETTINGS_FOLDERS.has(node.path)) return false
  // 空のフォルダは出す (作った直後に消えたように見せない)。添付しか無いフォルダは出さない
  const children = node.children ?? []
  return children.length === 0 || children.some(isShown)
}

/**
 * ツリーに出す行。ふだんはノートだけにし、添付と設定は隠す。
 * ⚠️ **ノードは作り直さず、選ぶだけ。** 隠したものも `children` に残しておかないと、
 * フォルダを消すときの件数が実際より少なく出る。
 */
export const visibleNodes = (nodes: readonly TreeNode[], showAll: boolean): readonly TreeNode[] =>
  (showAll ? nodes : nodes.filter(isShown))

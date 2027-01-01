import type { TreeNode } from '@loamium/ui/src/api'

/** 設定 (スマートフォルダ・テンプレート・コマンド) を置くフォルダ (ADR-0010) */
const SYSTEM_FOLDER = 'system'

const isShown = (node: TreeNode): boolean => {
  if (node.type !== 'folder') return node.type === 'note'
  if (node.path === SYSTEM_FOLDER) return false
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

import type { Nodes } from 'mdast'
import { sectionRange } from './insert'
import { parseMarkdown, serializeMarkdown } from './markdown/processor'

export type ListKind = 'bullet' | 'ordered'

/**
 * 箇条書きと番号付きを入れ替える。入れ子のリストも、チェックボックスもそのまま付いてくる。
 *
 * 行ではなく構文木で変える。印の幅が変わると続きの行の字下げも変わるのと、
 * コードの中の `- …` をリストと取り違えないため。書き方は保存のときと同じ正規形になる。
 *
 * `section` を渡すと、その見出しの節の中だけ。見出しが無ければ null
 */
export function convertLists(content: string, to: ListKind, section?: string): { content: string; lists: number } | null {
  const tree = parseMarkdown(content)
  const range = section === undefined ? [0, tree.children.length] as const : sectionRange(content, tree.children, section)
  if (range === null) return null

  let lists = 0
  const visit = (node: Nodes): void => {
    if (node.type === 'list' && (node.ordered === true) !== (to === 'ordered')) {
      node.ordered = to === 'ordered'
      node.start = to === 'ordered' ? 1 : null
      lists += 1
    }
    if ('children' in node) for (const child of node.children) visit(child)
  }
  for (const node of tree.children.slice(...range)) visit(node)
  return { content: lists === 0 ? content : serializeMarkdown(tree), lists }
}

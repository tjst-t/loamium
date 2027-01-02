import type { RootContent } from 'mdast'
import { parseMarkdown } from './processor'

/**
 * 長い Markdown を `max` 文字までに切る (埋め込みの抜粋用)。
 *
 * **記法の途中で切らない。** `**太字` や `[[ノー` で終わると、そこだけ記号のまま出る。
 * 段落やリストの切れ目を優先し、1 つの塊が大きいときだけその中で切る。
 */
export function clipMarkdown(source: string, max: number): { text: string; truncated: boolean } {
  if (source.length <= max) return { text: source, truncated: false }
  let end = 0
  for (const block of parseMarkdown(source).children) {
    const blockEnd = block.position?.end.offset ?? 0
    if (blockEnd <= max) { end = blockEnd; continue }
    // 切れ目で止めると短くなりすぎるときは、次の塊の途中まで見せる
    if (end < max / 2) end = Math.max(end, cutInside(source, block, max))
    break
  }
  return { text: source.slice(0, end).trimEnd(), truncated: true }
}

function cutInside(source: string, block: RootContent, max: number): number {
  const start = block.position?.start.offset ?? 0
  if (start >= max) return start
  if (block.type !== 'paragraph' && block.type !== 'heading') {
    // リスト・表・コード・引用は行の切れ目で
    const line = source.lastIndexOf('\n', max)
    return line > start ? line : cutText(source, start, max)
  }
  for (const node of block.children) {
    const from = node.position?.start.offset ?? 0
    if ((node.position?.end.offset ?? 0) <= max) continue
    return node.type === 'text' || from === start ? cutText(source, from, max) : from
  }
  return max
}

/** 文字の途中 (サロゲートペア) と `[[…]]` の途中では切らない */
function cutText(source: string, from: number, max: number): number {
  const at = /[\uDC00-\uDFFF]/.test(source.charAt(max)) ? max - 1 : max
  const open = /!?\[\[[^\]\n]*\]?$/.exec(source.slice(from, at))
  return open === null || open.index === 0 ? at : from + open.index
}

import { Fragment, type Node as ProseNode } from '@milkdown/kit/prose/model'
import type { EditorState, Transaction } from '@milkdown/kit/prose/state'

/**
 * 見比べるためのキー。
 * ⚠️ 見出しの `id` はプラグインがあとから振るので、読んだばかりの doc とは必ず違う。
 *    そのまま比べると全部の見出しが「変わった」になり、差し替える範囲がカーソルを巻き込む
 */
const keyOf = (node: ProseNode): string =>
  JSON.stringify(node.toJSON(), (key, value: unknown) => {
    if (key === 'id') return undefined
    return key === 'content' && Array.isArray(value) ? withoutTail(value, (item) => (item as { type?: string }).type) : value
  })

/** 末尾の改行を除く。Markdown に残らないので、Enter を押したばかりの行は「変わった」と数えない */
function withoutTail<T>(items: readonly T[], typeOf: (item: T) => string | undefined): readonly T[] {
  let end = items.length
  while (end > 0 && typeOf(items[end - 1] as T) === 'hardbreak') end -= 1
  return end === items.length ? items : items.slice(0, end)
}

/** 差し替える 1 か所。前の `[aFrom, aTo)` を後の `[bFrom, bTo)` に (ブロックの番号) */
interface Hunk { aFrom: number; aTo: number; bFrom: number; bTo: number }

/** これより大きい差分は突き合わせず、まとめて差し替える (計算量は両者の積) */
const MAX_CELLS = 1_000_000

/** 変わっていないブロックを挟んで、変わった所を分ける (最長共通部分列) */
function hunksOf(a: readonly string[], b: readonly string[]): Hunk[] {
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1
  let aEnd = a.length
  let bEnd = b.length
  while (aEnd > head && bEnd > head && a[aEnd - 1] === b[bEnd - 1]) { aEnd -= 1; bEnd -= 1 }
  if (head === aEnd && head === bEnd) return []
  const rows = aEnd - head
  const cols = bEnd - head
  if (rows * cols > MAX_CELLS) return [{ aFrom: head, aTo: aEnd, bFrom: head, bTo: bEnd }]

  // length[i][j] = a の i 番目以降と b の j 番目以降の共通部分の長さ
  const width = cols + 1
  const length = new Uint32Array((rows + 1) * width)
  const at = (i: number, j: number): number => length[i * width + j] ?? 0
  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = cols - 1; j >= 0; j -= 1) {
      length[i * width + j] = a[head + i] === b[head + j]
        ? at(i + 1, j + 1) + 1
        : Math.max(at(i + 1, j), at(i, j + 1))
    }
  }

  const hunks: Hunk[] = []
  let [i, j] = [0, 0]
  while (i < rows || j < cols) {
    if (i < rows && j < cols && a[head + i] === b[head + j]) { i += 1; j += 1; continue }
    const start = { i, j }
    while ((i < rows || j < cols) && !(i < rows && j < cols && a[head + i] === b[head + j])) {
      if (j >= cols || (i < rows && at(i + 1, j) >= at(i, j + 1))) i += 1
      else j += 1
    }
    hunks.push({ aFrom: head + start.i, aTo: head + i, bFrom: head + start.j, bTo: head + j })
  }
  return hunks
}

/**
 * 外で変わった doc へ、**違う所だけ**を差し替える (task #46)。
 * 触らない所にあるカーソルと選択は、ProseMirror が位置をずらして保ってくれる。
 * 同じなら null。
 *
 * `keepCaretLine`: カーソルのある空の段落を残す。Enter を押したばかりの行は Markdown に残らないので、
 * そのまま当てると消えて、続きが前の段落に入ってしまう。
 */
export function replaceDoc(state: EditorState, next: ProseNode, keepCaretLine = false): Transaction | null {
  const { doc, selection } = state
  const caret = keepCaretLine && selection.empty && selection.$from.depth === 1 && selection.$from.parent.content.size === 0
    ? selection.$from.index(0) : -1
  const blocks: { node: ProseNode; from: number }[] = []
  doc.forEach((node, from, index) => { if (index !== caret) blocks.push({ node, from }) })
  const hunks = hunksOf(blocks.map(({ node }) => keyOf(node)), next.children.map(keyOf))
  if (hunks.length === 0) return null
  // 取り消しで外の変更を巻き戻させない
  const tr = state.tr.setMeta('addToHistory', false)
  // 後ろから当てる。前の位置がずれない
  for (const { aFrom, aTo, bFrom, bTo } of hunks.reverse()) {
    const old = blocks.slice(aFrom, aTo)
    const fresh = next.children.slice(bFrom, bTo)
    if (old.length === fresh.length) {
      // 並んだブロックがそれぞれ書き換わっただけなら、1 つずつ狭く直す
      for (let k = old.length - 1; k >= 0; k -= 1) {
        const [a, b] = [old[k], fresh[k]]
        if (a !== undefined && b !== undefined) replaceBlock(tr, a.from, a.node, b)
      }
    } else {
      const last = old.at(-1)
      const from = old[0]?.from ?? blocks[aFrom]?.from ?? doc.content.size
      tr.replaceWith(from, last === undefined ? from : last.from + last.node.nodeSize, fresh)
    }
  }
  return tr
}

/** `pos` にあるブロック a を b にする。同じ種類の段落なら、文字の単位まで狭める */
function replaceBlock(tr: Transaction, pos: number, whole: ProseNode, b: ProseNode): void {
  const kept = withoutTail(whole.children, (node) => node.type.name)
  // 末尾の改行は差し替える範囲に入れない (続きを打とうとしている行が消える)
  const a = kept.length === whole.childCount ? whole : whole.copy(Fragment.fromArray([...kept]))
  const sameShell = a.isTextblock && b.isTextblock && keyOf(a.type.create(a.attrs)) === keyOf(b.type.create(b.attrs))
  const start = sameShell ? a.content.findDiffStart(b.content) : null
  const end = sameShell ? a.content.findDiffEnd(b.content) : null
  if (start === null || end === null) {
    tr.replaceWith(pos, pos + whole.nodeSize, b)
    return
  }
  const overlap = Math.max(0, start - Math.min(end.a, end.b))
  tr.replaceWith(pos + 1 + start, pos + 1 + end.a + overlap, b.content.cut(start, end.b + overlap))
}

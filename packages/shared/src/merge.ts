/**
 * 行単位の 3-way マージ (task #39 / ADR-0030)。
 *
 * **疑わしければぶつかったことにする。** 黙って片方を消すより、選んでもらうほうがよい。
 * 競合マーカー (`<<<<<<<`) は作らない — ファイルに混ざると標準 Markdown でなくなる。
 */

/** `a` の `[aFrom, aTo)` 行が、`lines` に変わった */
interface Change { aFrom: number; aTo: number; lines: readonly string[] }

export type MergePart =
  | { kind: 'same'; lines: readonly string[] }
  /** 同じ所を別々に変えた */
  | { kind: 'conflict'; mine: readonly string[]; theirs: readonly string[] }

export type MergeChoice = 'mine' | 'theirs' | 'both'

/** これより大きい差分は突き合わせず、まとめて 1 か所とみなす (計算量は両者の積) */
const MAX_CELLS = 4_000_000

const linesOf = (text: string): string[] => {
  const lines = text.split('\n')
  if (lines.at(-1) === '') lines.pop()
  return lines
}
const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((line, i) => line === b[i])

/** a から b への違い (最長共通部分列)。離れていて、上から順に並ぶ */
function changesOf(a: readonly string[], b: readonly string[]): Change[] {
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1
  let aEnd = a.length
  let bEnd = b.length
  while (aEnd > head && bEnd > head && a[aEnd - 1] === b[bEnd - 1]) { aEnd -= 1; bEnd -= 1 }
  const rows = aEnd - head
  const cols = bEnd - head
  if (rows === 0 && cols === 0) return []
  if (rows * cols > MAX_CELLS) return [{ aFrom: head, aTo: aEnd, lines: b.slice(head, bEnd) }]

  const width = cols + 1
  const length = new Uint32Array((rows + 1) * width)
  const at = (i: number, j: number): number => length[i * width + j] ?? 0
  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = cols - 1; j >= 0; j -= 1) {
      length[i * width + j] = a[head + i] === b[head + j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1))
    }
  }
  const changes: Change[] = []
  let [i, j] = [0, 0]
  const matched = (): boolean => i < rows && j < cols && a[head + i] === b[head + j]
  while (i < rows || j < cols) {
    if (matched()) { i += 1; j += 1; continue }
    const [fromI, fromJ] = [i, j]
    while ((i < rows || j < cols) && !matched()) {
      if (j >= cols || (i < rows && at(i + 1, j) >= at(i, j + 1))) i += 1
      else j += 1
    }
    changes.push({ aFrom: head + fromI, aTo: head + i, lines: b.slice(head + fromJ, head + j) })
  }
  return changes
}

/**
 * 一緒に考えないといけない変更か。重なっていれば必ずそう。
 * 隣り合う行の書き換えは別々に合わせられる (チェックリストの隣の項目など) が、
 * 片方が**挿入**だと、どちらが先か決められない。
 */
const touches = (a: Change, b: Change): boolean => {
  if (a.aFrom < b.aTo && b.aFrom < a.aTo) return true
  const insertion = a.aFrom === a.aTo || b.aFrom === b.aTo
  return insertion && a.aFrom <= b.aTo && b.aFrom <= a.aTo
}

/** base の `[from, to)` に変更を当てた行 */
function applied(base: readonly string[], changes: readonly Change[], from: number, to: number): string[] {
  const lines: string[] = []
  let at = from
  for (const change of changes) {
    lines.push(...base.slice(at, change.aFrom), ...change.lines)
    at = change.aTo
  }
  lines.push(...base.slice(at, to))
  return lines
}

/**
 * `base` から別々に変わった `mine` と `theirs` を合わせる。
 * ぶつかっていなければ `conflict` は 1 つも入らず、`mergedText()` でそのまま文になる。
 */
export function merge3(base: string, mine: string, theirs: string): MergePart[] {
  const lines = linesOf(base)
  const ours = changesOf(lines, linesOf(mine))
  const others = changesOf(lines, linesOf(theirs))
  const parts: MergePart[] = []
  const keep = (more: readonly string[]): void => {
    if (more.length === 0) return
    const last = parts.at(-1)
    if (last?.kind === 'same') last.lines = [...last.lines, ...more]
    else parts.push({ kind: 'same', lines: more })
  }

  let at = 0
  while (ours.length > 0 || others.length > 0) {
    // いちばん上の変更から、つながっているものを両側から集める
    const group: { mine: Change[]; theirs: Change[] } = { mine: [], theirs: [] }
    const [a, b] = [ours[0], others[0]]
    if (b === undefined || (a !== undefined && (a.aFrom < b.aFrom || (a.aFrom === b.aFrom && a.aTo <= b.aTo)))) group.mine.push(...ours.splice(0, 1))
    else group.theirs.push(...others.splice(0, 1))
    for (let grew = true; grew;) {
      grew = false
      const [nextMine, nextTheirs] = [ours[0], others[0]]
      if (nextMine !== undefined && group.theirs.some((change) => touches(change, nextMine))) {
        group.mine.push(...ours.splice(0, 1))
        grew = true
      }
      if (nextTheirs !== undefined && group.mine.some((change) => touches(change, nextTheirs))) {
        group.theirs.push(...others.splice(0, 1))
        grew = true
      }
    }
    const all = [...group.mine, ...group.theirs]
    const from = Math.min(...all.map((change) => change.aFrom))
    const to = Math.max(...all.map((change) => change.aTo))
    keep(lines.slice(at, from))
    at = to
    const my = applied(lines, group.mine, from, to)
    const their = applied(lines, group.theirs, from, to)
    if (group.theirs.length === 0 || same(my, their)) keep(my)
    else if (group.mine.length === 0) keep(their)
    else {
      // 頭と末尾の同じ行は、選ばせるまでもない
      let head = 0
      while (head < my.length && head < their.length && my[head] === their[head]) head += 1
      let tail = 0
      while (tail < my.length - head && tail < their.length - head && my.at(-1 - tail) === their.at(-1 - tail)) tail += 1
      keep(my.slice(0, head))
      parts.push({ kind: 'conflict', mine: my.slice(head, my.length - tail), theirs: their.slice(head, their.length - tail) })
      keep(my.slice(my.length - tail))
    }
  }
  keep(lines.slice(at))
  return parts
}

/** 両方にある行だけの文。元の文が無い 2 つを合わせるときに元とみなすと、片方にしか無い行はどれも残る */
export function commonBase(mine: string, theirs: string): string {
  const lines = linesOf(mine)
  const shared: string[] = []
  let at = 0
  for (const { aFrom, aTo } of changesOf(lines, linesOf(theirs))) {
    shared.push(...lines.slice(at, aFrom))
    at = aTo
  }
  shared.push(...lines.slice(at))
  return shared.length === 0 ? '' : `${shared.join('\n')}\n`
}

/** 続けて書いても、前の行とつながって 1 つの段落にならない行 */
const STANDS_ALONE = /^\s*(?:[-*+]\s|\d+[.)]\s|\||>)/

/** 2 つのかたまりを続ける。段落どうしがくっつかないように空行を挟む (リストや表は続ける) */
function both(mine: readonly string[], theirs: readonly string[]): readonly string[] {
  const [before, after] = [mine.at(-1), theirs[0]]
  if (before === undefined || after === undefined) return [...mine, ...theirs]
  const apart = before.trim() === '' || after.trim() === '' || (STANDS_ALONE.test(before) && STANDS_ALONE.test(after))
  return apart ? [...mine, ...theirs] : [...mine, '', ...theirs]
}

/** 合わせた文。`choices` はぶつかった所ごとの選び方 (上から順)。決まっていない所があれば null */
export function mergedText(parts: readonly MergePart[], choices: readonly (MergeChoice | null)[] = []): string | null {
  const lines: string[] = []
  let index = 0
  for (const part of parts) {
    if (part.kind === 'same') { lines.push(...part.lines); continue }
    const choice = choices[index] ?? null
    index += 1
    if (choice === null) return null
    lines.push(...(choice === 'both' ? both(part.mine, part.theirs) : part[choice]))
  }
  return lines.length === 0 ? '' : `${lines.join('\n')}\n`
}

/** `before` が `after` に変わったとき、`offset` 文字目が指していた所はどこへ行くか */
export function movedOffset(before: string, after: string, offset: number): number {
  const a = before.split('\n')
  const b = after.split('\n')
  const head = before.slice(0, offset).split('\n')
  const line = head.length - 1
  const column = head.at(-1)?.length ?? 0
  const startOf = (index: number): number => b.slice(0, index).reduce((sum, text) => sum + text.length + 1, 0)
  let shift = 0
  for (const { aFrom, aTo, lines } of changesOf(a, b)) {
    if (aFrom > line) break
    if (aTo > line) { // いた行そのものが変わった。同じ順番の行の、同じ桁に置く
      const within = Math.min(line - aFrom, lines.length - 1)
      if (within < 0) return Math.min(startOf(aFrom + shift), after.length)
      return startOf(aFrom + shift + within) + Math.min(column, lines[within]?.length ?? 0)
    }
    shift += lines.length - (aTo - aFrom)
  }
  return startOf(line + shift) + column
}

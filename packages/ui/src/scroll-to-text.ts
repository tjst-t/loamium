import type { Nodes } from 'mdast'
import { foldForSearch, parseMarkdown, searchWords, splitFrontmatter } from '@loamium/shared'

/** 一致した箇所を一瞬だけ光らせる時間 (ms) */
const FLASH_MS = 1600

/** 描画待ちのリトライ。Milkdown の初期描画はノートを開いた直後には終わっていない */
const RETRY_INTERVAL_MS = 80
const RETRY_TRIES = 15

/** 行き先。`line` はファイルの行番号 (1 始まり)。同じ語が何度も出るノートで、どれかを決めるのに使う */
export interface Spot { text: string; line?: number | undefined }

/**
 * 本文が描画されるのを待ってから `scrollToText` する。
 * 戻り値を呼ぶと中断する (別のノートへ移ったときに古い探索を止めるため)。
 * 見つけたか諦めたら `onEnd` を呼ぶ (中断したときは呼ばない)。
 */
export function scrollToTextWhenReady(spot: Spot, source: string, onEnd?: () => void): () => void {
  let left = RETRY_TRIES
  const timer = setInterval(() => {
    const root = document.querySelector<HTMLElement>('.milkdown, .source-view')
    // 見つかるか、試行回数を使い切ったら止める
    if ((root === null || !scrollToText(root, spot, source)) && --left > 0) return
    clearInterval(timer)
    onEnd?.()
  }, RETRY_INTERVAL_MS)
  return () => { clearInterval(timer) }
}

/**
 * 描画済みの本文から検索語を探し、その段落までスクロールして一瞬ハイライトする。
 * 行が分かればその行の段落、分からなければ、続けて現れる所 → 語がいちばん多く揃う所、の順に選ぶ。
 *
 * ⚠️ **行番号だけでは飛べない。** ProseMirror の文書は Markdown の行と 1:1 対応しないので、
 * `source` (ファイルの中身) のその行が「何番目の一致か」を数え、描画結果の同じ番目へ行く。
 * 見つからなければ何もしない (静かに諦める)。
 */
export function scrollToText(root: HTMLElement, spot: Spot, source = ''): boolean {
  const phrase = foldForSearch(spot.text.trim())
  const words = searchWords(spot.text)
  if (words.length === 0) return false
  if (root instanceof HTMLTextAreaElement) return scrollToLine(root, spot, source)

  const scoreOf = (text: string): number => {
    const folded = foldForSearch(text)
    return folded.includes(phrase) ? words.length + 1 : words.filter((word) => folded.includes(word)).length
  }
  const drawn = blocksIn(root).map((el) => ({ el, text: el.textContent ?? '', score: scoreOf(el.textContent ?? '') }))
  const top = Math.max(0, ...drawn.map(({ score }) => score))

  const written = spot.line === undefined ? [] : leavesOf(source).map((leaf) => ({ ...leaf, score: scoreOf(leaf.text) }))
  const target = spot.line === undefined ? null : leafAt(written, spot.line)
  if (target === null) {
    const first = top === 0 ? undefined : drawn.find(({ score }) => score === top)
    if (first === undefined) return false
    show(first.el, findIn(first.el, phrase, words, 0))
    return true
  }

  // リンクの URL のように描画されない所の一致は、段落の文の近さだけで決める
  const same = target.score === 0 ? [] : drawn.filter(({ score }) => score === target.score)
  const rivals = same.length > 0 ? same : drawn
  const order = (same.length > 0 ? written.filter(({ score }) => score === target.score) : written)
  const index = order.indexOf(target)
  let best = order.length === rivals.length ? rivals[index] : undefined
  if (best === undefined) {
    // 数が合わない (片方にしか無い塊がある)。文のいちばん近いもの、同じなら順番の近いもの
    let closest = 0
    for (const [i, rival] of rivals.entries()) {
      const near = similarity(rival.text, target.text) - Math.abs(i - index) * 1e-6
      if (near > closest) { best = rival; closest = near }
    }
  }
  if (best === undefined) return false
  const before = foldForSearch(target.text.split('\n').slice(0, Math.max(0, (spot.line ?? 0) - target.from)).join('\n'))
  const nth = (word: string): number => before.split(word).length - 1
  show(best.el, findIn(best.el, phrase, words, nth))
  return true
}

/* ------------------------------------------------------------ 描画された本文 */

const BLOCKS = 'p, li, h1, h2, h3, h4, h5, h6, blockquote, pre, td, th'

/** 埋め込みとクエリの結果は別のノートの文。探しているのはこのノートの文なので、そちらへ行かない */
function textsIn(root: HTMLElement): Text[] {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (node) => {
    if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT
    return (node as Element).matches('.embed-card, .query-result') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP
  })
  const out: Text[] = []
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) out.push(node as Text)
  return out
}

function blocksIn(root: HTMLElement): HTMLElement[] {
  const out = new Set<HTMLElement>()
  for (const text of textsIn(root)) {
    const block = text.parentElement?.closest<HTMLElement>(BLOCKS) ?? text.parentElement
    if (block !== null) out.add(block)
  }
  return [...out]
}

/** 塊の中で `nth` 番目 (0 始まり) に出る所。続けて現れなければ最初の語で探す */
function findIn(block: HTMLElement, phrase: string, words: readonly string[], nth: number | ((word: string) => number)): Range | null {
  // 全角半角をそろえると長さが変わるので、1 文字ずつそろえて元の位置を憶えておく
  let folded = ''
  const at: { node: Text; from: number; to: number }[] = []
  for (const node of textsIn(block)) {
    let from = 0
    for (const char of node.data) {
      const piece = foldForSearch(char)
      for (let i = 0; i < piece.length; i += 1) at.push({ node, from, to: from + char.length })
      folded += piece
      from += char.length
    }
  }
  const word = [phrase, ...words].find((item) => folded.includes(item))
  if (word === undefined) return null
  let found = folded.indexOf(word)
  for (let left = typeof nth === 'number' ? nth : nth(word); left > 0; left -= 1) {
    const next = folded.indexOf(word, found + word.length)
    if (next < 0) break
    found = next
  }
  const start = at[found]
  const end = at[found + word.length - 1]
  if (start === undefined || end === undefined) return null
  const range = document.createRange()
  range.setStart(start.node, start.from)
  range.setEnd(end.node, end.to)
  return range
}

/* ------------------------------------------------------------ 元の Markdown */

interface Leaf { text: string; from: number; to: number }

/** 文の入る塊を、上から順に */
function leavesOf(source: string): Leaf[] {
  const out: Leaf[] = []
  const walk = (node: Nodes): void => {
    const from = node.position?.start.line ?? 0
    const to = node.position?.end.line ?? 0
    switch (node.type) {
      case 'paragraph': case 'heading': case 'tableCell': out.push({ text: textOf(node), from, to }); return
      // 囲いの行は本文ではない。字下げのコードには囲いが無い
      case 'code': case 'math': {
        const fenced = to - from > node.value.split('\n').length - 1
        out.push({ text: node.value, from: fenced ? from + 1 : from, to })
        return
      }
      case 'html': out.push({ text: node.value, from, to }); return
      case 'yaml': return
      default: if ('children' in node) node.children.forEach(walk)
    }
  }
  walk(parseMarkdown(source))
  return out.filter(({ text }) => text.trim() !== '')
}

function textOf(node: Nodes): string {
  if (node.type === 'break') return '\n'
  if ('value' in node) return node.value
  return 'children' in node ? node.children.map(textOf).join('') : ''
}

/** その行の塊。表は 1 行に何マスもあるので、語の揃うマスを選ぶ。空行などは手前の塊にする */
function leafAt<T extends Leaf & { score: number }>(leaves: readonly T[], line: number): T | null {
  const on = leaves.filter(({ from, to }) => from <= line && line <= to)
  if (on.length === 0) return leaves.filter(({ from }) => from <= line).at(-1) ?? null
  return on.reduce((best, leaf) => (leaf.score > best.score ? leaf : best))
}

/** 2 文字ずつの重なりで比べた、文の近さ (0〜1) */
function similarity(a: string, b: string): number {
  const pairs = (text: string): string[] => {
    const folded = foldForSearch(text).replace(/\s+/g, '')
    return folded.length < 2 ? [folded] : Array.from({ length: folded.length - 1 }, (_, i) => folded.slice(i, i + 2))
  }
  const left = pairs(a)
  const counts = new Map<string, number>()
  for (const pair of left) counts.set(pair, (counts.get(pair) ?? 0) + 1)
  const right = pairs(b)
  let shared = 0
  for (const pair of right) {
    const count = counts.get(pair) ?? 0
    if (count === 0) continue
    counts.set(pair, count - 1)
    shared += 1
  }
  return (2 * shared) / (left.length + right.length)
}

/* -------------------------------------------------------------- 見せる */

const MARK = 'found-text'

function show(block: HTMLElement, range: Range | null): void {
  const scroller = range === null ? null : scrollerOf(block)
  // 画面に収まらない塊 (長いコードなど) は、真ん中ではなく一致した行を見せる
  if (range !== null && scroller !== null && block.offsetHeight > scroller.clientHeight / 2) {
    const line = range.getBoundingClientRect()
    const view = scroller.getBoundingClientRect()
    scroller.scrollBy({ top: line.top + line.height / 2 - view.top - scroller.clientHeight / 2, behavior: 'smooth' })
  } else block.scrollIntoView({ block: 'center', behavior: 'smooth' })
  // クラスや style を付けると、ProseMirror が変更とみなして描き直し、すぐ消える。DOM を変えずに光らせる
  block.animate({ backgroundColor: ['var(--accent-soft)', 'var(--accent-soft)', 'transparent'] }, FLASH_MS)
  if (range === null || typeof Highlight === 'undefined') return
  const mark = new Highlight(range)
  CSS.highlights.set(MARK, mark)
  setTimeout(() => { if (CSS.highlights.get(MARK) === mark) CSS.highlights.delete(MARK) }, FLASH_MS)
}

function scrollerOf(el: HTMLElement): HTMLElement | null {
  for (let at = el.parentElement; at !== null; at = at.parentElement) {
    if (at.scrollHeight > at.clientHeight && /auto|scroll/.test(getComputedStyle(at).overflowY)) return at
  }
  return null
}

/** `.md` 表示。ファイルの行がそのまま並ぶので、行番号で行ける (入っているのは本文だけ) */
function scrollToLine(area: HTMLTextAreaElement, { text, line }: Spot, source: string): boolean {
  const lines = area.value.split('\n')
  const word = foldForSearch(text.trim())
  const head = (splitFrontmatter(source).frontmatter ?? '').split('\n').length - 1
  const row = line === undefined ? lines.findIndex((item) => foldForSearch(item).includes(word)) : Math.max(0, line - 1 - head)
  const content = lines[row]
  if (content === undefined) return false
  const start = lines.slice(0, row).reduce((sum, item) => sum + item.length + 1, 0)
  area.setSelectionRange(start, start + content.length)
  // 指の画面では、キーボードが出て隠れるので選ぶだけ
  if (!window.matchMedia('(pointer: coarse)').matches) area.focus({ preventScroll: true })

  // 折り返しがあるので、行数では高さが決まらない。同じ幅の箱に手前の文を流して測る
  const ruler = document.createElement('div')
  const style = getComputedStyle(area)
  Object.assign(ruler.style, {
    position: 'absolute', visibility: 'hidden', whiteSpace: 'pre-wrap', overflowWrap: 'break-word',
    width: `${String(area.clientWidth)}px`, font: style.font, lineHeight: style.lineHeight, letterSpacing: style.letterSpacing,
  })
  ruler.textContent = `${lines.slice(0, row).join('\n')}\n`
  document.body.append(ruler)
  const above = row === 0 ? 0 : ruler.offsetHeight
  ruler.remove()
  const scroller = scrollerOf(area)
  scroller?.scrollBy({
    top: area.getBoundingClientRect().top + above - scroller.getBoundingClientRect().top - scroller.clientHeight / 2,
    behavior: 'smooth',
  })
  return true
}

import { foldForSearch, searchWords } from '@loamium/shared'

/** 一致した箇所を一瞬だけ光らせる時間 (ms) */
const FLASH_MS = 1600

/** 描画待ちのリトライ。Milkdown の初期描画はノートを開いた直後には終わっていない */
const RETRY_INTERVAL_MS = 80
const RETRY_TRIES = 15

/**
 * 本文が描画されるのを待ってから `scrollToText` する。
 * 戻り値を呼ぶと中断する (別のノートへ移ったときに古い探索を止めるため)。
 * 見つけたか諦めたら `onEnd` を呼ぶ (中断したときは呼ばない)。
 */
export function scrollToTextWhenReady(needle: string, onEnd?: () => void): () => void {
  let left = RETRY_TRIES
  const timer = setInterval(() => {
    const root = document.querySelector<HTMLElement>('.milkdown, .source-view')
    // 見つかるか、試行回数を使い切ったら止める
    if ((root === null || !scrollToText(root, needle)) && --left > 0) return
    clearInterval(timer)
    onEnd?.()
  }, RETRY_INTERVAL_MS)
  return () => { clearInterval(timer) }
}

/**
 * 描画済みの本文から検索語を探し、その段落までスクロールして一瞬ハイライトする。
 * 続けて現れる所 → 語がいちばん多く揃う所、の順に選ぶ。
 *
 * ⚠️ **行番号では飛べない。** ProseMirror の文書は Markdown の行と 1:1 対応しないので、
 * 検索語そのものを描画結果から探す。見つからなければ何もしない (静かに諦める)。
 */
export function scrollToText(root: HTMLElement, needle: string): boolean {
  const phrase = foldForSearch(needle.trim())
  const words = searchWords(needle)
  if (words.length === 0) return false

  let best: { block: HTMLElement; score: number } | null = null
  const seen = new Set<HTMLElement>()
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (node) => {
    if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT
    // 埋め込みとクエリの結果は別のノートの文。探しているのはこのノートの文なので、そちらへ行く
    return (node as Element).matches('.embed-card, .query-result') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP
  })
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const block = node.parentElement?.closest<HTMLElement>('p, li, h1, h2, h3, h4, h5, h6, blockquote, pre, td, th')
      ?? node.parentElement
    if (block === null || seen.has(block)) continue
    seen.add(block)
    const text = foldForSearch(block.textContent ?? '')
    const score = text.includes(phrase) ? words.length + 1 : words.filter((word) => text.includes(word)).length
    if (score > (best?.score ?? 0)) best = { block, score }
    if (score > words.length) break
  }
  if (best === null) return false

  const { block } = best
  block.scrollIntoView({ block: 'center', behavior: 'smooth' })
  // クラスや style を付けると、ProseMirror が変更とみなして描き直し、すぐ消える。DOM を変えずに光らせる
  block.animate({ backgroundColor: ['var(--accent-soft)', 'var(--accent-soft)', 'transparent'] }, FLASH_MS)
  return true
}

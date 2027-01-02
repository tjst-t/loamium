import type { Heading, RootContent } from 'mdast'
import { joinFrontmatter, splitFrontmatter } from './markdown/frontmatter'
import { parseMarkdown } from './markdown/processor'

export interface InsertPosition {
  /** `top` は frontmatter のすぐ後ろ。省略時は末尾 */
  at?: 'top' | 'bottom'
  /** この見出しの節の末尾 (下位の見出しも節のうち)。無ければ見出しごと末尾に作る */
  section?: string
}

const MARKER = /^(#{1,6})\s+/

const keyOf = (heading: string): string => heading.trim().normalize('NFC').toLowerCase()

/** 見出しの文字。`**` などの記法は書いてあるまま比べる (`extractSection` と同じ) */
function headingText(body: string, node: Heading): string {
  return body.slice(node.position?.start.offset, node.position?.end.offset)
    .replace(MARKER, '').replace(/\s+#+\s*$/, '').replace(/\n[=-]+\s*$/, '')
}

/** その見出しの節 (下位の見出しも節のうち) が、上位のブロックの何番目から何番目の手前までか。無ければ null */
export function sectionRange(source: string, blocks: readonly RootContent[], section: string): [number, number] | null {
  const wanted = keyOf(section.trim().replace(MARKER, ''))
  const start = blocks.findIndex((node) => node.type === 'heading' && keyOf(headingText(source, node)) === wanted)
  const found = blocks[start]
  if (found?.type !== 'heading') return null
  const next = blocks.findIndex((node, index) => index > start && node.type === 'heading' && node.depth <= found.depth)
  return [start + 1, next === -1 ? blocks.length : next]
}

/** 前後が同じ種類のリストなら 1 つのリストとして続け、それ以外は段落として離す */
function glue(before: string, after: string): string {
  const last = parseMarkdown(before).children.at(-1)
  const first: RootContent | undefined = parseMarkdown(after).children[0]
  const sameList = last?.type === 'list' && first?.type === 'list' && last.ordered === first.ordered
  return sameList ? '\n' : '\n\n'
}

const concat = (parts: string[]): string =>
  parts.map((p) => p.replace(/^(?:[ \t]*\r?\n)+/, '').trimEnd())
    .filter((p) => p !== '')
    .reduce((acc, p) => (acc === '' ? p : acc + glue(acc, p) + p), '') + '\n'

/**
 * 本文の決まった位置に Markdown を差し込む。**ほかの行は動かさない。**
 *
 * 見出しは行ではなく構文木で探す。frontmatter のコメントやコードの中の `# …` を
 * 見出しと取り違えると、そこへ書き込んでファイルを壊すため。
 */
export function insertMarkdown(content: string, text: string, position: InsertPosition = {}): string {
  const doc = splitFrontmatter(content)
  const { body } = doc
  const done = (parts: string[]): string => joinFrontmatter({ ...doc, body: concat(parts) })

  if (position.section === undefined) {
    return done(position.at === 'top' ? [text, body] : [body, text])
  }

  // `## 見出し` と書かれても受ける。新しく作るときの深さにもなる
  const wanted = position.section.trim()
  const name = wanted.replace(MARKER, '')
  const headings = parseMarkdown(body).children.filter((n) => n.type === 'heading')
  const start = headings.findIndex((h) => keyOf(headingText(body, h)) === keyOf(name))
  const found = headings[start]
  if (found === undefined) {
    return done([body, `${MARKER.exec(wanted)?.[1] ?? '##'} ${name}`, text])
  }
  const next = headings.slice(start + 1).find((h) => h.depth <= found.depth)
  const end = next?.position?.start.offset ?? body.length
  return done([body.slice(0, end), text, body.slice(end)])
}

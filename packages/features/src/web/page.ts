import { parse, type DefaultTreeAdapterMap } from 'parse5'

/** HTML を、読むための文にする。見出し・リスト・リンク・コードの形だけを Markdown で残す */

type Node = DefaultTreeAdapterMap['node']
type Element = DefaultTreeAdapterMap['element']

export const isElement = (node: Node): node is Element => 'tagName' in node
export const childrenOf = (node: Node): readonly Node[] => ('childNodes' in node ? node.childNodes : [])
export const attr = (node: Element, name: string): string => node.attrs.find((item) => item.name === name)?.value ?? ''

/** 当てはまる要素を、出てくる順に */
export function findAll(node: Node, match: (element: Element) => boolean): Element[] {
  return childrenOf(node).flatMap((child) => [...(isElement(child) && match(child) ? [child] : []), ...findAll(child, match)])
}

export const plainText = (node: Node): string =>
  ('value' in node && node.nodeName === '#text' ? node.value : childrenOf(node).map(plainText).join(''))

const line = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** 読む文ではないもの。`template` の中身は parse5 が別に持つので、もともと出てこない */
const SKIP = new Set(['script', 'style', 'noscript', 'svg', 'iframe', 'object', 'nav', 'footer', 'form', 'button', 'select', 'head', 'dialog'])
const BLOCK = new Set([
  'p', 'div', 'section', 'article', 'main', 'header', 'aside', 'ul', 'ol', 'dl', 'dt', 'dd', 'table', 'figure', 'figcaption', 'blockquote', 'details', 'summary', 'hr', 'address',
])

const hidden = (node: Element): boolean =>
  node.attrs.some(({ name, value }) => name === 'hidden' || (name === 'aria-hidden' && value === 'true') || (name === 'style' && /display\s*:\s*none|visibility\s*:\s*hidden/i.test(value)))

function linkOf(href: string, base: string): string | null {
  try {
    const url = new URL(href, base)
    return ['http:', 'https:'].includes(url.protocol) && !href.startsWith('#') ? url.href : null
  } catch {
    return null
  }
}

function render(node: Node, base: string): string {
  if (node.nodeName === '#text' && 'value' in node) return node.value.replace(/\s+/g, ' ')
  const inside = (): string => childrenOf(node).map((child) => render(child, base)).join('')
  if (!isElement(node)) return inside()
  const tag = node.tagName
  // `hreflang` は、同じページのほかの言語への切り替え
  if (SKIP.has(tag) || hidden(node) || attr(node, 'role') === 'navigation' || (tag === 'a' && attr(node, 'hreflang') !== '')) return ''
  const level = /^h([1-6])$/.exec(tag)?.[1]
  if (level !== undefined) {
    const text = line(inside())
    return text === '' ? '' : `\n\n${'#'.repeat(Number(level))} ${text}\n\n`
  }
  if (tag === 'pre') return `\n\n\`\`\`\n${plainText(node).replace(/^\n|\n$/g, '')}\n\`\`\`\n\n`
  if (tag === 'code') return `\`${plainText(node)}\``
  if (tag === 'br') return '\n'
  if (tag === 'li') {
    const text = inside().trim().replace(/\n+/g, '\n  ')
    return text === '' ? '' : `\n- ${text}`
  }
  if (tag === 'tr') return `\n${childrenOf(node).filter(isElement).map((cell) => line(render(cell, base))).join(' | ')}`
  if (tag === 'img') {
    const alt = line(attr(node, 'alt'))
    return alt === '' ? '' : `(画像: ${alt})`
  }
  if (tag === 'a') {
    const text = line(inside())
    const to = linkOf(attr(node, 'href'), base)
    return text === '' ? '' : to === null ? text : `[${text}](${to})`
  }
  return BLOCK.has(tag) ? `\n\n${inside()}\n\n` : inside()
}

/** 続けて読めるように、コードの中を除いて空白と空行を詰める */
const tidy = (text: string): string => text.split(/(^```\n[\s\S]*?\n```$)/m)
  .map((part, index) => (index % 2 === 1 ? part : part.replace(/[ \t]+$/gm, '').replace(/^ (?! )/gm, '').replace(/\n{3,}/g, '\n\n')))
  .join('').trim()

export function readHtml(html: string, url: string): { title: string; text: string } {
  const document = parse(html)
  const title = line(findAll(document, (node) => node.tagName === 'title').map(plainText)[0] ?? '')
  const text = (node: Node): string => tidy(render(node, url))
  const whole = text(document)
  // 本文の場所が書いてあれば、そこだけを読む (中身がほとんど無いときは信じない)
  const main = findAll(document, (node) => node.tagName === 'main' || attr(node, 'role') === 'main')[0]
  const body = main === undefined ? '' : text(main)
  return { title, text: body.length > 200 ? body : whole }
}

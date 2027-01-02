import type { Definition, PhrasingContent, Root, RootContent } from 'mdast'
import { foldTarget, isAttachment, isExternalHref, parseInlineFields, parseInlineTags, parseMarkdown, parseWikiLinks, resolveHref, resolveWikiLink, type WikiLink } from '@loamium/shared'
import { getEditorEnv } from '@loamium/ui/src/editor/editor-env'
import { foldButton, labelFold } from '../callout/callout'
import { parseCalloutHead } from '../callout/head'
import { tokenize } from '../code/tokens'
import { readOnlyDiagram } from '../diagram/diagram'
import { attachmentPreview } from '../files/attach'
import { filesApi } from '../files/contract'
import { describeLink, followLink } from '../links/markdown-link'
import { renderMath } from '../math/math'
import { readOnlyField } from '../tasks/task-fields'

/**
 * 読むだけの Markdown を描く (task #61)。埋め込んだノートの中身に使う。
 *
 * 保存と同じパーサ (`parseMarkdown`) の木から、**要素を 1 つずつ組み立てる**。
 * ノートに書かれた HTML は文字として出し、決して流し込まない (他人のノートも埋め込めるため)。
 * クラス名は本文と同じものを使い、見た目の定義を 2 つ持たない。
 */
export interface RenderScope {
  /** 中身が書かれているノート。リンクの行き先はここから数える */
  from: string
  /** `![[ノート]]` の描き方 */
  embed: (target: string) => HTMLElement
}

interface Scope extends RenderScope {
  definitions: Map<string, Definition>
}

export function renderMarkdown(markdown: string, scope: RenderScope): DocumentFragment {
  const tree: Root = parseMarkdown(markdown)
  const definitions = new Map<string, Definition>()
  for (const node of tree.children) {
    if (node.type === 'definition' && !definitions.has(node.identifier)) definitions.set(node.identifier, node)
  }
  const out = document.createDocumentFragment()
  out.append(...blocks(tree.children, { ...scope, definitions }))
  return out
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K, className: string, children: readonly (Node | string)[] = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className !== '') node.className = className
  node.append(...children)
  return node
}

/* ---------------------------------------------------------------- ブロック */

const blocks = (nodes: readonly RootContent[], scope: Scope): Node[] => nodes.flatMap((node) => block(node, scope))

function block(node: RootContent, scope: Scope): Node[] {
  switch (node.type) {
    case 'heading': return [el(`h${node.depth}`, '', inline(node.children, scope))]
    case 'paragraph': return [el('p', '', inline(node.children, scope))]
    case 'thematicBreak': return [el('hr', '')]
    case 'blockquote': return [quote(node.children, scope)]
    case 'code': return [code(node.value, node.lang ?? '')]
    case 'math': return [renderMath(node.value, true)]
    case 'list': {
      const list = el(node.ordered === true ? 'ol' : 'ul', '')
      if (list instanceof HTMLOListElement) list.start = node.start ?? 1
      for (const item of node.children) {
        const li = el('li', '', blocks(item.children, scope))
        if (typeof item.checked === 'boolean') {
          li.dataset['itemType'] = 'task'
          li.dataset['checked'] = String(item.checked)
          const box = el('input', 'check outline-task-checkbox')
          box.type = 'checkbox'
          box.checked = item.checked
          box.disabled = true
          li.prepend(box)
        }
        list.append(li)
      }
      return [list]
    }
    case 'table': {
      const table = el('table', '')
      for (const [index, row] of node.children.entries()) {
        const tr = el('tr', '')
        for (const [column, cell] of row.children.entries()) {
          const box = el(index === 0 ? 'th' : 'td', '', inline(cell.children, scope))
          box.style.textAlign = node.align?.[column] ?? ''
          tr.append(box)
        }
        table.append(tr)
      }
      return [el('div', 'embed-table', [table])]
    }
    case 'footnoteDefinition':
      return [el('div', 'embed-footnote', [el('sup', '', [node.label ?? node.identifier]), ...blocks(node.children, scope)])]
    case 'html': return [el('div', 'embed-html', [node.value])]
    case 'definition': return []
    case 'yaml': return [el('div', 'embed-html', [node.value])]
    default: return inline([node as PhrasingContent], scope)
  }
}

/** 引用。1 行目が `[!種別]` なら callout として描く */
function quote(children: readonly RootContent[], scope: Scope): HTMLElement {
  const [first, ...rest] = children
  const lead = first?.type === 'paragraph' ? first.children : []
  const head = lead[0]?.type === 'text' ? parseCalloutHead(lead[0].value.split('\n')[0] ?? '') : null
  if (head === null) return el('blockquote', '', blocks(children, scope))

  // 1 行目だけが題。続きは同じ段落の本文
  const title: PhrasingContent[] = []
  const body: PhrasingContent[] = []
  let inTitle = true
  for (const [index, node] of lead.entries()) {
    if (!inTitle) { body.push(node); continue }
    if (node.type === 'break') { inTitle = false; continue }
    if (node.type !== 'text') { title.push(node); continue }
    const value = index === 0 ? node.value.slice(head.markerLength).replace(/^[ \t]+/, '') : node.value
    const at = value.indexOf('\n')
    title.push({ type: 'text', value: at < 0 ? value : value.slice(0, at) })
    if (at < 0) continue
    inTitle = false
    body.push({ type: 'text', value: value.slice(at + 1) })
  }
  const named = inline(title, scope)
  const more = inline(body, scope)
  const lines = el('p', '', [
    ...(named.length > 0 ? [el('span', 'callout-title', named)] : []),
    ...(more.length > 0 ? [el('br', 'callout-break'), el('span', 'callout-rest', more)] : []),
  ])
  const box = el('blockquote', `callout callout-${head.type}`, [lines, ...blocks(rest, scope)])
  if (named.length === 0) lines.dataset['untitled'] = head.label
  if (head.fold !== '' && (more.length > 0 || rest.length > 0)) {
    const show = (folded: boolean): void => {
      if (folded) box.dataset['folded'] = 'true'
      else delete box.dataset['folded']
    }
    show(head.fold === '-')
    lines.prepend(foldButton(head.fold === '-', (button) => {
      const folded = box.dataset['folded'] === undefined
      show(folded)
      labelFold(button, folded)
    }))
  }
  return box
}

function code(value: string, language: string): HTMLElement {
  if (language.toLowerCase() === 'mermaid' && value.trim() !== '') return readOnlyDiagram(value.trim())
  // 字句は入れ子になりうる。内側が先に並ぶので、後ろから塗って内側を残す
  const types = new Array<string>(value.length).fill('')
  for (const token of tokenize(value, language).reverse()) types.fill(token.type, token.start, token.end)
  const inner = el('code', '')
  for (let at = 0; at < value.length;) {
    let end = at + 1
    while (end < value.length && types[end] === types[at]) end += 1
    const text = value.slice(at, end)
    inner.append(types[at] === '' ? text : el('span', `tok tok-${types[at] ?? ''}`, [text]))
    at = end
  }
  const pre = el('pre', '', [inner])
  pre.dataset['language'] = language
  return pre
}

/* -------------------------------------------------------------- インライン */

const inline = (nodes: readonly PhrasingContent[], scope: Scope, inLink = false): Node[] =>
  nodes.flatMap((node) => phrase(node, scope, inLink))

function phrase(node: PhrasingContent, scope: Scope, inLink: boolean): Node[] {
  switch (node.type) {
    case 'text': return inLink ? lines(node.value) : text(node.value, scope)
    case 'strong': return [el('strong', '', inline(node.children, scope, inLink))]
    case 'emphasis': return [el('em', '', inline(node.children, scope, inLink))]
    case 'delete': return [el('del', '', inline(node.children, scope, inLink))]
    case 'inlineCode': return [el('code', '', [node.value])]
    case 'inlineMath': return [renderMath(node.value, false)]
    case 'break': return [el('br', '')]
    case 'html': return [/^<br\s*\/?>$/i.test(node.value) ? el('br', '') : document.createTextNode(node.value)]
    case 'link': return [link(node.url, inline(node.children, scope, true), scope)]
    case 'image': return [image(node.url, node.alt ?? '', scope)]
    case 'linkReference': return [link(scope.definitions.get(node.identifier)?.url ?? '', inline(node.children, scope, true), scope)]
    case 'imageReference': return [image(scope.definitions.get(node.identifier)?.url ?? '', node.alt ?? '', scope)]
    case 'footnoteReference': return [el('sup', '', [node.label ?? node.identifier])]
  }
}

/**
 * 押したら動く部品。マウスを押した時点で止めないと、本文のカーソルが埋め込みの行へ動き、
 * 隠れていた `![[…]]` が出て押した場所がずれる
 */
function clickable<T extends HTMLElement>(node: T, run: () => void): T {
  node.addEventListener('mousedown', (event) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
  })
  node.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    run()
  })
  return node
}

function link(href: string, children: Node[], scope: Scope): HTMLElement {
  const { title, broken } = describeLink(href, scope.from)
  const node = el('a', broken ? 'md-link is-broken' : 'md-link', children)
  node.title = title
  // 知らないスキーム (`javascript:` など) は href に入れない
  if (isExternalHref(href.trim())) node.href = href.trim()
  return clickable(node, () => { followLink(href, scope.from) })
}

function image(url: string, alt: string, scope: Scope): HTMLElement {
  const target = resolveHref(url, getEditorEnv().notes, scope.from)
  const src = target?.kind === 'external' ? target.url
    : target?.kind === 'file' ? filesApi.raw(target.path)
      : /^data:image\//i.test(url) ? url : null
  if (src === null) return el('span', 'embed-missing-image', [`画像を出せません: ${alt === '' ? url : alt}`])
  const img = el('img', '')
  img.src = src
  img.alt = alt
  img.loading = 'lazy'
  return img
}

/* ------------------------------------------ 文字の中の記法 ([[…]] #タグ ==…==) */

interface Piece { start: number; end: number; draw: () => Node }

function text(value: string, scope: Scope): Node[] {
  const pieces: Piece[] = [
    ...parseWikiLinks(value).map((found) => ({ start: found.start, end: found.end, draw: () => wikiLink(found, scope) })),
    ...parseInlineFields(value).map(({ start, end, key, value: set }) => ({ start, end, draw: () => readOnlyField(key, set) })),
    ...[...value.matchAll(/==([^=\n]+)==/g)].map((match) => ({
      start: match.index, end: match.index + match[0].length,
      draw: () => el('span', 'highlight', text(match[1] ?? '', scope)),
    })),
    ...parseInlineTags(value).map(({ start, end, tag }) => ({
      start, end,
      draw: () => {
        const chip = el('span', 'tag-chip', [value.slice(start, end)])
        chip.title = `#${tag} で絞り込む`
        return clickable(chip, () => { getEditorEnv().openTag(tag) })
      },
    })),
  ].sort((a, b) => a.start - b.start || b.end - a.end)

  const out: Node[] = []
  let at = 0
  for (const piece of pieces) {
    if (piece.start < at) continue // 先に始まった記法の中身
    if (piece.start > at) out.push(...lines(value.slice(at, piece.start)))
    out.push(piece.draw())
    at = piece.end
  }
  if (at < value.length) out.push(...lines(value.slice(at)))
  return out
}

/** 段落の中の改行は、本文と同じく改行として見せる */
const lines = (value: string): Node[] =>
  value.split(/\r?\n/).flatMap((line, index) => [...(index > 0 ? [el('br', '')] : []), ...(line === '' ? [] : [document.createTextNode(line)])])

function wikiLink(found: WikiLink, scope: Scope): HTMLElement {
  const { target, heading, alias } = found
  const anchor = heading === null || heading === '' ? '' : `#${heading}`
  if (found.embed) {
    if (!isAttachment(target)) return scope.embed(`${target}${anchor}`)
    return attachmentPreview(target, alias !== null && /^\d+$/.test(alias) ? Number(alias) : null)
  }
  const env = getEditorEnv()
  const path = resolveWikiLink(target, env.notes, scope.from)
  const node = el('span', path === null ? 'wikilink is-broken' : 'wikilink', [alias === null || alias === '' ? `${target}${anchor}` : alias])
  node.title = path === null ? `${target} — まだ無いノート (クリックで作成)` : path
  return clickable(node, () => {
    if (path !== null) env.open(path)
    else env.create(newNotePath(target, scope.from))
  })
}

/** まだ無いノートは、リンクが書かれているノートの隣に作る (いま開いているノートの隣ではない) */
function newNotePath(target: string, from: string): string {
  if (target.includes('/') || foldTarget(from) === foldTarget(getEditorEnv().currentPath)) return target
  return `/${from.slice(0, from.lastIndexOf('/') + 1)}${target}`
}

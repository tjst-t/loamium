import katex from 'katex'
import type { Definition, FootnoteDefinition, PhrasingContent, RootContent } from 'mdast'
import {
  attachmentKind, contentTypeOf, extractSection, foldTarget, isAttachment, isExternalHref, parseDelimited, parseInlineFields, parseInlineTags,
  parseMarkdown, parseWikiLinks, readProperties, resolveAttachment, resolveHref, resolveWikiLink, splitFrontmatter,
  type FieldValue, type QueryTask, type WikiLink,
} from '@loamium/shared'
import { EXPORT_ASSETS } from '@loamium/server/src/export-assets'
import { VaultNotFoundError } from '@loamium/server/src/errors'
import type { Context } from 'cordis'
import { parseCalloutHead } from '../callout/head'
import { tokenize } from '../code/tokens'
import { QUERY_LANG } from '../dataview/contract'
import { runVaultQuery } from '../dataview/server'
import { vocabOf } from '../tasks/server'
import type { TaskVocab } from '../tasks/contract'
import { THEME_CSS } from './theme'

/**
 * ノート 1 つを、それだけで読める HTML 1 ファイルにする (task #36 / ADR-0006)。
 *
 * 画像・数式の字形・図を描くものまで中に入れる。**ノートに書かれた HTML は文字として出し、決して流し込まない。**
 * 画面の読み取り専用の描画 (`embed/render.ts`) と同じパーサの木から作るが、あちらは DOM を組むので分けてある。
 * 記法の読み方 (`parseWikiLinks`・`parseCalloutHead`・`tokenize` など) は同じものを使う。
 */
export interface Exported {
  html: string
  missing: string[]
  remote: string[]
}

/** 埋め込みの深さと数の上限。画面と同じ */
const MAX_DEPTH = 5
const MAX_CARDS = 40

interface Job {
  ctx: Context
  /** PDF は外へ取りに行かせない。サーバーから見える社内の機器などを、ノートに書いた URL で叩けてしまうため */
  offline: boolean
  notes: readonly string[]
  files: readonly string[]
  vocab: TaskVocab
  missing: Set<string>
  remote: Set<string>
  cards: number
  usesMath: boolean
  usesDiagram: boolean
}

interface Scope {
  job: Job
  /** 中身が書かれているノート。リンクの行き先はここから数える */
  from: string
  /** ここまでに開いた埋め込み (`ノート#見出し`) */
  chain: readonly { path: string; heading: string | null }[]
  definitions: ReadonlyMap<string, Definition>
  /** 見出しへ飛べるか (書き出したノート自身だけ。埋め込みの中の見出しは、同じ名前がぶつかる) */
  root: boolean
}

const esc = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '')
const lost = (text: string): string => `<span class="lost">${esc(text)}</span>`
const anchorOf = (heading: string): string => `h-${foldTarget(heading.trim())}`

export async function exportHtml(ctx: Context, path: string, { offline = false }: { offline?: boolean } = {}): Promise<Exported> {
  const content = await ctx.vault.read(path).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new VaultNotFoundError(`ノートがありません: ${path}`)
    throw error
  })
  const job: Job = {
    ctx, offline,
    notes: ctx.noteIndex.paths(),
    files: (await ctx.vault.listFiles()).map((file) => file.path),
    vocab: await vocabOf(ctx),
    missing: new Set(), remote: new Set(),
    cards: MAX_CARDS, usesMath: false, usesDiagram: false,
  }
  const body = await render(splitFrontmatter(content).body, { job, from: path, chain: [{ path, heading: null }], root: true })
  const named = readProperties(content).find(({ key }) => key === 'title')?.value
  const title = typeof named === 'string' && named !== '' ? named : baseName(path)
  return { html: page(title, body, job), missing: [...job.missing], remote: [...job.remote] }
}

function page(title: string, body: string, { offline, usesMath, usesDiagram }: Job): string {
  const policy = [
    "default-src 'none'", `img-src data:${offline ? '' : ' https: http:'}`, "style-src 'unsafe-inline'", 'font-src data:',
    ...(usesDiagram ? ["script-src 'unsafe-inline'"] : []),
  ].join('; ')
  return [
    '<!DOCTYPE html>', '<html lang="ja">', '<head>', '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${policy}">`,
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${esc(title)}</title>`,
    `<style>${THEME_CSS}</style>`,
    ...(usesMath ? [`<style>${EXPORT_ASSETS.katexCss}</style>`] : []),
    '</head>', '<body>', body,
    ...(usesDiagram ? [`<script>${EXPORT_ASSETS.mermaidJs}</script>`, `<script>${DRAW_DIAGRAMS}</script>`] : []),
    '</body>', '</html>', '',
  ].join('\n')
}

/** 図を描く。描けないものは、元の文と理由を出す。`data-drawing` が無くなったら描き終わり (印刷が待つ) */
const DRAW_DIAGRAMS = `
document.documentElement.dataset.drawing = '';
(async () => {
  mermaid.initialize({ startOnLoad: false, suppressErrorRendering: true, securityLevel: 'strict', theme: 'base', fontFamily: getComputedStyle(document.body).fontFamily,
    themeVariables: { primaryColor: '#fafafb', primaryTextColor: '#23242b', primaryBorderColor: '#d4d4dc', lineColor: '#a3a4ad', secondaryColor: '#ececf1', tertiaryColor: '#ffffff' } });
  let count = 0;
  for (const box of document.querySelectorAll('.diagram')) {
    try { box.innerHTML = (await mermaid.render('diagram-' + String(count++), box.textContent)).svg; }
    catch (error) {
      const why = document.createElement('p');
      why.className = 'lost';
      why.textContent = '図を描けません: ' + (error instanceof Error ? error.message : String(error));
      box.append(why);
    }
  }
})().finally(() => { delete document.documentElement.dataset.drawing; });
`

/* ---------------------------------------------------------------- ブロック */

async function render(markdown: string, scope: Omit<Scope, 'definitions'>): Promise<string> {
  const { children } = parseMarkdown(markdown)
  const definitions = new Map<string, Definition>()
  for (const node of children) {
    if (node.type === 'definition' && !definitions.has(node.identifier)) definitions.set(node.identifier, node)
  }
  const inner: Scope = { ...scope, definitions }
  const notes = children.filter((node): node is FootnoteDefinition => node.type === 'footnoteDefinition')
  const main = await blocks(children.filter((node) => node.type !== 'footnoteDefinition'), inner)
  if (notes.length === 0) return main
  return `${main}\n<div class="footnotes">${await joined(notes, async (node) =>
    `<div><sup>${esc(node.label ?? node.identifier)}</sup> ${await blocks(node.children, inner)}</div>`)}</div>`
}

/** 順番に描いてつなぐ (埋め込みの数は、前から数える) */
async function joined<T>(items: readonly T[], draw: (item: T, index: number) => Promise<string> | string, glue = ''): Promise<string> {
  const out: string[] = []
  for (const [index, item] of items.entries()) out.push(await draw(item, index))
  return out.join(glue)
}

const blocks = (nodes: readonly RootContent[], scope: Scope): Promise<string> => joined(nodes, (node) => block(node, scope), '\n')

/** 見出しの行を分けておくと、ページをまたいだときに次のページにも出る */
const table = (head: string, rows: string): string => `<table><thead>${head}</thead><tbody>${rows}</tbody></table>`

/** 段落の中に枠のあるもの (埋め込み・表) が入ると、`<p>` はそこで閉じてしまう */
const paragraph = (inner: string): string => (/<(div|table|pre|ul)\b/.test(inner) ? `<div class="p">${inner}</div>` : `<p>${inner}</p>`)

async function block(node: RootContent, scope: Scope): Promise<string> {
  switch (node.type) {
    case 'heading': {
      const tag = `h${String(node.depth)}`
      const id = scope.root ? ` id="${esc(anchorOf(textOf(node.children)))}"` : ''
      return `<${tag}${id}>${await inline(node.children, scope)}</${tag}>`
    }
    case 'paragraph': return paragraph(await inline(node.children, scope))
    case 'thematicBreak': return '<hr>'
    case 'blockquote': return quote(node.children, scope)
    case 'code': return code(node.value, node.lang ?? '', scope)
    case 'math': return math(node.value, true, scope)
    case 'list': {
      const items = await joined(node.children, async (item) => {
        const inner = await blocks(item.children, scope)
        if (typeof item.checked !== 'boolean') return `<li>${inner}</li>`
        return `<li class="task${item.checked ? ' is-done' : ''}"><input type="checkbox" disabled${item.checked ? ' checked' : ''}>${inner}</li>`
      })
      return node.ordered === true ? `<ol start="${String(node.start ?? 1)}">${items}</ol>` : `<ul>${items}</ul>`
    }
    case 'table': {
      const [head = '', ...rows] = await Promise.all(node.children.map(async (row, index) => `<tr>${await joined(row.children, async (cell, column) => {
        const tag = index === 0 ? 'th' : 'td'
        const align = node.align?.[column] ?? null
        return `<${tag}${align === null ? '' : ` style="text-align:${align}"`}>${await inline(cell.children, scope)}</${tag}>`
      })}</tr>`))
      return table(head, rows.join(''))
    }
    case 'html': case 'yaml': return `<p>${esc(node.value)}</p>`
    case 'definition': return ''
    default: return inline([node as PhrasingContent], scope)
  }
}

/** 引用。1 行目が `[!種別]` なら callout。**畳んであっても開いて出す** (紙では開けない) */
async function quote(children: readonly RootContent[], scope: Scope): Promise<string> {
  const [first, ...rest] = children
  const lead = first?.type === 'paragraph' ? first.children : []
  const head = lead[0]?.type === 'text' ? parseCalloutHead(lead[0].value.split('\n')[0] ?? '') : null
  if (head === null) return `<blockquote>${await blocks(children, scope)}</blockquote>`

  // 1 行目だけが題。続きは同じ段落の本文
  const title: PhrasingContent[] = []
  const body: PhrasingContent[] = []
  let inTitle = true
  for (const [index, node] of lead.entries()) {
    if (!inTitle) { body.push(node); continue }
    if (node.type === 'break') { inTitle = false; continue }
    if (node.type !== 'text') { title.push(node); continue }
    const value = index === 0 ? node.value.slice(head.markerLength) : node.value
    const at = value.indexOf('\n')
    title.push({ type: 'text', value: at < 0 ? value : value.slice(0, at) })
    if (at < 0) continue
    inTitle = false
    body.push({ type: 'text', value: value.slice(at + 1) })
  }
  const named = (await inline(title, scope)).trim()
  return `<div class="callout callout-${head.type}"><div class="callout-title">${named === '' ? esc(head.label) : named}</div>${
    body.length === 0 ? '' : paragraph(await inline(body, scope))}${await blocks(rest, scope)}</div>`
}

async function code(value: string, language: string, scope: Scope): Promise<string> {
  const name = language.toLowerCase()
  if (name === 'mermaid' && value.trim() !== '') {
    scope.job.usesDiagram = true
    return `<div class="diagram">${esc(value.trim())}</div>`
  }
  if (name === QUERY_LANG) return query(value, scope)
  // 字句は入れ子になりうる。内側が先に並ぶので、後ろから塗って内側を残す
  const types = new Array<string>(value.length).fill('')
  for (const token of tokenize(value, language).reverse()) types.fill(token.type, token.start, token.end)
  let out = ''
  for (let at = 0; at < value.length;) {
    let end = at + 1
    while (end < value.length && types[end] === types[at]) end += 1
    const text = esc(value.slice(at, end))
    out += types[at] === '' ? text : `<span class="tok-${types[at] ?? ''}">${text}</span>`
    at = end
  }
  return `<pre><code>${out}</code></pre>`
}

function math(formula: string, display: boolean, { job }: Scope): string {
  try {
    const drawn = katex.renderToString(formula, { displayMode: display, throwOnError: true, output: 'html' })
    job.usesMath = true
    return display ? `<div class="math">${drawn}</div>` : drawn
  } catch {
    return lost(display ? `$$${formula}$$` : `$${formula}$`)
  }
}

/* ------------------------------------------------------------ クエリの結果 */

/** ISO の日時は読める形にする。画面の表と同じ */
const shown = (value: FieldValue): string => (Array.isArray(value) ? value.join(', ') : String(value ?? ''))
  .replace(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}).*$/, '$1 $2')

async function query(source: string, scope: Scope): Promise<string> {
  const { result, error } = await runVaultQuery(scope.job.ctx, source)
  if (result === undefined) return lost(`クエリを読めません: ${error ?? ''}`)
  if (result.rows.length === 0) return '<p class="hint">当てはまるものはありません</p>'
  const name = (title: string): string => `<span class="note-link">${esc(title)}</span>`
  if (result.kind === 'LIST') return `<ul>${result.rows.map((row) => `<li>${name(row.title)}</li>`).join('')}</ul>`
  if (result.kind === 'TABLE') {
    const head = ['ノート', ...result.columns].map((label) => `<th>${esc(label)}</th>`).join('')
    return table(`<tr>${head}</tr>`, await joined(result.rows, async (row) =>
      `<tr><td>${name(row.title)}</td>${await joined(row.values, async (value) => `<td>${await words(shown(value), scope)}</td>`)}</tr>`))
  }

  // 親も結果に居る子タスクは、親の下にだけ出す
  const keyOf = (path: string, task: QueryTask): string => `${path}:${String(task.line)}`
  const nested = new Set<string>()
  const mark = (path: string, task: QueryTask): void => {
    for (const child of task.children ?? []) { nested.add(keyOf(path, child)); mark(path, child) }
  }
  for (const { path, task } of result.rows) if (task !== undefined) mark(path, task)
  const draw = async (path: string, task: QueryTask): Promise<string> => {
    const first = parseMarkdown(task.text).children[0]
    const said = first?.type === 'paragraph' ? await inline(first.children, { ...scope, from: path }) : esc(task.text)
    const pills = Object.entries(task.fields).filter(([, value]) => value !== '').map(([key, value]) => ` ${field(key, value, scope)}`).join('')
    const children = task.children ?? []
    return `<li class="task${task.checked ? ' is-done' : ''}"><input type="checkbox" disabled${task.checked ? ' checked' : ''}>${paragraph(said + pills)}${
      children.length === 0 ? '' : `<ul>${await joined(children, (child) => draw(path, child))}</ul>`}</li>`
  }
  const tops = result.rows.filter(({ path, task }) => task !== undefined && !nested.has(keyOf(path, task)))
  return `<ul>${await joined(tops, ({ path, task }) => (task === undefined ? '' : draw(path, task)))}</ul>`
}

/* -------------------------------------------------------------- インライン */

const textOf = (nodes: readonly PhrasingContent[]): string =>
  nodes.map((node) => ('children' in node ? textOf(node.children) : 'value' in node ? node.value : '')).join('')

const inline = (nodes: readonly PhrasingContent[], scope: Scope, inLink = false): Promise<string> =>
  joined(nodes, (node) => phrase(node, scope, inLink))

async function phrase(node: PhrasingContent, scope: Scope, inLink: boolean): Promise<string> {
  switch (node.type) {
    case 'text': return inLink ? lines(node.value) : words(node.value, scope)
    case 'strong': return `<strong>${await inline(node.children, scope, inLink)}</strong>`
    case 'emphasis': return `<em>${await inline(node.children, scope, inLink)}</em>`
    case 'delete': return `<del>${await inline(node.children, scope, inLink)}</del>`
    case 'inlineCode': return `<code>${esc(node.value)}</code>`
    case 'inlineMath': return math(node.value, false, scope)
    case 'break': return '<br>'
    case 'html': return /^<br\s*\/?>$/i.test(node.value) ? '<br>' : esc(node.value)
    case 'link': return link(node.url, await inline(node.children, scope, true), scope)
    case 'linkReference': return link(scope.definitions.get(node.identifier)?.url ?? '', await inline(node.children, scope, true), scope)
    case 'image': return image(node.url, node.alt ?? '', scope)
    case 'imageReference': return image(scope.definitions.get(node.identifier)?.url ?? '', node.alt ?? '', scope)
    case 'footnoteReference': return `<sup>${esc(node.label ?? node.identifier)}</sup>`
  }
}

/** ほかのノートへのリンクは、渡した先では開けないので、文字だけにする */
function link(href: string, inner: string, { root }: Scope): string {
  const url = href.trim()
  if (isExternalHref(url)) return `<a href="${esc(url)}">${inner}</a>`
  if (root && url.startsWith('#')) return `<a href="#${esc(encodeURIComponent(anchorOf(decoded(url.slice(1)))))}">${inner}</a>`
  return `<span class="note-link">${inner}</span>`
}

function decoded(text: string): string {
  try { return decodeURIComponent(text) } catch { return text }
}

async function image(url: string, alt: string, scope: Scope): Promise<string> {
  const { job } = scope
  const target = resolveHref(url, job.notes, scope.from)
  if (target?.kind === 'external') {
    job.remote.add(target.url)
    return job.offline ? `<a href="${esc(target.url)}">${esc(alt === '' ? target.url : alt)}</a>` : `<img src="${esc(target.url)}" alt="${esc(alt)}">`
  }
  if (/^data:image\//i.test(url)) return `<img src="${esc(url)}" alt="${esc(alt)}">`
  return target?.kind === 'file' ? picture(target.path, alt, null, url, scope) : gone(url, job)
}

function gone(written: string, job: Job): string {
  job.missing.add(written)
  return lost(`見つかりません: ${written}`)
}

async function picture(path: string, alt: string, width: number | null, written: string, { job }: Scope): Promise<string> {
  const bytes = await job.ctx.vault.readBytes(path).catch(() => null)
  if (bytes === null) return gone(written, job)
  const type = contentTypeOf(path).split(';')[0] ?? ''
  return `<img src="data:${type};base64,${Buffer.from(bytes).toString('base64')}" alt="${esc(alt)}"${width === null ? '' : ` width="${String(width)}"`}>`
}

/** 添付。画像と表と文字は中身を、ほかは名前だけを出す */
async function attachment(target: string, size: number | null, scope: Scope): Promise<string> {
  const { job } = scope
  const path = resolveAttachment(target, job.files)
  if (path === null) return gone(target, job)
  const name = path.slice(path.lastIndexOf('/') + 1)
  const kind = attachmentKind(path)
  if (kind === 'image') return picture(path, name, size, target, scope)
  if (kind !== 'csv' && kind !== 'text' && kind !== 'code') return `<span class="note-link">${esc(name)}</span>`
  const text = await job.ctx.vault.read(path).catch(() => null)
  if (text === null) return gone(target, job)
  if (kind !== 'csv') return `<pre><code>${esc(text)}</code></pre>`
  const [head = '', ...rows] = parseDelimited(text.trim(), /\.tsv$/i.test(path) ? '\t' : ',').map((row, index) =>
    `<tr>${row.map((cell) => (index === 0 ? `<th>${esc(cell)}</th>` : `<td>${esc(cell)}</td>`)).join('')}</tr>`)
  return table(head, rows.join(''))
}

function field(key: string, value: string, { job }: Scope): string {
  const items = key === 'status' ? job.vocab.status : key === 'priority' ? job.vocab.priority : []
  const label = items.find((item) => item.key === value)?.label ?? value
  return `<span class="field">${esc(key === 'due' ? `期限 ${value}` : label)}</span>`
}

/* ------------------------------------------ 文字の中の記法 ([[…]] #タグ ==…==) */

interface Piece { start: number; end: number; draw: () => Promise<string> | string }

async function words(value: string, scope: Scope): Promise<string> {
  const pieces: Piece[] = [
    ...parseWikiLinks(value).map((found) => ({ start: found.start, end: found.end, draw: () => wikiLink(found, scope) })),
    ...parseInlineFields(value).map(({ start, end, key, value: set }) => ({ start, end, draw: () => field(key, set, scope) })),
    ...[...value.matchAll(/==([^=\n]+)==/g)].map((match) => ({
      start: match.index, end: match.index + match[0].length,
      draw: async () => `<mark>${await words(match[1] ?? '', scope)}</mark>`,
    })),
    ...parseInlineTags(value).map(({ start, end }) => ({ start, end, draw: () => `<span class="tag">${esc(value.slice(start, end))}</span>` })),
  ].sort((a, b) => a.start - b.start || b.end - a.end)

  let out = ''
  let at = 0
  for (const piece of pieces) {
    if (piece.start < at) continue // 先に始まった記法の中身
    out += lines(value.slice(at, piece.start)) + await piece.draw()
    at = piece.end
  }
  return out + lines(value.slice(at))
}

/** 段落の中の改行は、画面と同じく改行として見せる */
const lines = (value: string): string => esc(value).replace(/\r?\n/g, '<br>')

async function wikiLink({ target, heading, alias, embed }: WikiLink, scope: Scope): Promise<string> {
  const anchor = heading === null || heading === '' ? '' : `#${heading}`
  if (embed) {
    if (!isAttachment(target)) return card(target, anchor.slice(1), scope)
    return attachment(target, alias !== null && /^\d+$/.test(alias) ? Number(alias) : null, scope)
  }
  const label = alias === null || alias === '' ? `${target}${anchor}` : alias
  // 自分の中の見出しへのリンクだけは、書き出した先でも動く
  const here = anchor !== '' && resolveWikiLink(target, scope.job.notes, scope.from) === scope.from
  return link(here ? anchor : '', esc(label), scope)
}

/** `![[ノート#見出し]]`。**切り詰めずに全部出す** (「続きは元のノートで」は、渡した先では開けない) */
async function card(target: string, heading: string, scope: Scope): Promise<string> {
  const { job, chain } = scope
  const written = heading === '' ? target : `${target}#${heading}`
  const path = resolveWikiLink(target, job.notes, scope.from)
  const content = path === null ? null : await job.ctx.vault.read(path).catch(() => null)
  if (path === null || content === null) return gone(written, job)
  const body = heading === '' ? splitFrontmatter(content).body : extractSection(content, heading)?.body
  if (body === undefined) return gone(written, job)

  const title = heading === '' ? baseName(path) : `${baseName(path)} › ${heading}`
  // 同じノートの別の節は、埋め込んでも終わりがある
  if (chain.some((seen) => seen.path === path && (heading === '' || seen.heading === heading))) return lost(`埋め込みが一周しています: ${title}`)
  if (chain.length >= MAX_DEPTH || job.cards <= 0) return lost(`埋め込みが多すぎるため、ここでは開きません: ${title}`)
  job.cards -= 1
  const inner = await render(body, { job, from: path, chain: [...chain, { path, heading: heading === '' ? null : heading }], root: false })
  return `<div class="embed"><div class="embed-title">${esc(title)}</div>${inner}</div>`
}

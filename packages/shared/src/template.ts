import { parse as parseYaml } from 'yaml'
import { formatJournalDate, JournalDateError, parseJournalDate } from './journal'
import { joinFrontmatter, splitFrontmatter } from './markdown/frontmatter'
import { parseQuery, runQuery, QueryError, type QueryNote } from './dql'
import { normalizeVaultPath, VaultPathError } from './vault-path'

/**
 * テンプレート (task #23)。正本は `system/templates/<名前>.md` という普通の Markdown。
 *
 * 設定は frontmatter の `loamium-template` だけに書き、残りの frontmatter と本文が
 * できあがるノートの中身になる。**作ったノートに `{{…}}` は残さない** (ピュア Markdown)。
 * やるのは既知の記法の置き換えだけで、式の評価はしない。
 */
export const TEMPLATE_DIR = 'system/templates'
/** 毎日のジャーナルに使うテンプレート */
export const JOURNAL_TEMPLATE = `${TEMPLATE_DIR}/journal.md`

const CONFIG_KEY = 'loamium-template'

export type TemplateVarType = 'text' | 'select' | 'date' | 'tags'

export interface TemplateVar {
  name: string
  type: TemplateVarType
  required: boolean
  label?: string
  default?: string
  options?: string[]
  /** 選択肢を集める `LIST` のクエリ (ADR-0031)。select なら候補だけ、text なら自由入力も可 */
  optionsQuery?: string
}

export interface Template {
  name: string
  description?: string
  /** 保存先のパターン。書いていなければ null (テンプレート名になる) */
  target: string | null
  vars: TemplateVar[]
}

// ---- `{{…}}` の解決 ------------------------------------------------------------

export interface TemplateScope {
  vars?: Readonly<Record<string, string>>
  /** `{{date:…}}` の基準日 */
  date: Date
  /** `{{now:…}}` の基準時刻 */
  now: Date
}

const TOKEN = /\{\{([^{}]*)\}\}/g
const DATE_TOKEN = /^(date|now)\s*:(?:\s*([+-]\d+)d\s*:)?([\s\S]*)$/

/** 中身を読む。エディタで保存すると `_` や表の中の `|` に `\` が付くので、外して読む */
const innerOf = (raw: string): string => raw.replace(/\\([!-/:-@[-`{-~])/g, '$1').trim()

/** 日付の書式。YYYY / MM / DD / HH / mm / ss だけを置き換える */
export function formatDateAs(format: string, date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return format.replace(/YYYY|MM|DD|HH|mm|ss/g, (token) => {
    switch (token) {
      case 'YYYY': return String(date.getFullYear()).padStart(4, '0')
      case 'MM': return pad(date.getMonth() + 1)
      case 'DD': return pad(date.getDate())
      case 'HH': return pad(date.getHours())
      case 'mm': return pad(date.getMinutes())
      default: return pad(date.getSeconds())
    }
  })
}

function shiftKeepingTime(date: Date, days: number): Date {
  const next = new Date(date)
  next.setDate(next.getDate() + days)
  return next
}

/** 変数の参照。`{{名前|代わり}}` の代わりは、値が無い・空のときに使う */
function referenceOf(inner: string): { name: string; fallback?: string } | null {
  if (inner === '' || DATE_TOKEN.test(inner)) return null
  const at = inner.indexOf('|')
  return at === -1 ? { name: inner } : { name: inner.slice(0, at).trim(), fallback: inner.slice(at + 1) }
}

/**
 * `{{…}}` を置き換える。値の無い変数はそのまま残す (`unresolved` に名前が入る)。
 * `encode` は差し込む値の書き方を変える (パスや YAML の引用符の中)。
 */
export function resolveTemplate(
  text: string, scope: TemplateScope, encode: (value: string) => string = (value) => value,
): { text: string; unresolved: string[] } {
  const unresolved = new Set<string>()
  const out = text.replace(TOKEN, (whole, raw: string) => {
    const inner = innerOf(raw)
    const date = DATE_TOKEN.exec(inner)
    if (date !== null) {
      const base = date[1] === 'date' ? scope.date : scope.now
      return formatDateAs((date[3] ?? '').trim(), shiftKeepingTime(base, Number(date[2] ?? 0)))
    }
    const reference = referenceOf(inner)
    if (reference === null) return whole // `{{}}` は記法ではない
    const value = scope.vars !== undefined && Object.hasOwn(scope.vars, reference.name)
      ? scope.vars[reference.name] : undefined
    if (reference.fallback !== undefined && (value ?? '') === '') return encode(reference.fallback)
    if (value !== undefined) return encode(value)
    unresolved.add(reference.name)
    return whole
  })
  return { text: out, unresolved: [...unresolved] }
}

/** 値が無いと困る (代わりの書いていない) 変数の名前 */
function requiredNames(text: string): string[] {
  return [...text.matchAll(TOKEN)].flatMap((match) => {
    const reference = referenceOf(innerOf(match[1] ?? ''))
    return reference === null || reference.fallback !== undefined ? [] : [reference.name]
  })
}

/** 引用符の中では、値の引用符で文字列が閉じないようにする。ほかはそのまま差し込む */
function resolveFrontmatter(text: string, scope: TemplateScope): string {
  return text.replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\n]|'')*'|\{\{[^{}]*\}\}/g, (part) => {
    const encode = part.startsWith('"') ? (value: string) => JSON.stringify(value).slice(1, -1)
      : part.startsWith("'") ? (value: string) => value.replace(/\s*\n\s*/g, ' ').replaceAll("'", "''")
        : undefined
    return resolveTemplate(part, scope, encode).text
  })
}

/** パスの 1 区間に収める。区切りや `..` で別の場所へ出られないようにする */
const asSegment = (value: string): string => value
  .normalize('NFC')
  // eslint-disable-next-line no-control-regex
  .replace(/[\u0000-\u001f\u007f/\\]/g, '')
  .replace(/\.{2,}/g, '.')
  .replace(/^[.\s]+|[.\s]+$/g, '')

// ---- テンプレートのファイルを読む ------------------------------------------------

/**
 * `loamium-template` の部分と、それを除いた残りに分ける。
 * YAML として読む前に行で切り出すのは、残りの frontmatter に引用符なしの `{{…}}` があると
 * YAML として壊れていて、設定まで読めなくなるため。
 */
function splitConfig(content: string): { config: string; rest: string } {
  const { frontmatter, body } = splitFrontmatter(content)
  if (frontmatter === null) return { config: '', rest: content }
  const config: string[] = []
  const others: string[] = []
  let inside = false
  for (const line of frontmatter.trimEnd().split(/\r?\n/).slice(1, -1)) {
    // 続きは字下げした行と空行 (`}` `]` だけの行は、複数行に書いた `{…}` の終わり)
    inside = line.startsWith(`${CONFIG_KEY}:`) || (inside && /^(\s|$|[}\]])/.test(line))
    ;(inside ? config : others).push(line)
  }
  const kept = others.join('\n').trim()
  return {
    config: config.join('\n'),
    rest: joinFrontmatter({ frontmatter: kept === '' ? null : `---\n${kept}\n---\n`, body }),
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** YAML が数や真偽に読んだものも文字に戻す。それ以外は無いものとして扱う */
const textOf = (value: unknown): string | undefined =>
  (typeof value === 'string' ? value
    : typeof value === 'number' || typeof value === 'boolean' ? String(value) : undefined)

const isVarType = (value: unknown): value is TemplateVarType =>
  value === 'text' || value === 'select' || value === 'date' || value === 'tags'

function toVar(raw: unknown): TemplateVar | null {
  if (!isRecord(raw)) return null
  const name = textOf(raw['name'])?.trim() ?? ''
  if (name === '') return null
  const found: TemplateVar = { name, type: isVarType(raw['type']) ? raw['type'] : 'text', required: raw['required'] === true }
  const label = textOf(raw['label'])
  if (label !== undefined) found.label = label
  const initial = textOf(raw['default'])
  if (initial !== undefined) found.default = initial
  const options = Array.isArray(raw['options']) ? raw['options'].map(textOf).filter((item) => item !== undefined) : []
  if (options.length > 0) found.options = options
  const query = textOf(raw['optionsQuery'])?.trim() ?? ''
  if (query !== '') found.optionsQuery = query
  return found
}

function readConfig(config: string): Omit<Template, 'name'> {
  let raw: unknown
  try {
    const parsed: unknown = parseYaml(config)
    raw = isRecord(parsed) ? parsed[CONFIG_KEY] : undefined
  } catch { /* 設定が壊れていても、ただの雛形として使える */ }
  if (!isRecord(raw)) return { target: null, vars: [] }
  const vars = Array.isArray(raw['vars']) ? raw['vars'].map(toVar).filter((item) => item !== null) : []
  const target = textOf(raw['target'])?.trim() ?? ''
  const description = textOf(raw['description'])
  return { target: target === '' ? null : target, vars, ...(description === undefined ? {} : { description }) }
}

/**
 * テンプレートの設定を読む。本文や保存先で使っているのに `vars` に無い変数は、
 * 必須の文字入力として足す (聞かずに失敗させない)。
 */
export function parseTemplate(name: string, content: string): Template {
  const { config, rest } = splitConfig(content)
  const found = readConfig(config)
  const known = new Set(found.vars.map((item) => item.name))
  const extra = [...new Set(requiredNames(`${found.target ?? name}\n${rest}`))].filter((item) => !known.has(item))
  return { name, ...found, vars: [...found.vars, ...extra.map((item): TemplateVar => ({ name: item, type: 'text', required: true }))] }
}

// ---- 値を埋める ------------------------------------------------------------------

export interface TemplateInput {
  vars?: Readonly<Record<string, string>>
  /** `{{date:…}}` の基準日 (YYYY-MM-DD)。省略時は最初の日付の変数、それも無ければ今日 */
  date?: string
}

/** 渡された値と既定値を合わせる。日付の変数は、既定値が無ければ今日 */
export function templateScope(template: Template, input: TemplateInput, now: Date): Required<TemplateScope> {
  const given = input.vars ?? {}
  const initial = (item: TemplateVar, date: Date): string =>
    (item.default !== undefined ? resolveTemplate(item.default, { date, now }).text
      : item.type === 'date' ? formatJournalDate(now) : '')

  let date = now
  if (input.date !== undefined) date = parseJournalDate(input.date)
  else {
    const dateVar = template.vars.find((item) => item.type === 'date')
    try {
      if (dateVar !== undefined) date = parseJournalDate(given[dateVar.name] ?? initial(dateVar, now))
    } catch (error: unknown) {
      if (!(error instanceof JournalDateError)) throw error // 空や途中の入力。今日のままにする
    }
  }
  const defaults = template.vars.map((item) => [item.name, initial(item, date)] as const)
  return { vars: { ...Object.fromEntries(defaults), ...given }, date, now }
}

/** 必須なのに空の変数 */
export const missingVars = (template: Template, vars: Readonly<Record<string, string>>): string[] =>
  template.vars.filter((item) => item.required && (vars[item.name] ?? '').trim() === '').map((item) => item.name)

/** 保存先。`.md` を付けた文字列で返し、まだ埋まっていない変数は `{{…}}` のまま見せる */
export function previewTarget(template: Template, scope: Required<TemplateScope>): string {
  const filled = Object.fromEntries(Object.entries(scope.vars).filter(([, value]) => value.trim() !== ''))
  return withExtension(resolveTemplate(template.target ?? template.name, { ...scope, vars: filled }, asSegment).text)
}

const withExtension = (path: string): string => (/\.md$/i.test(path) ? path : `${path}.md`)

/** 保存先と中身を決める。必須の変数が埋まっているかは、先に `missingVars` で確かめる */
export function fillTemplate(
  template: Template, content: string, scope: Required<TemplateScope>,
): { path: string; content: string } {
  const target = resolveTemplate(template.target ?? template.name, scope, asSegment).text.trim()
  // 空の変数で `議事録/` や `.md` になると、隠しファイルやフォルダ名だけのノートができる
  const parts = target.split('/')
  if ((parts.at(-1) ?? '').trim() === '' || parts.some((part) => part.startsWith('.'))) {
    throw new VaultPathError(`保存先のファイル名が決まりません: ${target}`)
  }
  return { path: normalizeVaultPath(withExtension(target)), content: fillBody(content, scope) }
}

function fillBody(content: string, scope: TemplateScope): string {
  const { frontmatter, body } = splitFrontmatter(splitConfig(content).rest)
  return joinFrontmatter({
    frontmatter: frontmatter === null ? null : resolveFrontmatter(frontmatter, scope),
    body: resolveTemplate(body, scope).text,
  })
}

/** ジャーナルの中身。聞く相手がいないので、既定値の無い変数は空にする */
export function fillJournalTemplate(content: string, date: string, now: Date = new Date()): string {
  const template = parseTemplate('journal', content)
  return fillBody(content, templateScope(template, { date }, now))
}

// ---- 動く選択肢 (ADR-0031) -------------------------------------------------------

/**
 * `optionsQuery` に当てはまるノートの名前。`index.md` はフォルダの名前で表す。
 * クエリには、手前の変数の値を `{{名前}}` で差し込める。
 */
export function queryOptions(query: string, notes: readonly QueryNote[], scope: TemplateScope): string[] {
  const parsed = parseQuery(resolveTemplate(query, scope).text)
  if (parsed.kind !== 'LIST') throw new QueryError('optionsQuery に使えるのは LIST だけです')
  // テンプレート自身も同じタグを持っているので、設定のフォルダは除く
  const { rows } = runQuery(parsed, notes.filter((note) => !note.path.startsWith('system/')))
  return [...new Set(rows.map(({ path }) => {
    const parts = path.replace(/\.md$/i, '').split('/')
    return (parts.at(-1)?.toLowerCase() === 'index' ? parts.at(-2) : undefined) ?? parts.at(-1) ?? path
  }))]
}

import { parseDocument, Document, isMap, YAMLMap, Scalar } from 'yaml'
import { splitFrontmatter, joinFrontmatter } from './markdown/frontmatter'

/**
 * frontmatter のプロパティ (task #17)。
 *
 * frontmatter は **データモデルの第一級市民** (VISION / ADR-0035)。本文の doc には
 * 押し込まず、エディタ外のパネルで型付きで編集する。
 *
 * ⚠️ **書き換えは `yaml` の Document API を通す。** 読んで JS のオブジェクトにして
 * 書き直すと、コメント・引用符・並び・改行の書き方が全部作り直されて、1 つ値を
 * 変えただけで frontmatter 全体が diff に出る (git sync と 3-way merge が壊れる)。
 * Document を書き換えれば、触っていない行は原文のまま残る。
 */

/** プロパティの種類。**ファイルには書かない** (値は普通の YAML のまま。種類は見せ方と編集のためだけにある) */
export const PROPERTY_TYPES = [
  'text', 'number', 'date', 'boolean', 'list', 'tags', 'select', 'multi-select', 'star', 'progress', 'url', 'note-link',
] as const
export type PropertyType = (typeof PROPERTY_TYPES)[number]

/** 選択肢の色 (旧版の定義ファイルと同じ名前) */
export const OPTION_COLORS = ['green', 'blue', 'amber', 'purple', 'red', 'gray'] as const
export type OptionColor = (typeof OPTION_COLORS)[number]

export interface PropertyOption {
  value: string
  color?: OptionColor
}

/** キーごとの定義。vault のどのノートでも、そのキーは同じ種類になる */
export interface PropertyDef {
  type: PropertyType
  /** select / multi-select の選択肢 */
  options?: PropertyOption[]
}
export type PropertyDefs = Readonly<Record<string, PropertyDef>>

export interface Property {
  key: string
  type: PropertyType
  /** 表示・編集用の値。list / tags / multi-select は文字列の配列、boolean は真偽、number / star / progress は数、他は文字列 */
  value: string | number | boolean | string[] | null
  /** 入れ子の値 (`loamium-template` など)。`value` は中身を読むための文字で、**書き戻すと元の形が壊れる** */
  nested?: true
}

export const STAR_MAX = 5

/** 値を配列で持つ種類か */
export const isListType = (type: PropertyType): boolean => type === 'list' || type === 'tags' || type === 'multi-select'

/** そのキーの定義。`constructor` のような名前のキーでも取り違えない */
export const defOf = (defs: PropertyDefs, key: string): PropertyDef | undefined => (Object.hasOwn(defs, key) ? defs[key] : undefined)

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function toOptions(raw: unknown): PropertyOption[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  return raw.flatMap((item: unknown): PropertyOption[] => {
    const entry = isRecord(item) ? item : { value: item }
    if (typeof entry['value'] !== 'string' && typeof entry['value'] !== 'number') return []
    const value = String(entry['value']).trim()
    if (value === '' || seen.has(value)) return []
    seen.add(value)
    const color = OPTION_COLORS.find((name) => name === entry['color'])
    return [color === undefined ? { value } : { value, color }]
  })
}

/** 定義を 1 つ読む。読めなければ null。旧版は真偽を `checkbox` と書いていた */
export function parsePropertyDef(raw: unknown): PropertyDef | null {
  if (!isRecord(raw)) return null
  const type = raw['type'] === 'checkbox' ? 'boolean' : PROPERTY_TYPES.find((name) => name === raw['type'])
  if (type === undefined) return null
  const options = toOptions(raw['options'])
  return options.length === 0 ? { type } : { type, options }
}

/** キー → 定義。**壊れた 1 件のために全部を諦めない** */
export function parsePropertyDefs(raw: unknown): Record<string, PropertyDef> {
  if (!isRecord(raw)) return {}
  return Object.fromEntries(Object.entries(raw).flatMap(([key, value]) => {
    const def = parsePropertyDef(value)
    return def === null ? [] : [[key, def] as const]
  }))
}

/** 選択肢の色。決めていなければ、値から決まった色を選ぶ (開くたびに変わらない) */
export function optionColor(value: string, options: readonly PropertyOption[] = []): OptionColor {
  const chosen = options.find((option) => option.value === value)?.color
  if (chosen !== undefined) return chosen
  const palette = OPTION_COLORS.filter((color) => color !== 'gray')
  let hash = 0
  for (const char of value) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0
  return palette[hash % palette.length] ?? 'gray'
}

/** `2026-08-23` / `2026-08-23T09:00` */
const DATE = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2})?)?$/
const URL_LIKE = /^https?:\/\/\S+$/i
const NOTE_LINK = /^\[\[[^[\]\n]+\]\]$/

const STAR_KEYS = new Set(['rating', 'score', 'stars', '評価'])
const PROGRESS_KEYS = new Set(['progress', 'percent', 'percentage', '進捗', '進捗率'])
const SELECT_KEYS = new Set(['status', 'state', 'ステータス', '状態'])

const isWhole = (value: unknown, max: number): boolean => Number.isInteger(value) && Number(value) >= 0 && Number(value) <= max

/** 引用符なしの `related: [[ノート]]` は、YAML では配列の中の配列になる。書いた人の意図どおりリンクとして読む */
function unwrapLink(raw: unknown): unknown {
  if (!Array.isArray(raw) || raw.length !== 1) return raw
  const inner: unknown = raw[0]
  return Array.isArray(inner) && inner.length === 1 && typeof inner[0] === 'string' ? `[[${inner[0]}]]` : raw
}

/**
 * 値の形とキー名から種類を当てる (定義が無いとき)。
 * `tags` のほかは、キー名がそれらしくても**値が合わなければその種類にしない** (`progress: 前半` を 0% と見せない)。
 */
export function inferType(key: string, value: unknown): PropertyType {
  if (key === 'tags' || key === 'tag') return 'tags'
  const name = key.normalize('NFC').toLowerCase()
  if (Array.isArray(value)) return 'list'
  if (typeof value === 'boolean') return 'boolean'
  if (typeof value === 'number') {
    if (STAR_KEYS.has(name) && isWhole(value, STAR_MAX)) return 'star'
    if (PROGRESS_KEYS.has(name) && isWhole(value, 100)) return 'progress'
    return 'number'
  }
  if (typeof value === 'string') {
    if (DATE.test(value)) return 'date'
    if (URL_LIKE.test(value)) return 'url'
    if (NOTE_LINK.test(value)) return 'note-link'
    if (SELECT_KEYS.has(name)) return 'select'
  }
  return 'text'
}

/** その値を、その種類として見せてよいか。**合わない値を無理に見せると、編集したときに元の値を壊す** */
function fits(type: PropertyType, raw: unknown): boolean {
  if (isListType(type)) return !isRecord(raw)
  if (raw === null || raw === undefined || raw === '') return true
  if (Array.isArray(raw) || isRecord(raw)) return false
  switch (type) {
    case 'number': return typeof raw === 'number'
    case 'star': return isWhole(raw, STAR_MAX)
    case 'progress': return isWhole(raw, 100)
    case 'boolean': return typeof raw === 'boolean'
    case 'date': return typeof raw === 'string' && DATE.test(raw)
    case 'url':
    case 'note-link': return typeof raw === 'string'
    default: return true
  }
}

/** 項目の中に項目がある値。1 つの欄では表せない */
const isNested = (raw: unknown): boolean =>
  isRecord(raw) || (Array.isArray(raw) && raw.map(unwrapLink).some((item) => isRecord(item) || Array.isArray(item)))

function toProperty(key: string, written: unknown, defs: PropertyDefs): Property {
  const raw = unwrapLink(written)
  if (isNested(raw)) return { key, type: 'text', value: JSON.stringify(raw), nested: true }
  const defined = defOf(defs, key)?.type
  const type = defined !== undefined && fits(defined, raw) ? defined : inferType(key, raw)
  if (isListType(type)) {
    const items = Array.isArray(raw)
      ? raw
      // `tags: 仕事, 読書` のような書き方も受ける (タグの扱いと揃える)
      : typeof raw === 'string' && type === 'tags' ? raw.split(',') : raw === null || raw === undefined ? [] : [raw]
    return { key, type, value: items.map((item) => String(unwrapLink(item)).trim()).filter((item) => item !== '') }
  }
  if (type === 'boolean') return { key, type, value: raw === true }
  if (typeof raw === 'number' && (type === 'number' || type === 'star' || type === 'progress')) return { key, type, value: raw }
  return { key, type, value: raw === null || raw === undefined ? null : String(raw) }
}

/** 値をその種類で書いたあと、**定義が無いと別の種類に見える**か (見えるなら定義を残す) */
export function needsDefinition(key: string, type: PropertyType, value: Property['value']): boolean {
  return inferType(key, toYamlValue(type, value)) !== type
}

/** ノートの frontmatter を読む。順序は書かれている順のまま */
export function readProperties(content: string, defs: PropertyDefs = {}): Property[] {
  const { frontmatter } = splitFrontmatter(content)
  if (frontmatter === null) return []
  const doc = parseDocument(stripFences(frontmatter))
  if (!isMap(doc.contents)) return []
  const out: Property[] = []
  for (const item of doc.contents.items) {
    const key = String((item.key as Scalar | undefined)?.value ?? '')
    if (key === '') continue
    out.push(toProperty(key, item.value === null ? null : (item.value as Scalar).toJSON?.() ?? null, defs))
  }
  return out
}

/** `---` で挟まれたブロックから中身だけ取り出す */
function stripFences(frontmatter: string): string {
  return frontmatter.replace(/^---\r?\n/, '').replace(/\r?\n---(\r?\n|$)$/, '\n')
}

/** 値を YAML に載せる形にする (型は UI が決める。ここで推測し直さない) */
function toYamlValue(type: PropertyType, value: Property['value']): unknown {
  switch (type) {
    // ⚠️ 範囲に丸めない。`rating: 4` に 80 を入れた人の値を、黙って 5 にしない (合わない値は数値として見せる)
    case 'star':
    case 'progress':
    case 'number': {
      const n = typeof value === 'number' ? value : Number(value)
      return Number.isFinite(n) ? n : 0
    }
    case 'boolean': return value === true || value === 'true'
    case 'note-link': {
      const text = String(value ?? '').trim()
      return text === '' || NOTE_LINK.test(text) ? text : `[[${text}]]`
    }
    case 'list':
    case 'multi-select':
    case 'tags': return Array.isArray(value) ? value : String(value ?? '').split(',').map((s) => s.trim()).filter(Boolean)
    default: return value === null ? null : String(value)
  }
}

export interface PropertyEdit {
  key: string
  /** 値を入れ替える (省略すると値はそのまま) */
  value?: { type: PropertyType; value: Property['value'] }
  /** キー名を変える (値は動かさない) */
  renameTo?: string
  /** キーごと消す */
  remove?: boolean
}

/**
 * frontmatter を書き換えた内容を返す。**本文には一切触らない。**
 * frontmatter が無いノートには新しく作る (空になったら `---` ごと消す)。
 */
export function applyPropertyEdit(content: string, edit: PropertyEdit): string {
  const { frontmatter, body } = splitFrontmatter(content)
  const doc = frontmatter === null ? new Document({}) : parseDocument(stripFences(frontmatter))
  if (!isMap(doc.contents)) doc.contents = doc.createNode({}) as YAMLMap

  const map = doc.contents as YAMLMap
  if (edit.renameTo !== undefined && edit.renameTo !== edit.key) {
    const pair = map.items.find((item) => String((item.key as Scalar).value) === edit.key)
    // ⚠️ 消して足し直さない。順番が変わって diff が跳ねる
    if (pair !== undefined) (pair.key as Scalar).value = edit.renameTo
  }
  const key = edit.renameTo ?? edit.key
  if (edit.remove === true) map.delete(key)
  else if (edit.value !== undefined) map.set(key, doc.createNode(toYamlValue(edit.value.type, edit.value.value)))

  if (map.items.length === 0) return body
  const yaml = doc.toString({ lineWidth: 0 }).replace(/\n$/, '')
  return joinFrontmatter({ frontmatter: `---\n${yaml}\n---\n`, body })
}

export interface PropertyKeyCount {
  key: string
  type: PropertyType
  count: number
  /** select / multi-select の値の候補。決めた選択肢、使われている多い順 */
  values?: string[]
}

/** 候補に出す値の数。自由な文が入っているキーで、際限なく並べない */
const MAX_VALUES = 50

/** vault 全体で使われているキーと、まだ使っていないが種類を決めてあるキー (補完に使う)。多い順 */
export function countPropertyKeys(notes: readonly { content: string }[], defs: PropertyDefs = {}): PropertyKeyCount[] {
  const seen = new Map<string, { type: PropertyType; count: number; values: Map<string, number> }>(
    Object.entries(defs).map(([key, { type }]) => [key, { type, count: 0, values: new Map<string, number>() }]))
  for (const note of notes) {
    for (const { key, type, value } of readProperties(note.content, defs)) {
      const found = seen.get(key) ?? { type, count: 0, values: new Map<string, number>() }
      seen.set(key, found)
      found.count += 1
      if (type !== 'select' && type !== 'multi-select') continue
      for (const item of Array.isArray(value) ? value : [String(value ?? '')]) {
        // テンプレートの `{{ステータス}}` は、選べる値ではない
        if (item !== '' && !item.includes('{{')) found.values.set(item, (found.values.get(item) ?? 0) + 1)
      }
    }
  }
  return [...seen].map(([key, { type, count, values }]): PropertyKeyCount => {
    if (type !== 'select' && type !== 'multi-select') return { key, type, count }
    const used = [...values].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ja')).map(([value]) => value)
    const chosen = defOf(defs, key)?.options?.map((option) => option.value) ?? []
    return { key, type, count, values: [...new Set([...chosen, ...used])].slice(0, MAX_VALUES) }
  }).sort((a, b) => b.count - a.count || a.key.localeCompare(b.key, 'ja'))
}

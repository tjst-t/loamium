import { parse as parseYaml, stringify } from 'yaml'
import { CAPABILITIES, PRESETS, TEMPLATE_DIR } from '@loamium/shared'
import { fieldsOf, LABELS, PARAM_FIELDS, PARAM_LABELS, STEP_FIELDS, STEP_KINDS, TOP_FIELDS } from './labels'

/**
 * スマートコマンドの定義 (YAML) の入力の補完 (task #27 / ADR-0023)。
 *
 * カーソルより上の行の字下げだけを見て、いま書いている欄を決める。書きかけの YAML は
 * 構文として読めないのがふつうなので、YAML のパーサには頼らない。画面の部品にも依存しない。
 */

export interface Candidate {
  label: string
  detail?: string
  insert: string
  /** `insert` に `${}` で埋める場所がある */
  snippet?: true
  /** 入れたあと、続けて次の候補を出す */
  again?: true
}
export interface Found { from: number; candidates: Candidate[] }

export interface Sources {
  notes: readonly string[]
  /** 書き込む先の見出し。null はジャーナル */
  headings: (target: string | null) => Promise<readonly string[]>
}

// ---- どこを書いているか ----------------------------------------------------------

interface Line { text: string; /** `- ` の位置。無ければ null */ dash: number | null; /** 欄の名前が始まる位置 */ col: number; key: string | null }

function readLine(text: string): Line {
  const lead = /^( *)((?:- +)*)/.exec(text)
  const spaces = lead?.[1]?.length ?? 0
  const dashes = lead?.[2]?.length ?? 0
  const key = /^["']?([\w-]+)["']?\s*:(?:\s|$)/.exec(text.slice(spaces + dashes))?.[1] ?? null
  return { text, dash: dashes > 0 ? spaces : null, col: spaces + dashes, key }
}
const isSkipped = (text: string): boolean => /^\s*(#|$)/.test(text)

interface Place {
  /** 外側から順の欄の名前。一覧の 1 つの中は `[]` */
  path: string
  /** いる一覧の 1 つが始まる行 */
  item: number | null
}

/** null なら、複数行の文字 (`|`) の中 */
function placeOf(lines: readonly string[], at: number): Place | null {
  const current = readLine(lines[at] ?? '')
  const path: string[] = []
  let item: number | null = null
  let col = current.col
  let inItem = false
  const enter = (line: Line, index: number): void => {
    if (line.dash === null || line.dash >= col) return
    path.unshift('[]')
    item ??= index
    col = line.dash
    inItem = true
  }
  enter(current, at)
  for (let index = at - 1; index >= 0 && (col > 0 || inItem); index -= 1) {
    const text = lines[index] ?? ''
    if (isSkipped(text)) continue
    const line = readLine(text)
    // 一覧は、親の欄と同じ位置から書き始めてもよい
    if (line.col < col || (inItem && line.dash === null && line.col === col)) {
      if (/:\s+[|>][-+\d]*\s*$/.test(text)) return null
      if (line.key !== null) path.unshift(line.key)
      col = line.col
      inItem = false
    }
    enter(line, index)
  }
  return { path: path.join('.'), item }
}

/** 一覧の 1 つに、もう書いてある欄とその値 */
function fieldsIn(lines: readonly string[], item: number): Map<string, string> {
  const first = readLine(lines[item] ?? '')
  const found = new Map<string, string>()
  for (let index = item; index < lines.length; index += 1) {
    const text = lines[index] ?? ''
    if (isSkipped(text)) continue
    const line = readLine(text)
    if (index > item && (line.col < first.col || (line.dash !== null && line.dash < first.col))) break
    if (line.col === first.col && line.key !== null) found.set(line.key, text.slice(text.indexOf(':', line.col) + 1).trim())
  }
  return found
}

/** `params` に書いた名前 */
function paramsIn(lines: readonly string[]): { name: string; type: string }[] {
  const start = lines.findIndex((text) => /^params\s*:/.test(text))
  if (start === -1) return []
  const found: { name: string; type: string }[] = []
  for (let index = start + 1; index < lines.length; index += 1) {
    const text = lines[index] ?? ''
    const line = readLine(text)
    if (isSkipped(text)) continue
    if (line.col === 0) break // 次の欄
    if (line.dash === null) continue
    const fields = fieldsIn(lines, index)
    // `- { name: memo, type: text }` と 1 行に書いたもの
    const inline = (key: string): string | undefined => new RegExp(`[{,]\\s*${key}:\\s*([^,}]+)`).exec(text)?.[1]
    const name = unquote(fields.get('name') ?? inline('name') ?? '')
    if (name !== '') found.push({ name, type: unquote(fields.get('type') ?? inline('type') ?? 'string') })
  }
  return found
}
const unquote = (text: string): string => text.trim().replace(/^(["'])(.*)\1$/, '$2')

// ---- 候補 ----------------------------------------------------------------------

/** 打った文字を含むもの。頭から合うものを先に */
function narrow(candidates: Candidate[], query: string): Candidate[] {
  const wanted = query.normalize('NFC').toLowerCase()
  const at = ({ label }: Candidate): number => label.normalize('NFC').toLowerCase().indexOf(wanted)
  return candidates.filter((item) => at(item) !== -1).sort((a, b) => Number(at(a) > 0) - Number(at(b) > 0))
}

const SCAFFOLD: Readonly<Record<string, string>> = { set: 'set:\n  ${}: ${}', prompt: 'prompt: |\n  ${}' }
const indent = (text: string, width: number): string => text.replaceAll('\n', `\n${' '.repeat(width)}`)

function kinds(used: ReadonlySet<string>, width: number): Candidate[] {
  return STEP_KINDS.map((kind) => {
    const rest = [...fieldsOf(kind).must, ...(kind === 'prop-set' && !used.has('unset') ? ['set'] : [])].filter((name) => !used.has(name))
    return {
      label: kind, detail: LABELS[kind], snippet: true, again: true,
      insert: indent([kind, ...rest.map((name) => SCAFFOLD[name] ?? `${name}: "\${}"`)].join('\n'), width),
    }
  })
}

const BLOCKS: Readonly<Record<string, string>> = {
  params: 'params:\n  - name: ${}', steps: 'steps:\n  - kind: ', set: 'set:\n  ${}: ${}', vars: 'vars:\n  ${}: ${}',
  options: 'options: [${}]', unset: 'unset: [${}]',
}
/** 入れたあとに値の候補があるもの */
const CHOOSABLE = new Set(['kind', 'type', 'required', 'position', 'create', 'open', 'target', 'template', 'section', 'permissions', 'steps', 'when', 'when-not'])

function keys(fields: Readonly<Record<string, string>>, used: ReadonlySet<string>, width: number): Candidate[] {
  return Object.entries(fields).filter(([name]) => !used.has(name)).map(([name, detail]) => ({
    label: name, detail, insert: indent(BLOCKS[name] ?? `${name}: `, width),
    ...(BLOCKS[name]?.includes('${') === true ? { snippet: true as const } : {}), ...(CHOOSABLE.has(name) ? { again: true as const } : {}),
  }))
}

const plain = (items: readonly (readonly [label: string, detail?: string])[]): Candidate[] =>
  items.map(([label, detail]) => ({ label, insert: label, ...(detail === undefined ? {} : { detail }) }))

/** 文字の値。YAML として別の意味になるものは引用符で包む (`{{…}}` や `:` を含む名前) */
function texts(items: readonly (readonly [label: string, detail?: string])[], quote: string, tail: string): Candidate[] {
  return items.map(([label, detail]) => {
    const close = tail.startsWith(quote) ? '' : quote
    const insert = quote === '"' ? JSON.stringify(label).slice(1, -1) + close
      : quote === "'" ? label.replaceAll("'", "''") + close
        : stringify(label, { lineWidth: 0 }).trimEnd()
    return { label, insert, ...(detail === undefined ? {} : { detail }) }
  })
}

const DATES = [['date:YYYY-MM-DD', '今日の日付'], ['now:HH:mm', 'いまの時刻'], ['date:+1d:YYYY-MM-DD', '明日の日付']] as const
const SWITCH = [['true', 'する'], ['false', 'しない']] as const
const isDefinition = (path: string): boolean => path.startsWith('system/')
const withoutExtension = (path: string): string => path.replace(/\.md$/i, '')

async function stepValues(key: string, query: string, quote: string, tail: string, fields: ReadonlyMap<string, string>, params: { name: string; type: string }[], sources: Sources): Promise<{ from: number; candidates: Candidate[] } | null> {
  const references = params.map(({ name }) => [`{{${name}}}`, '聞いた値'] as const)
  switch (key) {
    case 'position': return { from: query.length, candidates: plain([['top', '本文の先頭'], ['bottom', '末尾'], ['section', 'section の見出しの下']]) }
    case 'create':
    case 'open': return { from: query.length, candidates: plain(SWITCH) }
    case 'target': {
      const notes = sources.notes.filter((path) => !isDefinition(path)).map((path) => [withoutExtension(path)] as const)
      const asked = params.filter(({ type }) => type === 'note').map(({ name }) => [`{{${name}}}`, '聞いたノート'] as const)
      return { from: query.length, candidates: texts([...asked, ...notes], quote, tail) }
    }
    case 'template': {
      const names = sources.notes.filter((path) => path.startsWith(`${TEMPLATE_DIR}/`)).map((path) => [withoutExtension(path.slice(TEMPLATE_DIR.length + 1))] as const)
      return { from: query.length, candidates: texts([...names.filter(([name]) => name !== 'journal'), ...references], quote, tail) }
    }
    case 'section': {
      const target = unquote(fields.get('target') ?? '')
      const headings = await sources.headings(fields.get('kind') === 'journal-append' ? null : target).catch(() => [])
      return { from: query.length, candidates: texts([...headings.map((name) => [name] as const), ...references], quote, tail) }
    }
    case 'date': return { from: query.length, candidates: texts([['{{date:YYYY-MM-DD}}', '今日'], ['{{date:+1d:YYYY-MM-DD}}', '明日'], ...params.filter(({ type }) => type === 'date').map(({ name }) => [`{{${name}}}`, '聞いた日付'] as const)], quote, tail) }
    case 'when':
    case 'when-not': return { from: query.length, candidates: texts(references, quote, tail) }
    case 'permissions': {
      // `[read, no` のように並べて書いているところ
      const last = /^\[(?:.*,)?\s*([\w-]*)$/.exec(query)?.[1]
      if (last === undefined) return { from: query.length, candidates: plain(PRESETS.map(({ id, label }) => [id, label] as const)) }
      const written = new Set(query.slice(1).split(',').slice(0, -1).map((name) => name.trim()))
      return { from: last.length, candidates: plain(CAPABILITIES.filter(({ id }) => !written.has(id)).map(({ id, label }) => [id, label] as const)) }
    }
    default: return null
  }
}

/** `explicit` = 人が候補を呼び出した (Ctrl+Space)。何も打っていない行では、そのときだけ欄の名前を出す */
export async function candidatesAt(source: string, pos: number, sources: Sources, explicit = false): Promise<Found | null> {
  const start = source.lastIndexOf('\n', pos - 1) + 1
  const head = source.slice(start, pos)
  const tail = source.slice(pos).split('\n', 1)[0] ?? ''
  if (/^\s*#/.test(head)) return null
  const lines = source.split('\n')
  const at = source.slice(0, start).split('\n').length - 1
  const place = placeOf(lines, at)

  const value = /^( *(?:- +)*)([\w-]+):\s+(["']?)(.*)$/.exec(head)
  // 引用符なしで `{{` から始まる値は、まるごと引用符で包んで入れる
  const bare = place !== null && value?.[3] === '' && value[4]?.startsWith('{{') === true
  const token = /\{\{([^{}]*)$/.exec(head)?.[1]
  if (token !== undefined) {
    // 選択肢のクエリに使えるのは、上に書いた値だけ
    const params = paramsIn(place?.path.startsWith('params') === true ? lines.slice(0, place.item ?? at) : lines)
    const close = tail.startsWith('}}') ? '' : '}}'
    const wrap = bare && close !== ''
    const found = narrow([...params.map(({ name }) => [name, '聞いた値'] as const), ...DATES]
      .map(([label, detail]) => ({ label, detail, insert: wrap ? `"{{${label}}}"` : `${label}${close}` })), token)
    return found.length === 0 ? null : { from: pos - token.length - (wrap ? 2 : 0), candidates: found }
  }
  if (place === null) return null

  const inStep = place.path === 'steps.[]'
  const inParam = place.path === 'params.[]'
  const fields = place.item === null ? new Map<string, string>() : fieldsIn(lines, place.item)
  const col = readLine(head).col
  /** 差し込んだ 2 行目からの字下げ。行の頭の空白は、差し込む側が足す */
  const width = col - (/^ */.exec(head)?.[0].length ?? 0)

  if (value !== null) {
    const [, , key = '', quote = '', query = ''] = value
    if (quote !== '' && query.includes(quote)) return null // もう閉じている
    let result: { from: number; candidates: Candidate[] } | null = null
    if (inStep && key === 'kind') result = { from: query.length, candidates: kinds(new Set(fields.keys()), width) }
    else if (inStep) result = await stepValues(key, query, quote, tail, fields, paramsIn(lines), sources)
    else if (inParam && key === 'type') result = { from: query.length, candidates: plain(Object.entries(PARAM_LABELS)) }
    else if (inParam && key === 'required') result = { from: query.length, candidates: plain(SWITCH) }
    if (result === null) return null
    const typed = query.slice(query.length - result.from)
    const found = narrow(result.candidates, typed)
    // 打ち終わっているものを、もう一度すすめない
    if (found.length === 0 || (!explicit && found.length === 1 && found[0]?.label === typed)) return null
    return { from: pos - result.from, candidates: found }
  }

  const key = /^ *(?:- +)*([\w-]*)$/.exec(head)?.[1]
  if (key === undefined || (key === '' && !explicit) || tail.trim() !== '') return null
  const used = new Set(fields.keys())
  let options: Candidate[] = []
  if (inStep) {
    const kind = STEP_KINDS.find((item) => item === unquote(fields.get('kind') ?? ''))
    const names = kind === undefined ? ['kind'] : [...fieldsOf(kind).must, ...fieldsOf(kind).may]
    options = keys(Object.fromEntries(names.map((name) => [name, STEP_FIELDS[name] ?? ''])), used, width)
  } else if (inParam) options = keys(PARAM_FIELDS, used, width)
  else if (place.path === '' && col === 0) {
    options = keys(TOP_FIELDS, new Set(lines.flatMap((text) => { const line = readLine(text); return line.col === 0 && line.key !== null ? [line.key] : [] })), 0)
  }
  const found = narrow(options, key)
  return found.length === 0 ? null : { from: pos - key.length, candidates: found }
}

// ---- 読めるが効かないところ ---------------------------------------------------------

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** 書いてあるのに使われない欄 (打ち間違いなど)。定義としては読めるので、知らせるだけ */
export function unusedFields(source: string): string[] {
  let raw: unknown
  try { raw = parseYaml(source) } catch { return [] }
  if (!isRecord(raw)) return []
  const extra = (value: unknown, known: readonly string[], at: string): string[] =>
    (isRecord(value) ? Object.keys(value).filter((name) => !known.includes(name)).map((name) => `${at}${name}`) : [])
  const each = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
  return [
    ...extra(raw, Object.keys(TOP_FIELDS), ''),
    ...each(raw['params']).flatMap((item, index) => extra(item, Object.keys(PARAM_FIELDS), `params の ${String(index + 1)} 番目の `)),
    ...each(raw['steps']).flatMap((item, index) => {
      const kind = STEP_KINDS.find((name) => isRecord(item) && name === item['kind'])
      return kind === undefined ? [] : extra(item, ['kind', ...fieldsOf(kind).must, ...fieldsOf(kind).may], `steps の ${String(index + 1)} 番目の `)
    }),
  ]
}

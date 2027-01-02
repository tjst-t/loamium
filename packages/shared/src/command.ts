import { parse as parseYaml } from 'yaml'
import { parseGrants, type Capability } from './capability'
import { isRecord, missingFields, readField, textOf, type FieldSpec } from './field'
import { formatJournalDate, resolveJournalDate } from './journal'
import { requiredNames, resolveTarget, resolveTemplate, type TemplateScope } from './template'

/**
 * スマートコマンド (task #26 / ADR-0021・0022・0024)。
 *
 * 正本は `system/commands/<id>.yaml`。聞く値 (`params`) と、上から順に行う手順 (`steps`) だけを
 * 宣言し、繰り返しや式は持たない。条件は `when` / `when-not` だけ。
 * ここは読み取りと値の差し込みだけで、ファイルには触らない。
 */
export const COMMAND_DIR = 'system/commands'

export type CommandParamType = 'string' | 'text' | 'date' | 'select' | 'note' | 'boolean' | 'number'

export interface CommandParam extends FieldSpec {
  type: CommandParamType
}

export type PropertyInput = string | number | boolean | string[]

type Action =
  | { kind: 'journal-append'; content: string; date?: string; section?: string; top: boolean; open: boolean }
  | { kind: 'note-append'; target: string; content: string; section?: string; top: boolean; create: boolean; open: boolean }
  | { kind: 'note-create'; target: string; content: string; open: boolean }
  | { kind: 'template-instantiate'; template: string; vars: Record<string, string>; open: boolean }
  | { kind: 'prop-set'; target: string; set: Record<string, PropertyInput>; unset: string[] }
  | { kind: 'note-patch'; target: string; old: string; new: string }
  | {
    kind: 'agent-run'; prompt: string
    /** AI に許す操作。**書かなければ読み取りだけ** (エージェントの既定の権限は引き継がない) */
    permissions: Capability[]
    /** モデルを呼ぶ回数の上限 */
    maxTurns: number
    timeoutSec: number
  }

export type CommandAction = Action
export type CommandStepKind = Action['kind']
export interface CommandStep {
  action: Action
  /** 空・`false`・`0` でなければ行う */
  when?: string
  /** 空・`false`・`0` なら行う */
  whenNot?: string
}

export interface Command {
  id: string
  name: string
  description?: string
  params: CommandParam[]
  steps: CommandStep[]
}

/** 定義が読めない。どこがおかしいかを `message` で伝える */
export class CommandError extends Error {
  override readonly name = 'CommandError'
}

// ---- 定義を読む ------------------------------------------------------------------

const PARAM_TYPES: readonly CommandParamType[] = ['string', 'text', 'date', 'select', 'note', 'boolean', 'number']

function toParam(raw: unknown, at: string): CommandParam {
  const field = readField(raw)
  if (field === null || !isRecord(raw)) throw new CommandError(`${at}に name がありません`)
  const type = raw['type'] === undefined ? 'string' : PARAM_TYPES.find((item) => item === raw['type'])
  if (type === undefined) throw new CommandError(`${at} (${field.name}) の type が違います: ${String(raw['type'])}`)
  if (type === 'select' && field.options === undefined && field.optionsQuery === undefined) {
    throw new CommandError(`${at} (${field.name}) は select なので、options か optionsQuery が要ります`)
  }
  // 付けないことも答えなので、チェックボックスに「必須」は無い
  return { ...field, type, required: field.required && type !== 'boolean' }
}

/** 手順 1 つの欄を読む */
class StepReader {
  constructor(private readonly raw: Record<string, unknown>, private readonly at: string) {}

  optional(key: string): string | undefined {
    const value = this.raw[key]
    if (value === undefined || value === null) return undefined
    const text = textOf(value)
    if (text === undefined) throw new CommandError(`${this.at}の ${key} は文字で書いてください`)
    return text
  }

  text(key: string): string {
    const text = this.optional(key)
    if (text === undefined) throw new CommandError(`${this.at}に ${key} がありません`)
    return text
  }

  filled(key: string): string {
    const text = this.text(key)
    if (text.trim() === '') throw new CommandError(`${this.at}の ${key} が空です`)
    return text
  }

  /** 整数。書かなければ `initial` */
  count(key: string, initial: number, min: number, max: number): number {
    const value = this.raw[key] ?? initial
    if (typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max) return value
    throw new CommandError(`${this.at}の ${key} は ${String(min)}〜${String(max)} の整数で書いてください`)
  }

  grants(key: string): Capability[] {
    const grants = parseGrants(this.raw[key] ?? undefined)
    if (grants === null) throw new CommandError(`${this.at}の ${key} は read-only / notes-rw / full か、権限の名前の一覧で書いてください`)
    return grants
  }

  flag(key: string): boolean {
    return this.raw[key] === true
  }

  record<T>(key: string, read: (value: unknown) => T | undefined): Record<string, T> {
    const value = this.raw[key]
    if (value === undefined || value === null) return {}
    if (!isRecord(value)) throw new CommandError(`${this.at}の ${key} は「名前: 値」の形で書いてください`)
    return Object.fromEntries(Object.entries(value).map(([name, item]) => {
      const found = read(item)
      if (found === undefined) throw new CommandError(`${this.at}の ${key}.${name} の値を読めません`)
      return [name, found]
    }))
  }

  names(key: string): string[] {
    const value = this.raw[key]
    if (value === undefined || value === null) return []
    const names = Array.isArray(value) ? value.map(textOf) : [undefined]
    if (names.includes(undefined)) throw new CommandError(`${this.at}の ${key} は名前の一覧で書いてください`)
    return names.filter((name) => name !== undefined)
  }

  /** 差し込む場所。`position` を書かなければ、見出しがあればその節、無ければ末尾 */
  position(): { section?: string; top: boolean } {
    const position = this.optional('position')
    const section = this.optional('section')
    if (position !== undefined && !['top', 'bottom', 'section'].includes(position)) {
      throw new CommandError(`${this.at}の position は top / bottom / section のどれかです: ${position}`)
    }
    if (position === 'section' && section === undefined) throw new CommandError(`${this.at}に section がありません`)
    const inSection = section !== undefined && (position === undefined || position === 'section')
    return { top: position === 'top', ...(inSection ? { section } : {}) }
  }
}

const propertyOf = (value: unknown): PropertyInput | undefined => {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value
  if (!Array.isArray(value)) return undefined
  const items = value.map(textOf)
  return items.includes(undefined) ? undefined : items.filter((item) => item !== undefined)
}

function toAction(kind: unknown, read: StepReader, at: string): Action {
  const open = read.flag('open')
  switch (kind) {
    case 'journal-append': {
      const date = read.optional('date')
      return { kind, content: read.text('content'), ...read.position(), open, ...(date === undefined ? {} : { date }) }
    }
    case 'note-append':
      return { kind, target: read.filled('target'), content: read.text('content'), ...read.position(), create: read.flag('create'), open }
    case 'note-create': return { kind, target: read.filled('target'), content: read.text('content'), open }
    case 'template-instantiate': return { kind, template: read.filled('template'), vars: read.record('vars', textOf), open }
    case 'prop-set': return { kind, target: read.filled('target'), set: read.record('set', propertyOf), unset: read.names('unset') }
    case 'note-patch': return { kind, target: read.filled('target'), old: read.filled('old'), new: read.text('new') }
    case 'agent-run':
      return {
        kind, prompt: read.filled('prompt'), permissions: read.grants('permissions'),
        maxTurns: read.count('maxTurns', 20, 1, 50), timeoutSec: read.count('timeoutSec', 120, 10, 600),
      }
    case undefined:
    case null: throw new CommandError(`${at}に kind がありません`)
    default: throw new CommandError(`${at}の kind が違います: ${String(kind)}`)
  }
}

function toStep(raw: unknown, at: string): CommandStep {
  if (!isRecord(raw)) throw new CommandError(`${at}を読めません`)
  const read = new StepReader(raw, at)
  const when = read.optional('when')
  const whenNot = read.optional('when-not')
  return {
    action: toAction(raw['kind'], read, at),
    ...(when === undefined ? {} : { when }), ...(whenNot === undefined ? {} : { whenNot }),
  }
}

/** 手順の中の、値を差し込む文字を全部 */
function textsOf(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap(textsOf)
  return isRecord(value) ? Object.values(value).flatMap(textsOf) : []
}

const listOf = (raw: unknown, key: string): unknown[] => {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) throw new CommandError(`${key} は一覧で書いてください`)
  return raw
}

/**
 * 定義のファイルを読む。手順で使っているのに `params` に無い名前は、必須の文字入力として足す
 * (`{{…}}` のままノートに書き込まないため)。
 */
export function parseCommand(id: string, content: string): Command {
  let raw: unknown
  try {
    raw = parseYaml(content)
  } catch (error: unknown) {
    throw new CommandError(`YAML として読めません: ${error instanceof Error ? error.message.split('\n')[0] ?? '' : ''}`)
  }
  if (!isRecord(raw)) throw new CommandError('中身がありません')
  const params = listOf(raw['params'], 'params').map((item, index) => toParam(item, `params の ${String(index + 1)} 番目`))
  const steps = listOf(raw['steps'], 'steps').map((item, index) => toStep(item, `steps の ${String(index + 1)} 番目`))
  if (steps.length === 0) throw new CommandError('steps がありません')

  const known = new Set(params.map((item) => item.name))
  if (known.size < params.length) throw new CommandError('params に同じ name が 2 つあります')
  const extra = [...new Set(steps.flatMap(({ action }) => textsOf(action).flatMap(requiredNames)))].filter((name) => !known.has(name))
  const name = textOf(raw['name'])?.trim() ?? ''
  const description = textOf(raw['description'])
  return {
    id,
    name: name === '' ? id : name,
    ...(description === undefined ? {} : { description }),
    params: [...params, ...extra.map((item): CommandParam => ({ name: item, type: 'string', required: true }))],
    steps,
  }
}

// ---- 値を差し込む ----------------------------------------------------------------

/** 渡された値と既定値を合わせる。空と渡されたものは、既定値に戻さない (チェックを外せなくなる) */
export function commandValues(
  params: readonly CommandParam[], given: Readonly<Record<string, string>>, now: Date,
): Record<string, string> {
  return Object.fromEntries(params.map((item) => {
    const initial = item.default !== undefined ? resolveTemplate(item.default, { date: now, now }).text
      // 任意の日付は、入れないことにも意味がある (期限など)
      : item.type === 'date' && item.required ? formatJournalDate(now) : ''
    return [item.name, Object.hasOwn(given, item.name) ? given[item.name] ?? '' : initial]
  }))
}

/** 実行できない値と、その理由。`optionsQuery` の候補はここでは見ない */
export function invalidParams(
  params: readonly CommandParam[], values: Readonly<Record<string, string>>,
): { name: string; message: string }[] {
  const missing = missingFields(params, values)
  return params.flatMap((item) => {
    const label = item.label ?? item.name
    const value = (values[item.name] ?? '').trim()
    if (missing.includes(item.name)) return [{ name: item.name, message: `${label}を入れてください` }]
    if (value === '') return []
    if (item.type === 'number' && !Number.isFinite(Number(value))) {
      return [{ name: item.name, message: `${label}は数で入れてください: ${value}` }]
    }
    if (item.type === 'select' && item.optionsQuery === undefined && item.options?.includes(value) === false) {
      return [{ name: item.name, message: `${label}の選択肢にありません: ${value}` }]
    }
    return []
  })
}

/** `when` の判定。空・`false`・`0` は偽 */
export const isTruthy = (value: string): boolean => !['', 'false', '0'].includes(value.trim())

/**
 * 値を差し込んで、行うことを全部決める。条件に合わない手順は null。
 *
 * **書き込みを始める前に最後の手順まで決める。** 書き込む先や日付がおかしいと、
 * 何も書かないうちに VaultPathError / JournalDateError になる。
 */
export function planCommand(command: Command, values: Readonly<Record<string, string>>, now: Date): (Action | null)[] {
  const scope: TemplateScope = { vars: values, date: now, now }
  const fill = (text: string): string => resolveTemplate(text, scope).text
  const notes = command.params.filter((item) => item.type === 'note').map((item) => item.name)
  const target = (pattern: string): string => resolveTarget(pattern, scope, notes)
  const condition = (text: string): boolean => {
    const { text: value, unresolved } = resolveTemplate(text, scope)
    return unresolved.length === 0 && isTruthy(value)
  }
  const sectionOf = (section: string | undefined): { section?: string } => {
    const name = section === undefined ? '' : fill(section)
    return name.trim() === '' ? {} : { section: name }
  }

  /** 値が `{{名前}}` だけなら、数やチェックボックスは文字にせず、その型で書く */
  const property = (value: PropertyInput): PropertyInput => {
    if (Array.isArray(value)) return value.map(fill)
    if (typeof value !== 'string') return value
    const only = /^\{\{([^{}|]+)\}\}$/.exec(value.trim())?.[1]?.trim()
    const param = command.params.find((item) => item.name === only)
    const filled = fill(value)
    if (param?.type === 'boolean') return isTruthy(filled)
    return param?.type === 'number' && filled.trim() !== '' ? Number(filled) : filled
  }

  return command.steps.map(({ action, when, whenNot }) => {
    if (when !== undefined && !condition(when)) return null
    if (whenNot !== undefined && condition(whenNot)) return null
    switch (action.kind) {
      case 'journal-append': {
        const { section, date, ...rest } = action
        return { ...rest, content: fill(action.content), ...sectionOf(section), date: resolveJournalDate(date === undefined ? undefined : fill(date), now) }
      }
      case 'note-append': {
        const { section, ...rest } = action
        return { ...rest, target: target(action.target), content: fill(action.content), ...sectionOf(section) }
      }
      case 'note-create': return { ...action, target: target(action.target), content: fill(action.content) }
      case 'template-instantiate':
        return { ...action, template: fill(action.template), vars: Object.fromEntries(Object.entries(action.vars).map(([key, value]) => [key, fill(value)])) }
      case 'prop-set':
        return { ...action, target: target(action.target), set: Object.fromEntries(Object.entries(action.set).map(([key, value]) => [key, property(value)])) }
      case 'note-patch': return { ...action, target: target(action.target), old: fill(action.old), new: fill(action.new) }
      case 'agent-run': return { ...action, prompt: fill(action.prompt) }
    }
  })
}

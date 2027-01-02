import {
  applyPropertyEdit, COMMAND_DIR, commandValues, invalidParams, parseCommand, planCommand, CommandError,
  type Command, type CommandAction, type PropertyInput,
} from '@loamium/shared'
import { isAgent } from '@loamium/server/src/agent-scope'
import { InputError, ModeError, VaultNotFoundError } from '@loamium/server/src/errors'
import { checkOptions, optionsOf } from '@loamium/server/src/field-options'
import type { Context } from 'cordis'
import { readConfig } from '../agent/store'
import { runTask } from '../agent/task'
import { appendJournal } from '../journal/journal'
import { appendToNote, patchNote } from '../notes/edit'
import { instantiate } from '../templates/create'
import type { CommandSummary, RunResponse, StepResult } from './contract'

/**
 * スマートコマンドの実行 (task #26)。定義の読み取りと値の差し込みは shared の `command.ts` にあり、
 * ここは決まった手順を、ほかの機能と同じ入口で上から行うだけ。独自の書き込みは持たない。
 */

export async function filesOf(ctx: Context): Promise<{ id: string; path: string }[]> {
  const found = new Map<string, string>()
  for (const { path } of await ctx.vault.listFiles()) {
    if (!path.startsWith(`${COMMAND_DIR}/`) || !/\.ya?ml$/i.test(path)) continue
    const id = path.slice(COMMAND_DIR.length + 1).replace(/\.ya?ml$/i, '').normalize('NFC')
    // 同じ名前なら .yaml を使う
    if (!found.has(id) || /\.yaml$/i.test(path)) found.set(id, path)
  }
  return [...found].map(([id, path]) => ({ id, path }))
}

const usesAgent = (command: Command): boolean => command.steps.some(({ action }) => action.kind === 'agent-run')

/** 足すだけの手順。AI に任せる手順は何を変えるか決まっていないので入れない (ADR-0028) */
const ADDS: readonly CommandAction['kind'][] = ['journal-append', 'note-append', 'note-create', 'template-instantiate']

/** サーバーのモードで実行できない理由。**途中まで書いて止まらないように、始める前に全部の手順を見る** */
function modeProblemOf(ctx: Context, command: Command): string | undefined {
  const { mode } = ctx.vault.config
  if (mode === 'full') return undefined
  if (mode === 'read-only') return 'サーバーが読み取り専用 (LOAMIUM_MODE=read-only) なので実行できません'
  const blocked = command.steps.find(({ action }) => !ADDS.includes(action.kind))
  return blocked === undefined ? undefined : `サーバーが追記のみ (LOAMIUM_MODE=append-only) なので、${blocked.action.kind} の手順があるコマンドは実行できません`
}

/** 定義は正しいのに、いまは実行できない理由 */
async function problemOf(ctx: Context, command: Command): Promise<string | undefined> {
  const blocked = modeProblemOf(ctx, command)
  if (blocked !== undefined) return blocked
  if (!usesAgent(command)) return undefined
  // 手順に書いた権限は人が実行するためのもの。エージェントが呼ぶと自分より強い権限で動かせて、入れ子にもなる
  if (isAgent()) return 'AI に任せる手順 (agent-run) があるので、エージェントからは実行できません。人に実行してもらってください'
  if (!ctx.tools.features().includes('agent')) return 'エージェントの機能が無効です'
  const { ready, problem } = await readConfig(ctx)
  return ready ? undefined : problem ?? 'エージェントの接続先が設定されていません (右のパネルの Agent で設定できます)'
}

/** 壊れているものも、理由をつけて出す (黙って消えると、直し方が分からない) */
export async function list(ctx: Context): Promise<CommandSummary[]> {
  const commands = await Promise.all((await filesOf(ctx)).map(async ({ id, path }): Promise<CommandSummary | null> => {
    let content: string
    try {
      content = await ctx.vault.read(path)
    } catch {
      return null // 走査中に消えた
    }
    try {
      const command = parseCommand(id, content)
      const { name, description, params } = command
      const problem = await problemOf(ctx, command)
      return { id, name, path, params, ...(usesAgent(command) ? { agent: true } : {}), ...(description === undefined ? {} : { description }), ...(problem === undefined ? {} : { problem }) }
    } catch (error: unknown) {
      if (!(error instanceof CommandError)) throw error
      return { id, name: id, path, params: [], problem: error.message }
    }
  }))
  // 実行できないものは後ろ
  const order = (item: CommandSummary): number => (item.problem === undefined ? 0 : 1)
  return commands.filter((item) => item !== null).sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name, 'ja'))
}

async function load(ctx: Context, id: string): Promise<Command> {
  const file = (await filesOf(ctx)).find((item) => item.id === id.normalize('NFC'))
  if (file === undefined) throw new VaultNotFoundError(`スマートコマンドが見つかりません: ${id}`)
  try {
    return parseCommand(file.id, await ctx.vault.read(file.path))
  } catch (error: unknown) {
    if (error instanceof CommandError) throw new InputError('invalid_command', `${file.path}: ${error.message}`)
    throw error
  }
}

export async function options(
  ctx: Context, id: string, param: string, given: Readonly<Record<string, string>>,
): Promise<{ options: string[]; truncated: boolean }> {
  const { params } = await load(ctx, id)
  const now = new Date()
  return optionsOf(ctx, params, param, { vars: commandValues(params, given, now), date: now, now })
}

/** 今あるノート。パスで無ければ、名前 (`optionsQuery` の候補など) が 1 つに決まるときだけ受ける */
function existing(ctx: Context, target: string): string {
  const paths = ctx.noteIndex.paths()
  if (paths.includes(target) || target.includes('/')) return target
  const found = paths.filter((path) => path.endsWith(`/${target}`) || path.endsWith(`/${target.replace(/\.md$/, '')}/index.md`))
  return found.length === 1 && found[0] !== undefined ? found[0] : target
}

const propertyValue = (key: string, value: PropertyInput): NonNullable<Parameters<typeof applyPropertyEdit>[1]['value']> => {
  if (key === 'tags' || key === 'tag') return { type: 'tags', value: Array.isArray(value) ? value : String(value) }
  if (Array.isArray(value)) return { type: 'list', value }
  return { type: typeof value === 'number' ? 'number' : typeof value === 'boolean' ? 'boolean' : 'text', value }
}

async function act(ctx: Context, action: CommandAction, signal: AbortSignal): Promise<{ path?: string; message?: string }> {
  const position = 'section' in action && action.section !== undefined ? { section: action.section }
    : 'top' in action && action.top ? { at: 'top' as const } : {}
  switch (action.kind) {
    case 'journal-append': return appendJournal(ctx, action.content, action.date, position)
    case 'note-append': {
      const path = action.create ? action.target : existing(ctx, action.target)
      return { path: await appendToNote(ctx, path, action.content, position, { create: action.create }) }
    }
    case 'note-create': return { path: await ctx.vault.createNumbered(action.target, action.content) }
    case 'template-instantiate': return instantiate(ctx, action.template, { vars: action.vars })
    case 'prop-set': {
      // 1 回で書く。途中の形をほかの人に見せない
      const { path } = await ctx.vault.update(existing(ctx, action.target), (content) => {
        const filled = Object.entries(action.set)
          .reduce((text, [key, value]) => applyPropertyEdit(text, { key, value: propertyValue(key, value) }), content)
        return action.unset.reduce((text, key) => applyPropertyEdit(text, { key, remove: true }), filled)
      })
      return { path }
    }
    case 'note-patch': return { path: await patchNote(ctx, existing(ctx, action.target), action.old, action.new) }
    case 'agent-run': return runTask(ctx, action, signal)
  }
}

export interface Prepared {
  /** AI に任せる手順があり、分単位でかかることがある */
  slow: boolean
  /** 上から順に行い、失敗したらそこで止まる。終わった手順は元に戻さない。**投げない** */
  start: (signal?: AbortSignal) => Promise<RunResponse>
}

/** 何も書かないうちに、分かっていることを全部確かめる。**受けられないものはここで投げる** */
export async function prepare(ctx: Context, id: string, given: Readonly<Record<string, string>>): Promise<Prepared> {
  const command = await load(ctx, id)
  const blocked = modeProblemOf(ctx, command)
  if (blocked !== undefined) await ctx.vault.refuse('command_run', `${COMMAND_DIR}/${command.id}`, new ModeError(blocked))
  const problem = await problemOf(ctx, command)
  if (problem !== undefined) throw new InputError('unsupported_step', problem)
  const now = new Date()
  const values = commandValues(command.params, given, now)
  const invalid = invalidParams(command.params, values)
  if (invalid.length > 0) {
    throw new InputError('invalid_params', invalid.map((item) => item.message).join('。'), invalid.map((item) => item.name))
  }
  await checkOptions(ctx, command.params, { vars: values, date: now, now })
  const plan = planCommand(command, values, now)
  return {
    slow: plan.some((action) => action?.kind === 'agent-run'),
    start: (signal = new AbortController().signal) => perform(ctx, command, plan, signal),
  }
}

async function perform(ctx: Context, command: Command, plan: readonly (CommandAction | null)[], signal: AbortSignal): Promise<RunResponse> {
  const results: StepResult[] = []
  let open: string | undefined
  let stopped = false
  for (const [index, { action: { kind } }] of command.steps.entries()) {
    const action = plan[index] ?? null
    if (stopped) { results.push({ kind, status: 'waiting' }); continue }
    if (action === null) { results.push({ kind, status: 'skipped' }); continue }
    try {
      if (signal.aborted) throw new Error('中止しました')
      const { path, message } = await act(ctx, action, signal)
      results.push({ kind, status: 'done', ...(path === undefined ? {} : { path }), ...(message === undefined ? {} : { message }) })
      if ('open' in action && action.open) open = path
    } catch (error: unknown) {
      results.push({ kind, status: 'failed', message: error instanceof Error ? error.message : String(error) })
      stopped = true
    }
  }
  return { ok: !stopped, results, ...(open === undefined ? {} : { open }) }
}

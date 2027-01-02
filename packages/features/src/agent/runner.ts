import { Agent, type AgentEvent, type AgentTool as LoopTool, type StreamFn } from '@earendil-works/pi-agent-core'
import type { Api, AssistantMessage, Message, Model } from '@earendil-works/pi-ai'
import { streamSimple as anthropic } from '@earendil-works/pi-ai/api/anthropic-messages'
import { streamSimple as openai } from '@earendil-works/pi-ai/api/openai-completions'
import { normalizeVaultPath, resolveJournalDate, type Capability } from '@loamium/shared'
import { loadPrivacy } from '@loamium/server/src/agent-privacy'
import { InputError, VaultConflictError } from '@loamium/server/src/errors'
import type { AgentTool } from '@loamium/server/src/feature'
import type { Context } from 'cordis'
import type { ChatEvent, ChatMessage, JobResult, SendRequest, SessionDetail, ToolUse } from './contract'
import { systemPrompt, type PromptUse } from './prompt'
import { connectionOf, readSession, saveSession, type Connection, type Session } from './store'

/** 1 回の発言で、モデルを呼ぶ回数の上限。同じ道具を呼び続けるモデルを止める */
const MAX_TURNS = 50
/** 道具 1 回の結果で渡す長さの上限 (文字) */
const MAX_RESULT = 40_000
/** 会話に残す道具の結果の合計。超えたら古いものから省く (直近のものは残す) */
const MAX_RESULTS = 160_000
const OMITTED = '(長くなったので省きました。要るならもう一度読んでください)'

type Emit = (event: ChatEvent) => void

function modelOf(connection: Connection): Model<Api> {
  return {
    id: connection.model,
    name: connection.model,
    api: connection.api === 'anthropic' ? 'anthropic-messages' : 'openai-completions',
    provider: 'loamium',
    baseUrl: connection.baseUrl.replace(/\/+$/, ''),
    reasoning: false,
    input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 8192,
  }
}

const isApi = <T extends Api>(model: Model<Api>, api: T): model is Model<T> => model.api === api

/** 使う 2 つだけを静的に取り込む (動的な読み込みは `bun --compile` で壊れる) */
const stream: StreamFn = (model, context, options) => {
  if (isApi(model, 'anthropic-messages')) return anthropic(model, context, options)
  if (isApi(model, 'openai-completions')) return openai(model, context, options)
  throw new Error(`使えない API です: ${model.api}`)
}

/** 何に対して呼んだかを 1 行で */
export function summaryOf(args: unknown): string {
  if (typeof args !== 'object' || args === null) return ''
  const values = args as Record<string, unknown>
  const first = ['path', 'from', 'url', 'query', 'target', 'tag', 'id', 'topic', 'name', 'date', 'text']
    .map((key) => values[key]).find((value) => typeof value === 'string' && value !== '')
  const text = typeof first === 'string' ? first : Object.keys(values).length === 0 ? '' : JSON.stringify(values)
  return text.replace(/\s+/g, ' ').slice(0, 100)
}

/** Loamium のツールを、対話のループが読む形にする。**実行は必ず `ctx.tools.invoke`** (権限と監査がそこにある) */
function loopTool(ctx: Context, tool: AgentTool, granted: readonly Capability[]): LoopTool {
  const parameters = Object.entries(tool.parameters ?? {})
  return {
    name: tool.name,
    label: tool.name,
    description: tool.description,
    parameters: {
      type: 'object',
      properties: Object.fromEntries(parameters.map(([name, { type, description }]) => [name, { type, description }])),
      required: parameters.filter(([, spec]) => spec.required === true).map(([name]) => name),
    },
    execute: async (_id, args) => {
      const result = await ctx.tools.invoke(tool.name, args as Record<string, unknown>, granted)
      const text = JSON.stringify(result) ?? ''
      const shown = text.length > MAX_RESULT ? `${text.slice(0, MAX_RESULT)}\n(長いので、ここで切りました。全体は ${String(text.length)} 文字)` : text
      return { content: [{ type: 'text', text: shown }], details: null }
    },
  }
}

const textIn = (content: Message['content']): string => (typeof content === 'string'
  ? content : content.map((part) => (part.type === 'text' ? part.text : '')).join(''))

/** 人に見せる失敗の理由。見せていない道具を呼ぶと、SDK は英語で「無い」とだけ返す */
const failureOf = (text: string): string => (/^Tool \S+ not found$/.test(text) ? '権限が無いか、存在しないツールです' : text)

/** 接続先のエラーに、どこを直せばよいかを添える。元の文は残す */
export function errorOf(message: string | undefined): string {
  if (message === undefined || message === '') return '応答を受け取れませんでした'
  const status = /^(\d{3})\b/.exec(message)?.[1]
  const hint = /connection error|fetch failed|unable to connect|ECONNREFUSED/i.test(message) ? '接続先につながりません。URL と、LLM のサーバーが動いているかを確かめてください'
    : status === '401' || status === '403' ? '接続先に断られました。API キーを確かめてください'
      : status === '404' ? '接続先に見つかりません。URL とモデルの名前を確かめてください'
        : status === '429' ? '接続先の利用の上限に達しています。しばらく待ってから送り直してください' : null
  return hint === null ? message : `${hint} (${message})`
}

/** 古い道具の結果を省く。会話そのものは消さない */
export function trimResults<T extends { role: string }>(messages: readonly T[]): T[] {
  let total = 0
  return messages.toReversed().map((message) => {
    if (message.role !== 'toolResult') return message
    const result = message as unknown as Extract<Message, { role: 'toolResult' }>
    total += textIn(result.content).length
    return total <= MAX_RESULTS ? message : { ...message, content: [{ type: 'text', text: OMITTED }] }
  }).reverse()
}

/** 本人が書いた文だけを取り出す (先頭に足した「いま開いているノート」は見せない) */
function userText(message: Extract<Message, { role: 'user' }>): string {
  if (typeof message.content === 'string') return message.content
  const last = message.content.at(-1)
  return last?.type === 'text' ? last.text : ''
}

function assistantView(message: AssistantMessage, results: ReadonlyMap<string, Message>, running: boolean): ChatMessage {
  const pick = (type: 'text' | 'thinking'): string => message.content
    .map((part) => (part.type !== type ? '' : part.type === 'text' ? part.text : part.type === 'thinking' ? part.thinking : '')).join('')
  const tools = message.content.flatMap((part): ToolUse[] => {
    if (part.type !== 'toolCall') return []
    const base = { id: part.id, name: part.name, summary: summaryOf(part.arguments) }
    const result = results.get(part.id)
    if (result?.role !== 'toolResult') return [{ ...base, status: running ? 'running' : 'stopped' }]
    return [result.isError ? { ...base, status: 'failed', message: failureOf(textIn(result.content)) } : { ...base, status: 'done' }]
  })
  const error = message.stopReason === 'error' ? errorOf(message.errorMessage)
    : message.stopReason === 'length' ? '長さの上限に達したので、途中で切れています' : undefined
  return {
    role: 'assistant', text: pick('text'), reasoning: pick('thinking'), tools,
    ...(error === undefined ? {} : { error }),
    ...(message.stopReason === 'aborted' ? { stopped: true } : {}),
  }
}

export function viewMessages(messages: readonly Message[], running: boolean): ChatMessage[] {
  const results = new Map(messages.flatMap((item) => (item.role === 'toolResult' ? [[item.toolCallId, item] as const] : [])))
  return messages.flatMap((item): ChatMessage[] => (item.role === 'user' ? [{ role: 'user', text: userText(item) }]
    : item.role === 'assistant' ? [assistantView(item, results, running)] : []))
}

/** 対話・定期実行 (`AgentRunner`) とスマートコマンド (`task.ts`) で同じものを使う */
export function createAgent(
  ctx: Context, connection: Connection, given: readonly Capability[], use: PromptUse, messages: Message[] = [],
): Agent {
  // サーバーのモードで使えないものは、道具としても見せない
  const granted = ctx.tools.effective(given)
  return new Agent({
    initialState: {
      systemPrompt: systemPrompt(granted, resolveJournalDate(undefined), use, ctx.vault.config.mode),
      model: modelOf(connection),
      tools: ctx.tools.list(granted).map((tool) => loopTool(ctx, tool, granted)),
      messages,
    },
    streamFn: stream,
    getApiKey: () => connection.apiKey,
    // 接続先に、使っているアプリの名前を知らせない
    identity: { attribution: null },
    // 同じノートへの書き込みの順番を、頼まれた順に保つ
    toolExecution: 'sequential',
    transformContext: (items) => Promise.resolve(trimResults(items)),
  })
}

/** 人が見ていない実行 (定期実行) の決まりごと。`note` は頼む文の前に添える */
interface Unattended { note: string; maxTurns: number }

/**
 * 会話を進める。
 *
 * - 発言のたびに、保存してある会話から組み立て直す。**権限・設定・道具は毎回いまのものになる**
 * - 画面が閉じても最後まで続け、発言が 1 つ終わるごとに保存する (戻ってきたら続きが見える)
 */
export class AgentRunner {
  /** 応答中の会話。`agent` は準備ができるまで無い */
  private readonly running = new Map<string, { agent?: Agent; done: Promise<void>; finish: () => void }>()

  constructor(private readonly ctx: Context) {}

  isRunning(id: string): boolean {
    return this.running.has(id)
  }

  detail(session: Session): SessionDetail {
    const running = this.isRunning(session.id)
    const { id, title, updatedAt, permissions, notice } = session
    return {
      id, title, updatedAt, permissions, running,
      messages: viewMessages(session.messages, running),
      ...(notice === undefined ? {} : { notice }),
    }
  }

  /** 中断して、止まり終わるのを待つ */
  async abort(id: string): Promise<void> {
    const current = this.running.get(id)
    current?.agent?.abort()
    await current?.done
  }

  async abortAll(): Promise<void> {
    await Promise.all([...this.running.keys()].map((id) => this.abort(id)))
  }

  /**
   * 発言を受け付ける。**受けられないものはここで投げる** (まだ応答を返し始めていないので、ふつうのエラーにできる)。
   * 返した関数を呼ぶと進み始める。
   */
  async accept(id: string, request: SendRequest, unattended?: Unattended): Promise<(emit: Emit) => Promise<void>> {
    if (this.running.has(id)) throw new VaultConflictError('まだ応答の途中です')
    let finish = (): void => {}
    const done = new Promise<void>((resolve) => { finish = resolve })
    const entry: { agent?: Agent; done: Promise<void>; finish: () => void } = {
      done, finish: () => { this.running.delete(id); finish() },
    }
    // 待っている間に 2 つ目が入らないよう、先に席を取る
    this.running.set(id, entry)
    try {
      const connection = await connectionOf(this.ctx)
      const session = await readSession(this.ctx, id)
      if (request.replaceFrom !== undefined) {
        const users = session.messages.flatMap((item, index) => (item.role === 'user' ? [index] : []))
        const cut = users[request.replaceFrom]
        if (cut === undefined) throw new InputError('invalid_index', '書き直す発言が見つかりません')
        session.messages = session.messages.slice(0, cut)
      }
      delete session.notice
      if (unattended === undefined) delete session.job
      if (session.messages.length === 0 && unattended === undefined) session.title = request.text.replace(/\s+/g, ' ').trim().slice(0, 60)
      const agent = createAgent(this.ctx, connection, session.permissions, unattended === undefined ? 'chat' : 'job', session.messages)
      entry.agent = agent
      const current = request.currentPath === undefined ? null : normalizeVaultPath(request.currentPath)
      // 見せない場所なら、名前も送らない
      const hidden = current !== null && (await loadPrivacy(this.ctx.vault.config.root))(current)
      const note = unattended !== undefined ? [{ type: 'text' as const, text: unattended.note }] : current === null ? [] : [{
        type: 'text' as const, text: `(いま開いているノート: ${hidden ? 'エージェントに見せない設定なので伝えられません' : current})\n\n`,
      }]
      return async (emit) => {
        try {
          await this.run(agent, session, [...note, { type: 'text', text: request.text }], emit, unattended?.maxTurns ?? MAX_TURNS)
        } catch (error: unknown) {
          this.ctx.logger('agent').error('%s', String(error))
          emit({ type: 'error', message: error instanceof Error ? error.message : String(error) })
        } finally {
          entry.finish()
          emit({ type: 'done' })
        }
      }
    } catch (error: unknown) {
      entry.finish()
      throw error
    }
  }

  /** 人が見ていない会話を最後まで進め、どう終わったかを返す (定期実行)。始められなければ投げる */
  async unattended(id: string, text: string, { timeoutSec, ...rules }: Unattended & { timeoutSec: number }): Promise<{ result: JobResult; error?: string }> {
    const start = await this.accept(id, { text }, rules)
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; void this.abort(id) }, timeoutSec * 1000)
    let failure: string | undefined
    try {
      await start((event) => { failure = event.type === 'error' ? event.message : event.type === 'assistant' ? undefined : failure })
    } finally {
      clearTimeout(timer)
    }
    if (timedOut) return { result: 'timeout', error: `${String(timeoutSec)} 秒たっても終わらないので止めました` }
    if (failure !== undefined) return { result: 'error', error: failure }
    const { notice, messages } = await readSession(this.ctx, id)
    if (notice !== undefined) return { result: 'aborted', error: notice }
    const last = messages.at(-1)
    if (last?.role !== 'assistant' || last.stopReason === 'aborted') return { result: 'aborted', error: '途中で止められました' }
    return last.stopReason === 'length' ? { result: 'error', error: '返事が長さの上限に達して、途中で切れました' } : { result: 'ok' }
  }

  private async run(
    agent: Agent, session: Session, content: { type: 'text'; text: string }[], emit: Emit, maxTurns: number,
  ): Promise<void> {
    let turns = 0
    agent.finishTurn = ({ message, toolResults }) => {
      turns += 1
      if (turns < maxTurns || toolResults.length === 0 || message.stopReason !== 'toolUse') return Promise.resolve(undefined)
      session.notice = `道具を使うのが ${String(maxTurns)} 回続いたので止めました。「続けて」と送ると再開します`
      return Promise.resolve({ action: 'end' as const })
    }
    const off = agent.subscribe(async (event) => {
      forward(event, emit)
      if (event.type !== 'message_end') return
      const { message } = event
      if (message.role !== 'user' && message.role !== 'assistant' && message.role !== 'toolResult') return
      session.messages.push(message)
      await saveSession(this.ctx, session)
    })
    try {
      await agent.prompt({ role: 'user', content, timestamp: Date.now() })
      if (session.notice !== undefined) await saveSession(this.ctx, session)
    } finally {
      off()
    }
  }
}

function forward(event: AgentEvent, emit: Emit): void {
  if (event.type === 'message_start' && event.message.role === 'assistant') emit({ type: 'assistant' })
  if (event.type === 'message_update') {
    const update = event.assistantMessageEvent
    if (update.type === 'text_delta') emit({ type: 'text', text: update.delta })
    if (update.type === 'thinking_delta') emit({ type: 'reasoning', text: update.delta })
  }
  if (event.type === 'message_end' && event.message.role === 'assistant' && event.message.stopReason === 'error') {
    emit({ type: 'error', message: errorOf(event.message.errorMessage) })
  }
  if (event.type === 'tool_execution_start') {
    emit({ type: 'tool', id: event.toolCallId, name: event.toolName, summary: summaryOf(event.args) })
  }
  if (event.type === 'tool_execution_end') {
    const message = event.isError ? failureOf(textIn((event.result as { content: Message['content'] }).content)) : undefined
    emit({ type: 'tool_end', id: event.toolCallId, ...(message === undefined ? {} : { message }) })
  }
}

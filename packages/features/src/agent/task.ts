import { resolveJournalDate, type Capability } from '@loamium/shared'
import type { Context } from 'cordis'
import { systemPrompt } from './prompt'
import { createAgent, errorOf } from './runner'
import { connectionOf } from './store'

export interface Task {
  prompt: string
  permissions: readonly Capability[]
  /** モデルを呼ぶ回数の上限 */
  maxTurns: number
  timeoutSec: number
}

const pathOf = (result: unknown): string | undefined => {
  if (typeof result !== 'object' || result === null || !('content' in result) || !Array.isArray(result.content)) return undefined
  const [part] = result.content as { text?: string }[]
  try {
    const value: unknown = JSON.parse(part?.text ?? '')
    return typeof value === 'object' && value !== null && 'path' in value && typeof value.path === 'string' ? value.path : undefined
  } catch {
    return undefined
  }
}

/**
 * 1 回だけ頼んで、終わるまで待つ (スマートコマンドの `agent-run`、ADR-0028)。会話としては残さない。
 *
 * 書き込む先はここでは決めない。エージェントが、対話と同じツール・同じ権限の確認を通して書く。
 * 最後までできなければ投げる (途中まで書いたものは戻さない)。
 */
export async function runTask(ctx: Context, task: Task, signal: AbortSignal): Promise<{ path?: string; message?: string }> {
  const connection = await connectionOf(ctx)
  signal.throwIfAborted()
  const agent = createAgent(ctx, connection, task.permissions, systemPrompt(task.permissions, resolveJournalDate(undefined), 'command'))

  let stopped: string | undefined
  const stop = (reason: string): void => { stopped ??= reason; agent.abort() }
  const cancel = (): void => { stop('中止しました') }
  signal.addEventListener('abort', cancel, { once: true })
  const timer = setTimeout(() => { stop(`${String(task.timeoutSec)} 秒たっても終わらないので止めました (timeoutSec で変えられます)`) }, task.timeoutSec * 1000)

  let turns = 0
  agent.finishTurn = ({ message, toolResults }) => {
    turns += 1
    if (turns < task.maxTurns || toolResults.length === 0 || message.stopReason !== 'toolUse') return Promise.resolve(undefined)
    stopped ??= `AI の手順が ${String(task.maxTurns)} 回に達したので止めました (maxTurns で変えられます)`
    return Promise.resolve({ action: 'end' as const })
  }

  /** 最後に書いた先。終わったあとに開けるようにする */
  let path: string | undefined
  let message: string | undefined
  let failure: string | undefined
  const off = agent.subscribe((event) => {
    if (event.type === 'tool_execution_end' && !event.isError && !['read', 'note_delete'].includes(ctx.tools.get(event.toolName)?.capability ?? 'read')) {
      path = pathOf(event.result) ?? path
    }
    if (event.type !== 'message_end' || event.message.role !== 'assistant') return
    const { content, stopReason, errorMessage } = event.message
    message = content.map((part) => (part.type === 'text' ? part.text : '')).join('').trim()
    failure = stopReason === 'error' ? errorOf(errorMessage) : stopReason === 'length' ? '返事が長さの上限に達して、途中で切れました' : undefined
  })
  try {
    await agent.prompt({ role: 'user', content: [{ type: 'text', text: task.prompt }], timestamp: Date.now() })
  } finally {
    off()
    clearTimeout(timer)
    signal.removeEventListener('abort', cancel)
  }
  const reason = stopped ?? failure
  if (reason !== undefined) throw new Error(path === undefined ? reason : `${reason}。${path} には書き込み済みです`)
  return { ...(path === undefined ? {} : { path }), ...(message === undefined || message === '' ? {} : { message }) }
}

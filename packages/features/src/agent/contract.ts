import type { Capability } from '@loamium/shared'

/** エージェントの REST 契約。**両側が import する**ので React も Node も含めない */

/** どちらの形の API に話しかけるか。同じ形を話すサーバー (ローカルの LLM など) ならどれでもよい */
export type AgentApi = 'openai' | 'anthropic'

/** 接続の設定。**API キーの中身は返さない** */
export interface AgentConfigView {
  /** 話しかけられる状態か。false なら `problem` に理由が入る (まだ設定していないときは無い) */
  ready: boolean
  problem?: string
  api: AgentApi
  baseUrl: string
  model: string
  hasKey: boolean
  /** 新しい会話に付ける権限 */
  permissions: Capability[]
  /** Web の検索先。空なら組み込みのもの */
  searchUrl: string
  hasSearchKey: boolean
}

/** 渡した欄だけ変える */
export interface AgentConfigRequest {
  api?: AgentApi
  baseUrl?: string
  model?: string
  /** 空文字で消す。`$OPENAI_API_KEY` のように書くと、サーバーの環境変数から読む */
  apiKey?: string
  permissions?: string | string[]
  /** 検索語を `q` に付けて呼ぶと JSON を返す URL。空文字で組み込みのものに戻す */
  searchUrl?: string
  searchKey?: string
}

/** エージェントに見せない場所 (ADR-0018)。書き方は shared の `privacy.ts` */
export interface AgentPrivacyView {
  deny: string[]
  /** 設定のファイルが壊れている。**その間は全部を隠す** */
  problem?: string
}

export interface SessionSummary {
  id: string
  title: string
  updatedAt: string
}

export interface ToolUse {
  id: string
  name: string
  /** 何に対して呼んだか (パスや検索語) */
  summary: string
  /** stopped = 終わる前に中断された */
  status: 'running' | 'done' | 'failed' | 'stopped'
  /** 失敗した理由 */
  message?: string
}

export type ChatMessage =
  | { role: 'user'; text: string }
  | { role: 'assistant'; text: string; reasoning: string; tools: ToolUse[]; error?: string; stopped?: boolean }

export interface SessionDetail extends SessionSummary {
  permissions: Capability[]
  messages: ChatMessage[]
  /** 応答の途中か。画面を閉じていても、サーバーでは続いている */
  running: boolean
  /** 途中で打ち切ったときの説明 */
  notice?: string
}

export interface SendRequest {
  text: string
  /** いま開いているノート。「このノート」で通じるように渡す */
  currentPath?: string
  /** 何番目 (0 始まり) の自分の発言を書き直すか。それより後ろは捨てる */
  replaceFrom?: number
}

/** 応答の途中経過。`data:` 1 行に 1 つ */
export type ChatEvent =
  /** モデルの発言が 1 つ始まった (道具を使うたびに新しくなる) */
  | { type: 'assistant' }
  | { type: 'text' | 'reasoning'; text: string }
  | { type: 'tool'; id: string; name: string; summary: string }
  | { type: 'tool_end'; id: string; message?: string }
  | { type: 'error'; message: string }
  | { type: 'done' }

const session = (id: string): string => `/api/agent/sessions/${encodeURIComponent(id)}`
export const agentApi = {
  config: (): string => '/api/agent/config',
  privacy: (): string => '/api/agent/privacy',
  sessions: (): string => '/api/agent/sessions',
  session,
  permissions: (id: string): string => `${session(id)}/permissions`,
  messages: (id: string): string => `${session(id)}/messages`,
  abort: (id: string): string => `${session(id)}/abort`,
}

// ---------------------------------------------------------------- 定期実行 (ADR-0013)

/** 決めた時刻に、人がいなくても 1 回頼む */
export interface AgentJob {
  name: string
  /** cron の 5 欄 (分 時 日 月 曜日)。サーバーの時刻帯で読む */
  schedule: string
  prompt: string
  permissions: Capability[]
  enabled: boolean
  /** モデルを呼ぶ回数の上限 */
  maxTurns: number
  timeoutSec: number
}

/** aborted = 人が止めた・上限に達した・サーバーが途中で止まった */
export type JobResult = 'ok' | 'error' | 'timeout' | 'aborted'

export interface AgentJobView extends AgentJob {
  running: boolean
  /** 次に動く時刻 (ISO)。止めているときと、来ない予定では無い */
  nextRunAt?: string
  last?: { at: string; result: JobResult; error?: string; sessionId?: string }
}

export interface AgentJobsView {
  jobs: AgentJobView[]
  /** 予定を読む時刻帯 (`Asia/Tokyo` など) */
  timeZone: string
  /** 設定のファイルを読めない。**その間はどれも動かない** */
  problem?: string
}

export const JOB_LIMITS = { maxTurns: { min: 1, max: 50, initial: 20 }, timeoutSec: { min: 10, max: 3600, initial: 300 } } as const
/** 1 つの予定につき残す会話の数 (続きを話したものは数えず、消さない) */
export const JOB_KEEP = 10

const job = (name: string): string => `/api/agent/jobs/${encodeURIComponent(name)}`
export const agentJobsApi = {
  all: (): string => '/api/agent/jobs',
  job,
  run: (name: string): string => `${job(name)}/run`,
}

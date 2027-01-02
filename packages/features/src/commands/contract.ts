import { encodePath, type CommandParam, type CommandStepKind } from '@loamium/shared'

/** スマートコマンドの REST 契約。**両側が import する**ので React も Node も含めない */

export interface CommandSummary {
  id: string
  name: string
  description?: string
  /** 定義のファイル */
  path: string
  params: CommandParam[]
  /** 実行できない理由 (書き間違い・まだ無い機能を使っている)。無ければ実行できる */
  problem?: string
  /** AI に任せる手順がある。時間がかかるので、画面は待たせずに進める */
  agent?: true
}
export interface CommandListResponse { commands: CommandSummary[] }

/** 定義の全文 (YAML)。今あるものは `overwrite` のときだけ書き換える */
export interface SaveRequest { source: string; overwrite?: boolean }

export interface RunRequest { id: string; params: Record<string, string> }
export interface StepResult {
  kind: CommandStepKind
  /** skipped = 条件に合わなかった / failed = ここで止まった / waiting = 止まったので行っていない */
  status: 'done' | 'skipped' | 'failed' | 'waiting'
  path?: string
  /** 失敗した理由。`agent-run` が終わったときは AI の返事 (Markdown) */
  message?: string
}
export interface RunResponse {
  /** 全部終わったか。途中で止まると false (それまでの分は元に戻さない) */
  ok: boolean
  results: StepResult[]
  /** 終わったら開くノート */
  open?: string
}

/** `params` には、手前の値を入れる (クエリに差し込む) */
export interface OptionsRequest { id: string; param: string; params: Record<string, string> }

export const commandsApi = {
  list: (): string => '/api/commands',
  run: (): string => '/api/commands/run',
  options: (): string => '/api/commands/options',
  /** 定義を書く (PUT)・消す (DELETE) */
  definition: (id: string): string => `/api/commands/${encodePath(id)}`,
}

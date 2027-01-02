import { join } from 'node:path'
import { parseCron, parseGrants } from '@loamium/shared'
import { InputError } from '@loamium/server/src/errors'
import type { Context } from 'cordis'
import { JOB_LIMITS, type AgentJob, type JobResult } from './contract'
import { homeOf, isRecord, messageOf, readText, writeJson } from './store'

/**
 * 定期実行の予定と、前に動かした記録。どちらも `.loamium/` に置く。
 *
 * 予定を同期しないのはわざと。同じ vault を 2 台で開くと両方で動いてしまうし、よそから届いたファイルで
 * エージェントが動きだすことになる。置き場所と欄の名前は旧版と同じ。
 */
const JOBS = 'agent-jobs.json'
const STATE = 'agent-jobs-state.json'

export interface JobState {
  /** ここより後の予定だけを見る。**作る前・止めていた間の予定をさかのぼって動かさない** */
  from?: string
  lastRunAt?: string
  /** null = 始めたまま終わっていない */
  lastResult?: JobResult | null
  lastError?: string | null
  sessionId?: string
}

function limitOf(raw: unknown, key: keyof typeof JOB_LIMITS, label: string): number {
  const { min, max, initial } = JOB_LIMITS[key]
  if (raw === undefined) return initial
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < min || raw > max) {
    throw new InputError('invalid_job', `${label} (${key}) は ${String(min)}〜${String(max)} の整数で指定してください`)
  }
  return raw
}

/** 予定を確かめる。だめならどこが違うかを添えて投げる */
export function parseJob(raw: unknown): AgentJob {
  if (!isRecord(raw)) throw new InputError('invalid_job', '予定の形が違います')
  const { name, schedule, prompt, permissions, enabled } = raw
  if (typeof name !== 'string' || name.trim() === '') throw new InputError('invalid_job', '名前 (name) を入れてください')
  if (name.trim().length > 60 || /[\p{Cc}/\\]/u.test(name) || /^\.+$/.test(name.trim())) throw new InputError('invalid_job', '名前は 60 文字までで、/ と \\ は使えません')
  if (typeof prompt !== 'string' || prompt.trim() === '') throw new InputError('invalid_job', '頼むこと (prompt) を入れてください')
  if (typeof schedule !== 'string') throw new InputError('invalid_job', '予定 (schedule) を「分 時 日 月 曜日」で入れてください')
  try {
    parseCron(schedule)
  } catch (error: unknown) {
    throw new InputError('invalid_job', messageOf(error))
  }
  // 書いていなければ、広げずに読み取りだけ
  const grants = permissions === undefined ? ['read' as const] : parseGrants(permissions)
  if (grants === null) throw new InputError('invalid_permissions', '権限 (permissions) の書き方が違います')
  if (enabled !== undefined && typeof enabled !== 'boolean') throw new InputError('invalid_job', 'enabled は true か false で指定してください')
  return {
    name: name.trim(), schedule: schedule.trim().replace(/\s+/g, ' '), prompt: prompt.trim(), permissions: grants, enabled: enabled ?? true,
    maxTurns: limitOf(raw['maxTurns'], 'maxTurns', 'AI の手順の上限'), timeoutSec: limitOf(raw['timeoutSec'], 'timeoutSec', '時間の上限'),
  }
}

/** 1 つでも読めなければ投げる。読めたものだけを動かすと、保存したときに残りが消える */
export async function readJobs(ctx: Context): Promise<AgentJob[]> {
  const text = await readText(join(homeOf(ctx), JOBS))
  if (text === null) return []
  try {
    const value: unknown = JSON.parse(text)
    if (!Array.isArray(value)) throw new Error('[ … ] で書いてください')
    const jobs = value.map((item: unknown, index) => {
      try { return parseJob(item) } catch (error: unknown) { throw new Error(`${String(index + 1)} 件目: ${messageOf(error)}`) }
    })
    if (new Set(jobs.map(({ name }) => name)).size !== jobs.length) throw new Error('同じ名前の予定があります')
    return jobs
  } catch (error: unknown) {
    throw new InputError('invalid_jobs_file', `.loamium/${JOBS} を読めません: ${messageOf(error)}`)
  }
}

export const writeJobs = (ctx: Context, jobs: readonly AgentJob[]): Promise<void> => writeJson(ctx, homeOf(ctx), JOBS, jobs)

/** 壊れていたら空とみなす。**次に見たときが起点になる**ので、さかのぼって動くことはない */
export async function readStates(ctx: Context): Promise<Record<string, JobState>> {
  try {
    const value: unknown = JSON.parse(await readText(join(homeOf(ctx), STATE)) ?? '{}')
    return isRecord(value) ? Object.fromEntries(Object.entries(value).filter(([, item]) => isRecord(item))) as Record<string, JobState> : {}
  } catch {
    return {}
  }
}

export const writeStates = (ctx: Context, states: Record<string, JobState>): Promise<void> => writeJson(ctx, homeOf(ctx), STATE, states)

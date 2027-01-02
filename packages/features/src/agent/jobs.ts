import { nextRun, parseCron } from '@loamium/shared'
import { VaultConflictError, VaultNotFoundError } from '@loamium/server/src/errors'
import type { Context } from 'cordis'
import { JOB_KEEP, type AgentJob, type AgentJobsView, type AgentJobView, type JobResult } from './contract'
import { parseJob, readJobs, readStates, writeJobs, writeStates, type JobState } from './jobs-store'
import type { AgentRunner } from './runner'
import { connectionOf, createSession, messageOf, pruneJobSessions, readConfig } from './store'

const FIRST_MS = 5_000
const EVERY_MS = 30_000

const startOf = (state: JobState | undefined): Date | null => {
  const at = new Date(state?.from ?? state?.lastRunAt ?? '')
  return Number.isNaN(at.getTime()) ? null : at
}

const timeOf = (at: Date): string => at.toLocaleString('ja', { dateStyle: 'medium', timeStyle: 'short' })

/** 遅れて動くときは、いつの分をやればよいかを AI が取り違えないように伝える */
const whyOf = (due: Date | null, now: Date): string => (due === null ? '、人が今すぐ動かしました'
  : now.getTime() - due.getTime() < 600_000 ? `、予定は ${timeOf(due)}`
    : `。サーバーが止まっていた間などに ${timeOf(due)} からの予定が過ぎたので、まとめて 1 回だけ動かしています`)

/**
 * エージェントの定期実行 (ADR-0013)。
 *
 * - サーバーが止まっていた間に過ぎた予定は、**何回ぶんあっても 1 回だけ**、次に起きたときに動かす
 * - 予定の時刻が重なったら 1 つずつ。同じ予定を 2 つ同時には動かさない
 * - 実行はふつうの会話として残る。チャットで経過を見て、止めて、続きを話せる
 */
export class JobScheduler {
  /** 実行中の予定 → その会話 */
  private readonly running = new Map<string, string>()
  private readonly work = new Set<Promise<void>>()
  private ticking = false
  private tail: Promise<unknown> = Promise.resolve()

  constructor(private readonly ctx: Context, private readonly runner: AgentRunner) {}

  /** 読み取り専用のサーバーでは動かさない (同じ vault を見るだけのために、もう 1 つ起こすことがある) */
  start(): () => void {
    if (this.ctx.vault.config.mode === 'read-only') return () => {}
    const tick = (): void => { this.tick(new Date()).catch((error: unknown) => { this.ctx.logger('agent').warn('定期実行: %s', messageOf(error)) }) }
    const first = setTimeout(tick, FIRST_MS)
    const timer = setInterval(tick, EVERY_MS)
    first.unref()
    timer.unref()
    return () => { clearTimeout(first); clearInterval(timer) }
  }

  /** 動いている分が、記録まで書き終わるのを待つ */
  async settled(): Promise<void> {
    await Promise.allSettled([...this.work])
  }

  /** 設定と記録のファイルは、読んで書き終わるまで次を待たせる */
  private locked<T>(task: () => Promise<T>): Promise<T> {
    const result = this.tail.then(task)
    this.tail = result.catch(() => { /* 呼んだ側が受け取る */ })
    return result
  }

  private record(name: string, change: (state: JobState) => JobState): Promise<void> {
    return this.locked(async () => {
      const states = await readStates(this.ctx)
      await writeStates(this.ctx, { ...states, [name]: change(states[name] ?? {}) })
    })
  }

  // ---------------------------------------------------------------- 予定を見る・変える

  async view(): Promise<AgentJobsView> {
    const { timeZone } = Intl.DateTimeFormat().resolvedOptions()
    try {
      const [jobs, states] = await this.locked(() => Promise.all([readJobs(this.ctx), readStates(this.ctx)]))
      return { jobs: jobs.map((job) => this.viewOf(job, states[job.name])), timeZone }
    } catch (error: unknown) {
      return { jobs: [], timeZone, problem: messageOf(error) }
    }
  }

  private viewOf(job: AgentJob, state: JobState | undefined): AgentJobView {
    const running = this.running.has(job.name)
    const next = job.enabled && this.ctx.vault.config.mode !== 'read-only' ? nextRun(parseCron(job.schedule), startOf(state) ?? new Date()) : null
    const { lastRunAt, lastResult, lastError, sessionId } = state ?? {}
    return {
      ...job, running,
      ...(next === null ? {} : { nextRunAt: next.toISOString() }),
      ...(lastRunAt === undefined || running ? {} : {
        last: {
          at: lastRunAt, result: lastResult ?? 'aborted',
          ...(lastResult == null ? { error: '終わる前に、サーバーが止まりました' } : typeof lastError === 'string' ? { error: lastError } : {}),
          ...(sessionId === undefined ? {} : { sessionId }),
        },
      }),
    }
  }

  private async one(name: string): Promise<AgentJobView> {
    const found = (await this.view()).jobs.find((job) => job.name === name)
    if (found === undefined) throw new VaultNotFoundError(`「${name}」という予定はありません`)
    return found
  }

  /** 権限を省くと、新しい会話と同じ既定になる */
  async create(body: Record<string, unknown>): Promise<AgentJobView> {
    const job = parseJob({ ...body, permissions: body['permissions'] ?? (await readConfig(this.ctx)).permissions })
    await this.edit((jobs) => {
      if (jobs.some(({ name }) => name === job.name)) throw new VaultConflictError(`「${job.name}」という予定はもうあります`)
      return [...jobs, job]
    }, (states) => ({ ...states, [job.name]: { from: new Date().toISOString() } }))
    return this.one(job.name)
  }

  /** 渡した欄だけ変える。名前も変えられる */
  async change(name: string, body: Record<string, unknown>): Promise<AgentJobView> {
    let after = name
    let restart = false
    await this.edit((jobs) => {
      const before = this.find(jobs, name)
      const next = parseJob({ ...before, ...body })
      after = next.name
      if (after !== name) {
        if (this.running.has(name)) throw new VaultConflictError('動いている間は名前を変えられません')
        if (jobs.some((job) => job.name === after)) throw new VaultConflictError(`「${after}」という予定はもうあります`)
      }
      restart = before.schedule !== next.schedule || (!before.enabled && next.enabled)
      return jobs.map((job) => (job === before ? next : job))
    }, (states) => {
      const { [name]: state = {}, ...rest } = states
      return { ...rest, [after]: restart ? { ...state, from: new Date().toISOString() } : state }
    })
    return this.one(after)
  }

  /** 動いている分は最後まで続く。会話も残る */
  async remove(name: string): Promise<void> {
    await this.edit((jobs) => { const found = this.find(jobs, name); return jobs.filter((job) => job !== found) },
      (states) => { const { [name]: _, ...rest } = states; return rest })
  }

  private find(jobs: readonly AgentJob[], name: string): AgentJob {
    const found = jobs.find((job) => job.name === name)
    if (found === undefined) throw new VaultNotFoundError(`「${name}」という予定はありません`)
    return found
  }

  private edit(jobs: (now: AgentJob[]) => AgentJob[], states: (now: Record<string, JobState>) => Record<string, JobState>): Promise<void> {
    return this.locked(async () => {
      const next = jobs(await readJobs(this.ctx))
      // 起点を先に書く。間で落ちても、新しい予定がさかのぼって動かない
      await writeStates(this.ctx, states(await readStates(this.ctx)))
      await writeJobs(this.ctx, next)
      await this.ctx.vault.audit('agent_jobs', '.loamium/agent-jobs.json', { count: next.length })
    })
  }

  // ---------------------------------------------------------------- 動かす

  /** 時刻の来ている予定を順に動かし、終わるまで待つ */
  async tick(now: Date): Promise<void> {
    if (this.ticking) return
    this.ticking = true
    try {
      const jobs = await this.locked(() => readJobs(this.ctx))
      for (const { name } of jobs) {
        // 前の分を待っている間に、変えられたり消されたりする
        const [job, state] = await this.locked(async () => [(await readJobs(this.ctx)).find((item) => item.name === name), (await readStates(this.ctx))[name]] as const)
        if (job === undefined || !job.enabled || this.running.has(name)) continue
        const from = startOf(state)
        if (from === null) { await this.record(name, (before) => ({ ...before, from: now.toISOString() })); continue }
        const due = nextRun(parseCron(job.schedule), from)
        if (due === null || due > now) continue
        await (await this.begin(job, due)).done.catch((error: unknown) => { this.ctx.logger('agent').warn('定期実行「%s」: %s', name, messageOf(error)) })
      }
    } finally {
      this.ticking = false
    }
  }

  /** 今すぐ動かす。始まったら返す (経過は会話で見られる)。始められなければ投げる */
  async runNow(name: string): Promise<string> {
    const job = this.find(await this.locked(() => readJobs(this.ctx)), name)
    await connectionOf(this.ctx)
    const { sessionId, done } = await this.begin(job, null)
    done.catch((error: unknown) => { this.ctx.logger('agent').warn('定期実行「%s」: %s', name, messageOf(error)) })
    return sessionId
  }

  /** `due` = 予定していた時刻。null なら人が動かした */
  private async begin(job: AgentJob, due: Date | null): Promise<{ sessionId: string; done: Promise<void> }> {
    const { name } = job
    if (this.running.has(name)) throw new VaultConflictError(`「${name}」はいま動いています`)
    this.running.set(name, '')
    const now = new Date()
    try {
      const { id: sessionId } = await createSession(this.ctx, job.permissions, name)
      this.running.set(name, sessionId)
      // 先に記録する。途中で落ちても、起きるたびに同じ予定を繰り返さない
      await this.record(name, () => ({ from: now.toISOString(), lastRunAt: now.toISOString(), lastResult: null, lastError: null, sessionId }))
      const note = `(定期実行「${name}」。いまは ${timeOf(now)}${whyOf(due, now)})\n\n`
      const done = this.perform(job, sessionId, note).finally(() => { this.running.delete(name); this.work.delete(done) })
      this.work.add(done)
      return { sessionId, done }
    } catch (error: unknown) {
      this.running.delete(name)
      throw error
    }
  }

  private async perform(job: AgentJob, sessionId: string, note: string): Promise<void> {
    let outcome: { result: JobResult; error?: string }
    try {
      outcome = await this.runner.unattended(sessionId, job.prompt, { note, maxTurns: job.maxTurns, timeoutSec: job.timeoutSec })
    } catch (error: unknown) {
      outcome = { result: 'error', error: messageOf(error) }
    }
    const { result, error = null } = outcome
    // 動いている間に予定を変えられていたら、起点はそのまま残す。消されていたら書き戻さない
    await this.locked(async () => {
      const states = await readStates(this.ctx)
      const state = states[job.name]
      if (state?.sessionId === sessionId) await writeStates(this.ctx, { ...states, [job.name]: { ...state, lastResult: result, lastError: error } })
    })
    await this.ctx.vault.audit('agent_job', '.loamium/agent-jobs.json', { job: job.name, result })
    await pruneJobSessions(this.ctx, job.name, JOB_KEEP)
  }
}

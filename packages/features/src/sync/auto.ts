import type { Context } from 'cordis'
import { needsHand } from './contract'
import type { Sync } from './engine'

/** 編集がこれだけ止まったら送る */
export const QUIET_MS = 45_000
/** 何も変えていなくても、これだけたったら受け取りにいく */
export const PULL_MS = 10 * 60_000
/** つながらなかったときに、最初にやり直すまで。続けて失敗するたびに倍にする */
export const RETRY_MS = 60_000
const TICK_MS = 5_000

/**
 * 頼まれなくても同期する (task #75 / ADR-0032)。
 *
 * ⚠️ **変更のたびに `setTimeout` しない。** エージェントが書いたときの知らせから作ると、あとで動く同期まで
 * エージェントの操作として扱われる (`agent-scope.ts`)。1 本の時計が時刻を見て決める。
 * 眠っていたノート PC が起きたときも、時刻で決めるのですぐ追いつく。
 */
export class AutoSync {
  /** 最後に vault が変わった時刻。送り終えたら null */
  private editedAt: number | null = null
  /** ぶつかったノートを人が直した */
  private fixed = false
  private failures = 0
  private working: Promise<void> | null = null

  constructor(private ctx: Context, private sync: Sync) {}

  start(): void {
    this.ctx.on('vault/change', (path) => {
      this.editedAt = Date.now()
      if (this.sync.last?.conflicts.some((item) => item.normalize('NFC') === path.normalize('NFC')) === true) this.fixed = true
    })
    this.ctx.effect(() => {
      const timer = setInterval(() => { void this.tick() }, TICK_MS)
      return async () => {
        clearInterval(timer)
        await this.finish()
      }
    })
  }

  /** 時が来ていれば同期する */
  tick(now = Date.now()): Promise<void> {
    this.working ??= this.step(now)
      .catch((error: unknown) => { this.ctx.logger('sync').warn('auto sync failed: %s', String(error)) })
      .finally(() => { this.working = null })
    return this.working
  }

  private async allowed(): Promise<boolean> {
    return this.ctx.vault.config.mode === 'full' && await this.sync.auto()
  }

  private async step(now: number): Promise<void> {
    if (this.sync.isRunning || !await this.allowed() || !this.due(now)) return
    const sendOnly = this.sync.last?.problem === undefined && now - this.sync.lastRunAt < PULL_MS
    this.editedAt = null
    this.fixed = false
    // 同期で届いた変更も `vault/change` になる。送るものが無ければ通信しないので、同期が同期を呼び続けない
    if (sendOnly && !await this.sync.hasUnsent()) return
    const { problem } = await this.sync.now()
    this.failures = problem === undefined ? 0 : this.failures + 1
  }

  private due(now: number): boolean {
    const quiet = this.editedAt === null || now - this.editedAt >= QUIET_MS
    const since = now - this.sync.lastRunAt
    const problem = this.sync.last?.problem
    // 繰り返しても同じ結果になるものは、人が直すまで休む
    if (problem !== undefined && needsHand(problem)) return this.fixed && quiet
    if (problem !== undefined) return since >= Math.min(RETRY_MS * 2 ** Math.max(0, this.failures - 1), PULL_MS)
    if (this.editedAt === null) return since >= PULL_MS
    // 書いている最中は待つ。書き続けていても、いつかは送る
    return quiet || since >= 3 * PULL_MS
  }

  /** 終わる前に、まだ送っていないものを送る */
  private async finish(): Promise<void> {
    await this.working
    const problem = this.sync.last?.problem
    if (this.editedAt === null || (problem !== undefined && needsHand(problem))) return
    try {
      if (await this.allowed() && await this.sync.hasUnsent()) await this.sync.now()
    } catch { /* 送れなくても、ノートは手元にある。次に起動したときに送る */ }
  }
}

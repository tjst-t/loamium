import { Service, type Context } from 'cordis'
import { Hono, type Context as Request } from 'hono'
import { serve } from '@hono/node-server'
import { JournalDateError, VaultPathError } from '@loamium/shared'
import { CapabilityError, InputError, ModeError, VaultConflictError, VaultNotFoundError } from '../errors'
import { guard, type AllowedHosts } from './guard'

export interface HttpConfig { port: number; hostname: string; allowedHosts?: AllowedHosts }

/** どの経路にも当たらなかったときに答えるもの。答えないなら null (404 になる) */
export type Fallback = (c: Request) => Promise<Response | null>

/**
 * HTTP の口。ルートは各 feature が `mount` で持ち込む (1 機能 = 1 プラグイン)。
 * ここに機能別のルートを直接書かないこと。
 */
export class HttpService extends Service {
  static readonly inject = []
  private app = new Hono()
  private fallback_: Fallback | null = null

  constructor(ctx: Context, public config: HttpConfig) {
    super(ctx, 'http')

    // ルートより先に置く。どの機能の口も、ここを通ってから
    this.app.use(guard(config.allowedHosts ?? []))

    this.app.onError((err, c) => {
      if (err instanceof VaultPathError) {
        return c.json({ error: 'invalid_path', message: err.message }, 400)
      }
      if (err instanceof JournalDateError) {
        return c.json({ error: 'invalid_date', message: err.message }, 400)
      }
      if (err instanceof InputError) {
        return c.json({ error: err.code, message: err.message, vars: err.vars }, 400)
      }
      if (err instanceof CapabilityError || err instanceof ModeError) {
        return c.json({ error: 'forbidden', message: err.message }, 403)
      }
      if (err instanceof VaultNotFoundError) {
        return c.json({ error: 'not_found', message: err.message }, 404)
      }
      if (err instanceof VaultConflictError) {
        return c.json({ error: 'conflict', message: err.message }, 409)
      }
      ctx.logger('http').error('unhandled: %s', err instanceof Error ? err.stack ?? err.message : String(err))
      return c.json({ error: 'internal_error' }, 500)
    })

    this.app.notFound(async (c) => {
      const isApi = c.req.path === '/api' || c.req.path.startsWith('/api/')
      return (isApi ? null : await this.fallback_?.(c)) ?? c.text('404 Not Found', 404)
    })

    ctx.effect(() => {
      const server = serve(
        { fetch: this.app.fetch, port: config.port, hostname: config.hostname },
        (info) => { ctx.logger('http').info('listening on http://%s:%d', info.address, info.port) },
      )
      return () => new Promise<void>((r) => {
        server.close(() => {
          ctx.logger('http').info('http disposed')
          r()
        })
        // SSE は開きっぱなしなので、こちらから切らないと close が終わらない
        if ('closeAllConnections' in server) server.closeAllConnections()
      })
    })
  }

  /** Hono はサーバ起動後でもルートを足せるので、feature の登録順を気にしなくてよい */
  mount(register: (app: Hono) => void): void {
    register(this.app)
  }

  /** API 以外で、どの機能も受けなかったものの行き先 (画面のファイル) */
  fallback(answer: Fallback): void {
    this.fallback_ = answer
  }

  /** テスト用: サーバを立てずにリクエストを流す */
  get fetch(): Hono['fetch'] {
    return this.app.fetch
  }

  /** テスト用: 登録されている経路 (CLI と 1:1 かを確かめる) */
  get routes(): readonly { method: string; path: string }[] {
    return this.app.routes
  }
}

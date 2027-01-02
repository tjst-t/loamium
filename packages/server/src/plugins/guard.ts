import { isIP } from 'node:net'
import { hostname } from 'node:os'
import type { MiddlewareHandler } from 'hono'

/**
 * ほかのサイトの画面から、このサーバーを触らせない (task #91)。ログインの仕組みが無いので、
 * 人がブラウザで開いただけのサイトに、手元のノートを読み書きさせないための守り。
 *
 * 1. 知らない名前 (Host) で来たものは断る。自分の名前をこの機械に向け直して読む手口 (DNS リバインディング) を止める
 * 2. ほかのサイトの画面が出した API の呼び出しは断る。ブラウザが付ける Sec-Fetch-Site か Origin で見分ける
 *
 * どちらのヘッダも画面のスクリプトからは偽れない。CLI や curl は付けないので、そのまま通る。
 */

/** 名前 (`.example.com` はその下の全部も)。`all` は名前を見ない */
export type AllowedHosts = readonly string[] | 'all'

/** `LOAMIUM_ALLOWED_HOSTS` の読み方。カンマ区切り */
export function parseAllowedHosts(raw: string | undefined): AllowedHosts {
  const names = (raw ?? '').split(',').map((name) => name.trim().toLowerCase()).filter((name) => name !== '')
  return names.includes('all') ? 'all' : names
}

/** `Host` から、ポートを除いた名前。読めなければ null */
function nameOf(host: string): string | null {
  try {
    return new URL(`http://${host}`).hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')
  } catch {
    return null
  }
}

/** 外の人が自分のものにできない名前 (localhost・IP・この機械の名前) と、許したものだけ */
export function hostAllowed(host: string, allowed: AllowedHosts): boolean {
  if (allowed === 'all') return true
  const name = nameOf(host)
  if (name === null) return false
  if (name === 'localhost' || name.endsWith('.localhost') || isIP(name) !== 0) return true
  const own = hostname().toLowerCase()
  if (own !== '' && (name === own || name === `${own}.local`)) return true
  return allowed.some((entry) => (entry.startsWith('.') ? name === entry.slice(1) || name.endsWith(entry) : name === entry))
}

type Header = (name: string) => string | undefined

/** ほかのサイトの画面が出したものか */
export function fromOtherSite(method: string, header: Header): boolean {
  const site = header('sec-fetch-site')
  if (site !== undefined) {
    if (site === 'same-origin' || site === 'none') return false
    // ほかのサイトに貼ったリンクから、添付などを開くのは普通のこと。中身は元のサイトには見えない
    return !(method === 'GET' && header('sec-fetch-mode') === 'navigate')
  }
  // https でも localhost でもないとき (LAN の http など) は、ブラウザが Sec-Fetch-Site を付けない
  const origin = header('origin')
  if (origin === undefined) return false
  const from = URL.canParse(origin) ? new URL(origin).host : ''
  // プロキシが Host を書き換えるときは、元の名前が X-Forwarded-Host に入る。ほかのサイトの画面はこれを付けられない
  const own = [header('host'), ...(header('x-forwarded-host') ?? '').split(',')]
  return from === '' || !own.some((host) => host?.trim().toLowerCase() === from)
}

export function guard(allowed: AllowedHosts): MiddlewareHandler {
  return async (c, next) => {
    const header: Header = (name) => c.req.header(name)
    const isApi = c.req.path === '/api' || c.req.path.startsWith('/api/')
    const refuse = (error: string, message: string): Response =>
      (isApi ? c.json({ error, message }, 403) : c.text(message, 403))

    // Host はブラウザが必ず付ける
    const host = header('host')
    if (host !== undefined && !hostAllowed(host, allowed)) {
      const name = nameOf(host) ?? host
      return refuse('forbidden_host',
        `「${name}」という名前で開くことは許されていません。自分で付けた名前なら、サーバーに LOAMIUM_ALLOWED_HOSTS=${name} を設定して起こし直してください`)
    }
    if (isApi && fromOtherSite(c.req.method, header)) {
      return refuse('forbidden_origin', 'ほかのサイトの画面からは使えません')
    }
    return next()
  }
}

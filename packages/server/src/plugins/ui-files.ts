import type { Context } from 'cordis'
import type { Context as Request } from 'hono'
import { existsSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { dirname, extname, join, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'

const pack = promisify(gzip)

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
}

interface Loaded { stamp: string; body: Uint8Array<ArrayBuffer>; zipped: Uint8Array<ArrayBuffer> | null }

/**
 * 組み立てた画面 (`vite build` の出力) を同じサーバーから配る (task #48)。
 * 何も登録されていないパスだけを受けるので、API より先に取ってしまうことはない。
 */
export function uiFiles(ctx: Context, config: { dir: string }): void {
  const root = resolve(config.dir)
  /** 読んで縮めたもの。組み立て直したら (日時か大きさが変わったら) 読み直す */
  const loaded = new Map<string, Loaded>()

  const load = async (path: string): Promise<Loaded | null> => {
    const full = resolve(root, `.${path}`)
    if (!full.startsWith(root + sep)) return null
    const info = await stat(full).catch(() => null)
    if (info === null || !info.isFile()) return null
    const stamp = `${info.size.toString(36)}-${Math.trunc(info.mtimeMs).toString(36)}`
    const known = loaded.get(full)
    if (known?.stamp === stamp) return known
    const body = new Uint8Array(await readFile(full))
    const zipped = /charset/.test(TYPES[extname(full)] ?? '') ? new Uint8Array(await pack(body)) : null
    const next = { stamp, body, zipped }
    loaded.set(full, next)
    return next
  }

  ctx.http.fallback(async (c: Request) => {
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') return null
    const asked = decoded(c.req.path)
    if (asked === null || asked.split('/').some((name) => name.startsWith('.')) || /[\0\\]/.test(asked)) return null
    const path = asked === '/' ? '/index.html' : asked
    const file = await load(path)
    if (file === null) return null

    const etag = `W/"${file.stamp}"`
    const headers: Record<string, string> = {
      'content-type': TYPES[extname(path)] ?? 'application/octet-stream',
      // assets/ は中身が変わると名前も変わる。ほかは毎回確かめさせて、更新した画面がすぐ出るようにする
      'cache-control': path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
      'x-content-type-options': 'nosniff',
      etag,
      vary: 'accept-encoding',
    }
    if (c.req.header('if-none-match') === etag) return c.body(null, 304, headers)
    if (file.zipped !== null && /\bgzip\b/.test(c.req.header('accept-encoding') ?? '')) {
      return c.body(file.zipped, 200, { ...headers, 'content-encoding': 'gzip' })
    }
    return c.body(file.body, 200, headers)
  })
  ctx.logger('ui').info('serving the ui from %s', root)
}
uiFiles.inject = ['http']

function decoded(path: string): string | null {
  try {
    return decodeURIComponent(path)
  } catch {
    return null
  }
}

const hasUi = (dir: string): boolean => existsSync(join(dir, 'index.html'))

/**
 * 配る画面の場所。`LOAMIUM_UI_DIST` が無ければ、実行ファイルの隣の `ui/` (配布物の並び) を見る。
 * どちらも無ければ API だけを動かす。**指定した場所に画面が無いときは投げる** (気づかないまま真っ白にしない)
 */
export function findUi(chosen: string | undefined, executable: string): string | null {
  if (chosen !== undefined && chosen !== '') {
    if (!hasUi(chosen)) throw new Error(`LOAMIUM_UI_DIST に画面がありません (index.html が無い): ${chosen}`)
    return chosen
  }
  const beside = join(dirname(executable), 'ui')
  return hasUi(beside) ? beside : null
}

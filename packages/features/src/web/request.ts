import { lookup } from 'node:dns/promises'
import { request as http, type IncomingMessage } from 'node:http'
import { request as https } from 'node:https'
import type { Readable } from 'node:stream'
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib'
import { InputError } from '@loamium/server/src/errors'
import { isOwnAddress, isPublicAddress } from './address'

const TIMEOUT_MS = 20_000
/** 読む大きさの上限 (展開したあと)。超えた分は捨てる */
const MAX_BYTES = 3 * 1024 * 1024
const MAX_REDIRECTS = 5

/** 名前を引くところと、つないでよい相手の判断。テストはここだけを差し替える */
export const network = {
  lookup: (host: string): Promise<{ address: string }[]> => lookup(host, { all: true }),
  allows: (address: string): boolean => isPublicAddress(address) && !isOwnAddress(address),
}

export interface Page {
  /** 転送をたどった先 */
  url: string
  /** `text/html` など。分からなければ空 */
  type: string
  text: string
  /** 大きすぎて途中までしか読んでいない */
  cut: boolean
}

interface Options {
  accept?: string
  headers?: Record<string, string>
  /** **人が設定した検索先にだけ使う。** 手元のサーバーにもつなぐ。転送はたどらない (鍵をよそへ送らない) */
  trusted?: boolean
  /** 取りに行く直前に、行き先ごとに呼ぶ (転送の先も)。監査に残す */
  onRequest?: (url: string) => Promise<void>
}

export class BlockedError extends InputError {
  constructor(message: string) { super('blocked_url', message) }
}

const hostOf = (url: URL): string => url.hostname.replace(/^\[|\]$/g, '')

function parse(raw: string, base?: string): URL {
  let url: URL
  try { url = new URL(raw, base) } catch { throw new BlockedError('URL の形が違います。https:// から書いてください') }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new BlockedError('取得できるのは http と https だけです')
  if (url.username !== '' || url.password !== '') throw new BlockedError('ユーザー名やパスワードの入った URL は使えません')
  return url
}

const reasonOf = (error: unknown): string => {
  const code = error instanceof Error && 'code' in error ? String(error.code) : ''
  return error instanceof Error && error.message !== '' ? error.message : code === '' ? String(error) : code
}

async function addressesOf(url: URL, trusted: boolean): Promise<string[]> {
  let found: string[]
  try {
    found = (await network.lookup(hostOf(url))).map((item) => item.address)
  } catch {
    throw new InputError('unreachable', `サイトが見つかりません: ${url.host}`)
  }
  const usable = trusted ? found : found.filter(network.allows)
  if (usable.length === 0) throw new BlockedError(`手元の機械や、家・社内のネットワークの中は取得できません: ${url.host}`)
  // IPv6 の通らない環境で待たされないように、IPv4 から試す
  return usable.sort((a, b) => Number(a.includes(':')) - Number(b.includes(':'))).slice(0, 3)
}

/** **確かめたアドレスに直接つなぐ。** 名前でつなぎ直すと、確かめた後に行き先を変えられる */
function connect(url: URL, address: string, options: Options, signal: AbortSignal): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const host = hostOf(url)
    const secure = url.protocol === 'https:'
    const named = !host.includes(':') && !/^[\d.]+$/.test(host)
    const request = (secure ? https : http)({
      host: address,
      port: url.port === '' ? (secure ? 443 : 80) : Number(url.port),
      path: `${url.pathname}${url.search}`,
      method: 'GET',
      ...(secure && named ? { servername: host } : {}),
      headers: {
        host: url.host,
        'user-agent': 'Mozilla/5.0 (compatible; Loamium)',
        accept: options.accept ?? 'text/html, text/plain, application/json;q=0.9, */*;q=0.5',
        'accept-language': 'ja, en;q=0.8',
        'accept-encoding': 'gzip, deflate, br',
        ...options.headers,
      },
      agent: false,
      signal,
    }, resolve)
    request.on('error', reject)
    request.end()
  })
}

function decoded(response: IncomingMessage): Readable {
  const encoding = response.headers['content-encoding']?.trim().toLowerCase()
  const filter = encoding === 'gzip' || encoding === 'x-gzip' ? createGunzip()
    : encoding === 'br' ? createBrotliDecompress() : encoding === 'deflate' ? createInflate() : null
  if (filter === null) return response
  response.on('error', (error) => { filter.destroy(error) })
  return response.pipe(filter)
}

async function bytesOf(response: IncomingMessage): Promise<{ bytes: Buffer; cut: boolean }> {
  const chunks: Buffer[] = []
  let size = 0
  try {
    for await (const chunk of decoded(response) as AsyncIterable<Buffer>) {
      chunks.push(chunk)
      size += chunk.byteLength
      if (size > MAX_BYTES) break
    }
  } finally {
    response.destroy()
  }
  return { bytes: Buffer.concat(chunks).subarray(0, MAX_BYTES), cut: size > MAX_BYTES }
}

/** 文字コードは、応答のヘッダー → ページの中の指定 → UTF-8 の順に決める (日本語の古いページは UTF-8 とは限らない) */
function textOf(bytes: Buffer, header: string): string {
  const label = /charset\s*=\s*["']?([\w-]+)/i.exec(header)?.[1]
    ?? /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(bytes.subarray(0, 4096).toString('latin1'))?.[1] ?? 'utf-8'
  try { return new TextDecoder(label).decode(bytes) } catch { return new TextDecoder().decode(bytes) }
}

const READABLE = /^(?:text\/|application\/(?:[\w.+-]*\+)?(?:json|xml|xhtml|javascript|yaml|x-yaml)\b)/

/** 外のページを取ってくる。転送の先も、1 つずつ同じように確かめる */
export async function fetchPage(raw: string, options: Options = {}): Promise<Page> {
  const signal = AbortSignal.timeout(TIMEOUT_MS)
  const trusted = options.trusted === true
  let url = parse(raw)
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const addresses = await addressesOf(url, trusted)
    await options.onRequest?.(url.href)
    let response: IncomingMessage | undefined
    let failure: unknown
    for (const address of addresses) {
      try {
        response = await connect(url, address, options, signal)
        break
      } catch (error: unknown) {
        failure = error
        if (signal.aborted) break
      }
    }
    const late = (): InputError => new InputError('timeout', `${String(TIMEOUT_MS / 1000)} 秒待っても返ってきませんでした: ${url.host}`)
    if (response === undefined) {
      throw signal.aborted ? late() : new InputError('unreachable', `つながりません: ${url.host} (${reasonOf(failure)})`)
    }
    const status = response.statusCode ?? 0
    const { location } = response.headers
    if (status >= 300 && status < 400 && location !== undefined) {
      response.destroy()
      if (trusted) throw new InputError('redirected', '検索先がほかの URL へ転送しました。設定の URL を確かめてください')
      url = parse(location, url.href)
      continue
    }
    if (status < 200 || status >= 300) {
      response.destroy()
      throw new InputError('http_error', `取得できませんでした (HTTP ${String(status)}): ${url.href}`)
    }
    const header = response.headers['content-type'] ?? ''
    const type = header.split(';')[0]?.trim().toLowerCase() ?? ''
    if (type !== '' && !READABLE.test(type)) {
      response.destroy()
      throw new InputError('not_text', `文字として読めない種類です (${type}): ${url.href}`)
    }
    try {
      const { bytes, cut } = await bytesOf(response)
      return { url: url.href, type, text: textOf(bytes, header), cut }
    } catch (error: unknown) {
      throw signal.aborted ? late() : new InputError('unreachable', `途中で切れました: ${url.host} (${reasonOf(error)})`)
    }
  }
  throw new InputError('redirected', `転送が ${String(MAX_REDIRECTS)} 回を超えました: ${raw}`)
}

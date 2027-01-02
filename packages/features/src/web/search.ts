import { parse } from 'parse5'
import { InputError } from '@loamium/server/src/errors'
import { attr, findAll, plainText } from './page'
import { fetchPage } from './request'

export interface Hit { title: string; url: string; snippet: string }
export interface Found { provider: string; results: Hit[] }

/** 人が決めた検索先。無ければ、鍵の要らない組み込みのもの */
export interface SearchTarget { url: string; apiKey: string }

const MAX_HITS = 10
const line = (text: string): string => text.replace(/\s+/g, ' ').trim()
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const textIn = (value: unknown): string => (typeof value === 'string' ? line(plainText(parse(value))) : '')

/** 結果のページとして読めなければ null (機械からの利用を断るページが返ることがある) */
export function parseDuckDuckGo(html: string): Hit[] | null {
  const document = parse(html)
  const has = (name: string) => (node: Parameters<typeof attr>[0]): boolean => attr(node, 'class').split(/\s+/).includes(name)
  const links = findAll(document, has('result-link'))
  if (links.length === 0) return /No (?:more )?results/i.test(plainText(document)) ? [] : null
  const snippets = findAll(document, has('result-snippet')).map((node) => line(plainText(node)))
  return links.flatMap((node, index): Hit[] => {
    try {
      const href = new URL(attr(node, 'href'), 'https://duckduckgo.com/')
      const url = new URL(href.searchParams.get('uddg') ?? href.href)
      // 広告は DuckDuckGo の中を指す
      if (url.hostname.endsWith('duckduckgo.com') || !url.protocol.startsWith('http')) return []
      return [{ title: line(plainText(node)), url: url.href, snippet: snippets[index] ?? '' }]
    } catch {
      return []
    }
  }).slice(0, MAX_HITS)
}

/** 検索先ごとに少しずつ違う形を読む。`{ results: [{ title, url, snippet | content | description }] }` (SearXNG・Brave など) */
export function parseResults(json: unknown): Hit[] | null {
  const from = isRecord(json) && isRecord(json['web']) ? json['web'] : json
  if (!isRecord(from) || !Array.isArray(from['results'])) return null
  return from['results'].filter(isRecord).flatMap((item): Hit[] => {
    const url = typeof item['url'] === 'string' ? item['url'] : ''
    return url === '' ? [] : [{ title: textIn(item['title']) || url, url, snippet: textIn(item['snippet'] ?? item['content'] ?? item['description']) }]
  }).slice(0, MAX_HITS)
}

async function jsonOf(url: string, options: Parameters<typeof fetchPage>[1]): Promise<unknown> {
  const { text } = await fetchPage(url, { accept: 'application/json', ...options })
  try { return JSON.parse(text) } catch { throw new InputError('not_json', '検索先の返事が JSON ではありません') }
}

const withQuery = (url: string, values: Record<string, string>): string => {
  const next = new URL(url)
  for (const [key, value] of Object.entries(values)) next.searchParams.set(key, value)
  return next.href
}

async function wikipedia(query: string): Promise<Hit[]> {
  const host = /[぀-ヿ㐀-鿿]/.test(query) ? 'ja.wikipedia.org' : 'en.wikipedia.org'
  const json = await jsonOf(withQuery(`https://${host}/w/api.php`, { action: 'query', list: 'search', format: 'json', srlimit: String(MAX_HITS), srsearch: query }), {})
  const found = isRecord(json) && isRecord(json['query']) ? json['query']['search'] : undefined
  return (Array.isArray(found) ? found.filter(isRecord) : []).map((item) => {
    const title = textIn(item['title'])
    return { title, url: `https://${host}/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`, snippet: textIn(item['snippet']) }
  })
}

/** **失敗を「見つかりませんでした」と答えない。** 無いのか、探せなかったのかを分ける */
export async function searchWeb(query: string, target: SearchTarget | null): Promise<Found> {
  if (target !== null) {
    const results = parseResults(await jsonOf(withQuery(target.url, { q: query }), {
      trusted: true, ...(target.apiKey === '' ? {} : { headers: { authorization: `Bearer ${target.apiKey}` } }),
    }))
    if (results === null) throw new InputError('not_results', '検索先の返事に results がありません。JSON で返す URL か確かめてください')
    return { provider: new URL(target.url).host, results }
  }
  const main = await fetchPage(withQuery('https://lite.duckduckgo.com/lite/', { q: query }), { accept: 'text/html' })
    .then(({ text }) => parseDuckDuckGo(text), () => null)
  if (main !== null && main.length > 0) return { provider: 'DuckDuckGo', results: main }
  try {
    return { provider: 'Wikipedia', results: await wikipedia(query) }
  } catch (error: unknown) {
    if (main !== null) return { provider: 'DuckDuckGo', results: [] }
    throw error
  }
}

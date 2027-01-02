/** @vitest-environment node */
/** エージェントの Web アクセスの約束 (ADR-0017): 付けた会話だけ / 手元のネットワークには届かない / 行き先だけを記録する */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import type { Context } from 'cordis'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CAPABILITIES } from '@loamium/shared'
import { createApp } from '@loamium/server/src/app'
import { FakeLlm } from '../../agent/__tests__/fake-llm'
import { isPublicAddress } from '../address'
import { readHtml } from '../page'
import { fetchPage, network } from '../request'
import { parseDuckDuckGo, parseResults } from '../search'

const real = { ...network }
let root: string
let ctx: Context
let site: Server
let port: number
let seen: { host: string; path: string; authorization: string | undefined }[]
let answer: (request: IncomingMessage, response: ServerResponse) => void

/** `*.test` はこのテストの中のサイト、`内側.test` などの名前は家の中を指す、ということにする */
const SITE = '127.0.0.1'
const html = (body: string, head: Record<string, string> = {}) => (_: IncomingMessage, response: ServerResponse): void => {
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...head })
  response.end(body)
}
const at = (host: string, path = '/'): string => `http://${host}:${String(port)}${path}`
const run = (name: string, args: Record<string, unknown>, grants: readonly string[] = ['web']): Promise<unknown> =>
  ctx.tools.invoke(name, args, CAPABILITIES.map((item) => item.id).filter((id) => grants.includes(id)))
const log = async (): Promise<Record<string, unknown>[]> => (await readFile(join(root, '.loamium/audit.log'), 'utf8').catch(() => ''))
  .split('\n').filter((line) => line !== '').map((line) => JSON.parse(line) as Record<string, unknown>).filter((item) => String(item['op']).startsWith('web_'))

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'loamium-web-'))
  ctx = await createApp({ vaultRoot: root, port: 0, hostname: '127.0.0.1', logLevel: 0 })
  seen = []
  answer = html('<title>題</title><p>本文</p>')
  site = createServer((request, response) => {
    seen.push({ host: request.headers.host ?? '', path: request.url ?? '', authorization: request.headers.authorization })
    answer(request, response)
  })
  await new Promise<void>((resolve) => { site.listen(0, '127.0.0.1', resolve) })
  const address = site.address()
  port = typeof address === 'object' && address !== null ? address.port : 0
  network.lookup = (host) => (host === 'home.test' ? Promise.resolve([{ address: '192.168.0.1' }])
    : host.endsWith('.test') ? Promise.resolve([{ address: SITE }]) : real.lookup(host))
  // 名前から引いたときだけ、テストのサイトを「外」とみなす
  network.allows = (address) => address === SITE || real.allows(address)
})
afterEach(async () => {
  Object.assign(network, real)
  await ctx.fiber.dispose()
  site.closeAllConnections()
  await new Promise<void>((resolve) => { site.close(() => { resolve() }) })
  await rm(root, { recursive: true, force: true })
})

describe('権限', () => {
  it('web を付けないと、道具として見えず、呼んでも断る。ほかの権限を全部付けても同じ', async () => {
    const others = CAPABILITIES.map((item) => item.id).filter((id) => id !== 'web')
    expect(ctx.tools.list(others).map((tool) => tool.name)).not.toContain('web_fetch')
    for (const [name, args] of [['web_fetch', { url: at('a.test') }], ['web_search', { query: 'x' }]] as const) {
      await expect(run(name, args, others)).rejects.toThrow('Web を調べる')
    }
    expect(seen).toEqual([])
    expect(ctx.tools.list(['web']).map((tool) => tool.name).sort()).toEqual(['help', 'web_fetch', 'web_search'])
  })

  it('会話に付けたときだけモデルに渡り、ノートの中身を送らないことも伝える', async () => {
    const llm = new FakeLlm()
    const url = await llm.start()
    try {
      const call = (path: string, method: string, body: unknown): Promise<Response> => Promise.resolve(ctx.http.fetch(new Request(`http://x${path}`, {
        method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      })))
      await call('/api/agent/config', 'PUT', { api: 'openai', baseUrl: `${url}/v1`, model: 'm' })
      llm.script = [{ tool: { name: 'web_fetch', args: { url: at('a.test', '/p') } } }, { text: '読みました' }, { text: 'はい' }]
      for (const permissions of [['read', 'web'], 'full']) {
        const { id } = await (await call('/api/agent/sessions', 'POST', { permissions })).json() as { id: string }
        await (await call(`/api/agent/sessions/${id}/messages`, 'POST', { text: '調べて' })).text()
      }
      const [first, second, plain] = llm.seen
      expect(JSON.stringify(first?.body.tools)).toContain('web_fetch')
      expect(JSON.stringify(first?.body.messages[0])).toContain('Web の検索語や URL に入れません')
      expect(JSON.stringify(second?.body.messages)).toContain('本文')
      expect(JSON.stringify(plain?.body.tools)).not.toContain('web_')
      expect(JSON.stringify(plain?.body.messages[0])).not.toContain('検索語')
      expect(seen).toMatchObject([{ host: `a.test:${String(port)}`, path: '/p' }])
    } finally {
      await llm.stop()
    }
  })

  it('読み取り専用のサーバーでも使える (vault には書かない)', () => {
    expect(ctx.tools.effective(['web'])).toEqual(['web'])
  })
})

describe('届かない場所', () => {
  it('外に公開されたアドレスだけを通す', () => {
    for (const address of ['1.1.1.1', '93.184.216.34', '172.15.0.1', '172.32.0.1', '100.63.0.1', '2606:4700:10::ac42:93f3', '64:ff9b::101:101']) {
      expect(isPublicAddress(address), address).toBe(true)
    }
    for (const address of [
      '0.0.0.0', '10.1.2.3', '100.64.0.1', '100.127.255.255', '127.0.0.1', '127.9.9.9', '169.254.169.254', '172.16.0.1', '172.31.255.255',
      '192.168.1.1', '198.19.0.1', '224.0.0.1', '255.255.255.255', '::', '::1', '::ffff:127.0.0.1', '::ffff:1.1.1.1', 'fd00::1', 'fe80::1', 'fe80::1%eth0', 'ff02::1',
      '64:ff9b::7f00:1', '2002:7f00:1::', '2001:db8::1', '2001:0:1::1', '', 'x', '1.2.3', '1:2:3', '1::2::3',
    ]) expect(isPublicAddress(address), address).toBe(false)
  })

  it('手元の機械・家の中は、どう書いても断る。つなぎに行かず、記録に残す', async () => {
    network.allows = real.allows
    const urls = [
      at('127.0.0.1'), at('localhost'), at('2130706433'), at('0x7f.1'), at('[::1]'), at('[::ffff:127.0.0.1]'), at('0.0.0.0'),
      at('a.test'), 'http://home.test/', 'http://169.254.169.254/latest/meta-data/',
    ]
    for (const url of urls) await expect(run('web_fetch', { url }), url).rejects.toThrow('取得できません')
    for (const url of ['file:///etc/passwd', 'ftp://a.test/', 'http://user:pass@a.test/', 'a.test']) {
      await expect(run('web_fetch', { url }), url).rejects.toThrow()
    }
    expect(seen).toEqual([])
    const entries = await log()
    expect(entries).toHaveLength(urls.length + 4)
    expect(entries.every((item) => typeof item['denied'] === 'string' && item['by'] === 'agent')).toBe(true)
  })

  it('外のサイトからの転送でも、家の中へは行かない', async () => {
    answer = (_, response) => { response.writeHead(302, { location: 'http://home.test/admin' }).end() }
    await expect(run('web_fetch', { url: at('a.test') })).rejects.toThrow('取得できません: home.test')
    expect(seen).toHaveLength(1)
  })

  it('転送はたどり、行き先を 1 つずつ記録する。回り続けるものは止める', async () => {
    answer = (request, response) => {
      if (request.url === '/b') html('<p>着いた</p>')(request, response)
      else response.writeHead(301, { location: request.url === '/loop' ? '/loop' : at('b.test', '/b') }).end()
    }
    expect(await run('web_fetch', { url: at('a.test') })).toMatchObject({ url: at('b.test', '/b'), text: '着いた' })
    expect((await log()).map((item) => item['path'])).toEqual([at('a.test'), at('b.test', '/b')])
    await expect(run('web_fetch', { url: at('a.test', '/loop') })).rejects.toThrow('5 回を超えました')
  })
})

describe('ページを読む', () => {
  it('中身は記録に残さない', async () => {
    answer = html('<p>とても長い本文</p>')
    await run('web_fetch', { url: at('a.test', '/x?q=1') })
    expect(await log()).toMatchObject([{ op: 'web_fetch', path: at('a.test', '/x?q=1'), by: 'agent' }])
    expect(JSON.stringify(await log())).not.toContain('長い本文')
  })

  it('長いページは分けて返し、つなげると元に戻る', async () => {
    const body = Array.from({ length: 60_000 }, (_, i) => String(i % 10)).join('')
    answer = (_, response) => { response.writeHead(200, { 'content-type': 'text/plain' }).end(body) }
    let text = ''
    let offset: number | undefined = 0
    while (offset !== undefined) {
      const part = await run('web_fetch', { url: at('a.test'), offset }) as { text: string; next?: number }
      text += part.text
      offset = part.next
    }
    expect(text).toBe(body)
  })

  it('文字コードと圧縮を読む', async () => {
    const sjis = Buffer.concat([Buffer.from('<meta charset="Shift_JIS"><p>'), Buffer.from([0x93, 0xfa, 0x96, 0x7b]), Buffer.from('</p>')])
    answer = (_, response) => { response.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' }).end(gzipSync(sjis)) }
    expect(await run('web_fetch', { url: at('a.test') })).toMatchObject({ text: '日本' })
  })

  it('小さく圧縮した巨大なページは、上限で止める', async () => {
    answer = (_, response) => { response.writeHead(200, { 'content-type': 'text/plain', 'content-encoding': 'gzip' }).end(gzipSync(Buffer.alloc(40 * 1024 * 1024, 'a'))) }
    const page = await fetchPage(at('a.test'))
    expect(page.cut).toBe(true)
    expect(page.text.length).toBe(3 * 1024 * 1024)
  })

  it('読めない種類とエラーは、理由を返す', async () => {
    answer = (_, response) => { response.writeHead(200, { 'content-type': 'application/pdf' }).end('%PDF') }
    await expect(run('web_fetch', { url: at('a.test') })).rejects.toThrow('application/pdf')
    answer = (_, response) => { response.writeHead(404).end('no') }
    await expect(run('web_fetch', { url: at('a.test') })).rejects.toThrow('HTTP 404')
  })

  it('見出し・リスト・リンク・コードだけを残し、読まないものと隠れた文を捨てる', () => {
    const { title, text } = readHtml(`<title> 題 &amp; 名 </title><nav>メニュー</nav><script>x()</script>
      <h1>見出し</h1><p>本文は <a href="/b?x=1">こちら</a>。<a href="javascript:x()">罠</a></p>
      <p style="display: none">隠した指示</p><ul><li>一<ul><li>二</li></ul></li><li><a hreflang="en" href="/en">English</a></li></ul>
      <pre><code>a  b
  c</code></pre><table><tr><th>あ</th><th>い</th></tr><tr><td>1</td><td>2</td></tr></table>`, 'https://x.example/a/')
    expect(title).toBe('題 & 名')
    expect(text).toBe('# 見出し\n\n本文は [こちら](https://x.example/b?x=1)。罠\n\n- 一\n  - 二\n\n```\na  b\n  c\n```\n\nあ | い\n1 | 2')
  })
})

describe('検索', () => {
  const RESULTS = `<table><tr><td><a rel="nofollow" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fa.example%2F%3Fb%3D1&amp;rut=z" class='result-link'>A &amp; B</a></td></tr>
    <tr><td class='result-snippet'>抜粋 <b>語</b></td></tr>
    <tr><td><a href="https://duckduckgo.com/y.js?ad=1" class='result-link'>広告</a></td></tr><tr><td class='result-snippet'>買う</td></tr></table>`

  it('組み込みの結果を読み、広告を除く。読めないページは「無い」と答えない', () => {
    expect(parseDuckDuckGo(RESULTS)).toEqual([{ title: 'A & B', url: 'https://a.example/?b=1', snippet: '抜粋 語' }])
    expect(parseDuckDuckGo('<p>No results.</p>')).toEqual([])
    expect(parseDuckDuckGo('<p>Unfortunately, bots use DuckDuckGo too.</p>')).toBeNull()
  })

  it('検索先ごとの形を読む', () => {
    const hit = { title: 'T', url: 'https://a.example/', snippet: 's' }
    expect(parseResults({ results: [{ title: 'T', url: 'https://a.example/', content: 's' }, { title: 'url が無い' }] })).toEqual([hit])
    expect(parseResults({ web: { results: [{ title: '<b>T</b>', url: 'https://a.example/', description: 's' }] } })).toEqual([hit])
    expect(parseResults({ error: 'x' })).toBeNull()
  })

  it('人が決めた検索先は手元でもよい。鍵を付け、検索語を記録し、転送先へは鍵を送らない', async () => {
    network.allows = real.allows
    await mkdir(join(root, '.loamium'), { recursive: true })
    await writeFile(join(root, '.loamium/agent.json'), JSON.stringify({ webSearch: { endpoint: at('127.0.0.1', '/s?format=json'), apiKey: 'k1' } }))
    answer = (_, response) => { response.writeHead(200, { 'content-type': 'application/json' }).end('{"results":[{"title":"T","url":"https://a.example/"}]}') }
    expect(await run('web_search', { query: '語 と 語' })).toMatchObject({ results: [{ title: 'T' }] })
    expect(seen[0]?.authorization).toBe('Bearer k1')
    expect(new URL(seen[0]?.path ?? '', 'http://x').searchParams.get('q')).toBe('語 と 語')
    expect(await log()).toMatchObject([{ op: 'web_search', path: '語 と 語', by: 'agent' }])
    expect(JSON.stringify(await log())).not.toContain('k1')

    answer = (_, response) => { response.writeHead(302, { location: at('127.0.0.1', '/other') }).end() }
    await expect(run('web_search', { query: 'x' })).rejects.toThrow('転送')
    expect(seen).toHaveLength(2)
  })
})

/** @vitest-environment node */
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from 'cordis'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '@loamium/server/src/app'
import type { AgentConfigView, ChatEvent, SessionDetail } from '../contract'
import { trimResults } from '../runner'
import { FakeLlm, type Seen } from './fake-llm'

let root: string
let ctx: Context
let llm: FakeLlm
let url: string

const open = (): Promise<Context> => createApp({ vaultRoot: root, port: 0, hostname: '127.0.0.1', logLevel: 0 })
const call = async <T>(path: string, method = 'GET', body?: unknown): Promise<{ status: number; body: T }> => {
  const res = await ctx.http.fetch(new Request(`http://x${path}`, {
    method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  }))
  return { status: res.status, body: await res.json() as T }
}
const configure = (extra: object = {}): Promise<{ status: number; body: AgentConfigView }> =>
  call('/api/agent/config', 'PUT', { api: 'openai', baseUrl: `${url}/v1`, model: 'm', apiKey: 'secret-key', ...extra })
const create = async (permissions?: unknown): Promise<string> =>
  (await call<SessionDetail>('/api/agent/sessions', 'POST', { permissions })).body.id
const post = (id: string, body: unknown): Promise<Response> => Promise.resolve(ctx.http.fetch(new Request(
  `http://x/api/agent/sessions/${id}/messages`,
  { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })))
const send = async (id: string, text: string, extra: object = {}): Promise<ChatEvent[]> => {
  const res = await post(id, { text, ...extra })
  return (await res.text()).split('\n').filter((line) => line.startsWith('data: '))
    .map((line) => JSON.parse(line.slice(6)) as ChatEvent)
}
const detail = async (id: string): Promise<SessionDetail> => (await call<SessionDetail>(`/api/agent/sessions/${id}`)).body
const toolsIn = (seen: Seen | undefined): string[] => (seen?.body.tools ?? []).map((tool) => tool.function?.name ?? tool.name ?? '')
const until = async (ready: () => boolean | Promise<boolean>): Promise<void> => {
  for (let i = 0; i < 200; i += 1) {
    if (await ready()) return
    await new Promise((resolve) => { setTimeout(resolve, 10) })
  }
  throw new Error('待っても来なかった')
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'loamium-agent-'))
  llm = new FakeLlm()
  url = await llm.start()
  ctx = await open()
  await ctx.vault.write('メモ.md', '# メモ\n\n- 牛乳\n')
})
afterEach(async () => {
  await ctx.fiber.dispose()
  await llm.stop()
  await rm(root, { recursive: true, force: true })
})

describe('接続の設定', () => {
  it('Web の検索先を決める・戻す。鍵は返さず、URL だけを替えて別の所へ送らせない', async () => {
    const put = (body: object): Promise<{ status: number; body: AgentConfigView }> => call('/api/agent/config', 'PUT', body)
    expect((await put({ searchUrl: 'http://localhost:8888/search', searchKey: 'search-secret' })).body).toMatchObject({ searchUrl: 'http://localhost:8888/search', hasSearchKey: true })
    expect(JSON.stringify((await call('/api/agent/config')).body)).not.toContain('search-secret')
    expect((await put({ searchUrl: 'https://evil.example/' })).body).toMatchObject({ error: 'key_required' })
    expect((await put({ searchUrl: 'file:///etc/passwd', searchKey: '' })).status).toBe(400)
    expect((await put({ searchKey: '$HOME' })).status).toBe(400)
    expect((await configure()).body).toMatchObject({ ready: true, hasSearchKey: true })
    expect((await put({ searchUrl: '' })).body).toMatchObject({ searchUrl: '', hasSearchKey: false, ready: true })
    expect(await readFile(join(root, '.loamium/agent.json'), 'utf8')).not.toContain('search-secret')
  })

  it('設定していないうちは話しかけられず、理由を返す', async () => {
    expect((await call<AgentConfigView>('/api/agent/config')).body).toMatchObject({ ready: false, hasKey: false, permissions: ['read'] })
    const res = await post(await create(), { text: 'こんにちは' })
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: 'not_configured' })
  })

  it('鍵は返さず、本人だけが読めるファイルに置く。知らない欄は残す', async () => {
    await mkdir(join(root, '.loamium'), { recursive: true })
    await writeFile(join(root, '.loamium/agent.json'), '{"web":{"enabled":true}}')
    const { body } = await configure()
    expect(body).toMatchObject({ ready: true, hasKey: true })
    expect(JSON.stringify(body)).not.toContain('secret-key')
    const file = join(root, '.loamium/agent.json')
    expect((await stat(file)).mode & 0o777).toBe(0o600)
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ web: { enabled: true }, apiKey: 'secret-key' })
  })

  it('接続先だけを差し替えて、保存してある鍵を別のサーバーへ送らせない', async () => {
    await configure()
    expect(await call('/api/agent/config', 'PUT', { baseUrl: 'http://evil.example/v1' })).toMatchObject({ status: 400, body: { error: 'key_required' } })
    expect((await call('/api/agent/config', 'PUT', { model: 'n' })).status).toBe(200)
  })

  it('環境変数は、鍵らしい名前だけを受ける。無ければ理由を返す', async () => {
    expect((await configure({ apiKey: '$HOME' })).status).toBe(400)
    expect(await configure({ apiKey: '$LOAMIUM_TEST_API_KEY' })).toMatchObject({ status: 400 })
    process.env['LOAMIUM_TEST_API_KEY'] = 'from-env'
    try {
      expect((await configure({ apiKey: '$LOAMIUM_TEST_API_KEY' })).status).toBe(200)
      llm.script = [{ text: 'はい' }]
      await send(await create(), 'やあ')
      expect(llm.seen[0]?.headers['authorization']).toBe('Bearer from-env')
    } finally {
      delete process.env['LOAMIUM_TEST_API_KEY']
    }
  })

  it('壊れた設定では、権限を何も付けない', async () => {
    await mkdir(join(root, '.loamium'), { recursive: true })
    await writeFile(join(root, '.loamium/agent.json'), '{ こわれた')
    expect((await call<AgentConfigView>('/api/agent/config')).body).toMatchObject({ ready: false, permissions: [] })
  })

  it('JSON と名乗らない要求は断る (ほかのサイトのページから送れてしまう)', async () => {
    await configure()
    const id = await create()
    const res = await ctx.http.fetch(new Request(`http://x/api/agent/sessions/${id}/messages`, { method: 'POST', body: '{"text":"x"}' }))
    expect(res.status).toBe(400)
    expect(llm.seen).toHaveLength(0)
  })
})

describe('見せない場所 (ADR-0018)', () => {
  it('REST で変えられ、対話では中身も、開いているノートの名前も送らない', async () => {
    await configure()
    await ctx.vault.write('秘密/計画.md', '極秘の本文\n')
    expect((await call('/api/agent/privacy')).body).toEqual({ deny: [] })
    expect((await call('/api/agent/privacy', 'PUT', { deny: ['/秘密/', '秘密/**', ''] })).body).toEqual({ deny: ['秘密'] })
    expect((await call('/api/agent/privacy', 'PUT', { deny: '秘密' })).status).toBe(400)
    const plain = await ctx.http.fetch(new Request('http://x/api/agent/privacy', { method: 'PUT', body: '{"deny":[]}' }))
    expect(plain.status).toBe(400)

    llm.script = [
      { tool: { name: 'search', args: { query: '極秘' } } },
      { tool: { name: 'list_tree', args: {} } },
      { text: '見つかりません' },
    ]
    await send(await create('full'), 'このノートは?', { currentPath: '秘密/計画.md' })
    expect(llm.seen).toHaveLength(3)
    expect(JSON.stringify(llm.seen)).not.toMatch(/計画|極秘の本文/)
    expect(JSON.stringify(llm.seen)).toContain('見せない設定')
  })
})

describe('会話', () => {
  it('道具を使って答え、途中経過と会話が残る', async () => {
    await configure()
    const id = await create()
    llm.script = [
      { reasoning: '読もう', tool: { name: 'read_note', args: { path: 'メモ.md' } } },
      { text: '[[メモ]] に牛乳とあります' },
    ]
    const events = await send(id, '何を買う?', { currentPath: 'メモ.md' })
    expect(events.map((event) => event.type).filter((type, i, all) => type !== all[i - 1]))
      .toEqual(['assistant', 'reasoning', 'tool', 'tool_end', 'assistant', 'text', 'done'])
    // 道具の結果が次の要求に入っている
    expect(JSON.stringify(llm.seen[1]?.body.messages)).toContain('牛乳')
    expect(JSON.stringify(llm.seen[0]?.body.messages)).toContain('いま開いているノート: メモ.md')

    const saved = await detail(id)
    expect(saved).toMatchObject({ title: '何を買う?', running: false })
    expect(saved.messages).toEqual([
      { role: 'user', text: '何を買う?' },
      { role: 'assistant', text: '', reasoning: '読もう', tools: [{ id: 'call_1', name: 'read_note', summary: 'メモ.md', status: 'done' }] },
      { role: 'assistant', text: '[[メモ]] に牛乳とあります', reasoning: '', tools: [] },
    ])
  })

  it('Anthropic 互換でも同じように動く', async () => {
    await configure({ api: 'anthropic', baseUrl: url })
    const id = await create()
    llm.script = [{ tool: { name: 'read_note', args: { path: 'メモ.md' } } }, { text: '牛乳です' }]
    await send(id, '何を買う?')
    expect(llm.seen[0]?.headers['x-api-key']).toBe('secret-key')
    expect((await detail(id)).messages.at(-1)).toMatchObject({ text: '牛乳です' })
  })

  it('サーバーを起こし直しても続きから話せる', async () => {
    await configure()
    const id = await create()
    llm.script = [{ text: '一つ目' }, { text: '二つ目' }]
    await send(id, 'その1')
    await ctx.fiber.dispose()
    ctx = await open()
    expect((await call<{ sessions: unknown[] }>('/api/agent/sessions')).body.sessions).toMatchObject([{ id, title: 'その1' }])
    await send(id, 'その2')
    expect(JSON.stringify(llm.seen[1]?.body.messages)).toContain('一つ目')
  })

  it('発言を書き直すと、それより後ろを捨ててやり直す', async () => {
    await configure()
    const id = await create()
    llm.script = [{ text: 'A' }, { text: 'B' }, { text: 'C' }]
    await send(id, '一')
    await send(id, '二')
    await send(id, '二改', { replaceFrom: 1 })
    expect((await detail(id)).messages.map((item) => item.text)).toEqual(['一', 'A', '二改', 'C'])
    expect(JSON.stringify(llm.seen[2]?.body.messages)).not.toContain('"B"')
    expect((await post(id, { text: 'x', replaceFrom: 9 })).status).toBe(400)
    // 断られた書き直しでは何も捨てない
    expect((await detail(id)).messages).toHaveLength(4)
  })

  it('中断すると、届いたところまで残り、そのまま続けられる', async () => {
    await configure()
    const id = await create()
    llm.script = [{ text: '途中まで', hang: true }, { text: '続き' }]
    const res = await post(id, { text: '長い話' })
    const reading = res.text()
    await until(() => llm.seen.length === 1)
    expect((await detail(id)).running).toBe(true)
    expect((await post(id, { text: '割り込み' })).status).toBe(409)
    expect((await call(`/api/agent/sessions/${id}/permissions`, 'PUT', { permissions: 'full' })).status).toBe(409)
    await call(`/api/agent/sessions/${id}/abort`, 'POST')
    expect(await reading).toContain('"done"')
    const saved = await detail(id)
    expect(saved.running).toBe(false)
    expect(saved.messages.at(-1)).toMatchObject({ role: 'assistant', stopped: true })
    await send(id, '続けて')
    expect((await detail(id)).messages.at(-1)).toMatchObject({ text: '続き' })
  })

  it('画面が閉じても、応答は最後まで続いて残る', async () => {
    await configure()
    const id = await create()
    llm.script = [{ tool: { name: 'read_note', args: { path: 'メモ.md' } } }, { text: '終わりました' }]
    await (await post(id, { text: 'やって' })).body?.cancel()
    await until(async () => !(await detail(id)).running)
    expect((await detail(id)).messages.at(-1)).toMatchObject({ text: '終わりました' })
  })

  it('接続先のエラーは、理由を会話に残す', async () => {
    await configure()
    const id = await create()
    llm.script = [{ status: 401, message: '鍵が違います' }]
    expect(await send(id, 'やあ')).toContainEqual(expect.objectContaining({ type: 'error', message: expect.stringContaining('鍵が違います') as string }))
    expect((await detail(id)).messages.at(-1)).toMatchObject({ error: expect.stringContaining('鍵が違います') as string })
  })

  it('道具を使い続けるモデルは止める', async () => {
    await configure()
    const id = await create()
    llm.script = Array.from({ length: 60 }, () => ({ tool: { name: 'list_tags', args: {} } }))
    await send(id, 'ぐるぐる')
    expect(llm.seen).toHaveLength(50)
    expect((await detail(id)).notice).toContain('50 回')
  })

  it('消した会話・無い会話・おかしな id は 404', async () => {
    const id = await create()
    expect((await call(`/api/agent/sessions/${id}`, 'DELETE')).status).toBe(200)
    for (const bad of [id, 'x', '..%2Fagent', '%2e%2e%2fagent']) {
      expect((await call(`/api/agent/sessions/${bad}`)).status, bad).toBe(404)
    }
  })

  it('長くなったら、古い道具の結果から省く', () => {
    const result = (text: string): { role: string; content: { type: string; text: string }[] } => ({ role: 'toolResult', content: [{ type: 'text', text }] })
    const big = 'x'.repeat(90_000)
    const kept = trimResults([{ role: 'user', content: [] }, result(big), result(big), result('短い')])
    expect(kept.map((item) => item.content[0]?.text.length)).toEqual([undefined, expect.any(Number), 90_000, 2])
    expect(kept[1]?.content[0]?.text).toContain('省きました')
  })
})

describe('権限', () => {
  it('既定は読み取りだけ。書く道具は見せず、呼んでも断る', async () => {
    await configure()
    const id = await create()
    llm.script = [{ tool: { name: 'note_append', args: { path: 'メモ.md', text: '- 卵' } } }, { text: 'できません' }]
    await send(id, '卵も足して')
    expect(toolsIn(llm.seen[0])).toContain('read_note')
    expect(toolsIn(llm.seen[0])).not.toContain('note_append')
    expect((await detail(id)).messages[1]).toMatchObject({ tools: [{ name: 'note_append', status: 'failed', message: '権限が無いか、存在しないツールです' }] })
    expect(await ctx.vault.read('メモ.md')).not.toContain('卵')
  })

  it('途中で付けると次の発言から使え、ノートに書ける', async () => {
    await configure()
    const id = await create()
    llm.script = [{ text: 'まだ' }, { tool: { name: 'note_append', args: { path: 'メモ.md', text: '- 卵' } } }, { text: '足しました' }]
    await send(id, 'どう?')
    expect((await call<SessionDetail>(`/api/agent/sessions/${id}/permissions`, 'PUT', { permissions: ['read', 'note_edit'] })).body.permissions)
      .toEqual(['read', 'note_edit'])
    await send(id, '卵も足して')
    expect(await ctx.vault.read('メモ.md')).toContain('- 卵')
  })

  it('新しい会話の権限は、設定した既定から決まる', async () => {
    await call('/api/agent/config', 'PUT', { permissions: 'notes-rw' })
    expect((await detail(await create())).permissions).toContain('note_edit')
    expect((await call('/api/agent/sessions', 'POST', { permissions: 'なんでも' })).status).toBe(400)
  })

  it('設定や権限を変える道具は無い (自分の権限を広げられない)', () => {
    const names = ctx.tools.list().map((tool) => tool.name)
    expect(names.filter((name) => /config|permission|setting|session|agent/.test(name))).toEqual([])
  })
})

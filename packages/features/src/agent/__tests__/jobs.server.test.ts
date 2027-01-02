/** @vitest-environment node */
/** 定期実行の約束: さかのぼって動かさない / 逃した分は 1 回だけ / 付けた権限より広げない / 人の会話を消さない */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ServerMode } from '@loamium/shared'
import type { Context } from 'cordis'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '@loamium/server/src/app'
import { JOB_KEEP, type AgentJobsView, type AgentJobView, type SessionDetail, type SessionSummary } from '../contract'
import { JobScheduler } from '../jobs'
import { AgentRunner } from '../runner'
import { FakeLlm } from './fake-llm'

let root: string
let ctx: Context
let llm: FakeLlm
let jobs: JobScheduler

const open = (mode: ServerMode = 'full'): Promise<Context> => createApp({ vaultRoot: root, port: 0, hostname: '127.0.0.1', logLevel: 0, mode })
const call = async <T>(path: string, method = 'GET', body?: unknown): Promise<{ status: number; body: T }> => {
  const res = await ctx.http.fetch(new Request(`http://x${path}`, {
    method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  }))
  return { status: res.status, body: await res.json() as T }
}
const job = (extra: object = {}): object => ({ name: '朝', schedule: '0 7 * * *', prompt: 'まとめて', permissions: ['read', 'note_create'], ...extra })
const add = (extra: object = {}): Promise<{ status: number; body: AgentJobView }> => call('/api/agent/jobs', 'POST', job(extra))
const one = (name: string, method: string, body?: unknown): Promise<{ status: number; body: AgentJobView & { error?: string; message?: string } }> =>
  call(`/api/agent/jobs/${encodeURIComponent(name)}`, method, body)
const list = async (): Promise<AgentJobView[]> => (await call<AgentJobsView>('/api/agent/jobs')).body.jobs
const sessions = async (): Promise<SessionSummary[]> => (await call<{ sessions: SessionSummary[] }>('/api/agent/sessions')).body.sessions
const detail = async (id: string | undefined): Promise<SessionDetail> => (await call<SessionDetail>(`/api/agent/sessions/${id ?? ''}`)).body
const file = (name: string): string => join(root, '.loamium', name)
const put = (name: string, value: unknown): Promise<void> => writeFile(file(name), JSON.stringify(value))
/** 前に見たのが `days` 日前だったことにする */
const since = (days: number, name = '朝'): Promise<void> => put('agent-jobs-state.json', { [name]: { from: new Date(Date.now() - days * 86_400_000).toISOString() } })
const until = async (ready: () => boolean | Promise<boolean>): Promise<void> => {
  for (let i = 0; i < 300; i += 1) {
    if (await ready()) return
    await new Promise((resolve) => { setTimeout(resolve, 10) })
  }
  throw new Error('待っても来なかった')
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'loamium-jobs-'))
  llm = new FakeLlm()
  const url = await llm.start()
  await mkdir(join(root, '.loamium'))
  await put('agent.json', { api: 'openai', baseUrl: `${url}/v1`, model: 'm', permissions: ['read', 'journal_append'] })
  ctx = await open()
  jobs = new JobScheduler(ctx, new AgentRunner(ctx))
})
afterEach(async () => {
  await ctx.fiber.dispose()
  await llm.stop()
  await rm(root, { recursive: true, force: true })
})

describe('予定を決める', () => {
  it('足す・変える・名前を変える・消す。権限を省くと、新しい会話と同じ既定になる', async () => {
    expect((await add({ permissions: undefined })).body).toMatchObject({ name: '朝', enabled: true, running: false, permissions: ['read', 'journal_append'], maxTurns: 20, timeoutSec: 300, nextRunAt: expect.any(String) as string })
    expect((await add()).status).toBe(409)
    await add({ name: '夜' })
    expect((await one('朝', 'PUT', { enabled: false })).body).toMatchObject({ prompt: 'まとめて', enabled: false })
    expect((await one('朝', 'PUT', { name: '夜' })).status).toBe(409)
    expect((await one('朝', 'PUT', { name: '昼 / x' })).status).toBe(400)
    expect((await one('朝', 'PUT', { name: '昼' })).body.nextRunAt).toBeUndefined()
    expect((await list()).map(({ name }) => name)).toEqual(['昼', '夜'])
    expect((await one('昼', 'DELETE')).status).toBe(200)
    expect((await one('昼', 'DELETE')).status).toBe(404)
    expect(Object.keys(JSON.parse(await readFile(file('agent-jobs-state.json'), 'utf8')) as object)).toEqual(['夜'])
  })

  it.each([{ schedule: '0 25 * * *' }, { schedule: 5 }, { prompt: ' ' }, { name: '' }, { permissions: 'root' }, { maxTurns: 0 }, { timeoutSec: 99_999 }, { enabled: 'yes' }])(
    '読めないものは断る: %j', async (extra) => {
      expect((await add(extra)).status).toBe(400)
      expect(await list()).toEqual([])
    })

  it('旧版のファイルを読む。権限が無ければ読み取りだけ、まとめて付けても Web は付かない', async () => {
    await put('agent-jobs.json', [{ name: 'daily', schedule: '0 8 * * *', prompt: 'x' }, { name: 'all', schedule: '0 8 * * *', prompt: 'x', permissions: 'full', enabled: false }])
    const [daily, all] = await list()
    expect(daily).toMatchObject({ permissions: ['read'], enabled: true })
    expect(all?.permissions).toContain('note_delete')
    expect(all?.permissions).not.toContain('web')
  })

  it('壊れたファイルは上書きせず、どれも動かさない', async () => {
    await put('agent-jobs.json', [job(), { name: 'だめ' }])
    expect((await call<AgentJobsView>('/api/agent/jobs')).body).toMatchObject({ jobs: [], problem: expect.stringContaining('2 件目') as string })
    expect((await add({ name: '別' })).status).toBe(400)
    await expect(jobs.tick(new Date())).rejects.toThrow('2 件目')
    expect(JSON.parse(await readFile(file('agent-jobs.json'), 'utf8'))).toHaveLength(2)
    expect(llm.seen).toHaveLength(0)
  })

  it('JSON と名乗らない要求は断る (ほかのサイトのページから動かされない)', async () => {
    await add()
    for (const path of ['/api/agent/jobs', `/api/agent/jobs/${encodeURIComponent('朝')}/run`]) {
      expect((await ctx.http.fetch(new Request(`http://x${path}`, { method: 'POST', body: JSON.stringify(job({ name: 'b' })) }))).status).toBe(400)
    }
    expect(await list()).toHaveLength(1)
    expect(llm.seen).toHaveLength(0)
  })
})

describe('時刻が来たら', () => {
  it('作る前・止めていた間・書き換える前の予定は動かさない', async () => {
    await add({ schedule: '* * * * *' })
    await jobs.tick(new Date())
    await since(3)
    await one('朝', 'PUT', { enabled: false })
    await jobs.tick(new Date())
    await one('朝', 'PUT', { enabled: true })
    await jobs.tick(new Date())
    await since(3)
    await one('朝', 'PUT', { schedule: '*/2 * * * *' })
    await jobs.tick(new Date())
    // 手で書いたファイルは、初めて見たときから
    await put('agent-jobs-state.json', {})
    await jobs.tick(new Date())
    expect(llm.seen).toHaveLength(0)
    await jobs.tick(new Date(Date.now() + 130_000))
    expect(llm.seen).toHaveLength(1)
  })

  it('止まっていた間に何回過ぎていても 1 回だけ。起動し直しても繰り返さない', async () => {
    await add()
    await since(5)
    llm.script = [{ tool: { name: 'note_create', args: { path: '朝のまとめ.md', content: '# まとめ\n' } } }, { text: '書きました' }]
    await jobs.tick(new Date())
    await jobs.tick(new Date())
    const again = new JobScheduler(ctx, new AgentRunner(ctx))
    await again.tick(new Date())
    expect(llm.seen).toHaveLength(2)
    expect(await ctx.vault.read('朝のまとめ.md')).toBe('# まとめ\n')

    const [view] = await list()
    expect(view).toMatchObject({ running: false, last: { result: 'ok' } })
    expect(new Date(view?.nextRunAt ?? 0).getTime()).toBeGreaterThan(Date.now())
    const session = await detail(view?.last?.sessionId)
    expect(session).toMatchObject({ title: '朝', permissions: ['read', 'note_create'] })
    // 予定の時刻は AI にだけ伝え、画面では頼んだ文だけを見せる
    expect(session.messages[0]).toEqual({ role: 'user', text: 'まとめて' })
    expect(JSON.stringify(llm.seen[0]?.body.messages)).toMatch(/定期実行「朝」.*まとめて 1 回だけ/)
    expect(await readFile(file('audit.log'), 'utf8')).toMatch(/"op":"agent_job".*"result":"ok"/)
  })

  it('付けた権限の外はできない。失敗した予定があっても、次の予定は動く', async () => {
    await add({ permissions: ['read'] })
    await add({ name: '次' })
    const from = new Date(Date.now() - 3 * 86_400_000).toISOString()
    await put('agent-jobs-state.json', { 朝: { from }, 次: { from } })
    llm.script = [{ tool: { name: 'note_create', args: { path: 'x.md', content: 'x' } } }, { status: 401, message: 'no' }, { text: 'ok' }]
    await jobs.tick(new Date())
    expect(await ctx.vault.exists('x.md')).toBe(false)
    expect(await list()).toMatchObject([{ last: { result: 'error', error: expect.stringContaining('API キー') as string } }, { last: { result: 'ok' } }])
  })

  it('時間か手順の上限で止め、理由を残す', async () => {
    await add({ maxTurns: 2 })
    await since(2)
    llm.script = Array.from({ length: 5 }, () => ({ tool: { name: 'list_notes', args: {} } }))
    await jobs.tick(new Date())
    expect(llm.seen).toHaveLength(2)
    expect((await list())[0]?.last).toMatchObject({ result: 'aborted', error: expect.stringContaining('2 回') as string })

    const runner = new AgentRunner(ctx)
    llm.script = [{ hang: true }]
    const { id } = (await call<SessionDetail>('/api/agent/sessions', 'POST', {})).body
    expect(await runner.unattended(id, 'x', { note: '', maxTurns: 5, timeoutSec: 0.2 })).toMatchObject({ result: 'timeout' })
  })

  it('つながらない・設定が無いときも、記録して次の予定を待つ', async () => {
    await add()
    await since(2)
    await put('agent.json', {})
    await jobs.tick(new Date())
    await jobs.tick(new Date())
    expect((await list())[0]?.last).toMatchObject({ result: 'error', error: expect.stringContaining('接続先') as string })
    expect((await sessions())).toHaveLength(1)
  })

  it('途中でサーバーが落ちた分は、そう見せて、繰り返さない', async () => {
    await add()
    await put('agent-jobs-state.json', { 朝: { from: new Date().toISOString(), lastRunAt: new Date().toISOString(), lastResult: null } })
    await jobs.tick(new Date())
    expect(llm.seen).toHaveLength(0)
    expect((await list())[0]?.last).toMatchObject({ result: 'aborted', error: expect.stringContaining('サーバーが止まりました') as string })
  })
})

describe('今すぐ動かす', () => {
  const run = (): Promise<{ status: number; body: { sessionId: string; error?: string } }> => call(`/api/agent/jobs/${encodeURIComponent('朝')}/run`, 'POST', {})

  it('止めている予定も動かせる。動いている間は重ねない。会話から止められる', async () => {
    await add({ enabled: false })
    llm.script = [{ hang: true }]
    const { body: { sessionId } } = await run()
    expect((await list())[0]).toMatchObject({ running: true })
    expect((await run()).status).toBe(409)
    expect((await one('朝', 'PUT', { name: '昼' })).status).toBe(409)
    await until(() => llm.seen.length === 1)
    await call(`/api/agent/sessions/${sessionId}/abort`, 'POST')
    await until(async () => (await list())[0]?.running === false)
    expect((await list())[0]?.last).toMatchObject({ result: 'aborted', sessionId })
  })

  it('接続先が無ければ、会話を作らずに断る', async () => {
    await add()
    await put('agent.json', {})
    expect(await run()).toMatchObject({ status: 400, body: { error: 'not_configured' } })
    expect(await sessions()).toEqual([])
  })

  it('動いている間に消した予定は、記録に戻ってこない', async () => {
    await add()
    llm.script = [{ hang: true }]
    const { body: { sessionId } } = await run()
    await until(() => llm.seen.length === 1)
    await one('朝', 'DELETE')
    await call(`/api/agent/sessions/${sessionId}/abort`, 'POST')
    await until(async () => (await readFile(file('audit.log'), 'utf8')).includes('"agent_job"'))
    expect(JSON.parse(await readFile(file('agent-jobs-state.json'), 'utf8'))).toEqual({})
  })

  it('会話は新しいものだけ残す。人が続きを話した会話と、人の会話は消さない', async () => {
    await add()
    const mine = (await call<SessionDetail>('/api/agent/sessions', 'POST', {})).body.id
    const first = (await run()).body.sessionId
    await until(async () => (await list())[0]?.running === false)
    await (await ctx.http.fetch(new Request(`http://x/api/agent/sessions/${first}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"text":"続けて"}' }))).text()
    for (let i = 0; i < JOB_KEEP + 2; i += 1) {
      await run()
      await until(async () => (await list())[0]?.running === false)
    }
    const ids = (await sessions()).map(({ id }) => id)
    expect(ids).toHaveLength(JOB_KEEP + 2)
    expect(ids).toEqual(expect.arrayContaining([mine, first]))
  })
})

describe('サーバーのモード', () => {
  it('読み取り専用では、次の時刻を出さない (動かさないので)', async () => {
    await add()
    await ctx.fiber.dispose()
    ctx = await open('read-only')
    expect((await list())[0]).not.toHaveProperty('nextRunAt')
    expect((await one('朝', 'PUT', { enabled: false })).status).toBe(403)
  })
})

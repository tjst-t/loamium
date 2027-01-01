/** @vitest-environment node */
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from 'cordis'
import { formatJournalDate, journalPath } from '@loamium/shared'
import { createApp } from '@loamium/server/src/app'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FakeLlm, type Seen } from '../../agent/__tests__/fake-llm'
import type { CommandListResponse, RunResponse } from '../contract'

const SAMPLES = join(import.meta.dirname, '../../../../server/src/samples/system')

let root: string
let ctx: Context
let llm: FakeLlm
const request = (path: string, body?: unknown, method = 'POST'): Promise<Response> => Promise.resolve(ctx.http.fetch(new Request(`http://x${path}`, {
  ...(body === undefined ? {} : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
})))
const run = async (id: string, params: Record<string, string> = {}): Promise<RunResponse> =>
  await (await request('/api/commands/run', { id, params })).json() as RunResponse
const define = (id: string, yaml: string): Promise<void> => writeFile(join(root, `system/commands/${id}.yaml`), yaml)
const file = (path: string): Promise<string> => readFile(join(root, path), 'utf8')
const today = (): string => journalPath(formatJournalDate(new Date()))
const toolsIn = (seen: Seen | undefined): string[] => (seen?.body.tools ?? []).map((tool) => tool.function?.name ?? '')
const configure = async (): Promise<void> => {
  expect((await request('/api/agent/config', { api: 'openai', baseUrl: `${url}/v1`, model: 'm', permissions: 'full' }, 'PUT')).status).toBe(200)
}
const until = async (ready: () => boolean): Promise<void> => {
  for (let i = 0; i < 300 && !ready(); i += 1) await new Promise((resolve) => { setTimeout(resolve, 10) })
  expect(ready()).toBe(true)
}
let url: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'loamium-agent-run-'))
  await cp(SAMPLES, join(root, 'system'), { recursive: true })
  await writeFile(join(root, '定例.md'), '# 定例\n\n- A 案に決めた\n')
  llm = new FakeLlm()
  url = await llm.start()
  ctx = await createApp({ vaultRoot: root, port: 0, hostname: '127.0.0.1', logLevel: 0 })
})
afterEach(async () => {
  await ctx.fiber.dispose()
  await llm.stop()
  await rm(root, { recursive: true, force: true })
})

describe('agent-run', () => {
  it('接続先が無いうちは理由を出し、前の手順も行わない', async () => {
    await define('mix', 'steps:\n  - { kind: note-create, target: 一, content: x }\n  - { kind: agent-run, prompt: 調べて }')
    const { commands } = await (await request('/api/commands')).json() as CommandListResponse
    expect(commands.find((item) => item.id === 'mix')).toMatchObject({ agent: true, problem: expect.stringContaining('接続先') as string })
    expect((await request('/api/commands/run', { id: 'mix', params: {} })).status).toBe(400)
    await expect(file('一.md')).rejects.toThrow()
  })

  it('サンプルの議事録まとめで、今日のジャーナルに要約が入る', async () => {
    await configure()
    llm.script = [
      { tool: { name: 'read_note', args: { path: '定例.md' } } },
      { tool: { name: 'journal_append', args: { text: '- 決定: A 案', section: '議事録' } } },
      { text: '[[定例]] をまとめました' },
    ]
    const result = await run('meeting-summary', { source: '定例' })
    expect(result).toEqual({ ok: true, results: [{ kind: 'agent-run', status: 'done', path: today(), message: '[[定例]] をまとめました' }] })
    expect(await file(today())).toMatch(/## 議事録\n\n- 決定: A 案/)
    expect(JSON.stringify(llm.seen[0]?.body.messages)).toContain('ノート「定例」の内容を読み')
  })

  it('permissions を書かなければ、エージェントの既定が full でも読み取りだけ', async () => {
    await configure()
    await define('peek', 'steps: [{ kind: agent-run, prompt: 書いて }]')
    llm.script = [{ tool: { name: 'note_create', args: { path: '勝手.md', content: 'x' } } }, { text: '書けませんでした' }]
    expect(await run('peek')).toEqual({ ok: true, results: [{ kind: 'agent-run', status: 'done', message: '書けませんでした' }] })
    expect(toolsIn(llm.seen[0])).toContain('read_note')
    expect(toolsIn(llm.seen[0])).not.toContain('note_create')
    await expect(file('勝手.md')).rejects.toThrow()
  })

  it('接続先のエラーと回数の上限は失敗にして、後ろの手順は行わない', async () => {
    await configure()
    await define('two', 'steps:\n  - { kind: agent-run, prompt: a, maxTurns: 2 }\n  - { kind: note-create, target: 二, content: x }')
    llm.script = [{ status: 401, message: 'bad key' }]
    expect(await run('two')).toMatchObject({ ok: false, results: [{ status: 'failed', message: expect.stringContaining('API キー') as string }, { status: 'waiting' }] })
    const read = { tool: { name: 'read_note', args: { path: '定例.md' } } }
    llm.script = [read, read, read]
    expect(await run('two')).toMatchObject({ ok: false, results: [{ status: 'failed', message: expect.stringContaining('2 回') as string }, { status: 'waiting' }] })
    expect(llm.script).toHaveLength(1)
    await expect(file('二.md')).rejects.toThrow()
  })

  it('呼んだ側が切ると中止し、後ろの手順は行わない', async () => {
    await configure()
    await define('long', 'steps:\n  - { kind: agent-run, prompt: a }\n  - { kind: note-create, target: 二, content: x }')
    llm.script = [{ text: '考え中', hang: true }]
    const res = await request('/api/commands/run', { id: 'long', params: {} })
    await until(() => llm.seen.length === 1)
    await res.body?.cancel()
    await until(() => llm.dropped === 1)
    await new Promise((resolve) => { setTimeout(resolve, 50) })
    await expect(file('二.md')).rejects.toThrow()
  })

  it('timeoutSec を過ぎたら止める', { timeout: 15_000 }, async () => {
    await configure()
    await define('slow', 'steps: [{ kind: agent-run, prompt: a, timeoutSec: 10 }]')
    llm.script = [{ text: '考え中', hang: true }]
    expect(await run('slow')).toMatchObject({ ok: false, results: [{ status: 'failed', message: expect.stringContaining('10 秒') as string }] })
  })

  it('エージェントからは実行できない (手順に書いた強い権限を借りられる)', async () => {
    await configure()
    expect(await ctx.tools.invoke('commands_list', {}, ['read'])).toMatchObject({
      commands: expect.arrayContaining([expect.objectContaining({ id: 'meeting-summary', problem: expect.stringContaining('エージェントからは') as string })]) as unknown,
    })
    await expect(ctx.tools.invoke('command_run', { id: 'meeting-summary', params: { source: '定例' } }, ['command_run'])).rejects.toThrow('エージェントからは')
    expect(llm.seen).toHaveLength(0)
  })
})

import { mkdtemp, readdir, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from 'cordis'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CAPABILITIES, grantsInMode, parseServerMode, resolveJournalDate, type ServerMode } from '@loamium/shared'
import { createApp } from '../app'

const ALL = CAPABILITIES.map((item) => item.id)
const FILES: Record<string, string> = {
  'a.md': '---\nk: 1\n---\n\n# a\n\n- [ ] 牛乳\n\n[[b]]\n',
  'b.md': '# b\n',
  'ゆるい.md': '*   x\n',
  '図.png': 'png',
  'system/smart-folders/s.yaml': 'title: S\nquery: LIST\n',
  'system/templates/t.md': '# t\n',
  'system/commands/add.yaml': 'name: 足す\nsteps:\n  - { kind: journal-append, content: "- 済み" }\n',
  'system/commands/mixed.yaml': 'name: 混ざり\nsteps:\n  - { kind: journal-append, content: "- 途中" }\n  - { kind: note-patch, target: b.md, old: b, new: c }\n',
}
let root: string
let ctx: Context | undefined

async function fill(): Promise<void> {
  for (const [path, text] of Object.entries({ ...FILES, '.loamium/agent-jobs.json': '[{"name":"朝","schedule":"0 7 * * *","prompt":"x"}]' })) {
    await mkdir(join(root, path, '..'), { recursive: true })
    await writeFile(join(root, path), text)
  }
}
async function start(mode: ServerMode): Promise<void> {
  ctx = await createApp({ vaultRoot: root, port: 0, hostname: '127.0.0.1', logLevel: 0, mode })
}
async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: Record<string, unknown> }> {
  if (ctx === undefined) throw new Error('まだ起動していない')
  const text = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
  const res = await ctx.http.fetch(new Request(`http://x${encodeURI(path)}`, {
    method, ...(text === undefined ? {} : { body: text, headers: { 'content-type': 'application/json', ...headers } }),
  }))
  const raw = await res.text()
  try { return { status: res.status, body: JSON.parse(raw) as Record<string, unknown> } } catch { return { status: res.status, body: {} } }
}
/** `.loamium` を除く全部のファイル */
async function snapshot(): Promise<Record<string, string>> {
  const found = await readdir(root, { recursive: true, withFileTypes: true })
  const files = found.filter((item) => item.isFile()).map((item) => join(item.parentPath, item.name)).filter((path) => !path.includes('.loamium'))
  return Object.fromEntries(await Promise.all(files.sort().map(async (path) => [path, await readFile(path, 'utf8')] as const)))
}
const denied = async (): Promise<Record<string, unknown>[]> => (await readFile(join(root, '.loamium/audit.log'), 'utf8')).trim().split('\n')
  .map((line) => JSON.parse(line) as Record<string, unknown>).filter((entry) => 'denied' in entry)

/** 今あるものを変える・消す要求 */
const CHANGES: [string, string, unknown?][] = [
  ['POST', '/api/notes/a.md', '# 上書き'],
  ['DELETE', '/api/notes/a.md'],
  ['POST', '/api/move', { from: 'b.md', to: 'c.md' }],
  ['POST', '/api/patch', { path: 'b.md', old: 'b', new: 'c' }],
  ['PUT', '/api/properties', { path: 'a.md', key: 'k', type: 'text', value: '2' }],
  ['PUT', '/api/property-types', { key: 'k', type: 'select' }],
  ['PUT', '/api/settings/general', { theme: 'dark' }],
  ['PUT', '/api/tasks/vocab', { status: [{ key: 'now', label: 'いま' }] }],
  ['PUT', '/api/bookmarks', { path: 'a.md', bookmark: true }],
  ['PATCH', '/api/tasks', { path: 'a.md', line: 6, checked: true }],
  ['DELETE', '/api/files/図.png'],
  ['DELETE', '/api/folders/system'],
  ['POST', '/api/smart-folders', { id: 's', name: 'T', query: 'LIST' }],
  ['PUT', '/api/smart-folders/order', { ids: ['s'] }],
  ['DELETE', '/api/smart-folders/s'],
  ['POST', '/api/vault/fmt'],
  ['POST', '/api/vault/seed', { force: true }],
  ['POST', '/api/commands/run', { id: 'mixed' }],
  ['PUT', '/api/agent/config', { permissions: 'full' }],
  ['PUT', '/api/agent/privacy', { deny: [] }],
  ['POST', '/api/agent/jobs', { name: '夜', schedule: '0 7 * * *', prompt: 'x' }],
  ['PUT', '/api/agent/jobs/朝', { enabled: false }],
  ['DELETE', '/api/agent/jobs/朝'],
]
/** 新しく作る・足す要求 */
const ADDS: [string, string, unknown?][] = [
  ['PUT', '/api/notes/新しい.md', '# 新しい'],
  ['POST', '/api/notes/新しい2.md', '# 新しい'],
  ['POST', '/api/append', { path: 'b.md', text: '- 足す' }],
  ['POST', '/api/append', { path: 'b.md', text: '- 先頭', at: 'top' }],
  ['POST', '/api/journal/append', { text: '- メモ', section: 'ログ' }],
  ['POST', '/api/folders/箱'],
  ['POST', '/api/copy', { path: 'a.md' }],
  ['POST', '/api/files/新.png', 'png'],
  ['POST', '/api/smart-folders', { name: '新しいの', query: 'LIST' }],
  ['POST', '/api/smart-folders', { pin: 'a.md' }],
  ['POST', '/api/templates/instantiate', { name: 't' }],
  ['POST', '/api/commands/run', { id: 'add' }],
  ['POST', '/api/vault/seed'],
]

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'loamium-mode-'))
  await fill()
})
afterEach(async () => {
  await ctx?.fiber.dispose()
  ctx = undefined
  await rm(root, { recursive: true, force: true })
})

describe('LOAMIUM_MODE の読み方', () => {
  it('無ければ full。知らない値は通さない', () => {
    expect([undefined, '', ' read-only ', 'append-only', 'full'].map(parseServerMode)).toEqual(['full', 'full', 'read-only', 'append-only', 'full'])
    expect(['readonly', 'READ-ONLY', 'none'].map(parseServerMode)).toEqual([null, null, null])
  })

  it('エージェントの権限は、付けたものとモードの両方にあるものだけ', () => {
    expect(grantsInMode(ALL, 'full')).toEqual(ALL)
    // Web を読むことは vault に書かないので、モードでは止めない (付けるかどうかは人が決める)
    expect(grantsInMode(ALL, 'read-only')).toEqual(['read', 'web'])
    expect(grantsInMode(['read'], 'read-only')).toEqual(['read'])
    expect(grantsInMode(['journal_append', 'note_edit', 'note_delete'], 'append-only')).toEqual(['journal_append'])
  })
})

describe('full', () => {
  it('下で断っている要求は、どれも制限が無ければ通る', async () => {
    for (const [method, path, body] of [...ADDS, ...CHANGES]) {
      await rm(root, { recursive: true, force: true })
      await fill()
      await start('full')
      expect((await call(method, path, body)).status, `${method} ${path}`).toBe(200)
      await ctx?.fiber.dispose()
    }
  })
})

describe('read-only', () => {
  beforeEach(() => start('read-only'))

  it('書く要求は全部 403 で、ファイルは何も変わらない。断ったことは残る', async () => {
    const before = await snapshot()
    for (const [method, path, body] of [...CHANGES, ...ADDS]) {
      expect(await call(method, path, body), `${method} ${path}`).toMatchObject({ status: 403, body: { error: 'forbidden', message: expect.stringContaining('read-only') as string } })
    }
    expect(await snapshot()).toEqual(before)
    expect(await denied()).toHaveLength(CHANGES.length + ADDS.length)
    expect((await denied())[0]).toMatchObject({ op: 'write', path: 'a.md', denied: expect.stringContaining('読み取り専用') as string })
  })

  it('読むのと、書かない POST は通る', async () => {
    for (const [method, path, body] of [
      ['GET', '/api/notes/a.md'], ['GET', '/api/tree'], ['GET', '/api/search?q=b'], ['POST', '/api/query', { query: 'LIST' }],
      ['POST', '/api/vault/fmt?dry-run=1'], ['GET', '/api/commands'], ['GET', '/api/agent/config'],
    ] as [string, string, unknown?][]) expect((await call(method, path, body)).status, path).toBe(200)
    expect((await call('GET', '/api/health')).body).toMatchObject({ mode: 'read-only' })
    expect((await call('GET', '/api/features')).body).toMatchObject({ mode: 'read-only' })
  })

  it('無い日のジャーナルは、作らずに中身の見本を返す', async () => {
    const before = await snapshot()
    const { status, body } = await call('GET', '/api/journal')
    expect(status).toBe(200)
    expect(body).toMatchObject({ date: resolveJournalDate(undefined), created: false })
    expect(await snapshot()).toEqual(before)
  })

  it('スマートコマンドは、実行できない理由つきで出る', async () => {
    const { commands } = (await call('GET', '/api/commands')).body as { commands: { problem?: string }[] }
    expect(commands.map((item) => item.problem?.includes('read-only'))).toEqual([true, true])
  })

  it('エージェントと話す準備はできる。書くツールは、権限があっても断る', async () => {
    expect((await call('POST', '/api/agent/sessions', { permissions: 'full' })).status).toBe(200)
    await expect(ctx?.tools.invoke('note_create', { path: 'x.md' }, ALL)).rejects.toThrow('LOAMIUM_MODE=read-only')
    expect(await ctx?.tools.invoke('read_note', { path: 'b.md' }, ALL)).toMatchObject({ content: '# b\n' })
    expect(await denied()).toMatchObject([{ op: 'note_create' }])
  })
})

describe('append-only', () => {
  beforeEach(() => start('append-only'))

  it('今あるものを変える要求は全部 403 で、ファイルは何も変わらない', async () => {
    const before = await snapshot()
    for (const [method, path, body] of CHANGES) {
      expect(await call(method, path, body), `${method} ${path}`).toMatchObject({ status: 403, body: { error: 'forbidden' } })
    }
    // 途中まで書いて止まらない (mixed の 1 つ目は足すだけの手順)
    expect(await snapshot()).toEqual(before)
    expect(await denied()).toHaveLength(CHANGES.length)
  })

  it('作る・足す要求は通り、前からある行は残る', async () => {
    for (const [method, path, body] of ADDS) expect((await call(method, path, body)).status, `${method} ${path}`).toBe(200)
    const after = await snapshot()
    expect(after[join(root, 'b.md')]).toContain('# b\n')
    expect(after[join(root, 'b.md')]).toContain('- 足す')
    for (const path of Object.keys(FILES).filter((name) => name !== 'b.md')) expect(after[join(root, path)], path).toBe(FILES[path])
  })

  it('同じ名前で作り直しても、上書きにはならない', async () => {
    expect((await call('PUT', '/api/notes/b.md', '# 別')).status).toBe(409)
    expect((await call('POST', '/api/files/図.png', 'other')).body).toMatchObject({ path: expect.not.stringMatching(/^図\.png$/) as string })
    expect(await readFile(join(root, 'b.md'), 'utf8')).toBe('# b\n')
  })

  it('エージェントは、足せるが直せない', async () => {
    await ctx?.tools.invoke('journal_append', { text: '- x' }, ALL)
    for (const [name, args] of [['note_patch', { path: 'b.md', old: 'b', new: 'c' }], ['note_delete', { path: 'b.md' }], ['command_run', { id: 'mixed' }]] as const) {
      await expect(ctx?.tools.invoke(name, args, ALL), name).rejects.toThrow('append-only')
    }
    expect(await readFile(join(root, 'b.md'), 'utf8')).toBe('# b\n')
  })
})

describe('断った操作の記録', () => {
  it('権限の無いエージェントの操作も残る', async () => {
    await start('full')
    await expect(ctx?.tools.invoke('note_delete', { path: 'b.md' }, ['read'])).rejects.toThrow('権限がありません')
    await expect(ctx?.tools.invoke('write_note', { path: 'system/commands/add.yaml', content: 'x' }, ALL)).rejects.toThrow('設定の置き場')
    expect(await denied()).toMatchObject([
      { op: 'note_delete' }, { op: 'write', path: 'system/commands/add.yaml', by: 'agent' },
    ])
  })
})

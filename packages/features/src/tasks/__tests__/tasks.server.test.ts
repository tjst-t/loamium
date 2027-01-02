/** @vitest-environment node */
/**
 * タスク (task #19 / ADR-0029)。
 * 肝は **語彙をコードに埋めない**ことと、完了と status が互いに追従すること。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtemp, rm, readFile, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from 'cordis'
import { createApp } from '@loamium/server/src/app'

let root: string
let ctx: Context
const call = (path: string, init?: RequestInit): Promise<Response> =>
  ctx.http.fetch(new Request(`http://test${path}`, init)) as Promise<Response>
const patch = (body: unknown): Promise<Response> => call('/api/tasks', {
  method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
})
const read = (): Promise<string> => readFile(join(root, 'やること.md'), 'utf8')

const NOTE = [
  '# やること',
  '',
  '- [ ] 資料を集める',
  '- [ ] レビュー [status:: progress] [priority:: high]',
  '',
].join('\n')

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'loamium-tasks-'))
  await writeFile(join(root, 'やること.md'), NOTE)
  ctx = await createApp({ vaultRoot: root, port: 0, hostname: '127.0.0.1', logLevel: 0 })
})
afterEach(async () => {
  await ctx.fiber.dispose()
  await rm(root, { recursive: true, force: true })
})

describe('REST: tasks', () => {
  it('タスクを行番号つきで返す', async () => {
    const body = (await (await call('/api/tasks')).json()) as { tasks: unknown[] }
    expect(body.tasks).toEqual([
      { path: 'やること.md', line: 2, checked: false, text: '資料を集める', fields: {}, raw: '- [ ] 資料を集める' },
      {
        path: 'やること.md', line: 3, checked: false, text: 'レビュー', fields: { status: 'progress', priority: 'high' },
        raw: '- [ ] レビュー [status:: progress] [priority:: high]',
      },
    ])
  })

  it('既定の語彙を返す (設定ファイルが無くても使える)', async () => {
    const vocab = (await (await call('/api/tasks/vocab')).json()) as { status: { key: string }[] }
    expect(vocab.status.map((s) => s.key)).toEqual(['todo', 'progress', 'blocked', 'done'])
  })

  it('語彙は vault の system/settings.yaml で置き換えられる (コードに埋めない)', async () => {
    await mkdir(join(root, 'system'), { recursive: true })
    await writeFile(join(root, 'system/settings.yaml'),
      'tasks:\n  status:\n    - key: now\n      label: いま\n    - key: fin\n      label: おわり\n      done: true\n')
    const vocab = (await (await call('/api/tasks/vocab')).json()) as { status: { key: string }[]; priority: unknown[] }
    expect(vocab.status.map((s) => s.key)).toEqual(['now', 'fin'])
    // 書いていないほうは既定のまま
    expect(vocab.priority).toHaveLength(4)
  })

  it('チェックだけを変える (その行だけ)', async () => {
    expect((await patch({ path: 'やること.md', line: 2, checked: true })).status).toBe(200)
    expect((await read()).split('\n')[2]).toBe('- [x] 資料を集める')
  })

  it('done の status を付けるとチェックも入る', async () => {
    await patch({ path: 'やること.md', line: 3, key: 'status', value: 'done' })
    expect((await read()).split('\n')[3]).toBe('- [x] レビュー [status:: done] [priority:: high]')
  })

  it('チェックを入れると status も完了側に寄る', async () => {
    await patch({ path: 'やること.md', line: 3, checked: true })
    expect((await read()).split('\n')[3]).toBe('- [x] レビュー [status:: done] [priority:: high]')
    await patch({ path: 'やること.md', line: 3, checked: false })
    expect((await read()).split('\n')[3]).toBe('- [ ] レビュー [status:: todo] [priority:: high]')
  })

  it('status を持たないタスクには何も足さない', async () => {
    await patch({ path: 'やること.md', line: 2, checked: true })
    expect((await read()).split('\n')[2]).toBe('- [x] 資料を集める')
  })

  it('読んだあとに行がずれていたら、別のタスクを書き換えずに断る', async () => {
    const raw = '- [ ] 資料を集める'
    await writeFile(join(root, 'やること.md'), NOTE.replace('- [ ] 資料', '- [ ] 割り込み\n- [ ] 資料'))
    const before = await read()
    expect((await patch({ path: 'やること.md', line: 2, raw, checked: true })).status).toBe(409)
    expect(await read()).toBe(before)
    const ok = await patch({ path: 'やること.md', line: 3, raw, checked: true })
    expect(await ok.json()).toEqual({ path: 'やること.md', line: 3, raw: '- [x] 資料を集める' })
    await expect(ctx.tools.invoke('set_task', { path: 'やること.md', line: 2, raw, checked: true }, ['note_edit']))
      .rejects.toThrow(/行が変わっています/)
  })

  it('フィールドを消せる / 無い行はエラー', async () => {
    await patch({ path: 'やること.md', line: 3, key: 'priority' })
    expect((await read()).split('\n')[3]).toBe('- [ ] レビュー [status:: progress]')
    expect((await patch({ path: 'やること.md', line: 1, checked: true })).status).toBeGreaterThanOrEqual(400)
    expect((await patch({ path: 'やること.md' })).status).toBe(400)
  })
})

describe('エージェントツール', () => {
  it('set_task は note_edit が要る (ADR-0015)', async () => {
    await expect(ctx.tools.invoke('set_task', { path: 'やること.md', line: 2, checked: true }, ['read']))
      .rejects.toThrow(/権限がありません/)
    await ctx.tools.invoke('set_task', { path: 'やること.md', line: 2, checked: true }, ['note_edit'])
    expect((await read()).split('\n')[2]).toBe('- [x] 資料を集める')
  })
})

describe('語彙を変える (task #84)', () => {
  const put = (body: unknown): Promise<Response> => call('/api/tasks/vocab', {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  const settings = (): Promise<string> => readFile(join(root, 'system/settings.yaml'), 'utf8')
  const write = async (text: string): Promise<void> => {
    await mkdir(join(root, 'system'), { recursive: true })
    await writeFile(join(root, 'system/settings.yaml'), text)
  }

  it('設定ファイルが無くても作れ、渡していないほうは既定のまま書かない', async () => {
    const res = await put({ status: [{ key: 'now', label: 'いま' }, { key: 'fin', label: 'おわり', done: true }] })
    expect(res.status).toBe(200)
    expect(((await res.json()) as { priority: unknown[] }).priority).toHaveLength(4)
    expect(await settings()).toBe('tasks:\n  status:\n    - key: now\n      label: いま\n    - key: fin\n      label: おわり\n      done: true\n')
    // 保存した語彙で、チェックと状態が追従する
    await patch({ path: 'やること.md', line: 3, key: 'status', value: 'fin' })
    expect((await read()).split('\n')[3]).toContain('- [x] レビュー [status:: fin]')
  })

  it('完了とみなす状態が 2 つあっても、合っている状態は書き換えない', async () => {
    await put({ status: [{ key: 'todo', label: '未着手' }, { key: 'done', label: '完了', done: true }, { key: 'cancel', label: '中止', done: true }] })
    await patch({ path: 'やること.md', line: 3, key: 'status', value: 'cancel' })
    await patch({ path: 'やること.md', line: 3, checked: true })
    expect((await read()).split('\n')[3]).toContain('- [x] レビュー [status:: cancel]')
    await patch({ path: 'やること.md', line: 3, checked: false })
    expect((await read()).split('\n')[3]).toContain('- [ ] レビュー [status:: todo]')
  })

  it('ほかの設定・コメント・知らない欄・読めない行を残して、並びと名前だけを変える', async () => {
    await write([
      '# 手で書いた', 'properties:', '  genre:', '    type: select', 'tasks:', '  status:',
      '    - key: todo # はじめ', '      label: 未着手', '      color: "#64748b"',
      '    - key: done', '      label: 完了', '      done: true',
      '    - label: 値が無い', '  priority:', '    - key: high', '      label: 高', '',
    ].join('\n'))
    expect((await put({ status: [{ key: 'done', label: 'おわり', done: true }, { key: 'todo', label: '未着手' }] })).status).toBe(200)
    expect(await settings()).toBe([
      '# 手で書いた', 'properties:', '  genre:', '    type: select', 'tasks:', '  status:',
      '    - key: done', '      label: おわり', '      done: true',
      '    - key: todo # はじめ', '      label: 未着手', '      color: "#64748b"',
      '    - label: 値が無い', '  priority:', '    - key: high', '      label: 高', '',
    ].join('\n'))
  })

  it('壊れた設定ファイルは上書きせずに断る', async () => {
    await write('tasks: [壊れた\n')
    expect((await put({ status: [{ key: 'a', label: 'a' }] })).status).toBe(409)
    expect(await settings()).toBe('tasks: [壊れた\n')
  })

  it.each([
    ['空', { status: [] }],
    ['同じ値', { status: [{ key: 'a', label: '1' }, { key: 'a', label: '2' }] }],
    ['記法と混ざる文字', { priority: [{ key: 'a]', label: 'a' }] }],
    ['値が無い', { priority: [{ label: 'a' }] }],
    ['何も渡さない', {}],
  ])('保存できない語彙は 400 で、ファイルを作らない: %s', async (_name, body) => {
    expect((await put(body)).status).toBe(400)
    await expect(settings()).rejects.toThrow()
  })
})

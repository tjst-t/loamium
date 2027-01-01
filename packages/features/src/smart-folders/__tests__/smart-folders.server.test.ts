/** @vitest-environment node */
/**
 * スマートフォルダ (task #25 / ADR-0001)。
 * 定義は **vault の中の普通の YAML**。中身は dataview と同じクエリ (仕組みを二重に持たない)。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtemp, rm, writeFile, mkdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from 'cordis'
import { createApp } from '@loamium/server/src/app'
import type { SmartFolder, SmartFolderResult } from '../contract'

let root: string
let ctx: Context
const call = (path: string, init?: RequestInit): Promise<Response> =>
  ctx.http.fetch(new Request(`http://test${path}`, init)) as Promise<Response>
const post = (body: unknown): Promise<Response> => call('/api/smart-folders', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
})

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'loamium-sf-'))
  await mkdir(join(root, 'system/smart-folders'), { recursive: true })
  await writeFile(join(root, 'system/smart-folders/todos.yaml'),
    'title: 未完了TODO\nquery: LIST WHERE file.open_tasks\norder: 2\n')
  await writeFile(join(root, 'system/smart-folders/recent.yaml'),
    'title: 最近\nquery: LIST SORT file.mtime DESC LIMIT 5\norder: 1\n')
  await writeFile(join(root, 'a.md'), '# a\n\n- [ ] やること\n')
  await writeFile(join(root, 'b.md'), '# b\n')
  ctx = await createApp({ vaultRoot: root, port: 0, hostname: '127.0.0.1', logLevel: 0 })
})
afterEach(async () => {
  await ctx.fiber.dispose()
  await rm(root, { recursive: true, force: true })
})

describe('REST: smart-folders', () => {
  it('vault の YAML を order 順に返す', async () => {
    const body = (await (await call('/api/smart-folders')).json()) as { folders: SmartFolder[] }
    expect(body.folders.map((f) => f.id)).toEqual(['recent', 'todos'])
  })

  it('クエリを走らせて当てはまるノートを返す', async () => {
    const body = (await (await call('/api/smart-folders/todos/run')).json()) as SmartFolderResult
    expect(body.folder.name).toBe('未完了TODO')
    expect(body.result?.rows.map((r) => r.path)).toEqual(['a.md'])
  })

  it('無いものは 404', async () => {
    expect((await call('/api/smart-folders/none/run')).status).toBe(404)
  })

  it('作ると vault に YAML ができる (アプリの設定ファイルに逃がさない)', async () => {
    const created = (await (await post({ name: '本棚', query: 'LIST FROM #book' })).json()) as SmartFolder
    expect(created.id).toBe('本棚')
    // `#` で始まる値は YAML のコメントに読まれないよう引用される
    expect(await readFile(join(root, 'system/smart-folders/本棚.yaml'), 'utf8'))
      .toBe('title: 本棚\nquery: "LIST FROM #book"\n')
  })

  it('壊れたクエリは保存しない (あとで「なぜか 0 件」にしない)', async () => {
    const response = await post({ name: 'だめ', query: 'SELECT * FROM notes' })
    expect(response.status).toBe(400)
    expect((await (await call('/api/smart-folders')).json() as { folders: SmartFolder[] }).folders)
      .toHaveLength(2)
  })

  it('名前とクエリは必須 / 消せる (ノートは消えない)', async () => {
    expect((await post({ name: '' })).status).toBe(400)
    expect((await call('/api/smart-folders/todos', { method: 'DELETE' })).status).toBe(200)
    const body = (await (await call('/api/smart-folders')).json()) as { folders: SmartFolder[] }
    expect(body.folders.map((f) => f.id)).toEqual(['recent'])
    expect((await call('/api/notes/a.md')).status).toBe(200)
  })
})

describe('旧版の vault と、前の置き場所', () => {
  const put = async (path: string, text: string): Promise<void> => {
    await mkdir(join(root, path, '..'), { recursive: true })
    await writeFile(join(root, path), text)
  }
  const list = async (): Promise<SmartFolder[]> =>
    ((await (await call('/api/smart-folders')).json()) as { folders: SmartFolder[] }).folders
  const todos = (): Promise<string> => readFile(join(root, 'system/smart-folders/todos.yaml'), 'utf8')

  it('名前とクエリだけ直しても、アイコン・並び順・コメント・知らないキーは残る', async () => {
    await put('system/smart-folders/todos.yaml',
      '# 手で書いた\ntitle: 未完了\nicon: flame\nquery: LIST\norder: 2\nextra: 1\n')
    const saved = (await (await post({ id: 'todos', name: 'やること', query: 'TASK' })).json()) as SmartFolder
    expect(saved).toEqual({ id: 'todos', name: 'やること', query: 'TASK', icon: 'flame', order: 2 })
    expect(await todos()).toBe('# 手で書いた\ntitle: やること\nicon: flame\nquery: TASK\norder: 2\nextra: 1\n')
  })

  it('順番の無いものは最後に、同じ順番ならファイル名順に並ぶ', async () => {
    await put('system/smart-folders/b.yaml', 'query: LIST\n')
    await put('system/smart-folders/a.yaml', 'title: ん\nquery: LIST\n')
    await put('system/smart-folders/z.yaml', 'query: LIST\norder: 500\n')
    expect((await list()).map((f) => f.id)).toEqual(['recent', 'todos', 'z', 'a', 'b'])
  })

  it('id はファイル名で決まり、点の入った名前でも別のファイルを作らない', async () => {
    await put('system/smart-folders/v1.2.yml', 'id: ちがう\ntitle: x\nquery: LIST\n')
    expect((await list()).map((f) => f.id)).toContain('v1.2')
    await post({ id: 'v1.2', name: 'y', query: 'LIST' })
    expect(await list()).toHaveLength(3)
    expect(await readFile(join(root, 'system/smart-folders/v1.2.yml'), 'utf8')).toContain('title: y')
  })

  it('前の置き場所のものも出て、直すと system/ へ移る', async () => {
    await put('smart-folders/old.yaml', 'id: old\nname: 前の\nicon: star\nquery: LIST\norder: 9\n')
    expect((await list()).at(-1)).toMatchObject({ id: 'old', name: '前の' })
    await post({ id: 'old', name: '新しい', query: 'LIST' })
    expect(await readFile(join(root, 'system/smart-folders/old.yaml'), 'utf8'))
      .toBe('icon: star\nquery: LIST\norder: 9\ntitle: 新しい\n')
    expect((await call('/api/files/smart-folders/old.yaml')).status).toBe(404)
  })

  it('両方にあれば system/ を出し、消すときは両方消す', async () => {
    await put('smart-folders/todos.yaml', 'name: 隠れている\nquery: LIST\n')
    expect((await list()).find((f) => f.id === 'todos')?.name).toBe('未完了TODO')
    await call('/api/smart-folders/todos', { method: 'DELETE' })
    expect((await list()).map((f) => f.id)).toEqual(['recent'])
    expect((await call('/api/smart-folders/todos', { method: 'DELETE' })).status).toBe(404)
  })
})

describe('エージェントツール', () => {
  it('save は smartfolder_write が要り、壊れたクエリは断る', async () => {
    await expect(ctx.tools.invoke('save_smart_folder', { name: 'x', query: 'LIST' }, ['read']))
      .rejects.toThrow(/権限がありません/)
    await expect(ctx.tools.invoke('save_smart_folder', { name: 'x', query: 'nope' }, ['smartfolder_write']))
      .rejects.toThrow(/LIST \/ TABLE \/ TASK/)
  })

  it('run_smart_folder は結果を返す', async () => {
    const body = await ctx.tools.invoke('run_smart_folder', { id: 'todos' }, ['read']) as SmartFolderResult
    expect(body.result?.rows).toHaveLength(1)
  })
})

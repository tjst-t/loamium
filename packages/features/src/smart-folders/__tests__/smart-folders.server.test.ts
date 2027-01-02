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

describe('ピン留め (task #59)', () => {
  const list = async (): Promise<SmartFolder[]> =>
    ((await (await call('/api/smart-folders')).json()) as { folders: SmartFolder[] }).folders
  const pin = async (body: Record<string, unknown>): Promise<SmartFolder> => (await (await post(body)).json()) as SmartFolder
  const paths = async (id: string): Promise<string[] | undefined> =>
    ((await (await call(`/api/smart-folders/${id}/run`)).json()) as SmartFolderResult).result?.rows.map((row) => row.path)
  const yaml = (id: string): Promise<string> => readFile(join(root, `system/smart-folders/${id}.yaml`), 'utf8')
  const move = (from: string, to: string): Promise<Response> => call('/api/move', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ from, to }),
  })
  beforeEach(async () => {
    await ctx.vault.write('案件/い.md', '# い\n')
    await ctx.vault.write('案件/中/あ.md', '# あ\n')
    await ctx.vault.write('案件外.md', '# 外\n')
  })

  it('ノートもフォルダも指せて、フォルダは下の階層まで出る', async () => {
    expect(await pin({ pin: 'a.md' })).toEqual({ id: 'a', name: 'a', pin: 'a.md' })
    expect(await pin({ pin: '案件/' })).toEqual({ id: '案件', name: '案件', pin: '案件' })
    expect(await yaml('案件')).toBe('pin: 案件\n')
    expect([await paths('a'), await paths('案件')]).toEqual([['a.md'], ['案件/い.md', '案件/中/あ.md']])
  })

  it('ノートやフォルダの名前を変えると付いていく。付けた名前は残る', async () => {
    await pin({ pin: '案件/い.md' })
    await pin({ pin: '案件', name: '仕事', icon: 'flame' })
    await move('案件', '済み/案件2')
    await move('済み/案件2/い.md', '済み/案件2/ろ.md')
    expect(await list()).toEqual(expect.arrayContaining([
      { id: 'い', name: 'ろ', pin: '済み/案件2/ろ.md' },
      { id: '仕事', name: '仕事', icon: 'flame', pin: '済み/案件2' },
    ]))
    // 名前の頭が同じだけのものは動かさない
    await pin({ pin: '案件外.md' })
    await ctx.vault.write('案件/x.md', 'x\n')
    await move('案件', '別')
    expect((await list()).find((f) => f.id === '案件外')?.pin).toBe('案件外.md')
  })

  it('設定を書けないエージェントが動かしても付いていく', async () => {
    await pin({ pin: 'a.md' })
    await ctx.tools.invoke('note_move', { from: 'a.md', to: 'z.md' }, ['note_edit'])
    expect((await list()).find((f) => f.id === 'a')?.pin).toBe('z.md')
  })

  it('同じ先は 1 つだけ。名前が同じ別のものは、上書きせずに分ける', async () => {
    await ctx.vault.write('別/い.md', '# い\n')
    await ctx.vault.write('todos.md', '# t\n')
    await pin({ pin: '案件/い.md' })
    await pin({ pin: '案件/い.md', icon: 'star' })
    expect((await pin({ pin: '別/い.md' })).id).toBe('い-2')
    expect((await pin({ pin: 'todos.md' })).id).toBe('todos-2')
    expect((await pin({ name: 'todos', query: 'LIST' })).id).toBe('todos-3')
    expect(await list()).toHaveLength(6)
    expect(await yaml('todos')).toContain('未完了TODO')
  })

  it('無い場所・条件とピンの両方・どちらも無しは断る。先が消えたら理由を出す', async () => {
    expect((await post({ pin: '無い.md' })).status).toBe(404)
    expect((await post({ pin: '../外' })).status).toBe(400)
    expect((await post({ name: 'x', pin: 'a.md', query: 'LIST' })).status).toBe(400)
    expect((await post({ name: 'x' })).status).toBe(400)
    await pin({ pin: 'b.md' })
    await call('/api/notes/b.md', { method: 'DELETE' })
    expect(await (await call('/api/smart-folders/b/run')).json()).toMatchObject({ error: 'ピン留めした先が見つかりません: b.md' })
  })

  it('条件とピンは入れ替えられる。アイコンは空文字で既定に戻る', async () => {
    await pin({ id: 'todos', pin: 'a.md', icon: 'star' })
    expect(await yaml('todos')).toBe('order: 2\npin: a.md\nicon: star\n')
    await pin({ id: 'todos', name: 'x', query: 'LIST', icon: '' })
    expect(await yaml('todos')).toBe('order: 2\ntitle: x\nquery: LIST\n')
  })
})

describe('並べ替え', () => {
  const order = (ids: unknown): Promise<Response> => call('/api/smart-folders/order', {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids }),
  })
  const idsIn = async (response: Response): Promise<string[]> =>
    ((await response.json()) as { folders: SmartFolder[] }).folders.map((folder) => folder.id)

  it('渡した順に先頭から並び、残りは今の順で続く。中身は変わらない', async () => {
    await post({ name: 'new', query: 'LIST' })
    expect(await idsIn(await order(['new']))).toEqual(['new', 'recent', 'todos'])
    expect(await idsIn(await call('/api/smart-folders'))).toEqual(['new', 'recent', 'todos'])
    expect(await readFile(join(root, 'system/smart-folders/todos.yaml'), 'utf8'))
      .toBe('title: 未完了TODO\nquery: LIST WHERE file.open_tasks\norder: 3\n')
  })

  it('知らない id があれば、何も変えずに断る', async () => {
    expect((await order(['todos', '無い'])).status).toBe(404)
    expect((await order([])).status).toBe(400)
    expect((await order('todos')).status).toBe(400)
    expect(await idsIn(await call('/api/smart-folders'))).toEqual(['recent', 'todos'])
  })

  it('エージェントも並べ替えられる (権限が要る)', async () => {
    await expect(ctx.tools.invoke('order_smart_folders', { ids: 'todos' }, ['read'])).rejects.toThrow(/権限がありません/)
    await ctx.tools.invoke('order_smart_folders', { ids: 'todos, recent' }, ['smartfolder_write'])
    expect(await idsIn(await call('/api/smart-folders'))).toEqual(['todos', 'recent'])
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

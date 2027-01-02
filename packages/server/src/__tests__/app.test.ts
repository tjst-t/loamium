/** @vitest-environment node */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtemp, rm, writeFile, readFile, mkdir, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from 'cordis'
import { journalPath } from '@loamium/shared'
import { createApp } from '../app'

let root: string
let ctx: Context
const call = (path: string, init?: RequestInit): Promise<Response> =>
  ctx.http.fetch(new Request(`http://test${path}`, init)) as Promise<Response>

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'loamium-app-'))
  await mkdir(join(root, '日誌'), { recursive: true })
  await writeFile(join(root, 'table.md'), '|a|b|\n|---|---|\n|x|y|\n')
  await writeFile(join(root, 'ok.md'), '# ok\n')
  await writeFile(join(root, '日誌/list.md'), '-   ゆるい\n')
  // port 0 = OS 任せ。テストは http.fetch を直接叩くのでポートは使わない
  ctx = await createApp({ vaultRoot: root, port: 0, hostname: '127.0.0.1', logLevel: 0 })
})
afterEach(async () => {
  await ctx.fiber.dispose()
  await rm(root, { recursive: true, force: true })
})

describe('REST: notes', () => {
  it('GET /api/health', async () => {
    expect(await (await call('/api/health')).json()).toMatchObject({ ok: true, notes: 3 })
  })

  it('GET /api/notes', async () => {
    const body = (await (await call('/api/notes')).json()) as { paths: string[] }
    expect(body.paths.sort()).toEqual(['ok.md', 'table.md', '日誌/list.md'])
  })

  it('GET /api/notes/:path で日本語パスが読める', async () => {
    const r = await call(`/api/notes/${encodeURI('日誌/list.md')}`)
    expect(await r.text()).toBe('-   ゆるい\n')
  })

  it('存在しないノートは 404', async () => {
    expect((await call('/api/notes/nope.md')).status).toBe(404)
  })

  it('URL エンコードした .. は 400 (vault 脱出の防止)', async () => {
    const r = await call('/api/notes/%2e%2e%2f%2e%2e%2fetc%2fhostname')
    expect(r.status).toBe(400)
    expect(await r.json()).toMatchObject({ error: 'invalid_path' })
  })

  it('POST は normalizeForSave を通す', async () => {
    await call('/api/notes/new.md', { method: 'POST', body: '|a|b|\n|---|---|\n|x||\n' })
    expect(await readFile(join(root, 'new.md'), 'utf8')).toBe('| a | b |\n| - | - |\n| x | |\n')
  })
})

describe('ノートの索引', () => {
  const indexed = async (): Promise<string[]> =>
    ((await (await call('/api/notes')).json()) as { paths: string[] }).paths.sort()

  it('.md 以外と隠しファイルは書いても混ざらず、作り直した索引と一致する', async () => {
    const before = await indexed()
    await ctx.vault.writeBytes('assets/x.png', new Uint8Array([1]))
    await ctx.vault.write('smart-folders/t.yaml', 'name: t\n')
    await mkdir(join(root, '.trash'))
    await writeFile(join(root, '.trash/old.md'), '# old\n')
    await ctx.vault.move('assets/x.png', 'assets/y.png')
    expect(await indexed()).toEqual(before)
    await ctx.noteIndex.start()
    expect(await indexed()).toEqual(before)
  })

  it('拡張子を変える移動で、出入りが追従する', async () => {
    await ctx.vault.move('ok.md', 'ok.txt')
    expect(await indexed()).not.toContain('ok.md')
    expect(await indexed()).not.toContain('ok.txt')
    await ctx.vault.move('ok.txt', 'ok.md')
    expect(await indexed()).toContain('ok.md')
  })

  it('添付があってもクエリに出ない', async () => {
    await ctx.vault.writeBytes('assets/x.png', new Uint8Array([1]))
    const r = await call('/api/query', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: 'LIST' }),
    })
    expect(r.status).toBe(200)
    const text = await r.text()
    expect(text).toContain('ok.md')
    expect(text).not.toContain('x.png')
  })
})

describe('REST: 版を確かめて書く (If-Match)', () => {
  const post = (body: string, revision: string): Promise<Response> =>
    call('/api/notes/ok.md', { method: 'POST', body, headers: { 'if-match': revision } })

  it('読んだときのままなら書ける。変わっていたら 412 で書かない', async () => {
    const revision = (await call('/api/notes/ok.md')).headers.get('etag') ?? ''
    expect(revision).not.toBe('')
    expect((await post('一\n', revision)).status).toBe(200)
    expect((await post('二\n', revision)).status).toBe(412)
    expect(await readFile(join(root, 'ok.md'), 'utf8')).toBe('一\n')
  })

  it('弱い ETag でも照合できる', async () => {
    const revision = (await call('/api/notes/ok.md')).headers.get('etag') ?? ''
    expect((await post('一\n', `W/${revision}`)).status).toBe(200)
  })

  it('消えたノートは作り直さない', async () => {
    const revision = (await call('/api/notes/ok.md')).headers.get('etag') ?? ''
    await rm(join(root, 'ok.md'))
    expect((await post('一\n', revision)).status).toBe(412)
  })
})

describe('REST: 部分編集 (task #55)', () => {
  const post = (path: string, body: unknown, method = 'POST'): Promise<Response> =>
    call(path, { method, body: JSON.stringify(body) })
  const ok = (): Promise<string> => readFile(join(root, 'ok.md'), 'utf8')

  it('append は末尾・先頭・見出しの下に足す', async () => {
    await writeFile(join(root, 'ok.md'), '---\na: 1\n---\n## A\n\n- 1\n\n## B\n\nb\n')
    await post('/api/append', { path: 'ok.md', text: '- 2', section: 'A' })
    await post('/api/append', { path: 'ok.md', text: '末尾' })
    await post('/api/append', { path: 'ok.md', text: '先頭', at: 'top' })
    expect(await ok()).toBe('---\na: 1\n---\n先頭\n\n## A\n\n- 1\n- 2\n\n## B\n\nb\n\n末尾\n')
  })

  it('patch は 1 か所だけ置き換え、$& を特別扱いしない', async () => {
    expect((await post('/api/patch', { path: 'ok.md', old: 'ok', new: '$& 5' })).status).toBe(200)
    // 保存の正規化が `$` をエスケープする。`ok` に展開されていないことを見る
    expect(await ok()).toBe('# \\$& 5\n')
  })

  it('patch の old が無い・複数あるときは 409 で、ファイルは変わらない', async () => {
    await writeFile(join(root, 'ok.md'), '*   a a\n')
    for (const old of ['無い', 'a']) {
      expect((await post('/api/patch', { path: 'ok.md', old, new: 'z' })).status).toBe(409)
    }
    expect(await ok()).toBe('*   a a\n')
  })

  it('無いノートは 404、ノートでないもの・vault の外・足りない引数は 400', async () => {
    expect((await post('/api/append', { path: 'nope.md', text: 'x' })).status).toBe(404)
    expect((await post('/api/patch', { path: 'nope.md', old: 'a', new: 'b' })).status).toBe(404)
    expect((await post('/api/append', { path: 'a.yaml', text: 'x' })).status).toBe(400)
    expect((await post('/api/append', { path: '../x.md', text: 'x' })).status).toBe(400)
    expect((await post('/api/append', { path: 'ok.md', text: ' ' })).status).toBe(400)
    expect((await post('/api/patch', { path: 'ok.md', old: '', new: 'b' })).status).toBe(400)
  })

  it('ツールからも同じように使える', async () => {
    await ctx.tools.invoke('note_append', { path: 'ok.md', text: '- a', section: 'Todo' }, ['note_edit'])
    await ctx.tools.invoke('note_patch', { path: 'ok.md', old: '- a', new: '- b' }, ['note_edit'])
    expect(await ok()).toBe('# ok\n\n## Todo\n\n- b\n')
  })

  it('同時に来た追記・プロパティ・ブックマークがどれも残る', async () => {
    const replies = await Promise.all([
      ...Array.from({ length: 10 }, (_, i) => post('/api/append', { path: 'ok.md', text: `- n${i}` })),
      post('/api/properties', { path: 'ok.md', key: 'k', type: 'text', value: 'v' }, 'PUT'),
      post('/api/bookmarks', { path: 'ok.md', bookmark: true }, 'PUT'),
    ])
    expect(replies.map((r) => r.status)).toEqual(replies.map(() => 200))
    const text = await ok()
    for (let i = 0; i < 10; i += 1) expect(text).toContain(`- n${i}\n`)
    expect(text).toContain('k: v')
    expect(text).toContain('bookmark: true')
  })

  it('同時に来たタスクの更新と追記がどれも残る', async () => {
    await writeFile(join(root, 'ok.md'), '- [ ] a\n- [ ] b\n')
    await Promise.all([
      post('/api/tasks', { path: 'ok.md', line: 0, checked: true }, 'PATCH'),
      post('/api/tasks', { path: 'ok.md', line: 1, checked: true }, 'PATCH'),
      post('/api/append', { path: 'ok.md', text: '- [ ] c' }),
    ])
    expect(await ok()).toBe('- [x] a\n- [x] b\n- [ ] c\n')
  })

  it('同じ版を元にした保存が同時に来たら、通るのは 1 つだけ', async () => {
    const etag = (await call('/api/notes/ok.md')).headers.get('etag') ?? ''
    const replies = await Promise.all(['# 1', '# 2', '# 3'].map((body) =>
      call('/api/notes/ok.md', { method: 'POST', body, headers: { 'if-match': etag } })))
    expect(replies.map((r) => r.status).sort()).toEqual([200, 412, 412])
  })

  it('新しい日のジャーナルへの同時の追記がどれも残る', async () => {
    await Promise.all([1, 2, 3].map((n) =>
      post('/api/journal/append', { text: `- ${n}`, date: '2026-02-01' })))
    expect(await readFile(join(root, 'journals/2026/02/2026-02-01.md'), 'utf8')).toBe('# 2026-02-01\n\n- 1\n- 2\n- 3\n')
  })

  it('同じ名前の同時アップロードが上書きし合わない', async () => {
    const replies = await Promise.all(['a', 'b', 'c'].map((body) =>
      call('/api/files/x.txt', { method: 'POST', body })))
    const paths = await Promise.all(replies.map(async (r) => ((await r.json()) as { path: string }).path))
    expect(new Set(paths).size).toBe(3)
  })
})

describe('REST: fmt', () => {
  it('dry-run はファイルを書き換えない', async () => {
    const before = await readFile(join(root, 'table.md'), 'utf8')
    const body = (await (await call('/api/vault/fmt?dry-run=1', { method: 'POST' })).json()) as
      { scanned: number; changed: string[]; dryRun: boolean }
    expect(body.dryRun).toBe(true)
    expect(body.scanned).toBe(3)
    expect(body.changed.sort()).toEqual(['table.md', '日誌/list.md'])
    expect(await readFile(join(root, 'table.md'), 'utf8')).toBe(before)
  })

  it('実行すると正規化され、二度目は変化なし (冪等)', async () => {
    const first = (await (await call('/api/vault/fmt', { method: 'POST' })).json()) as { changed: string[] }
    expect(first.changed).toHaveLength(2)
    expect(await readFile(join(root, 'table.md'), 'utf8')).toBe('| a | b |\n| - | - |\n| x | y |\n')

    const second = (await (await call('/api/vault/fmt', { method: 'POST' })).json()) as { changed: string[] }
    expect(second.changed).toEqual([])
  })
})

describe('REST: agent', () => {
  it('全機能のツールが登録されている', async () => {
    const body = (await (await call('/api/agent/tools')).json()) as { tools: { name: string }[] }
    expect(body.tools.map((t) => t.name).sort()).toEqual(
      [
        'check_export', 'command_options', 'command_run', 'commands_list', 'delete_command', 'delete_file', 'delete_smart_folder', 'delete_template', 'find_broken_links', 'fmt_vault', 'folder_create',
        'get_properties', 'help', 'journal_append', 'journal_read', 'list_backlinks',
        'list_bookmarks', 'list_files', 'list_folder', 'list_links', 'list_notes', 'list_property_keys',
        'list_smart_folders', 'list_tags', 'list_tasks', 'list_tree', 'new_note_folder',
        'note_append', 'note_convert_list', 'note_copy', 'note_create', 'note_delete', 'note_move', 'note_patch', 'notes_by_tag', 'order_smart_folders', 'read_embed', 'read_file',
        'read_note', 'remove_property', 'run_query', 'run_smart_folder', 'save_command', 'save_smart_folder', 'save_template',
        'search', 'seed_samples', 'set_bookmark', 'set_property', 'set_task', 'sync_now', 'sync_status', 'task_vocab', 'template_instantiate', 'template_options',
        'templates_list', 'web_fetch', 'web_search', 'write_file', 'write_note',
      ],
    )
  })

  it('ケーパビリティで絞れる (ADR-0015)', async () => {
    const body = (await (await call('/api/agent/tools?capability=read')).json()) as { tools: { name: string }[] }
    expect(body.tools.map((t) => t.name).sort()).toEqual(
      [
        'check_export', 'command_options', 'commands_list', 'find_broken_links', 'get_properties', 'help', 'journal_read', 'list_backlinks',
        'list_bookmarks', 'list_files', 'list_folder', 'list_links', 'list_notes', 'list_property_keys',
        'list_smart_folders', 'list_tags', 'list_tasks', 'list_tree', 'new_note_folder', 'notes_by_tag', 'read_embed',
        'read_file', 'read_note', 'run_query', 'run_smart_folder', 'search', 'sync_status', 'task_vocab',
        'template_options', 'templates_list',
      ])
  })

  it('help トピックが機能ごとに登録されている (ADR-0014)', async () => {
    const body = (await (await call('/api/agent/help')).json()) as { topics: string[] }
    expect(body.topics.sort()).toEqual([
      'agent-jobs', 'bookmarks', 'browse', 'commands', 'dataview', 'embed', 'export', 'files', 'fmt', 'help', 'journal', 'links', 'notes',
      'permissions', 'properties', 'samples', 'search', 'settings', 'smart-folders', 'sync', 'tags', 'tasks', 'templates', 'web',
    ])
  })

  it('help 本文はピュア Markdown で返る', async () => {
    expect(await (await call('/api/agent/help/fmt')).text()).toContain('# vault の正規化')
  })
})

describe('ツールの実行はケーパビリティで守られる', () => {
  it('note_edit が無ければ write_note は拒否される', async () => {
    await expect(ctx.tools.invoke('write_note', { path: 'x.md', content: '# x' }, ['read']))
      .rejects.toThrow(/権限がありません/)
  })

  it('granted されていれば実行できる', async () => {
    await ctx.vault.write('x.md', '# 元')
    await ctx.tools.invoke('write_note', { path: 'x.md', content: '# x' }, ['read', 'note_edit'])
    expect(await readFile(join(root, 'x.md'), 'utf8')).toBe('# x\n')
  })

  it('ツールは監査済みサービス層を経由する (ADR-0016)', async () => {
    await ctx.tools.invoke('note_create', { path: 'x.md', content: '# x' }, ['note_create'])
    expect(await readFile(join(root, '.loamium/audit.log'), 'utf8')).toContain('"path":"x.md"')
  })

  it('ツール経由でも vault 脱出は拒否される', async () => {
    await expect(ctx.tools.invoke('read_note', { path: '../../etc/hostname' }, ['read']))
      .rejects.toThrow(/vault の外/)
  })
})

describe('REST: ツリーと基本操作', () => {
  const json = async (path: string, init?: RequestInit): Promise<unknown> =>
    (await call(path, init)).json()

  it('GET /api/tree はフォルダ先・名前順の階層を返す', async () => {
    const body = (await json('/api/tree')) as { tree: { name: string; type: string; children?: unknown[] }[] }
    expect(body.tree.map((n) => `${n.type}:${n.name}`)).toEqual(['folder:日誌', 'note:ok.md', 'note:table.md'])
    expect(body.tree[0]?.children).toHaveLength(1)
  })

  it('PUT で新規作成し、二度目は 409', async () => {
    expect((await call('/api/notes/新規.md', { method: 'PUT', body: '# 新規' })).status).toBe(200)
    expect(await readFile(join(root, '新規.md'), 'utf8')).toBe('# 新規\n')
    const dup = await call('/api/notes/新規.md', { method: 'PUT', body: '# 別' })
    expect(dup.status).toBe(409)
    expect(await readFile(join(root, '新規.md'), 'utf8')).toBe('# 新規\n')
  })

  it('POST /move はリネームし、インデックスも追従する', async () => {
    const r = await call('/api/move', {
      method: 'POST', body: JSON.stringify({ from: 'ok.md', to: '日誌/renamed.md' }),
    })
    expect(r.status).toBe(200)
    const paths = ((await json('/api/notes')) as { paths: string[] }).paths
    expect(paths.sort()).toEqual(['table.md', '日誌/list.md', '日誌/renamed.md'])
  })

  it('移動先が既にあれば 409 で、元ファイルは残る', async () => {
    const r = await call('/api/move', {
      method: 'POST', body: JSON.stringify({ from: 'ok.md', to: 'table.md' }),
    })
    expect(r.status).toBe(409)
    expect(await readFile(join(root, 'ok.md'), 'utf8')).toBe('# ok\n')
  })

  it('存在しないノートの移動は 404', async () => {
    const r = await call('/api/move', {
      method: 'POST', body: JSON.stringify({ from: 'nope.md', to: 'x.md' }),
    })
    expect(r.status).toBe(404)
  })

  it('POST /copy は同じフォルダに番号を付けて複製し、上書きしない', async () => {
    await ctx.vault.write('箱/v1.2.md', '# 元\n')
    const copy = async (body: unknown): Promise<{ status: number; path?: string }> => {
      const res = await call('/api/copy', { method: 'POST', body: JSON.stringify(body) })
      return { status: res.status, ...(await res.json()) as { path?: string } }
    }
    expect((await copy({ path: '箱/v1.2.md' })).path).toBe('箱/v1.2_2.md')
    expect((await copy({ path: '箱/v1.2.md' })).path).toBe('箱/v1.2_3.md')
    expect(await (await call(`/api/notes/${encodeURIComponent('箱/v1.2_3.md')}`)).text()).toBe('# 元\n')
    // ツリーでは元のノートのすぐ後ろに並ぶ
    const box = (await ctx.vault.tree()).find((node) => node.path === '箱')
    expect(box?.children?.map((node) => node.name)).toEqual(['v1.2.md', 'v1.2_2.md', 'v1.2_3.md'])
    expect((await copy({ path: '箱/v1.2.md', to: '別/写し.md' })).path).toBe('別/写し.md')
    expect((await copy({ path: '箱/v1.2.md', to: '別/写し.md' })).status).toBe(409)
    expect((await copy({ path: '箱' })).status).toBe(400)
    expect((await copy({ path: '無い.md' })).status).toBe(404)
    expect((await copy({})).status).toBe(400)
  })

  it('添付の複製はバイト列のまま。拡張子が無くてもよい', async () => {
    const bytes = new Uint8Array([0, 255, 13, 10, 128])
    await ctx.vault.writeBytes('assets/図.png', bytes)
    await ctx.vault.writeBytes('a.b/LICENSE', bytes)
    expect(await ctx.vault.copy('assets/図.png')).toBe('assets/図_2.png')
    expect(await ctx.vault.copy('a.b/LICENSE')).toBe('a.b/LICENSE_2')
    expect(await ctx.vault.readBytes('assets/図_2.png')).toEqual(bytes)
    await expect(ctx.vault.copy('assets/図.png', 'x.md')).rejects.toThrow()
  })

  it('DELETE でノートが消え、インデックスからも消える', async () => {
    expect((await call('/api/notes/ok.md', { method: 'DELETE' })).status).toBe(200)
    const paths = ((await json('/api/notes')) as { paths: string[] }).paths
    expect(paths.sort()).toEqual(['table.md', '日誌/list.md'])
  })

  it('フォルダを作成・削除できる (削除は中身ごと)', async () => {
    expect((await call('/api/folders/新フォルダ', { method: 'POST' })).status).toBe(200)
    const tree = ((await json('/api/tree')) as { tree: { name: string }[] }).tree
    expect(tree.map((n) => n.name)).toContain('新フォルダ')

    expect((await call('/api/folders/日誌', { method: 'DELETE' })).status).toBe(200)
    const paths = ((await json('/api/notes')) as { paths: string[] }).paths
    expect(paths.sort()).toEqual(['ok.md', 'table.md'])
  })

  it('vault 脱出は移動・削除でも拒否される', async () => {
    expect((await call('/api/notes/%2e%2e%2fescaped.md', { method: 'DELETE' })).status).toBe(400)
    const r = await call('/api/move', {
      method: 'POST', body: JSON.stringify({ from: 'ok.md', to: '../escaped.md' }),
    })
    expect(r.status).toBe(400)
  })
})

describe('REST: journal', () => {
  const today = (): string => {
    const n = new Date()
    return `${n.getFullYear()}-${`${n.getMonth() + 1}`.padStart(2, '0')}-${`${n.getDate()}`.padStart(2, '0')}`
  }

  it('GET /api/journal は今日のジャーナルを遅延生成する', async () => {
    const body = (await (await call('/api/journal')).json()) as
      { date: string; path: string; content: string; created: boolean }
    expect(body.date).toBe(today())
    expect(body.path).toBe(journalPath(today()))
    expect(body.created).toBe(true)
    expect(body.content).toBe(`# ${today()}\n`)
    expect(await readFile(join(root, body.path), 'utf8')).toBe(`# ${today()}\n`)
  })

  it('二度目は作り直さない (created=false)', async () => {
    await call('/api/journal')
    await call(`/api/notes/${encodeURI(journalPath(today()))}`, { method: 'POST', body: '# 書いた\n' })
    const body = (await (await call('/api/journal')).json()) as { created: boolean; content: string }
    expect(body.created).toBe(false)
    expect(body.content).toBe('# 書いた\n')
  })

  it('journals/ の直下にもうあれば、それを使う (同じ日を 2 つ作らない)', async () => {
    await mkdir(join(root, 'journals'))
    await writeFile(join(root, 'journals/2026-03-04.md'), '# 前からある\n')
    const body = (await (await call('/api/journal?date=2026-03-04')).json()) as { path: string; created: boolean }
    expect(body).toMatchObject({ path: 'journals/2026-03-04.md', created: false })
    await call('/api/journal/append', { method: 'POST', body: JSON.stringify({ text: '足す', date: '2026-03-04' }) })
    expect(await readFile(join(root, 'journals/2026-03-04.md'), 'utf8')).toBe('# 前からある\n\n足す\n')
    const read = await ctx.tools.invoke('journal_read', { date: '2026-03-04' }, ['read'])
    expect(read).toMatchObject({ exists: true, path: 'journals/2026-03-04.md' })
  })

  it('date で相対指定できる', async () => {
    const body = (await (await call('/api/journal?date=yesterday')).json()) as { date: string }
    const y = new Date()
    y.setDate(y.getDate() - 1)
    expect(body.date).toBe(
      `${y.getFullYear()}-${`${y.getMonth() + 1}`.padStart(2, '0')}-${`${y.getDate()}`.padStart(2, '0')}`)
  })

  it('不正な日付は 400', async () => {
    const r = await call('/api/journal?date=来週')
    expect(r.status).toBe(400)
    expect(await r.json()).toMatchObject({ error: 'invalid_date' })
  })

  it('POST /api/journal/append は末尾に追記する (既存を消さない)', async () => {
    await call('/api/journal')
    await call('/api/journal/append', { method: 'POST', body: JSON.stringify({ text: '- 1 件目' }) })
    await call('/api/journal/append', { method: 'POST', body: JSON.stringify({ text: '- 2 件目' }) })
    expect(await readFile(join(root, journalPath(today())), 'utf8'))
      .toBe(`# ${today()}\n\n- 1 件目\n- 2 件目\n`)
  })

  it('section でその見出しの下に足す (無ければ作る)', async () => {
    const append = (text: string, section: string): Promise<Response> => call('/api/journal/append', {
      method: 'POST', body: JSON.stringify({ text, section, date: '2026-01-05' }),
    })
    await append('- a', 'Todo')
    await append('- x', 'Log')
    await append('- b', 'Todo')
    expect(await readFile(join(root, 'journals/2026/01/2026-01-05.md'), 'utf8'))
      .toBe('# 2026-01-05\n\n## Todo\n\n- a\n- b\n\n## Log\n\n- x\n')
  })

  it('append は無ければ作る', async () => {
    await call('/api/journal/append', {
      method: 'POST', body: JSON.stringify({ text: '- メモ', date: '2026-01-05' }),
    })
    expect(await readFile(join(root, 'journals/2026/01/2026-01-05.md'), 'utf8'))
      .toBe('# 2026-01-05\n\n- メモ\n')
  })

  it('空文字の追記は 400 (誤爆でファイルを汚さない)', async () => {
    const r = await call('/api/journal/append', { method: 'POST', body: JSON.stringify({ text: '  ' }) })
    expect(r.status).toBe(400)
  })
})

describe('REST: search', () => {
  type Hits = { query: string; hits: { path: string; line: number; snippet: string; kind: string }[]
    truncated: boolean }

  it('本文を横断して行番号つきで返す', async () => {
    const body = (await (await call(`/api/search?q=${encodeURIComponent('ゆるい')}`)).json()) as Hits
    expect(body.hits).toEqual([
      { path: '日誌/list.md', line: 1, snippet: '-   ゆるい', match: { start: 4, length: 3 }, kind: 'body' },
    ])
  })

  it('ファイル名の一致を本文より上に出す', async () => {
    await call('/api/notes/ok.md', { method: 'POST', body: '# ok\n\nokay\n' })
    const body = (await (await call('/api/search?q=ok')).json()) as Hits
    expect(body.hits[0]).toMatchObject({ path: 'ok.md', kind: 'title', line: 0 })
    expect(body.hits.some((h) => h.kind === 'body')).toBe(true)
  })

  it('一致が無ければ空', async () => {
    const body = (await (await call('/api/search?q=存在しない語')).json()) as Hits
    expect(body.hits).toEqual([])
  })

  it('空クエリは走査せず空を返す', async () => {
    const body = (await (await call('/api/search?q=')).json()) as Hits
    expect(body).toMatchObject({ query: '', hits: [], truncated: false })
  })

  it('空白区切りは AND。無ければ綴りの近いものを loose つきで返す', async () => {
    await call('/api/notes/audit.md', { method: 'POST', body: '監査とログの話\n来週のミーティング\n' })
    const search = async (q: string): Promise<Hits & { loose?: boolean }> =>
      (await (await call(`/api/search?q=${encodeURIComponent(q)}`)).json()) as Hits
    const both = await search('監査 ログ')
    expect(both.hits.map((h) => [h.path, h.line])).toEqual([['audit.md', 1]])
    expect(both).not.toHaveProperty('loose')
    expect(await search('ミーテング')).toMatchObject({ loose: true, hits: [{ path: 'audit.md', line: 2 }] })
  })

  it('limit で打ち切り、truncated が立つ', async () => {
    await call('/api/notes/many.md', { method: 'POST', body: 'x\nx\nx\nx\n' })
    const body = (await (await call('/api/search?q=x&limit=2')).json()) as Hits
    expect(body.hits).toHaveLength(2)
    expect(body.truncated).toBe(true)
  })

  it('外部で書き換えた内容がすぐ反映される (索引をキャッシュしない)', async () => {
    await writeFile(join(root, 'ok.md'), '# ok\n\n外から書いた語\n')
    const body = (await (await call(`/api/search?q=${encodeURIComponent('外から書いた語')}`)).json()) as Hits
    expect(body.hits.map((h) => h.path)).toEqual(['ok.md'])
  })
})

describe('REST: links / backlinks (task #4, #6)', () => {
  beforeEach(async () => {
    await writeFile(join(root, 'hub.md'), '# hub\n\n- [[ok]] を見る\n- [[日誌/list|一覧]]\n- [[存在しない]]\n')
    await writeFile(join(root, '日誌/mention.md'), '[[ok#見出し]] を参照\n')
    // インデックスはファイル走査で作られるので、書いたあとに作り直す
    await ctx.noteIndex.start()
  })

  it('GET /api/backlinks でリンク元が行番号つきで返る', async () => {
    const r = await call(`/api/backlinks?path=${encodeURIComponent('ok.md')}`)
    const body = (await r.json()) as { backlinks: { path: string; line: number; raw: string }[] }
    expect(body.backlinks).toEqual([
      { path: 'hub.md', line: 3, snippet: '- [[ok]] を見る', raw: '[[ok]]' },
      { path: '日誌/mention.md', line: 1, snippet: '[[ok#見出し]] を参照', raw: '[[ok#見出し]]' },
    ])
  })

  it('リンクされていないノートのバックリンクは空', async () => {
    const r = await call(`/api/backlinks?path=${encodeURIComponent('table.md')}`)
    expect(await r.json()).toMatchObject({ backlinks: [] })
  })

  it('path が無ければ 400', async () => {
    expect((await call('/api/backlinks')).status).toBe(400)
  })

  it('GET /api/links は出ているリンクを解決して返す (壊れリンクは path: null)', async () => {
    const r = await call(`/api/links?path=${encodeURIComponent('hub.md')}`)
    const body = (await r.json()) as { links: { target: string; path: string | null }[] }
    expect(body.links).toEqual([
      { target: 'ok', heading: null, alias: null, path: 'ok.md', line: 3 },
      { target: '日誌/list', heading: null, alias: '一覧', path: '日誌/list.md', line: 4 },
      { target: '存在しない', heading: null, alias: null, path: null, line: 5 },
    ])
  })

  it('GET /api/broken-links は vault 全体の壊れリンクを返す', async () => {
    const r = await call('/api/broken-links')
    expect(await r.json()).toMatchObject({ broken: [{ from: 'hub.md', target: '存在しない', line: 5 }] })
  })
})

describe('リネームすると [[リンク]] が追従する (task #5)', () => {
  beforeEach(async () => {
    await writeFile(join(root, 'hub.md'), '[[ok]] と [[ok|表示名]] と [[ok#見出し]]\n\n```md\n[[ok]]\n```\n')
    await ctx.noteIndex.start()
  })

  it('リンク先の書き換えで見出しと表示名は保たれる', async () => {
    await call('/api/move', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ from: 'ok.md', to: 'renamed.md' }),
    })
    expect(await readFile(join(root, 'hub.md'), 'utf8'))
      .toBe('[[renamed]] と [[renamed|表示名]] と [[renamed#見出し]]\n\n```md\n[[ok]]\n```\n')
  })

  it('更新したファイルを応答で返す', async () => {
    const r = await call('/api/move', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ from: 'ok.md', to: 'renamed.md' }),
    })
    expect(await r.json()).toMatchObject({ ok: true, linksUpdated: ['hub.md'] })
  })

  it('フォルダを跨いで動かしてもノート名が変わらなければ本文はそのまま (無駄な diff を作らない)', async () => {
    const r = await call('/api/move', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ from: 'ok.md', to: '日誌/ok.md' }),
    })
    expect(await r.json()).toMatchObject({ linksUpdated: [] })
    expect(await readFile(join(root, 'hub.md'), 'utf8')).toContain('[[ok]]')
  })

  it('フォルダごと動かしても追従する', async () => {
    await writeFile(join(root, 'hub.md'), '[[日誌/list]] と [[list]]\n')
    await ctx.noteIndex.start()
    await call('/api/move', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ from: '日誌', to: 'diary' }),
    })
    expect(await readFile(join(root, 'hub.md'), 'utf8')).toBe('[[diary/list]] と [[list]]\n')
  })
})

describe('添付を動かすと ![[…]] が追従する (task #64)', () => {
  const move = async (from: string, to: string): Promise<unknown> => (await call('/api/move', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ from, to }),
  })).json()
  const hub = (): Promise<string> => readFile(join(root, 'hub.md'), 'utf8')

  beforeEach(async () => {
    await mkdir(join(root, 'assets'), { recursive: true })
    await writeFile(join(root, 'assets/x.png'), 'x')
  })

  it('リネームで書き換わり、幅は残り、コードの中は変わらない', async () => {
    await writeFile(join(root, 'hub.md'), '![[assets/x.png|420]] と ![[x.png]] と [[assets/x.png]]\n\n`![[assets/x.png]]`\n\n```md\n![[assets/x.png]]\n```\n')
    expect(await move('assets/x.png', 'assets/y.png')).toMatchObject({ linksUpdated: ['hub.md'] })
    expect(await hub()).toBe('![[assets/y.png|420]] と ![[y.png]] と [[assets/y.png]]\n\n`![[assets/x.png]]`\n\n```md\n![[assets/x.png]]\n```\n')
  })

  it('フォルダごと動かしても、中の添付とノートの両方に追従する', async () => {
    await writeFile(join(root, '日誌/図.png'), 'x')
    await writeFile(join(root, 'hub.md'), '![[日誌/図.png|300]] と [[日誌/list]] と ![[assets/x.png]]\n')
    expect(await move('日誌', 'diary')).toMatchObject({ linksUpdated: ['hub.md'] })
    expect(await hub()).toBe('![[diary/図.png|300]] と [[diary/list]] と ![[assets/x.png]]\n')
  })

  it('表の中の幅つき画像でも、セルが割れない', async () => {
    await writeFile(join(root, 'hub.md'), '| 図 | 説明 |\n| - | - |\n| ![[assets/x.png\\|80]] | あ |\n')
    await move('assets/x.png', 'assets/y.png')
    expect(await hub()).toBe('| 図 | 説明 |\n| - | - |\n| ![[assets/y.png\\|80]] | あ |\n')
  })

  it('`v1.2` のようなノートの名前は、添付と取り違えない', async () => {
    await writeFile(join(root, 'v1.2.md'), '# v1.2\n')
    await writeFile(join(root, 'hub.md'), '[[v1.2]] と ![[v1.2]]\n')
    await move('v1.2.md', 'v1.3.md')
    expect(await hub()).toBe('[[v1.3]] と ![[v1.3]]\n')
  })
})

describe('REST: tags (task #9)', () => {
  beforeEach(async () => {
    await writeFile(join(root, 'work.md'), '---\ntags: [仕事]\n---\n\n#読書/SF のメモ\n')
    await writeFile(join(root, '日誌/day.md'), '今日は #仕事 をした\n')
    await ctx.noteIndex.start()
  })

  it('GET /api/tags は件数つきで多い順に返る', async () => {
    const body = (await (await call('/api/tags')).json()) as { tags: { tag: string; count: number }[] }
    expect(body.tags).toEqual([
      { tag: '仕事', count: 2 },
      { tag: '読書/SF', count: 1 },
    ])
  })

  it('GET /api/tags/notes でそのタグのノートが返る (親タグは子にも一致)', async () => {
    const r = await call(`/api/tags/notes?tag=${encodeURIComponent('読書')}`)
    const body = (await r.json()) as { notes: { path: string }[] }
    expect(body.notes.map((n) => n.path)).toEqual(['work.md'])
  })

  it('tag が無ければ 400', async () => {
    expect((await call('/api/tags/notes')).status).toBe(400)
  })
})

describe('REST: search の絞り込み (task #8)', () => {
  beforeEach(async () => {
    await writeFile(join(root, 'work.md'), '#仕事\n\nメモを書く\n')
    await writeFile(join(root, '日誌/day.md'), 'メモを書く\n')
    await ctx.noteIndex.start()
  })

  it('folder で絞れる', async () => {
    const r = await call(`/api/search?q=${encodeURIComponent('メモ')}&folder=${encodeURIComponent('日誌')}`)
    const body = (await r.json()) as { hits: { path: string }[] }
    expect([...new Set(body.hits.map((h) => h.path))]).toEqual(['日誌/day.md'])
  })

  it('tag で絞れる', async () => {
    const r = await call(`/api/search?q=${encodeURIComponent('メモ')}&tag=${encodeURIComponent('仕事')}`)
    const body = (await r.json()) as { hits: { path: string }[] }
    expect([...new Set(body.hits.map((h) => h.path))]).toEqual(['work.md'])
  })

  it('検索語が空でもタグだけで一覧できる', async () => {
    const r = await call(`/api/search?q=&tag=${encodeURIComponent('仕事')}`)
    const body = (await r.json()) as { hits: { path: string; kind: string }[] }
    expect(body.hits).toEqual([{
      path: 'work.md', line: 0, snippet: 'work.md', match: { start: 0, length: 0 }, kind: 'title',
    }])
  })

  it('tag を並べると、全部が付いたノートだけになる', async () => {
    await writeFile(join(root, 'both.md'), '#仕事/調査 と #急ぎ\n')
    await ctx.noteIndex.start()
    const paths = async (query: string): Promise<string[]> =>
      ((await (await call(`/api/search?q=&${query}`)).json()) as { hits: { path: string }[] }).hits.map((h) => h.path)
    expect(await paths(`tag=${encodeURIComponent('仕事')}`)).toEqual(['both.md', 'work.md'])
    expect(await paths(`tag=${encodeURIComponent('仕事')}&tag=${encodeURIComponent('急ぎ')}`)).toEqual(['both.md'])
  })

  it('sort で並べ替えてから切り詰め、更新日時を添える。知らない並び順は断る', async () => {
    await utimes(join(root, 'work.md'), new Date('2020-01-01T00:00:00Z'), new Date('2020-01-01T00:00:00Z'))
    await utimes(join(root, '日誌/day.md'), new Date('2021-01-01T00:00:00Z'), new Date('2021-01-01T00:00:00Z'))
    const get = async (sort: string): Promise<{ hits: { path: string }[]; truncated: boolean; updated: Record<string, string> }> =>
      (await call(`/api/search?q=${encodeURIComponent('メモ')}&limit=1&sort=${sort}`)).json() as never
    expect(await get('updated')).toMatchObject({ hits: [{ path: '日誌/day.md' }], truncated: true, updated: { '日誌/day.md': '2021-01-01T00:00:00.000Z' } })
    expect((await get('name')).hits[0]?.path).toBe('日誌/day.md')
    expect((await get('relevance')).updated).toEqual({ 'work.md': '2020-01-01T00:00:00.000Z' })
    expect((await call('/api/search?q=a&sort=size')).status).toBe(400)
  })

  it('条件が何も無ければ空 (vault 全件を返さない)', async () => {
    expect(await (await call('/api/search?q=')).json()).toMatchObject({ hits: [] })
  })
})

describe('REST: 埋め込みの中身', () => {
  const embed = async (target: string): Promise<unknown> => (await call(`/api/embed?target=${encodeURIComponent(target)}`)).json()

  it('長いノートは記法の切れ目で切り、無い見出しはそう返す', async () => {
    const items = Array.from({ length: 300 }, (_, i) => `- **項目 ${String(i)}**`).join('\n')
    await writeFile(join(root, 'ok.md'), `---\ntags: [a]\n---\n\n# ok\n\n${items}\n`)
    const result = await embed('ok') as { excerpt: string; truncated: boolean }
    expect(result.truncated).toBe(true)
    expect(result.excerpt.startsWith('# ok\n')).toBe(true)
    expect(result.excerpt).toMatch(/\n- \*\*項目 \d+\*\*$/)
    expect(result.excerpt.split('\n').length).toBeLessThanOrEqual(40)
    expect(await embed('ok#無い')).toMatchObject({ path: 'ok.md', headingMissing: true })
  })
})

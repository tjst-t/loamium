/** @vitest-environment node */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from 'cordis'
import { createApp } from '@loamium/server/src/app'
import { COMMANDS, run, usage } from '../run'

let root: string
let ctx: Context
/** CLI が実際に叩いたもの (`GET /api/notes/a.md`) */
let called: string[]

interface Result { code: number; out: string; err: string; bytes: Uint8Array | undefined }

async function cli(args: string[], stdin = ''): Promise<Result> {
  const result: Result = { code: 0, out: '', err: '', bytes: undefined }
  result.code = await run(args, {
    stdout: (data) => { if (typeof data === 'string') result.out += data; else result.bytes = data },
    stderr: (text) => { result.err += text },
    stdin: () => Promise.resolve(stdin),
  })
  return result
}
const jsonOf = async (args: string[], stdin?: string): Promise<unknown> => JSON.parse((await cli([...args, '--json'], stdin)).out)
const rest = async (path: string, init?: RequestInit): Promise<unknown> =>
  ((await ctx.http.fetch(new Request(`http://test${path}`, init))) as Response).json()
const note = (path: string): Promise<string> => readFile(join(root, path), 'utf8')

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'loamium-cli-'))
  await mkdir(join(root, 'system/smart-folders'), { recursive: true })
  await mkdir(join(root, 'system/templates'), { recursive: true })
  await writeFile(join(root, 'a.md'), '---\nstatus: 進行中\nrating: 3\n---\n\n# A\n\n[[b]] と [[無い]] #仕事\n\n- [ ] 牛乳\n- [ ] 卵\n')
  await writeFile(join(root, 'b.md'), '# B\n\n## 節\n\nほんぶん\n')
  await writeFile(join(root, 'system/smart-folders/work.yaml'), 'title: 仕事\nquery: "LIST FROM #仕事"\n')
  await writeFile(join(root, 'system/templates/memo.md'), '# memo\n')
  ctx = await createApp({ vaultRoot: root, port: 0, hostname: '127.0.0.1', logLevel: 0 })
  called = []
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    called.push(`${init?.method ?? 'GET'} ${new URL(url).pathname}`)
    return ctx.http.fetch(new Request(url, init))
  })
})
afterEach(async () => {
  vi.unstubAllGlobals()
  await ctx.fiber.dispose()
  await rm(root, { recursive: true, force: true })
})

describe('REST と 1:1', () => {
  /** CLI から呼ばないもの。足すときは理由を書く */
  const NOT_FOR_CLI: Record<string, string> = {
    'GET /api/features': '画面が機能の有効・無効を見るためのもの',
    'DELETE /api/files/:path{.+}': '`rm` がノート・フォルダ・添付をまとめて受ける',
  }

  it('どのエンドポイントにも、呼ぶコマンドがある', async () => {
    const all: string[][] = [
      ['health'], ['ls'], ['tree'], ['cat', 'a.md'], ['write', 'w.md', 'x'], ['new', 'n.md', 'x'], ['append', 'w.md', 'y'],
      ['patch', 'w.md', 'x', 'z'], ['mv', 'w.md', 'w2.md'], ['cp', 'w2.md'], ['rm', 'w2.md'], ['mkdir', 'dir'], ['rm', 'dir'],
      ['journal', '2026-01-01'], ['journal-append', 'x', '--date', '2026-01-01'], ['fmt', '--dry-run'],
      ['search', 'A'], ['query', 'LIST'], ['backlinks', 'b.md'], ['links', 'a.md'], ['broken-links'], ['tags'], ['tag', '仕事'], ['embed', 'b'],
      ['props'], ['props', 'a.md'], ['prop', 'set', 'a.md', 'k', 'v'], ['prop', 'types'], ['prop', 'type', 'k', 'select'], ['bookmarks'], ['bookmark', 'a.md'],
      ['tasks'], ['task', 'vocab'], ['task', 'vocab', 'status', 'todo'], ['task', 'done', 'b.md', '0'],
      ['settings'], ['settings', 'theme', 'dark'], ['samples'], ['init-samples'], ['export', 'a.md', '--out', join(root, 'a.html')],
      ['smart-folders'], ['smart-folder', 'run', 'work'], ['smart-folder', 'save', 'x', 'LIST'], ['smart-folder', 'order', 'x'], ['smart-folder', 'rm', 'x'],
      ['templates'], ['template-options', 'memo', 'x'], ['new', '--template', 'memo'],
      ['commands'], ['command', 'run', 'x'], ['command', 'options', 'x', 'y'],
      ['command', 'save', 'x', 'steps: [{ kind: journal-append, content: a }]'], ['command', 'rm', 'x'],
      ['upload', join(root, 'a.md'), 'x.txt'], ['files'], ['dir'], ['file', 'assets/x.txt'],
      ['agent'], ['agent', 'config'], ['agent', 'config', '--model', 'm'], ['agent', 'config', '--search-url', 'http://x/'], ['agent', 'hide', '日記'],
      ['agent', 'ask', 'x'], ['agent', 'show', 'x'], ['agent', 'allow', 'x', 'full'], ['agent', 'stop', 'x'], ['agent', 'rm', 'x'],
      ['agent', 'job'], ['agent', 'job', 'add', '朝', 'x', '--at', '0 7 * * *'], ['agent', 'job', 'off', '朝'], ['agent', 'job', 'run', '朝'], ['agent', 'job', 'rm', '朝'],
      ['sync'], ['sync', 'status'], ['sync', 'conflicts'], ['sync', 'resolve', 'mine'], ['sync', 'link', '/nowhere'], ['sync', 'config', '--no-token'],
      ['tools'], ['help'], ['help', 'notes'],
    ]
    for (const args of all) await cli(args)
    // 流しっぱなしで終わらないので、呼んだことだけを見る
    void cli(['watch'])
    await vi.waitFor(() => { expect(called).toContain('GET /api/events') })

    const missing = ctx.http.routes
      .filter(({ method }) => method !== 'ALL')
      .map(({ method, path }) => ({ name: `${method} ${path}`, pattern: new RegExp(`^${method} ${path.replace(/:\w+\{\.\+\}/g, '.+').replace(/:\w+/g, '[^/]+')}$`) }))
      .filter(({ name, pattern }) => NOT_FOR_CLI[name] === undefined && !called.some((item) => pattern.test(item)))
    expect(missing.map(({ name }) => name)).toEqual([])
  })

  it.each([
    [['ls'], '/api/notes'],
    [['tree'], '/api/tree'],
    [['search', 'ほんぶん'], `/api/search?q=${encodeURIComponent('ほんぶん')}`],
    [['search', '--tag', '仕事', '--tag', '無い', '--folder', 'x', '--sort', 'name'], `/api/search?q=&tag=${encodeURIComponent('仕事')}&tag=${encodeURIComponent('無い')}&folder=x&sort=name`],
    [['search', '--tag', '仕事'], `/api/search?q=&tag=${encodeURIComponent('仕事')}`],
    [['backlinks', 'b.md'], '/api/backlinks?path=b.md'],
    [['links', 'a.md'], '/api/links?path=a.md'],
    [['broken-links'], '/api/broken-links'],
    [['tags'], '/api/tags'],
    [['tag', '仕事'], `/api/tags/notes?tag=${encodeURIComponent('仕事')}`],
    [['props', 'a.md'], '/api/properties?path=a.md'],
    [['props'], '/api/properties/keys'],
    [['tasks'], '/api/tasks'],
    [['bookmarks'], '/api/bookmarks'],
    [['smart-folders'], '/api/smart-folders'],
    [['smart-folder', 'run', 'work'], '/api/smart-folders/work/run'],
    [['files'], '/api/files'],
    [['dir'], '/api/browse'],
    [['dir', '/', '--deep'], '/api/browse?deep=1'],
    [['samples'], '/api/vault/samples'],
    [['export', 'a.md', '--check'], '/api/export/check?path=a.md'],
    [['templates'], '/api/templates'],
    [['sync', 'status'], '/api/sync/status'],
    [['tools'], '/api/agent/tools'],
  ])('%j --json は REST の応答そのまま', async (args, path) => {
    expect(await jsonOf(args)).toEqual(await rest(path))
  })
})

describe('--json と終了コード', () => {
  it('本文だけを返すものは、パスを添えて包む', async () => {
    expect(await jsonOf(['cat', 'b.md'])).toEqual({ path: 'b.md', content: await note('b.md') })
  })

  it('書いたときも JSON だけが出る', async () => {
    const { out, err, code } = await cli(['append', 'b.md', '追記', '--json'])
    expect([JSON.parse(out), err, code]).toEqual([{ ok: true, path: 'b.md' }, '', 0])
  })

  it.each([
    [['cat', '無い.md'], 1, 'not_found'],
    [['new', 'a.md', 'x'], 1, 'conflict'],
    [['query', 'HOGE'], 1, 'invalid_query'],
    [['embed', '無い'], 1, 'not_found'],
    [['embed', 'b#無い節'], 1, 'not_found'],
    [['cat'], 2, 'usage'],
    [['なにこれ'], 2, 'usage'],
    [['search', '--limt=3', 'x'], 2, 'usage'],
    [['search', '--limit', '三', 'x'], 2, 'usage'],
    [['task', 'done', 'a.md', 'x'], 2, 'usage'],
    [['constructor'], 2, 'usage'],
  ])('%j は失敗する', async (args, code, error) => {
    const result = await cli([...args, '--json'])
    expect(result.code).toBe(code)
    expect(result.err.trim().split('\n')).toHaveLength(1)
    expect(JSON.parse(result.err)).toMatchObject({ error, message: expect.any(String) as string })
    // 人向けでも同じ終了コード
    const plain = await cli(args)
    expect([plain.code, plain.err.startsWith('エラー: ')]).toEqual([code, true])
  })

  it('サーバーに届かないときは、そう言う', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('fetch failed')))
    const { code, err } = await cli(['ls', '--json'])
    expect([code, (JSON.parse(err) as { error: string }).error]).toEqual([1, 'unreachable'])
  })

  it('使い方に全部のコマンドが載り、1 つだけも見られる', async () => {
    for (const name of Object.keys(COMMANDS)) expect(usage()).toContain(`loamium ${name}`)
    expect((await cli(['task', '--help'])).out).toContain('task done')
  })
})

describe('書き込み', () => {
  it('本文は引数でも標準入力でも渡せる', async () => {
    await cli(['write', 'x.md', '引数'])
    expect(await note('x.md')).toBe('引数\n')
    await cli(['write', 'x.md'], '標準入力\n')
    expect(await note('x.md')).toBe('標準入力\n')
  })

  it('本文を付け忘れた write は、今ある中身を消さない', async () => {
    const before = await note('b.md')
    expect((await cli(['write', 'b.md'])).code).toBe(2)
    expect(await note('b.md')).toBe(before)
  })

  it('-- から後ろは、オプションに見えても文字として書く', async () => {
    await cli(['append', 'b.md', '--', '--json', 'の説明'])
    expect(await note('b.md')).toContain('--json の説明')
  })

  it.each(['C#.md', '何?.md', '100%.md', 'a%23.md', 'x&y=z.md'])('名前に記号があっても、そのファイルに書く: %s', async (path) => {
    await cli(['write', path, '中身'])
    expect(await note(path)).toBe('中身\n')
    expect((await cli(['cat', path])).out).toBe('中身\n')
    expect((await cli(['rm', path])).code).toBe(0)
    expect((await cli(['ls'])).out).not.toContain(path)
  })

  it('.. を含むパスは、別の API に届く前に断る', async () => {
    for (const args of [['cat', '../tree'], ['write', '../smart-folders', '{}'], ['rm', 'x/../../smart-folders/work'], ['mkdir', '..'], ['file', '../health', '--out', join(root, 'x')]]) {
      const { code, err } = await cli([...args, '--json'])
      expect([code, (JSON.parse(err) as { error: string }).error]).toEqual([1, 'invalid_path'])
    }
    expect(called).toEqual([])
  })

  it('旧版の名前でも使える', async () => {
    expect((await cli(['read', 'b.md'])).out).toBe(await note('b.md'))
    await cli(['rename', 'b.md', 'c.md'])
    expect(await note('a.md')).toContain('[[c]]')
  })

  it('プロパティの種類と選択肢を決められ、auto で消せる', async () => {
    const { out } = await cli(['prop', 'type', 'genre', 'multi-select', '--options', 'SF:blue, 短編, 9:30'])
    expect(out).toBe('genre\tmulti-select\tSF:blue,短編,9:30\n')
    await cli(['prop', 'set', 'a.md', 'genre', 'SF, 短編'])
    expect(await note('a.md')).toContain('genre:\n  - SF\n  - 短編\n')
    expect((await cli(['prop', 'type', 'genre', 'auto'])).out).toBe('')
    expect((await cli(['prop', 'type', 'genre', '色'])).code).not.toBe(0)
  })

  it('プロパティは、型を書かなければ今の型のまま変わる', async () => {
    await cli(['prop', 'set', 'a.md', 'rating', '5'])
    await cli(['prop', 'set', 'a.md', 'due', '2026-01-02', '--type', 'date'])
    await cli(['prop', 'set', 'a.md', 'tags', '仕事, 家'])
    await cli(['prop', 'rename', 'a.md', 'status', '状態'])
    expect(await rest('/api/properties?path=a.md')).toMatchObject({
      properties: [
        { key: '状態', value: '進行中' }, { key: 'rating', type: 'star', value: 5 },
        { key: 'due', type: 'date' }, { key: 'tags', type: 'tags', value: ['仕事', '家'] },
      ],
    })
    await cli(['prop', 'unset', 'a.md', 'due'])
    expect(await note('a.md')).not.toContain('due')
  })

  it('プロパティの名前は、ほかと重なるもの・無いものには変えない', async () => {
    const before = await note('a.md')
    expect((await cli(['prop', 'rename', 'a.md', 'status', 'rating'])).err).toContain('同じ名前')
    expect((await cli(['prop', 'rename', 'a.md', '無い', 'x'])).err).toContain('ありません')
    expect(await note('a.md')).toBe(before)
  })

  it('tasks が出した行番号で、そのタスクだけが変わる', async () => {
    const row = (await cli(['tasks', 'a.md'])).out.split('\n').find((line) => line.includes('卵'))?.split('\t') ?? []
    const line = row[1] ?? ''
    expect((await cli(['task', 'done', 'a.md', line])).out).toContain('卵')
    await cli(['task', 'set', 'a.md', line, 'priority', 'high'])
    expect(await note('a.md')).toMatch(/- \[ \] 牛乳\n- \[x\] 卵 \[priority:: high\]/)
    await cli(['task', 'unset', 'a.md', line, 'priority'])
    await cli(['task', 'undone', 'a.md', line])
    expect(await note('a.md')).toMatch(/- \[ \] 牛乳\n- \[ \] 卵\n/)
  })

  it('スマートフォルダを作って、引いて、消せる', async () => {
    await cli(['smart-folder', 'save', '進行', 'LIST WHERE status = "進行中"', '--id', 'doing', '--order', '2'])
    expect((await cli(['smart-folder', 'run', 'doing'])).out).toBe('a.md\n')
    expect(await rest('/api/smart-folders')).toMatchObject({ folders: [{ id: 'doing', order: 2 }, { id: 'work' }] })
    await cli(['smart-folder', 'rm', 'doing'])
    expect((await cli(['smart-folder', 'pin', 'a.md', '--name', 'よく見る', '--id', 'top'])).out).toBe('保存しました: top\n')
    expect((await cli(['smart-folder', 'order', 'top'])).out).toBe('top\tよく見る\ta.md\nwork\t仕事\tLIST FROM #仕事\n')
    await cli(['smart-folder', 'rm', 'top'])
    expect((await cli(['smart-folders'])).out).toBe('work\t仕事\tLIST FROM #仕事\n')
  })

  it('ブックマークを付けて外せる', async () => {
    await cli(['bookmark', 'b.md'])
    expect((await cli(['bookmarks'])).out).toBe('b.md\tb\n')
    await cli(['bookmark', 'b.md', '--off'])
    expect((await cli(['bookmarks'])).out).toBe('')
  })

  it('添付はバイト列のまま入れて、そのまま取り出せる', async () => {
    const bytes = new Uint8Array([0, 255, 13, 10, 128])
    const outside = await mkdtemp(join(tmpdir(), 'loamium-up-'))
    const local = join(outside, '図 100%#.bin')
    await writeFile(local, bytes)
    try {
      const path = (await cli(['upload', local])).out.trim()
      expect(path).toMatch(/^assets\/図.100%#\.bin$/)
      expect([...(await cli(['file', path])).bytes ?? []]).toEqual([...bytes])
      expect((await cli(['upload', local, '図/'])).out).toMatch(/^図\//)
      expect(await jsonOf(['file', path, '--out', local])).toMatchObject({ path, size: 5 })
      expect((await cli(['rm', path])).code).toBe(0)
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })
})

describe('表示', () => {
  it('クエリは種類ごとに、機械でも読める形で出す', async () => {
    expect((await cli(['query', 'LIST FROM #仕事'])).out).toBe('a.md\n')
    expect((await cli(['query', 'TABLE status, rating FROM #仕事'])).out).toBe('path\tstatus\trating\na.md\t進行中\t3\n')
    expect((await cli(['query'], 'TASK FROM #仕事')).out).toBe((await cli(['tasks', 'a.md'])).out)
  })

  it('リンクは行き先まで、壊れたものは - で出す', async () => {
    expect((await cli(['links', 'a.md'])).out).toBe('8\tb\tb.md\n8\t無い\t-\n')
    expect((await cli(['broken-links'])).out).toBe('a.md:8: [[無い]]\n')
    expect((await cli(['backlinks', 'b.md'])).out).toMatch(/^a\.md:8: /)
    expect((await cli(['embed', 'b#節'])).out).toBe('ほんぶん\n')
  })
})

describe('sync', () => {
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

  it('できないときは理由を出して 1 で終わる。トークンは引数では受けない', async () => {
    expect(await cli(['sync'])).toMatchObject({ code: 1, err: expect.stringContaining('git init') as unknown })
    expect(JSON.parse((await cli(['sync', '--json'])).err)).toMatchObject({ error: 'no_repo' })
    expect((await cli(['sync', 'config', '--token', 'secret'])).code).toBe(2)
    expect((await cli(['sync', 'config', '--token', '-'], '\n')).code).toBe(2)
    expect((await cli(['sync', 'config', '--auto', 'yes'])).code).toBe(2)
    expect((await cli(['sync', 'config', '--auto', 'on'])).code).toBe(1)
    expect(await cli(['sync', 'config', '--token', '-'], 'secret\n')).toMatchObject({ code: 0, out: expect.stringContaining('トークン: あり') as unknown })
  })

  it('git の用意から、つないで送るまでを 1 回でする', async () => {
    const remote = await mkdtemp(join(tmpdir(), 'loamium-cli-remote-'))
    try {
      git('init', '-q', '--bare', '-b', 'main', remote)
      expect((await cli(['sync', 'link', remote, '--token', 'secret'])).code).toBe(2)
      expect((await cli(['sync', 'link'])).code).toBe(1)
      expect(await cli(['sync', 'link', remote])).toMatchObject({ code: 0, out: '送りました\n' })
      expect(git('-C', remote, 'show', 'main:b.md')).toContain('ほんぶん')
    } finally {
      await rm(remote, { recursive: true, force: true })
    }
  })

  it('同期先を決めて送る', async () => {
    const remote = await mkdtemp(join(tmpdir(), 'loamium-cli-remote-'))
    try {
      git('init', '-q', '-b', 'main')
      git('init', '-q', '--bare', '-b', 'main', remote)
      expect((await cli(['sync', 'config', '--remote', remote])).out).toContain(`同期先: ${remote} (main)`)
      expect(await cli(['sync'])).toMatchObject({ code: 0, out: '送りました\n' })
      expect((await cli(['sync', 'config', '--auto', 'on'])).out).toContain('自動: する')
      expect((await cli(['sync', 'config', '--auto', 'off'])).out).toContain('自動: しない')
      expect(await cli(['sync'])).toMatchObject({ code: 0, out: '変わったものはありません\n' })
      expect(git('-C', remote, 'show', 'main:b.md')).toContain('ほんぶん')

      // もう 1 台が同じ行を変えた
      const other = join(remote, 'other')
      git('clone', '-q', remote, other)
      await writeFile(join(other, 'b.md'), '相手\n')
      git('-C', other, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qam', 'x')
      git('-C', other, 'push', '-q', 'origin', 'HEAD:main')
      await writeFile(join(root, 'b.md'), '自分\n')
      expect(await cli(['sync'])).toMatchObject({ code: 1, out: 'ぶつかり\tb.md\n' })
      expect((await cli(['sync', 'conflicts'])).out).toBe('b.md\tこの端末: 7 バイト\t同期先: 7 バイト\n')
      expect((await cli(['sync', 'resolve'])).code).toBe(2)
      expect((await cli(['sync', 'resolve', 'x'])).code).toBe(2)
      expect((await cli(['sync', 'resolve', '--mine', 'z.md'])).code).toBe(2)
      expect(await cli(['sync', 'resolve', 'theirs', '--both', 'b.md'])).toMatchObject({ code: 0, out: expect.stringContaining('送りました') as unknown })
      expect(git('-C', remote, 'show', 'main:b.md')).toBe('自分\n\n相手\n')
    } finally {
      await rm(remote, { recursive: true, force: true })
    }
  })
})

describe('export', () => {
  it('名前を書けばそこへ、書き出したものと抜けたものを伝える', async () => {
    await cli(['write', 'e.md', '# 題\n\n![[無い.png]]\n'])
    const out = join(root, 'out.html')
    const done = await cli(['export', 'e.md', '--out', out])
    expect([done.code, done.out, done.err]).toEqual([0, `書き出しました: ${out}\n`, '見つかりません: 無い.png\n'])
    expect(await readFile(out, 'utf8')).toContain('題</h1>')
    expect((await cli(['export', 'e.md', '--check'])).out).toContain('見つかりません: 無い.png')
  })

  it('名前を書かないときは、もうあるファイルを消さない', async () => {
    await cli(['write', 'package.md', 'x'])
    const spot = join(process.cwd(), 'package.html')
    await writeFile(spot, 'たいせつ')
    try {
      expect((await cli(['export', 'package.md'])).code).toBe(2)
      expect(await readFile(spot, 'utf8')).toBe('たいせつ')
    } finally { await rm(spot, { force: true }) }
  })

  it('知らない形式と、ノートでないものは断る', async () => {
    expect((await cli(['export', 'a.md', '--format', 'docx'])).code).toBe(2)
    expect((await cli(['export', 'x.png'])).code).toBe(1)
  })
})

describe('init-samples', () => {
  it('入れて数を返す。もう一度なら何もせず、--force で直したガイドが戻る', async () => {
    expect((await cli(['samples'])).out).toMatch(/^folder\tsamples\nindex\t\(まだありません\)\nfiles\t0\//)
    const first = (await cli(['init-samples'])).out
    expect(first).toMatch(/^\d+ 個を入れました\n目次: samples\/index\.md\n$/)
    expect((await cli(['init-samples'])).out).toMatch(/^0 個を入れました \(もうある \d+ 個はそのまま\)/)
    await cli(['write', 'samples/index.md', '# 直した'])
    expect((await cli(['init-samples', '--force'])).out).toMatch(/^1 個を入れました/)
    expect(await note('samples/index.md')).toContain('# Loamium 機能サンプル集')
  })
})

describe('agent job', () => {
  it('予定を足し、変え、止め、消す。権限を付けなければ読み取りだけ', async () => {
    expect((await cli(['agent', 'job', 'add', '朝', 'まとめて', '--at', '0 7 * * 1,3', '--turns', '5'])).out).toMatch(/^朝 {2}毎週月・水 7:00 {2}次は /)
    expect(await jsonOf(['agent', 'job'])).toMatchObject({ jobs: [{ name: '朝', prompt: 'まとめて', permissions: ['read'], maxTurns: 5 }] })
    expect((await cli(['agent', 'job', 'set', '朝', '--name', '夜', '--at', '0 22 * * *', '--allow', 'notes-rw'])).out).toContain('夜  毎日 22:00')
    expect((await cli(['agent', 'job', 'off', '夜'])).out).toContain('止めています')
    expect((await cli(['agent', 'job', 'rm', '夜'])).code).toBe(0)
    expect((await cli(['agent', 'job'])).err).toContain('予定はありません')
  })

  it('書き方が違えば、足さずに断る。接続先が無ければ今すぐは動かせない', async () => {
    expect((await cli(['agent', 'job', 'add', '朝', 'x'])).code).toBe(2)
    expect((await cli(['agent', 'job', 'add', '朝', 'x', '--at', '0 25 * * *'])).err).toContain('時は 0〜23')
    expect((await cli(['agent', 'job', 'add', '朝', 'x', '--at', '0 7 * * *', '--allow', 'root'])).code).toBe(2)
    expect((await cli(['agent', 'job', 'set', '朝'])).code).toBe(2)
    await cli(['agent', 'job', 'add', '朝', 'x', '--at', '0 7 * * *'])
    expect(await cli(['agent', 'job', 'run', '朝'])).toMatchObject({ code: 1, err: expect.stringContaining('接続先が設定されていません') as string })
  })
})

describe('settings', () => {
  it('テーマと置き場所を変え、決めないに戻せる', async () => {
    expect((await cli(['settings'])).out).toBe('theme\tsystem\nfolder\t(最後に触ったフォルダ)\n')
    await cli(['settings', 'theme', 'dark'])
    expect((await cli(['settings', 'folder', 'メモ/'])).out).toBe('theme\tdark\nfolder\tメモ\n')
    expect((await cli(['settings', 'folder', '/'])).out).toContain('folder\t/\n')
    expect((await cli(['settings', 'folder', '--last'])).out).toContain('folder\t(最後に触ったフォルダ)\n')
    for (const wrong of [['theme', 'blue'], ['folder'], ['color']]) expect((await cli(['settings', ...wrong])).code).toBe(2)
  })
})

describe('task vocab', () => {
  it('渡した並びに置き換える。書かなかった名前と完了は引き継ぐ', async () => {
    const { out, code } = await cli(['task', 'vocab', 'status', 'todo', 'review=レビュー待ち', 'done'])
    expect([code, out.split('\n').slice(0, 4)]).toEqual([0, ['status\ttodo\t未着手', 'status\treview\tレビュー待ち', 'status\tdone\t完了\t完了', 'priority\tlow\t低']])
    expect((await cli(['task', 'vocab', 'status', 'todo', 'fin=おわり', '--done', 'fin'])).out).toContain('status\tfin\tおわり\t完了\n')
  })

  it('知らない種類や、選択肢に無い --done は書かずに断る', async () => {
    expect((await cli(['task', 'vocab', 'due', 'x'])).code).toBe(2)
    expect((await cli(['task', 'vocab', 'status', 'todo', '--done', 'fin'])).code).toBe(2)
    await expect(note('system/settings.yaml')).rejects.toThrow()
  })
})

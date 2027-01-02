/** @vitest-environment node */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from 'cordis'
import { resolveAttachment, resolveWikiLink, rewriteWikiLinks, isAttachment } from '@loamium/shared'
import { createApp } from '@loamium/server/src/app'
import { runAsAgent } from '@loamium/server/src/agent-scope'
import type { SamplesStatus, SeedResult } from '../contract'

const SOURCE = join(import.meta.dirname, '../../../../server/src/samples')
let root: string
let ctx: Context

async function rest<T>(path: string, body?: unknown): Promise<T> {
  const init = body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }
  return (await ctx.http.fetch(new Request(`http://x${path}`, init))).json() as Promise<T>
}
const status = (): Promise<SamplesStatus> => rest('/api/vault/samples')
const seed = (body: unknown = {}): Promise<SeedResult> => rest('/api/vault/seed', body)
const text = (path: string): Promise<string> => readFile(join(root, path), 'utf8')
async function filesIn(dir: string): Promise<string[]> {
  const found = await readdir(dir, { recursive: true, withFileTypes: true })
  return found.filter((item) => item.isFile()).map((item) => join(item.parentPath, item.name).slice(dir.length + 1))
    .filter((path) => !path.startsWith('.loamium')).sort()
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'loamium-samples-'))
  ctx = await createApp({ vaultRoot: root, port: 0, hostname: '127.0.0.1', logLevel: 0 })
})
afterEach(async () => {
  await ctx.fiber.dispose()
  await rm(root, { recursive: true, force: true })
})

describe('サンプルを入れる', () => {
  it('空の vault に全部入る。system/ は同じ場所、ほかは samples/ の下', async () => {
    const source = await filesIn(SOURCE)
    expect(await status()).toEqual({ folder: 'samples', index: null, total: source.length, missing: source.length })
    expect(await seed()).toEqual({ seeded: source.length, skipped: 0, index: 'samples/index.md' })
    expect(await filesIn(root)).toEqual(source.map((path) => (path.startsWith('system/') ? path : `samples/${path}`)).sort())
    expect(await status()).toEqual({ folder: 'samples', index: 'samples/index.md', total: source.length, missing: 0 })
    // 画像は 1 バイトも変わらない
    expect(await readFile(join(root, 'samples/assets/サンプル画像.png'))).toEqual(await readFile(join(SOURCE, 'assets/サンプル画像.png')))
  })

  it('入れたものがそのまま動く: 目次のリンク・画像・例のクエリ・見本の設定', async () => {
    await seed()
    const notes = await ctx.vault.list()
    const files = (await ctx.vault.listFiles()).map(({ path }) => path)
    const broken: string[] = []
    rewriteWikiLinks(await text('samples/index.md'), ({ target }) => {
      const found = isAttachment(target) ? resolveAttachment(target, files) : resolveWikiLink(target, notes, 'samples/index.md')
      // 書き方の説明に出てくる `[[リンク]]` などは、コードの中なのでここには来ない
      if (found === null) broken.push(target)
      return null
    })
    expect(broken).toEqual([])
    const guide = await text('samples/機能ガイド/dataview の使い方.md')
    const queries = [...guide.matchAll(/^```dataview\n([^]*?)\n```$/gm)].map(([, query = '']) => query)
    expect(queries[0]).toContain('FROM "samples/機能ガイド"')
    expect(queries.length).toBeGreaterThan(3)
    // どの例も、入れた直後から結果が出る
    for (const query of queries) expect(JSON.stringify(await rest('/api/query', { query })), query).toContain('samples/')
    expect((await rest<{ folders: unknown[] }>('/api/smart-folders')).folders).toHaveLength(4)
    const { commands } = await rest<{ commands: { problem?: string }[] }>('/api/commands')
    expect(commands).toHaveLength(3)
    // 議事録まとめは AI を使うので、接続先を決めるまでは動かない
    expect(commands.map(({ problem }) => problem).filter((problem) => problem !== undefined)).toEqual([expect.stringContaining('接続先が設定されていません')])
  })

  it('今あるファイルは変えない。もう一度入れても、消したものだけが戻る', async () => {
    await mkdir(join(root, 'system/templates'), { recursive: true })
    await writeFile(join(root, 'system/templates/journal.md'), '# 自分の雛形\n')
    await writeFile(join(root, 'index.md'), '# 自分の目次\n')
    const first = await seed()
    expect(first).toMatchObject({ skipped: 1, index: 'samples/index.md' })
    await writeFile(join(root, 'samples/機能ガイド/タスク.md'), '# 書き込んだ\n')
    await rm(join(root, 'samples/機能ガイド/ブックマーク.md'))
    expect(await seed()).toMatchObject({ seeded: 1 })
    expect(await text('system/templates/journal.md')).toBe('# 自分の雛形\n')
    expect(await text('index.md')).toBe('# 自分の目次\n')
    expect(await text('samples/機能ガイド/タスク.md')).toBe('# 書き込んだ\n')
  })

  it('force で戻るのは置き場所の中だけ。同じ中身のものは書かない', async () => {
    await seed()
    const original = await text('samples/機能ガイド/タスク.md')
    await writeFile(join(root, 'samples/機能ガイド/タスク.md'), '# 書き込んだ\n')
    await writeFile(join(root, 'samples/assets/サンプル画像.png'), 'x')
    await writeFile(join(root, 'system/templates/journal.md'), '# 自分の雛形\n')
    expect(await seed({ force: true })).toMatchObject({ seeded: 2 })
    expect(await text('samples/機能ガイド/タスク.md')).toBe(original)
    expect(await text('system/templates/journal.md')).toBe('# 自分の雛形\n')
  })

  it.each(['資料/使い方', ''])('移してあれば (「%s」)、足りないものはそこに入る', async (folder) => {
    await seed()
    const at = (path: string): string => join(root, folder, path)
    await mkdir(at('.'), { recursive: true })
    for (const name of ['機能ガイド', 'データ', 'assets', 'index.md']) await rename(join(root, 'samples', name), at(name))
    await rm(join(root, 'samples'), { recursive: true })
    await rm(at('機能ガイド/dataview の使い方.md'))
    expect(await status()).toMatchObject({ folder, missing: 1 })
    expect(await seed()).toMatchObject({ seeded: 1 })
    expect(await readFile(at('機能ガイド/dataview の使い方.md'), 'utf8')).toContain(`FROM "${folder === '' ? '' : `${folder}/`}機能ガイド"`)
    expect((await filesIn(root)).some((path) => path.startsWith('samples/'))).toBe(false)
  })
})

describe('エージェント', () => {
  const asAgent = (hidden: (path: string) => boolean): Promise<unknown> =>
    runAsAgent(['read', 'note_create'], hidden, async () => ctx.tools.get('seed_samples')?.run(ctx, {}))

  it('ノートだけを入れる。設定の見本と画像は入れない', async () => {
    expect(await asAgent(() => false)).toMatchObject({ skipped: 0, index: 'samples/index.md' })
    const files = await filesIn(root)
    expect(files).toContain('samples/機能ガイド/タスク.md')
    expect(files.filter((path) => !path.startsWith('samples/') || !path.endsWith('.md'))).toEqual([])
  })

  it('見せない場所には入れられない', async () => {
    await expect(asAgent((path) => path === 'samples' || path.startsWith('samples/'))).rejects.toThrow('見せない設定')
    expect(await filesIn(root)).toEqual([])
  })
})

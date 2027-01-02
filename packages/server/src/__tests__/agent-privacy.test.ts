/** エージェントに見せない場所 (ADR-0018)。中身だけでなく、名前やあることも漏らさない */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from 'cordis'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CAPABILITIES } from '@loamium/shared'
import { createApp } from '../app'

const ALL = CAPABILITIES.map((item) => item.id)
const NOW = new Date()
const pad = (n: number): string => String(n).padStart(2, '0')
const TODAY = `${String(NOW.getFullYear())}-${pad(NOW.getMonth() + 1)}-${pad(NOW.getDate())}`

const SECRET = '案件/社外秘/極秘計画.md'
const HIDDEN = ['案件/社外秘', 'system/templates/極秘雛形']

let root: string
let ctx: Context
const run = (name: string, args: Record<string, unknown> = {}): Promise<unknown> => ctx.tools.invoke(name, args, ALL)
const deny = (value: unknown): Promise<void> => writeFile(join(root, '.loamium/agent-privacy.json'), typeof value === 'string' ? value : JSON.stringify({ deny: value }))

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'loamium-privacy-'))
  ctx = await createApp({ vaultRoot: root, port: 0, hostname: '127.0.0.1', logLevel: 0 })
  await ctx.vault.write('a.md', '# a\n\n公開の本文 #公開\n')
  await ctx.vault.write('案件/公開.md', '# 公開\n')
  await ctx.vault.write('案件/社外秘/極秘計画.md', '---\nbookmark: true\nstatus: 極秘値\n極秘キー: 1\n---\n\n極秘本文 [[a]] [[a|極秘別名]] #極秘タグ\n\n- [ ] 極秘タスク\n\n![[極秘図.png]]\n')
  await ctx.vault.write('案件/社外秘/極秘表.csv', '極秘列\n')
  await ctx.vault.write('system/templates/極秘雛形.md', '# 極秘\n')
  await mkdir(join(root, '.loamium'), { recursive: true })
  await deny(HIDDEN)
})
afterEach(async () => {
  await ctx.fiber.dispose()
  await rm(root, { recursive: true, force: true })
})

const QUERIES = ['LIST', 'TABLE status', 'TASK', 'LIST FROM "案件"', 'LIST FROM #極秘タグ', 'LIST WHERE status = "極秘値"']
/** 読むツールの全部と、隠していなければ漏れる引数。ツールを増やしたら、ここに足さないと落ちる */
const READS: Record<string, Record<string, unknown>[]> = {
  list_notes: [{}], list_tree: [{}], list_files: [{}], list_tags: [{}], list_bookmarks: [{}], list_property_keys: [{}],
  list_tasks: [{}], templates_list: [{}], find_broken_links: [{}],
  read_note: [{ path: SECRET }], check_export: [{ path: SECRET }], list_folder: [{ deep: true }, { folder: '案件' }, { folder: '案件/社外秘' }], read_file: [{ path: '案件/社外秘/極秘表.csv' }], get_properties: [{ path: SECRET }],
  list_backlinks: [{ path: 'a.md' }], list_links: [{ path: SECRET }], journal_read: [{ date: '2026-01-02' }],
  search: [{ query: '極秘' }, { query: '', folder: '案件' }, { query: '', tag: '極秘タグ' }],
  notes_by_tag: [{ tag: '極秘タグ' }],
  read_embed: [{ target: '極秘計画' }, { target: '案件/社外秘/極秘計画' }],
  run_query: QUERIES.map((query) => ({ query })),
  run_smart_folder: [{ id: 'all' }, { id: 'secret' }],
  list_smart_folders: [{}], new_note_folder: [{}],
  template_options: [{ name: '選ぶ', var: 'n' }],
  command_options: [{ id: 'pick', param: 'n' }],
}
/** vault のノートを返さないもの */
const HARMLESS = ['sync_status', 'help', 'commands_list', 'task_vocab']

/** 渡した引数がそのまま返るのは漏れではないので、除いて見る */
async function leaks(name: string, args: Record<string, unknown>): Promise<boolean> {
  const result = await run(name, args).catch((error: unknown) => ({ failed: (error as Error).message }))
  const text = Object.values(args).reduce<string>((rest, value) => rest.replaceAll(JSON.stringify(value).slice(1, -1), ''), JSON.stringify(result))
  return /極秘|社外秘/.test(text)
}

describe('見せない場所', () => {
  it('読むツールの、どの結果にも出ない', async () => {
    await ctx.vault.write('journals/2026/01/2026-01-02.md', '極秘の日記\n')
    await ctx.vault.write('system/smart-folders/all.yaml', 'title: 全部\nquery: LIST\n')
    await ctx.vault.write('system/smart-folders/secret.yaml', `pin: ${SECRET}\n`)
    await ctx.vault.write('system/settings.yaml', 'defaultFolder: 案件/社外秘\n')
    await ctx.vault.write('system/templates/選ぶ.md', '---\nloamium-template:\n  vars:\n    - { name: n, type: select, optionsQuery: LIST }\n---\n{{n}}\n')
    await ctx.vault.write('system/commands/pick.yaml', 'name: 選ぶ\nparams:\n  - { name: n, type: select, optionsQuery: LIST }\nsteps:\n  - kind: journal-append\n    content: "{{n}}"\n')
    expect(ctx.tools.list(['read']).map((tool) => tool.name).sort()).toEqual([...Object.keys(READS), ...HARMLESS].sort())

    // 隠していなければ見えること (見るところを間違えて、空振りしていないか)
    await deny([])
    for (const [name, calls] of Object.entries(READS)) {
      if (name === 'find_broken_links') continue // 隠したリンク先が切れて見えるだけ
      for (const args of calls) expect(await leaks(name, args), `隠す前: ${name} ${JSON.stringify(args)}`).toBe(true)
    }
    await deny([...HIDDEN, 'journals/2026'])
    for (const [name, calls] of Object.entries(READS)) {
      for (const args of calls) expect(await leaks(name, args), `隠した後: ${name} ${JSON.stringify(args)}`).toBe(false)
    }
  })

  it('あるものにも無いものにも、同じ答えを返す', async () => {
    const reason = async (path: string): Promise<string> =>
      run('read_note', { path }).then(() => '読めた', (error: unknown) => (error as Error).message.replace(path, ''))
    expect(await reason('案件/社外秘/極秘計画.md')).toContain('見せない設定')
    expect(await reason('案件/社外秘/ありません.md')).toBe(await reason('案件/社外秘/極秘計画.md'))
    for (const path of ['案件//社外秘/極秘計画.md', './案件/./社外秘/極秘計画.md', '案件\\社外秘\\極秘計画.md', '案件/社外秘/極秘計画.md'.normalize('NFD')]) {
      await expect(run('read_note', { path }), path).rejects.toThrow('見せない設定')
    }
  })

  it('どの権限でも、書く・作る・消す・動かすことができない', async () => {
    const path = '案件/社外秘/極秘計画.md'
    const before = await readFile(join(root, path), 'utf8')
    for (const [name, args] of [
      ['write_note', { path, content: 'x' }], ['note_append', { path, text: 'x' }], ['note_patch', { path, old: '極秘本文', new: 'x' }],
      ['note_create', { path: '案件/社外秘/new.md' }], ['folder_create', { path: '案件/社外秘/new' }],
      ['note_move', { from: path, to: 'b.md' }], ['note_move', { from: 'a.md', to: '案件/社外秘/a.md' }],
      ['note_delete', { path }], ['delete_file', { path: '案件/社外秘/極秘表.csv' }],
      ['set_property', { path, key: 'a', value: 'b' }], ['set_bookmark', { path, bookmark: false }],
      // 外側のフォルダごとなら触れる、ということが無いように
      ['note_move', { from: '案件', to: '別' }], ['note_delete', { path: '案件' }], ['note_move', { from: '案件/社外秘', to: '別' }],
    ] as const) {
      await expect(run(name, args), `${name} ${JSON.stringify(args)}`).rejects.toThrow('見せない設定')
    }
    expect(await readFile(join(root, path), 'utf8')).toBe(before)
    expect(await ctx.vault.exists('案件/公開.md')).toBe(true)
  })

  it('移動に付いてくるリンクは、見せない場所でも直す。直したことは知らせない', async () => {
    expect(await run('note_move', { from: 'a.md', to: 'c.md' })).toMatchObject({ linksUpdated: [] })
    expect(await ctx.vault.read('案件/社外秘/極秘計画.md')).toContain('[[c]]')
  })

  it('全体の整形でも触らない', async () => {
    const path = join(root, '案件/社外秘/極秘計画.md')
    await writeFile(path, '* 崩れた\n')
    expect(JSON.stringify(await run('fmt_vault'))).not.toMatch(/極秘|社外秘/)
    expect(await readFile(path, 'utf8')).toBe('* 崩れた\n')
  })

  it('ジャーナルを隠すと、読めず、追記もできない', async () => {
    await ctx.vault.write(`journals/${TODAY}.md`, '極秘の日記\n')
    await deny(['journals'])
    expect(JSON.stringify(await run('journal_read'))).not.toContain('極秘')
    await expect(run('journal_append', { text: 'x' })).rejects.toThrow('見せない設定')
  })

  it('人の操作には効かない', async () => {
    expect(ctx.noteIndex.paths()).toContain('案件/社外秘/極秘計画.md')
    expect(await ctx.vault.read('案件/社外秘/極秘計画.md')).toContain('極秘本文')
    await ctx.vault.move('案件', '別')
    expect(await ctx.vault.exists('別/社外秘/極秘計画.md')).toBe(true)
  })

  it('設定を変えたらすぐ効き、壊れていたら全部を隠す', async () => {
    await deny([])
    expect(await run('read_note', { path: '案件/社外秘/極秘計画.md' })).toBeTruthy()
    for (const broken of ['{', '[]', '{"deny":"案件"}', '{"deny":[1]}']) {
      await deny(broken)
      await expect(run('read_note', { path: 'a.md' }), broken).rejects.toThrow('見せない設定')
      expect(await run('list_notes')).toEqual({ paths: [] })
    }
  })
})

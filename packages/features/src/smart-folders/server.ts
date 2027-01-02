import { parseQuery, runQuery, QueryError, type QueryNote } from '@loamium/shared'
import { VaultNotFoundError } from '@loamium/server/src/errors'
import { defineFeature } from '@loamium/server/src/feature'
import type { Context } from 'cordis'
import { Document, isMap, parse as parseYaml, parseDocument } from 'yaml'
import { OLD_SMART_FOLDER_DIR, SMART_FOLDER_DIR, type SmartFolder, type SmartFolderResult } from './contract'

/**
 * スマートフォルダ (task #25 / ADR-0001〜0005)。
 *
 * 「条件で集まるフォルダ」を **vault の中の普通の YAML** (`system/smart-folders/<id>.yaml`) で持つ。
 * アプリの設定ファイルではないので、vault を別の場所へ移してもキャッシュを消しても残る。
 *
 * 中身は dataview と**同じクエリ文字列**。仕組みを二重に持たない (ADR-0001)。
 */

/** ファイル名から id を取る (`system/smart-folders/todos.yaml` → `todos`) */
const idOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1).replace(/\.ya?ml$/i, '')

function toFolder(id: string, raw: unknown): SmartFolder | null {
  if (typeof raw !== 'object' || raw === null) return null
  const record = raw as Record<string, unknown>
  const text = (key: string): string | undefined => {
    const value = record[key]
    return typeof value === 'string' ? value : undefined
  }
  const query = text('query')
  if (query === undefined) return null
  // 旧版の書き方は `title`。`name` は作り直しの途中で書いていたもの
  const folder: SmartFolder = { id, name: text('title') ?? text('name') ?? id, query }
  const icon = text('icon')
  if (icon !== undefined) folder.icon = icon
  if (typeof record['order'] === 'number') folder.order = record['order']
  return folder
}

/** 定義のファイル。同じ id が両方の置き場所にあれば `system/` が先に来る */
async function filesOf(ctx: Context): Promise<{ id: string; path: string }[]> {
  const files = (await ctx.vault.listFiles()).map((file) => file.path).filter((path) => /\.ya?ml$/i.test(path))
  return [SMART_FOLDER_DIR, OLD_SMART_FOLDER_DIR].flatMap((dir) =>
    files.filter((path) => path.startsWith(`${dir}/`)).map((path) => ({ id: idOf(path), path })))
}

async function listFolders(ctx: Context): Promise<SmartFolder[]> {
  const byId = new Map<string, string>()
  for (const { id, path } of await filesOf(ctx)) if (!byId.has(id)) byId.set(id, path)
  const folders = await Promise.all([...byId].map(async ([id, path]) => {
    try {
      return toFolder(id, parseYaml(await ctx.vault.read(path)))
    } catch {
      return null // 1 つ壊れていても他は出す
    }
  }))
  // 順番の無いものは最後、同じ順番ならファイル名順 (旧版と同じ)
  const orderOf = (folder: SmartFolder): number => folder.order ?? Number.MAX_SAFE_INTEGER
  return folders
    .filter((folder): folder is SmartFolder => folder !== null)
    .sort((a, b) => orderOf(a) - orderOf(b) || (a.id < b.id ? -1 : 1))
}

async function notesOf(ctx: Context): Promise<QueryNote[]> {
  const paths = ctx.noteIndex.paths()
  const notes = await Promise.all(paths.map(async (path): Promise<QueryNote | null> => {
    try {
      const mtime = await ctx.vault.mtime(path)
      const note: QueryNote = { path, content: await ctx.vault.read(path) }
      return mtime === undefined ? note : { ...note, mtime }
    } catch {
      return null
    }
  }))
  return notes.filter((note): note is QueryNote => note !== null)
}

async function runFolder(ctx: Context, id: string): Promise<SmartFolderResult | null> {
  const folder = (await listFolders(ctx)).find((entry) => entry.id === id)
  if (folder === undefined) return null
  try {
    return { folder, result: runQuery(parseQuery(folder.query), await notesOf(ctx)) }
  } catch (error: unknown) {
    if (error instanceof QueryError) return { folder, error: error.message }
    throw error
  }
}

type FolderInput = Omit<SmartFolder, 'id'> & { id?: string }

/**
 * 保存。**クエリを先に検算する** (壊れたものをファイルに残さない)。
 *
 * 渡されたものだけを書き換え、アイコンや並び順・コメント・知らないキーは残す。
 * 前の置き場所にあるものは、ここで `system/` へ移す。
 */
async function saveFolder(ctx: Context, input: FolderInput): Promise<SmartFolder> {
  parseQuery(input.query)
  const files = await filesOf(ctx)
  // 今ある id はそのまま使う (手で付けた `a.b.yaml` などを別のファイルにしない)
  const known = files.find((file) => file.id === input.id)
  const id = known?.id ?? slug(input.id ?? input.name)
  const current = (known ?? files.find((file) => file.id === id))?.path
  const inPlace = current?.startsWith(`${SMART_FOLDER_DIR}/`) === true
  const path = inPlace && current !== undefined ? current : `${SMART_FOLDER_DIR}/${id}.yaml`
  if (current !== undefined && !inPlace) await ctx.vault.move(current, path)

  const { content } = await ctx.vault.update(path, (text) => {
    const parsed = parseDocument(text)
    const doc = parsed.errors.length === 0 && isMap(parsed.contents) ? parsed : new Document({})
    doc.set('title', input.name)
    doc.set('query', input.query)
    if (input.icon !== undefined) doc.set('icon', input.icon)
    if (input.order !== undefined) doc.set('order', input.order)
    for (const key of ['id', 'name']) doc.delete(key)
    return doc.toString({ lineWidth: 0 })
  }, { initial: '' })
  return toFolder(id, parseYaml(content)) ?? { ...input, id }
}

/** 消す。両方の置き場所にあれば両方 (片方だけだと、隠れていたほうが出てくる) */
async function removeFolder(ctx: Context, id: string): Promise<{ id: string; removed: true }> {
  const files = (await filesOf(ctx)).filter((file) => file.id === id)
  if (files.length === 0) throw new VaultNotFoundError(`スマートフォルダが見つかりません: ${id}`)
  for (const file of files) await ctx.vault.remove(file.path)
  return { id, removed: true }
}

const slug = (text: string): string =>
  text.trim().replace(/[\\/:*?"<>|.]/g, '-').replace(/\s+/g, '-') || 'folder'

export const smartFoldersFeature = defineFeature({
  name: 'smartFolders',
  inject: ['vault', 'noteIndex'],

  routes: (app, ctx) => {
    app.get('/api/smart-folders', async (c) => c.json({ folders: await listFolders(ctx) }))

    app.get('/api/smart-folders/:id/run', async (c) => {
      const found = await runFolder(ctx, c.req.param('id'))
      return found === null ? c.json({ error: 'not_found' }, 404) : c.json(found)
    })

    app.post('/api/smart-folders', async (c) => {
      const raw: unknown = await c.req.json()
      const body = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
      const name = typeof body['name'] === 'string' ? body['name'].trim() : ''
      const query = typeof body['query'] === 'string' ? body['query'].trim() : ''
      if (name === '' || query === '') return c.json({ error: 'name_and_query_required' }, 400)
      const folder: FolderInput = { name, query }
      if (typeof body['id'] === 'string' && body['id'] !== '') folder.id = body['id']
      if (typeof body['icon'] === 'string') folder.icon = body['icon']
      if (typeof body['order'] === 'number') folder.order = body['order']
      try {
        return c.json(await saveFolder(ctx, folder))
      } catch (error: unknown) {
        // 壊れたクエリは保存しない (あとで「なぜか 0 件」になるより、いま断る)
        if (!(error instanceof QueryError)) throw error
        return c.json({ error: error.message }, 400)
      }
    })

    app.delete('/api/smart-folders/:id', async (c) => c.json(await removeFolder(ctx, c.req.param('id'))))
  },

  tools: [
    {
      name: 'list_smart_folders',
      description: 'スマートフォルダ (保存したクエリ) の一覧を返す。',
      capability: 'read',
      run: async (ctx) => ({ folders: await listFolders(ctx) }),
    },
    {
      name: 'run_smart_folder',
      description: 'スマートフォルダのクエリを走らせて、当てはまるノートを返す。',
      capability: 'read',
      parameters: { id: { type: 'string', description: 'スマートフォルダの id', required: true } },
      run: async (ctx, args) => {
        const found = await runFolder(ctx, String(args['id']))
        if (found === null) throw new Error(`スマートフォルダが見つかりません: ${String(args['id'])}`)
        return found
      },
    },
    {
      name: 'save_smart_folder',
      description: 'スマートフォルダを作る / 書き換える (vault の system/smart-folders/*.yaml)。渡さなかった icon と order は今のまま残る。',
      capability: 'smartfolder_write',
      parameters: {
        name: { type: 'string', description: '表示名', required: true },
        query: { type: 'string', description: 'dataview と同じクエリ', required: true },
        id: { type: 'string', description: 'ファイル名にする id (省略すると名前から作る)' },
        icon: { type: 'string', description: 'lucide のアイコン名' },
        order: { type: 'number', description: '並び順 (小さいほど上)' },
      },
      run: async (ctx, args) => {
        const folder: FolderInput = { name: String(args['name']), query: String(args['query']) }
        if (typeof args['id'] === 'string' && args['id'] !== '') folder.id = args['id']
        if (typeof args['icon'] === 'string') folder.icon = args['icon']
        if (typeof args['order'] === 'number') folder.order = args['order']
        return saveFolder(ctx, folder)
      },
    },
    {
      name: 'delete_smart_folder',
      description: 'スマートフォルダを消す (ノートは消えない)。',
      capability: 'smartfolder_write',
      parameters: { id: { type: 'string', description: 'スマートフォルダの id', required: true } },
      run: (ctx, args) => removeFolder(ctx, String(args['id'])),
    },
  ],

  help: [
    {
      name: 'smart-folders',
      body: `# スマートフォルダ

「条件で集まるフォルダ」です。中身は [[dataview]] と**同じクエリ文字列**で、
vault の \`system/smart-folders/<id>.yaml\` に置かれます (id はファイル名)。

\`\`\`yaml
title: 未完了TODO
icon: flame
query: LIST WHERE file.open_tasks SORT file.mtime DESC
order: 3
\`\`\`

アプリの設定ファイルではないので、vault を移してもキャッシュを消しても残ります。

## ツール

- \`list_smart_folders\` — 一覧
- \`run_smart_folder\` — そのフォルダのクエリを走らせる
- \`save_smart_folder\` — 作る / 書き換える (**クエリが壊れていれば保存しません**)
- \`delete_smart_folder\` — 消す (ノートは消えません)
`,
    },
  ],
})

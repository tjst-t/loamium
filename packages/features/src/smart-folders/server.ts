import { normalizeVaultPath, parseQuery, runQuery, QueryError, type Query, type QueryNote } from '@loamium/shared'
import { asHost, isHidden } from '@loamium/server/src/agent-scope'
import { VaultNotFoundError } from '@loamium/server/src/errors'
import { defineFeature } from '@loamium/server/src/feature'
import type { Context } from 'cordis'
import { Document, isMap, parse as parseYaml, parseDocument } from 'yaml'
import {
  ICON_NAMES, OLD_SMART_FOLDER_DIR, pinName, SMART_FOLDER_DIR, type SmartFolder, type SmartFolderInput, type SmartFolderResult,
} from './contract'

/**
 * スマートフォルダ (task #25 / ADR-0001〜0005)。
 *
 * 「条件で集まるフォルダ」を **vault の中の普通の YAML** (`system/smart-folders/<id>.yaml`) で持つ。
 * ## ピン留め

\`query\` の代わりに \`pin\` を書くと、よく使うノートかフォルダを 1 つ指せます。
\`title\` を省くと、指している先の名前になります。先の名前や場所が変わると、\`pin\` も自動で書き換わります。

\`\`\`yaml
pin: 案件/Hydra
\`\`\`

アプリの設定ファイルではないので、vault を別の場所へ移してもキャッシュを消しても残る。
 *
 * 中身は dataview と**同じクエリ文字列**。仕組みを二重に持たない (ADR-0001)。
 * ピン留めも同じ置き場所に `pin: <パス>` で書く (旧版は `.loamium/` にあり、同期で運ばれなかった)。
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
  const pin = text('pin')?.replace(/\/+$/, '')
  if (query === undefined && (pin === undefined || pin === '')) return null
  // 旧版の書き方は `title`。`name` は作り直しの途中で書いていたもの
  const name = text('title') ?? text('name')
  // 両方書いてあれば条件のほうを使う
  const folder: SmartFolder = query === undefined && pin !== undefined
    ? { id, name: name ?? pinName(pin), pin }
    : { id, name: name ?? id, ...(query === undefined ? {} : { query }) }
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
    // エージェントに見せない場所は、ピン留めの名前からも分からないようにする
    .filter((folder) => folder.pin === undefined || !isHidden(folder.pin))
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

const PINNED: Omit<Query, 'from'> = {
  kind: 'LIST', columns: [], fromAny: false, where: [], sort: [{ field: 'file.path', desc: false }], limit: null,
}

/** ピン留めの中身。ノートなら 1 件、フォルダなら中のノート全部 (下の階層も) をパスの順に */
async function runPin(ctx: Context, folder: SmartFolder, pin: string): Promise<SmartFolderResult> {
  if (!(await ctx.vault.exists(pin))) return { folder, error: `ピン留めした先が見つかりません: ${pin}` }
  const notes = (await notesOf(ctx)).filter((note) => note.path === pin || note.path.startsWith(`${pin}/`))
  return { folder, result: runQuery({ ...PINNED, from: [] }, notes) }
}

async function runFolder(ctx: Context, id: string): Promise<SmartFolderResult | null> {
  const folder = (await listFolders(ctx)).find((entry) => entry.id === id)
  if (folder === undefined) return null
  if (folder.pin !== undefined) return runPin(ctx, folder, folder.pin)
  try {
    return { folder, result: runQuery(parseQuery(folder.query ?? ''), await notesOf(ctx)) }
  } catch (error: unknown) {
    if (error instanceof QueryError) return { folder, error: error.message }
    throw error
  }
}

/** 定義のファイルを直す (無ければ作る)。コメントや知らないキーは残し、前の置き場所にあれば `system/` へ移す */
async function editFile(ctx: Context, id: string, edit: (doc: Document) => void): Promise<string> {
  const current = (await filesOf(ctx)).find((file) => file.id === id)?.path
  const inPlace = current?.startsWith(`${SMART_FOLDER_DIR}/`) === true
  const path = inPlace && current !== undefined ? current : `${SMART_FOLDER_DIR}/${id}.yaml`
  if (current !== undefined && !inPlace) await ctx.vault.move(current, path)
  const { content } = await ctx.vault.update(path, (text) => {
    const parsed = parseDocument(text)
    const doc = parsed.errors.length === 0 && isMap(parsed.contents) ? parsed : new Document({})
    edit(doc)
    return doc.toString({ lineWidth: 0 })
  }, { initial: '' })
  return content
}

/** 新しく作るときの id。**関係の無い今ある定義を上書きしない** (同じ名前の条件だけは、書き換えとみなす) */
async function newId(ctx: Context, name: string, pin: string | undefined): Promise<string> {
  const folders = await listFolders(ctx)
  const pinned = folders.find((folder) => pin !== undefined && folder.pin === pin)
  if (pinned !== undefined) return pinned.id
  const taken = new Set((await filesOf(ctx)).map((file) => file.id))
  const base = slug(name)
  for (let n = 1; ; n += 1) {
    const id = n === 1 ? base : `${base}-${String(n)}`
    if (!taken.has(id)) return id
    if (pin === undefined && folders.some((folder) => folder.id === id && folder.name === name && folder.query !== undefined)) return id
  }
}

/** ピン留めする先を確かめる。`資料/` のように書いてもよい */
async function checkPin(ctx: Context, path: string): Promise<string> {
  const pin = normalizeVaultPath(path.trim().replace(/\/+$/, ''))
  if (!(await ctx.vault.exists(pin))) throw new VaultNotFoundError(`ピン留めする先が見つかりません: ${pin}`)
  return pin
}

/**
 * 保存。**中身を先に検算する** (壊れたクエリや、無い場所へのピンをファイルに残さない)。
 * 渡されたものだけを書き換え、アイコンや並び順・コメント・知らないキーは残す。
 */
async function saveFolder(ctx: Context, input: SmartFolderInput): Promise<SmartFolder> {
  const { query } = input
  if (query !== undefined) parseQuery(query)
  const pin = query !== undefined || input.pin === undefined ? undefined : await checkPin(ctx, input.pin)
  const name = input.name ?? (pin === undefined ? '' : pinName(pin))
  // 今ある id はそのまま使う (手で付けた `a.b.yaml` などを別のファイルにしない)
  const known = input.id !== undefined && (await filesOf(ctx)).some((file) => file.id === input.id)
  const id = input.id === undefined ? await newId(ctx, name, pin) : known ? input.id : slug(input.id)

  const content = await editFile(ctx, id, (doc) => {
    // ピンの名前は、先の名前と違うときだけ書く (リネームに付いていくように)
    if (pin !== undefined && name === pinName(pin)) doc.delete('title')
    else doc.set('title', name)
    if (query !== undefined) { doc.set('query', query); doc.delete('pin') }
    else { doc.set('pin', pin); doc.delete('query') }
    if (input.icon === '') doc.delete('icon')
    else if (input.icon !== undefined) doc.set('icon', input.icon)
    if (input.order !== undefined) doc.set('order', input.order)
    for (const key of ['id', 'name']) doc.delete(key)
  })
  return toFolder(id, parseYaml(content)) ?? { id, name }
}

/** 並べ替え。渡した id を先頭からその順に並べ、残りは今の順で後ろに続ける */
async function orderFolders(ctx: Context, ids: readonly string[]): Promise<SmartFolder[]> {
  const folders = await listFolders(ctx)
  const unknown = ids.find((id) => !folders.some((folder) => folder.id === id))
  if (unknown !== undefined) throw new VaultNotFoundError(`スマートフォルダが見つかりません: ${unknown}`)
  const next = [...new Set([...ids, ...folders.map((folder) => folder.id)])]
  for (const [index, id] of next.entries()) {
    // 変わらないファイルには触らない (同期の差分を増やさない)
    if (folders.find((folder) => folder.id === id)?.order === index + 1) continue
    await editFile(ctx, id, (doc) => { doc.set('order', index + 1) })
  }
  return listFolders(ctx)
}

/** ノートやフォルダが動いたら、指しているピンも付いていく */
async function followPins(ctx: Context, from: string, to: string): Promise<void> {
  for (const { id, pin } of await listFolders(ctx)) {
    if (pin === undefined || !(pin === from || pin.startsWith(`${from}/`))) continue
    await editFile(ctx, id, (doc) => { doc.set('pin', to + pin.slice(from.length)) })
  }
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

/** 受け取ったものを整える。名前と、条件かピンのどちらか 1 つが要る (ピンなら名前は省ける) */
function inputOf(raw: unknown): SmartFolderInput | null {
  const body = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
  const text = (key: string): string => (typeof body[key] === 'string' ? body[key].trim() : '')
  const [name, query, pin] = [text('name'), text('query'), text('pin')]
  if ((query === '') === (pin === '') || (query !== '' && name === '')) return null
  return {
    ...(name === '' ? {} : { name }),
    ...(query === '' ? { pin } : { query }),
    ...(text('id') === '' ? {} : { id: text('id') }),
    ...(typeof body['icon'] === 'string' ? { icon: text('icon') } : {}),
    ...(typeof body['order'] === 'number' ? { order: body['order'] } : {}),
  }
}

const idsOf = (raw: unknown): string[] | null =>
  Array.isArray(raw) && raw.length > 0 && raw.every((id) => typeof id === 'string') ? raw : null

export const smartFoldersFeature = defineFeature({
  name: 'smartFolders',
  inject: ['vault', 'noteIndex'],

  routes: (app, ctx) => {
    ctx.on('vault/move', (from, to) => asHost(() => followPins(ctx, from, to)))

    app.get('/api/smart-folders', async (c) => c.json({ folders: await listFolders(ctx) }))

    app.get('/api/smart-folders/:id/run', async (c) => {
      const found = await runFolder(ctx, c.req.param('id'))
      return found === null ? c.json({ error: 'not_found' }, 404) : c.json(found)
    })

    app.post('/api/smart-folders', async (c) => {
      const input = inputOf(await c.req.json())
      if (input === null) return c.json({ error: 'name_and_query_or_pin_required' }, 400)
      try {
        return c.json(await saveFolder(ctx, input))
      } catch (error: unknown) {
        // 壊れたクエリは保存しない (あとで「なぜか 0 件」になるより、いま断る)
        if (!(error instanceof QueryError)) throw error
        return c.json({ error: error.message }, 400)
      }
    })

    app.put('/api/smart-folders/order', async (c) => {
      const ids = idsOf((await c.req.json() as { ids?: unknown } | null)?.ids)
      if (ids === null) return c.json({ error: 'ids_required' }, 400)
      return c.json({ folders: await orderFolders(ctx, ids) })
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
      description: 'スマートフォルダを作る / 書き換える (vault の system/smart-folders/*.yaml)。query か pin のどちらか 1 つを渡す。渡さなかった icon と order は今のまま残る。',
      capability: 'smartfolder_write',
      parameters: {
        name: { type: 'string', description: '表示名 (query なら必須。pin で省くと、指している先の名前)' },
        query: { type: 'string', description: 'dataview と同じクエリ' },
        pin: { type: 'string', description: 'ピン留めするノートかフォルダのパス' },
        id: { type: 'string', description: '書き換えるものの id (省略すると新しく作る)' },
        icon: { type: 'string', description: `アイコンの名前 (${ICON_NAMES.join(' / ')}) か絵文字。空文字で既定に戻す` },
        order: { type: 'number', description: '並び順 (小さいほど上)' },
      },
      run: async (ctx, args) => {
        const input = inputOf(args)
        if (input === null) throw new Error('query (と name) か、pin のどちらか 1 つを渡してください')
        return saveFolder(ctx, input)
      },
    },
    {
      name: 'order_smart_folders',
      description: 'スマートフォルダを並べ替える。渡した id を先頭からその順に並べ、残りは今の順で後ろに続ける。',
      capability: 'smartfolder_write',
      parameters: { ids: { type: 'string', description: '並べたい順の id (カンマ区切り)', required: true } },
      run: async (ctx, args) => {
        const given = args['ids']
        const ids = idsOf(typeof given === 'string' ? given.split(',').map((id) => id.trim()).filter((id) => id !== '') : given)
        if (ids === null) throw new Error('ids に、並べたい順の id を渡してください')
        return { folders: await orderFolders(ctx, ids) }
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
- \`save_smart_folder\` — 作る / 書き換える (**クエリが壊れている・ピンの先が無いときは保存しません**)
- \`order_smart_folders\` — 並べ替える
- \`delete_smart_folder\` — 消す (ノートは消えません)
`,
    },
  ],
})

import {
  applyPropertyEdit, countPropertyKeys, defOf, inferType, parsePropertyDef, parsePropertyDefs, PROPERTY_TYPES, readProperties,
  type Property, type PropertyDef, type PropertyDefs, type PropertyEdit, type PropertyType,
} from '@loamium/shared'
import { defineFeature } from '@loamium/server/src/feature'
import { InputError, VaultConflictError, VaultNotFoundError } from '@loamium/server/src/errors'
import type { Context } from 'cordis'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isMap, parse as parseYaml, parseDocument, type Document } from 'yaml'
import { DEFS_PATH, OLD_DEFS_PATH, type PropertyKeyCount, type PropertyTypeChange } from './contract'

/**
 * frontmatter のプロパティ (task #17)。
 *
 * 書き換えは**必ず 1 キーずつ**。ノート全体を受け取って上書きする API にすると、
 * 古い画面が持っていた frontmatter でまるごと巻き戻る (外部エディタ・エージェントが
 * 同じファイルを触る前提なので、この巻き戻りは実際に起きる)。
 */

async function readAll(ctx: Context): Promise<{ path: string; content: string }[]> {
  const paths = ctx.noteIndex.paths()
  const notes = await Promise.all(paths.map(async (path) => {
    try {
      return { path, content: await ctx.vault.read(path) }
    } catch {
      return null
    }
  }))
  return notes.filter((n): n is { path: string; content: string } => n !== null)
}

async function keysOfVault(ctx: Context): Promise<PropertyKeyCount[]> {
  return countPropertyKeys(await readAll(ctx), await defsOf(ctx))
}

/** 旧版の定義。`.loamium/` はノートの API からは読めない場所なので、このファイルだけを直に読む */
async function oldDefs(ctx: Context): Promise<Record<string, PropertyDef>> {
  try {
    return parsePropertyDefs(JSON.parse(await readFile(join(ctx.vault.config.root, OLD_DEFS_PATH), 'utf8')))
  } catch {
    return {}
  }
}

/** キーごとの種類と選択肢。設定が無い・壊れている vault でも、値の形から当てて使える */
async function defsOf(ctx: Context): Promise<Record<string, PropertyDef>> {
  try {
    const settings = parseYaml(await ctx.vault.read(DEFS_PATH)) as { properties?: unknown } | null
    if (settings?.properties !== undefined) return parsePropertyDefs(settings.properties)
  } catch {
    // 下で旧版の定義を見る
  }
  return oldDefs(ctx)
}

const toYaml = ({ type, options }: PropertyDef): unknown => (options === undefined
  ? { type }
  : { type, options: options.map((option) => (option.color === undefined ? option.value : { ...option })) })

/**
 * 1 キーの定義だけを書き換える。ほかの設定 (タスクの語彙など)・コメント・読めない定義は残す。
 * 初めて書くときに旧版の定義も一緒に移す (以後は `DEFS_PATH` だけを見る)。
 */
async function saveDef(ctx: Context, { key, type, options }: PropertyTypeChange): Promise<Record<string, PropertyDef>> {
  // 設定ファイルがまだ無くても「足す」ではない。追記だけのサーバーでは、見え方を変えさせない
  await ctx.vault.assertMode('property-types', DEFS_PATH, 'change')
  const old = await oldDefs(ctx)
  const { content } = await ctx.vault.update(DEFS_PATH, (text) => {
    const parsed = parseDocument(text)
    // ⚠️ 壊れた設定を新しいもので置き換えない。タスクの語彙まで消える
    if (parsed.errors.length > 0 || (parsed.contents !== null && !isMap(parsed.contents))) {
      throw new VaultConflictError(`${DEFS_PATH} を読めないので、種類を保存できません。ファイルを直してください`)
    }
    const doc = parsed as Document
    if (doc.contents === null) doc.contents = doc.createNode({})
    if (!isMap(doc.get('properties'))) {
      doc.set('properties', doc.createNode(Object.fromEntries(Object.entries(old).map(([name, def]) => [name, toYaml(def)]))))
    }
    if (type === null) doc.deleteIn(['properties', key])
    else {
      const current = parsePropertyDefs((doc.toJS() as { properties: unknown }).properties)
      const kept = options ?? (Object.hasOwn(current, key) ? current[key]?.options : undefined) ?? []
      doc.setIn(['properties', key], doc.createNode(toYaml(kept.length === 0 ? { type } : { type, options: kept })))
    }
    return doc.toString({ lineWidth: 0 })
  }, { initial: '' })
  return parsePropertyDefs((parseYaml(content) as { properties?: unknown } | null)?.properties)
}

function changeOf(raw: unknown): PropertyTypeChange {
  const body = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
  const key = typeof body['key'] === 'string' ? body['key'].trim() : ''
  if (key === '') throw new InputError('key_required', 'プロパティの名前を指定してください', ['key'])
  if (body['type'] === null) return { key, type: null }
  const def = parsePropertyDef(body)
  if (def === null) throw new InputError('invalid_type', `種類は ${PROPERTY_TYPES.join(' / ')} のどれかです`, ['type'])
  return { key, type: def.type, ...(Array.isArray(body['options']) ? { options: def.options ?? [] } : {}) }
}

/** 書き換え。値の `type` を省くと、今の種類か、決めてある種類で書く (数や真偽を、黙って文字に変えない) */
type Change = Omit<PropertyEdit, 'value'> & { value?: { type?: PropertyType; value: Property['value'] } }

/** 種類を省いて渡された値の種類。**合わない値は文字として書く** (`評価` に「高い」を渡して 0 にしない) */
function typeFor(content: string, key: string, value: Property['value'], defs: PropertyDefs): PropertyType {
  const type = readProperties(content, defs).find((property) => property.key === key)?.type ?? defOf(defs, key)?.type ?? inferType(key, value)
  const text = String(value ?? '').trim()
  if (type === 'boolean') return text === 'true' || text === 'false' ? type : 'text'
  if (type === 'number' || type === 'star' || type === 'progress') return text !== '' && Number.isFinite(Number(text)) ? type : 'text'
  return type
}

async function edit(ctx: Context, path: string, { value, ...rest }: Change): Promise<{ path: string }> {
  const defs = value !== undefined && value.type === undefined ? await defsOf(ctx) : {}
  await ctx.vault.update(path, (content) => {
    const change: PropertyEdit = value === undefined ? rest
      : { ...rest, value: { type: value.type ?? typeFor(content, rest.key, value.value, defs), value: value.value } }
    // 同じ名前が 2 つあると YAML として壊れる。元が無いのに「変えた」とも言わない
    if (change.renameTo !== undefined && change.renameTo !== change.key) {
      const keys = readProperties(content).map((property) => property.key)
      if (!keys.includes(change.key)) throw new VaultNotFoundError(`プロパティがありません: ${change.key}`)
      if (keys.includes(change.renameTo)) throw new VaultConflictError(`同じ名前のプロパティがあります: ${change.renameTo}`)
    }
    return applyPropertyEdit(content, change)
  })
  return { path }
}

/** 渡された種類。省いたときと、知らない種類のときは undefined (今の種類か、決めてある種類で書く) */
const asType = (value: unknown): { type?: PropertyType } => {
  const type = PROPERTY_TYPES.find((name) => name === value)
  return type === undefined ? {} : { type }
}

export const propertiesFeature = defineFeature({
  name: 'properties',
  inject: ['vault', 'noteIndex'],

  routes: (app, ctx) => {
    app.get('/api/properties/keys', async (c) => c.json({ keys: await keysOfVault(ctx) }))

    app.get('/api/properties', async (c) => {
      const path = c.req.query('path')
      if (path === undefined) return c.json({ error: 'path_required' }, 400)
      const content = await ctx.vault.read(path)
      return c.json({ path, properties: readProperties(content, await defsOf(ctx)) })
    })

    app.get('/api/property-types', async (c) => c.json({ types: await defsOf(ctx) }))
    app.put('/api/property-types', async (c) => c.json({ types: await saveDef(ctx, changeOf(await c.req.json())) }))

    app.put('/api/properties', async (c) => {
      const raw: unknown = await c.req.json()
      if (typeof raw !== 'object' || raw === null) return c.json({ error: 'invalid_body' }, 400)
      const body = raw as Record<string, unknown>
      const path = typeof body['path'] === 'string' ? body['path'] : null
      const key = typeof body['key'] === 'string' ? body['key'] : null
      if (path === null || key === null) return c.json({ error: 'path_and_key_required' }, 400)
      const change: Change = { key }
      if (body['remove'] === true) change.remove = true
      if (typeof body['renameTo'] === 'string') change.renameTo = body['renameTo']
      if ('value' in body) {
        change.value = { ...asType(body['type']), value: body['value'] as never }
      }
      return c.json(await edit(ctx, path, change))
    })
  },

  tools: [
    {
      name: 'list_property_keys',
      description: 'vault の frontmatter で使われているプロパティのキーを、種類と使用数つきで返す。選択肢のキーには、選べる値 (values) も付く。',
      capability: 'read',
      run: async (ctx) => ({ keys: await keysOfVault(ctx) }),
    },
    {
      name: 'get_properties',
      description: 'ノートの frontmatter プロパティを型つきで返す。',
      capability: 'read',
      parameters: { path: { type: 'string', description: 'vault 内のノートのパス', required: true } },
      run: async (ctx, args) => ({ properties: readProperties(await ctx.vault.read(String(args['path'])), await defsOf(ctx)) }),
    },
    {
      name: 'set_property',
      description: 'ノートの frontmatter のプロパティを 1 つ設定する (無ければ frontmatter ごと作る)。',
      capability: 'note_edit',
      parameters: {
        path: { type: 'string', description: 'vault 内のノートのパス', required: true },
        key: { type: 'string', description: 'プロパティ名', required: true },
        value: { type: 'string', description: '値。list / tags / multi-select はカンマ区切り。star は 0〜5、progress は 0〜100', required: true },
        type: { type: 'string', description: `${PROPERTY_TYPES.join(' | ')}。省くと、今の種類か、そのキーに決めてある種類` },
      },
      run: async (ctx, args) => edit(ctx, String(args['path']), {
        key: String(args['key']),
        value: { ...asType(args['type']), value: String(args['value']) },
      }),
    },
    {
      name: 'remove_property',
      description: 'ノートの frontmatter からプロパティを 1 つ消す。',
      capability: 'note_edit',
      parameters: {
        path: { type: 'string', description: 'vault 内のノートのパス', required: true },
        key: { type: 'string', description: 'プロパティ名', required: true },
      },
      run: async (ctx, args) => edit(ctx, String(args['path']), { key: String(args['key']), remove: true }),
    },
  ],

  help: [
    {
      name: 'properties',
      body: `# プロパティ (frontmatter)

ノート先頭の \`---\` で挟んだ YAML が**プロパティ**です。標準の frontmatter そのもので、
独自記法はありません。エディタの中ではなく、右の情報パネルで型つきで編集します。

\`\`\`
---
title: 走り書き
created: 2026-08-23
done: false
tags:
  - 仕事
---
\`\`\`

## 型

| 型 | 例 |
| --- | --- |
| text | \`title: 走り書き\` |
| number | \`count: 3\` |
| date | \`created: 2026-08-23\` |
| boolean | \`done: false\` |
| list | \`links: [a, b]\` |
| tags | \`tags: [仕事]\` (キー名が \`tags\` なら自動でこの型) |
| select | \`status: 進行中\` (選択肢から 1 つ) |
| multi-select | \`genre: [SF, 短編]\` (選択肢からいくつでも) |
| star | \`rating: 4\` (0〜5) |
| progress | \`progress: 40\` (0〜100) |
| url | \`source: https://example.com\` |
| note-link | \`parent: "[[企画]]"\` |

型はノートには書きません。キーの名前と値の形から当て、当たらないものは
\`system/settings.yaml\` の \`properties\` でキーごとに決めます (vault のどのノートでも同じ型になる)。
合わない値が入っているノートでは、その値に合う型で見せます。

\`\`\`yaml
properties:
  status:
    type: select
    options:
      - 未着手
      - { value: 進行中, color: blue }
\`\`\`

色は green / blue / amber / purple / red / gray。定義を変えられるのは人だけです (画面・CLI)。

## ツール

- \`list_property_keys\` — vault で使われているキー (型・使用数・選べる値)
- \`get_properties\` — そのノートのプロパティ
- \`set_property\` / \`remove_property\` — 1 キーずつ書き換える

⚠️ 書き換えは**必ず 1 キーずつ**行われます。ノート全体を上書きしないので、
別の書き手が同時に足したプロパティを巻き戻しません。コメントや並び順もそのまま残ります。
`,
    },
  ],
})

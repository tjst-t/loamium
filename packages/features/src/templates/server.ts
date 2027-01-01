import {
  fillTemplate, missingVars, parseTemplate, queryOptions, QueryError, templateScope, TEMPLATE_DIR,
  type QueryNote, type Template, type TemplateInput, type TemplateScope,
} from '@loamium/shared'
import { VaultConflictError, VaultNotFoundError } from '@loamium/server/src/errors'
import { defineFeature } from '@loamium/server/src/feature'
import type { Context } from 'cordis'
import type { OptionsResponse } from './contract'

/**
 * テンプレートからのノート作成 (task #23)。
 * 中身の解決は shared の `template.ts` にあり、ここは vault との橋渡しだけをする。
 */

/** 選択肢として返す数。多いときは打ち切ったことを知らせる */
const OPTION_LIMIT = 50

/** 渡された値では作れない。何が足りないか・違うかを `message` で伝える */
class TemplateInputError extends Error {
  constructor(readonly code: 'missing_vars' | 'invalid_option', message: string, readonly vars: string[]) { super(message) }
}

async function load(ctx: Context, name: string): Promise<{ template: Template; content: string }> {
  const wanted = `${TEMPLATE_DIR}/${name}.md`.normalize('NFC')
  // 索引から選ぶ。名前に `..` を書いて、ほかのノートを読ませない
  const path = ctx.noteIndex.paths().find((item) => item.normalize('NFC') === wanted)
  if (path === undefined) throw new VaultNotFoundError(`テンプレートが見つかりません: ${name}`)
  const content = await ctx.vault.read(path)
  return { template: parseTemplate(name, content), content }
}

async function list(ctx: Context): Promise<Template[]> {
  const names = ctx.noteIndex.paths()
    .filter((path) => path.startsWith(`${TEMPLATE_DIR}/`))
    .map((path) => path.slice(TEMPLATE_DIR.length + 1).replace(/\.md$/, ''))
    .sort((a, b) => a.localeCompare(b, 'ja'))
  const templates = await Promise.all(names.map((name) => load(ctx, name).then((found) => found.template, () => null)))
  // ジャーナル用は、その日を開いたときに自動で使われる。選んで作るものではない
  return templates.filter((item) => item !== null).filter((item) => item.name !== 'journal' || item.target !== null)
}

async function notesOf(ctx: Context): Promise<QueryNote[]> {
  const notes = await Promise.all(ctx.noteIndex.paths().map(async (path): Promise<QueryNote | null> => {
    try {
      const mtime = await ctx.vault.mtime(path)
      return { path, content: await ctx.vault.read(path), ...(mtime === undefined ? {} : { mtime }) }
    } catch {
      return null // 走査中に消えた
    }
  }))
  return notes.filter((note) => note !== null)
}

/** 手前に宣言された変数だけをクエリに差し込む (順番どおりに決まるようにする) */
function earlierVars(template: Template, name: string, vars: Readonly<Record<string, string>>): Record<string, string> {
  const before = template.vars.slice(0, template.vars.findIndex((item) => item.name === name))
  return Object.fromEntries(before.map((item) => [item.name, vars[item.name] ?? '']))
}

async function options(ctx: Context, name: string, varName: string, input: TemplateInput): Promise<OptionsResponse> {
  const { template } = await load(ctx, name)
  const query = template.vars.find((item) => item.name === varName)?.optionsQuery
  if (query === undefined) throw new VaultNotFoundError(`optionsQuery のある変数ではありません: ${varName}`)
  const scope = templateScope(template, input, new Date())
  const found = queryOptions(query, await notesOf(ctx), { ...scope, vars: earlierVars(template, varName, scope.vars) })
  return { options: found.slice(0, OPTION_LIMIT), truncated: found.length > OPTION_LIMIT }
}

/** 選択肢から選ぶ変数に、選択肢に無い値が入っていないか。候補が出せないときは通す */
async function checkOptions(ctx: Context, template: Template, scope: Required<TemplateScope>): Promise<void> {
  const strict = template.vars.filter((item) => item.type === 'select' && item.optionsQuery !== undefined)
  if (strict.length === 0) return
  const notes = await notesOf(ctx)
  for (const { name, optionsQuery = '' } of strict) {
    const value = scope.vars[name] ?? ''
    if (value === '') continue
    try {
      const found = queryOptions(optionsQuery, notes, { ...scope, vars: earlierVars(template, name, scope.vars) })
      if (found.length === 0 || found.includes(value)) continue
    } catch (error: unknown) {
      if (error instanceof QueryError) continue
      throw error
    }
    throw new TemplateInputError('invalid_option', `「${name}」の選択肢にありません: ${value}`, [name])
  }
}

/** 同じ名前があれば `_2` `_3` … を付ける。上書きはしない */
async function createFree(ctx: Context, path: string, content: string): Promise<string> {
  for (let n = 1; ; n += 1) {
    try {
      return await ctx.vault.create(n === 1 ? path : path.replace(/\.md$/i, `_${String(n)}.md`), content)
    } catch (error: unknown) {
      if (!(error instanceof VaultConflictError)) throw error
    }
  }
}

async function instantiate(ctx: Context, name: string, input: TemplateInput): Promise<{ path: string }> {
  const { template, content } = await load(ctx, name)
  const scope = templateScope(template, input, new Date())
  const missing = missingVars(template, scope.vars)
  if (missing.length > 0) {
    throw new TemplateInputError('missing_vars', `値が要る変数があります: ${missing.join('、')}`, missing)
  }
  await checkOptions(ctx, template, scope)
  const filled = fillTemplate(template, content, scope)
  return { path: await createFree(ctx, filled.path, filled.content) }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** 数や真偽で渡された値も文字として受ける */
function inputOf(vars: unknown, date: unknown): TemplateInput {
  const entries = isRecord(vars) ? Object.entries(vars).filter(([, value]) => value !== null && value !== undefined) : []
  return {
    vars: Object.fromEntries(entries.map(([key, value]) => [key, Array.isArray(value) ? value.join(', ') : String(value)])),
    ...(typeof date === 'string' && date !== '' ? { date } : {}),
  }
}

export const templatesFeature = defineFeature({
  name: 'templates',
  inject: ['vault', 'noteIndex'],

  routes: (app, ctx) => {
    app.get('/api/templates', async (c) => c.json({ templates: await list(ctx) }))

    app.post('/api/templates/instantiate', async (c) => {
      const body: unknown = await c.req.json()
      if (!isRecord(body) || typeof body['name'] !== 'string') return c.json({ error: 'name_required' }, 400)
      try {
        return c.json({ ok: true, ...(await instantiate(ctx, body['name'], inputOf(body['vars'], body['date']))) })
      } catch (error: unknown) {
        if (!(error instanceof TemplateInputError)) throw error
        return c.json({ error: error.code, message: error.message, vars: error.vars }, 400)
      }
    })

    app.post('/api/templates/options', async (c) => {
      const body: unknown = await c.req.json()
      if (!isRecord(body) || typeof body['name'] !== 'string' || typeof body['var'] !== 'string') {
        return c.json({ error: 'name_and_var_required' }, 400)
      }
      try {
        return c.json(await options(ctx, body['name'], body['var'], inputOf(body['vars'], body['date'])))
      } catch (error: unknown) {
        if (!(error instanceof QueryError)) throw error
        return c.json({ error: 'invalid_query', message: error.message }, 400)
      }
    })
  },

  tools: [
    {
      name: 'templates_list',
      description: 'テンプレートの一覧を返す。名前・説明・保存先・埋める変数 (必須か、選択肢) が分かる。',
      capability: 'read',
      run: async (ctx) => ({ templates: await list(ctx) }),
    },
    {
      name: 'template_options',
      description: 'optionsQuery のある変数に使える値 (ノートの名前) を返す。',
      capability: 'read',
      parameters: {
        name: { type: 'string', description: 'テンプレートの名前', required: true },
        var: { type: 'string', description: '変数の名前', required: true },
        vars: { type: 'object', description: '手前の変数の値 (クエリが参照しているとき)' },
      },
      run: (ctx, args) => options(ctx, String(args['name']), String(args['var']), inputOf(args['vars'], undefined)),
    },
    {
      name: 'template_instantiate',
      description:
        'テンプレートの変数を埋めてノートを作り、できたパスを返す。同じ名前があれば _2 などを付け、上書きしない。'
        + '必須の変数が足りないと、何が足りないかを伝えて失敗する。',
      capability: 'write',
      parameters: {
        name: { type: 'string', description: 'テンプレートの名前 (templates_list で確かめる)', required: true },
        vars: { type: 'object', description: '変数の名前 → 値' },
        date: { type: 'string', description: '{{date:…}} の基準日 (YYYY-MM-DD)。省略時は今日' },
      },
      run: (ctx, args) => instantiate(ctx, String(args['name']), inputOf(args['vars'], args['date'])),
    },
  ],

  help: [
    {
      name: 'templates',
      body: `# テンプレート

\`system/templates/<名前>.md\` に置いた Markdown から、変数を埋めてノートを作ります。

- \`templates_list\` — 一覧と、埋める変数
- \`template_options\` — \`optionsQuery\` のある変数に使える値
- \`template_instantiate\` — 変数を埋めてノートを作る

## 書き方

\`\`\`markdown
---
loamium-template:
  description: 議事録を作る
  target: "議事録/{{date:YYYY}}/{{date:DD}}_{{会議名}}"
  vars:
    - { name: 会議名, type: text, required: true }
    - { name: カテゴリ, type: select, options: [定例, 臨時], default: 定例 }
created: "{{date:YYYY-MM-DD}}"
---
# {{会議名}}
\`\`\`

\`loamium-template\` は設定で、できたノートには残りません。ほかの frontmatter と本文がノートになります。

| 記法 | 意味 |
| --- | --- |
| \`{{名前}}\` | 変数の値 |
| \`{{名前\\|代わり}}\` | 値が空なら代わりを使う |
| \`{{date:YYYY-MM-DD}}\` | 基準日。\`{{date:+1d:YYYY-MM-DD}}\` で前後の日 |
| \`{{now:HH:mm}}\` | 作ったときの時刻 |

- \`type\` は \`text\` / \`select\` / \`date\` / \`tags\`。\`tags\` の値は \`a, b\` のようにカンマで区切ります
- **\`{{date}}\` だけでは日付になりません** (「date」という変数になります)。書式を付けてください
- \`target\` が無ければ、テンプレートの名前がファイル名になります
- \`select\` に \`optionsQuery: LIST FROM #project\` と書くと、当てはまるノートの名前だけを受け付けます

## ジャーナル

\`system/templates/journal.md\` は、ジャーナルの新しい日を作るときに自動で使われます。
\`templates_list\` には出ません。
`,
    },
  ],
})

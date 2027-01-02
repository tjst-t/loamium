import type { TemplateInput } from '@loamium/shared'
import { defineFeature } from '@loamium/server/src/feature'
import { valuesOf } from '@loamium/server/src/field-options'
import { instantiate, list, options, remove, save } from './create'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const inputOf = (vars: unknown, date: unknown): TemplateInput => ({
  vars: valuesOf(vars), ...(typeof date === 'string' && date !== '' ? { date } : {}),
})

/** テンプレートからのノート作成 (task #23) */
export const templatesFeature = defineFeature({
  name: 'templates',
  inject: ['vault', 'noteIndex'],

  routes: (app, ctx) => {
    app.get('/api/templates', async (c) => c.json({ templates: await list(ctx) }))

    app.post('/api/templates/instantiate', async (c) => {
      const body: unknown = await c.req.json()
      if (!isRecord(body) || typeof body['name'] !== 'string') return c.json({ error: 'name_required' }, 400)
      return c.json({ ok: true, ...(await instantiate(ctx, body['name'], inputOf(body['vars'], body['date']))) })
    })

    app.post('/api/templates/options', async (c) => {
      const body: unknown = await c.req.json()
      if (!isRecord(body) || typeof body['name'] !== 'string' || typeof body['var'] !== 'string') {
        return c.json({ error: 'name_and_var_required' }, 400)
      }
      return c.json(await options(ctx, body['name'], body['var'], inputOf(body['vars'], body['date'])))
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
      capability: 'template_write',
      parameters: {
        name: { type: 'string', description: 'テンプレートの名前 (templates_list で確かめる)', required: true },
        vars: { type: 'object', description: '変数の名前 → 値' },
        date: { type: 'string', description: '{{date:…}} の基準日 (YYYY-MM-DD)。省略時は今日' },
      },
      run: (ctx, args) => instantiate(ctx, String(args['name']), inputOf(args['vars'], args['date'])),
    },
    {
      name: 'save_template',
      description:
        'テンプレートそのものを作る / 書き換える (system/templates/<名前>.md)。今あるものは overwrite: true のときだけ書き換える。'
        + '書き方は help の templates。保存した変数と保存先を返すので、意図どおりか確かめる。',
      capability: 'template_edit',
      parameters: {
        name: { type: 'string', description: 'テンプレートの名前 (.md は要らない)', required: true },
        content: { type: 'string', description: 'テンプレートの全文 (frontmatter の loamium-template も含む)', required: true },
        overwrite: { type: 'boolean', description: '今あるテンプレートを全文で書き換える' },
      },
      run: (ctx, args) => save(ctx, String(args['name']), String(args['content']), args['overwrite'] === true),
    },
    {
      name: 'delete_template',
      description: 'テンプレートを消す。作ったノートは消えない。',
      capability: 'template_edit',
      parameters: { name: { type: 'string', description: 'テンプレートの名前', required: true } },
      run: async (ctx, args) => ({ path: await remove(ctx, String(args['name'])), removed: true }),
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
- \`save_template\` — テンプレートそのものを作る / 書き換える (今あるものは \`overwrite: true\` のときだけ)
- \`delete_template\` — テンプレートを消す (作ったノートは消えない)

書き換えるときは、先に \`read_note\` で \`system/templates/<名前>.md\` を読み、頼まれたところだけを変えて全文を渡します。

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

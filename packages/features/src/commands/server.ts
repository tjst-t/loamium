import { defineFeature } from '@loamium/server/src/feature'
import { valuesOf } from '@loamium/server/src/field-options'
import { list, options, run } from './run'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * スマートコマンド (task #26)。`system/commands/*.yaml` に書いた手順を、値を聞いて実行する。
 * REST と CLI (`loamium commands` / `command run` / `command options`) が 1:1 で対応する。
 */
export const commandsFeature = defineFeature({
  name: 'commands',
  inject: ['vault', 'noteIndex'],

  routes: (app, ctx) => {
    app.get('/api/commands', async (c) => c.json({ commands: await list(ctx) }))

    app.post('/api/commands/run', async (c) => {
      const body: unknown = await c.req.json()
      if (!isRecord(body) || typeof body['id'] !== 'string') return c.json({ error: 'id_required' }, 400)
      return c.json(await run(ctx, body['id'], valuesOf(body['params'])))
    })

    app.post('/api/commands/options', async (c) => {
      const body: unknown = await c.req.json()
      if (!isRecord(body) || typeof body['id'] !== 'string' || typeof body['param'] !== 'string') {
        return c.json({ error: 'id_and_param_required' }, 400)
      }
      return c.json(await options(ctx, body['id'], body['param'], valuesOf(body['params'])))
    })
  },

  tools: [
    {
      name: 'commands_list',
      description: 'スマートコマンド (人が定義した定型の手順) の一覧を返す。id・説明・聞く値が分かる。problem があるものは実行できない。',
      capability: 'read',
      run: async (ctx) => ({ commands: await list(ctx) }),
    },
    {
      name: 'command_options',
      description: 'optionsQuery のある値に使える候補 (ノートの名前) を返す。',
      capability: 'read',
      parameters: {
        id: { type: 'string', description: 'スマートコマンドの id', required: true },
        param: { type: 'string', description: '値の名前', required: true },
        params: { type: 'object', description: '手前の値 (クエリが参照しているとき)' },
      },
      run: (ctx, args) => options(ctx, String(args['id']), String(args['param']), valuesOf(args['params'])),
    },
    {
      name: 'command_run',
      description:
        'スマートコマンドを実行する。手順ごとの結果を返し、失敗したところで止まる (ok が false)。終わった手順は元に戻らない。'
        + '足りない値・違う値があれば、何も書かずに失敗する。',
      capability: 'command_run',
      parameters: {
        id: { type: 'string', description: 'スマートコマンドの id (commands_list で確かめる)', required: true },
        params: { type: 'object', description: '値の名前 → 値。省いたものは既定値になる' },
      },
      run: (ctx, args) => run(ctx, String(args['id']), valuesOf(args['params'])),
    },
  ],

  help: [
    {
      name: 'commands',
      body: `# スマートコマンド

\`system/commands/<id>.yaml\` に書いた定型の手順です。値を聞いて、上から順に実行します。

- \`commands_list\` — 一覧と、聞く値
- \`command_options\` — \`optionsQuery\` のある値に使える候補
- \`command_run\` — 実行する

定義を作る・直すときは、YAML のファイルを書き換えます。書いたあと \`commands_list\` で \`problem\` が無いことを確かめてください。

## 書き方

\`\`\`yaml
name: 完了にする
description: ノートの状態を変えて、今日のジャーナルに残す
params:
  - { name: note, type: note, label: ノート, required: true }
  - { name: memo, type: text, label: ひとこと }
steps:
  - kind: prop-set
    target: "{{note}}"
    set: { status: 完了 }
  - kind: journal-append
    section: 完了
    content: "- {{note}} {{memo}}"
    when: "{{memo}}"
\`\`\`

\`params\` の \`type\` は \`string\` (1 行) / \`text\` (複数行) / \`date\` / \`select\` / \`note\` / \`boolean\` / \`number\`。
\`select\` には \`options\` か \`optionsQuery\` (\`LIST\` のクエリ) が要ります。\`{{…}}\` の記法は help トピック \`templates\` と同じです。

| kind | すること | 欄 |
| --- | --- | --- |
| \`journal-append\` | ジャーナルに足す | \`content\` / \`date\` \`section\` \`position\` |
| \`note-append\` | ノートに足す | \`target\` \`content\` / \`section\` \`position\` \`create\` |
| \`note-create\` | ノートを作る (同名なら \`_2\`) | \`target\` \`content\` |
| \`template-instantiate\` | テンプレートから作る | \`template\` / \`vars\` |
| \`prop-set\` | プロパティを変える | \`target\` / \`set\` \`unset\` |
| \`note-patch\` | 1 か所だけ置き換える | \`target\` \`old\` \`new\` |

- \`position\` は \`top\` / \`bottom\` / \`section\`。\`create: true\` なら無いノートを作ってから足します
- \`open: true\` を付けた手順のノートは、画面から実行したとき最後に開きます
- \`when\` は値が空・\`false\`・\`0\` なら飛ばします。\`when-not\` はその逆です
- 失敗したらそこで止まり、終わった手順は元に戻しません
- \`agent-run\` (AI に任せる手順) はまだ実行できません
`,
    },
  ],
})

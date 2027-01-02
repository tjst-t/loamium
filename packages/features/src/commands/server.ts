import { defineFeature } from '@loamium/server/src/feature'
import { valuesOf } from '@loamium/server/src/field-options'
import { InputError } from '@loamium/server/src/errors'
import { stream } from 'hono/streaming'
import { remove, save } from './define'
import { list, options, prepare } from './run'

/** 途中のプロキシに、黙っている接続を切らせない */
const KEEPALIVE_MS = 10_000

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

    // 止まるときに、動いている AI も止める
    const closing = new AbortController()
    ctx.effect(() => () => { closing.abort() })

    /**
     * AI に任せる手順は分単位でかかるので、待つ間は空白を送り続け、終わったら結果の JSON を送る
     * (JSON の前の空白は読み飛ばされるので、呼ぶ側はどちらも同じに読める)。**呼んだ側が接続を切ると中止する。**
     */
    app.post('/api/commands/run', async (c) => {
      // ほかのサイトのページは、確認なしで text/plain の POST を送れる。それで AI を動かされないようにする
      if (c.req.header('content-type')?.toLowerCase().startsWith('application/json') !== true) {
        throw new InputError('json_required', 'content-type: application/json で送ってください')
      }
      const body: unknown = await c.req.json()
      if (!isRecord(body) || typeof body['id'] !== 'string') return c.json({ error: 'id_required' }, 400)
      const { slow, start } = await prepare(ctx, body['id'], valuesOf(body['params']))
      if (!slow) return c.json(await start())
      c.header('content-type', 'application/json; charset=utf-8')
      c.header('cache-control', 'no-cache, no-transform')
      c.header('x-accel-buffering', 'no')
      return stream(c, async (out) => {
        const gone = new AbortController()
        out.onAbort(() => { gone.abort() })
        const wait = (): void => { out.write(' ').catch(() => { /* 切れただけ */ }) }
        wait()
        const timer = setInterval(wait, KEEPALIVE_MS)
        try {
          await out.write(JSON.stringify(await start(AbortSignal.any([gone.signal, closing.signal]))))
        } finally {
          clearInterval(timer)
        }
      })
    })

    app.put('/api/commands/:id{.+}', async (c) => {
      const body: unknown = await c.req.json()
      if (!isRecord(body) || typeof body['source'] !== 'string') return c.json({ error: 'source_required' }, 400)
      return c.json(await save(ctx, c.req.param('id'), body['source'], body['overwrite'] === true))
    })

    app.delete('/api/commands/:id{.+}', async (c) => c.json(await remove(ctx, c.req.param('id'))))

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
        + '足りない値・違う値があれば、何も書かずに失敗する。AI に任せる手順 (agent-run) があるものは、人だけが実行できる。',
      capability: 'command_run',
      parameters: {
        id: { type: 'string', description: 'スマートコマンドの id (commands_list で確かめる)', required: true },
        params: { type: 'object', description: '値の名前 → 値。省いたものは既定値になる' },
      },
      run: async (ctx, args) => (await prepare(ctx, String(args['id']), valuesOf(args['params']))).start(),
    },
    {
      name: 'save_command',
      description:
        'スマートコマンドの定義を作る / 書き換える。読めない定義は保存しない。今あるものは overwrite: true のときだけ書き換える。'
        + '手順に書けるのは自分に付いている権限の範囲だけで、AI に任せる手順 (agent-run) は書けない。書き方は help の commands。',
      capability: 'command_write',
      parameters: {
        id: { type: 'string', description: 'ファイル名にする id', required: true },
        source: { type: 'string', description: '定義の全文 (YAML)', required: true },
        overwrite: { type: 'boolean', description: '今ある定義を全文で書き換える' },
      },
      run: (ctx, args) => save(ctx, String(args['id']), String(args['source']), args['overwrite'] === true),
    },
    {
      name: 'delete_command',
      description: 'スマートコマンドの定義を消す。これまでに書き込んだノートは消えない。',
      capability: 'command_write',
      parameters: { id: { type: 'string', description: 'スマートコマンドの id', required: true } },
      run: (ctx, args) => remove(ctx, String(args['id'])),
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
- \`save_command\` — 定義を作る / 書き換える (今あるものは \`overwrite: true\` のときだけ)
- \`delete_command\` — 定義を消す

直すときは、先に \`read_file\` で定義 (\`commands_list\` の \`path\`) を読み、頼まれたところだけを変えて全文を渡します。
エージェントが書ける手順は、**自分に付いている権限の範囲だけ**です (\`note-patch\` なら \`note_edit\`、\`template-instantiate\` なら
\`template_write\`)。足りなければ、どの権限が要るかを人に伝えてください。\`agent-run\` は人だけが書けます。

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
| \`agent-run\` | AI に任せる | \`prompt\` / \`permissions\` \`maxTurns\` \`timeoutSec\` |

- \`position\` は \`top\` / \`bottom\` / \`section\`。\`create: true\` なら無いノートを作ってから足します
- \`open: true\` を付けた手順のノートは、画面から実行したとき最後に開きます
- \`when\` は値が空・\`false\`・\`0\` なら飛ばします。\`when-not\` はその逆です
- 失敗したらそこで止まり、終わった手順は元に戻しません
- \`agent-run\` の \`permissions\` は \`read-only\` (省略時) / \`notes-rw\` / \`full\` か権限の名前の一覧。書き込ませるなら必ず書きます。
  書き込む先は \`prompt\` で指示します。\`maxTurns\` は 1〜50 (既定 20)、\`timeoutSec\` は 10〜600 (既定 120) です
- **\`agent-run\` があるコマンドは、エージェントからは実行できません。** 人に実行してもらってください
`,
    },
  ],
})

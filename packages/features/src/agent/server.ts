import { parseGrants, type Capability } from '@loamium/shared'
import { InputError, VaultConflictError } from '@loamium/server/src/errors'
import { defineFeature } from '@loamium/server/src/feature'
import type { Context as HttpContext } from 'hono'
import { streamSSE } from 'hono/streaming'
import type { AgentConfigRequest, ChatEvent, SendRequest } from './contract'
import { JobScheduler } from './jobs'
import { AgentRunner } from './runner'
import {
  createSession, listSessions, privacyOf, readConfig, readSession, removeSession, saveSession, writeConfig, writePrivacy,
} from './store'

/** 途中のプロキシに、黙っている接続を切らせない (考えている間は何も流れない) */
const KEEPALIVE_MS = 15_000

/**
 * 本文を読む。**JSON と名乗らない要求は断る** — ほかのサイトのページは、確認なしで `text/plain` の
 * POST を送れる。それでエージェントを動かされないようにする。
 */
async function bodyOf(c: HttpContext): Promise<Record<string, unknown>> {
  if (c.req.header('content-type')?.toLowerCase().startsWith('application/json') !== true) {
    throw new InputError('json_required', 'content-type: application/json で送ってください')
  }
  const text = await c.req.text()
  try {
    const value: unknown = text.trim() === '' ? {} : JSON.parse(text)
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value as Record<string, unknown>
  } catch { /* 下で断る */ }
  throw new InputError('invalid_json', '本文が JSON として読めません')
}

function grantsOf(raw: unknown): Capability[] {
  const grants = parseGrants(raw)
  if (grants === null) throw new InputError('invalid_permissions', '権限は、プリセットの名前か権限の名前の配列で指定してください')
  return grants
}

function sendRequestOf(body: Record<string, unknown>): SendRequest {
  const { text, currentPath, replaceFrom } = body
  if (typeof text !== 'string' || text.trim() === '') throw new InputError('text_required', '送る文がありません')
  if (replaceFrom !== undefined && (typeof replaceFrom !== 'number' || !Number.isInteger(replaceFrom) || replaceFrom < 0)) {
    throw new InputError('invalid_index', 'replaceFrom は 0 以上の整数で指定してください')
  }
  return {
    text,
    ...(typeof currentPath === 'string' && currentPath !== '' ? { currentPath } : {}),
    ...(replaceFrom === undefined ? {} : { replaceFrom }),
  }
}

/**
 * エージェント。ツールと help の自己記述 API と、アプリの中での対話 (task #29)。
 *
 * 権限と接続の設定を変える口は REST にだけある。**ツールにはしない** (エージェントが自分の権限を広げられる)。
 */
export const agentFeature = defineFeature({
  name: 'agent',
  inject: ['vault'],

  routes: (app, ctx) => {
    /**
     * 登録されている機能の一覧。**UI 側の機能の有効・無効はこれで決まる。**
     * `app.ts` から `ctx.plugin(tagsFeature)` を消すと、UI のタグ機能もリロードで消える。
     */
    app.get('/api/features', (c) => c.json({ features: ctx.tools.features(), mode: ctx.vault.config.mode }))

    app.get('/api/agent/tools', (c) => {
      const cap = c.req.query('capability')
      const granted = cap === undefined ? undefined : cap.split(',')
      return c.json({
        tools: ctx.tools.list(granted).map(({ name, description, capability, parameters }) => ({
          name, description, capability, parameters: parameters ?? {},
        })),
      })
    })

    app.get('/api/agent/help', (c) =>
      c.json({ topics: ctx.tools.helpTopics().map((t) => t.name) }))

    app.get('/api/agent/help/:name', (c) => {
      const topic = ctx.tools.help(c.req.param('name'))
      return topic ? c.text(topic.body) : c.json({ error: 'not_found' }, 404)
    })

    const runner = new AgentRunner(ctx)
    const jobs = new JobScheduler(ctx, runner)
    ctx.effect(() => {
      const stop = jobs.start()
      return async () => {
        stop()
        await runner.abortAll()
        await jobs.settled()
      }
    })

    /**
     * 設定を変えるのは「今あるものの変更」。**会話はどのモードでもできる** — ノートには触れず、
     * 実際に使える権限はサーバーのモードで絞られる
     */
    const assertSettings = (op: string): Promise<void> => ctx.vault.assertMode(op, '.loamium', 'change')

    app.get('/api/agent/config', async (c) => c.json(await readConfig(ctx)))
    app.put('/api/agent/config', async (c) => {
      await assertSettings('agent_config')
      return c.json(await writeConfig(ctx, await bodyOf(c) as AgentConfigRequest))
    })

    /** 見せない場所。次にツールを呼んだときから効く */
    app.get('/api/agent/privacy', async (c) => c.json(await privacyOf(ctx)))
    app.put('/api/agent/privacy', async (c) => {
      await assertSettings('agent_privacy')
      return c.json(await writePrivacy(ctx, (await bodyOf(c))['deny']))
    })

    /** 定期実行。**ツールにはしない** (エージェントが、人のいない時間に自分を動かす予定を作れてしまう) */
    app.get('/api/agent/jobs', async (c) => c.json(await jobs.view()))
    app.post('/api/agent/jobs', async (c) => {
      await assertSettings('agent_jobs')
      return c.json(await jobs.create(await bodyOf(c)))
    })
    app.put('/api/agent/jobs/:name', async (c) => {
      await assertSettings('agent_jobs')
      return c.json(await jobs.change(c.req.param('name'), await bodyOf(c)))
    })
    app.delete('/api/agent/jobs/:name', async (c) => {
      await assertSettings('agent_jobs')
      await jobs.remove(c.req.param('name'))
      return c.json({ ok: true })
    })
    /** 始まったら返す。経過は会話 (`sessionId`) で、終わりは一覧の `running` で分かる */
    app.post('/api/agent/jobs/:name/run', async (c) => {
      await bodyOf(c)
      return c.json({ sessionId: await jobs.runNow(c.req.param('name')) })
    })

    app.get('/api/agent/sessions', async (c) => c.json({ sessions: await listSessions(ctx) }))

    /** 権限を省くと、設定してある既定になる */
    app.post('/api/agent/sessions', async (c) => {
      const { permissions } = await bodyOf(c)
      const granted = permissions === undefined ? (await readConfig(ctx)).permissions : grantsOf(permissions)
      return c.json(runner.detail(await createSession(ctx, granted)))
    })

    app.get('/api/agent/sessions/:id', async (c) => c.json(runner.detail(await readSession(ctx, c.req.param('id')))))

    app.delete('/api/agent/sessions/:id', async (c) => {
      const id = c.req.param('id')
      await runner.abort(id)
      await removeSession(ctx, id)
      return c.json({ ok: true })
    })

    app.put('/api/agent/sessions/:id/permissions', async (c) => {
      const id = c.req.param('id')
      const granted = grantsOf((await bodyOf(c))['permissions'])
      const session = await readSession(ctx, id)
      if (runner.isRunning(id)) throw new VaultConflictError('応答の途中は権限を変えられません。中断してから変えてください')
      session.permissions = granted
      await saveSession(ctx, session)
      return c.json(runner.detail(session))
    })

    app.post('/api/agent/sessions/:id/abort', async (c) => {
      await runner.abort(c.req.param('id'))
      return c.json({ ok: true })
    })

    /** 話しかける。応答は途中経過を流す (`ChatEvent`)。**接続が切れても応答は続き、会話に残る** */
    app.post('/api/agent/sessions/:id/messages', async (c) => {
      const start = await runner.accept(c.req.param('id'), sendRequestOf(await bodyOf(c)))
      c.header('cache-control', 'no-cache, no-transform')
      c.header('x-accel-buffering', 'no')
      return streamSSE(c, async (sse) => {
        // 順番に流す。切れたあとの書き込みは捨てる
        let tail: Promise<unknown> = Promise.resolve()
        const write = (chunk: string): void => { tail = tail.then(() => sse.write(chunk)).catch(() => { /* 切れただけ */ }) }
        const timer = setInterval(() => { write(': keepalive\n\n') }, KEEPALIVE_MS)
        await start((event: ChatEvent) => { write(`data: ${JSON.stringify(event)}\n\n`) })
        clearInterval(timer)
        await tail
      })
    })
  },

  tools: [
    {
      name: 'help',
      description:
        'Loamium の機能の使い方を引く。引数なしでトピック一覧、topic 指定で本文を返す。まずこれを読むこと。',
      capability: 'read',
      always: true,
      parameters: { topic: { type: 'string', description: 'トピック名', required: false } },
      run: (ctx, args) => {
        const name = args['topic']
        if (name === undefined || name === null || name === '') {
          return Promise.resolve({ topics: ctx.tools.helpTopics().map((t) => t.name) })
        }
        const topic = ctx.tools.help(String(name))
        return Promise.resolve(
          topic ? { body: topic.body } : { error: `未知のトピック: ${String(name)}` },
        )
      },
    },
  ],

  help: [
    {
      name: 'help',
      body: `# help の引き方

\`help\` を引数なしで呼ぶとトピック一覧が返ります。\`topic\` を指定すると本文 (Markdown) が返ります。

機能ごとの詳しい使い方は base プロンプトではなくこの知識ベースにあります (ADR-0014)。
迷ったらまず \`help\` を引いてください。
`,
    },
    {
      name: 'permissions',
      body: `# エージェントの権限

使えるツールは、会話ごとに人が付けた権限で決まります。権限の無いツールは一覧に出ず、呼んでも断られます。

| 権限 | できること |
| --- | --- |
| \`read\` | ノート・タグ・検索・クエリの結果を読む |
| \`journal_append\` | ジャーナルに追記する |
| \`note_create\` | ノートとフォルダを作る (上書きはしない) |
| \`note_edit\` | 既存のノートを直す・移動する |
| \`note_delete\` | ノートとフォルダを消す |
| \`template_write\` | テンプレートから新しいノートを作る |
| \`template_edit\` | テンプレートそのものを作る・変える・消す |
| \`file_write\` | テキストの添付を作る、添付ファイルを動かす・消す |
| \`smartfolder_write\` | スマートフォルダの定義を変える |
| \`command_run\` | スマートコマンドを実行する |
| \`command_write\` | スマートコマンドの定義を変える (手順に書けるのは、自分に付いている権限の範囲だけ) |
| \`vault_format\` | vault 全体を整形する |
| \`web\` | Web を検索し、公開されているページを読む |

## 権限があっても変えられない場所

- \`.\` で始まる名前 (\`.loamium\` など) は、読むことも書くこともできません
- \`system/\` は設定の置き場です。スマートフォルダ・テンプレート・スマートコマンドの定義だけ、それぞれの権限で変えられます
- 人が「エージェントに見せない」と決めた場所は、読むことも書くこともできず、一覧や検索にも出ません

**権限が足りないときは、別の方法を探さず、どの権限が要るかを人に伝えてください。** 人はチャットの上の
盾のボタンで付けられます。エージェントが自分で権限を変える方法はありません。
`,
    },
    {
      name: 'agent-jobs',
      body: `# 定期実行

決めた時刻に、人がいなくてもエージェントに 1 回頼む仕組みです。結果はふつうの会話として残ります。

- 予定を作る・変える・消すのは**人だけ**です。エージェントのツールはありません。頼まれたら、次のどちらかを案内します
  - 画面: 設定の「定期実行」
  - コマンドライン: \`loamium agent job add <名前> "<頼むこと>" --at "0 7 * * *" --allow notes-rw\`
- 予定は cron の 5 欄 (分 時 日 月 曜日) で、サーバーの時刻帯で読みます
- サーバーが止まっていた間に過ぎた予定は、次に起きたときに 1 回だけ動きます
- 権限は予定ごとに決めます。同じ分が 2 回動いても困らない頼み方 (「無ければ書く」など) を勧めてください
`,
    },
  ],
})

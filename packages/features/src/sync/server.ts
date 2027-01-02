import type { Context } from 'cordis'
import { isHidden } from '@loamium/server/src/agent-scope'
import { defineFeature } from '@loamium/server/src/feature'
import { AutoSync } from './auto'
import type { SyncConfigRequest, SyncLinkRequest, SyncResult, SyncStatus } from './contract'
import { Sync } from './engine'

/** 走っているかどうかを、REST・ツール・自動の同期で共有する */
const engines = new WeakMap<Context, Sync>()
export function syncOf(ctx: Context): Sync {
  const engine = engines.get(ctx.root) ?? new Sync(ctx)
  engines.set(ctx.root, engine)
  return engine
}

/** エージェントに見せる形。git の文には、見せない場所の名前が混ざることがある */
function resultForAgent({ problem, pulled, conflicts, ok, committed, pushed }: SyncResult): unknown {
  const shown = (paths: string[]): string[] => paths.filter((path) => !isHidden(path))
  return {
    ok, committed, pushed, pulled: shown(pulled), conflicts: shown(conflicts),
    ...(problem === undefined ? {} : { problem: { code: problem.code, message: problem.message } }),
  }
}
function statusForAgent({ ready, problem, branch, auto, running, changed, unsent, lastSyncAt, last }: SyncStatus): unknown {
  return {
    ready, branch, auto, running, changed, unsent, lastSyncAt, last: last === null ? null : resultForAgent(last),
    ...(problem === undefined ? {} : { problem: { code: problem.code, message: problem.message } }),
  }
}

export const syncFeature = defineFeature({
  name: 'sync',
  inject: ['vault'],

  routes: (app, ctx) => {
    new AutoSync(ctx, syncOf(ctx)).start()

    app.get('/api/sync/status', async (c) => c.json(await syncOf(ctx).status()))

    /** 同期できなかったときも 200。どこまで済んだかと理由を返す */
    app.post('/api/sync/now', async (c) => c.json(await syncOf(ctx).now()))

    /** 同期先につないで、最初の同期をする。つなげなければ 400 で、何も変えない */
    app.post('/api/sync/link', async (c) => {
      const raw: unknown = await c.req.json().catch(() => null)
      return c.json(await syncOf(ctx).link((typeof raw === 'object' && raw !== null ? raw : {}) as SyncLinkRequest))
    })

    /** ぶつかっているファイルの両方の中身。通信はしない */
    app.get('/api/sync/conflicts', async (c) => c.json({ conflicts: await syncOf(ctx).conflicts() }))

    /** 選んだとおりに直して、そのまま同期する。足りない・変わっていたら、何も変えずに `conflict` を返す */
    app.post('/api/sync/resolve', async (c) => c.json(await syncOf(ctx).resolve(await c.req.json().catch(() => null))))

    app.put('/api/sync/config', async (c) => {
      const raw: unknown = await c.req.json().catch(() => null)
      return c.json(await syncOf(ctx).configure((typeof raw === 'object' && raw !== null ? raw : {}) as SyncConfigRequest))
    })
  },

  // 同期先とトークンを変える・つなぐツールは置かない (ノート全部の送り先を、エージェントが変えられてしまう)。
  // ぶつかったものを選ぶツールも置かない (選ばなかったほうの文が消えるので、人が見て決める)
  tools: [
    {
      name: 'sync_status',
      description: 'vault の同期の様子。まだ送っていない変更の数、最後に同期した時刻、うまくいっていない理由を返す。',
      capability: 'read',
      run: async (ctx) => statusForAgent(await syncOf(ctx).status()),
    },
    {
      name: 'sync_now',
      description: '今すぐ同期する。手元の変更を記録し、同期先の変更を取り込んでから送る。',
      capability: 'sync',
      run: async (ctx) => resultForAgent(await syncOf(ctx).now()),
    },
  ],

  help: [
    {
      name: 'sync',
      body: `# Vault の同期

vault を、人が決めた git の同期先 (GitHub の非公開リポジトリなど) とそろえます。

\`sync_now\` は、手元の変更を記録 (commit) し、同期先の変更を取り込み、送ります。

- \`ok: true\` ならそろっています。\`pulled\` は届いて変わったファイルです
- \`ok: false\` のときは \`problem.message\` に理由があります。**そのまま人に伝えてください**
- \`conflict\` は、ほかの端末と同じ場所を変えていたときです。手元のノートは変わっていません。
  繰り返しても直りません。同期の画面の「違いを見て選ぶ」で、どちらを残すか人に選んでもらいます
- \`unrelated\` は、同期先に別々に作られたノートがあるときです。合わせてよいかは人が決めます。
  同期の画面の「両方のノートを合わせる」を押してもらいます
- \`offline\` は、変更は手元に記録済みです。つながったときにもう一度同期すれば送られます

\`sync_status\` の \`auto\` が true なら、頼まれなくても同期しています。急がないなら \`sync_now\` は要りません。

同期先・アクセストークン・自動で同期するかは、人が画面かコマンドで決めます。エージェントからは変えられません。

## ツール

- \`sync_status\` — 送っていない変更の数と、最後の結果
- \`sync_now\` — 今すぐ同期する (「同期する」の権限が要ります)
`,
    },
  ],
})

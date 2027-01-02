import { normalizeForSave } from '@loamium/shared'
import { VaultConflictError } from '@loamium/server/src/errors'
import { defineFeature } from '@loamium/server/src/feature'
import { SAMPLES } from '@loamium/server/src/samples-bundle'
import type { Context } from 'cordis'
import { samplesApi, type SamplesStatus, type SeedRequest, type SeedResult } from './contract'

/**
 * 同梱のサンプルと機能ガイドを vault に入れる (task #42)。
 *
 * `system/` のものは同じ場所へ、ほかは `samples/` の下へ入れる (旧版と同じ)。
 * **今あるファイルには触らない。** 上書きは人が `force` を渡したときの、置き場所の中だけ。
 */

const DEFAULT_FOLDER = 'samples'
const GUIDES = '機能ガイド'
const INDEX = 'index.md'

const isSetting = (path: string): boolean => path.startsWith('system/')
const inFolder = (folder: string, path: string): string => (folder === '' ? path : `${folder}/${path}`)
const guidePaths = SAMPLES.map(({ path }) => path).filter((path) => path.startsWith(`${GUIDES}/`))

/**
 * サンプルの置き場所。フォルダごと移してあれば、移した先を返す。
 * 決め打ちにすると、移したあとで足りないものを入れたときに全部が 2 つずつになる
 */
async function folderOf(ctx: Context): Promise<string> {
  const counts = new Map<string, number>()
  for (const path of await ctx.vault.list()) {
    const guide = guidePaths.find((item) => path === item || path.endsWith(`/${item}`))
    if (guide === undefined) continue
    const folder = path.slice(0, -guide.length).replace(/\/$/, '')
    counts.set(folder, (counts.get(folder) ?? 0) + 1)
  }
  if (counts.has(DEFAULT_FOLDER)) return DEFAULT_FOLDER
  return [...counts].sort(([, a], [, b]) => b - a)[0]?.[0] ?? DEFAULT_FOLDER
}

interface Placed { path: string; setting: boolean; content: string | Uint8Array }

/** 置き場所に合わせた中身。例のクエリは、ガイドのフォルダを名前で指している */
function place(folder: string): Placed[] {
  return SAMPLES.map((file) => {
    const setting = isSetting(file.path)
    const path = setting ? file.path : inFolder(folder, file.path)
    if ('base64' in file) return { path, setting, content: Buffer.from(file.base64, 'base64') }
    const text = file.text.replaceAll(`FROM "${GUIDES}"`, `FROM "${inFolder(folder, GUIDES)}"`)
    return { path, setting, content: path.endsWith('.md') ? normalizeForSave(text) : text }
  })
}

async function statusOf(ctx: Context): Promise<SamplesStatus> {
  const folder = await folderOf(ctx)
  const files = place(folder)
  const there = await Promise.all(files.map(({ path }) => ctx.vault.exists(path)))
  const index = inFolder(folder, INDEX)
  return {
    folder,
    index: await ctx.vault.exists(index) ? index : null,
    total: files.length,
    missing: there.filter((exists) => !exists).length,
  }
}

/** 無いときだけ作る。あれば false */
async function add(ctx: Context, { path, content }: Placed): Promise<boolean> {
  try {
    if (typeof content === 'string') await ctx.vault.create(path, content)
    else await ctx.vault.writeBytes(path, content, { createOnly: true })
    return true
  } catch (error: unknown) {
    if (error instanceof VaultConflictError) return false
    throw error
  }
}

/** 同梱のものに戻す。同じ中身なら書かない */
async function restore(ctx: Context, file: Placed): Promise<boolean> {
  const { path, content } = file
  if (await add(ctx, file)) return true
  if (typeof content === 'string') return (await ctx.vault.update(path, () => content)).changed
  if (Buffer.from(await ctx.vault.readBytes(path)).equals(content)) return false
  await ctx.vault.writeBytes(path, content)
  return true
}

async function seed(ctx: Context, { force = false, only = () => true }: { force?: boolean; only?: (file: Placed) => boolean } = {}): Promise<SeedResult> {
  // 途中で断られて半端に残らないように、始める前に確かめる
  await ctx.vault.assertMode('seed', '', force ? 'change' : 'add')
  const folder = await folderOf(ctx)
  const files = place(folder).filter(only)
  let seeded = 0
  for (const file of files) {
    // テンプレートやコマンドは、入れたあとは人の設定。上書きしない
    if (await (force && !file.setting ? restore : add)(ctx, file)) seeded += 1
  }
  return { seeded, skipped: files.length - seeded, index: inFolder(folder, INDEX) }
}

export const samplesFeature = defineFeature({
  name: 'samples',
  inject: ['vault'],

  routes: (app, ctx) => {
    app.get(samplesApi.status(), async (c) => c.json(await statusOf(ctx)))
    app.post(samplesApi.seed(), async (c) => {
      const text = await c.req.text()
      const { force } = (text === '' ? {} : JSON.parse(text)) as SeedRequest
      return c.json(await seed(ctx, { force: force === true }))
    })
  },

  tools: [
    {
      name: 'seed_samples',
      description: '同梱の機能ガイドとサンプルのノートを vault に入れる。今あるノートには触らない。テンプレート・スマートコマンド・スマートフォルダ・画像は入れない (人が設定の画面から入れる)。頼まれたときだけ使う。',
      capability: 'note_create',
      run: (ctx) => seed(ctx, { only: ({ path, setting }) => !setting && path.endsWith('.md') }),
    },
  ],

  help: [
    {
      name: 'samples',
      body: `# サンプルと機能ガイド

アプリに同梱しているノートです。機能ごとの使い方が、そのまま動く例と一緒に書いてあります。
Loamium の使い方を人に聞かれて、vault に \`samples/機能ガイド/\` があれば、そこを検索して読めます。

## 入る場所

- \`samples/\` — 目次 (\`index.md\`)・\`機能ガイド/\`・例のクエリが拾う \`データ/\`・画像
- \`system/\` — テンプレート・スマートコマンド・スマートフォルダの見本

今あるファイルには触りません。\`samples/\` を別の場所へ移してあれば、移した先に足します。

## 入れ方

- 人: 設定の画面の「機能ガイド」か、CLI の \`loamium init-samples\`
- エージェント: \`seed_samples\`。**ノートだけ**を入れる。設定の見本と画像は人が入れる

書き換えたガイドを同梱のものに戻せるのは人だけです (\`loamium init-samples --force\`)。
`,
    },
  ],
})

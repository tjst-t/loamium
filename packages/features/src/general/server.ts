import { normalizeVaultPath } from '@loamium/shared'
import { asHost, isHidden } from '@loamium/server/src/agent-scope'
import { InputError } from '@loamium/server/src/errors'
import { defineFeature } from '@loamium/server/src/feature'
import { SETTINGS_PATH, updateSettings } from '@loamium/server/src/settings-file'
import type { Context } from 'cordis'
import { parse as parseYaml } from 'yaml'
import { generalApi, THEMES, type GeneralChange, type GeneralSettings } from './contract'

/**
 * 全体の設定 (task #87)。`system/settings.yaml` の一番上の階層に、旧版と同じ名前
 * (`theme` / `defaultFolder`) で置く。決めていないものは書かない。
 */

/** 一番上の階層は空文字。フォルダとして使えないものは null */
function folderOf(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  if (/^[\s/]*$/.test(raw)) return ''
  try {
    const path = normalizeVaultPath(raw.trim())
    return path.split('/').some((name) => name.startsWith('.')) ? null : path
  } catch {
    return null
  }
}

async function readGeneral(ctx: Context): Promise<GeneralSettings> {
  let raw: unknown = null
  try {
    raw = parseYaml(await ctx.vault.read(SETTINGS_PATH))
  } catch { /* 設定が無い / 壊れている vault でも、既定で使える */ }
  const { theme, defaultFolder } = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
  return { theme: THEMES.find((name) => name === theme) ?? 'system', newNoteFolder: folderOf(defaultFolder) }
}

async function saveGeneral(ctx: Context, change: GeneralChange): Promise<GeneralSettings> {
  await updateSettings(ctx, 'general-settings', '設定', (doc) => {
    if (change.theme === 'system') doc.delete('theme')
    else if (change.theme !== undefined) doc.set('theme', change.theme)
    if (change.newNoteFolder === null) doc.delete('defaultFolder')
    else if (change.newNoteFolder !== undefined) doc.set('defaultFolder', change.newNoteFolder)
  })
  return readGeneral(ctx)
}

function changeOf(raw: unknown): GeneralChange {
  const body = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
  const change: GeneralChange = {}
  if (body['theme'] !== undefined) {
    const theme = THEMES.find((name) => name === body['theme'])
    if (theme === undefined) throw new InputError('invalid_theme', `テーマは ${THEMES.join(' / ')} のどれかです`, ['theme'])
    change.theme = theme
  }
  if (body['newNoteFolder'] !== undefined) {
    const folder = folderOf(body['newNoteFolder'])
    if (folder === null && body['newNoteFolder'] !== null) throw new InputError('invalid_folder', '新しいノートを作るフォルダに使えない名前です', ['newNoteFolder'])
    change.newNoteFolder = folder
  }
  if (Object.keys(change).length === 0) throw new InputError('settings_required', 'theme か newNoteFolder を渡してください', ['theme', 'newNoteFolder'])
  return change
}

/** フォルダの名前を変えたり移したりしたら、付いていく */
async function followFolder(ctx: Context, from: string, to: string): Promise<void> {
  const { newNoteFolder: folder } = await readGeneral(ctx)
  if (folder === null || !(folder === from || folder.startsWith(`${from}/`))) return
  await saveGeneral(ctx, { newNoteFolder: to + folder.slice(from.length) })
}

export const generalFeature = defineFeature({
  name: 'general',
  inject: ['vault'],

  routes: (app, ctx) => {
    ctx.on('vault/move', (from, to) => asHost(() => followFolder(ctx, from, to)))
    app.get(generalApi.settings(), async (c) => c.json(await readGeneral(ctx)))
    app.put(generalApi.settings(), async (c) => c.json(await saveGeneral(ctx, changeOf(await c.req.json()))))
  },

  tools: [
    {
      name: 'new_note_folder',
      description: '人が決めた「新しいノートを作るフォルダ」を返す。空文字は一番上の階層、null は決めていない。置き場所を言われずにノートを作るときに見る。',
      capability: 'read',
      run: async (ctx) => {
        // 設定のファイルは、見せない場所を決めていても読めるとは限らない。人の設定として読む
        const { newNoteFolder: folder } = await asHost(() => readGeneral(ctx))
        return { folder: folder !== null && folder !== '' && isHidden(folder) ? null : folder }
      },
    },
  ],

  help: [
    {
      name: 'settings',
      body: `# 全体の設定

vault の \`system/settings.yaml\` の一番上の階層に置きます。

\`\`\`yaml
theme: dark
defaultFolder: メモ
\`\`\`

- \`theme\` — 画面の明るさ。\`light\` / \`dark\`。無ければ端末の設定に合わせる
- \`defaultFolder\` — 「新規ノート」で最初に入るフォルダ。空文字は一番上の階層。無ければ、最後に触ったフォルダ

変えられるのは人だけです (設定の画面・CLI)。

## ツール

- \`new_note_folder\` — 新しいノートを作るフォルダ。置き場所を言われずにノートを作るときに見る
`,
    },
  ],
})

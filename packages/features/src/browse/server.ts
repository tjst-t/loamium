import { normalizeVaultPath } from '@loamium/shared'
import { VaultNotFoundError } from '@loamium/server/src/errors'
import { defineFeature } from '@loamium/server/src/feature'
import type { TreeNode } from '@loamium/server/src/plugins/vault'
import type { Context } from 'cordis'
import type { BrowseResult } from './contract'

/** フォルダの中身を、大きさと更新日時つきで見渡す (task #21)。ノートも添付も同じ並びで返す */

const foldersIn = (nodes: readonly TreeNode[]): string[] =>
  nodes.flatMap((node) => (node.type === 'folder' ? [node.path, ...foldersIn(node.children ?? [])] : []))

async function browse(ctx: Context, raw: string, deep: boolean): Promise<BrowseResult> {
  const folder = /^[\s/]*$/.test(raw) ? '' : normalizeVaultPath(raw)
  // 空のフォルダはファイルからは分からないので、ツリーから拾う
  const all = foldersIn(await ctx.vault.tree())
  // `.loamium` も、エージェントに見せない場所も、ツリーに無いのでここで断る (あるかどうかは答えない)
  if (folder !== '' && !all.includes(folder)) {
    throw new VaultNotFoundError(`フォルダがありません: ${folder}`)
  }
  const prefix = folder === '' ? '' : `${folder}/`
  const under = (path: string): boolean =>
    path.startsWith(prefix) && (deep || !path.slice(prefix.length).includes('/'))
  const files = await ctx.vault.entries()
  return {
    folder,
    folders: all.filter(under).map((path) => ({ path, files: files.filter((file) => file.path.startsWith(`${path}/`)).length })),
    files: files.filter((file) => under(file.path)),
  }
}

export const browseFeature = defineFeature({
  name: 'browse',
  inject: ['vault'],

  routes: (app, ctx) => {
    app.get('/api/browse', async (c) => c.json(await browse(ctx, c.req.query('folder') ?? '', c.req.query('deep') === '1')))
  },

  tools: [
    {
      name: 'list_folder',
      description: 'フォルダ 1 つの中身を返す。サブフォルダは中のファイルの数、ノートと添付はサイズ (バイト) と更新時刻つき。',
      capability: 'read',
      parameters: {
        folder: { type: 'string', description: 'フォルダのパス。省くと一番上の階層' },
        deep: { type: 'boolean', description: '下の階層まで全部返す' },
      },
      run: (ctx, args) => browse(ctx, typeof args['folder'] === 'string' ? args['folder'] : '', args['deep'] === true),
    },
  ],

  help: [
    {
      name: 'browse',
      body: `# ファイルの一覧

フォルダの中身を、種類・サイズ・更新日時つきで見渡します。ノートも添付も、\`system/\` の設定も出ます。

- 人: 左の一覧の下の「一覧で見る」、フォルダのメニューの「一覧で見る」、\`Ctrl+K\` の「ファイルの一覧」。CLI は \`loamium dir [フォルダ]\`
- エージェント: \`list_folder\`。大きいファイルや、最近変わったものを探すときに使います。パスだけでよければ \`list_notes\` / \`list_files\`

見るだけの機能です。名前の変更・移動・削除は、ノートや添付のツールを使います。
`,
    },
  ],
})

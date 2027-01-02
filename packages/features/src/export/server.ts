import { normalizeVaultPath } from '@loamium/shared'
import { InputError } from '@loamium/server/src/errors'
import { defineFeature } from '@loamium/server/src/feature'
import type { Context } from 'cordis'
import { EXPORT_FORMATS, exportName, type ExportCheck, type ExportFormat } from './contract'
import { exportHtml } from './html'
import { findChrome, toPdf } from './pdf'

/** ノートを PDF か HTML に書き出す (task #36 / ADR-0006)。vault には何も書かない */

function notePath(raw: string | undefined): string {
  if (raw === undefined || raw === '') throw new InputError('path_required', '書き出すノートのパスを指定してください', ['path'])
  const path = normalizeVaultPath(raw)
  if (!/\.md$/i.test(path)) throw new InputError('not_a_note', `書き出せるのはノート (.md) だけです: ${path}`, ['path'])
  return path
}

const isFormat = (value: string): value is ExportFormat => (EXPORT_FORMATS as readonly string[]).includes(value)

async function check(ctx: Context, path: string): Promise<ExportCheck> {
  const { missing, remote } = await exportHtml(ctx, path)
  return { pdf: findChrome() !== null, missing, remote }
}

export const exportFeature = defineFeature({
  name: 'export',
  inject: ['vault', 'noteIndex'],

  routes: (app, ctx) => {
    app.get('/api/export/check', async (c) => c.json(await check(ctx, notePath(c.req.query('path')))))
    app.get('/api/export', async (c) => {
      const path = notePath(c.req.query('path'))
      const format = c.req.query('format') ?? 'html'
      if (!isFormat(format)) throw new InputError('invalid_format', `format は ${EXPORT_FORMATS.join(' か ')} です: ${format}`, ['format'])
      const { html } = await exportHtml(ctx, path, { offline: format === 'pdf' })
      const body = format === 'pdf' ? await toPdf(html) : new TextEncoder().encode(html)
      return c.body(body as unknown as ArrayBuffer, 200, {
        'content-type': format === 'pdf' ? 'application/pdf' : 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        // アプリと同じ場所でページとして開かせない
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(exportName(path, format))}`,
      })
    })
  },

  tools: [
    {
      name: 'check_export',
      description: 'ノートを PDF か HTML に書き出す前に、抜けるもの (見つからない画像や埋め込み、ほかのサイトの画像) と、PDF を作れるサーバーかを調べる。書き出すのは人 (画面か CLI)。',
      capability: 'read',
      parameters: { path: { type: 'string', description: 'vault 内のノートのパス', note: true, required: true } },
      run: (ctx, args) => check(ctx, notePath(String(args['path']))),
    },
  ],

  help: [
    {
      name: 'export',
      body: `# 書き出し (PDF / HTML)

ノート 1 つを、Loamium を持っていない人にも渡せる 1 つのファイルにします。**vault には何も書きません。**

- 人: ツリーのノートのメニュー「書き出す…」か、\`Ctrl+K\` の「ノートを書き出す」。CLI は \`loamium export <path> --format pdf\`
- エージェント: 書き出しはできません。\`check_export\` で、抜けるものが無いかを先に調べられます

## 入るもの

- 画像・数式・Mermaid の図・コードの色・callout・\`==ハイライト==\`。全部 1 ファイルの中に入ります
- \`![[ノート]]\` は中身を全部、\`dataview\` のクエリは書き出したときの結果を出します
- \`![[表.csv]]\` は表に、PDF などの添付は名前だけになります
- プロパティは出しません。\`title\` はファイルの題になります
- ほかのノートへの \`[[リンク]]\` は文字だけになります (渡した先では開けないため)

## PDF

サーバーに入っている Chrome か Chromium で作ります。場所は \`LOAMIUM_CHROME\` で指定できます。
無いサーバーでは、画面からならブラウザの印刷で PDF に保存できます。
ほかのサイトの画像は PDF に入りません (リンクになる)。入れたいときは vault に保存して \`![[…]]\` で貼ります。
`,
    },
  ],
})

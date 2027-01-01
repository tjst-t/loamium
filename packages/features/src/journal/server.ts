import { resolveJournalDate } from '@loamium/shared'
import { defineFeature } from '@loamium/server/src/feature'
import { positionOf } from '../notes/edit'
import { appendJournal, locate, openJournal } from './journal'

/**
 * デイリージャーナル。`journals/YYYY/MM/YYYY-MM-DD.md` が正本で、独自の索引は持たない。
 * REST と CLI (`loamium journal` / `journal-append`) が 1:1 で対応する。
 */
export const journalFeature = defineFeature({
  name: 'journal',
  inject: ['vault'],

  routes: (app, ctx) => {
    app.get('/api/journal', async (c) => c.json(await openJournal(ctx, resolveJournalDate(c.req.query('date')))))

    app.post('/api/journal/append', async (c) => {
      const { text, date, section } = await c.req.json<{ text?: string; date?: string; section?: string }>()
      if (typeof text !== 'string' || text.trim() === '') return c.json({ error: 'text_required' }, 400)
      return c.json({ ok: true, ...(await appendJournal(ctx, text, date, positionOf(undefined, section))) })
    })
  },

  tools: [
    {
      name: 'journal_read',
      description:
        'デイリージャーナルを読む。date は today / yesterday / +3d / YYYY-MM-DD。**存在しない日は作らずに空を返す**。',
      capability: 'read',
      parameters: { date: { type: 'string', description: '日付。省略時は今日' } },
      run: async (ctx, args) => {
        const date = resolveJournalDate(args['date'] === undefined ? undefined : String(args['date']))
        const path = await locate(ctx, date)
        const exists = await ctx.vault.exists(path)
        return { date, path, exists, content: exists ? await ctx.vault.read(path) : '' }
      },
    },
    {
      name: 'journal_append',
      description:
        'デイリージャーナルに追記する。無ければ作る。section を渡すとその見出しの下に足す。作業ログを残す最重要の入口。',
      capability: 'journal_append',
      parameters: {
        text: { type: 'string', description: '追記する Markdown', required: true },
        date: { type: 'string', description: '日付。省略時は今日' },
        section: { type: 'string', description: '見出し。その節の末尾に足す (無ければ作る)。省略時は本文の末尾' },
      },
      run: (ctx, args) => appendJournal(
        ctx, String(args['text']),
        args['date'] === undefined ? undefined : String(args['date']),
        positionOf(undefined, args['section'])),
    },
  ],

  help: [
    {
      name: 'journal',
      body: `# デイリージャーナル

1 日 1 ファイルの作業ログです。実体は \`journals/YYYY/MM/YYYY-MM-DD.md\` という
**ただの Markdown ファイル**で、専用のデータベースはありません。
\`journals/\` の直下にその日のファイルがあれば、そちらを使います。

新しい日の中身は \`system/templates/journal.md\` から作られます (無ければ日付の見出しだけ)。
書き方は help トピック \`templates\` を見てください。

- \`journal_read\` — 読む (存在しない日は作らず空を返す)
- \`journal_append\` — 末尾に追記する (無ければ作る)。\`section\` でその見出しの下に足す

## 日付の指定

\`today\` / \`yesterday\` / \`tomorrow\` / \`+3d\` / \`-1d\` / \`2026-08-22\` を受け付けます。
省略すると今日です。**日付は端末のローカル日付**で解釈されます。

## 使い方の指針

「これをジャーナルにメモして」と頼まれたら \`journal_append\` を使ってください。
既存の記述は消えません。末尾が箇条書きなら同じ箇条書きの続きに、そうでなければ空行を挟んで足されます。
箇条書き 1 行 (\`- 決めたこと: ...\`) の粒度が扱いやすいです。
`,
    },
  ],
})

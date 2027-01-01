import {
  fillJournalTemplate, flatJournalPath, insertMarkdown, journalInitialContent, JOURNAL_TEMPLATE, journalPath,
  resolveJournalDate,
} from '@loamium/shared'
import { defineFeature } from '@loamium/server/src/feature'
import type { Context } from 'cordis'

/** その日のファイル。年月フォルダに無く、直下にあるならそちら (同じ日を 2 つ作らない) */
async function locate(ctx: Context, date: string): Promise<string> {
  const path = journalPath(date)
  const flat = flatJournalPath(date)
  return !(await ctx.vault.exists(path)) && await ctx.vault.exists(flat) ? flat : path
}

/** 新しい日の中身。`system/templates/journal.md` があればそれを使う */
async function initialContent(ctx: Context, date: string): Promise<string> {
  return await ctx.vault.exists(JOURNAL_TEMPLATE)
    ? fillJournalTemplate(await ctx.vault.read(JOURNAL_TEMPLATE), date)
    : journalInitialContent(date)
}

/**
 * ジャーナルを取得する。**無ければその場で作る (遅延生成)。**
 * 「今日のページを開く」がワークフローの起点なので、開いた時点で存在させる。
 */
async function openJournal(
  ctx: Context, date: string, edit: (content: string) => string = (content) => content,
): Promise<{ date: string; path: string; content: string; created: boolean }> {
  const { path, content, created } =
    await ctx.vault.update(await locate(ctx, date), edit, { initial: await initialContent(ctx, date) })
  return { date, path, content, created }
}

/** 追記する。無い日は作ってから足す */
async function appendJournal(
  ctx: Context, text: string, date: string | undefined, section: string | undefined,
): Promise<{ date: string; path: string }> {
  const position = section === undefined || section.trim() === '' ? {} : { section }
  const journal = await openJournal(ctx, resolveJournalDate(date), (content) => insertMarkdown(content, text, position))
  return { date: journal.date, path: journal.path }
}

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
      return c.json({ ok: true, ...(await appendJournal(ctx, text, date, section)) })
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
      capability: 'write',
      parameters: {
        text: { type: 'string', description: '追記する Markdown', required: true },
        date: { type: 'string', description: '日付。省略時は今日' },
        section: { type: 'string', description: '見出し。その節の末尾に足す (無ければ作る)。省略時は本文の末尾' },
      },
      run: (ctx, args) => appendJournal(
        ctx, String(args['text']),
        args['date'] === undefined ? undefined : String(args['date']),
        args['section'] === undefined ? undefined : String(args['section'])),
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

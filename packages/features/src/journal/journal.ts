import {
  fillJournalTemplate, flatJournalPath, insertMarkdown, journalInitialContent, JOURNAL_TEMPLATE, journalPath,
  resolveJournalDate, type InsertPosition,
} from '@loamium/shared'
import type { Context } from 'cordis'

/** ジャーナルの読み書き。REST・エージェントツール・CLI・スマートコマンドはすべてここを通る */

/** その日のファイル。年月フォルダに無く、直下にあるならそちら (同じ日を 2 つ作らない) */
export async function locate(ctx: Context, date: string): Promise<string> {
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
 * `add` は足すだけの変更 (今ある行は変えない)。
 */
export async function openJournal(
  ctx: Context, date: string, add?: (content: string) => string,
): Promise<{ date: string; path: string; content: string; created: boolean }> {
  const file = await locate(ctx, date)
  const initial = await initialContent(ctx, date)
  // 読み取り専用なら、見るだけで済ませる (作らない)
  if (add === undefined && ctx.vault.config.mode === 'read-only' && !(await ctx.vault.exists(file))) {
    return { date, path: file, content: initial, created: false }
  }
  const { path, content, created } = await ctx.vault.update(file, add ?? ((text) => text), { initial, adds: true })
  return { date, path, content, created }
}

/** 追記する。無い日は作ってから足す */
export async function appendJournal(
  ctx: Context, text: string, date: string | undefined, position: InsertPosition,
): Promise<{ date: string; path: string }> {
  const journal = await openJournal(ctx, resolveJournalDate(date), (content) => insertMarkdown(content, text, position))
  return { date: journal.date, path: journal.path }
}

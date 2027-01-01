import { queryOptions, QueryError, type FieldSpec, type QueryNote, type TemplateScope } from '@loamium/shared'
import type { Context } from 'cordis'
import { InputError, VaultNotFoundError } from './errors'

/**
 * 実行の前に聞く値の、動く選択肢 (`optionsQuery`)。
 * テンプレートの変数とスマートコマンドのパラメータが同じものを使う (ADR-0031)。
 */

/** 選択肢として返す数。多いときは打ち切ったことを知らせる */
const OPTION_LIMIT = 50

type Field = FieldSpec & { type: string }

async function notesOf(ctx: Context): Promise<QueryNote[]> {
  const notes = await Promise.all(ctx.noteIndex.paths().map(async (path): Promise<QueryNote | null> => {
    try {
      const mtime = await ctx.vault.mtime(path)
      return { path, content: await ctx.vault.read(path), ...(mtime === undefined ? {} : { mtime }) }
    } catch {
      return null // 走査中に消えた
    }
  }))
  return notes.filter((note) => note !== null)
}

/** 手前に宣言された値だけをクエリに差し込む (順番どおりに決まるようにする) */
function before(fields: readonly Field[], name: string, scope: Required<TemplateScope>): TemplateScope {
  const earlier = fields.slice(0, fields.findIndex((item) => item.name === name))
  return { ...scope, vars: Object.fromEntries(earlier.map((item) => [item.name, scope.vars[item.name] ?? ''])) }
}

export async function optionsOf(
  ctx: Context, fields: readonly Field[], name: string, scope: Required<TemplateScope>,
): Promise<{ options: string[]; truncated: boolean }> {
  const query = fields.find((item) => item.name === name)?.optionsQuery
  if (query === undefined) throw new VaultNotFoundError(`optionsQuery のある項目ではありません: ${name}`)
  try {
    const found = queryOptions(query, await notesOf(ctx), before(fields, name, scope))
    return { options: found.slice(0, OPTION_LIMIT), truncated: found.length > OPTION_LIMIT }
  } catch (error: unknown) {
    if (error instanceof QueryError) throw new InputError('invalid_query', error.message, [name])
    throw error
  }
}

/** 選択肢から選ぶ項目に、選択肢に無い値が入っていないか。候補が出せないときは通す */
export async function checkOptions(ctx: Context, fields: readonly Field[], scope: Required<TemplateScope>): Promise<void> {
  const strict = fields.filter((item) => item.type === 'select' && item.optionsQuery !== undefined)
  if (strict.length === 0) return
  const notes = await notesOf(ctx)
  for (const { name, optionsQuery = '' } of strict) {
    const value = scope.vars[name] ?? ''
    if (value === '') continue
    try {
      const found = queryOptions(optionsQuery, notes, before(fields, name, scope))
      if (found.length === 0 || found.includes(value)) continue
    } catch (error: unknown) {
      if (error instanceof QueryError) continue
      throw error
    }
    throw new InputError('invalid_option', `「${name}」の選択肢にありません: ${value}`, [name])
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** 外から来た「名前 → 値」。数や真偽で渡された値も文字として受ける */
export function valuesOf(raw: unknown): Record<string, string> {
  const entries = isRecord(raw) ? Object.entries(raw).filter(([, value]) => value !== null && value !== undefined) : []
  return Object.fromEntries(entries.map(([key, value]) => [key, Array.isArray(value) ? value.join(', ') : String(value)]))
}

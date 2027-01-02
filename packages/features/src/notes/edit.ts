import { convertLists, insertMarkdown, VaultPathError, type InsertPosition, type ListKind } from '@loamium/shared'
import { VaultConflictError } from '@loamium/server/src/errors'
import type { Context } from 'cordis'

/** ノートの部分編集 (task #55)。REST・エージェントツール・CLI はすべてここを通る */

const assertNote = (path: string): void => {
  if (!path.endsWith('.md')) throw new VaultPathError(`ノート (.md) ではありません: ${path}`)
}

/** 外から来た値を位置に直す。見出しがあればそちらを優先する */
export function positionOf(at: unknown, section: unknown): InsertPosition {
  if (typeof section === 'string' && section.trim() !== '') return { section }
  return at === 'top' ? { at } : {}
}

/** `create` なら、無いノートは作ってから足す */
export async function appendToNote(
  ctx: Context, path: string, text: string, position: InsertPosition, options: { create?: boolean } = {},
): Promise<string> {
  assertNote(path)
  const initial = options.create === true ? { initial: '' } : {}
  return (await ctx.vault.update(path, (content) => insertMarkdown(content, text, position), { ...initial, adds: true })).path
}

/** `old` がちょうど 1 か所にあるときだけ置き換える。あいまいなら何も変えない */
export async function patchNote(ctx: Context, path: string, old: string, next: string): Promise<string> {
  assertNote(path)
  if (old === '') throw new VaultConflictError('置き換える文字列が空です')
  return (await ctx.vault.update(path, (content) => {
    const at = content.indexOf(old)
    if (at === -1) throw new VaultConflictError(`置き換える文字列が見つかりません: ${path}`)
    if (content.indexOf(old, at + 1) !== -1) {
      throw new VaultConflictError(`置き換える文字列が複数あります。前後を足して 1 か所に決めてください: ${path}`)
    }
    return content.slice(0, at) + next + content.slice(at + old.length)
  })).path
}

/** ノート (か、その見出しの節) のリストを、箇条書きか番号付きに揃える。変えた数を返す */
export async function convertNoteLists(ctx: Context, path: string, to: ListKind, section?: string): Promise<{ path: string; lists: number }> {
  assertNote(path)
  let lists = 0
  const saved = await ctx.vault.update(path, (content) => {
    const converted = convertLists(content, to, section)
    if (converted === null) throw new VaultConflictError(`見出しが見つかりません: ${section ?? ''}`)
    lists = converted.lists
    return converted.content
  })
  return { path: saved.path, lists }
}

import { resolve } from 'node:path'
import { foldTarget } from '@loamium/shared'
import { VaultNotFoundError } from './errors'
import type { AgentTool } from './feature'
import type { VaultService } from './plugins/vault'

/**
 * エージェントが渡すノートの名前の面倒を見る (task #94)。小さいモデルは `.md` をよく省く。
 * **呼ぶのは `runAsAgent` の中。** 見せない場所は、あることも名前も漏らさない
 */

const isNote = (path: string): boolean => /\.md$/i.test(path)
const notePathsOf = (tool: AgentTool): string[] =>
  Object.entries(tool.parameters ?? {}).filter(([, spec]) => spec.note === true).map(([name]) => name)

/** そのツールに渡されたノートのパス */
export const notesIn = (tool: AgentTool, args: Record<string, unknown>): string[] =>
  notePathsOf(tool).map((name) => args[name]).filter((value) => typeof value === 'string')

/** 渡されたとおりのものが無く、`.md` を付ければあるときだけ付ける。**違うフォルダのものには読み替えない** (書く先を間違えないため) */
export async function completeNotePaths(
  vault: VaultService, tool: AgentTool, args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const out = { ...args }
  for (const name of notePathsOf(tool)) {
    const path = args[name]
    if (typeof path !== 'string' || path === '' || isNote(path) || await vault.exists(path)) continue
    if (await vault.exists(`${path}.md`)) out[name] = `${path}.md`
  }
  return out
}

/** 新しく作るノートの名前 */
export const asNote = (path: string): string => (isNote(path) || path === '' || path.endsWith('/') ? path : `${path}.md`)

/** 移す先・写す先。元がノートで、先に拡張子が無ければ `.md` を付ける (付けないとノートでなくなる) */
export const noteTarget = (from: string, to: string): string =>
  (isNote(from) && !/\.[^./]+$/.test(to) ? `${to}.md` : to)

const MAX_NEAR = 5

/** 名前が同じか、片方がもう片方を含むノート */
async function near(vault: VaultService, path: string): Promise<string[]> {
  const nameOf = (value: string): string => foldTarget(value.slice(value.lastIndexOf('/') + 1).replace(/\.md$/i, ''))
  const wanted = nameOf(path)
  if (wanted === '') return []
  const rank = (name: string): number => (name === wanted ? 0 : name !== '' && (name.includes(wanted) || wanted.includes(name)) ? 1 : 2)
  return (await vault.list()).map((item) => ({ item, rank: rank(nameOf(item)) })).filter((one) => one.rank < 2)
    .sort((a, b) => a.rank - b.rank || a.item.localeCompare(b.item, 'ja')).slice(0, MAX_NEAR).map((one) => one.item)
}

/** 失敗をエージェントに返す形にする。サーバーの中の場所は出さない */
export async function explainFailure(vault: VaultService, error: unknown, notes: readonly string[]): Promise<unknown> {
  if (!(error instanceof Error)) return error
  const first = notes[0]
  if (error instanceof VaultNotFoundError && first !== undefined && !await vault.exists(first)) {
    const found = await near(vault, first)
    return new VaultNotFoundError(`${error.message}。${found.length === 0 ? 'list_notes か search で探してください' : `近い名前のノート: ${found.join('、')}`}`)
  }
  const root = resolve(vault.config.root)
  return error.message.includes(root) ? new Error(error.message.replaceAll(root, '(vault)')) : error
}

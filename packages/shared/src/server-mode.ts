import type { Capability } from './capability'

/**
 * サーバー全体で許す操作 (環境変数 `LOAMIUM_MODE`)。人・CLI・エージェントの全部に同じように効く。
 *
 * - `read-only`: 何も書かない
 * - `append-only`: 新しく作る・足すだけ。上書き・部分置換・移動・削除はしない
 * - `full`: 制限なし
 *
 * 決めるのは vault への書き込みだけ。エージェントが Web を読むこと (`web`) は、どのモードでも妨げない
 */
export const SERVER_MODES = ['full', 'append-only', 'read-only'] as const
export type ServerMode = (typeof SERVER_MODES)[number]

/** 書かれていなければ full。**知らない値は null** (書き間違いを「制限なし」と読まない) */
export function parseServerMode(raw: string | undefined): ServerMode | null {
  const text = raw?.trim() ?? ''
  return text === '' ? 'full' : SERVER_MODES.find((mode) => mode === text) ?? null
}

const ALLOWED: Record<ServerMode, (id: Capability) => boolean> = {
  full: () => true,
  // スマートコマンドは、足すだけの手順でできているものだけが動く (手順ごとに確かめる)
  'append-only': (id) => ['read', 'journal_append', 'note_create', 'template_write', 'command_run', 'web'].includes(id),
  'read-only': (id) => id === 'read' || id === 'web',
}

/** エージェントに実際に許す権限 = 付けた権限 ∩ サーバーのモード (ADR-0015) */
export const grantsInMode = (grants: readonly Capability[], mode: ServerMode): Capability[] => grants.filter(ALLOWED[mode])

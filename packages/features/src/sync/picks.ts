import { mergedText, merge3 } from '@loamium/shared'
import type { SyncConflict, SyncPick } from './contract'

export type Side = NonNullable<SyncPick['take']>
export const SIDES: readonly Side[] = ['mine', 'theirs', 'both']

/** 選んだもの。見たときの中身も添える */
export const pickFor = ({ path, mine, theirs }: SyncConflict, choice: { text: string } | { take: Side }): SyncPick =>
  ({ path, mine: mine?.oid ?? null, theirs: theirs?.oid ?? null, ...choice })

/** 中身を見ずに片方に決める。ノートは、ぶつかった所だけそちらを選ぶ (ほかの所の変更は両方残る)。ほかのファイルは丸ごと */
export function pickSide(file: SyncConflict, side: Side): SyncPick {
  const { mine, theirs, base } = file
  if (base === undefined || mine?.text === undefined || theirs?.text === undefined) return pickFor(file, { take: side })
  const parts = merge3(base, mine.text, theirs.text)
  return pickFor(file, { text: mergedText(parts, parts.filter((part) => part.kind === 'conflict').map(() => side)) ?? mine.text })
}

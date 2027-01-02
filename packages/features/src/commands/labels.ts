import type { CommandStepKind } from '@loamium/shared'

export const LABELS: Record<CommandStepKind, string> = {
  'journal-append': 'ジャーナルに追記', 'note-append': 'ノートに追記', 'note-create': 'ノートを作成',
  'template-instantiate': 'テンプレートから作成', 'prop-set': 'プロパティを変更', 'note-patch': '文字を置き換え', 'agent-run': 'AI に任せる',
}

/** 手順ごとの欄。`/` の後ろは省ける */
export const FIELDS: Record<CommandStepKind, string> = {
  'journal-append': 'content / date section position',
  'note-append': 'target content / section position create',
  'note-create': 'target content',
  'template-instantiate': 'template / vars',
  'prop-set': 'target / set unset',
  'note-patch': 'target old new',
  'agent-run': 'prompt / permissions maxTurns timeoutSec',
}
export const STEP_KINDS = Object.keys(LABELS) as CommandStepKind[]

import type { CommandParamType, CommandStepKind } from '@loamium/shared'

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

/** 手順の欄を、要るものと省けるものに分ける */
export function fieldsOf(kind: CommandStepKind): { must: string[]; may: string[] } {
  const [must = '', may = ''] = FIELDS[kind].split('/')
  const names = (text: string): string[] => text.split(' ').filter((name) => name !== '')
  // 書いたノートを開けるのは、ノートに足すか作る手順だけ
  const opens = ['journal-append', 'note-append', 'note-create', 'template-instantiate'].includes(kind)
  return { must: names(must), may: [...names(may), ...(opens ? ['open'] : []), 'when', 'when-not'] }
}

export const PARAM_LABELS: Record<CommandParamType, string> = {
  string: '1 行の文字', text: '複数行の文字', date: '日付', select: '選択肢から', note: 'ノート', boolean: 'チェックボックス', number: '数',
}
/** 定義の一番上と、`params` の 1 つに書ける欄 */
export const TOP_FIELDS = { name: '一覧に出る名前', description: '説明', params: '聞く値', steps: '手順' } as const
export const PARAM_FIELDS = {
  name: '手順の中で使う名前', type: '入力欄の種類', label: '画面に出す名前', required: '必須にする',
  default: '最初から入れておく値', options: '選択肢', optionsQuery: '選択肢を集めるクエリ',
} as const
export const STEP_FIELDS: Readonly<Record<string, string>> = {
  kind: 'すること', content: '書く中身', target: '書き込むノート', date: 'どの日のジャーナルか', section: '足す場所の見出し',
  position: '足す位置', create: '無ければノートを作る', template: '使うテンプレート', vars: 'テンプレートに渡す値',
  set: '入れるプロパティ', unset: '消すプロパティ', old: '今の文字', new: '新しい文字', prompt: 'AI への頼みごと',
  permissions: 'AI に許すこと', maxTurns: 'AI が考える回数の上限', timeoutSec: '待つ秒数', open: '終わったら開く',
  when: '値があるときだけ行う', 'when-not': '値が無いときだけ行う',
}

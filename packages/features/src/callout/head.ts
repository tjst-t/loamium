/** callout の 1 行目の読み方。エディタと書き出し (サーバー) の両方が使うので、DOM に触らない */

/** 見た目のある種別。ほかの名前は note の見た目で、題に書かれた名前を出す */
const LABELS = {
  note: 'メモ', tip: 'Tip', info: 'Info', warning: 'Warning', danger: 'Danger', quote: 'Quote', example: 'Example',
} as const
export type CalloutType = keyof typeof LABELS

/** Obsidian と GitHub で使われる別名。警告が「メモ」の色で出ると読み違えるので、近い見た目に寄せる */
const ALIASES: ReadonlyMap<string, CalloutType> = new Map([
  ['hint', 'tip'], ['important', 'tip'], ['caution', 'warning'], ['attention', 'warning'], ['error', 'danger'], ['cite', 'quote'],
])

const isKnown = (name: string): name is CalloutType => Object.hasOwn(LABELS, name)

export interface CalloutHead {
  /** 見た目 */
  type: CalloutType
  /** 題が無いときに出す名前 */
  label: string
  /** `-` は畳んで出す、`+` は開いて出すが畳める、空は畳めない */
  fold: '' | '-' | '+'
  /** `[!note] ここ` のタイトル部分 */
  title: string
  /** `[!note]-` の文字数 (隠す範囲)。題があれば、その前の空白まで */
  markerLength: number
}

/** 引用の 1 行目が callout の見出しなら、その中身を返す */
export function parseCalloutHead(firstLine: string): CalloutHead | null {
  const m = /^\[!([^\s[\]|]+)(?:\|[^\]]*)?\]([-+]?)(\s*)(.*)$/.exec(firstLine)
  if (m === null) return null
  const [, written = '', fold = '', space = '', rest = ''] = m
  const name = written.toLowerCase()
  const title = rest.trim()
  return {
    type: isKnown(name) ? name : ALIASES.get(name) ?? 'note',
    label: isKnown(name) ? LABELS[name] : written.charAt(0).toUpperCase() + written.slice(1),
    fold: fold === '-' || fold === '+' ? fold : '',
    title,
    markerLength: firstLine.length - rest.length - (title === '' ? space.length : 0),
  }
}

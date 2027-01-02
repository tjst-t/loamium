import { $prose } from '@milkdown/kit/utils'
import { TextSelection, type Command, type EditorState } from '@milkdown/kit/prose/state'
import { setBlockType, wrapIn } from '@milkdown/kit/prose/commands'
import { wrapInList } from '@milkdown/kit/prose/schema-list'
import type { NodeType } from '@milkdown/kit/prose/model'
import { createSuggest, type SuggestItem } from '@loamium/ui/src/editor/suggest'
import { lineBefore, lineText, onLine } from '@loamium/ui/src/editor/line-break'

/**
 * スラッシュメニュー (task #12)。
 *
 * `/` を打つと挿入候補が出る。**入るのは標準 Markdown に往復できるものだけ** —
 * スキーマが Markdown 表現力の型なので、ここに独自ブロックを足さない (ADR-0035)。
 *
 * ⚠️ 補完は Enter / Tab をリストのコマンドより先に拾う必要があるので、
 * preset より**前**に use すること。
 */

const type = (state: EditorState, name: string): NodeType | undefined => state.schema.nodes[name]

/** その場のブロックを差し替える */
function toBlock(name: string, attrs?: Record<string, unknown>): Command {
  return (state, dispatch, view) => {
    const nodeType = type(state, name)
    if (nodeType === undefined) return false
    return setBlockType(nodeType, attrs)(state, dispatch, view)
  }
}

function toList(name: 'bullet_list' | 'ordered_list', task = false): Command {
  return (state, dispatch, view) => {
    const listType = type(state, name)
    const itemType = type(state, 'list_item')
    if (listType === undefined || itemType === undefined) return false
    if (!wrapInList(listType)(state, dispatch, view)) return false
    if (!task || dispatch === undefined || view === undefined) return true
    // チェックボックスは「包んでから checked を付ける」の 2 段。包んだ**後の state** を見る。
    // ⚠️ ここで outline 機能を参照しない (機能フォルダごと消せる状態を保つため)
    const $pos = view.state.selection.$from
    for (let depth = $pos.depth; depth > 0; depth -= 1) {
      if ($pos.node(depth).type !== itemType) continue
      const itemPos = $pos.before(depth)
      const item = view.state.doc.nodeAt(itemPos)
      if (item !== null) {
        view.dispatch(view.state.tr.setNodeMarkup(itemPos, undefined, { ...item.attrs, checked: false }))
      }
      break
    }
    return true
  }
}

/**
 * callout は「1 行目が `[!note]` の引用」。引用に包んでからその文字を置く。
 * ⚠️ 末尾を空白で終えない: `> [!note] ` はファイルに `&#x20;` として書かれてしまう。
 * 差し替える前提のタイトルを選択状態で置く (ハイライトと同じ形)。
 */
const insertCallout: Command = (state, dispatch, view) => {
  const quote = type(state, 'blockquote')
  if (quote === undefined) return false
  if (!wrapIn(quote)(state, dispatch, view)) return false
  if (dispatch === undefined || view === undefined) return true
  const from = view.state.selection.from
  const text = '[!note] タイトル'
  const tr = view.state.tr.insertText(text)
  const inner = from + '[!note] '.length
  tr.setSelection(TextSelection.create(tr.doc, inner, inner + 'タイトル'.length))
  view.dispatch(tr.scrollIntoView())
  return true
}

const toQuote: Command = (state, dispatch, view) => {
  const quote = type(state, 'blockquote')
  return quote === undefined ? false : wrapIn(quote)(state, dispatch, view)
}

const insertHr: Command = (state, dispatch) => {
  const hr = type(state, 'hr') ?? type(state, 'horizontal_rule')
  if (hr === undefined) return false
  dispatch?.(state.tr.replaceSelectionWith(hr.create()).scrollIntoView())
  return true
}

/** 3 列 2 行の表 (見出し行 + 1 行)。GFM の表そのものなので Markdown に往復する */
const insertTable: Command = (state, dispatch) => {
  const table = type(state, 'table')
  const row = type(state, 'table_row')
  const header = type(state, 'table_header')
  const cell = type(state, 'table_cell')
  const paragraph = type(state, 'paragraph')
  if (table === undefined || row === undefined || header === undefined
    || cell === undefined || paragraph === undefined) return false

  // alignment の既定は 'left' で、そのまま入れると `| :- |` になる。
  // 指定していない表は `| - |` で書きたいので null にする
  const emptyCell = (nodeType: NodeType): ReturnType<NodeType['createAndFill']> =>
    nodeType.createAndFill({ alignment: null }, paragraph.create())
  const cells = (nodeType: NodeType): NonNullable<ReturnType<NodeType['createAndFill']>>[] =>
    [0, 1, 2].map(() => emptyCell(nodeType)).filter((node) => node !== null)

  // createAndFill は足りない行を勝手に足すので使わない (空行が 1 本増える)
  const node = table.create(null, [row.create(null, cells(header)), row.create(null, cells(cell))])
  const tr = state.tr.replaceSelectionWith(node)
  // 先頭のセルへカーソルを置く
  tr.setSelection(TextSelection.near(tr.doc.resolve(Math.max(state.selection.from, 1))))
  dispatch?.(tr.scrollIntoView())
  return true
}

/**
 * インラインの記法を置く (task #51)。
 *
 * ⚠️ **カーソルだけの状態で toggleMark しても続きは打てない。** インラインコードのマークは
 * `inclusive: false` なので、1 文字打った時点で外に出てしまう (実測: `` `c`onst ``)。
 * 差し替える前提のプレースホルダを入れて、それを選択した状態で渡す。
 */
function insertInline(name: string, placeholder: string): Command {
  return (state, dispatch) => {
    const mark = state.schema.marks[name]
    if (mark === undefined) return false
    const from = state.selection.from
    const tr = state.tr.replaceSelectionWith(state.schema.text(placeholder, [mark.create()]), false)
    tr.setSelection(TextSelection.create(tr.doc, from, from + placeholder.length))
    dispatch?.(tr.scrollIntoView())
    return true
  }
}

/** 今日の日付 (ISO)。ジャーナルのファイル名と同じ書き方に揃える */
/**
 * タスクのインラインフィールド (ADR-0029)。**ただのテキスト**なので、ここから
 * 入れられる (値の選び直しはピルを押す)。期限は今日の日付を入れておく。
 */
const insertField = (key: string, value: string): Command => (state, dispatch) => {
  // ⚠️ 直前に空白を入れる。スラッシュの候補は先頭の空白ごと食うので、
  //    そのままだと `やること[status:: progress]` とくっつく
  const before = state.doc.textBetween(Math.max(state.selection.from - 1, 0), state.selection.from)
  const gap = before === '' || /\s/.test(before) ? '' : ' '
  dispatch?.(state.tr.insertText(`${gap}[${key}:: ${value}]`).scrollIntoView())
  return true
}

const todayIso = (): string => {
  const now = new Date()
  return `${String(now.getFullYear())}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

const insertToday: Command = (state, dispatch) => {
  dispatch?.(state.tr.insertText(todayIso()).scrollIntoView())
  return true
}

/**
 * 記号で挟んだテキストを置き、中身を選択した状態にする (task #13 のハイライト)。
 * `==…==` はマークではなくただのテキストなので、文字として入れる。
 */
function insertWrapped(open: string, close: string, placeholder: string): Command {
  return (state, dispatch) => {
    const from = state.selection.from
    const tr = state.tr.insertText(`${open}${placeholder}${close}`, from, state.selection.to)
    const inner = from + open.length
    tr.setSelection(TextSelection.create(tr.doc, inner, inner + placeholder.length))
    dispatch?.(tr.scrollIntoView())
    return true
  }
}

/** Mermaid のフェンスを置き、雛形を入れる */
const insertMermaid: Command = (state, dispatch, view) => {
  const codeBlock = type(state, 'code_block')
  if (codeBlock === undefined) return false
  if (!setBlockType(codeBlock, { language: 'mermaid' })(state, dispatch, view)) return false
  if (dispatch === undefined || view === undefined) return true
  view.dispatch(view.state.tr.insertText('graph TD\n  A[はじめ] --> B[つぎ]'))
  return true
}

/** そのまま文字を置く候補 (置いたあと別の補完に引き継ぐ) */
function insertText(text: string): Command {
  return (state, dispatch) => {
    dispatch?.(state.tr.insertText(text).scrollIntoView())
    return true
  }
}

export interface SlashItem extends SuggestItem {
  /** 探すときの手がかり (かな読みと英語の両方) */
  keywords: string[]
  /**
   * この候補が主役になる場所。**その場に居るとき上に出る**だけで、
   * 他の場所から消えるわけではない (task #52)
   */
  contexts?: SlashContext[]
  run: Command
}

/** 候補。**標準 Markdown に落ちるものだけ**。ブロックに変えるものは、段落の中のその行だけを変える (`onLine`) */
export const SLASH_ITEMS: SlashItem[] = [
  { value: 'h1', icon: 'H1', contexts: ['empty'], title: '見出し 1', subtitle: '#', keywords: ['みだし', 'midashi', 'heading', 'h1'], run: onLine(toBlock('heading', { level: 1 })) },
  { value: 'h2', icon: 'H2', contexts: ['empty'], title: '見出し 2', subtitle: '##', keywords: ['みだし', 'midashi', 'heading', 'h2'], run: onLine(toBlock('heading', { level: 2 })) },
  { value: 'h3', icon: 'H3', contexts: ['empty'], title: '見出し 3', subtitle: '###', keywords: ['みだし', 'midashi', 'heading', 'h3'], run: onLine(toBlock('heading', { level: 3 })) },
  { value: 'bullet', icon: '•', contexts: ['empty', 'list'], title: '箇条書き', subtitle: '- ', keywords: ['かじょうがき', 'list', 'ul', 'kajogaki'], run: onLine(toList('bullet_list')) },
  { value: 'ordered', icon: '1.', contexts: ['empty', 'list'], title: '番号付きリスト', subtitle: '1. ', keywords: ['ばんごう', 'list', 'ol', 'bangou'], run: onLine(toList('ordered_list')) },
  { value: 'task', icon: '☑', contexts: ['empty', 'list'], title: 'チェックボックス', subtitle: '- [ ] ', keywords: ['ちぇっく', 'todo', 'task', 'check'], run: onLine(toList('bullet_list', true)) },
  { value: 'status', icon: '◐', contexts: ['task'], title: 'タスクの状態', subtitle: '[status:: todo]', keywords: ['じょうたい', 'status', 'task', 'joutai'], run: insertField('status', 'todo') },
  { value: 'priority', icon: '⚑', contexts: ['task'], title: 'タスクの優先度', subtitle: '[priority:: medium]', keywords: ['ゆうせん', 'priority', 'task', 'yusen'], run: insertField('priority', 'medium') },
  { value: 'due', icon: '⏱', contexts: ['task'], title: 'タスクの期限', subtitle: '[due:: 2026-01-01]', keywords: ['きげん', 'due', 'task', 'kigen'], run: (state, dispatch) => insertField('due', todayIso())(state, dispatch) },
  { value: 'quote', icon: '❝', contexts: ['empty'], title: '引用', subtitle: '> ', keywords: ['いんよう', 'quote', 'inyou'], run: onLine(toQuote) },
  { value: 'code', icon: '{ }', contexts: ['empty'], title: 'コードブロック', subtitle: '```', keywords: ['こーど', 'code', 'fence'], run: onLine(toBlock('code_block')) },
  { value: 'table', icon: '▦', contexts: ['empty'], title: '表', subtitle: '| a | b |', keywords: ['ひょう', 'table', 'hyou'], run: onLine(insertTable) },
  { value: 'hr', icon: '—', contexts: ['empty'], title: '区切り線', subtitle: '---', keywords: ['くぎり', 'hr', 'divider', 'kugiri'], run: onLine(insertHr) },
  { value: 'link', icon: '[[', title: 'ノートへのリンク', subtitle: '[[', keywords: ['りんく', 'link', 'wikilink', 'rinku'], run: insertText('[[') },
  { value: 'tag', icon: '#', title: 'タグ', subtitle: '#tag', keywords: ['たぐ', 'tag', 'tagu'], run: insertText('#') },
  // --- ここからインライン (task #51)。数式とハイライトは記法が通ってから (#13 / #14) ---
  { value: 'inline-code', icon: '`a`', title: 'インラインコード', subtitle: '`…`', keywords: ['こーど', 'code', 'inline'], run: insertInline('inlineCode', 'コード') },
  { value: 'today', icon: '31', title: '今日の日付', subtitle: '2026-01-01', keywords: ['ひづけ', 'date', 'today', 'kyou'], run: insertToday },
  { value: 'highlight', icon: '✎', title: 'ハイライト', subtitle: '==…==', keywords: ['はいらいと', 'highlight', 'mark'], run: insertWrapped('==', '==', 'ハイライト') },
  { value: 'math', icon: '∑', title: '数式', subtitle: '$…$', keywords: ['すうしき', 'math', 'katex', 'tex'], run: insertWrapped('$', '$', 'x^2') },
  { value: 'diagram', icon: '◇', contexts: ['empty'], title: 'Mermaid 図', subtitle: '```mermaid', keywords: ['ず', 'diagram', 'mermaid', 'graph'], run: onLine(insertMermaid) },
  { value: 'callout', icon: '!', contexts: ['empty'], title: 'callout (注記)', subtitle: '> [!note]', keywords: ['ちゅうき', 'callout', 'note', 'admonition'], run: onLine(insertCallout) },
]

/**
 * いまカーソルが居る場所 (task #52)。
 *
 * **候補を消すのではなく、並べ替えるために使う。** 消すと「あるはずのものが無い」と
 * 迷子になる (タスクの行から表を作りたいことだってある)。
 */
export type SlashContext = 'task' | 'list' | 'table' | 'quote' | 'heading' | 'empty'

export function contextsAt(state: EditorState): Set<SlashContext> {
  const out = new Set<SlashContext>()
  const { $from } = state.selection
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const name = $from.node(depth).type.name
    if (name === 'list_item' || name === 'listItem') {
      out.add('list')
      // GFM のチェックボックスは list_item の attrs に checked を持つ
      if ('checked' in $from.node(depth).attrs) out.add('task')
    }
    if (name === 'table_cell' || name === 'table_header') out.add('table')
    if (name === 'blockquote') out.add('quote')
    if (name === 'heading') out.add('heading')
  }
  // 「まだ何も書いていない行」= ブロックを差し替える候補が主役
  const text = lineText($from)
  if (text.replace(/\/[^\s/]*$/, '').trim() === '') out.add('empty')
  return out
}

const fold = (text: string): string => text.normalize('NFC').toLowerCase()

/**
 * 文脈の細かさ。**狭い文脈ほど強い。**
 * タスクの行では「タスクの状態」が、リストを作り直す候補より上に来てほしい。
 */
const SPECIFICITY: Record<SlashContext, number> = {
  task: 3, table: 3, quote: 2, heading: 2, list: 2, empty: 2,
}

/**
 * 文脈での重み。
 * 3〜2 = いまの場所の主役 / 1 = どこでも使える / 0 = 他所のもの (下に沈める)
 */
function weigh(item: SlashItem, contexts: ReadonlySet<SlashContext>): number {
  if (item.contexts === undefined) return 1
  const matched = item.contexts.filter((context) => contexts.has(context))
  if (matched.length === 0) return 0
  return Math.max(...matched.map((context) => SPECIFICITY[context]))
}

export function filterSlashItems(
  query: string,
  items: readonly SlashItem[] = SLASH_ITEMS,
  contexts: ReadonlySet<SlashContext> = new Set(),
): SlashItem[] {
  const needle = fold(query.trim())
  const matched = needle === '' ? [...items] : items.filter((item) =>
    fold(item.title).includes(needle)
    || fold(item.subtitle ?? '').includes(needle)
    || item.keywords.some((keyword) => fold(keyword).startsWith(needle)))
  if (contexts.size === 0) return matched
  // **安定ソート**にする (同じ重みなら宣言順のまま。並びが毎回変わると探せない)
  return matched
    .map((item, index) => ({ item, index, weight: weigh(item, contexts) }))
    .sort((a, b) => (b.weight - a.weight) || (a.index - b.index))
    .map((entry) => entry.item)
}

/**
 * カーソルの直前が書きかけの `/…` なら、その範囲を返す。
 * 行頭か空白の直後だけを拾う (`foo/bar` のようなパスでは出さない)。
 */
function activeQuery(state: EditorState): { from: number; to: number; query: string } | null {
  const { $from, empty } = state.selection
  if (!empty) return null
  if ($from.parent.type.spec.code === true) return null
  const before = lineBefore($from)
  const match = /(?:^|\s)\/([^\s/]*)$/.exec(before)
  if (match === null) return null
  const query = match[1] ?? ''
  return { from: $from.pos - query.length, to: $from.pos, query }
}

export const slashSuggest = createSuggest({
  name: 'loamium-slash',
  priority: 10,
  header: (query) => (query === '' ? '挿入' : `挿入: ${query}`),
  match: activeQuery,
  items: (query, state) => filterSlashItems(query, SLASH_ITEMS, contextsAt(state)),
  // `/` と入力、それに直前の空白まで消してから `run` を走らせる (既定の apply)
  trigger: { length: 1, eatLeadingSpace: true },
})

export const slash = [$prose(() => slashSuggest)]

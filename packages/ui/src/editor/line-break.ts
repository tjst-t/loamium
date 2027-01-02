import type { Ctx, MilkdownPlugin } from '@milkdown/kit/ctx'
import { inputRulesCtx } from '@milkdown/kit/core'
import { hardbreakSchema, paragraphSchema } from '@milkdown/kit/preset/commonmark'
import { splitBlock } from '@milkdown/kit/prose/commands'
import { closeHistory } from '@milkdown/kit/prose/history'
import type { InputRule } from '@milkdown/kit/prose/inputrules'
import { keydownHandler } from '@milkdown/kit/prose/keymap'
import { Fragment, type Mark, type Node as ProseNode, type ResolvedPos } from '@milkdown/kit/prose/model'
import { EditorState, Plugin, PluginKey, TextSelection, type Command, type Transaction } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import { $prose, $remark } from '@milkdown/kit/utils'
import { markBreaks } from '@loamium/shared'

/**
 * 段落の中の改行 (task #89)。
 *
 * Enter 1 回で段落の中の改行、改行の隣でもう 1 回押すと段落を分ける。
 * 「続けて押したか」は見ない。**カーソルの隣に改行があるか**だけで決める。
 * ファイルには Markdown のただの改行 1 つで書く (`\` も行末の空白も付けない)。
 */

const BREAK = 'hardbreak'
const isBreak = (node: ProseNode | null | undefined): boolean => node?.type.name === BREAK
const isPlain = (node: ProseNode): boolean => node.isText && !node.marks.some((mark) => mark.type.spec.code === true)

/* ------------------------------------------------------------ 行を調べる */

/** カーソルのある行 (改行から改行まで)。位置は段落の中の文字数 */
function lineAt($pos: ResolvedPos): { from: number; to: number } {
  let from = 0
  let to = $pos.parent.content.size
  $pos.parent.forEach((node, offset) => {
    if (!isBreak(node)) return
    if (offset + node.nodeSize <= $pos.parentOffset) from = offset + node.nodeSize
    else if (offset >= $pos.parentOffset) to = Math.min(to, offset)
  })
  return { from, to }
}

const textOf = (parent: ProseNode, from: number, to: number): string => parent.textBetween(from, to, undefined, '￼')

/** 行の頭からカーソルまでの文字。文字でないものは `￼` */
export function lineBefore($pos: ResolvedPos): string {
  return textOf($pos.parent, lineAt($pos).from, $pos.parentOffset)
}

/** カーソルのある行の文字 */
export function lineText($pos: ResolvedPos): string {
  const { from, to } = lineAt($pos)
  return textOf($pos.parent, from, to)
}

/** 行で考える段落か。リストの項目と表のセルは、それぞれの Enter に任せる */
function inFlow($pos: ResolvedPos): boolean {
  return $pos.parent.type.name === 'paragraph' && $pos.depth > 0
    && ['doc', 'blockquote', 'footnote_definition'].includes($pos.node(-1).type.name)
}

/* -------------------------------------------------------------- 改行する */

/** 前後の両方に掛かっている書式だけを改行にも掛ける。太字の途中なら太字のまま、終わりなら外 */
function marksAround($pos: ResolvedPos): readonly Mark[] {
  const after = $pos.nodeAfter?.marks ?? []
  return ($pos.nodeBefore?.marks ?? []).filter((mark) => mark.type.spec.code !== true && mark.isInSet(after))
}

const BLANK_BEFORE = /[ \t]*$/
const BLANK_AFTER = /^[ \t]*/

/**
 * 改行を入れる。改行の隣 (間が空白だけのときも) なら、その改行を取り除いて段落を分ける。
 * 段落の頭では入れない (Markdown は段落の頭の改行を残せない)。
 */
function breakLine(state: EditorState): Transaction | null {
  const { selection } = state
  if (!(selection instanceof TextSelection) || !selection.$from.sameParent(selection.$to)) return null
  const hardbreak = state.schema.nodes[BREAK]
  if (hardbreak === undefined) return null
  const marks = state.storedMarks ?? selection.$from.marks()
  const tr = closeHistory(state.tr).deleteSelection()
  const { $from } = tr.selection
  const line = lineAt($from)
  const before = textOf($from.parent, line.from, $from.parentOffset)
  const after = textOf($from.parent, $from.parentOffset, line.to)
  const start = $from.start()
  const blankBefore = before.trim() === '' && !before.includes('　')
  const blankAfter = after.trim() === '' && !after.includes('　')
  const breakBefore = blankBefore && line.from > 0
  const breakAfter = blankAfter && line.to < $from.parent.content.size
  if (breakBefore || breakAfter) {
    const from = breakBefore ? line.from - 1 : $from.parentOffset - (BLANK_BEFORE.exec(before)?.[0].length ?? 0)
    const to = breakAfter ? line.to + 1 : $from.parentOffset + (BLANK_AFTER.exec(after)?.[0].length ?? 0)
    tr.delete(start + from, start + to).split(start + from)
    tr.setSelection(TextSelection.create(tr.doc, start + from + 2))
  } else {
    if (blankBefore) return null
    tr.insert($from.pos, hardbreak.create({ isInline: true }, null, marksAround($from)))
    tr.setSelection(TextSelection.create(tr.doc, $from.pos + 1))
  }
  // 太字を打っている途中なら、次の行も太字で続ける
  return tr.ensureMarks(marks).scrollIntoView()
}

const enter: Command = (state, dispatch) => {
  if (!inFlow(state.selection.$from)) return false
  const tr = breakLine(state)
  if (tr === null) return false
  dispatch?.(tr)
  return true
}

/** リストの項目の中でも改行できる。見出し・表・コードは preset に任せる */
const shiftEnter: Command = (state, dispatch) => {
  const { $from } = state.selection
  if ($from.parent.type.name !== 'paragraph' || /^table_/.test($from.node(-1).type.name)) return false
  if ($from.parent.content.size === 0) return true
  const tr = breakLine(state)
  if (tr === null) return splitBlock(state, dispatch)
  dispatch?.(tr)
  return true
}

/** 改行を消して行をつなぐ。ブラウザに任せると、末尾の改行で 2 つ消えることがある */
function joinLines(back: boolean): Command {
  return (state, dispatch) => {
    const { $from, empty } = state.selection
    const node = back ? $from.nodeBefore : $from.nodeAfter
    if (!empty || !isBreak(node)) return false
    dispatch?.(state.tr.delete($from.pos - (back ? 1 : 0), $from.pos + (back ? 0 : 1)).scrollIntoView())
    return true
  }
}

/* ------------------------------------------------ 行をブロックに変える */

/**
 * 選んでいる行だけを 1 つの段落にする。前後に行が無ければ null。
 * 見出しやリストは段落の全部に効くので、変える前に前後の行から離す。
 */
export function isolateLine(state: EditorState): Transaction | null {
  const { $from, $to } = state.selection
  if (!$from.sameParent($to) || $from.parent.type.name !== 'paragraph' || /^table_/.test($from.node(-1).type.name)) return null
  const from = lineAt($from).from
  const to = lineAt($to).to
  const start = $from.start()
  if (from === 0 && to === $from.parent.content.size) return null
  const tr = state.tr
  // 後ろから分ける。前の位置がずれない
  if (to < $from.parent.content.size) tr.delete(start + to, start + to + 1).split(start + to)
  if (from > 0) tr.delete(start + from - 1, start + from).split(start + from - 1)
  // 改行 1 つ (1) が段落の境目 (2) になるので、選んでいた所は 1 つ後ろへずれる
  const shift = from > 0 ? 1 : 0
  return tr.setSelection(TextSelection.create(tr.doc, $from.pos + shift, $to.pos + shift))
}

/** 行だけを段落にしてから `command` を走らせる (スラッシュメニューなど) */
export const onLine = (command: Command): Command => (state, dispatch, view) => {
  const tr = isolateLine(state)
  if (tr === null || dispatch === undefined || view === undefined) return command(state, dispatch, view)
  dispatch(tr)
  return command(view.state, dispatch, view)
}

/**
 * 改行のあとの行頭で打った `- ` や `# ` を、段落の頭で打ったのと同じに変える。
 * 入力ルールは段落の頭しか見ないので、行を離した形で当ててみて、効いたときだけ離す。
 */
function applyLineRule(view: EditorView, rules: readonly InputRule[], from: number, to: number, text: string): boolean {
  if (view.composing) return false
  const { state } = view
  const $from = state.doc.resolve(from)
  if (to > $from.end()) return false
  const tr = isolateLine(EditorState.create({ doc: state.doc, selection: TextSelection.create(state.doc, from, to) }))
  if (tr === null) return false
  const typed = lineBefore($from) + text
  const lone = EditorState.create({ doc: tr.doc, selection: tr.selection })
  for (const rule of rules as unknown as readonly { match: RegExp; handler: (...args: [EditorState, RegExpExecArray, number, number, string]) => Transaction | null }[]) {
    if (!rule.match.source.startsWith('^')) continue
    const match = rule.match.exec(typed)
    // `[ ] ` は項目の 1 行目のもの。2 行目で打っても、その項目をチェックボックスにしない
    if (match === null || match.groups?.['checked'] !== undefined) continue
    const end = lone.selection.to
    const change = rule.handler(lone, match, lone.selection.from - (match[0].length - text.length), end, text)
    if (change === null) continue
    for (const step of change.steps) tr.step(step)
    tr.setSelection(TextSelection.near(tr.doc.resolve(change.selection.from)))
    view.dispatch(tr.scrollIntoView())
    return true
  }
  return false
}

const keys = (ctx: Ctx): Plugin => {
  const rules = (): InputRule[] => ctx.get(inputRulesCtx)
  const isolate: Command = (state, dispatch) => {
    const tr = inFlow(state.selection.$from) ? isolateLine(state) : null
    if (tr !== null) dispatch?.(tr)
    return false // 変えるのは、このあとのコマンド
  }
  const keydown = keydownHandler({
    Enter: (state, dispatch, view) => {
      const { $from, empty } = state.selection
      if (empty && view !== undefined && inFlow($from)) {
        if (applyLineRule(view, rules(), $from.pos, $from.pos, '\n')) return true
        // ```` ```js ```` のあとの Enter は、入力ルールがコードブロックにする
        const typed = `${textOf($from.parent, 0, $from.parentOffset)}\n`
        if (rules().some((rule) => (rule as unknown as { match: RegExp }).match.test(typed))) return false
      }
      return enter(state, dispatch, view)
    },
    'Shift-Enter': shiftEnter,
    Backspace: joinLines(true),
    Delete: joinLines(false),
    ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((level) => [`Mod-Alt-${String(level)}`, isolate])),
    'Mod-Shift-7': isolate,
    'Mod-Shift-8': isolate,
    'Mod-Shift-9': isolate,
  })
  return new Plugin({
    key: new PluginKey('loamium-line-break'),
    props: {
      handleKeyDown: keydown,
      handleTextInput: (view, from, to, text) => applyLineRule(view, rules(), from, to, text),
      handleDOMEvents: {
        compositionend: (view) => {
          setTimeout(() => {
            if (view.isDestroyed || !view.state.selection.empty) return
            const { from } = view.state.selection
            applyLineRule(view, rules(), from, from, '')
          })
          return false
        },
      },
    },
  })
}

/* ---------------------------------------------------------- 読み書きの形 */

/** `\` で書いた改行に印を付け、書いてあった形のまま保存できるようにする */
const keepBreakStyle = $remark('loamiumBreakStyle', () => () => (tree, file) => { markBreaks(tree, String(file)) })

/** ただの改行も画面では改行として見せる。エディタで作る改行は、既定でただの改行にする */
const lineBreak = hardbreakSchema.extendSchema((prev) => (ctx) => {
  const base = prev(ctx)
  return {
    ...base,
    attrs: { isInline: { default: true, validate: 'boolean' }, backslash: { default: false, validate: 'boolean' } },
    toDOM: (node) => ['br', {
      'data-type': BREAK,
      'data-is-inline': String(node.attrs['isInline']),
      ...(node.attrs['backslash'] === true ? { 'data-backslash': 'true' } : {}),
    }],
    parseDOM: [{
      tag: `br, span[data-type="${BREAK}"]`,
      // 表のセルにはただの改行を書けない
      getAttrs: (dom) => ({
        isInline: dom.dataset['isInline'] !== 'false' && dom.closest('td, th') === null,
        backslash: dom.dataset['backslash'] === 'true',
      }),
    }],
    parseMarkdown: {
      match: ({ type }) => type === 'break',
      runner: (state, node, type) => {
        const data = node['data'] as { isInline?: boolean; backslash?: boolean } | undefined
        state.addNode(type, { isInline: data?.isInline === true, backslash: data?.backslash === true })
      },
    },
    toMarkdown: {
      match: (node) => node.type.name === BREAK,
      runner: (state, node) => {
        if (node.attrs['isInline'] === true) state.addNode('text', undefined, '\n')
        else state.addNode('break', undefined, undefined, { data: { backslash: node.attrs['backslash'] === true } })
      },
    },
  }
})

/**
 * 改行の前後の空白と、段落の頭の改行を落とす。
 * Markdown では意味が無く、残すと `&#x20;` として書かれてしまう。
 */
function tidy(content: Fragment): Fragment {
  const nodes: ProseNode[] = []
  const soft = (node: ProseNode | undefined): boolean => isBreak(node) && node?.attrs['isInline'] === true
  content.forEach((node, _offset, index) => {
    if (soft(node) && nodes.length === 0) return
    if (!isPlain(node)) { nodes.push(node); return }
    let text = node.text ?? ''
    if (index > 0 && isBreak(content.child(index - 1))) text = text.replace(BLANK_AFTER, '')
    if (index + 1 < content.childCount && soft(content.child(index + 1))) text = text.replace(BLANK_BEFORE, '')
    if (text !== '') nodes.push(node.type.schema.text(text, node.marks))
  })
  return Fragment.fromArray(nodes)
}

const paragraph = paragraphSchema.extendSchema((prev) => (ctx) => {
  const base = prev(ctx)
  return {
    ...base,
    toMarkdown: {
      ...base.toMarkdown,
      runner: (state, node) => base.toMarkdown.runner(state, node.copy(tidy(node.content))),
    },
  }
})

/**
 * ⚠️ preset より**後**に足すこと (同じノードを差し替えている)。キーは、preset のリストや表の
 * Enter には譲り、入力ルールと素の Enter より先に拾う。
 */
export const lineBreaks: MilkdownPlugin[] = [keepBreakStyle, lineBreak, paragraph, $prose(keys)].flat()

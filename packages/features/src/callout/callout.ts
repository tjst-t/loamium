import { $prose } from '@milkdown/kit/utils'
import { keymap } from '@milkdown/kit/prose/keymap'
import { Plugin, PluginKey, TextSelection, type Command, type EditorState, type Transaction } from '@milkdown/kit/prose/state'
import { Decoration, DecorationSet, type EditorView } from '@milkdown/kit/prose/view'
import type { Node as ProseNode } from '@milkdown/kit/prose/model'
import { onPress } from '../tasks/task-fields'
import { parseCalloutHead, type CalloutHead } from './head'

/**
 * callout とハイライト (task #13・#62)。
 *
 * どちらも**スキーマを触らない**。callout は「1 行目が `[!種別]` で始まる引用」、
 * ハイライトは「`==…==` というただのテキスト」で、Obsidian の既存慣行にそのまま乗る。
 * decoration で見た目だけを足すので、serializer には一切影響しない (不変条件 2)。
 */

interface Found {
  /** blockquote ノードの位置 */
  pos: number
  end: number
  head: CalloutHead
  /** 1 行目の終わり (題の直後) */
  titleEnd: number
  /** 1 行目を終える改行。同じ段落に本文が続くときだけある */
  lineBreak: { from: number; to: number } | null
  /** 最初の段落の終わり */
  leadEnd: number
  /** 題のほかに中身があるか */
  hasBody: boolean
}

function calloutsIn(doc: ProseNode): Found[] {
  const out: Found[] = []
  doc.descendants((node, pos) => {
    if (node.type.name !== 'blockquote') return !node.isTextblock
    const first = node.firstChild
    if (first === null || !first.isTextblock) return true
    const head = first.firstChild?.isText === true ? parseCalloutHead(first.textContent.split('\n')[0] ?? '') : null
    if (head === null) return true
    const start = pos + 2
    let lineBreak: Found['lineBreak'] = null
    first.forEach((child, offset) => {
      if (lineBreak === null && child.type.name === 'hardbreak') lineBreak = { from: start + offset, to: start + offset + child.nodeSize }
    })
    const leadEnd = start + first.content.size
    out.push({
      pos, end: pos + node.nodeSize, head, lineBreak, leadEnd,
      titleEnd: (lineBreak as Found['lineBreak'])?.from ?? leadEnd,
      hasBody: lineBreak !== null || node.childCount > 1,
    })
    return true
  })
  return out
}

/* ------------------------------------------------------------ 折りたたみ */

/**
 * 人が開け閉めした callout だけを持つ。触っていないものは記号 (`-` / `+`) のとおりに出す。
 * 見出しやリストの折りたたみと同じく **ファイルには書かない**。
 */
const calloutKey = new PluginKey<DecorationSet>('loamium-callout')

interface FoldMeta { pos: number; open: boolean }

const choiceAt = (set: DecorationSet, pos: number): Decoration | undefined =>
  set.find(pos, pos + 1).find((deco) => deco.from === pos)

function isFolded(found: Found, set: DecorationSet): boolean {
  if (found.head.fold === '' || !found.hasBody) return false
  const open = (choiceAt(set, found.pos)?.spec as { open?: boolean } | undefined)?.open
  return open === undefined ? found.head.fold === '-' : !open
}

function choose(set: DecorationSet, doc: ProseNode, { pos, open }: FoldMeta): DecorationSet {
  const before = choiceAt(set, pos)
  const node = doc.nodeAt(pos)
  const rest = before === undefined ? set : set.remove([before])
  return node === null ? rest : rest.add(doc, [Decoration.node(pos, pos + node.nodeSize, {}, { open })])
}

function toggle(state: EditorState, found: Found): Transaction {
  const open = isFolded(found, calloutKey.getState(state) ?? DecorationSet.empty)
  const tr = state.tr.setMeta(calloutKey, { pos: found.pos, open } satisfies FoldMeta)
  // 隠れる所にカーソルを残すと、見えない所へ打ててしまう
  const { from } = state.selection
  if (!open && from > found.titleEnd && from < found.end) tr.setSelection(TextSelection.create(tr.doc, found.titleEnd))
  return tr
}

/** カーソルのある、いちばん内側の畳める callout を開け閉めする */
export const toggleCallout: Command = (state, dispatch) => {
  const { from } = state.selection
  const found = calloutsIn(state.doc).filter((c) => c.head.fold !== '' && c.hasBody && from > c.pos && from < c.end).at(-1)
  if (found === undefined) return false
  dispatch?.(toggle(state, found))
  return true
}

/** 開け閉めするボタン。本文と埋め込みの両方で使う */
export function foldButton(folded: boolean, run: (button: HTMLButtonElement) => void): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'callout-fold-toggle'
  button.contentEditable = 'false'
  labelFold(button, folded)
  onPress(button, () => { run(button) })
  return button
}

export function labelFold(button: HTMLElement, folded: boolean): void {
  button.setAttribute('aria-expanded', String(!folded))
  button.setAttribute('aria-label', folded ? '注記を開く' : '注記を畳む')
}

function toggleFrom(view: EditorView, pos: number, button: HTMLElement): void {
  const found = calloutsIn(view.state.doc).find((c) => c.pos === pos)
  if (found === undefined) return
  const focused = document.activeElement === button
  view.dispatch(toggle(view.state, found))
  // ボタンは描き直されるので、キーボードで押したときは新しいほうへ戻す
  const box = focused ? view.nodeDOM(pos) : null
  if (box instanceof HTMLElement) box.querySelector<HTMLElement>('.callout-fold-toggle')?.focus()
}

const calloutPlugin = new Plugin<DecorationSet>({
  key: calloutKey,
  state: {
    init: () => DecorationSet.empty,
    apply(tr, set) {
      let next = set.map(tr.mapping, tr.doc)
      const meta = tr.getMeta(calloutKey) as FoldMeta | undefined
      if (meta !== undefined) next = choose(next, tr.doc, meta)
      // カーソルが畳んだ中へ入ったら開く (題の末尾で Enter を押したときなど)
      if ((tr.docChanged || tr.selectionSet) && tr.selection.empty) {
        const { from } = tr.selection
        for (const found of calloutsIn(tr.doc)) {
          if (from > found.titleEnd && from < found.end && isFolded(found, next)) next = choose(next, tr.doc, { pos: found.pos, open: true })
        }
      }
      return next
    },
  },
  props: {
    decorations(state) {
      const decorations: Decoration[] = []
      const choices = calloutKey.getState(state) ?? DecorationSet.empty
      for (const found of calloutsIn(state.doc)) {
        const { pos, end, head, lineBreak, titleEnd, leadEnd } = found
        const folded = isFolded(found, choices)
        decorations.push(Decoration.node(pos, end, {
          class: `callout callout-${head.type}`,
          ...(folded ? { 'data-folded': 'true' } : {}),
        }))
        // 題が無いときは種別の名前を CSS が出す (attr() は自分の属性しか読めないので、段落に付ける)
        if (head.title === '') decorations.push(Decoration.node(pos + 1, leadEnd + 1, { 'data-untitled': head.label }))
        const from = pos + 2
        if (head.fold !== '' && found.hasBody) {
          decorations.push(Decoration.widget(
            from,
            (view) => foldButton(folded, (button) => { toggleFrom(view, pos, button) }),
            { side: -1, key: `callout-fold-${String(pos)}-${String(folded)}`, ignoreSelection: true },
          ))
        }
        // `[!note]` の記法そのものは隠す (種別は枠の色と印で分かる)。カーソルが触れている間は出す:
        // 隠したままだと、打った直後の続きの文字がブラウザによって段落の頭へ入る
        const { selection } = state
        const touched = selection.empty && selection.from >= from
          && selection.from <= (head.title === '' ? titleEnd : from + head.markerLength)
        decorations.push(Decoration.inline(from, from + head.markerLength, {
          class: touched ? 'callout-marker is-touched' : 'callout-marker',
        }))
        // 1 行目 (タイトル) だけを太字にする。段落全体ではない
        if (titleEnd > from + head.markerLength) {
          decorations.push(Decoration.inline(from + head.markerLength, titleEnd, { class: 'callout-title' }))
        }
        if (lineBreak !== null) {
          decorations.push(Decoration.inline(lineBreak.from, lineBreak.to, { class: 'callout-break' }))
          // 同じ段落に続く本文。段落ごとは隠せないので、文字に印を付ける
          if (folded) decorations.push(Decoration.inline(lineBreak.to, leadEnd, { class: 'callout-rest' }))
        }
      }
      return DecorationSet.create(state.doc, decorations)
    },
  },
})

/* ------------------------------------------------------------ ハイライト */

/** `==…==` を拾う。`====` のような空のものは対象外 */
const HIGHLIGHT_RE = /==([^=\n]+)==/g

const highlightPlugin = new Plugin({
  key: new PluginKey('loamium-highlight'),
  props: {
    decorations(state) {
      const decorations: Decoration[] = []
      const { from: selFrom, to: selTo } = state.selection
      state.doc.descendants((node, pos, parent) => {
        if (!node.isText || node.text === null || node.text === undefined) return true
        if (parent?.type.spec.code === true) return false
        if (node.marks.some((mark) => mark.type.spec.code === true || mark.type.name === 'inlineCode')) return true
        HIGHLIGHT_RE.lastIndex = 0
        for (let m = HIGHLIGHT_RE.exec(node.text); m !== null; m = HIGHLIGHT_RE.exec(node.text)) {
          const from = pos + m.index
          const to = from + m[0].length
          decorations.push(Decoration.inline(from, to, { class: 'highlight' }))
          // カーソルが触れていないときは `==` を隠す (WikiLink と同じ扱い)
          if (selTo >= from && selFrom <= to) continue
          decorations.push(Decoration.inline(from, from + 2, { class: 'highlight-syntax' }))
          decorations.push(Decoration.inline(to - 2, to, { class: 'highlight-syntax' }))
        }
        return true
      })
      return DecorationSet.create(state.doc, decorations)
    },
  },
})

export const callout = [
  $prose(() => calloutPlugin),
  $prose(() => highlightPlugin),
  // リスト・見出しの折りたたみと同じキー。どちらも拾わなければここが受ける
  $prose(() => keymap({ 'Mod-.': toggleCallout })),
]

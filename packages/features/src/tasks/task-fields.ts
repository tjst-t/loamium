import { $prose } from '@milkdown/kit/utils'
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from '@milkdown/kit/prose/state'
import { Decoration, DecorationSet, type EditorView } from '@milkdown/kit/prose/view'
import type { Node as ProseNode } from '@milkdown/kit/prose/model'
import { parseInlineFields } from '@loamium/shared'
import { apiJson } from '@loamium/ui/src/api'
import { caretOutside, rangeToDelete, stepOverHidden } from '@loamium/ui/src/editor/hidden-range'
import { tasksApi, type TaskVocab, type VocabItem } from './contract'

/**
 * タスクのインラインフィールド `[status:: progress]` (task #19 / ADR-0029)。
 *
 * **スキーマは触らない。** ファイルに書かれているのは Dataview と同じ
 * `[key:: value]` というただのテキストで、それを decoration でピルに見せているだけ。
 * カーソルが触れたら素の Markdown が出る (WikiLink と同じ約束)。
 *
 * 語彙 (取りうる値) はサーバーから取る。**コードに enum を埋めない** —
 * vault の `system/settings.yaml` で変えられる。
 */

let vocab: TaskVocab = { status: [], priority: [] }
let vocabLoaded = false
/** 語彙が変わるたびに増える。同じ値でも、ピルの言葉を描き直すため */
let vocabVersion = 0
let vocabLoading: Promise<void> | null = null

/** 画面で使う語彙を替える (設定で保存した直後もここを通る) */
export function replaceVocab(next: TaskVocab): void {
  if (JSON.stringify(next) !== JSON.stringify(vocab)) vocabVersion += 1
  vocab = next
  vocabLoaded = true
}

async function loadVocab(): Promise<void> {
  try {
    replaceVocab(await apiJson<TaskVocab>(tasksApi.vocab()))
  } catch {
    // 取れなくても素のテキストとして編集はできる
  }
  vocabLoaded = true
}

/** そのキーの語彙。`due` のように語彙を持たないものは空 */
function itemsFor(key: string): VocabItem[] {
  if (key === 'status') return vocab.status
  if (key === 'priority') return vocab.priority
  return []
}

const labelOf = (key: string, value: string): string =>
  itemsFor(key).find((item) => item.key === value)?.label ?? value

/** ピルの見た目。本文と埋め込みで同じものを使う */
function dressPill(pill: HTMLElement, key: string, value: string): void {
  pill.className = `task-field is-${key} is-value-${value.replace(/[^\w-]/g, '')}`
  pill.textContent = key === 'due' ? `期限 ${value}` : labelOf(key, value)
}

/** 語彙が届く前に描くと、`progress` のようなファイル上の値がそのまま出る */
function dressWhenReady(pill: HTMLElement, key: string, value: string): void {
  dressPill(pill, key, value)
  if (!vocabLoaded && (key === 'status' || key === 'priority')) void (vocabLoading ??= loadVocab()).then(() => { dressPill(pill, key, value) })
}

/** 変えられないピル (埋め込みの中) */
export function readOnlyField(key: string, value: string): HTMLElement {
  const pill = document.createElement('span')
  pill.title = `${key}: ${value}`
  dressWhenReady(pill, key, value)
  return pill
}

/** 押すと値を選べるピル (クエリの結果など、本文の外で使う) */
export function fieldButton(key: string, value: string, choose: (value: string | null) => void): HTMLButtonElement {
  const pill = document.createElement('button')
  pill.type = 'button'
  pill.title = `${key}: ${value} (押すと変えられます)`
  dressWhenReady(pill, key, value)
  onPress(pill, () => { openFieldMenu(pill, key, value, choose, () => { pill.focus() }) })
  return pill
}

/**
 * 本文の中に置いたボタンを押したとき。⚠️ マウスは mousedown で受ける
 * (エディタに渡すとカーソルが飛ぶ)。キーボードからの click は detail が 0 で来る。
 */
export function onPress(button: HTMLElement, run: () => void): void {
  button.addEventListener('mousedown', (event) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    run()
  })
  button.addEventListener('click', (event) => { if (event.detail === 0) run() })
}

interface Found {
  from: number
  to: number
  key: string
  value: string
}

export function fieldsOf(state: EditorState): Found[] {
  const out: Found[] = []
  state.doc.descendants((node, pos, parent) => {
    if (!node.isText || node.text === null || node.text === undefined) return true
    if (parent?.type.spec.code === true) return false
    if (node.marks.some((mark) => mark.type.spec.code === true || mark.type.name === 'inlineCode')) return true
    for (const field of parseInlineFields(node.text)) {
      out.push({ from: pos + field.start, to: pos + field.end, key: field.key, value: field.value })
    }
    return true
  })
  return out
}

/** その位置を含むリスト項目 (チェックボックスと同期するために要る) */
function listItemAt(state: EditorState, pos: number): { node: ProseNode; pos: number } | null {
  const $pos = state.doc.resolve(pos)
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    const node = $pos.node(depth)
    if (node.type.name === 'list_item' || node.type.name === 'listItem') {
      return { node, pos: $pos.before(depth) }
    }
  }
  return null
}

/**
 * 値を変える。**status は完了と互いに追従する** (ADR-0029)。
 * `done: true` の status を選べばチェックも入り、そうでなければ外れる。
 */
function setValue(view: EditorView, found: Found, value: string | null): void {
  // ⚠️ **位置を取り直してから書く。** メニューを開いたあとに本文が動くことがあり
  //    (別の差し込み・エージェントの書き込み)、掴んだままの位置で置換すると
  //    無関係な文字を消す (実機でタスク行が `-` だけになった)
  const current = fieldsOf(view.state).find((f) => f.key === found.key && f.from === found.from)
    ?? fieldsOf(view.state).find((f) => f.key === found.key && f.value === found.value)
  if (current === undefined) return
  const text = value === null ? '' : `[${found.key}:: ${value}]`
  const tr = view.state.tr.insertText(text, current.from, current.to).setMeta(fieldsKey, CHOSEN)
  if (found.key === 'status' && value !== null) {
    const item = vocab.status.find((s) => s.key === value)
    const list = listItemAt(view.state, current.from)
    if (item !== undefined && list !== null && 'checked' in list.node.attrs) {
      tr.setNodeMarkup(list.pos, undefined, { ...list.node.attrs, checked: item.done === true })
    }
  }
  view.dispatch(tr.scrollIntoView())
  view.focus()
}

/** 開いているメニューを閉じる (本文が変わったら呼ぶ) */
let closeMenu: (() => void) | null = null

export interface MenuItem {
  label: string
  run: () => void
  /** いまの値 */
  current?: boolean
  danger?: boolean
}

interface MenuInput {
  type: 'date' | 'text'
  value: string
  commit: (value: string) => void
}

/** 押した所に出す小さな選択肢。`refocus` は選ばずに閉じたときのフォーカスの戻し先 */
export function openTaskMenu(
  anchor: HTMLElement, items: readonly MenuItem[], refocus: () => void, field?: MenuInput,
): void {
  closeMenu?.()
  const menu = document.createElement('div')
  menu.className = 'task-menu'

  /** 選択肢のボタン (キーボードで動かす対象) */
  const buttons: HTMLButtonElement[] = []
  let index = Math.max(items.findIndex((item) => item.current === true), 0)
  const highlight = (): void => {
    for (const [i, button] of buttons.entries()) {
      button.classList.toggle('is-active', i === index)
      button.setAttribute('aria-selected', String(i === index))
    }
    // jsdom には scrollIntoView が無い (テストでも同じ経路を通す)
    buttons[index]?.scrollIntoView?.({ block: 'nearest' })
  }

  let input: HTMLInputElement | null = null
  const dismiss = (): void => {
    // 先に外す。消えるときの change で、もう一度確定しないように
    closeMenu = null
    input = null
    window.removeEventListener('mousedown', outside, true)
    menu.remove()
  }
  const commit = (): void => {
    const value = input?.value.trim()
    if (value === undefined) return
    dismiss()
    if (value !== field?.value) field?.commit(value)
  }
  const outside = (event: MouseEvent): void => {
    if (event.target instanceof Node && menu.contains(event.target)) return
    if (input !== null && input.value !== '') commit()
    else dismiss()
  }

  if (field !== undefined) {
    // 語彙を持たないフィールド (`due` など) はそのまま打てるようにする
    const box = document.createElement('input')
    input = box
    box.type = field.type
    box.className = 'task-menu-input'
    box.value = field.value
    // ⚠️ 日付を手で打つと、年の 1 文字目からもう change が来る。打っている間は Enter まで待つ
    let typing = false
    box.addEventListener('keydown', (event) => {
      event.stopPropagation() // 下の「キーを渡さない」に掛かると、1 文字も打てない
      typing = true
      if (event.key === 'Enter') { event.preventDefault(); commit(); refocus() }
      if (event.key === 'Escape') { event.preventDefault(); dismiss(); refocus() }
    })
    box.addEventListener('pointerdown', () => { typing = false })
    box.addEventListener('change', () => { if (!typing || field.type !== 'date') commit() })
    menu.append(box)
    window.setTimeout(() => { box.focus() }, 0)
  }

  for (const item of items) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = `task-menu-item${item.current === true ? ' is-current' : ''}${item.danger === true ? ' is-danger' : ''}`
    button.setAttribute('role', 'option')
    button.textContent = item.label
    button.addEventListener('mousedown', (event) => { event.preventDefault(); dismiss(); item.run() })
    menu.append(button)
    buttons.push(button)
  }

  /**
   * ⚠️ **キーボードで選べること。** マウス専用のメニューは、差し込んだ直後に
   * 手がキーボードにある流れ (`/期限` → Enter) と噛み合わない。
   */
  menu.tabIndex = -1
  menu.setAttribute('role', 'listbox')
  menu.addEventListener('keydown', (event) => {
    // ⚠️ **キーをブラウザに渡さない。** 開いている間の Backspace が「戻る」になり、
    //    編集中のノートから離脱してしまった (実機で発生)
    if (!event.metaKey && !event.ctrlKey && !event.altKey) event.preventDefault()
    if (event.key === 'Escape' || event.key === 'Backspace' || event.key === 'Delete') { dismiss(); refocus(); return }
    if (buttons.length === 0) return
    if (event.key === 'ArrowDown' || (event.key === 'Tab' && !event.shiftKey)) {
      index = (index + 1) % buttons.length
      highlight()
    } else if (event.key === 'ArrowUp' || (event.key === 'Tab' && event.shiftKey)) {
      index = (index - 1 + buttons.length) % buttons.length
      highlight()
    } else if (event.key === 'Enter') {
      buttons[index]?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    }
  })

  document.body.append(menu)
  const box = anchor.getBoundingClientRect()
  const size = menu.getBoundingClientRect()
  menu.style.left = `${String(Math.round(Math.min(box.left, window.innerWidth - size.width - 8)))}px`
  menu.style.top = `${String(Math.round(box.bottom + 4 + size.height > window.innerHeight ? box.top - size.height - 4 : box.bottom + 4))}px`

  window.addEventListener('mousedown', outside, true)
  closeMenu = dismiss
  // 語彙があるときはメニュー自身にフォーカスを移す (日付入力は input が持っていく)
  if (field === undefined) {
    highlight()
    window.setTimeout(() => { menu.focus() }, 0)
  }
}

/** 値を選ぶメニュー。まだ値が無ければ `value` は空。消すときは null で呼ぶ */
export function openFieldMenu(
  anchor: HTMLElement, key: string, value: string, choose: (value: string | null) => void, refocus: () => void,
): void {
  const items: MenuItem[] = itemsFor(key).map((item) => ({
    label: item.label, current: item.key === value, run: () => { choose(item.key) },
  }))
  const typed = items.length === 0
    ? { type: key === 'due' ? 'date' as const : 'text' as const, value, commit: (next: string) => { choose(next === '' ? null : next) } }
    : undefined
  if (value !== '') items.push({ label: 'このフィールドを消す', danger: true, run: () => { choose(null) } })
  openTaskMenu(anchor, items, refocus, typed)
}

/** 本文のピルを押したとき */
function openMenu(view: EditorView, anchor: HTMLElement, found: Found): void {
  if (!view.editable) return
  openFieldMenu(anchor, found.key, found.value, (value) => { setValue(view, found, value) }, () => { view.focus() })
}

function pillFor(view: EditorView, found: Found): HTMLElement {
  const pill = document.createElement('button')
  pill.type = 'button'
  pill.contentEditable = 'false'
  pill.dataset['from'] = String(found.from)
  pill.title = `${found.key}: ${found.value} (押すと変えられます)`
  dressPill(pill, found.key, found.value)
  pill.addEventListener('mousedown', (event) => {
    event.preventDefault()
    event.stopPropagation()
    openMenu(view, pill, found)
  })
  return pill
}

const fieldsKey = new PluginKey<number | null>('loamium-task-fields')
/** もう値を選んだ書き換え。差し込みと同じ形なので、印が無いとメニューがまた開く */
const CHOSEN = 'chosen'

/** 差し込まれたテキストが丸ごと 1 つのインラインフィールドか */
const INSERTED_FIELD = /^\[[A-Za-z_][\w-]*::[^\]]*\]$/

const fieldsPlugin = new Plugin<number | null>({
  key: fieldsKey,

  /**
   * `/状態` などで差し込まれた直後は、**そのまま選択肢を出す**。
   * 差し込んだだけでは「何が選べるのか」が分からず、値を手で打つことになる
   * (実機で「最初の 1 回だけメニューが出ない」と言われた)。
   */
  state: {
    init: () => null,
    apply(tr, value) {
      if (tr.getMeta(fieldsKey) === CHOSEN) return null
      let inserted: number | null = null
      for (const step of tr.steps) {
        // ⚠️ **テキストだけの差し込みに限る。** ノードを含む slice に textBetween(0, size) を
        //    かけると "Position N outside of fragment" で state の更新ごと落ち、
        //    本文が壊れる (実機でタスク行が `-` だけになった)
        const slice = (step as { slice?: { content?: { firstChild: ProseNode | null; childCount: number } } }).slice
        const child = slice?.content?.firstChild
        if (child === null || child === undefined || slice?.content?.childCount !== 1 || !child.isText) continue
        const text = child.text ?? ''
        // ⚠️ 前後の空白ごと差し込まれることがある (スラッシュの候補が先頭の空白を食うので、
        //    こちらで 1 つ足している)。トリムしてから見て、位置はそのぶんずらす
        const trimmed = text.trimStart()
        if (!INSERTED_FIELD.test(trimmed.trimEnd())) continue
        inserted = (step as unknown as { from: number }).from + (text.length - trimmed.length)
      }
      if (tr.getMeta(fieldsKey) === null && tr.steps.length === 0) return null
      if (inserted !== null) return inserted
      return value === null ? null : tr.mapping.map(value)
    },
  },

  view(view) {
    vocabLoading = loadVocab()
    void vocabLoading.then(() => { if (!view.isDestroyed) view.dispatch(view.state.tr) })
    let shown: number | null = null
    return {
      update(updated, prev) {
        if (prev.doc !== updated.state.doc) closeMenu?.()
        const at = fieldsKey.getState(updated.state)
        if (at === null || at === undefined || at === shown) return
        const found = fieldsOf(updated.state).find((f) => f.from === at)
        const pill = document.querySelector(`.task-field[data-from="${String(at)}"]`)
        if (found === undefined || !(pill instanceof HTMLElement)) return
        // 一度出したら忘れる (同じ場所で何度も開かない)。
        // ⚠️ update の中で dispatch しない (ProseMirror が再入する)
        shown = at
        window.setTimeout(() => { openMenu(updated, pill, found) }, 0)
      },
    }
  },

  /**
   * チェックボックスを直接押したときも `[status:: …]` を追従させる。
   * ⚠️ **status を持たない行には何も足さない** (単純なタスクを複雑にしない)。
   */
  appendTransaction(_transactions, oldState, newState): Transaction | null {
    // ⚠️ **ピルの中にカーソルを残さない** (隠れたテキストの上を歩かせない)。
    //    doc が変わっていなくても、カーソルだけが動いたときに効かせる必要がある
    if (newState.selection.empty) {
      const at = caretOutside(fieldsOf(newState), newState.selection.from, oldState.selection.from)
      if (at !== null) {
        return newState.tr.setSelection(TextSelection.near(newState.doc.resolve(at)))
      }
    }
    if (oldState.doc === newState.doc || vocab.status.length === 0) return null
    let tr: Transaction | null = null
    newState.doc.descendants((node, pos) => {
      if (!('checked' in node.attrs)) return true
      // ⚠️ **古い doc の範囲外を触らない。** 位置は新しい doc のもので、文字が増えていれば
      //    古い doc からははみ出す。`nodeAt` に渡すと RangeError で state 更新ごと落ち、
      //    本文が壊れる (実機でタスク行が `-` だけになった)
      if (pos >= oldState.doc.content.size) return true
      const before = oldState.doc.nodeAt(pos)
      if (before?.type !== node.type || before.attrs['checked'] === node.attrs['checked']) return true
      const checked = node.attrs['checked'] === true
      // ⚠️ 位置は**ドキュメント座標で取り直す**。node の中の文字数から足し算すると
      //    段落やマークのぶんだけずれて、`[status:: todo]]` のように壊れる (実機で発生)
      const field = fieldsOf(newState).find((f) =>
        f.key === 'status' && f.from >= pos && f.to <= pos + node.nodeSize)
      if (field === undefined) return true
      // もう合っているなら触らない。「完了」の状態が 2 つ以上あると、選んだものが先頭のものに化ける
      if (vocab.status.some((s) => s.key === field.value && (s.done === true) === checked)) return true
      const wanted = checked
        ? vocab.status.find((s) => s.done === true)
        : vocab.status.find((s) => s.done !== true)
      if (wanted === undefined || wanted.key === field.value) return true
      tr = (tr ?? newState.tr).insertText(`[status:: ${wanted.key}]`, field.from, field.to).setMeta(fieldsKey, CHOSEN)
      return false
    })
    return tr
  },

  props: {
    /**
     * ⚠️ **ピルは Backspace / Delete で 1 回で消える。**
     * 記法は隠れているので、素の Backspace だと見えない文字を 1 つずつ削ることになる
     * (`[status:: todo]` を消すのに 16 回。実機で「消せない」と言われた)。
     */
    handleKeyDown(view, event) {
      // 矢印はピルを 1 文字として跨ぐ (隠したテキストの上を歩かせない)
      const step = stepOverHidden(view.state, event.key, fieldsOf(view.state))
      if (step !== null) {
        event.preventDefault()
        view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(step))))
        return true
      }
      if (event.key !== 'Backspace' && event.key !== 'Delete') return false
      const range = rangeToDelete(view.state, event.key === 'Backspace', fieldsOf(view.state))
      if (range === null) return false
      event.preventDefault()
      // 直前の空白も一緒に消す (`やること [due:: …]` → `やること`)
      const before = view.state.doc.textBetween(Math.max(range.from - 1, 0), range.from)
      const from = before === ' ' ? range.from - 1 : range.from
      view.dispatch(view.state.tr.delete(from, range.to).scrollIntoView())
      return true
    },

    decorations(state) {
      const decorations: Decoration[] = []
      for (const found of fieldsOf(state)) {
        // ⚠️ **カーソルが来ても生の Markdown に戻さない。** 戻す作りだと隠れたテキストの
        //    中にカーソルが入れてしまい、→ で飛んで戻る・Delete が効かない、といった
        //    説明のつかない挙動になる (実機で報告された)。ピルは 1 文字のように扱い、
        //    中身はメニューか `.md` (ソースモード) で直す
        decorations.push(Decoration.inline(found.from, found.to, { class: 'task-field-syntax' }))
        decorations.push(Decoration.widget(found.to, (view) => pillFor(view, found), {
          // ⚠️ side: -1 で「ピルの後ろにカーソルが来る」ようにする。1 だと範囲の末尾に
          //    置いたカーソルがピルの**左**に描かれ、→ を押しても動いていないように見える
          side: -1,
          key: `task-${String(found.from)}-${found.key}-${found.value}-${vocabLoaded ? String(vocabVersion) : 'loading'}`,
          ignoreSelection: true,
        }))
      }
      return DecorationSet.create(state.doc, decorations)
    },
  },
})

export const taskFields = [$prose(() => fieldsPlugin)]

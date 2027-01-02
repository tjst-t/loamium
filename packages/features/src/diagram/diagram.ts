import { $prose } from '@milkdown/kit/utils'
import { Plugin, PluginKey, TextSelection, type EditorState } from '@milkdown/kit/prose/state'
import { Decoration, DecorationSet, type EditorView } from '@milkdown/kit/prose/view'
import { attachActions } from '@loamium/ui/src/editor/block-actions'
import { copyAsImage, paperColor } from '@loamium/ui/src/editor/copy-image'
import { copyText } from '@loamium/ui/src/editor/clipboard'
import { onThemeChange, shownTheme } from '@loamium/ui/src/theme'

/**
 * Mermaid 図 (task #14)。
 *
 * ` ```mermaid ` のコードフェンスを図として描く。**フェンスはそのまま残す** —
 * 図は表示であって、ファイルに書かれるのはいつも Mermaid のテキスト (不変条件 1)。
 *
 * ⚠️ Mermaid は重い (bundle で数百 KB)。**図があるノートを開いたときだけ**動的に読み込む。
 */
type MermaidApi = {
  initialize: (config: Record<string, unknown>) => void
  render: (id: string, code: string) => Promise<{ svg: string }>
}

let mermaid: MermaidApi | null = null
let loading: Promise<MermaidApi> | null = null

export async function loadMermaid(): Promise<MermaidApi> {
  if (mermaid !== null) return mermaid
  loading ??= import('mermaid').then((module) => {
    const api = (module.default ?? module) as unknown as MermaidApi
    colorize(api)
    mermaid = api
    return api
  })
  return loading
}

/** 画面の配色に寄せる (外から持ってきたテーマは浮く)。色は図に焼き込まれるので、明るさが替わったら渡し直す */
function colorize(api: MermaidApi): void {
  api.initialize({
    startOnLoad: false,
    theme: 'base',
    fontFamily: getComputedStyle(document.body).getPropertyValue('--sans') || 'sans-serif',
    themeVariables: {
      primaryColor: readVar('--panel', '#f4f5f7'),
      primaryTextColor: readVar('--ink', '#14171a'),
      primaryBorderColor: readVar('--rule-strong', '#c5cad0'),
      lineColor: readVar('--ink-3', '#848b94'),
      secondaryColor: readVar('--hover', '#ececf1'),
      tertiaryColor: readVar('--paper', '#ffffff'),
    },
  })
}

function readVar(name: string, fallback: string): string {
  const value = getComputedStyle(document.body).getPropertyValue(name).trim()
  return value === '' ? fallback : value
}

/** 図の元の文。明るさが替わったとき、出ている図を描き直すのに使う */
const codes = new WeakMap<Element, string>()
onThemeChange(() => {
  if (mermaid !== null) colorize(mermaid)
  for (const box of document.querySelectorAll<HTMLElement>('.diagram')) {
    const code = codes.get(box)
    if (code !== undefined && !draw(box, code)) void render(code).then(() => { draw(box, code) })
  }
})

/** 同じ図でも、明るさごとに別の絵になる */
const keyOf = (code: string): string => `${shownTheme()}\n${code}`

/** 描いた SVG。同じ図を何度も描き直さない */
const cache = new Map<string, string>()
const failed = new Map<string, string>()
/** 描画中のもの。打鍵のたびに同じ図を何本も描き始めないようにする */
const pending = new Map<string, Promise<void>>()
let counter = 0

/**
 * ⚠️ **編集の入口が要る。** フェンスは畳んであるので、図から入れないと直す手段が無くなる。
 * ただし**押しただけで編集に入れない** — ホバー/タップで操作バーを出す。
 */
function diagramFor(view: EditorView, code: string, editPos: number): HTMLElement {
  const box = emptyBox()
  attachActions(box, [
    {
      label: '編集',
      run: () => {
        view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(editPos))))
        view.focus()
        return false
      },
    },
    { label: '画像をコピー', run: async () => copyAsImage(box, paperColor()) },
    { label: 'テキストをコピー', run: async () => copyText(code) },
  ])

  // ⚠️ 描画中にエディタが畳まれることがある (ノート切り替え・アンマウント)。
  //    破棄済みの view に dispatch すると Milkdown の ctx が無く例外になる
  if (!draw(box, code)) void render(code).then(() => { if (!view.isDestroyed) view.dispatch(view.state.tr) })
  return box
}

/** 読むだけの図 (埋め込んだノートの中) */
export function readOnlyDiagram(code: string): HTMLElement {
  const box = emptyBox()
  if (!draw(box, code)) void render(code).then(() => { draw(box, code) })
  return box
}

function emptyBox(): HTMLElement {
  const box = document.createElement('div')
  box.className = 'diagram'
  box.contentEditable = 'false'
  return box
}

/** いま出せるものを入れる。まだ描けていなければ false */
function draw(box: HTMLElement, code: string): boolean {
  codes.set(box, code)
  box.classList.remove('is-loading')
  const svg = cache.get(keyOf(code))
  if (svg !== undefined) {
    box.innerHTML = svg
    return true
  }
  const error = failed.get(keyOf(code))
  if (error !== undefined) {
    box.classList.add('is-broken')
    box.textContent = error
    return true
  }

  box.classList.add('is-loading')
  box.textContent = '図を描いています…'
  return false
}

/** 図を描いて `cache` か `failed` に入れる。同じ図は 1 回だけ描く */
async function render(code: string): Promise<void> {
  const key = keyOf(code)
  const job = pending.get(key) ?? loadMermaid()
    .then(async (api) => api.render(`loamium-diagram-${String(counter++)}`, code))
    .then((result) => { cache.set(key, result.svg) })
    .catch((cause: unknown) => { failed.set(key, cause instanceof Error ? cause.message : '図を描けません') })
    .finally(() => { pending.delete(key) })
  pending.set(key, job)
  return job
}

/** テスト用: 描画結果を差し込む */
export function primeDiagram(code: string, svg: string): void {
  cache.set(keyOf(code), svg)
}

/** そのノードが Mermaid のフェンスか */
export function isMermaidFence(node: { type: { spec: { code?: boolean } }; attrs: Record<string, unknown> }): boolean {
  return node.type.spec.code === true && String(node.attrs['language'] ?? '').toLowerCase() === 'mermaid'
}

const diagramPlugin = new Plugin({
  key: new PluginKey('loamium-diagram'),
  props: {
    decorations(state: EditorState) {
      const { from: selFrom, to: selTo } = state.selection
      const decorations: Decoration[] = []
      state.doc.descendants((node, pos) => {
        if (!isMermaidFence(node)) return true
        const to = pos + node.nodeSize
        const code = node.textContent.trim()
        if (code === '') return false
        // 中にカーソルがあるときは、フェンスの中身を書き換えている最中
        const editing = selFrom > pos && selTo < to
        decorations.push(Decoration.node(pos, to, {
          class: `mermaid-source ${editing ? 'is-editing' : 'is-rendered'}`,
        }))
        // 図は常に添える (書きながら結果が見える)。
        // キャレットはフェンスの**末尾**に入れる (続きを書き足す場所)。
        // ⚠️ **key には図の中身と描画状態の両方を入れる** (実機で 2 回踏んだ):
        //    中身が無い → 書き換えても key が同じで DOM が再利用され、新しい図が描かれない
        //    状態が無い → 描き終わっても key が同じで「描いています…」のまま止まる
        const phase = cache.has(keyOf(code)) ? 'ready' : failed.has(keyOf(code)) ? 'broken' : 'loading'
        decorations.push(Decoration.widget(to, (view) => diagramFor(view, code, to - 1), {
          side: 1,
          key: `diagram-${String(pos)}-${phase}-${code}`,
          ignoreSelection: true,
        }))
        return false
      })
      return DecorationSet.create(state.doc, decorations)
    },

  },
})

export const diagram = [$prose(() => diagramPlugin)]

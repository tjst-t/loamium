/**
 * 段落の中の改行 (task #89)。打つ → Markdown → 開き直す、までを Editor.tsx と同じ構成で通す。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Editor, editorViewCtx, parserCtx, rootCtx, serializerCtx } from '@milkdown/kit/core'
import { history } from '@milkdown/kit/plugin/history'
import { commonmark } from '@milkdown/kit/preset/commonmark'
import { gfm } from '@milkdown/kit/preset/gfm'
import { DOMParser } from '@milkdown/kit/prose/model'
import { undo } from '@milkdown/kit/prose/history'
import { TextSelection } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import { normalizeForSave } from '@loamium/shared'
import { slashSuggest } from '@loamium/features/slash/slash'
import { tagSuggest } from '@loamium/features/tags/tag'
import { editorPlugins, uiFeatures } from '../../features'
import { exitNodeKeymap } from '../exit-node'
import { lineBreaks } from '../line-break'
import { applyLoamiumStringifyOptions } from '../markdown-config'
import { replaceDoc } from '../replace-doc'
import { tightListItem } from '../tight-list'

let editor: Editor
let view: EditorView
let host: HTMLElement

beforeAll(async () => {
  host = document.createElement('div')
  document.body.append(host)
  editor = await Editor.make()
    .config((ctx) => { ctx.set(rootCtx, host); applyLoamiumStringifyOptions(ctx) })
    .use(editorPlugins(uiFeatures, 'before-preset'))
    .use(commonmark).use(gfm).use(tightListItem).use(lineBreaks).use(history).use(exitNodeKeymap)
    .use(editorPlugins(uiFeatures, 'after-preset'))
    .create()
  editor.action((ctx) => { view = ctx.get(editorViewCtx) })
  // jsdom は座標を持たない
  view.setProps({ handleScrollToSelection: () => true })
})
afterAll(async () => { await editor.destroy(); host.remove() })

const parse = (markdown: string): typeof view.state.doc => editor.action((ctx) => ctx.get(parserCtx)(markdown))
const raw = (): string => editor.action((ctx) => ctx.get(serializerCtx)(view.state.doc))
const save = (): string => normalizeForSave(raw())

/** `|` をカーソルの場所として読み込む */
function load(markdown: string): void {
  const doc = parse(markdown)
  view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, doc.content))
  let at = -1
  view.state.doc.descendants((node, pos) => { if (node.isText && node.text?.includes('|') === true) at = pos + node.text.indexOf('|') })
  if (at < 0) throw new Error('カーソルの印がありません')
  const tr = view.state.tr.delete(at, at + 1)
  view.dispatch(tr.setSelection(TextSelection.create(tr.doc, at)))
}

function press(key: string, init: KeyboardEventInit = {}): boolean {
  const event = new KeyboardEvent('keydown', { key, ...init })
  return view.someProp('handleKeyDown', (handle) => handle(view, event)) === true
}

/** 打つ。`⏎` は Enter */
function type(text: string): void {
  for (const char of text) {
    if (char === '⏎') { press('Enter'); continue }
    const { from, to } = view.state.selection
    const insert = (): typeof view.state.tr => view.state.tr.insertText(char, from, to)
    if (view.someProp('handleTextInput', (handle) => handle(view, from, to, char, insert)) !== true) view.dispatch(insert())
  }
}

/** ブロックの並びを短く書く。改行は `⏎`、カーソルは `|` */
function shape(): string {
  const out: string[] = []
  const caret = view.state.selection.from
  view.state.doc.descendants((node, pos, parent) => {
    if (!node.isTextblock) return true
    let text = ''
    node.forEach((child, offset) => {
      const at = pos + 1 + offset
      const shown = child.type.name === 'hardbreak' ? '⏎' : child.text ?? '￼'
      text += caret >= at && caret < at + child.nodeSize ? `${shown.slice(0, caret - at)}|${shown.slice(caret - at)}` : shown
    })
    if (caret === pos + 1 + node.content.size) text += '|'
    out.push(`${parent?.type.name === 'doc' ? '' : `${parent?.type.name ?? ''}>`}${node.type.name}:${text}`)
    return false
  })
  return out.join(' / ')
}

/** 保存したものを開き直しても、同じものになる */
function expectSaved(markdown: string): void {
  expect(save()).toBe(markdown)
  const { doc } = view.state
  const again = parse(markdown)
  expect(normalizeForSave(editor.action((ctx) => ctx.get(serializerCtx)(again)))).toBe(markdown)
  expect(again.textContent).toBe(doc.textContent)
}

describe('Enter', () => {
  it('1 回で段落の中の改行、2 回で段落を分ける', () => {
    load('あ|')
    type('⏎')
    expect(shape()).toBe('paragraph:あ⏎|')
    expect(save()).toBe('あ\n')
    type('い')
    expectSaved('あ\nい\n')
    type('⏎⏎')
    expect(shape()).toBe('paragraph:あ⏎い / paragraph:|')
    type('う⏎え')
    expectSaved('あ\nい\n\nう\nえ\n')
  })

  it('改行の前でも後ろでも、段落の途中でも分ける。余分な改行は残さない', () => {
    for (const text of ['あ|\nい', 'あ\n|い']) {
      load(text)
      type('⏎')
      expect(shape()).toBe('paragraph:あ / paragraph:|い')
    }
    load('あ|い')
    type('⏎')
    expect(shape()).toBe('paragraph:あ⏎|い')
    load('あ|い')
    type('⏎⏎')
    expectSaved('あ\n\nい\n')
  })

  it('空白だけの行も改行の隣と数え、空白を残さない', () => {
    load('a|')
    type(' ⏎ ')
    expect(save()).toBe('a\n')
    type('b')
    expect(save()).toBe('a\nb\n')
    load('a|')
    type('⏎  ⏎b')
    expectSaved('a\n\nb\n')
  })

  it('選んだ所は消してから改行する', () => {
    load('あい|う')
    const { from } = view.state.selection
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from - 1, from)))
    type('⏎')
    expect(shape()).toBe('paragraph:あ⏎|う')
  })

  it('段落の頭と空の段落では、今までどおり段落を足す', () => {
    load('|あ')
    type('⏎')
    expect(shape()).toBe('paragraph: / paragraph:|あ')
    load('あ|')
    type('⏎⏎⏎')
    expect(shape()).toBe('paragraph:あ / paragraph: / paragraph:|')
  })

  it('リスト・見出しは今までどおり', () => {
    load('- あ|')
    type('⏎')
    expect(shape()).toBe('list_item>paragraph:あ / list_item>paragraph:|')
    type('⏎')
    expect(shape()).toBe('list_item>paragraph:あ / paragraph:|')
    load('# あ|')
    type('⏎')
    expect(shape()).toBe('heading:あ / paragraph:|')
  })

  it('引用と callout の中でも同じ。空の段落で抜ける', () => {
    load('> あ|')
    type('⏎い⏎⏎う')
    expectSaved('> あ\n> い\n>\n> う\n')
    type('⏎⏎⏎')
    expect(shape()).toBe('blockquote>paragraph:あ⏎い / blockquote>paragraph:う / paragraph:|')
    load('> [!note] 題|')
    type('⏎中身')
    expectSaved('> [!note] 題\n> 中身\n')
  })

  it('変換の確定では改行しない', () => {
    load('あ|')
    // ProseMirror は変換中の keydown を handleKeyDown まで渡さない。渡っても候補の確定に使わない
    const event = new KeyboardEvent('keydown', { key: 'Enter', isComposing: true })
    view.dom.dispatchEvent(new CompositionEvent('compositionstart'))
    view.dom.dispatchEvent(event)
    view.dom.dispatchEvent(new CompositionEvent('compositionend'))
    expect(shape()).toBe('paragraph:あ|')
  })
})

describe('Shift+Enter・Backspace・Delete・取り消し', () => {
  it('Shift+Enter も同じ形で保存し、リストの項目の中でも改行できる', () => {
    load('あ|')
    press('Enter', { shiftKey: true })
    type('い')
    expectSaved('あ\nい\n')
    load('- あ|')
    press('Enter', { shiftKey: true })
    type('い')
    expectSaved('- あ\n  い\n')
  })

  it('改行の所で消すと行がつながる', () => {
    load('あ\n|い')
    expect(press('Backspace')).toBe(true)
    expect(shape()).toBe('paragraph:あ|い')
    load('あ|\nい')
    expect(press('Delete')).toBe(true)
    expect(shape()).toBe('paragraph:あ|い')
  })

  it('取り消し 1 回で 1 手戻る', () => {
    load('あ|')
    type('い⏎')
    type('⏎')
    undo(view.state, view.dispatch)
    expect(shape()).toBe('paragraph:あい⏎|')
    undo(view.state, view.dispatch)
    expect(shape()).toBe('paragraph:あい|')
  })
})

describe('書式', () => {
  it('太字の途中で改行しても、太字のまま続く', () => {
    load('**あ|い**')
    type('⏎')
    expectSaved('**あ\nい**\n')
    type('⏎')
    expectSaved('**あ**\n\n**い**\n')
  })

  it('太字の終わりで改行すると、次の行も太字で打てる', () => {
    load('あ|')
    view.dispatch(view.state.tr.addStoredMark(view.state.schema.marks['strong']!.create()))
    type('い⏎う')
    expectSaved('あ**い**\n**う**\n')
    type('⏎⏎え')
    expectSaved('あ**い**\n**う**\n\n**え**\n')
  })

  it('コードの途中で改行しても、記号が余らない', () => {
    load('`a|b`')
    type('⏎')
    expectSaved('`a`\n`b`\n')
  })
})

describe('改行のあとの行頭で打つ記法', () => {
  it.each([
    ['- い', 'あ\n\n- い\n'],
    ['1. い', 'あ\n\n1. い\n'],
    ['- [ ] い', 'あ\n\n- [ ] い\n'],
    ['# い', 'あ\n\n# い\n'],
    ['### い', 'あ\n\n### い\n'],
    ['> い', 'あ\n\n> い\n'],
    ['```js⏎い', 'あ\n\n```js\nい\n```\n'],
    ['``` い', 'あ\n\n```\nい\n```\n'],
    ['---', 'あ\n\n---\n'],
    ['> [!note] い⏎う', 'あ\n\n> [!note] い\n> う\n'],
  ])('%s', (typed, saved) => {
    load('あ|')
    type(`⏎${typed}`)
    expectSaved(saved)
  })

  it('変えるのはその行だけ。取り消し 1 回で打った文字に戻る', () => {
    load('あ\n|い\nう')
    type('- ')
    expect(shape()).toBe('paragraph:あ / list_item>paragraph:|い / paragraph:う')
    load('|い\nう')
    type('# ')
    expect(shape()).toBe('heading:|い / paragraph:う')
    load('あ\n|い')
    type('#')
    type(' ')
    undo(view.state, view.dispatch)
    expect(view.state.doc.childCount).toBe(1)
  })

  it('段落の頭の ``` も今までどおり', () => {
    load('あ|')
    type('⏎⏎```js⏎い')
    expectSaved('あ\n\n```js\nい\n```\n')
  })

  it('項目の 2 行目の `[ ] ` は、項目をチェックボックスにしない', () => {
    load('- あ\n  |')
    type('[ ] い')
    expect(shape()).toBe('list_item>paragraph:あ⏎[ ] い|')
    expect(save()).not.toMatch(/^- \[ \]/)
  })

  it('候補が出て、選んだブロックはその行だけに効く', () => {
    load('あ|')
    type('⏎/')
    expect(slashSuggest.activeState(view.state)?.items.length).toBeGreaterThan(0)
    type('見出し⏎い')
    expectSaved('あ\n\n# い\n')
    load('あ|')
    type('⏎#')
    expect(tagSuggest.activeState(view.state)).not.toBeNull()
    type('#')
    expect(tagSuggest.activeState(view.state)).toBeNull()
  })

  it('見出しやリストのキーも、その行だけに効く', () => {
    load('あ\nい|\nう')
    press('1', { ctrlKey: true, altKey: true })
    expectSaved('あ\n\n# い\n\nう\n')
    load('あ\nい|\nう')
    press('8', { ctrlKey: true, shiftKey: true, keyCode: 56 })
    expectSaved('あ\n\n- い\n\nう\n')
  })
})

describe('書いてあった形', () => {
  it.each(['あ\nい\n', 'あ  \nい\n', 'あ\\\nい\n', '> あ\\\n> い\n> う\n', '- あ\n  い  \n  う\n', '**あ\nい**\n', '[あ\nい](u)\n'])('%j はそのまま', (markdown) => {
    const doc = parse(markdown)
    const written = editor.action((ctx) => ctx.get(serializerCtx)(doc))
    expect(written).toBe(markdown)
    expect(normalizeForSave(written)).toBe(markdown)
  })

  it('ただの改行も画面では改行になる', () => {
    load('あ\nい|')
    expect(view.dom.querySelector('p br[data-is-inline="true"]')).not.toBeNull()
  })

  it('表のセルに改行を含む HTML を貼っても、表が壊れない', () => {
    load('あ|')
    const html = document.createElement('div')
    html.innerHTML = '<table><tr><th>a</th></tr><tr><td>b<br>c</td></tr></table>'
    view.dispatch(view.state.tr.replaceSelection(DOMParser.fromSchema(view.state.schema).parseSlice(html)))
    expect(save()).toMatch(/\| b c \|\n/)
  })
})

describe('外からの変更', () => {
  it('Enter を押したばかりの行は残り、続けて打てる', () => {
    load('あ|\n\nい')
    type('⏎')
    const same = replaceDoc(view.state, parse('あ\n\nい\n'), true)
    expect(same).toBeNull()
    view.dispatch(replaceDoc(view.state, parse('前\n\nあ\n\nい2\n'), true) ?? view.state.tr)
    type('う')
    expectSaved('前\n\nあ\nう\n\nい2\n')

    load('あ|')
    type('⏎')
    view.dispatch(replaceDoc(view.state, parse('新あ\n'), true) ?? view.state.tr)
    expect(shape()).toBe('paragraph:新あ⏎|')
  })
})

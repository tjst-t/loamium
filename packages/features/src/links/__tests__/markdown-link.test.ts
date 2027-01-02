/** 標準 Markdown のリンク (task #57) を Milkdown 実体に対して検証する */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Editor, editorViewCtx, parserCtx, rootCtx, serializerCtx } from '@milkdown/kit/core'
import { commonmark } from '@milkdown/kit/preset/commonmark'
import { gfm } from '@milkdown/kit/preset/gfm'
import { TextSelection } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import { normalizeForSave } from '@loamium/shared'
import { applyLoamiumStringifyOptions } from '@loamium/ui/src/editor/markdown-config'
import { resetEditorEnv, setEditorEnv } from '@loamium/ui/src/editor/editor-env'
import { markdownLink } from '../markdown-link'
import { wikilink } from '../wikilink'

let editor: Editor
let view: EditorView
let host: HTMLElement
const open = vi.fn()
const create = vi.fn()
const openWindow = vi.fn()

beforeAll(async () => {
  host = document.createElement('div')
  document.body.append(host)
  editor = await Editor.make()
    .config((ctx) => { ctx.set(rootCtx, host); applyLoamiumStringifyOptions(ctx) })
    .use(wikilink).use(markdownLink.flat()).use(commonmark).use(gfm)
    .create()
  editor.action((ctx) => { view = ctx.get(editorViewCtx) })
})
afterAll(async () => { await editor.destroy(); host.remove(); resetEditorEnv() })

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('open', openWindow)
  setEditorEnv({
    notes: ['仕事/計画.md', '仕事/メモ.md'], tags: [], currentPath: '仕事/メモ.md', open, create, openTag: () => {},
  })
})
afterEach(() => { vi.unstubAllGlobals() })

function load(markdown: string): void {
  editor.action((ctx) => {
    const { doc } = view.state
    view.dispatch(view.state.tr.replaceWith(0, doc.content.size, ctx.get(parserCtx)(markdown).content))
  })
}
const save = (): string => {
  let out = ''
  editor.action((ctx) => { out = normalizeForSave(ctx.get(serializerCtx)(view.state.doc)) })
  return out
}
/** 押す。ブラウザの動きが止められたかを返す */
function click(selector: string): boolean {
  const el = view.dom.querySelector(selector)
  if (el === null) throw new Error(`${selector} が無い`)
  const event = new MouseEvent('click', { bubbles: true, cancelable: true })
  el.dispatchEvent(event)
  return event.defaultPrevented
}
function type(text: string): void {
  for (const char of text) {
    const { from, to } = view.state.selection
    const insert = (): typeof view.state.tr => view.state.tr.insertText(char, from, to)
    if (view.someProp('handleTextInput', (handle) => handle(view, from, to, char, insert)) !== true) view.dispatch(insert())
  }
}

describe('打った URL の保存 (task #78)', () => {
  it.each([
    ['http://localhost:5290/?path=a_b.md', '<http://localhost:5290/?path=a_b.md>'],
    ['見て http://nas/x です', '見て <http://nas/x> です'],
    ['R&D は root@nas へ', 'R&D は root@nas へ'],
  ])('%s', (typed, saved) => {
    load('')
    type(typed)
    expect(save().trim()).toBe(saved)
    load(save())
    expect(save().trim()).toBe(saved)
  })
})

describe('開く', () => {
  it('外部のリンクは別タブで開く', () => {
    load('[外部](https://example.com/)\n')
    expect(click('.md-link')).toBe(true)
    expect(openWindow).toHaveBeenCalledWith('https://example.com/', '_blank', 'noopener,noreferrer')
  })

  it('相対パスはノートとして開く', () => {
    load('[次](計画.md)\n')
    click('.md-link')
    expect(open).toHaveBeenCalledWith('仕事/計画.md')
    expect(openWindow).not.toHaveBeenCalled()
  })

  it('まだ無いノートは、書いてある場所に作る', () => {
    load('[無い](../無い.md)\n')
    expect(view.dom.querySelector('.md-link.is-broken')).not.toBeNull()
    click('.md-link')
    expect(create).toHaveBeenCalledWith('/無い.md')
  })

  it('javascript: は開かず、ブラウザにも渡さない', () => {
    load('[罠](javascript:alert(1))\n')
    expect(click('a')).toBe(true)
    expect(click('.md-link')).toBe(true)
    expect([open, create, openWindow].every((fn) => fn.mock.calls.length === 0)).toBe(true)
  })

  it('画像のリンクも開く', () => {
    load('[![図](a.png)](https://example.com/)\n')
    click('a img')
    expect(openWindow).toHaveBeenCalledOnce()
  })

  it('なぞって選んだときは開かない', () => {
    load('[外部のリンク](https://example.com/)\n')
    const text = view.dom.querySelector('.md-link')?.firstChild
    if (text === null || text === undefined) throw new Error('文字が無い')
    document.getSelection()?.setBaseAndExtent(text, 0, text, 2)
    click('.md-link')
    document.getSelection()?.removeAllRanges()
    expect(openWindow).not.toHaveBeenCalled()
  })

  it('コードの中の URL はリンクにしない', () => {
    load('`https://example.com/`\n\n```\nhttps://example.com/\n```\n')
    expect(view.dom.querySelector('.md-link')).toBeNull()
  })
})

describe('書く', () => {
  it('打った URL は、その場で開ける', () => {
    load('')
    type('見て https://example.com/a です')
    click('.md-link')
    expect(openWindow).toHaveBeenCalledWith('https://example.com/a', '_blank', 'noopener,noreferrer')
  })

  it('[名前](行き先) と打つとリンクになり、続きの文字には付かない', () => {
    load('')
    type('前 [外部](https://example.com/) 後')
    expect(view.dom.querySelector('a')?.textContent).toBe('外部')
    expect(save()).toBe('前 [外部](https://example.com/) 後\n')
  })

  it('開けない行き先・画像はリンクにしない', () => {
    load('')
    type('[罠](javascript:x) ![図](https://example.com/a.png)')
    expect(view.dom.querySelector('a')).toBeNull()
  })

  it('リンクの文字を書き換えても行き先は残る', () => {
    load('[外部](https://example.com/)\n')
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 2)))
    type('の')
    expect(save()).toBe('[外の部](https://example.com/)\n')
  })
})

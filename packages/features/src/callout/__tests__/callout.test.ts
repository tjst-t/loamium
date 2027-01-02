/**
 * callout とハイライト (task #13)。
 *
 * **スキーマも serializer も触らない**ことが要。判定は「保存した Markdown が動かないこと」と
 * 「decoration が付くこと」の両方で行う。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { Editor, rootCtx, parserCtx, serializerCtx, editorViewCtx } from '@milkdown/kit/core'
import { commonmark } from '@milkdown/kit/preset/commonmark'
import { gfm } from '@milkdown/kit/preset/gfm'
import { TextSelection } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import { normalizeForSave } from '@loamium/shared'
import { applyLoamiumStringifyOptions } from '@loamium/ui/src/editor/markdown-config'
import { callout, toggleCallout } from '../callout'
import { parseCalloutHead } from '../head'

let editor: Editor
let view: EditorView
let host: HTMLElement

beforeAll(async () => {
  host = document.createElement('div')
  document.body.appendChild(host)
  editor = await Editor.make()
    .config((ctx) => { ctx.set(rootCtx, host); applyLoamiumStringifyOptions(ctx) })
    .use(commonmark).use(gfm).use(callout)
    .create()
  editor.action((ctx) => { view = ctx.get(editorViewCtx) })
})
afterAll(async () => { await editor?.destroy(); host?.remove() })

function load(markdown: string): void {
  editor.action((ctx) => {
    const doc = ctx.get(parserCtx)(markdown)
    if (!doc) throw new Error('parse failed')
    view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, doc.content))
  })
}

const save = (): string => {
  let out = ''
  editor.action((ctx) => { out = normalizeForSave(ctx.get(serializerCtx)(view.state.doc)) })
  return out
}

interface DecoLike { from: number; to: number; type: { attrs?: Record<string, string> } }
function classes(): string[] {
  const out: string[] = []
  for (const plugin of view.state.plugins) {
    const set = plugin.props.decorations?.call(plugin, view.state) as { find?: () => DecoLike[] } | undefined
    if (set?.find === undefined) continue
    for (const deco of set.find()) {
      const cls = deco.type.attrs?.['class']
      if (cls !== undefined) out.push(cls)
    }
  }
  return out
}

describe('見出し行の解析', () => {
  it('種別とタイトルを取り出す', () => {
    expect(parseCalloutHead('[!note] メモ')).toMatchObject({ type: 'note', title: 'メモ' })
    expect(parseCalloutHead('[!WARNING]')).toMatchObject({ type: 'warning', title: '' })
  })

  it('知らない種別は note の見た目で、書かれた名前を出す', () => {
    expect(parseCalloutHead('[!question]')).toMatchObject({ type: 'note', label: 'Question', title: '' })
    expect(parseCalloutHead('[!決定事項] 題')).toMatchObject({ type: 'note', label: '決定事項', title: '題' })
    expect(parseCalloutHead('[!constructor]')).toMatchObject({ type: 'note', label: 'Constructor' })
  })

  it('よく使われる別名は近い見た目に寄せる', () => {
    expect(parseCalloutHead('[!caution]')).toMatchObject({ type: 'warning', label: 'Caution' })
    expect(parseCalloutHead('[!IMPORTANT]')).toMatchObject({ type: 'tip' })
  })

  it('畳む記号は題に残さない', () => {
    expect(parseCalloutHead('[!note]- 題')).toMatchObject({ fold: '-', title: '題', markerLength: 9 })
    expect(parseCalloutHead('[!note]+')).toMatchObject({ fold: '+', title: '', markerLength: 8 })
    expect(parseCalloutHead('[!note] - 題')).toMatchObject({ fold: '', title: '- 題' })
  })

  it('callout でないもの', () => {
    for (const line of ['ふつうの引用', '[!]', '[! note]', '[note]', '前 [!note]']) expect(parseCalloutHead(line)).toBeNull()
  })
})

describe('callout', () => {
  it('引用に種別の印を付ける', () => {
    load('> [!warning] 気をつける\n> 本文\n')
    expect(classes()).toContain('callout callout-warning')
  })

  it('題が無ければ、種別の名前を段落に付ける (CSS がそこから読む)', () => {
    load('> [!question]\n> 本文\n')
    expect(host.querySelector('.callout > p')?.getAttribute('data-untitled')).toBe('Question')
  })

  it('記法は普段隠し、カーソルが触れている間だけ出す', () => {
    load('> [!note] 題\n')
    const cursor = (offset: number): void => { view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 2 + offset))) }
    cursor('[!note] 題'.length)
    expect(classes()).toContain('callout-marker')
    cursor('[!note] '.length)
    expect(classes()).toContain('callout-marker is-touched')
  })

  it('ふつうの引用には付けない', () => {
    load('> ただの引用\n')
    expect(classes().some((cls) => cls.startsWith('callout'))).toBe(false)
  })

  it('保存しても Markdown は動かない', () => {
    const body = '> [!tip] ヒント\n> 中身\n'
    load(body)
    expect(save()).toBe(body)
  })
})

describe('callout の折りたたみ', () => {
  const box = (): HTMLElement => {
    const found = host.querySelector<HTMLElement>('.callout')
    if (found === null) throw new Error('callout が無い')
    return found
  }
  const folded = (): boolean => box().dataset['folded'] === 'true'
  const button = (): HTMLElement | null => host.querySelector('.callout-fold-toggle')
  const press = (): void => { button()?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })) }
  const cursorTo = (text: string): void => {
    let at = -1
    view.state.doc.descendants((node, pos) => { if (node.isText && node.text?.includes(text) === true) at = pos + node.text.indexOf(text) })
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at + 1)))
  }
  const BODY = '> [!note]- 題\n> 続き\n>\n> 次の段落\n\n外\n'

  it('`-` は畳んで出て、押すと開け閉めできる。ファイルは変わらない', () => {
    load(BODY)
    expect(folded()).toBe(true)
    expect(host.querySelector('.callout-title')?.textContent).toBe('題')
    expect(host.querySelector('.callout-rest')?.textContent).toBe('続き')
    press()
    expect([folded(), button()?.getAttribute('aria-expanded')]).toEqual([false, 'true'])
    press()
    expect(folded()).toBe(true)
    expect(save()).toBe(BODY)
  })

  it('`+` は開いて出る。記号が無いもの・中身が無いものにはつまみを出さない', () => {
    load('> [!note]+ 題\n> 続き\n')
    expect(folded()).toBe(false)
    press()
    expect(folded()).toBe(true)
    load('> [!note] 題\n> 続き\n')
    expect(button()).toBeNull()
    load('> [!note]- 題だけ\n')
    expect([button(), folded()]).toEqual([null, false])
  })

  it('前を編集して位置がずれても、開けた状態は付いていく', () => {
    load(`前\n\n${BODY}`)
    press()
    view.dispatch(view.state.tr.insertText('手', 1))
    expect(folded()).toBe(false)
  })

  it('カーソルが中へ入ったら開き、中にいるまま畳むと題の終わりへ戻る', () => {
    load(BODY)
    cursorTo('次の段落')
    expect(folded()).toBe(false)
    expect(toggleCallout(view.state, view.dispatch)).toBe(true)
    expect(folded()).toBe(true)
    expect(view.state.selection.$from.parent.textBetween(0, view.state.selection.$from.parentOffset)).toBe('[!note]- 題')
    cursorTo('外')
    expect(toggleCallout(view.state, view.dispatch)).toBe(false)
  })

  it('太字のある題も、改行の手前までが題', () => {
    load('> [!tip] **大事** な題\n> 本文\n')
    expect([...host.querySelectorAll('.callout-title')].map((x) => x.textContent).join('')).toBe('大事 な題')
  })
})

describe('ハイライト', () => {
  it('==…== に印を付ける', () => {
    load('これは ==大事== です\n')
    expect(classes()).toContain('highlight')
  })

  it('普段は == を隠し、カーソルが触れたら出す', () => {
    load('これは ==大事== です\n')
    expect(classes().filter((cls) => cls === 'highlight-syntax')).toHaveLength(2)
    // ハイライトの中へカーソルを移す
    view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(8))))
    expect(classes().filter((cls) => cls === 'highlight-syntax')).toHaveLength(0)
  })

  it('コードの中は対象外', () => {
    load('`==コード==`\n')
    expect(classes()).not.toContain('highlight')
  })

  it('保存しても Markdown は動かない (行頭でも backslash が付かない)', () => {
    const body = '==強調==\n\nこれは ==大事== です\n'
    load(body)
    expect(save()).toBe(body)
  })
})

/**
 * 貼り付け・コピー (task #73) と、エディタで作ったリストの書き方 (task #74)。
 * 本番と同じ並びのプラグインで Editor ごと動かす。
 */
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { $prose } from '@milkdown/kit/utils'
import { Plugin, TextSelection } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import { normalizeForSave, splitFrontmatter } from '@loamium/shared'
import { Editor } from '../Editor'
import { createMilkdownTransform } from '../milkdown-transform'
import { drafts } from '../../drafts'
import { editorPlugins, uiFeatures } from '../../features'

const GUIDES = resolve(__dirname, '../../../../server/src/samples/機能ガイド')
const before = editorPlugins(uiFeatures, 'before-preset')
let host: HTMLDivElement
let root: Root
let view: EditorView
let disk: string
const noop = (): void => {}

async function open(body: string): Promise<void> {
  disk = body
  drafts.open('a.md', body)
  const after = [...editorPlugins(uiFeatures, 'after-preset'), $prose(() => new Plugin({ view: (v) => { view = v; return {} } }))]
  await act(async () => {
    root.render(<Editor path="a.md" notes={[]} tags={[]} beforePreset={before} afterPreset={after}
      onOpenLink={noop} onCreateLink={noop} onOpenTag={noop} onDiscard={noop} />)
  })
  await act(async () => { await vi.waitFor(() => { expect(host.querySelector('.ProseMirror')).not.toBeNull() }) })
  await act(async () => { await new Promise((r) => { setTimeout(r, 20) }) })
}

function dataOf(types: Record<string, string>): DataTransfer {
  return { files: [], items: [], types: Object.keys(types), getData: (type: string) => types[type] ?? '' } as unknown as DataTransfer
}
function paste(types: Record<string, string>): void {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: dataOf(types) })
  view.dom.dispatchEvent(event)
}
const press = (type: 'keydown' | 'keyup', init: KeyboardEventInit): void => {
  view.dom.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init }))
}
/** 1 文字ずつ打つ (入力ルールを通す) */
function type(text: string): void {
  for (const ch of text) {
    const { from, to } = view.state.selection
    if (view.someProp('handleTextInput', (f) => f(view, from, to, ch, () => view.state.tr.insertText(ch))) !== true) {
      view.dispatch(view.state.tr.insertText(ch))
    }
  }
}
async function saved(): Promise<string> {
  await act(async () => { await drafts.flush('a.md') })
  return disk
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (!url.includes('a.md')) return new Response('{}', { status: 404 })
    if (init?.method === 'POST') { disk = String(init.body); return new Response('{}') }
    return new Response(disk)
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => { root.unmount() })
  drafts.forget('a.md')
  host.remove()
  vi.unstubAllGlobals()
})

describe('Markdown の貼り付け', () => {
  it.each([
    '- a\n  - b\n- [ ] c\n- [x] d\n',
    '| a | b |\n| - | - |\n| 1 | 2 |\n',
    '## 見出し\n\n本文 **太字** と `code` と [[リンク]] #tag\n',
    '```js\nconst a = 1\n```\n',
    '> [!tip] 題\n> 中身\n',
  ])('記法として入る: %j', async (markdown) => {
    await open('')
    paste({ 'text/plain': markdown })
    expect(await saved()).toBe(markdown)
  })

  it.each(readdirSync(GUIDES).filter((f) => f.endsWith('.md')))('ガイドをまるごと貼っても、保存したときと同じになる: %s', async (file) => {
    const { body } = splitFrontmatter(readFileSync(resolve(GUIDES, file), 'utf8'))
    const transform = await createMilkdownTransform(document.createElement('div'))
    const want = normalizeForSave(transform.serialize(transform.parse(body)))
    await transform.destroy()
    await open('')
    paste({ 'text/plain': body })
    expect(normalizeForSave(await saved())).toBe(want)
  })

  it('文の途中に貼った 1 行は、その段落に続く', async () => {
    await open('前後\n')
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 2)))
    paste({ 'text/plain': '**中**' })
    expect(await saved()).toBe('前**中**後\n')
  })

  it.each([
    ['前後\n', 2, '- a\n- b', '前\n\n- a\n- b\n\n後\n'],
    ['前\n', 2, '| a |\n| - |\n| 1 |', '前\n\n| a |\n| - |\n| 1 |\n'],
    ['- x\n', 4, 'y\n', '- xy\n'],
    ['- x\n-\n', 8, '- a\n- b', '- x\n- a\n- b\n'],
    ['- [ ] x\n- [ ]\n', 8, '- [x] a\n- [ ] b', '- [ ] x\n- [x] a\n- [ ] b\n'],
    ['| a |\n| - |\n| 1 |\n', 12, '- x', '| a |\n| - |\n| 1x |\n'],
  ])('%j の %i に %j', async (body, at, text, want) => {
    await open(body)
    view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(at))))
    paste({ 'text/plain': text })
    expect(await saved()).toBe(want)
  })

  it('コードブロックの中では文字のまま', async () => {
    await open('```\nx\n```\n')
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 2)))
    paste({ 'text/plain': '# a\n- b' })
    expect(await saved()).toBe('```\nx# a\n- b\n```\n')
  })

  it('Ctrl+Shift+V は書いてあるとおりの文字で入れ、見出しにも化けない', async () => {
    await open('')
    press('keydown', { key: 'V', ctrlKey: true, shiftKey: true })
    paste({ 'text/plain': '## a' })
    press('keyup', { key: 'V' })
    expect(view.state.doc.firstChild?.type.name).toBe('paragraph')
    expect(await saved()).toBe('\\## a\n')
    paste({ 'text/plain': '\n\n- b' })
    expect(view.state.doc.lastChild?.type.name).toBe('bullet_list')
  })
})

it('コピーした本文は Markdown の文字になる', async () => {
  await open('- **a**\n- b\n')
  const { doc } = view.state
  const text = view.someProp('clipboardTextSerializer', (f) => f(doc.slice(0, doc.content.size), view))
  expect(text).toBe('- **a**\n- b\n')
})

it.each([['- ', '- 親\n  - 子\n'], ['1. ', '1. 親\n   1. 子\n'], ['- [ ] ', '- [ ] 親\n  - [ ] 子\n']])('%j と Tab で作った入れ子に空行を入れない', async (mark, want) => {
  await open('')
  type(`${mark}親`)
  press('keydown', { key: 'Enter', keyCode: 13 })
  press('keydown', { key: 'Tab', keyCode: 9 })
  type('子')
  expect(await saved()).toBe(want)
})

/**
 * エディタと下書きのつなぎ目 (task #53)。
 *
 * エディタは変更を 200ms まとめてから知らせてくる。その間に再描画や読み直しが
 * 挟まっても編集を落とさないこと、保存しても選択が解けないことを固定する
 * (どちらも実機で起きた)。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { $prose } from '@milkdown/kit/utils'
import { Plugin, TextSelection } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import { Editor } from '../Editor'
import { drafts } from '../../drafts'

let host: HTMLDivElement
let root: Root
let view: EditorView | undefined
let disk: string

const spy = [$prose(() => new Plugin({ view: (v) => { view = v; return {} } }))].flat()
const noop = (): void => {}

async function render(tags: string[] = []): Promise<void> {
  await act(async () => {
    root.render(
      <Editor
        path="a.md" notes={[]} tags={tags} beforePreset={[]} afterPreset={spy}
        onOpenLink={noop} onCreateLink={noop} onOpenTag={noop} onDiscard={noop}
      />,
    )
  })
}
const current = (): EditorView => {
  if (view === undefined) throw new Error('エディタがまだ無い')
  return view
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  disk = '最初\n'
  vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') { disk = String(init.body); return new Response('{}') }
    return new Response(disk)
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  view = undefined
  drafts.open('a.md', disk)
  await render()
  await act(async () => { await vi.waitFor(() => { expect(host.querySelector('.ProseMirror')).not.toBeNull() }) })
  await act(async () => { await new Promise((r) => { setTimeout(r, 20) }) })
})
afterEach(async () => {
  await act(async () => { root.unmount() })
  drafts.forget('a.md')
  host.remove()
  vi.unstubAllGlobals()
})

describe('エディタと下書き', () => {
  it('打った直後に再描画されても、編集を落とさない', async () => {
    current().dispatch(current().state.tr.insertText('追記', 3))
    await render(['再描画'])
    await act(async () => { await drafts.flush('a.md') })
    expect(disk).toBe('最初追記\n')
  })

  it('打った直後に画面が消えても、編集を落とさない', async () => {
    current().dispatch(current().state.tr.insertText('追記', 3))
    await act(async () => { root.render(null) })
    await act(async () => { await drafts.flush('a.md') })
    expect(disk).toBe('最初追記\n')
  })

  it('保存してもエディタを作り直さず、選択も解かない', async () => {
    const before = current()
    before.dispatch(before.state.tr.insertText('追記', 3))
    before.dispatch(before.state.tr.setSelection(TextSelection.create(before.state.doc, 1, 4)))
    await act(async () => { await drafts.flush('a.md') })
    expect(host.querySelector('.save-button')?.textContent).toBe('保存済み')
    expect(current()).toBe(before)
    expect([before.state.selection.from, before.state.selection.to]).toEqual([1, 4])
  })
})

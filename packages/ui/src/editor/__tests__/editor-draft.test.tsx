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
import { undo } from '@milkdown/kit/prose/history'
import type { EditorView } from '@milkdown/kit/prose/view'
import type { ServerMode } from '@loamium/shared'
import { Editor } from '../Editor'
import { drafts } from '../../drafts'

let host: HTMLDivElement
let root: Root
let view: EditorView | undefined
let disk: string

const spy = [$prose(() => new Plugin({ view: (v) => { view = v; return {} } }))].flat()
const noop = (): void => {}

async function render(tags: string[] = [], serverMode: ServerMode = 'full'): Promise<void> {
  await act(async () => {
    root.render(
      <Editor
        key={serverMode} serverMode={serverMode}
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

  it('外の変更はその場で差し替え、カーソルを保つ。取り消しで巻き戻らない', async () => {
    disk = '# 見出し\n\n一\n\n## 節\n\n二三四\n\n五\n'
    await act(async () => { await drafts.sync('a.md') })
    const v = current()
    const at = (text: string): number => {
      let found = -1
      v.state.doc.descendants((node, pos) => {
        if (node.isText && node.text?.includes(text) === true) found = pos + node.text.indexOf(text)
        return true
      })
      return found
    }
    const around = (): string => {
      const { from } = v.state.selection
      return `${v.state.doc.textBetween(from - 1, from)}|${v.state.doc.textBetween(from, from + 1)}`
    }
    v.dispatch(v.state.tr.setSelection(TextSelection.create(v.state.doc, at('三'))))
    await act(async () => { await new Promise((r) => { setTimeout(r, 30) }) })
    expect(around()).toBe('二|三')

    // カーソルより上に足し、同じ行の末尾にも足し、下を消す
    disk = '# 見出し\n\n一\n\n足した\n\n## 節\n\n二三四\n\n五\n'
    await act(async () => { await drafts.sync('a.md') })
    expect(v.state.doc.textContent).toContain('足した')
    expect(around()).toBe('二|三')
    disk = disk.replace('二三四', '二三四追記')
    await act(async () => { await drafts.sync('a.md') })
    expect(around()).toBe('二|三')
    // 離れた 2 か所が同時に変わる (git pull など)。片方はカーソルのある行
    disk = disk.replace('\n一\n', '\n一一\n').replace('二三四追記', '二三四')
    await act(async () => { await drafts.sync('a.md') })
    expect(v.state.doc.textContent).toBe('見出し一一足した節二三四五')
    expect(around()).toBe('二|三')
    disk = disk.replace('一一', '一').replace('二三四', '二三四追記')
    await act(async () => { await drafts.sync('a.md') })
    disk = disk.replace('\n五\n', '')
    await act(async () => { await drafts.sync('a.md') })
    expect(v.state.doc.textContent).toBe('見出し一足した節二三四追記')
    expect(around()).toBe('二|三')
    expect(current()).toBe(v)
    expect(drafts.get('a.md')?.status).toBe('saved')
    await act(async () => { undo(v.state, v.dispatch) })
    expect(v.state.doc.textContent).toBe('見出し一足した節二三四追記')
  })

  it('保存してもエディタを作り直さず、選択も解かない', async () => {
    const before = current()
    before.dispatch(before.state.tr.insertText('追記', 3))
    before.dispatch(before.state.tr.setSelection(TextSelection.create(before.state.doc, 1, 4)))
    await act(async () => { await drafts.flush('a.md') })
    expect(host.querySelector('.save-status')?.textContent).toBe('保存済み')
    expect(current()).toBe(before)
    expect([before.state.selection.from, before.state.selection.to]).toEqual([1, 4])
  })
})

describe('サーバーが書き込みを許していないとき', () => {
  beforeEach(async () => {
    await render([], 'read-only')
    await act(async () => { await new Promise((r) => { setTimeout(r, 50) }) })
  })

  it('部品からの変更も本文に入らず、保存も走らない', async () => {
    expect(current().editable).toBe(false)
    const { state } = current()
    current().dispatch(state.tr.insertText('追記', 3))
    expect(current().state.doc.textContent).toBe('最初')
    await act(async () => { await drafts.flush('a.md') })
    expect(disk).toBe('最初\n')
    expect(host.querySelector('.server-mode')?.textContent).toBe('読み取り専用')
    expect(host.querySelector('.save-status')).toBeNull()
  })

  it('チェックボックスは、見た目も切り替わらない', () => {
    const box = document.createElement('input')
    box.type = 'checkbox'
    current().dom.append(box)
    box.click()
    expect(box.checked).toBe(false)
  })

  it('外で変わった中身は取り込む', async () => {
    disk = '外で直した\n'
    await act(async () => { await drafts.sync('a.md') })
    expect(current().state.doc.textContent).toBe('外で直した')
  })

  it('.md の表示も直せない', async () => {
    await act(async () => { [...host.querySelectorAll('button')].find((item) => item.textContent === '.md')?.click() })
    expect(host.querySelector('textarea')?.readOnly).toBe(true)
  })
})

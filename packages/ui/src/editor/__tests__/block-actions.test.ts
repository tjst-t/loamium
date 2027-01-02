// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { attachActions } from '../block-actions'

const bar = (): Element | null => document.querySelector('.block-actions')
const settle = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 0) })

function hostIn(parent: HTMLElement): HTMLElement {
  const host = document.createElement('div')
  attachActions(host, [{ label: '編集', run: () => false }])
  parent.append(host)
  return host
}

describe('操作バー', () => {
  afterEach(() => { document.body.replaceChildren() })

  // 消えた要素の座標は全部 0 なので、残すと画面の左上に飛ぶ (pointerleave は来ない)
  it('対象が描き直されて消えたら、バーも消える', async () => {
    const host = hostIn(document.body)
    host.dispatchEvent(new Event('pointerenter'))
    expect(bar()).not.toBeNull()
    host.replaceWith(document.createElement('div'))
    await settle()
    expect(bar()).toBeNull()
  })

  it('対象を含むエディタごと消えても、バーは消える', async () => {
    const editor = document.createElement('div')
    document.body.append(editor)
    hostIn(editor).dispatchEvent(new Event('pointerenter'))
    expect(bar()).not.toBeNull()
    editor.remove()
    await settle()
    expect(bar()).toBeNull()
  })

  it('ほかの所が変わっただけなら、バーは残る', async () => {
    hostIn(document.body).dispatchEvent(new Event('pointerenter'))
    document.body.append(document.createElement('p'))
    await settle()
    expect(bar()).not.toBeNull()
  })

  it('描き直したあとの対象でも、また出せる', async () => {
    const old = hostIn(document.body)
    old.dispatchEvent(new Event('pointerenter'))
    old.remove()
    await settle()
    hostIn(document.body).dispatchEvent(new Event('pointerenter'))
    expect(document.querySelectorAll('.block-actions')).toHaveLength(1)
  })
})

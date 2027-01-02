import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { merge3 } from '@loamium/shared'
import { MergeDialog } from '../components/MergeDialog'

let host: HTMLElement
let root: Root
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => { act(() => { root.unmount() }); host.remove() })

const button = (name: string, at = 0): HTMLButtonElement => {
  const found = [...host.querySelectorAll('button')].filter((item) => item.textContent.startsWith(name))[at]
  if (found === undefined) throw new Error(`${name} がありません`)
  return found
}
const press = (name: string, at = 0): void => { act(() => { button(name, at).click() }) }

describe('MergeDialog', () => {
  it('全部選ぶまで保存できず、選んだ通りの文を渡す', () => {
    const onResolve = vi.fn()
    const parts = merge3('頭\n\nあ\n\n中\n\nい\n', '頭\n\nあ1です\n\n中\n\nい1\n', '頭\n\nあ2です\n\n中\n')
    act(() => { root.render(<MergeDialog title="t" sub="a.md" parts={parts} theirsLabel="別の場所の変更" onResolve={onResolve} onClose={() => {}} />) })
    expect(host.textContent).toContain('「頭」の後')
    expect([...host.querySelectorAll('mark')].map((mark) => mark.textContent).slice(0, 2)).toEqual(['1', '2'])
    expect(button('この内容で保存').disabled).toBe(true)
    press('両方残す')
    expect(host.querySelector('[role=status]')?.textContent).toBe('あと 1 か所')
    press('別の場所の変更', 1)
    press('この内容で保存')
    expect(onResolve).toHaveBeenCalledWith('頭\n\nあ1です\n\nあ2です\n\n中\n')
    press('すべて自分の編集')
    press('この内容で保存')
    expect(onResolve).toHaveBeenLastCalledWith('頭\n\nあ1です\n\n中\n\nい1\n')
  })
})

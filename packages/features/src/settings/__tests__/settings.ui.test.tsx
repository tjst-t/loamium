/** @vitest-environment jsdom */
/** 設定の画面の約束: 機能が出した項目だけを並べる / 打ちかけを別の項目へ持ち越さない / スマホでは一覧から入って戻れる */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ShellProvider, type SettingsPane, type Shell } from '@loamium/ui/src/feature'
import feature from '../ui'

const pane = (id: string): SettingsPane => ({ id, title: `項目 ${id}`, icon: <i />, render: () => <input aria-label={id} defaultValue="" /> })
const openFeatureView = vi.fn()
let root: Root

const render = (settings: SettingsPane[], mobile = false, mode = 'full'): void => {
  vi.stubGlobal('matchMedia', () => ({ matches: mobile, addEventListener: () => {}, removeEventListener: () => {} }))
  const shell = { mode, settings, openFeatureView, dismiss: () => {} } as unknown as Shell
  act(() => { root.render(<ShellProvider value={shell}>{feature.sidebarAction?.()}{feature.view?.render()}</ShellProvider>) })
}
const button = (name: string): HTMLButtonElement | undefined => [...document.querySelectorAll('button')]
  .find((item) => item.getAttribute('aria-label') === name || item.textContent === name)
const press = (name: string): void => { act(() => { button(name)?.click() }) }
const title = (): string | undefined => document.querySelector('h2')?.textContent

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  openFeatureView.mockClear()
  document.body.innerHTML = '<div id="app"></div>'
  root = createRoot(document.querySelector('#app') as HTMLElement)
})
afterEach(() => {
  press('設定')
  act(() => { root.unmount() })
  vi.unstubAllGlobals()
})

describe('設定の画面', () => {
  it('先頭の項目を出し、選ぶと替わる。打ちかけは別の項目へ移らない', () => {
    render([pane('a'), pane('b')])
    expect(title()).toBe('項目 a')
    const input = document.querySelector('input') as HTMLInputElement
    input.value = '打ちかけ'
    press('項目 b')
    expect(title()).toBe('項目 b')
    expect(document.querySelector('[aria-current="page"]')?.textContent).toBe('項目 b')
    expect(document.querySelector('input')?.value).toBe('')
  })

  it('スマホでは一覧から始まり、選ぶと中身、戻ると一覧', () => {
    render([pane('a'), pane('b')], true)
    expect(title()).toBe('設定')
    press('項目 b')
    expect(title()).toBe('項目 b')
    expect(document.querySelector('nav')).toBeNull()
    press('設定の一覧へ')
    expect(title()).toBe('設定')
    expect(button('項目 a')).toBeDefined()
  })

  it('見ていた項目の機能が無くなったら、残りの先頭を出す', () => {
    render([pane('a'), pane('b')])
    press('項目 b')
    render([pane('a')])
    expect(title()).toBe('項目 a')
  })

  it('設定を出す機能が 1 つも無ければ、ボタンを出さない', () => {
    render([])
    expect(button('設定')).toBeUndefined()
  })

  it('書き込めないサーバーでは、先にそう言う', () => {
    render([pane('a')], false, 'read-only')
    expect(document.body.textContent).toContain('読み取り専用')
  })

  it('閉じると元の画面に戻る', () => {
    render([pane('a')])
    press('設定を閉じる')
    expect(openFeatureView).toHaveBeenCalledWith(null)
  })
})

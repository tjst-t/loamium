/** 枠なしの窓 (デスクトップ版) の約束: 渡されたときだけ印とメニューを出す / 窓のボタンの色はテーマに付いていく */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AppMenuButton } from '../components/AppMenuButton'
import { setTheme, startTheme } from '../theme'
import { startWindowFrame } from '../window-frame'

let host: HTMLDivElement
let root: Root
const render = (): Promise<void> => act(async () => { root.render(<AppMenuButton>Loamium</AppMenuButton>) })

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined }))
  window.localStorage.clear()
  startTheme()
})
afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
  delete window.loamiumWindow
  delete document.documentElement.dataset['frameless']
})

it('ブラウザでは何も変えない', async () => {
  startWindowFrame()
  await render()
  expect(document.documentElement.dataset['frameless']).toBeUndefined()
  expect(host.innerHTML).toBe('Loamium')
})

it('枠なしの窓では印を付け、名前からメニューを出し、テーマが替わるたびに色を送る', async () => {
  const bridge = { showMenu: vi.fn(), setColors: vi.fn() }
  window.loamiumWindow = bridge
  startWindowFrame()
  expect(document.documentElement.dataset['frameless']).toBe('')
  expect(bridge.setColors).toHaveBeenCalledTimes(1)
  setTheme('dark')
  expect(bridge.setColors).toHaveBeenCalledTimes(2)
  await render()
  host.querySelector<HTMLElement>('button[aria-label="アプリのメニュー"]')?.click()
  expect(bridge.showMenu).toHaveBeenCalledWith(0, 4)
})

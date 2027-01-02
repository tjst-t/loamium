/** テーマの約束: 選ぶと端末の設定より優先する / 選ばなければ端末に付いていく / この端末にも憶える */
import { beforeEach, expect, it, vi } from 'vitest'
import { onThemeChange, setTheme, shownTheme, startTheme, THEME_KEY } from '../theme'

let dark: boolean
let changed: () => void
const media = (scheme: string): string | null | undefined => document.querySelector(`[data-scheme="${scheme}"]`)?.getAttribute('media')
const device = (next: boolean): void => { dark = next; changed() }

beforeEach(() => {
  dark = false
  window.localStorage.clear()
  vi.stubGlobal('matchMedia', () => ({ get matches() { return dark }, addEventListener: (_: string, listener: () => void) => { changed = listener } }))
  document.head.innerHTML = '<meta name="theme-color" data-scheme="light"><meta name="theme-color" data-scheme="dark">'
  startTheme()
})

it('選ばなければ端末に付いていき、選ぶと端末が変わっても動かない', () => {
  device(true)
  expect(shownTheme()).toBe('dark')
  setTheme('light')
  expect([shownTheme(), media('light'), media('dark')]).toEqual(['light', 'all', 'not all'])
  device(false)
  device(true)
  expect(shownTheme()).toBe('light')
  setTheme('system')
  expect([shownTheme(), media('dark')]).toEqual(['dark', '(prefers-color-scheme: dark)'])
})

it('次に開いたときは、憶えているもので始まる', () => {
  setTheme('dark')
  delete document.documentElement.dataset['theme']
  startTheme()
  expect(shownTheme()).toBe('dark')
  setTheme('system')
  expect(window.localStorage.getItem(THEME_KEY)).toBeNull()
})

it('色が替わったときだけ知らせる', () => {
  const listener = vi.fn()
  const off = onThemeChange(listener)
  setTheme('light')
  expect(listener).not.toHaveBeenCalled()
  setTheme('dark')
  expect(listener).toHaveBeenCalledTimes(1)
  off()
})

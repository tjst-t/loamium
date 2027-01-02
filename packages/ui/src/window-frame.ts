import { onThemeChange } from './theme'

/** デスクトップ版の枠なしの窓が渡すもの (desktop/src/preload.ts)。ブラウザには無い */
interface FramelessWindow {
  showMenu: (x: number, y: number) => void
  /** 窓のボタンの色と、描く前の下地の色 */
  setColors: (symbol: string, background: string) => void
}

declare global {
  interface Window { loamiumWindow?: FramelessWindow }
}

/** OS の枠が無い窓の中にいるか。CSS は `<html data-frameless>` を見る */
export const isFrameless = (): boolean => window.loamiumWindow !== undefined

function sendColors(): void {
  const style = getComputedStyle(document.documentElement)
  window.loamiumWindow?.setColors(style.getPropertyValue('--ink').trim(), style.getPropertyValue('--app').trim())
}

/** 枠なしの窓なら印を付け、窓のボタンの色をテーマに合わせ続ける */
export function startWindowFrame(): void {
  if (!isFrameless()) return
  document.documentElement.dataset['frameless'] = ''
  sendColors()
  onThemeChange(sendColors)
}

/** アプリのメニューを、押したボタンのすぐ下に出す */
export function showAppMenu(button: Element): void {
  const box = button.getBoundingClientRect()
  window.loamiumWindow?.showMenu(box.left, box.bottom + 4)
}

import type { JSX, ReactNode } from 'react'
import { isFrameless, showAppMenu } from '../window-frame'

/** ロゴを、デスクトップ版ではアプリのメニューのボタンにする。ブラウザではただのロゴ */
export function AppMenuButton({ children }: { children: ReactNode }): JSX.Element {
  if (!isFrameless()) return <>{children}</>
  return (
    <button
      type="button"
      className="app-menu-button"
      aria-label="アプリのメニュー"
      title="アプリのメニュー"
      aria-haspopup="menu"
      onClick={(event) => { showAppMenu(event.currentTarget) }}
    >
      {children}
    </button>
  )
}

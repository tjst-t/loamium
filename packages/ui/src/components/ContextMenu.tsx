import { useEffect, useLayoutEffect, useRef, type JSX, type KeyboardEvent, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'

export type MenuItem = 'separator' | { label: string; icon: JSX.Element; danger?: boolean; run: () => void }

/** ビューポート座標 */
export interface MenuPoint { x: number; y: number }

const MARGIN = 8

/** 右クリックならカーソルの位置、ボタンならその左下 */
export function menuPointOf(event: MouseEvent): MenuPoint {
  if (event.type === 'contextmenu') return { x: event.clientX, y: event.clientY }
  const box = event.currentTarget.getBoundingClientRect()
  return { x: box.left, y: box.bottom + 4 }
}

/** その場に出す操作メニュー。↑↓ で移動、Enter で確定、Escape で閉じる */
export function ContextMenu({ at, label, items, onClose }: {
  at: MenuPoint
  label: string
  items: readonly MenuItem[]
  onClose: () => void
}): JSX.Element {
  const menu = useRef<HTMLDivElement>(null)

  // 画面からはみ出すなら内側へ寄せる (実寸が要るので描いたあとに決める)
  useLayoutEffect(() => {
    const el = menu.current
    if (el === null) return
    const box = el.getBoundingClientRect()
    el.style.left = `${String(Math.max(MARGIN, Math.min(at.x, window.innerWidth - box.width - MARGIN)))}px`
    el.style.top = `${String(Math.max(MARGIN, Math.min(at.y, window.innerHeight - box.height - MARGIN)))}px`
  }, [at.x, at.y])

  useEffect(() => {
    const restoreTo = document.activeElement instanceof HTMLElement ? document.activeElement : null
    menu.current?.querySelector('button')?.focus()
    return () => { restoreTo?.focus() }
  }, [])

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault()
      event.stopPropagation()
      onClose()
      return
    }
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (step === 0) return
    event.preventDefault()
    const buttons = [...(menu.current?.querySelectorAll('button') ?? [])]
    const now = buttons.findIndex((button) => button === document.activeElement)
    buttons[(now + step + buttons.length) % buttons.length]?.focus()
  }

  return createPortal(
    <>
      <div
        className="menu-backdrop"
        onClick={onClose}
        onContextMenu={(event) => { event.preventDefault(); onClose() }}
      />
      <div ref={menu} className="context-menu" role="menu" aria-label={label} style={{ left: at.x, top: at.y }} onKeyDown={onKeyDown}>
        {items.map((item, index) => (item === 'separator'
          ? <div key={`separator-${String(index)}`} className="menu-separator" role="separator" />
          : (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              className={`menu-item${item.danger === true ? ' is-danger' : ''}`}
              onClick={() => { onClose(); item.run() }}
            >
              {item.icon}{item.label}
            </button>
            )))}
      </div>
    </>,
    document.body,
  )
}

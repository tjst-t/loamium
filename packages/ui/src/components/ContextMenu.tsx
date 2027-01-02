import { useEffect, useLayoutEffect, useRef, type JSX, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react'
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

const LONG_PRESS_MS = 500
/** これより指が動いたら、長押しではなくスクロール */
const SLOP = 10

/** 指を離したときに出るクリックを捨てる (長押しで出したメニューの項目を、そのまま押してしまう) */
function swallowNextClick(): void {
  const stop = (event: Event): void => { event.preventDefault(); event.stopPropagation() }
  const release = (): void => {
    window.removeEventListener('pointerup', release, true)
    window.removeEventListener('pointercancel', release, true)
    setTimeout(() => { window.removeEventListener('click', stop, true) }, 50)
  }
  window.addEventListener('click', stop, true)
  window.addEventListener('pointerup', release, true)
  window.addEventListener('pointercancel', release, true)
}

/**
 * 行からメニューを出す操作: 右クリックと長押し。
 * ⚠️ iOS は長押しで `contextmenu` を出さないので、指が止まっている時間を自分で測る。
 * Android は両方来るので、先に来たほうだけを使う。
 */
export function useMenuTrigger(open: (at: MenuPoint) => void): {
  onContextMenu: (event: MouseEvent) => void
  onPointerDown: (event: PointerEvent) => void
  onPointerMove: (event: PointerEvent) => void
  onPointerUp: () => void
  onPointerCancel: () => void
} {
  const press = useRef<{ at: MenuPoint; timer: number; done: boolean } | null>(null)
  const end = (): void => {
    if (press.current !== null) window.clearTimeout(press.current.timer)
    press.current = null
  }
  useEffect(() => end, [])
  return {
    onContextMenu: (event) => {
      event.preventDefault()
      const now = press.current
      if (now?.done === true) return
      if (now !== null) { window.clearTimeout(now.timer); now.done = true; swallowNextClick() }
      open(menuPointOf(event))
    },
    onPointerDown: (event) => {
      end()
      if (event.pointerType !== 'touch') return
      const at = { x: event.clientX, y: event.clientY }
      const timer = window.setTimeout(() => {
        if (press.current !== null) press.current.done = true
        swallowNextClick()
        open(at)
      }, LONG_PRESS_MS)
      press.current = { at, timer, done: false }
    },
    onPointerMove: (event) => {
      const now = press.current
      if (now !== null && !now.done && Math.hypot(event.clientX - now.at.x, event.clientY - now.at.y) > SLOP) end()
    },
    onPointerUp: end,
    onPointerCancel: end,
  }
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
        onContextMenu={(event) => {
          event.preventDefault()
          // 長押しで開いた直後に Android が出すもの。閉じると、出たそばから消える
          if ((event.nativeEvent as globalThis.PointerEvent).pointerType !== 'touch') onClose()
        }}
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

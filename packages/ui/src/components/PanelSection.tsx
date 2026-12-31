import { useState, type JSX, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'

/**
 * 情報パネルの 1 節。どの機能の節も同じ見出し (アイコン・題・件数・開閉) で並ぶ。
 * 開閉は題ごとに憶える。
 */
export function PanelSection({ icon, title, count, children }: {
  icon: JSX.Element
  title: string
  count?: number
  children: ReactNode
}): JSX.Element {
  const key = `loamium.panel-section.${title}`
  const [open, setOpen] = useState(() => window.localStorage.getItem(key) !== 'closed')
  return (
    <details
      className="info-section"
      open={open}
      onToggle={(event) => {
        const next = event.currentTarget.open
        setOpen(next)
        window.localStorage.setItem(key, next ? 'open' : 'closed')
      }}
    >
      <summary className="info-section-header">
        <span className="info-section-icon">{icon}</span>
        <span className="info-section-title">{title}</span>
        {count !== undefined && count > 0 && <span className="info-section-count">{count}</span>}
        <ChevronDown className="info-section-chevron" size={13} />
      </summary>
      <div className="info-section-body">{children}</div>
    </details>
  )
}

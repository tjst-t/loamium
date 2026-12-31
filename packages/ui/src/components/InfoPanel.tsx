import { useState, type JSX } from 'react'
import { ChevronLeft, ChevronRight, Info, Link, MoreHorizontal, ScrollText } from 'lucide-react'
import type { UiFeature } from '../feature'
import { copyText } from '../editor/clipboard'
import { searchForPath } from '../route'
import { ContextMenu, menuPointOf, type MenuPoint } from './ContextMenu'

export interface InfoPanelProps {
  open: boolean
  onToggle: () => void
  path: string | null
  /** 有効な機能。パネルの節はここから生える */
  features: readonly UiFeature[]
}

export function InfoPanel({ open, onToggle, path, features }: InfoPanelProps): JSX.Element {
  const [menu, setMenu] = useState<MenuPoint | null>(null)

  if (!open) {
    return (
      <aside className="panel-rail">
        <button type="button" className="icon-button" onClick={onToggle} aria-label="情報パネルを開く" title="情報パネルを開く">
          <ChevronLeft size={16} />
        </button>
      </aside>
    )
  }

  const sections = features
    .filter((feature) => feature.panelSection !== undefined)
    .sort((a, b) => (a.panelOrder ?? 100) - (b.panelOrder ?? 100))

  return (
    <aside className="panel">
      <div className="panel-header">
        <span className="panel-title"><Info size={13} /> インフォ</span>
        {path !== null && (
          <button
            type="button"
            className="icon-button"
            aria-label="このノートの操作"
            title="このノートの操作"
            aria-haspopup="menu"
            aria-expanded={menu !== null}
            onClick={(event) => { setMenu(menuPointOf(event)) }}
          >
            <MoreHorizontal size={16} />
          </button>
        )}
        <button type="button" className="icon-button panel-close" onClick={onToggle} aria-label="情報パネルを閉じる" title="情報パネルを閉じる">
          <ChevronRight size={16} />
        </button>
      </div>
      <div className="panel-body">
        {path === null
          ? <p className="panel-empty">ノートを開くと、目次やバックリンクがここに出ます。</p>
          : sections.map((feature) => <div key={feature.name}>{feature.panelSection?.({ path })}</div>)}
      </div>
      {menu !== null && path !== null && (
        <ContextMenu
          at={menu}
          label="このノートの操作"
          onClose={() => { setMenu(null) }}
          items={[
            {
              label: 'リンクをコピー',
              icon: <Link size={14} />,
              run: () => { void copyText(`${window.location.origin}${window.location.pathname}${searchForPath(path)}`) },
            },
            { label: 'パスをコピー', icon: <ScrollText size={14} />, run: () => { void copyText(path) } },
          ]}
        />
      )}
    </aside>
  )
}

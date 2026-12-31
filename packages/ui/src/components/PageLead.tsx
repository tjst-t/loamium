import type { JSX } from 'react'
import { ChevronLeft, ChevronRight, FileText, RefreshCw } from 'lucide-react'

export interface PageLeadProps {
  canBack: boolean
  canForward: boolean
  onReload: () => void
  /** いまいる場所。最後が現在地、手前はフォルダ */
  crumbs: readonly string[]
  error: string | null
}

/** 本文の上のバーの左側: 履歴の移動と、いまいる場所 */
export function PageLead({ canBack, canForward, onReload, crumbs, error }: PageLeadProps): JSX.Element {
  const current = crumbs.at(-1)
  return (
    <div className="page-lead">
      <span className="page-nav">
        <button type="button" className="icon-button" disabled={!canBack} onClick={() => { window.history.back() }} aria-label="戻る" title="戻る">
          <ChevronLeft size={16} />
        </button>
        <button type="button" className="icon-button" disabled={!canForward} onClick={() => { window.history.forward() }} aria-label="進む" title="進む">
          <ChevronRight size={16} />
        </button>
        <button type="button" className="icon-button" onClick={onReload} aria-label="再読み込み" title="再読み込み">
          <RefreshCw size={14} />
        </button>
      </span>
      {current !== undefined && (
        <nav className="breadcrumb" aria-label="いまいる場所" title={crumbs.join('/')}>
          <FileText size={14} />
          {crumbs.length > 1 && <span className="breadcrumb-folders">{crumbs.slice(0, -1).map((name) => `${name}/`).join(' ')}</span>}
          <span className="breadcrumb-current">{current}</span>
        </nav>
      )}
      {error !== null && <span className="app-error" role="alert" title={error}>{error}</span>}
    </div>
  )
}

import type { JSX, ReactNode } from 'react'

export interface DefinitionRow {
  id: string
  icon: JSX.Element
  name: string
  /** 名前の下に出す説明 */
  sub?: string | undefined
  /** そのままでは使えない理由 */
  problem?: string | undefined
  /** 右に並べるボタン */
  actions: ReactNode
}

/** 設定の画面で、vault に置いた定義 (テンプレートなど) を 1 行ずつ並べる */
export function DefinitionList({ label, rows, empty }: { label: string; rows: readonly DefinitionRow[]; empty: string }): JSX.Element {
  if (rows.length === 0) return <p className="dialog-hint">{empty}</p>
  return (
    <ul className="def-list is-files" aria-label={label}>
      {rows.map((row) => (
        <li key={row.id}>
          <span className="def-name">
            {row.icon}
            <span>
              {row.name}
              {row.sub !== undefined && row.sub !== '' && <small>{row.sub}</small>}
              {row.problem !== undefined && <small className="is-flag">{row.problem}</small>}
            </span>
          </span>
          <span className="def-actions">{row.actions}</span>
        </li>
      ))}
    </ul>
  )
}

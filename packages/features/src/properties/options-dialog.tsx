import { useEffect, useRef, useState, type JSX } from 'react'
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react'
import { OPTION_COLORS, optionColor, type OptionColor, type PropertyOption } from '@loamium/shared'
import { apiJson } from '@loamium/ui/src/api'
import { Dialog } from '@loamium/ui/src/components/Dialog'
import { propertiesApi, type PropertyKeyCount } from './contract'

const COLOR_LABEL: Record<OptionColor, string> = {
  green: '緑', blue: '青', amber: '黄', purple: '紫', red: '赤', gray: '灰',
}

interface Draft { id: number; value: string; color: OptionColor }

/** 選択肢の名前・色・順番を決める。vault のどのノートでも同じになる */
export function OptionsDialog({ name, options, onSave, onClose }: {
  name: string
  options: readonly PropertyOption[] | undefined
  onSave: (options: PropertyOption[]) => void
  onClose: () => void
}): JSX.Element {
  const nextId = useRef(0)
  const draftOf = (value: string, color: OptionColor): Draft => ({ id: nextId.current++, value, color })
  const [rows, setRows] = useState<Draft[]>(() => (options ?? []).map(({ value }) => draftOf(value, optionColor(value, options))))
  const list = useRef<HTMLUListElement>(null)

  // まだ決めていなければ、いま使われている値から始める
  useEffect(() => {
    if (options !== undefined) return undefined
    let live = true
    apiJson<{ keys: PropertyKeyCount[] }>(propertiesApi.keys()).then(({ keys }) => {
      const used = keys.find((item) => item.key === name)?.values ?? []
      if (live) setRows((now) => (now.length > 0 ? now : used.map((value) => draftOf(value, optionColor(value)))))
    }).catch(() => { /* 空から始める */ })
    return () => { live = false }
  }, [name, options])

  const change = (id: number, next: Partial<Draft>): void => { setRows(rows.map((row) => (row.id === id ? { ...row, ...next } : row))) }
  const swap = (at: number, to: number): void => {
    const next = [...rows]
    const [row] = next.splice(at, 1)
    if (row !== undefined) next.splice(to, 0, row)
    setRows(next)
  }
  const add = (): void => {
    setRows([...rows, draftOf('', OPTION_COLORS[rows.length % OPTION_COLORS.length] ?? 'gray')])
    window.setTimeout(() => { list.current?.querySelector<HTMLInputElement>('li:last-child input')?.focus() }, 0)
  }
  const names = rows.map((row) => row.value.trim())
  const twice = names.find((value, i) => value !== '' && names.indexOf(value) !== i)

  return (
    <Dialog title="選択肢を編集" sub={name} onClose={onClose}>
      <form onSubmit={(event) => {
        event.preventDefault()
        if (twice === undefined) onSave(rows.flatMap(({ value, color }) => (value.trim() === '' ? [] : [{ value: value.trim(), color }])))
      }}
      >
        <ul className="option-list" ref={list}>
          {rows.map((row, i) => (
            <li key={row.id}>
              <span className={`option-color is-${row.color}`}>
                <select value={row.color} aria-label={`${row.value || '新しい選択肢'} の色`} onChange={(event) => { change(row.id, { color: OPTION_COLORS.find((color) => color === event.target.value) ?? 'gray' }) }}>
                  {OPTION_COLORS.map((color) => <option key={color} value={color}>{COLOR_LABEL[color]}</option>)}
                </select>
              </span>
              <input type="text" value={row.value} aria-label={`選択肢 ${String(i + 1)}`} placeholder="名前" onChange={(event) => { change(row.id, { value: event.target.value }) }} />
              <button type="button" className="icon-button" disabled={i === 0} aria-label={`${row.value} を上へ`} onClick={() => { swap(i, i - 1) }}><ArrowUp size={14} /></button>
              <button type="button" className="icon-button" disabled={i === rows.length - 1} aria-label={`${row.value} を下へ`} onClick={() => { swap(i, i + 1) }}><ArrowDown size={14} /></button>
              <button type="button" className="icon-button" aria-label={`${row.value} を消す`} onClick={() => { setRows(rows.filter((other) => other.id !== row.id)) }}><X size={14} /></button>
            </li>
          ))}
        </ul>
        <button type="button" className="property-more" onClick={add}><Plus size={12} /> 選択肢を足す</button>
        {twice !== undefined && <p className="dialog-error" role="alert">同じ名前が 2 つあります: {twice}</p>}
        <p className="dialog-hint">名前を変えたり消したりしても、ノートに書いてある値は変わりません。</p>
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose}>キャンセル</button>
          <button type="submit" className="btn is-primary" disabled={twice !== undefined}>保存</button>
        </div>
      </form>
    </Dialog>
  )
}

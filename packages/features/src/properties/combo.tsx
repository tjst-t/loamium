import { useEffect, useId, useLayoutEffect, useRef, useState, type JSX, type ReactNode } from 'react'
import { foldTarget } from '@loamium/shared'

export interface Choice {
  value: string
  /** 一覧に出すもの。省くと値そのもの */
  show?: ReactNode
  /** 値のほかに、打って探せる言葉 */
  hint?: string
}

/** 一度に出す候補の数。ノートが多い vault で、打つたびに何千行も描かない */
const MAX_SHOWN = 50

/** 打った文字を含む候補。前から一致するものが先 */
export function matchChoices(choices: readonly Choice[], typed: string): Choice[] {
  const wanted = foldTarget(typed.trim())
  const scored = choices.flatMap((choice) => {
    const at = foldTarget(choice.value).indexOf(wanted)
    if (at < 0 && !foldTarget(choice.hint ?? '').includes(wanted)) return []
    return [{ choice, score: at === 0 ? 0 : at > 0 ? 1 : 2 }]
  })
  return scored.sort((a, b) => a.score - b.score).slice(0, MAX_SHOWN).map(({ choice }) => choice)
}

/**
 * 打って絞り込み、選ぶか新しく足す欄。
 *
 * `pickFirst` なら Enter で先頭の候補を選ぶ (決まった中から選ぶもの)。そうでなければ
 * **打ったとおりに足し**、候補は ↓ か押して選ぶ (`仕事` があっても `仕` というタグを作れる)。
 */
export function Combo(props: {
  label: string
  placeholder: string
  choices: readonly Choice[]
  pickFirst?: boolean
  /** いまの値。開いたときにここを選んでおく (開いてすぐの Enter で、別の値に変えない) */
  current?: string
  autoFocus?: boolean
  /** 候補に無いものを足す行の文 */
  createLabel: (typed: string) => string
  /** `created` は、候補に無かったもの */
  onPick: (value: string, created: boolean) => void
  /** 打ちかけのままほかへ移ったとき。省くと捨てる */
  onLeave?: (typed: string) => void
  /** `escaped` は Escape で閉じた (ほかへ移ったのではない) とき */
  onClose?: (escaped: boolean) => void
  onBackspace?: () => void
  /** 候補の下に置く操作 */
  footer?: ReactNode
}): JSX.Element {
  const listId = useId()
  const [typed, setTyped] = useState('')
  const [open, setOpen] = useState(props.autoFocus === true)
  const [moved, setMoved] = useState<number | null>(null)
  const menu = useRef<HTMLSpanElement>(null)
  const text = typed.trim()
  const found = open ? matchChoices(props.choices, text) : []
  const isNew = text !== '' && !props.choices.some((choice) => choice.value === text)
  const rows = [
    ...found.map(({ value, show }) => ({ id: value, value, show: show ?? value, created: false })),
    ...(isNew ? [{ id: '\n', value: text, show: props.createLabel(text), created: true }] : []),
  ]

  const index = moved ?? (props.pickFirst !== true ? -1 : text === '' ? found.findIndex(({ value }) => value === props.current) : 0)
  const shown = open && (rows.length > 0 || props.footer !== undefined)

  // 右の端からはみ出すぶんだけ左へ寄せる
  useLayoutEffect(() => {
    const element = menu.current
    if (element === null) return
    element.style.translate = ''
    const over = element.getBoundingClientRect().right - (window.innerWidth - 8)
    if (over > 0) element.style.translate = `${String(-Math.ceil(over))}px 0`
  })
  // 画面の下で開いたら、候補が見えるところまで送る
  useEffect(() => { if (shown) menu.current?.scrollIntoView?.({ block: 'nearest' }) }, [shown])

  const reset = (): void => { setTyped(''); setMoved(null) }
  const pick = (value: string, created: boolean): void => { reset(); props.onPick(value, created) }
  const move = (step: number): void => {
    setOpen(true)
    if (rows.length > 0) setMoved((index + step + rows.length + (index < 0 && step < 0 ? 1 : 0)) % rows.length)
  }

  return (
    <span className="property-combo">
      <input
        className="property-input is-adding"
        role="combobox"
        aria-label={props.label}
        aria-expanded={open && rows.length > 0}
        aria-controls={listId}
        aria-autocomplete="list"
        {...(open && rows[index] !== undefined ? { 'aria-activedescendant': `${listId}-${String(index)}` } : {})}
        autoComplete="off"
        autoFocus={props.autoFocus === true}
        value={typed}
        placeholder={props.placeholder}
        onFocus={() => { setOpen(true) }}
        onClick={() => { setOpen(true) }}
        onChange={(event) => { setTyped(event.target.value); setMoved(null); setOpen(true) }}
        onBlur={() => {
          setOpen(false)
          reset()
          if (text !== '') props.onLeave?.(text)
          props.onClose?.(false)
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); move(event.key === 'ArrowDown' ? 1 : -1) }
          if (event.key === 'Enter') {
            event.preventDefault()
            const row = open ? rows[index] : undefined
            if (row !== undefined) pick(row.value, row.created)
            else if (text !== '') pick(text, isNew)
          }
          if (event.key === 'Escape' && open) {
            event.preventDefault()
            event.stopPropagation()
            setOpen(false)
            reset()
            props.onClose?.(true)
          }
          if (event.key === 'Backspace' && typed === '') props.onBackspace?.()
        }}
      />
      {shown && (
        // 押しても入力欄からフォーカスを外さない (外れると、選ぶ前に閉じる)
        <span className="property-menu" ref={menu} onMouseDown={(event) => { event.preventDefault() }}>
          <span className="property-menu-list" id={listId} role="listbox" aria-label={props.label}>
            {rows.map((row, i) => (
              <span
                key={row.id}
                id={`${listId}-${String(i)}`}
                role="option"
                aria-selected={i === index}
                className="property-menu-item"
                ref={(element) => { if (i === index) element?.scrollIntoView?.({ block: 'nearest' }) }}
                onClick={() => { pick(row.value, row.created) }}
              >
                {row.show}
              </span>
            ))}
          </span>
          {props.footer}
        </span>
      )}
    </span>
  )
}

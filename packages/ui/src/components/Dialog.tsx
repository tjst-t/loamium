import { useEffect, useId, useRef, useState, type JSX, type KeyboardEvent, type ReactNode } from 'react'

export interface DialogProps {
  title: string
  /** 何に対する操作か (パスなど) */
  sub?: string
  onClose: () => void
  children: ReactNode
}

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled)'

/**
 * 画面の中央に出すダイアログ。**`overlay` スロットから描く** (サイドバーの中に置くと切れる)。
 *
 * Escape はここで止める。モバイルではドロワーの上に重なるので、
 * 通すとドロワーまで一緒に閉じる。
 */
export function Dialog({ title, sub, onClose, children }: DialogProps): JSX.Element {
  const panel = useRef<HTMLDivElement>(null)
  const titleId = useId()

  useEffect(() => {
    const restoreTo = document.activeElement instanceof HTMLElement ? document.activeElement : null
    // autoFocus の入力欄があればそのまま。無ければ最初の操作に合わせる
    if (panel.current?.contains(document.activeElement) !== true) {
      panel.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus()
    }
    return () => { restoreTo?.focus() }
  }, [])

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    if (event.key !== 'Tab') return
    const items = [...(panel.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])]
    const edge = event.shiftKey ? items[0] : items.at(-1)
    if (document.activeElement !== edge) return
    event.preventDefault()
    ;(event.shiftKey ? items.at(-1) : items[0])?.focus()
  }

  return (
    <div className="dialog-backdrop" onPointerDown={onClose} onKeyDown={onKeyDown}>
      <div
        ref={panel}
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onPointerDown={(event) => { event.stopPropagation() }}
      >
        <h2 id={titleId}>{title}</h2>
        {sub !== undefined && <p className="dialog-sub">{sub}</p>}
        {children}
      </div>
    </div>
  )
}

export interface NameDialogProps {
  title: string
  sub?: string
  initial: string
  placeholder?: string
  confirmLabel: string
  /** 入力の候補 (既存のフォルダなど) */
  suggestions?: readonly string[]
  /** 入力欄の下の補足 */
  note?: string
  onConfirm: (name: string) => void
  onClose: () => void
}

/** 名前を 1 つ聞くダイアログ。Enter で確定する */
export function NameDialog(props: NameDialogProps): JSX.Element {
  const [name, setName] = useState(props.initial)
  const listId = useId()
  const input = useRef<HTMLInputElement>(null)

  // フォルダは残して、名前のところだけ選んでおく
  useEffect(() => {
    input.current?.setSelectionRange(props.initial.lastIndexOf('/') + 1, props.initial.length)
  }, [props.initial])

  const value = name.trim()
  const ready = value !== '' && !value.endsWith('/')
  const confirm = (): void => { if (ready) props.onConfirm(value) }

  return (
    <Dialog title={props.title} onClose={props.onClose} {...(props.sub === undefined ? {} : { sub: props.sub })}>
      <input
        ref={input}
        type="text"
        autoFocus
        value={name}
        placeholder={props.placeholder ?? ''}
        aria-label={props.title}
        {...(props.suggestions === undefined ? {} : { list: listId })}
        onChange={(event) => { setName(event.target.value) }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
          event.preventDefault()
          confirm()
        }}
      />
      {props.suggestions !== undefined && (
        <datalist id={listId}>{props.suggestions.map((item) => <option key={item} value={item} />)}</datalist>
      )}
      {props.note !== undefined && <p className="dialog-note">{props.note}</p>}
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={props.onClose}>キャンセル</button>
        <button type="button" className="btn is-primary" disabled={!ready} onClick={confirm}>{props.confirmLabel}</button>
      </div>
    </Dialog>
  )
}

/** 消す前の確認。最初のフォーカスは「キャンセル」(Enter の連打で消さない) */
export function ConfirmDialog(props: {
  title: string
  sub: string
  message: string
  confirmLabel: string
  onConfirm: () => void
  onClose: () => void
}): JSX.Element {
  return (
    <Dialog title={props.title} sub={props.sub} onClose={props.onClose}>
      <p className="dialog-warn">{props.message}</p>
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={props.onClose}>キャンセル</button>
        <button type="button" className="btn is-danger" onClick={props.onConfirm}>{props.confirmLabel}</button>
      </div>
    </Dialog>
  )
}

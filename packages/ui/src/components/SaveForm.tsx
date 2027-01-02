import { useState, type JSX, type ReactNode } from 'react'

export interface Save {
  busy: boolean
  error: string | null
  /** 保存したまま、まだ変えていない */
  done: boolean
  run: (save: () => Promise<void>) => void
  touch: () => void
}

/** フォームの保存。ダイアログなら終わったら閉じ、設定の画面なら「保存しました」を出す */
export function useSave(onClose?: () => void): Save {
  const [state, setState] = useState<Pick<Save, 'busy' | 'error' | 'done'>>({ busy: false, error: null, done: false })
  return {
    ...state,
    touch: () => { if (state.done) setState({ ...state, done: false }) },
    run: (save) => {
      if (state.busy) return
      setState({ busy: true, error: null, done: false })
      save().then(() => {
        setState({ busy: false, error: null, done: true })
        onClose?.()
      }, (cause: unknown) => { setState({ busy: false, error: cause instanceof Error ? cause.message : String(cause), done: false }) })
    },
  }
}

/** `children` は「保存」の手前に並べるボタン */
export function SaveActions({ save, disabled = false, onClose, children }: { save: Save; disabled?: boolean; onClose?: (() => void) | undefined; children?: ReactNode }): JSX.Element {
  return (
    <>
      {save.error !== null && <p className="dialog-error" role="alert">{save.error}</p>}
      <div className="dialog-actions">
        {onClose !== undefined && <button type="button" className="btn" onClick={onClose}>キャンセル</button>}
        {onClose === undefined && <span className="settings-saved" role="status">{save.done && '保存しました'}</span>}
        {children}
        <button type="submit" className="btn is-primary" disabled={save.busy || disabled}>保存</button>
      </div>
    </>
  )
}

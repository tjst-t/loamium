import { useEffect, useState, type FormEvent, type JSX } from 'react'
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react'
import { apiJson } from '@loamium/ui/src/api'
import { SaveActions, useSave } from '@loamium/ui/src/components/SaveForm'
import { useShell } from '@loamium/ui/src/feature'
import { tasksApi, vocabProblem, type TaskVocab, type TaskVocabChange, type VocabItem } from './contract'
import { replaceVocab } from './task-fields'

/** 設定の画面の「タスク」(task #84)。状態と優先度の選択肢を、名前・値・並びごと決める */

interface Draft { id: number; key: string; label: string; done: boolean; added?: boolean }

let nextId = 0
const draftsOf = (items: readonly VocabItem[]): Draft[] =>
  items.map(({ key, label, done }) => ({ id: nextId++, key, label, done: done === true }))

/** 片方だけ書けばよい。両方空の行は、足しただけのもの */
const itemsOf = (rows: readonly Draft[]): VocabItem[] => rows.flatMap((row) => {
  const [key, label] = [row.key.trim(), row.label.trim()]
  if (key === '' && label === '') return []
  return [{ key: key || label, label: label || key, ...(row.done ? { done: true } : {}) }]
})

function Rows({ title, rows, withDone = false, onChange }: {
  title: string
  rows: Draft[]
  withDone?: boolean
  onChange: (rows: Draft[]) => void
}): JSX.Element {
  const change = (id: number, next: Partial<Draft>): void => { onChange(rows.map((row) => (row.id === id ? { ...row, ...next } : row))) }
  const swap = (at: number, to: number): void => {
    const next = [...rows]
    const [row] = next.splice(at, 1)
    if (row !== undefined) next.splice(to, 0, row)
    onChange(next)
  }
  const add = (): void => { onChange([...rows, { id: nextId++, key: '', label: '', done: false, added: true }]) }
  return (
    <>
      <div className="vocab-heads" aria-hidden="true"><span>名前</span><span>ファイルに書く値</span></div>
      <ul className="vocab-list" aria-label={title}>
        {rows.map((row, i) => {
          const name = row.label || row.key || '新しい選択肢'
          return (
            <li key={row.id}>
              <input type="text" autoFocus={row.added === true} value={row.label} aria-label={`${title} ${String(i + 1)} の名前`} placeholder={row.key || '名前'} onChange={(event) => { change(row.id, { label: event.target.value }) }} />
              <input type="text" className="vocab-key" value={row.key} aria-label={`${title} ${String(i + 1)} のファイルに書く値`} placeholder={row.label || '値'} autoCapitalize="none" spellCheck={false} onChange={(event) => { change(row.id, { key: event.target.value }) }} />
              <span className="vocab-controls">
                {withDone && (
                  <label><input type="checkbox" checked={row.done} aria-label={`${name} を完了とみなす`} onChange={(event) => { change(row.id, { done: event.target.checked }) }} />完了</label>
                )}
                <button type="button" className="icon-button" disabled={i === 0} aria-label={`${name} を上へ`} onClick={() => { swap(i, i - 1) }}><ArrowUp size={14} /></button>
                <button type="button" className="icon-button" disabled={i === rows.length - 1} aria-label={`${name} を下へ`} onClick={() => { swap(i, i + 1) }}><ArrowDown size={14} /></button>
                <button type="button" className="icon-button" aria-label={`${name} を消す`} onClick={() => { onChange(rows.filter((other) => other.id !== row.id)) }}><X size={14} /></button>
              </span>
            </li>
          )
        })}
      </ul>
      <button type="button" className="property-more" onClick={add}><Plus size={12} /> {title}を足す</button>
    </>
  )
}

function VocabForm({ initial }: { initial: TaskVocab }): JSX.Element {
  const [saved, setSaved] = useState(initial)
  const [status, setStatus] = useState(() => draftsOf(initial.status))
  const [priority, setPriority] = useState(() => draftsOf(initial.priority))
  const save = useSave()
  const next: TaskVocab = { status: itemsOf(status), priority: itemsOf(priority) }
  const [statusProblem, priorityProblem] = [vocabProblem(next.status), vocabProblem(next.priority)]

  const submit = (event: FormEvent): void => {
    event.preventDefault()
    if (statusProblem !== null || priorityProblem !== null) return
    // 変えたほうだけを送る。既定のままのほうまで、ファイルに書き固めない
    const change: TaskVocabChange = {}
    if (JSON.stringify(next.status) !== JSON.stringify(saved.status)) change.status = next.status
    if (JSON.stringify(next.priority) !== JSON.stringify(saved.priority)) change.priority = next.priority
    save.run(async () => {
      if (Object.keys(change).length === 0) return
      const vocab = await apiJson<TaskVocab>(tasksApi.vocab(), {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(change),
      })
      setSaved(vocab)
      replaceVocab(vocab)
    })
  }

  return (
    <form className="vocab-form" onSubmit={submit}>
      <h3>状態</h3>
      <p className="dialog-hint">「完了」を付けた状態を選ぶと、チェックも入ります</p>
      <Rows title="状態" rows={status} withDone onChange={(rows) => { save.touch(); setStatus(rows) }} />
      {statusProblem !== null && <p className="dialog-error" role="alert">{statusProblem}</p>}
      {statusProblem === null && !next.status.some((item) => item.done === true) && (
        <p className="dialog-warn">「完了」の状態が無いので、チェックを入れても状態は変わりません</p>
      )}
      <h3>優先度</h3>
      <Rows title="優先度" rows={priority} onChange={(rows) => { save.touch(); setPriority(rows) }} />
      {priorityProblem !== null && <p className="dialog-error" role="alert">{priorityProblem}</p>}
      <p className="dialog-hint vocab-note">「ファイルに書く値」を変えたり消したりしても、ノートに書いてある値は変わりません。名前だけなら、いつでも変えられます</p>
      <SaveActions save={save} disabled={statusProblem !== null || priorityProblem !== null} />
    </form>
  )
}

export function VocabSettings(): JSX.Element {
  const { mode } = useShell()
  const [vocab, setVocab] = useState<TaskVocab | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    apiJson<TaskVocab>(tasksApi.vocab()).then(
      (found) => { if (live) setVocab(found) },
      (cause: unknown) => { if (live) setError(cause instanceof Error ? cause.message : String(cause)) },
    )
    return () => { live = false }
  }, [])
  if (error !== null) return <p className="dialog-error" role="alert">{error}</p>
  if (vocab === null) return <p className="dialog-hint">読み込んでいます…</p>
  return <fieldset className="settings-fields" disabled={mode !== 'full'}><VocabForm initial={vocab} /></fieldset>
}

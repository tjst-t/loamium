import { useEffect, useId, useMemo, useState, type JSX, type KeyboardEvent, type ReactNode } from 'react'
import { X } from 'lucide-react'
import type { CommandParamType, FieldSpec } from '@loamium/shared'
import { useShell } from '../feature'

/** 値を聞く欄 1 つ。`string` は 1 行、`text` は複数行 */
export type Field = FieldSpec & { type: CommandParamType | 'tags' }

interface Options { options: string[]; truncated: boolean }
/** `optionsQuery` の候補を取る。`before` は手前の欄の値 */
type LoadOptions = (name: string, before: Record<string, string>) => Promise<Options>

interface Shared {
  fields: readonly Field[]
  values: Readonly<Record<string, string>>
  /** **呼ぶたびに作り直さないこと** (候補を取り直してしまう) */
  loadOptions: LoadOptions
  onChange: (name: string, value: string) => void
}

/**
 * ダイアログの中で値を聞く欄の並び。テンプレートとスマートコマンドで共通。
 * `problems` は欄の名前 → 直してほしいこと。
 */
export function Fields({ problems, ...shared }: Shared & { problems: Readonly<Record<string, string>> }): JSX.Element {
  return (
    <>
      {shared.fields.map((item, index) => <FieldRow key={item.name} {...shared} item={item} index={index} problem={problems[item.name]} />)}
    </>
  )
}

type Found = { state: 'none' | 'loading' } | ({ state: 'ready' } & Options) | { state: 'failed'; message: string }

/** `optionsQuery` の候補。手前の値が変わったら取り直す */
function useOptions({ fields, values, loadOptions }: Shared, index: number): Found {
  const item = fields[index]
  const name = item?.optionsQuery === undefined ? null : item.name
  const [found, setFound] = useState<Found>({ state: name === null ? 'none' : 'loading' })
  // クエリが `{{…}}` を含まなければ、ほかの欄を打っても結果は変わらない
  const before = item?.optionsQuery?.includes('{{') === true
    ? JSON.stringify(Object.fromEntries(fields.slice(0, index).map((other) => [other.name, values[other.name] ?? ''])))
    : '{}'

  useEffect(() => {
    if (name === null) return undefined
    let live = true
    const timer = setTimeout(() => {
      loadOptions(name, JSON.parse(before) as Record<string, string>).then(
        (body) => { if (live) setFound({ state: 'ready', ...body }) },
        (cause: unknown) => {
          if (live) setFound({ state: 'failed', message: cause instanceof Error ? cause.message : '候補を取れませんでした' })
        })
    }, before === '{}' ? 0 : 150)
    return () => { live = false; clearTimeout(timer) }
  }, [loadOptions, name, before])
  return found
}

function FieldRow({ item, index, problem, ...shared }: Shared & { item: Field; index: number; problem: string | undefined }): JSX.Element {
  const id = useId()
  const { notes } = useShell()
  const found = useOptions(shared, index)
  const { onChange } = shared
  const value = shared.values[item.name] ?? ''
  const set = (next: string): void => { onChange(item.name, next) }
  const options = found.state === 'ready' ? found.options : []
  const pickOnly = item.type === 'select' && options.length > 0
  const gone = pickOnly && value !== '' && !options.includes(value)

  // 手前の値を変えて選択肢が入れ替わったら、もう無い値を残さない
  useEffect(() => { if (gone) onChange(item.name, '') }, [gone, item.name, onChange])

  const title = item.label ?? item.name
  const label = <>{title}{item.required && <span className="is-required" title="必須">*</span>}</>
  const hints = (
    <>
      {found.state === 'loading' && <p className="dialog-hint">候補を探しています…</p>}
      {found.state === 'failed' && <p className="dialog-hint">候補を出せません ({found.message})。直接入力してください</p>}
      {found.state === 'ready' && options.length === 0 && <p className="dialog-hint">候補はありません。直接入力してください</p>}
      {found.state === 'ready' && found.truncated && <p className="dialog-hint">候補が多いため、{options.length} 件だけ出しています</p>}
      {problem !== undefined && <p className="dialog-error" role="alert">{problem}</p>}
    </>
  )

  if (item.type === 'boolean') {
    return (
      <div className="dialog-field">
        <div className="dialog-choices">
          <label><input type="checkbox" checked={value !== ''} onChange={(event) => { set(event.target.checked ? 'true' : '') }} />{title}</label>
        </div>
        {hints}
      </div>
    )
  }

  if (item.type === 'select' && item.optionsQuery === undefined && item.options !== undefined) {
    return (
      <div className="dialog-field" role="radiogroup" aria-labelledby={id}>
        <span id={id}>{label}</span>
        <div className="dialog-choices">
          {item.options.map((option) => (
            <label key={option}>
              <input type="radio" name={id} checked={option === value} onChange={() => { set(option) }} />{option}
            </label>
          ))}
        </div>
        {hints}
      </div>
    )
  }

  // 条件の無いノートの欄は、全部のノートから選べる。設定のフォルダは出さない
  const suggestions = item.type === 'note' && item.optionsQuery === undefined
    ? notes.filter((path) => !path.startsWith('system/')).map((path) => path.replace(/\.md$/i, '')) : options
  let input: ReactNode
  if (item.type === 'tags') input = <TagsInput id={id} value={value} onChange={set} />
  else if (item.type === 'text') {
    input = <textarea id={id} rows={3} value={value} aria-invalid={problem !== undefined} onChange={(event) => { set(event.target.value) }} />
  } else if (pickOnly) {
    input = (
      <select id={id} value={value} onChange={(event) => { set(event.target.value) }}>
        <option value="">選んでください</option>
        {options.map((option) => <option key={option}>{option}</option>)}
      </select>
    )
  } else {
    input = (
      <input
        id={id}
        type={item.type === 'date' ? 'date' : 'text'}
        {...(item.type === 'number' ? { inputMode: 'decimal' as const } : {})}
        autoComplete="off"
        value={value}
        aria-invalid={problem !== undefined}
        {...(suggestions.length === 0 ? {} : { list: `${id}-options` })}
        onChange={(event) => { set(event.target.value) }}
      />
    )
  }

  return (
    <div className="dialog-field">
      <span><label htmlFor={id}>{label}</label></span>
      {input}
      {!pickOnly && suggestions.length > 0 && (
        <datalist id={`${id}-options`}>{suggestions.map((option) => <option key={option} value={option} />)}</datalist>
      )}
      {hints}
    </div>
  )
}

/** いくつでも足せる欄。値は `a, b` の形で持つ。候補は vault のタグ */
function TagsInput({ id, value, onChange }: { id: string; value: string; onChange: (value: string) => void }): JSX.Element {
  const { tags: known } = useShell()
  const [draft, setDraft] = useState('')
  const tags = useMemo(() => value.split(',').map((tag) => tag.trim()).filter((tag) => tag !== ''), [value])

  const add = (): void => {
    const added = draft.split(',').map((tag) => tag.trim()).filter((tag) => tag !== '')
    if (added.length > 0) onChange([...new Set([...tags, ...added])].join(', '))
    setDraft('')
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.nativeEvent.isComposing) return
    // 打ちかけがあれば足すだけ。空なら、ほかの欄と同じく Enter で作成する
    if (event.key === 'Enter' && draft.trim() !== '') { event.preventDefault(); add() }
    if (event.key === 'Backspace' && draft === '' && tags.length > 0) onChange(tags.slice(0, -1).join(', '))
  }

  return (
    <div className="dialog-tags">
      {tags.map((tag) => (
        <span key={tag} className="property-chip">
          {tag}
          <button
            type="button"
            className="property-chip-remove"
            aria-label={`${tag} を外す`}
            onClick={() => { onChange(tags.filter((other) => other !== tag).join(', ')) }}
          >
            <X size={11} />
          </button>
        </span>
      ))}
      <input
        id={id}
        type="text"
        autoComplete="off"
        list={`${id}-tags`}
        value={draft}
        placeholder="入力して Enter で追加"
        onChange={(event) => { setDraft(event.target.value) }}
        onKeyDown={onKeyDown}
        onBlur={add}
      />
      <datalist id={`${id}-tags`}>{known.map((tag) => <option key={tag} value={tag} />)}</datalist>
    </div>
  )
}

import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type JSX, type KeyboardEvent } from 'react'
import { Command } from 'cmdk'
import { LayoutTemplate, X } from 'lucide-react'
import { apiJson } from '@loamium/ui/src/api'
import { Dialog } from '@loamium/ui/src/components/Dialog'
import { defineUiFeature, useShell } from '@loamium/ui/src/feature'
import { missingVars, previewTarget, templateScope, type TemplateVar } from '@loamium/shared'
import {
  templatesApi, type CreateRequest, type CreateResponse, type OptionsRequest, type OptionsResponse, type Template,
  type TemplateListResponse,
} from './contract'

/**
 * テンプレートからのノート作成 (task #23)。一覧から選ぶ → 変数を埋める → できたノートを開く。
 * 保存先の下見はサーバーと同じ関数 (shared) で作るので、出来上がりと食い違わない。
 */

type Step = { kind: 'pick' } | { kind: 'fill'; template: Template } | null

let step: Step = null
const listeners = new Set<() => void>()
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
function go(next: Step): void {
  step = next
  for (const listener of listeners) listener()
}

const post = <T,>(path: string, body: CreateRequest | OptionsRequest): Promise<T> => apiJson<T>(path, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
})
const messageOf = (error: unknown, fallback: string): string => (error instanceof Error ? error.message : fallback)

function Overlay(): JSX.Element | null {
  const current = useSyncExternalStore(subscribe, () => step)
  if (current === null) return null
  return current.kind === 'pick' ? <Picker /> : <FillDialog key={current.template.name} template={current.template} />
}

function Picker(): JSX.Element {
  const [templates, setTemplates] = useState<Template[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const close = (): void => { go(null) }

  // メニューから開くと、メニューが閉じるときに元のボタンへフォーカスを戻す。そのあとで取る
  useEffect(() => { input.current?.focus() }, [])
  useEffect(() => {
    let live = true
    apiJson<TemplateListResponse>(templatesApi.list()).then(
      (body) => { if (live) setTemplates(body.templates) },
      (cause: unknown) => { if (live) setError(messageOf(cause, '読み込めませんでした')) })
    return () => { live = false }
  }, [])

  return (
    <div
      className="palette-backdrop"
      onPointerDown={close}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
        event.preventDefault()
        event.stopPropagation()
        close()
      }}
    >
      <div className="palette" role="dialog" aria-label="テンプレートを選ぶ" onPointerDown={(event) => { event.stopPropagation() }}>
        <Command loop label="テンプレートを選ぶ">
          <div className="palette-input">
            <LayoutTemplate size={16} />
            <Command.Input ref={input} placeholder="テンプレートを選ぶ…" />
            <kbd>Esc</kbd>
          </div>
          <Command.List className="palette-list">
            {error !== null ? <div className="palette-empty">{error}</div>
              : templates === null ? <Command.Loading className="palette-empty">読み込み中…</Command.Loading>
                : (
                  <Command.Empty className="palette-empty">
                    {templates.length === 0
                      ? 'テンプレートがありません。system/templates/ に Markdown を置くと、ここに出ます'
                      : '当てはまるテンプレートはありません'}
                  </Command.Empty>
                )}
            {templates?.map((template) => (
              <Command.Item
                key={template.name}
                value={template.name}
                keywords={template.description === undefined ? [] : [template.description]}
                className="palette-item"
                onSelect={() => { go({ kind: 'fill', template }) }}
              >
                <LayoutTemplate size={14} />
                <span className="palette-item-body">
                  <span className="palette-item-title">{template.name}</span>
                  {template.description !== undefined && <span className="palette-item-snippet">{template.description}</span>}
                  <span className="palette-item-path">→ {previewTarget(template, templateScope(template, {}, new Date()))}</span>
                </span>
              </Command.Item>
            ))}
          </Command.List>
          <div className="palette-footer">
            <span className="palette-keys"><kbd>↑</kbd><kbd>↓</kbd> 選ぶ</span>
            <span className="palette-keys"><kbd>Enter</kbd> 次へ</span>
          </div>
        </Command>
      </div>
    </div>
  )
}

/** 最初から入れておく値。決まった選択肢は、既定値が無ければ先頭を選んでおく */
function initialValues(template: Template): Record<string, string> {
  const { vars } = templateScope(template, {}, new Date())
  return Object.fromEntries(template.vars.map((item) => {
    const value = vars[item.name] ?? ''
    return [item.name, value === '' && item.type === 'select' ? item.options?.[0] ?? '' : value]
  }))
}

function FillDialog({ template }: { template: Template }): JSX.Element {
  const { openNote } = useShell()
  const [values, setValues] = useState(() => initialValues(template))
  const [checked, setChecked] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const close = (): void => { go(null) }

  const scope = templateScope(template, { vars: values }, new Date())
  const missing = missingVars(template, values)

  const create = (event: FormEvent): void => {
    event.preventDefault()
    if (busy) return
    setChecked(true)
    if (missing.length > 0) return
    setBusy(true)
    setError(null)
    post<CreateResponse>(templatesApi.create(), { name: template.name, vars: values })
      .then(({ path }) => { close(); openNote(path) }, (cause: unknown) => {
        setBusy(false)
        setError(messageOf(cause, '作成できませんでした'))
      })
  }

  return (
    <Dialog title={template.name} onClose={close} {...(template.description === undefined ? {} : { sub: template.description })}>
      <form onSubmit={create} noValidate>
        <p className="template-target" aria-label="保存先">→ {previewTarget(template, scope)}</p>
        {template.vars.map((item, index) => (
          <VarField
            key={item.name}
            template={template}
            index={index}
            item={item}
            values={values}
            invalid={checked && missing.includes(item.name)}
            onChange={(value) => { setError(null); setValues((now) => ({ ...now, [item.name]: value })) }}
          />
        ))}
        {error !== null && <p className="dialog-error" role="alert">{error}</p>}
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={close}>キャンセル</button>
          <button type="submit" className="btn is-primary" autoFocus={template.vars.length === 0} disabled={busy}>作成</button>
        </div>
      </form>
    </Dialog>
  )
}

type Found = { state: 'none' | 'loading' } | ({ state: 'ready' } & OptionsResponse) | { state: 'failed'; message: string }

/** `optionsQuery` の候補。手前の変数が変わったら取り直す */
function useOptions(template: Template, index: number, values: Readonly<Record<string, string>>): Found {
  const item = template.vars[index]
  const name = item?.optionsQuery === undefined ? null : item.name
  const [found, setFound] = useState<Found>({ state: name === null ? 'none' : 'loading' })
  // クエリが `{{…}}` を含まなければ、ほかの欄を打っても結果は変わらない
  const before = item?.optionsQuery?.includes('{{') === true
    ? JSON.stringify(Object.fromEntries(template.vars.slice(0, index).map((other) => [other.name, values[other.name] ?? ''])))
    : '{}'

  useEffect(() => {
    if (name === null) return undefined
    let live = true
    const timer = setTimeout(() => {
      const vars = JSON.parse(before) as Record<string, string>
      post<OptionsResponse>(templatesApi.options(), { name: template.name, var: name, vars }).then(
        (body) => { if (live) setFound({ state: 'ready', ...body }) },
        (cause: unknown) => { if (live) setFound({ state: 'failed', message: messageOf(cause, '候補を取れませんでした') }) })
    }, before === '{}' ? 0 : 150)
    return () => { live = false; clearTimeout(timer) }
  }, [template.name, name, before])
  return found
}

function VarField({ template, index, item, values, invalid, onChange }: {
  template: Template
  index: number
  item: TemplateVar
  values: Readonly<Record<string, string>>
  invalid: boolean
  onChange: (value: string) => void
}): JSX.Element {
  const id = useId()
  const found = useOptions(template, index, values)
  const value = values[item.name] ?? ''
  const options = found.state === 'ready' ? found.options : []
  const pickOnly = item.type === 'select' && options.length > 0
  const gone = pickOnly && value !== '' && !options.includes(value)

  // 手前の変数を変えて選択肢が入れ替わったら、もう無い値を残さない
  useEffect(() => { if (gone) onChange('') }, [gone, onChange])

  const label = <>{item.label ?? item.name}{item.required && <span className="is-required" title="必須">*</span>}</>
  const notes = (
    <>
      {found.state === 'loading' && <p className="dialog-hint">候補を探しています…</p>}
      {found.state === 'failed' && <p className="dialog-hint">候補を出せません ({found.message})。直接入力してください</p>}
      {found.state === 'ready' && options.length === 0 && <p className="dialog-hint">候補はありません。直接入力してください</p>}
      {found.state === 'ready' && found.truncated && <p className="dialog-hint">候補が多いため、{options.length} 件だけ出しています</p>}
      {invalid && <p className="dialog-error" role="alert">{item.label ?? item.name}を入れてください</p>}
    </>
  )

  if (item.type === 'select' && item.optionsQuery === undefined && item.options !== undefined) {
    return (
      <div className="dialog-field" role="radiogroup" aria-labelledby={id}>
        <span id={id}>{label}</span>
        <div className="dialog-choices">
          {item.options.map((option) => (
            <label key={option}>
              <input type="radio" name={id} checked={option === value} onChange={() => { onChange(option) }} />{option}
            </label>
          ))}
        </div>
        {notes}
      </div>
    )
  }

  return (
    <div className="dialog-field">
      <span><label htmlFor={id}>{label}</label></span>
      {item.type === 'tags' ? <TagsInput id={id} value={value} onChange={onChange} />
        : pickOnly ? (
          <select id={id} value={value} onChange={(event) => { onChange(event.target.value) }}>
            <option value="">選んでください</option>
            {options.map((option) => <option key={option}>{option}</option>)}
          </select>
        ) : (
          <input
            id={id}
            type={item.type === 'date' ? 'date' : 'text'}
            autoComplete="off"
            value={value}
            aria-invalid={invalid}
            {...(options.length === 0 ? {} : { list: `${id}-options` })}
            onChange={(event) => { onChange(event.target.value) }}
          />
        )}
      {!pickOnly && options.length > 0 && (
        <datalist id={`${id}-options`}>{options.map((option) => <option key={option} value={option} />)}</datalist>
      )}
      {notes}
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

export default defineUiFeature({
  name: 'templates',
  requires: 'templates',
  newNote: { label: 'テンプレートから', icon: <LayoutTemplate size={14} />, run: () => { go({ kind: 'pick' }) } },
  overlay: () => <Overlay />,
  commands: () => [
    { id: 'templates.create', title: 'テンプレートからノートを作成', welcome: true, run: () => { go({ kind: 'pick' }) } },
  ],
})

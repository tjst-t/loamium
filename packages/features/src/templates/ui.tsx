import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type JSX } from 'react'
import { Command } from 'cmdk'
import { LayoutTemplate } from 'lucide-react'
import { apiJson } from '@loamium/ui/src/api'
import { Dialog } from '@loamium/ui/src/components/Dialog'
import { Fields } from '@loamium/ui/src/components/Fields'
import { defineUiFeature, useShell } from '@loamium/ui/src/feature'
import { missingVars, previewTarget, templateScope } from '@loamium/shared'
import {
  templatesApi, type CreateRequest, type CreateResponse, type OptionsRequest, type OptionsResponse, type Template,
  type TemplateListResponse,
} from './contract'
import { TemplatesSettings } from './settings'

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
                      ? 'テンプレートがありません。設定の「テンプレート」で作ると、ここに出ます'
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
  // テンプレートの text は 1 行 (スマートコマンドの text は複数行)
  const fields = template.vars.map((item) => ({ ...item, type: item.type === 'text' ? 'string' as const : item.type }))
  const onChange = useCallback((name: string, value: string) => {
    setError(null)
    setValues((now) => ({ ...now, [name]: value }))
  }, [])
  const loadOptions = useCallback((name: string, vars: Record<string, string>) =>
    post<OptionsResponse>(templatesApi.options(), { name: template.name, var: name, vars }), [template.name])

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
        <Fields
          fields={fields}
          values={values}
          problems={checked ? Object.fromEntries(missing.map((name) => [name, `${fields.find((item) => item.name === name)?.label ?? name}を入れてください`])) : {}}
          loadOptions={loadOptions}
          onChange={onChange}
        />
        {error !== null && <p className="dialog-error" role="alert">{error}</p>}
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={close}>キャンセル</button>
          <button type="submit" className="btn is-primary" autoFocus={template.vars.length === 0} disabled={busy}>作成</button>
        </div>
      </form>
    </Dialog>
  )
}

export default defineUiFeature({
  name: 'templates',
  requires: 'templates',
  newNote: { label: 'テンプレートから', icon: <LayoutTemplate size={14} />, run: () => { go({ kind: 'pick' }) } },
  overlay: () => <Overlay />,
  settings: [
    { id: 'templates', title: 'テンプレート', icon: <LayoutTemplate size={16} />, sub: '決まった形のノートを作るための雛形です。', render: () => <TemplatesSettings /> },
  ],
  commands: () => [
    { id: 'templates.create', title: 'テンプレートからノートを作成', welcome: true, run: () => { go({ kind: 'pick' }) } },
  ],
})

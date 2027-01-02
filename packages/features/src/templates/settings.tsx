import { useEffect, useState, type JSX } from 'react'
import { createPortal } from 'react-dom'
import { CalendarDays, LayoutTemplate, Plus, Trash2 } from 'lucide-react'
import { JOURNAL_TEMPLATE, TEMPLATE_DIR } from '@loamium/shared'
import { apiJson, createNote } from '@loamium/ui/src/api'
import { ConfirmDialog, NameDialog } from '@loamium/ui/src/components/Dialog'
import { DefinitionList, type DefinitionRow } from '@loamium/ui/src/components/DefinitionList'
import { useShell } from '@loamium/ui/src/feature'
import { useVaultRevision } from '@loamium/ui/src/vault-events'
import { templatesApi, type TemplateListResponse, type TemplateSummary } from './contract'

/** 設定の画面の「テンプレート」(task #86)。中身は普通のノートなので、直すのはいつものエディタでする */

const pathOf = (name: string): string => `${TEMPLATE_DIR}/${name}.md`
const messageOf = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause))

/** 変数と保存先の書き方が見える、そのまま使える雛形 */
const STARTER = `---
loamium-template:
  description: ""
  target: "{{タイトル}}"
  vars:
    - { name: タイトル, type: text, required: true }
---
# {{タイトル}}

`
const JOURNAL_STARTER = `---
loamium-template: {}
---
# {{date:YYYY-MM-DD}}

`

export function TemplatesSettings(): JSX.Element {
  const { mode, notes, openNote, deleteEntry } = useShell()
  const revision = useVaultRevision()
  const [templates, setTemplates] = useState<TemplateSummary[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [dialog, setDialog] = useState<{ kind: 'create' } | { kind: 'delete'; name: string } | null>(null)

  // 消したあとは notes が変わる。外で変わったものは revision で分かる
  useEffect(() => {
    let live = true
    apiJson<TemplateListResponse>(templatesApi.list()).then(
      (body) => { if (live) setTemplates(body.templates) },
      (cause: unknown) => { if (live) setError(messageOf(cause)) })
    return () => { live = false }
  }, [revision, notes])

  const close = (): void => { setDialog(null) }
  const create = (path: string, body: string): void => {
    setError(null)
    createNote(path, body).then(() => { openNote(path) }, (cause: unknown) => { setError(messageOf(cause)) })
  }
  const actionsFor = (name: string): JSX.Element => (
    <>
      <button type="button" className="btn" aria-label={`${name} を編集`} onClick={() => { openNote(pathOf(name)) }}>編集</button>
      <button type="button" className="icon-button" aria-label={`${name} を削除`} title="削除" onClick={() => { setDialog({ kind: 'delete', name }) }}><Trash2 size={15} /></button>
    </>
  )
  const hasJournal = notes.includes(JOURNAL_TEMPLATE)
  const rows: DefinitionRow[] = [
    {
      id: 'journal',
      icon: <CalendarDays size={14} />,
      name: 'ジャーナル',
      sub: hasJournal ? '新しい日を作るときに、自動で使います' : 'まだありません。作ると、新しい日を作るときに自動で使います',
      actions: hasJournal ? actionsFor('journal')
        : <button type="button" className="btn" aria-label="ジャーナルのテンプレートを作る" onClick={() => { create(JOURNAL_TEMPLATE, JOURNAL_STARTER) }}>作る</button>,
    },
    ...(templates ?? []).filter(({ name }) => name !== 'journal').map((item) => ({
      id: `template:${item.name}`, icon: <LayoutTemplate size={14} />, name: item.name, sub: item.description, problem: item.problem, actions: actionsFor(item.name),
    })),
  ]

  return (
    <fieldset className="settings-fields" disabled={mode !== 'full'}>
      {error !== null && <p className="dialog-error" role="alert">{error}</p>}
      {templates === null ? error === null && <p className="dialog-hint">読み込んでいます…</p> : <DefinitionList label="テンプレート" rows={rows} empty="" />}
      <button type="button" className="btn" onClick={() => { setDialog({ kind: 'create' }) }}><Plus size={14} />テンプレートを作る</button>
      <p className="dialog-hint">「編集」はノートとして開きます。作ったノートは、あとからテンプレートを変えても変わりません</p>
      {dialog !== null && createPortal(dialog.kind === 'create'
        ? (
            <NameDialog
              title="テンプレートを作る"
              sub={`${TEMPLATE_DIR}/ に作り、ノートとして開きます。`}
              initial=""
              placeholder="テンプレートの名前"
              confirmLabel="作成"
              onClose={close}
              onConfirm={(name) => { close(); create(pathOf(name.replace(/\.md$/i, '')), STARTER) }}
            />
          )
        : (
            <ConfirmDialog
              title="テンプレートを削除"
              sub={pathOf(dialog.name)}
              message="テンプレートだけを削除します。これまでに作ったノートは消えません。"
              confirmLabel="削除する"
              onClose={close}
              onConfirm={() => { close(); deleteEntry({ name: `${dialog.name}.md`, path: pathOf(dialog.name), type: 'note' }) }}
            />
          ), document.body)}
    </fieldset>
  )
}

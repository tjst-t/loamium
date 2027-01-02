import { useCallback, useEffect, useState, type JSX } from 'react'
import { createPortal } from 'react-dom'
import { Plus, SquareTerminal, Trash2 } from 'lucide-react'
import { apiJson } from '@loamium/ui/src/api'
import { DefinitionList } from '@loamium/ui/src/components/DefinitionList'
import { ConfirmDialog } from '@loamium/ui/src/components/Dialog'
import { useShell } from '@loamium/ui/src/feature'
import { useVaultRevision } from '@loamium/ui/src/vault-events'
import { commandsApi, type CommandListResponse, type CommandSummary } from './contract'
import { CommandEditor, loadYaml, sourceOf, type Editing } from './editor'

/** 設定の画面の「スマートコマンド」(task #86)。編集の画面は editor.tsx */

const STARTER = `name: メモを残す
description: 今日のジャーナルに 1 行足す
params:
  - name: memo
    type: text
    label: メモ
    required: true
steps:
  - kind: journal-append
    section: メモ
    content: "- {{memo}}"
`

const messageOf = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause))

/** `run` は保存したものを実行する (値を聞く画面と結果の知らせは ui.tsx) */
export function CommandsSettings({ run }: { run: (command: CommandSummary, openNote: (path: string) => void) => void }): JSX.Element {
  const { mode, openNote } = useShell()
  const revision = useVaultRevision()
  const [commands, setCommands] = useState<CommandSummary[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState<Editing | null>(null)
  const [deleting, setDeleting] = useState<CommandSummary | null>(null)

  const load = useCallback(() => {
    apiJson<CommandListResponse>(commandsApi.list()).then((body) => { setCommands(body.commands) }, (cause: unknown) => { setError(messageOf(cause)) })
  }, [])
  useEffect(load, [load, revision])

  const edit = (command: CommandSummary | null): void => {
    setError(null)
    Promise.all([command === null ? STARTER : sourceOf(command.path), loadYaml()])
      .then(([source, yaml]) => { setEditing({ command, source, yaml }) }, (cause: unknown) => { setError(messageOf(cause)) })
  }
  const start = (command: CommandSummary): void => {
    if (command.problem === undefined) run(command, openNote)
    else setError(`${command.name}: 保存しましたが、実行できません。${command.problem}`)
  }
  const remove = (command: CommandSummary): void => {
    setDeleting(null)
    setError(null)
    apiJson(commandsApi.definition(command.id), { method: 'DELETE' }).then(load, (cause: unknown) => { setError(messageOf(cause)) })
  }

  return (
    <fieldset className="settings-fields" disabled={mode !== 'full'}>
      {error !== null && <p className="dialog-error" role="alert">{error}</p>}
      {commands === null ? error === null && <p className="dialog-hint">読み込んでいます…</p> : (
        <DefinitionList
          label="スマートコマンド"
          empty="まだありません。作ると、Ctrl+K の一覧に出ます"
          rows={commands.map((command) => ({
            id: command.id,
            icon: <SquareTerminal size={14} />,
            name: command.name,
            sub: command.description,
            problem: command.problem,
            actions: (
              <>
                <button type="button" className="btn" aria-label={`${command.name} を編集`} onClick={() => { edit(command) }}>編集</button>
                <button type="button" className="icon-button" aria-label={`${command.name} を削除`} title="削除" onClick={() => { setDeleting(command) }}><Trash2 size={15} /></button>
              </>
            ),
          }))}
        />
      )}
      <button type="button" className="btn" onClick={() => { edit(null) }}><Plus size={14} />スマートコマンドを作る</button>
      {editing !== null && createPortal(
        <CommandEditor {...editing} onRun={start} onSaved={() => { setEditing(null); load() }} onClose={() => { setEditing(null) }} />, document.body)}
      {deleting !== null && createPortal(
        <ConfirmDialog
          title="スマートコマンドを削除"
          sub={deleting.path}
          message="定義だけを削除します。これまでに書き込んだノートは消えません。"
          confirmLabel="削除する"
          onClose={() => { setDeleting(null) }}
          onConfirm={() => { remove(deleting) }}
        />, document.body)}
    </fieldset>
  )
}

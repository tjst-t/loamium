import { useCallback, useEffect, useState, type JSX } from 'react'
import { createPortal } from 'react-dom'
import { Plus, SquareTerminal, Trash2 } from 'lucide-react'
import { apiJson, apiResponse, fileUrl } from '@loamium/ui/src/api'
import { DefinitionList } from '@loamium/ui/src/components/DefinitionList'
import { ConfirmDialog, Dialog } from '@loamium/ui/src/components/Dialog'
import { SaveActions, useSave } from '@loamium/ui/src/components/SaveForm'
import { useShell } from '@loamium/ui/src/feature'
import { useVaultRevision } from '@loamium/ui/src/vault-events'
import { commandsApi, type CommandListResponse, type CommandSummary, type SaveRequest } from './contract'
import { FIELDS, LABELS, STEP_KINDS } from './labels'

/** 設定の画面の「スマートコマンド」(task #86)。定義は YAML のまま直し、読めないものはサーバーが断る */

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
const sourceOf = async (path: string): Promise<string> => (await apiResponse(fileUrl(path), { cache: 'no-store' })).text()

interface Editing { command: CommandSummary | null; source: string }

function CommandEditor({ command, source: first, onSaved, onClose }: Editing & { onSaved: () => void; onClose: () => void }): JSX.Element {
  const [id, setId] = useState('')
  const [source, setSource] = useState(first)
  const [leaving, setLeaving] = useState(false)
  const save = useSave(onSaved)
  const dirty = source !== first || id !== ''
  // 枠の外を押しただけで、書いたものを失わせない
  const close = (): void => { if (dirty) setLeaving(true); else onClose() }

  const submit = (): void => {
    setLeaving(false)
    save.run(async () => {
      if (command !== null && await sourceOf(command.path) !== first) {
        throw new Error('開いている間に、ほかで書き換えられました。書いたものを控えてから、開き直してください')
      }
      const body: SaveRequest = { source, ...(command === null ? {} : { overwrite: true }) }
      await apiJson<CommandSummary>(commandsApi.definition(command?.id ?? id.trim()), {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      })
    })
  }

  return (
    <Dialog
      title={command === null ? 'スマートコマンドを作る' : 'スマートコマンドを直す'}
      sub={command?.path ?? 'system/commands/ に保存します。'}
      onClose={close}
    >
      <form className="source-form" onSubmit={(event) => { event.preventDefault(); submit() }}>
        {command === null && (
          <label className="dialog-field">
            <span>ファイル名</span>
            <input type="text" autoFocus value={id} placeholder="add-memo" onChange={(event) => { setId(event.target.value) }} />
          </label>
        )}
        <label className="dialog-field">
          <span>定義 (YAML)</span>
          <textarea
            className="mono"
            rows={15}
            wrap="off"
            spellCheck={false}
            autoCapitalize="off"
            autoFocus={command !== null}
            value={source}
            onChange={(event) => { setSource(event.target.value); setLeaving(false) }}
          />
        </label>
        <details className="source-help">
          <summary>steps に書ける手順</summary>
          <dl>
            {STEP_KINDS.map((kind) => <div key={kind}><dt><code>{kind}</code> {LABELS[kind]}</dt><dd><code>{FIELDS[kind]}</code></dd></div>)}
          </dl>
          <p className="dialog-hint">「/」の後ろは省ける欄です。params の type は string・text・date・select・note・boolean・number</p>
        </details>
        {leaving && (
          <div className="dialog-warn" role="alert">
            まだ保存していません。<button type="button" className="btn" onClick={onClose}>保存せずに閉じる</button>
          </div>
        )}
        <SaveActions save={save} disabled={command === null && id.trim() === ''} onClose={close} />
      </form>
    </Dialog>
  )
}

export function CommandsSettings(): JSX.Element {
  const { mode } = useShell()
  const revision = useVaultRevision()
  const [commands, setCommands] = useState<CommandSummary[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState<Editing | null>(null)
  const [deleting, setDeleting] = useState<CommandSummary | null>(null)

  const load = useCallback(() => {
    apiJson<CommandListResponse>(commandsApi.list()).then((body) => { setCommands(body.commands) }, (cause: unknown) => { setError(messageOf(cause)) })
  }, [])
  useEffect(load, [load, revision])

  const edit = (command: CommandSummary): void => {
    setError(null)
    sourceOf(command.path).then((source) => { setEditing({ command, source }) }, (cause: unknown) => { setError(messageOf(cause)) })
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
      <button type="button" className="btn" onClick={() => { setEditing({ command: null, source: STARTER }) }}><Plus size={14} />スマートコマンドを作る</button>
      {editing !== null && createPortal(
        <CommandEditor {...editing} onSaved={() => { setEditing(null); load() }} onClose={() => { setEditing(null) }} />, document.body)}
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

import { useCallback, useEffect, useState, useSyncExternalStore, type FormEvent, type JSX } from 'react'
import { Check, CircleDashed, X } from 'lucide-react'
import { commandValues, invalidParams, type CommandStepKind } from '@loamium/shared'
import { apiJson } from '@loamium/ui/src/api'
import { Dialog } from '@loamium/ui/src/components/Dialog'
import { Fields } from '@loamium/ui/src/components/Fields'
import { drafts } from '@loamium/ui/src/drafts'
import { defineUiFeature, useShell } from '@loamium/ui/src/feature'
import {
  commandsApi, type CommandListResponse, type CommandSummary, type OptionsRequest, type RunRequest, type RunResponse, type StepResult,
} from './contract'

/**
 * スマートコマンド (task #26)。一覧は Ctrl+K のパレットが出し、ここは値を聞いて実行し、結果を知らせる。
 */

interface State {
  /** 値を聞いている (または失敗を見せている) コマンド */
  form: { command: CommandSummary; failure?: Failure } | null
  /** 終わったことの知らせ */
  notice: { text: string; path?: string } | null
}
interface Failure { message: string; results: StepResult[] }

let state: State = { form: null, notice: null }
const listeners = new Set<() => void>()
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
function set(next: Partial<State>): void {
  state = { ...state, ...next }
  for (const listener of listeners) listener()
}

const post = <T,>(path: string, body: RunRequest | OptionsRequest): Promise<T> => apiJson<T>(path, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
})

/** 知らせを出しておく時間 */
const NOTICE_MS = 7000

/** 実行する。終わったら知らせを出して null、だめなら理由を返す */
async function execute(
  command: CommandSummary, params: Record<string, string>, openNote: (path: string) => void,
): Promise<Failure | null> {
  let response: RunResponse
  try {
    // 書きかけを先に保存する。開いているノートに足すコマンドと食い違わせない
    await drafts.flushAll()
    response = await post<RunResponse>(commandsApi.run(), { id: command.id, params })
  } catch (error: unknown) {
    return { message: error instanceof Error ? error.message : '実行できませんでした', results: [] }
  }
  if (!response.ok) {
    return { message: '途中で止まりました。終わった手順は元に戻りません。もう一度実行すると、最初の手順からやり直します', results: response.results }
  }
  const path = response.open ?? response.results.findLast((item) => item.status === 'done')?.path
  const done = path === undefined ? `${command.name}: 条件に合う手順がなく、何も変えていません` : `${command.name}: 終わりました`
  set({ form: null, notice: { text: done, ...(path === undefined || response.open !== undefined ? {} : { path }) } })
  if (response.open !== undefined) openNote(response.open)
  return null
}

const LABELS: Record<CommandStepKind, string> = {
  'journal-append': 'ジャーナルに追記', 'note-append': 'ノートに追記', 'note-create': 'ノートを作成',
  'template-instantiate': 'テンプレートから作成', 'prop-set': 'プロパティを変更', 'note-patch': '文字を置き換え', 'agent-run': 'AI に任せる',
}
const STATUS: Record<StepResult['status'], string> = {
  done: '', skipped: '条件に合わないので飛ばしました', failed: '失敗しました', waiting: '行っていません',
}

function FailureView({ failure }: { failure: Failure }): JSX.Element {
  return (
    <>
      <p className="dialog-error" role="alert">{failure.message}</p>
      {failure.results.length > 0 && (
        <ol className="step-list">
          {failure.results.map((item, index) => (
            <li key={index} className={`is-${item.status}`}>
              {item.status === 'done' ? <Check size={14} /> : item.status === 'failed' ? <X size={14} /> : <CircleDashed size={14} />}
              <span>{LABELS[item.kind]}<small>{item.path ?? item.message ?? STATUS[item.status]}</small></span>
            </li>
          ))}
        </ol>
      )}
    </>
  )
}

/** 最初から入れておく値。必須なら、選択肢は先頭、ノートはいま開いているもの */
function initialValues(command: CommandSummary, currentPath: string | null): Record<string, string> {
  const values = commandValues(command.params, {}, new Date())
  return Object.fromEntries(command.params.map((item) => {
    const value = values[item.name] ?? ''
    if (item.type === 'boolean') return [item.name, ['', 'false', '0'].includes(value.trim()) ? '' : 'true']
    if (value !== '') return [item.name, value]
    if (item.type === 'select') return [item.name, item.required ? item.options?.[0] ?? '' : '']
    const current = item.type === 'note' && item.required && item.optionsQuery === undefined ? currentPath : null
    return [item.name, current?.replace(/\.md$/i, '') ?? '']
  }))
}

function RunDialog({ command, failure: first }: { command: CommandSummary; failure?: Failure | undefined }): JSX.Element {
  const { openNote, currentPath } = useShell()
  const [values, setValues] = useState(() => initialValues(command, currentPath))
  const [checked, setChecked] = useState(false)
  const [failure, setFailure] = useState<Failure | null>(first ?? null)
  const [busy, setBusy] = useState(false)
  const close = (): void => { set({ form: null }) }
  const invalid = invalidParams(command.params, values)
  const loadOptions = useCallback((param: string, params: Record<string, string>) =>
    post<{ options: string[]; truncated: boolean }>(commandsApi.options(), { id: command.id, param, params }), [command.id])
  const onChange = useCallback((name: string, value: string) => {
    setFailure(null)
    setValues((now) => ({ ...now, [name]: value }))
  }, [])

  const submit = (event: FormEvent): void => {
    event.preventDefault()
    if (busy) return
    setChecked(true)
    if (invalid.length > 0) return
    setBusy(true)
    setFailure(null)
    void execute(command, values, openNote).then((result) => {
      if (result === null) return // 閉じている
      setBusy(false)
      setFailure(result)
    })
  }

  return (
    <Dialog title={command.name} onClose={close} {...(command.description === undefined ? {} : { sub: command.description })}>
      <form
        onSubmit={submit}
        noValidate
        onKeyDown={(event) => {
          // 複数行の欄では Enter が改行になるので、Ctrl (Cmd) + Enter でも実行できるようにする
          if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.nativeEvent.isComposing) return
          event.preventDefault()
          event.currentTarget.requestSubmit()
        }}
      >
        <Fields
          fields={command.params}
          values={values}
          problems={checked ? Object.fromEntries(invalid.map((item) => [item.name, item.message])) : {}}
          loadOptions={loadOptions}
          onChange={onChange}
        />
        {command.params.some((item) => item.type === 'text') && <p className="dialog-hint"><kbd>Ctrl</kbd>+<kbd>Enter</kbd> で実行</p>}
        {failure !== null && <FailureView failure={failure} />}
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={close}>{failure === null ? 'キャンセル' : '閉じる'}</button>
          <button type="submit" className="btn is-primary" disabled={busy}>
            {busy ? '実行中…' : failure === null ? '実行' : 'もう一度実行'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

function Notice({ notice }: { notice: NonNullable<State['notice']> }): JSX.Element {
  const { openNote, currentPath } = useShell()
  const close = (): void => { set({ notice: null }) }
  const { path } = notice
  useEffect(() => {
    const timer = setTimeout(() => { set({ notice: null }) }, NOTICE_MS)
    return () => { clearTimeout(timer) }
  }, [notice])

  return (
    <div className="notice" role="status">
      <span>{notice.text}</span>
      {path !== undefined && path !== currentPath && (
        <button type="button" className="btn" onClick={() => { close(); openNote(path) }}>開く</button>
      )}
      <button type="button" className="icon-button" aria-label="閉じる" onClick={close}><X size={14} /></button>
    </div>
  )
}

function Overlay(): JSX.Element {
  const { form, notice } = useSyncExternalStore(subscribe, () => state)
  return (
    <>
      {form !== null && <RunDialog key={form.command.id} command={form.command} failure={form.failure} />}
      {notice !== null && <Notice notice={notice} />}
    </>
  )
}

/** 聞くことがなければすぐ実行する。失敗したときだけ画面を出す */
function start(command: CommandSummary, openNote: (path: string) => void): void {
  set({ notice: null })
  if (command.params.length > 0) { set({ form: { command } }); return }
  void execute(command, {}, openNote).then((failure) => {
    if (failure !== null) set({ form: { command, failure } })
  })
}

export default defineUiFeature({
  name: 'commands',
  requires: 'commands',
  overlay: () => <Overlay />,
  loadCommands: async (shell) => {
    const { commands } = await apiJson<CommandListResponse>(commandsApi.list())
    return commands.map((command) => ({
      id: `smart:${command.id}`,
      title: command.name,
      ...(command.description === undefined ? {} : { description: command.description }),
      ...(command.problem === undefined ? {} : { disabled: command.problem }),
      run: () => { shell.dismiss(); start(command, shell.openNote) },
    }))
  },
})

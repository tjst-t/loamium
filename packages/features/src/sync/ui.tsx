import { useEffect, useState, useSyncExternalStore, type FormEvent, type JSX } from 'react'
import { CloudSync } from 'lucide-react'
import { apiJson } from '@loamium/ui/src/api'
import { Dialog } from '@loamium/ui/src/components/Dialog'
import { drafts } from '@loamium/ui/src/drafts'
import { defineUiFeature, useShell } from '@loamium/ui/src/feature'
import { vaultEvents } from '@loamium/ui/src/vault-events'
import { needsHand, syncApi, type SyncConfigRequest, type SyncProblem, type SyncResult, type SyncStatus } from './contract'

interface State {
  open: boolean
  status: SyncStatus | null
  /** この画面から頼んだ同期が終わっていない */
  busy: boolean
  /** サーバーに届かなかった・断られた */
  error: string | null
}

/** これより前に同期していたら、画面に戻ったときに同期する */
const RESUME_MS = 60_000
/** 自動の同期はサーバーが進めるので、印が古くならないように見にいく */
const POLL_MS = 30_000

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** 同期の様子。バーの印とダイアログが同じものを見る */
export class SyncStore {
  private state: State = { open: false, status: null, busy: false, error: null }
  private listeners = new Set<() => void>()
  readonly get = (): State => this.state
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  private set(change: Partial<State>): void {
    this.state = { ...this.state, ...change }
    for (const listener of this.listeners) listener()
  }

  open(): void {
    this.set({ open: true, error: null })
    void this.load()
  }
  close(): void { this.set({ open: false }) }
  /** ダイアログを開いて、できる状態ならそのまま同期する */
  async start(): Promise<void> {
    this.set({ open: true, error: null })
    await this.load()
    if (this.state.status?.ready === true) await this.now()
  }

  async load(): Promise<void> {
    try {
      this.set({ status: await apiJson<SyncStatus>(syncApi.status()) })
    } catch { /* つながらないときは前の表示のまま。本文の側が知らせる */ }
  }

  async now(): Promise<void> {
    if (this.state.busy) return
    this.set({ busy: true, error: null })
    try {
      // 打ったばかりの文も送る
      if (!await drafts.flushAll()) throw new Error('保存できていないノートがあります。先にそちらを直してから、もう一度同期してください')
      const { pulled } = await apiJson<SyncResult>(syncApi.now(), { method: 'POST' })
      for (const path of pulled) vaultEvents.touch(path)
    } catch (error: unknown) {
      this.set({ error: messageOf(error) })
    }
    await this.load()
    this.set({ busy: false })
  }

  /** 画面に戻ってきたとき。自動なら、ほかの端末の変更を受け取っておく */
  async resume(): Promise<void> {
    await this.load()
    const { status } = this.state
    if (status === null || !status.auto || !status.ready || status.running) return
    if (status.last?.problem !== undefined && needsHand(status.last.problem)) return
    if (status.lastSyncAt !== null && Date.now() - Date.parse(status.lastSyncAt) < RESUME_MS) return
    await this.now()
  }

  /** 保存できたら true */
  async configure(change: SyncConfigRequest): Promise<boolean> {
    this.set({ error: null })
    try {
      this.set({
        status: await apiJson<SyncStatus>(syncApi.config(), {
          method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(change),
        }),
      })
      return true
    } catch (error: unknown) {
      this.set({ error: messageOf(error) })
      return false
    }
  }
}

export const syncStore = new SyncStore()
const useSync = (): State => useSyncExternalStore(syncStore.subscribe, syncStore.get)

/** 直さないと進まないもの。準備ができていないだけなら、印は出さない */
const troubleOf = ({ status }: State): SyncProblem | null => status?.last?.problem ?? null

export function SyncButton(): JSX.Element {
  const state = useSync()
  const { mode } = useShell()
  const auto = state.status?.auto === true && mode === 'full'
  useEffect(() => {
    if (!auto) return
    const visible = (): boolean => document.visibilityState === 'visible'
    const onVisibility = (): void => { if (visible()) void syncStore.resume() }
    const timer = setInterval(() => { if (visible()) void syncStore.load() }, POLL_MS)
    document.addEventListener('visibilitychange', onVisibility)
    onVisibility()
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [auto])
  // 保存・外からの変更・同期の終わりのどれでも、ここで数え直す
  useEffect(() => {
    void syncStore.load()
    return vaultEvents.subscribe(() => { void syncStore.load() })
  }, [])
  const { status, busy } = state
  const waiting = status?.ready === true && (status.changed > 0 || status.unsent > 0)
  const label = busy || status?.running === true ? '同期しています'
    : troubleOf(state) !== null ? '同期できていません' : waiting ? '同期 (送っていない変更があります)' : '同期'
  return (
    <button
      type="button"
      className={`icon-button sync-button${busy ? ' is-busy' : ''}${troubleOf(state) !== null ? ' is-trouble' : waiting ? ' is-waiting' : ''}`}
      aria-label={label}
      title={label}
      onClick={() => { syncStore.open() }}
    >
      <CloudSync size={16} />
    </button>
  )
}

const when = (iso: string): string => new Date(iso).toLocaleString('ja-JP', { dateStyle: 'medium', timeStyle: 'short' })

function Trouble({ problem, conflicts, onOpen }: { problem: SyncProblem; conflicts: readonly string[]; onOpen: (path: string) => void }): JSX.Element {
  return (
    <div className="dialog-warn" role="alert">
      {problem.message}
      {conflicts.length > 0 && (
        <ul className="sync-files">
          {conflicts.map((path) => (
            <li key={path}>{path.endsWith('.md') ? <button type="button" onClick={() => { onOpen(path) }}>{path}</button> : path}</li>
          ))}
        </ul>
      )}
      {problem.detail !== undefined && <details><summary>git の出した文</summary><pre>{problem.detail}</pre></details>}
    </div>
  )
}

function ConfigForm({ status, onDone }: { status: SyncStatus; onDone: () => void }): JSX.Element {
  const [url, setUrl] = useState(status.remoteUrl)
  const [token, setToken] = useState('')
  const [clear, setClear] = useState(false)
  const [saving, setSaving] = useState(false)
  const submit = (event: FormEvent): void => {
    event.preventDefault()
    setSaving(true)
    const change: SyncConfigRequest = {
      // 変えていないのに送ると、伏せてある部分をそのまま書き戻してしまう
      ...(url.trim() === status.remoteUrl && url.trim() !== '' ? {} : { remoteUrl: url }),
      ...(clear ? { token: '' } : token === '' ? {} : { token }),
    }
    void syncStore.configure(change).then((ok) => { setSaving(false); if (ok) onDone() })
  }
  return (
    <form onSubmit={submit}>
      <label className="dialog-field">
        <span>同期先の URL</span>
        <input type="text" autoFocus autoComplete="off" spellCheck={false} value={url} placeholder="https://github.com/名前/vault.git" onChange={(event) => { setUrl(event.target.value) }} />
      </label>
      <label className="dialog-field">
        <span>アクセストークン</span>
        <input
          type="password" autoComplete="off" value={token} disabled={clear || status.tokenFromEnv}
          placeholder={status.tokenFromEnv ? '環境変数で設定済み' : status.hasToken ? '保存済み (変えるときだけ入力)' : '要らなければ空のまま'}
          onChange={(event) => { setToken(event.target.value) }}
        />
      </label>
      <p className="dialog-hint">このマシンで git push が通るなら要りません。https の同期先にだけ使い、ノートと一緒には送られません</p>
      {status.hasToken && !status.tokenFromEnv && (
        <div className="dialog-field dialog-choices">
          <label><input type="checkbox" checked={clear} onChange={(event) => { setClear(event.target.checked) }} />保存したトークンを消す</label>
        </div>
      )}
      <p className="dialog-note">ノートと添付の全部が、この同期先に送られます。GitHub なら非公開のリポジトリにしてください。</p>
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={onDone}>キャンセル</button>
        <button type="submit" className="btn is-primary" disabled={saving || url.trim() === ''}>保存</button>
      </div>
    </form>
  )
}

function SyncDialog(): JSX.Element | null {
  const { open, status, busy, error } = useSync()
  const { openNote, dismiss, mode } = useShell()
  const [editing, setEditing] = useState(false)
  if (!open) return null
  const close = (): void => { setEditing(false); syncStore.close() }
  const last = status?.last ?? null
  const problem = status?.problem ?? last?.problem
  // まだ始めていないだけなので、困りごととしては出さない
  const fresh = status?.problem?.code === 'no_remote'
  const canConfigure = status !== null && mode === 'full' && status.problem?.code !== 'no_git' && status.problem?.code !== 'no_repo'

  return (
    <Dialog title="同期" sub="ノートを git の同期先とそろえ、ほかの端末と同じ中身にします。" onClose={close}>
      {status === null ? <p className="dialog-hint">確かめています…</p> : editing ? <ConfigForm status={status} onDone={() => { setEditing(false) }} /> : (
        <>
          {status.remoteUrl !== '' && (
            <dl className="sync-facts">
              <dt>同期先</dt><dd>{status.remoteUrl}{status.branch !== '' && ` (${status.branch})`}</dd>
              <dt>最後の同期</dt><dd>{status.lastSyncAt === null ? 'まだ' : when(status.lastSyncAt)}</dd>
              <dt>送っていない変更</dt>
              <dd>{status.changed === 0 && status.unsent === 0 ? 'なし' : status.changed === 0 ? '記録済み (次の同期で送ります)' : `${String(status.changed)} ファイル`}</dd>
            </dl>
          )}
          {fresh && <p className="dialog-hint">同期先はまだ決まっていません。GitHub の非公開リポジトリなど、空の git リポジトリを用意してください</p>}
          {problem !== undefined && !fresh && !busy && (
            <Trouble
              problem={problem}
              conflicts={status.problem === undefined ? last?.conflicts ?? [] : []}
              onOpen={(path) => { close(); openNote(path); dismiss() }}
            />
          )}
          {status.auto && status.problem === undefined && last?.problem !== undefined && !busy && (
            <p className="dialog-hint">
              {last.problem.code === 'conflict' ? 'このノートを直すと、自動でもう一度同期します'
                : needsHand(last.problem) ? '自動の同期は休んでいます。直したら「今すぐ同期」を押すと、また始まります' : '少したつと、自動でやり直します'}
            </p>
          )}
          {last?.ok === true && !busy && (
            <p className="dialog-note" role="status">
              {last.pulled.length > 0 ? `${String(last.pulled.length)} ファイルを受け取りました` : last.pushed ? '変更を送りました' : 'そろっています'}
            </p>
          )}
          {mode === 'full' && (status.ready || status.auto) && (
            <>
              <div className="dialog-field dialog-choices">
                <label><input type="checkbox" checked={status.auto} onChange={(event) => { void syncStore.configure({ auto: event.target.checked }) }} />自動で同期する</label>
              </div>
              <p className="dialog-hint">編集が止まると少したってから送ります。ほかの端末の変更は、10 分ごとと、この画面に戻ったときに受け取ります</p>
            </>
          )}
          {mode !== 'full' && <p className="dialog-hint">このサーバーは書き込みを制限して動いているので、同期できません</p>}
          <div className="dialog-actions">
            {canConfigure && <button type="button" className="btn" disabled={busy} onClick={() => { setEditing(true) }}>{status.remoteUrl === '' ? '同期先を決める' : '同期先を変える'}</button>}
            {status.remoteUrl !== '' && (
              <button type="button" className="btn is-primary" disabled={busy || !status.ready || mode !== 'full'} onClick={() => { void syncStore.now() }}>
                {busy ? '同期しています…' : '今すぐ同期'}
              </button>
            )}
          </div>
        </>
      )}
      {error !== null && <p className="dialog-error" role="alert">{error}</p>}
    </Dialog>
  )
}

export default defineUiFeature({
  name: 'sync',
  requires: 'sync',
  sidebarAction: () => <SyncButton />,
  overlay: () => <SyncDialog />,
  commands: (shell) => [
    {
      id: 'sync.now', title: '今すぐ同期',
      ...(shell.mode === 'full' ? {} : { disabled: 'サーバーが書き込みを制限しています' }),
      run: () => { void syncStore.start() },
    },
    { id: 'sync.open', title: '同期の様子と設定', run: () => { syncStore.open() } },
  ],
})

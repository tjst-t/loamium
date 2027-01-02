import { useEffect, useState, useSyncExternalStore, type FormEvent, type JSX } from 'react'
import { CloudSync } from 'lucide-react'
import { apiJson } from '@loamium/ui/src/api'
import { Dialog } from '@loamium/ui/src/components/Dialog'
import { drafts } from '@loamium/ui/src/drafts'
import { defineUiFeature, useShell } from '@loamium/ui/src/feature'
import { vaultEvents } from '@loamium/ui/src/vault-events'
import { needsHand, syncApi, type SyncConfigRequest, type SyncConflict, type SyncLinkRequest, type SyncPick, type SyncProblem, type SyncResult, type SyncStatus } from './contract'
import { PickDialog } from './PickDialog'
import { pickSide, type Side } from './picks'

interface State {
  /** ダイアログが出ている */
  open: boolean
  /** 設定の画面に出ている */
  page: boolean
  status: SyncStatus | null
  /** この画面から頼んだ同期が終わっていない */
  busy: boolean
  /** サーバーに届かなかった・断られた */
  error: string | null
  /** ぶつかったファイルの中身。選び始めたときに読む */
  conflicts: readonly SyncConflict[]
  /** 決めたもの。全部決まるまで送らない */
  picks: readonly SyncPick[]
  /** いま選んでいるファイル */
  picking: string | null
}

/** これより前に同期していたら、画面に戻ったときに同期する */
const RESUME_MS = 60_000
/** 自動の同期はサーバーが進めるので、印が古くならないように見にいく */
const POLL_MS = 30_000

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** 見たときの中身のままか。変わっていたら選び直す */
const isFor = (pick: SyncPick, file: SyncConflict): boolean =>
  pick.path === file.path && pick.mine === (file.mine?.oid ?? null) && pick.theirs === (file.theirs?.oid ?? null)

/** 同期の様子。バーの印とダイアログが同じものを見る */
export class SyncStore {
  private state: State = { open: false, page: false, status: null, busy: false, error: null, conflicts: [], picks: [], picking: null }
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
  close(): void { this.set({ open: false, picking: null }) }
  enterPage(): void {
    this.set({ page: true, error: null })
    void this.load()
  }
  leavePage(): void { this.set({ page: false, picking: null }) }
  /** 見ている人がいるか。閉じたあとに、選ぶ画面を急に出さない */
  private get shown(): boolean { return this.state.open || this.state.page }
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

  now(): Promise<void> {
    return this.send(() => apiJson<SyncResult>(syncApi.now(), { method: 'POST' }))
  }

  /** 同期先につないで、最初の同期をする。つながったら true (ぶつかったものが残っていても) */
  async link(change: SyncLinkRequest): Promise<boolean> {
    await this.send(() => apiJson<SyncResult>(syncApi.link(), {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(change),
    }))
    return this.state.error === null
  }

  private async send(request: () => Promise<SyncResult>): Promise<void> {
    if (this.state.busy) return
    this.set({ busy: true, error: null })
    try {
      // 打ったばかりの文も送る
      if (!await drafts.flushAll()) throw new Error('保存できていないノートがあります。先にそちらを直してから、もう一度同期してください')
      const { pulled } = await request()
      for (const path of pulled) vaultEvents.touch(path)
    } catch (error: unknown) {
      this.set({ error: messageOf(error) })
    }
    await this.load()
    this.set({ busy: false })
  }

  /** ぶつかったものを選び始める。`path` を省くと、まだ決めていないものから。`side` を渡すと、残りを見ずにそちらに決める */
  async choose(path?: string, side?: Side): Promise<void> {
    // このあとに書いたものも入れて比べる。それで合うようになることもある
    const saved = await drafts.flushAll()
    await this.load()
    if (!saved || (this.state.status?.changed ?? 0) > 0) await this.now()
    if (this.state.error !== null || this.state.status?.last?.problem?.code !== 'conflict') return
    this.set({ busy: true })
    try {
      await this.loadConflicts()
      if (side !== undefined) {
        const { conflicts, picks } = this.state
        const rest = conflicts.filter((file) => !picks.some((pick) => isFor(pick, file)))
        this.set({ picks: [...picks, ...rest.map((file) => pickSide(file, side))] })
      } else if (this.shown) this.next(path)
    } catch (error: unknown) {
      this.set({ error: messageOf(error) })
    }
    this.set({ busy: false })
    if (!this.shown || this.state.error !== null || this.state.picking !== null) return
    // もう全部決めてある (前はつながらず送れなかった)。ぶつかるものが無くなっていれば、ふつうに同期する
    await (this.state.picks.length > 0 ? this.sendPicks() : this.now())
  }

  private async loadConflicts(): Promise<void> {
    const { conflicts } = await apiJson<{ conflicts: SyncConflict[] }>(syncApi.conflicts())
    this.set({ conflicts, picks: this.state.picks.filter((pick) => conflicts.some((file) => isFor(pick, file))) })
  }

  private next(path?: string): void {
    const { conflicts, picks } = this.state
    const file = conflicts.find((item) => item.path === path) ?? conflicts.find((item) => !picks.some((pick) => isFor(pick, item)))
    this.set({ picking: file?.path ?? null })
  }

  /** 1 つ決める。全部決まったら、直して同期する */
  async pick(pick: SyncPick): Promise<void> {
    this.set({ picks: [...this.state.picks.filter((item) => item.path !== pick.path), pick] })
    this.next()
    if (this.state.picking === null) await this.sendPicks()
  }
  /** 始めの状態に戻す (テスト用) */
  reset(): void { this.set({ open: false, page: false, status: null, busy: false, error: null, conflicts: [], picks: [], picking: null }) }
  stopPicking(): void { this.set({ picking: null }) }

  async sendPicks(): Promise<void> {
    const files = this.state.picks
    await this.send(() => apiJson<SyncResult>(syncApi.resolve(), {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ files }),
    }))
    const problem = this.state.status?.last?.problem?.code
    if (this.state.error !== null) return
    if (problem !== 'conflict') { this.set({ conflicts: [], picks: [] }); return }
    try {
      await this.loadConflicts()
      this.set({ error: '選んでいる間に変わったファイルがあります。もう一度選んでください' })
    } catch (error: unknown) {
      this.set({ error: messageOf(error) })
    }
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

function Trouble({ problem, conflicts, picked, onOpen, onRepick }: {
  problem: SyncProblem; conflicts: readonly string[]; picked: readonly string[]; onOpen: (path: string) => void; onRepick: (path: string) => void
}): JSX.Element {
  return (
    <div className="dialog-warn" role="alert">
      {problem.message}
      {conflicts.length > 0 && (
        <ul className="sync-files">
          {conflicts.map((path) => (
            <li key={path}>{path.endsWith('.md') ? <button type="button" onClick={() => { onOpen(path) }}>{path}</button> : path}{picked.includes(path) && <> — 決めました <button type="button" aria-label={`${path} を選び直す`} onClick={() => { onRepick(path) }}>選び直す</button></>}</li>
          ))}
        </ul>
      )}
      {problem.detail !== undefined && <details><summary>git の出した文</summary><pre>{problem.detail}</pre></details>}
    </div>
  )
}

const SIDE_LABELS: readonly (readonly [Side, string])[] = [['mine', 'この端末'], ['theirs', '同期先'], ['both', '両方残す']]

/** たくさんぶつかったときに、残りを一度に決める */
function RestForm({ count, onPick }: { count: number; onPick: (side: Side) => void }): JSX.Element {
  const [side, setSide] = useState<Side>('both')
  return (
    <details className="sync-rest">
      <summary>残りの {count} 件をまとめて決める</summary>
      <div className="dialog-field dialog-choices" role="radiogroup" aria-label="残りの決め方">
        {SIDE_LABELS.map(([value, label]) => (
          <label key={value}><input type="radio" name="sync-rest" checked={side === value} onChange={() => { setSide(value) }} />{label}</label>
        ))}
      </div>
      <p className="dialog-hint">ノートは、中身の違う所だけこの決め方にします。画像などは丸ごとで、両方残すと同期先のものは別の名前になります</p>
      <button type="button" className="btn" onClick={() => { onPick(side) }}>{count} 件をこれに決めて同期</button>
    </details>
  )
}

function ConfigForm({ status, onDone }: { status: SyncStatus; onDone: () => void }): JSX.Element {
  const [url, setUrl] = useState(status.remoteUrl)
  const [token, setToken] = useState('')
  const [clear, setClear] = useState(false)
  const [saving, setSaving] = useState(false)
  // 初めてなら、つないでそのまま同期まで済ませる
  const first = status.remoteUrl === ''
  const submit = (event: FormEvent): void => {
    event.preventDefault()
    setSaving(true)
    const change: SyncConfigRequest = {
      // 変えていないのに送ると、伏せてある部分をそのまま書き戻してしまう
      ...(url.trim() === status.remoteUrl && url.trim() !== '' ? {} : { remoteUrl: url }),
      ...(clear ? { token: '' } : token === '' ? {} : { token }),
    }
    void (first ? syncStore.link(change) : syncStore.configure(change)).then((ok) => { setSaving(false); if (ok) onDone() })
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
      <p className="dialog-note">ノートと添付の全部が、この同期先に送られます。GitHub なら非公開のリポジトリにしてください。{first && '同期先にもうノートがあるときは、消さずに 1 つに合わせます。'}</p>
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={onDone}>キャンセル</button>
        <button type="submit" className="btn is-primary" disabled={saving || url.trim() === ''}>{!first ? '保存' : saving ? 'つないでいます…' : 'つないで同期する'}</button>
      </div>
    </form>
  )
}

const SUB = 'ノートを git の同期先とそろえ、ほかの端末と同じ中身にします。'

function Overlay(): JSX.Element | null {
  const { open, page, conflicts, picking } = useSync()
  if (!open && !page) return null
  const file = conflicts.find(({ path }) => path === picking)
  if (file !== undefined) {
    return (
      <PickDialog
        key={file.path}
        file={file}
        count={conflicts.length === 1 ? '' : `${String(conflicts.indexOf(file) + 1)} / ${String(conflicts.length)}`}
        onPick={(pick) => { void syncStore.pick(pick) }}
        onClose={() => { syncStore.stopPicking() }}
      />
    )
  }
  return open ? <Dialog title="同期" sub={SUB} onClose={() => { syncStore.close() }}><SyncPanel /></Dialog> : null
}

function SettingsPage(): JSX.Element {
  useEffect(() => {
    syncStore.enterPage()
    return () => { syncStore.leavePage() }
  }, [])
  return <SyncPanel />
}

/** 同期の様子と操作。ダイアログと設定の画面で同じものを出す */
function SyncPanel(): JSX.Element {
  const { status, busy, error, picks } = useSync()
  const { openNote, dismiss, mode } = useShell()
  const [editing, setEditing] = useState(false)
  const last = status?.last ?? null
  const problem = status?.problem ?? last?.problem
  // まだ始めていないだけなので、困りごととしては出さない
  const fresh = status?.problem?.code === 'no_remote' || status?.problem?.code === 'no_repo'
  const unrelated = status?.problem === undefined && last?.problem?.code === 'unrelated' && mode === 'full'
  const conflicted = status?.problem === undefined && last?.problem?.code === 'conflict' && mode === 'full'
  const canConfigure = status !== null && mode === 'full' && status.problem?.code !== 'no_git' && status.problem?.code !== 'not_owner'

  return (
    <>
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
          {fresh && <p className="dialog-hint">同期先はまだ決まっていません。GitHub の非公開リポジトリなどを用意してください。空でも、ほかの端末のノートが入っていてもつなげます</p>}
          {problem !== undefined && !fresh && !busy && (
            <Trouble
              problem={problem}
              conflicts={status.problem === undefined ? last?.conflicts ?? [] : []}
              picked={picks.map(({ path }) => path)}
              onRepick={(path) => { void syncStore.choose(path) }}
              onOpen={(path) => { syncStore.close(); openNote(path); dismiss() }}
            />
          )}
          {conflicted && !busy && (last?.conflicts.length ?? 0) - picks.length > 1 && (
            <RestForm count={(last?.conflicts.length ?? 0) - picks.length} onPick={(side) => { void syncStore.choose(undefined, side) }} />
          )}
          {unrelated && !busy && <p className="dialog-hint">合わせても、どちらのノートも消えません。同じ名前で中身が違うものは、どれを残すか選べます</p>}
          {status.auto && status.problem === undefined && last?.problem !== undefined && !busy && (
            <p className="dialog-hint">
              {last.problem.code === 'conflict' ? '決めるまで、自動の同期は休んでいます'
                : needsHand(last.problem) ? '自動の同期は休んでいます。直したら「今すぐ同期」を押すと、また始まります' : '少したつと、自動でやり直します'}
            </p>
          )}
          {last?.ok === true && !busy && (
            <p className="dialog-note" role="status">
              {last.pulled.length > 0 ? `${String(last.pulled.length)} ファイルを受け取り${last.pushed ? '、手元の変更を送り' : ''}ました` : last.pushed ? '変更を送りました' : 'そろっています'}
              {last.backup !== undefined && `。合わせる前の様子は、git の ${last.backup} ブランチに残してあります`}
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
              <button type="button" className={conflicted || unrelated ? 'btn' : 'btn is-primary'} disabled={busy || !status.ready || mode !== 'full'} onClick={() => { void syncStore.now() }}>
                {busy ? '同期しています…' : '今すぐ同期'}
              </button>
            )}
            {unrelated && !busy && <button type="button" className="btn is-primary" onClick={() => { void syncStore.link({}) }}>両方のノートを合わせる</button>}
            {conflicted && !busy && <button type="button" className="btn is-primary" onClick={() => { void syncStore.choose() }}>違いを見て選ぶ</button>}
          </div>
        </>
      )}
      {error !== null && <p className="dialog-error" role="alert">{error}</p>}
    </>
  )
}

export default defineUiFeature({
  name: 'sync',
  requires: 'sync',
  sidebarAction: () => <SyncButton />,
  overlay: () => <Overlay />,
  settings: [{ id: 'sync', title: '同期', icon: <CloudSync size={16} />, sub: SUB, render: () => <SettingsPage /> }],
  commands: (shell) => [
    {
      id: 'sync.now', title: '今すぐ同期',
      ...(shell.mode === 'full' ? {} : { disabled: 'サーバーが書き込みを制限しています' }),
      run: () => { void syncStore.start() },
    },
    { id: 'sync.open', title: '同期の様子と設定', run: () => { syncStore.open() } },
  ],
})

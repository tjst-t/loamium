import { useEffect, useState, useSyncExternalStore, type FormEvent, type JSX } from 'react'
import { MessageSquareText, Pencil, Play, Plus, Trash2 } from 'lucide-react'
import { CAPABILITIES, cronOf, describeCron, grantsInMode, nextRun, parseCron, scheduleOf, type Capability, type Schedule } from '@loamium/shared'
import { apiJson } from '@loamium/ui/src/api'
import { ConfirmDialog, Dialog } from '@loamium/ui/src/components/Dialog'
import { SaveActions, useSave } from '@loamium/ui/src/components/SaveForm'
import { useShell } from '@loamium/ui/src/feature'
import { chat } from './chat'
import { agentApi, agentJobsApi, JOB_KEEP, JOB_LIMITS, type AgentConfigView, type AgentJobsView, type AgentJobView, type JobResult } from './contract'
import { Grants } from './grants'

/** 設定の画面の「定期実行」(task #33)。予定の一覧と、足す・変えるダイアログ */

type Modal = { kind: 'edit'; job: AgentJobView | null; grants: readonly Capability[] } | { kind: 'remove'; job: AgentJobView } | null
interface State { view: AgentJobsView | null; modal: Modal; error: string | null }

let state: State = { view: null, modal: null, error: null }
const listeners = new Set<() => void>()
const set = (next: Partial<State>): void => {
  state = { ...state, ...next }
  for (const listener of listeners) listener()
}
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
const useJobs = (): State => useSyncExternalStore(subscribe, () => state)

const reasonOf = (error: unknown): string => (error instanceof TypeError ? 'サーバーにつながりません' : error instanceof Error ? error.message : String(error))
const json = (method: string, body: unknown): RequestInit =>
  ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const load = async (): Promise<void> => {
  try { set({ view: await apiJson<AgentJobsView>(agentJobsApi.all()) }) } catch (error: unknown) { set({ error: reasonOf(error) }) }
}
/** 変えて、一覧を読み直す。だめなら一覧の上に理由を出す */
const act = async (task: () => Promise<unknown>): Promise<void> => {
  set({ error: null })
  try { await task() } catch (error: unknown) { set({ error: reasonOf(error) }) }
  await load()
}

const timeOf = (at: Date | string): string => new Date(at).toLocaleString('ja', { month: 'numeric', day: 'numeric', weekday: 'short', hour: 'numeric', minute: '2-digit' })

// ---------------------------------------------------------------- 予定を選ぶ

const KINDS: { kind: Schedule['kind']; label: string }[] = [
  { kind: 'daily', label: '毎日' }, { kind: 'weekly', label: '毎週' }, { kind: 'monthly', label: '毎月' }, { kind: 'hourly', label: '毎時' }, { kind: 'custom', label: '自分で書く' },
]

const two = (value: number): string => String(value).padStart(2, '0')

/** 数を打っている途中 (空) は伝えず、離れたら元の値に戻す */
function NumberField({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (value: number) => void }): JSX.Element {
  const [text, setText] = useState(String(value))
  return (
    <input
      type="number" aria-label={label} min={min} max={max} required value={text}
      onChange={(event) => {
        setText(event.target.value)
        const next = event.target.valueAsNumber
        if (Number.isInteger(next) && next >= min && next <= max) onChange(next)
      }}
      onBlur={() => { setText(String(value)) }}
    />
  )
}

function ScheduleField({ value, onChange }: { value: Schedule; onChange: (value: Schedule) => void }): JSX.Element {
  const hour = 'hour' in value ? value.hour : 7
  const minute = 'minute' in value ? value.minute : 0
  const choose = (kind: Schedule['kind']): void => {
    onChange(kind === 'daily' ? { kind, hour, minute } : kind === 'weekly' ? { kind, weekdays: [1], hour, minute }
      : kind === 'monthly' ? { kind, day: 1, hour, minute } : kind === 'hourly' ? { kind, minute } : { kind, text: cronOf(value) })
  }
  return (
    <div className="dialog-field" role="group" aria-label="いつ">
      <span>いつ</span>
      <div className="dialog-choices" role="radiogroup" aria-label="くり返し">
        {KINDS.map((item) => (
          <label key={item.kind}><input type="radio" name="job-kind" checked={value.kind === item.kind} onChange={() => { choose(item.kind) }} />{item.label}</label>
        ))}
      </div>
      {value.kind === 'weekly' && (
        <div className="dialog-choices job-when job-days" role="group" aria-label="曜日">
          {[1, 2, 3, 4, 5, 6, 0].map((day) => (
            <label key={day}>
              <input
                type="checkbox" checked={value.weekdays.includes(day)}
                // 最後の 1 つは外せない
                disabled={value.weekdays.length === 1 && value.weekdays.includes(day)}
                onChange={(event) => { onChange({ ...value, weekdays: (event.target.checked ? [...value.weekdays, day] : value.weekdays.filter((other) => other !== day)).sort((a, b) => a - b) }) }}
              />
              {'日月火水木金土'[day]}
            </label>
          ))}
        </div>
      )}
      <div className="job-when">
        {value.kind === 'monthly' && <><NumberField label="日" value={value.day} min={1} max={31} onChange={(day) => { onChange({ ...value, day }) }} />日</>}
        {'hour' in value && (
          <input
            type="time" aria-label="時刻" required value={`${two(value.hour)}:${two(value.minute)}`}
            onChange={(event) => {
              const [h, m] = event.target.value.split(':').map(Number)
              if (h !== undefined && m !== undefined && !Number.isNaN(h + m)) onChange({ ...value, hour: h, minute: m })
            }}
          />
        )}
        {value.kind === 'hourly' && <>毎時<NumberField label="分" value={value.minute} min={0} max={59} onChange={(next) => { onChange({ ...value, minute: next }) }} />分</>}
        {value.kind === 'custom' && (
          <input type="text" className="job-cron" aria-label="分 時 日 月 曜日" autoCapitalize="none" spellCheck={false} value={value.text} placeholder="0 7 * * 1-5" onChange={(event) => { onChange({ ...value, text: event.target.value }) }} />
        )}
      </div>
    </div>
  )
}

/** 書いた予定の読まれ方。だめなら理由 */
function readingOf(schedule: Schedule): { ok: boolean; text: string } {
  const text = cronOf(schedule)
  try {
    if (nextRun(parseCron(text), new Date()) === null) return { ok: false, text: 'この日は来ません' }
  } catch (error: unknown) {
    return { ok: false, text: reasonOf(error) }
  }
  if (schedule.kind === 'monthly' && schedule.day > 28) return { ok: true, text: `${String(schedule.day)} 日が無い月は動きません` }
  if (schedule.kind === 'custom') return { ok: true, text: '分 時 日 月 曜日 (0 が日曜) を空白で区切ります。例: 0 7 * * 1-5 は平日の 7:00' }
  return { ok: true, text: '' }
}

function JobForm({ job, grants, onClose }: { job: AgentJobView | null; grants: readonly Capability[]; onClose: () => void }): JSX.Element {
  const [name, setName] = useState(job?.name ?? '')
  const [schedule, setSchedule] = useState<Schedule>(() => scheduleOf(job?.schedule ?? '0 7 * * *'))
  const [prompt, setPrompt] = useState(job?.prompt ?? '')
  const [permissions, setPermissions] = useState<readonly Capability[]>(job?.permissions ?? grants)
  const [maxTurns, setMaxTurns] = useState<number>(job?.maxTurns ?? JOB_LIMITS.maxTurns.initial)
  const [timeoutSec, setTimeoutSec] = useState<number>(job?.timeoutSec ?? JOB_LIMITS.timeoutSec.initial)
  const save = useSave(onClose)
  const reading = readingOf(schedule)
  const { view } = useJobs()

  const submit = (event: FormEvent): void => {
    event.preventDefault()
    if (!reading.ok) return
    const body = { name, schedule: cronOf(schedule), prompt, permissions, maxTurns, timeoutSec }
    save.run(async () => {
      await apiJson(job === null ? agentJobsApi.all() : agentJobsApi.job(job.name), json(job === null ? 'POST' : 'PUT', body)).catch((error: unknown) => { throw new Error(reasonOf(error)) })
      await load()
    })
  }

  return (
    <form onSubmit={submit}>
      <label className="dialog-field">
        <span>名前</span>
        <input type="text" maxLength={60} value={name} placeholder="朝のまとめ" autoFocus={job === null} onChange={(event) => { setName(event.target.value) }} />
      </label>
      <ScheduleField value={schedule} onChange={setSchedule} />
      <p className={reading.ok ? 'dialog-hint' : 'dialog-error'} role={reading.ok ? undefined : 'alert'}>
        {reading.text}{reading.ok && view !== null && ` 時刻はサーバーの時刻帯 (${view.timeZone}) です`}
      </p>
      <label className="dialog-field">
        <span>頼むこと</span>
        <textarea rows={5} value={prompt} placeholder="昨日のジャーナルを読んで、終わっていないことを今日のジャーナルに箇条書きで足して" onChange={(event) => { setPrompt(event.target.value) }} />
      </label>
      <p className="dialog-hint">人は途中で答えられません。どのノートに、何を書くかまで書いてください</p>
      <details className="job-more">
        <summary>させてよいこと: {labelOf(permissions)}</summary>
        <Grants granted={permissions} onChange={setPermissions} />
      </details>
      <details className="job-more">
        <summary>止める目安: AI の手順 {maxTurns} 回、{timeoutSec} 秒</summary>
        <div className="job-when">手順<NumberField label="AI の手順の上限" value={maxTurns} {...JOB_LIMITS.maxTurns} onChange={setMaxTurns} />回まで</div>
        <div className="job-when">時間<NumberField label="時間の上限 (秒)" value={timeoutSec} {...JOB_LIMITS.timeoutSec} onChange={setTimeoutSec} />秒まで</div>
      </details>
      <SaveActions save={save} disabled={name.trim() === '' || prompt.trim() === '' || !reading.ok} onClose={onClose} />
    </form>
  )
}

const labelOf = (permissions: readonly Capability[]): string =>
  CAPABILITIES.filter(({ id }) => permissions.includes(id)).map(({ label }) => label).join('、') || 'なし'

export function JobsOverlay(): JSX.Element | null {
  const { modal } = useJobs()
  const close = (): void => { set({ modal: null }) }
  if (modal === null) return null
  if (modal.kind === 'edit') return <Dialog title={modal.job === null ? '定期実行を足す' : '定期実行を変える'} onClose={close}><JobForm job={modal.job} grants={modal.grants} onClose={close} /></Dialog>
  return (
    <ConfirmDialog
      title="定期実行を削除" sub={modal.job.name} message="この予定は元に戻せません。これまでの会話と、エージェントが変えたノートはそのまま残ります。"
      confirmLabel="削除" onClose={close}
      onConfirm={() => { close(); void act(() => apiJson(agentJobsApi.job(modal.job.name), { method: 'DELETE' })) }}
    />
  )
}

// ---------------------------------------------------------------- 一覧

const RESULTS: Record<JobResult, string> = { ok: '終わりました', error: '失敗しました', timeout: '時間切れで止めました', aborted: '途中で止まりました' }

function Row({ job, locked }: { job: AgentJobView; locked: boolean }): JSX.Element {
  const { openPanel, mode } = useShell()
  const open = (id: string): void => { void chat.open(id); openPanel('agent') }
  const { last } = job
  const sessionId = last?.sessionId
  const unusable = job.permissions.length > grantsInMode(job.permissions, mode).length
  return (
    <li className="job-row">
      <label className="job-name">
        <input
          type="checkbox" checked={job.enabled} disabled={locked} aria-label={`${job.name} を動かす`}
          onChange={(event) => { const enabled = event.target.checked; void act(() => apiJson(agentJobsApi.job(job.name), json('PUT', { enabled }))) }}
        />
        <span>{job.name}</span>
      </label>
      <span className="def-actions">
        <button type="button" className="icon-button" disabled={job.running} aria-label={`${job.name} を今すぐ動かす`} title="今すぐ動かす" onClick={() => { void act(() => apiJson(agentJobsApi.run(job.name), json('POST', {}))) }}><Play size={14} /></button>
        <button type="button" className="icon-button" disabled={locked} aria-label={`${job.name} を変える`} title="変える" onClick={() => { set({ modal: { kind: 'edit', job, grants: [] } }) }}><Pencil size={14} /></button>
        <button type="button" className="icon-button" disabled={locked} aria-label={`${job.name} を削除`} title="削除" onClick={() => { set({ modal: { kind: 'remove', job } }) }}><Trash2 size={14} /></button>
      </span>
      <p>
        {describeCron(job.schedule)}{job.nextRunAt !== undefined ? ` ・ 次は ${timeOf(job.nextRunAt)}` : job.enabled ? '' : ' ・ 止めています'}
        {unusable && ' ・ サーバーのモードで使えない権限があります'}
      </p>
      <p role="status" className={last !== undefined && last.result !== 'ok' && !job.running ? 'is-flag' : undefined}>
        {job.running ? '動いています…' : last === undefined ? 'まだ動いていません' : `${timeOf(last.at)} に${RESULTS[last.result]}${last.error === undefined ? '' : `: ${last.error}`}`}
      </p>
      {sessionId !== undefined && !job.running && (
        <button type="button" className="btn" aria-label={`${job.name} の会話を開く`} onClick={() => { open(sessionId) }}><MessageSquareText size={13} /> 会話を開く</button>
      )}
    </li>
  )
}

export function JobsSettings(): JSX.Element {
  const { mode } = useShell()
  const { view, error } = useJobs()
  const running = view?.jobs.some((job) => job.running) === true
  useEffect(() => { set({ error: null }); void load() }, [])
  // 見ている間に時刻が来ることもある
  useEffect(() => {
    const timer = setInterval(() => { void load() }, running ? 1500 : 30_000)
    return () => { clearInterval(timer) }
  }, [running])

  const add = (): void => {
    void act(async () => {
      const { permissions } = await apiJson<AgentConfigView>(agentApi.config())
      set({ modal: { kind: 'edit', job: null, grants: permissions } })
    })
  }
  if (view === null) return error === null ? <p className="dialog-hint">読み込んでいます…</p> : <p className="dialog-error" role="alert">{error}</p>
  const locked = mode !== 'full'
  return (
    <div className="settings-fields">
      {error !== null && <p className="dialog-error" role="alert">{error}</p>}
      {view.problem !== undefined && <p className="dialog-error" role="alert">{view.problem}。直すまで、どの予定も動きません</p>}
      {mode === 'read-only' && view.jobs.length > 0 && <p className="dialog-note">読み取り専用のサーバーでは、時刻が来ても動きません。今すぐ動かすことはできます</p>}
      {view.jobs.length > 0 && <ul className="def-list job-list" aria-label="定期実行">{view.jobs.map((job) => <Row key={job.name} job={job} locked={locked} />)}</ul>}
      {view.jobs.length === 0 && view.problem === undefined && <p className="dialog-hint job-empty">まだ予定はありません</p>}
      <button type="button" className="btn" disabled={locked || view.problem !== undefined} onClick={add}><Plus size={13} /> 定期実行を足す</button>
      <p className="dialog-hint">サーバーが止まっていた間に過ぎた予定は、次に起きたときに 1 回だけ動きます。動くたびに、接続先の LLM の利用料がかかることがあります。会話は予定ごとに新しい {JOB_KEEP} 件を残し、続きを話したものは消しません</p>
    </div>
  )
}

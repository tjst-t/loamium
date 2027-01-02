import type { Capability } from '@loamium/shared'
import { ApiError, apiJson, apiResponse } from '@loamium/ui/src/api'
import { drafts } from '@loamium/ui/src/drafts'
import {
  agentApi, type AgentConfigRequest, type AgentConfigView, type AgentPrivacyView, type ChatEvent, type ChatMessage,
  type SendRequest, type SessionDetail, type SessionSummary,
} from './contract'

/**
 * チャットの状態。**パネルを閉じても・タブを替えても残す**ので、部品ではなくここが持つ。
 * 会話そのものはサーバーにあり、ここは写し。
 */
export interface ChatState {
  config: AgentConfigView | null
  /** エージェントに見せない場所 */
  privacy: AgentPrivacyView
  sessions: SessionSummary[]
  /** 開いている会話。null = 新しい会話 (最初の発言で作る) */
  session: SessionDetail | null
  /** 新しい会話に付ける権限。null = 既定のまま */
  grants: Capability[] | null
  draft: string
  /** 書き直している発言 (自分の何番目の発言か) */
  editing: number | null
  /** 開いているノートを伝えるか */
  attach: boolean
  /** 送っている途中 (応答が始まる前) */
  sending: boolean
  error: string | null
}

const LAST = 'loamium.agent-session'
const POLL_MS = 1500

let state: ChatState = {
  config: null, privacy: { deny: [] }, sessions: [], session: null, grants: null, draft: '', editing: null, attach: true, sending: false, error: null,
}
const listeners = new Set<() => void>()
/** いま読んでいる応答。会話を替えたら読むのだけやめる (サーバーでは続く) */
let reading: AbortController | null = null

function set(next: Partial<ChatState>): void {
  state = { ...state, ...next }
  for (const listener of listeners) listener()
}
const reasonOf = (error: unknown): string => (error instanceof ApiError ? error.message
  : error instanceof TypeError ? 'サーバーにつながりません' : String(error))
const json = (method: string, body: unknown): RequestInit =>
  ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

/** 開いている会話だけを書き換える。替えたあとに届いたものは捨てる */
function patch(id: string, change: (session: SessionDetail) => SessionDetail): void {
  if (state.session?.id === id) set({ session: change(state.session) })
}

/** 途中経過を 1 つ反映する */
export function applyEvent(messages: readonly ChatMessage[], event: ChatEvent): ChatMessage[] {
  if (event.type === 'assistant') return [...messages, { role: 'assistant', text: '', reasoning: '', tools: [] }]
  const last = messages.at(-1)
  if (last?.role !== 'assistant') return [...messages]
  const replace = (next: Partial<typeof last>): ChatMessage[] => [...messages.slice(0, -1), { ...last, ...next }]
  switch (event.type) {
    case 'text': return replace({ text: last.text + event.text })
    case 'reasoning': return replace({ reasoning: last.reasoning + event.text })
    case 'tool': return replace({ tools: [...last.tools, { id: event.id, name: event.name, summary: event.summary, status: 'running' }] })
    case 'tool_end': return replace({
      tools: last.tools.map((tool) => (tool.id !== event.id ? tool
        : event.message === undefined ? { ...tool, status: 'done' } : { ...tool, status: 'failed', message: event.message })),
    })
    case 'error': return replace({ error: event.message })
    case 'done': return [...messages]
  }
}

async function readEvents(response: Response, onEvent: (event: ChatEvent) => void): Promise<void> {
  const reader = response.body?.getReader()
  if (reader === undefined) return
  const decoder = new TextDecoder()
  let rest = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return
    rest += decoder.decode(value, { stream: true })
    const lines = rest.split('\n')
    rest = lines.pop() ?? ''
    for (const line of lines) if (line.startsWith('data: ')) onEvent(JSON.parse(line.slice(6)) as ChatEvent)
  }
}

const refreshSessions = async (): Promise<void> => {
  set({ sessions: (await apiJson<{ sessions: SessionSummary[] }>(agentApi.sessions())).sessions })
}

const readSettings = async (): Promise<void> => {
  const [config, privacy] = await Promise.all([apiJson<AgentConfigView>(agentApi.config()), apiJson<AgentPrivacyView>(agentApi.privacy())])
  set({ config, privacy, error: null })
}

/** サーバーの会話に合わせ直す。応答の途中なら、終わるまで追いかける */
async function follow(id: string): Promise<void> {
  const mine = new AbortController()
  reading?.abort()
  reading = mine
  const stale = (): boolean => mine.signal.aborted || state.session?.id !== id
  for (;;) {
    try {
      const session = await apiJson<SessionDetail>(agentApi.session(id))
      if (stale()) return
      set({ session })
      if (!session.running) break
    } catch (error: unknown) {
      if (stale()) return
      // つながらないだけなら待つ。会話が無くなっていたら新しい会話に戻す
      if (error instanceof ApiError) { chat.newChat(); return }
    }
    await new Promise((resolve) => { setTimeout(resolve, POLL_MS) })
    if (stale()) return
  }
  await refreshSessions().catch(() => { /* 一覧は次に開いたときに直る */ })
}

export const chat = {
  get: (): ChatState => state,
  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  },

  /** パネルを出したとき。前に開いていた会話に戻る */
  async enter(): Promise<void> {
    try {
      await Promise.all([readSettings(), refreshSessions()])
      const last = window.localStorage.getItem(LAST)
      if (state.session === null && last !== null && state.sessions.some((item) => item.id === last)) await chat.open(last)
      // 応答を読んでいる途中でなければ、よそで進んだぶんを取り直す
      else if (state.session !== null && !state.session.running && !state.sending) await follow(state.session.id)
    } catch (error: unknown) {
      set({ error: reasonOf(error) })
    }
  },

  async open(id: string): Promise<void> {
    if (state.session?.id === id) return
    reading?.abort()
    window.localStorage.setItem(LAST, id)
    const known = state.sessions.find((item) => item.id === id)
    set({
      session: { id, title: known?.title ?? '', updatedAt: known?.updatedAt ?? '', permissions: [], messages: [], running: false },
      editing: null, error: null, ...(state.editing === null ? {} : { draft: '' }),
    })
    await follow(id)
  },

  newChat(): void {
    reading?.abort()
    window.localStorage.removeItem(LAST)
    set({ session: null, grants: null, editing: null, error: null, ...(state.editing === null ? {} : { draft: '' }) })
  },

  async remove(id: string): Promise<void> {
    try {
      await apiJson(agentApi.session(id), { method: 'DELETE' })
      if (state.session?.id === id) chat.newChat()
      await refreshSessions()
    } catch (error: unknown) {
      set({ error: reasonOf(error) })
    }
  },

  setDraft(draft: string): void { set({ draft }) },
  setAttach(attach: boolean): void { set({ attach }) },

  /** 自分の発言を書き直す。送るまでは何も捨てない */
  edit(index: number): void {
    const message = state.session?.messages.filter((item) => item.role === 'user')[index]
    if (message !== undefined) set({ editing: index, draft: message.text })
  },
  cancelEdit(): void { set({ editing: null, draft: '' }) },

  async setPermissions(permissions: Capability[]): Promise<void> {
    const { session } = state
    if (session === null) { set({ grants: permissions }); return }
    try {
      const next = await apiJson<SessionDetail>(agentApi.permissions(session.id), json('PUT', { permissions }))
      patch(session.id, (now) => ({ ...now, permissions: next.permissions }))
      set({ error: null })
    } catch (error: unknown) {
      set({ error: reasonOf(error) })
    }
  },

  /** 接続先・既定の権限・見せない場所だけを読む (設定の画面)。読めたら true */
  async loadSettings(): Promise<boolean> {
    try {
      await readSettings()
      return true
    } catch (error: unknown) {
      set({ error: reasonOf(error) })
      return false
    }
  },

  /** 接続・既定の権限を変える。だめなら理由を投げる (フォームがそのまま出す) */
  async configure(request: AgentConfigRequest): Promise<void> {
    try {
      set({ config: await apiJson<AgentConfigView>(agentApi.config(), json('PUT', request)), error: null })
    } catch (error: unknown) {
      throw new Error(reasonOf(error))
    }
  },

  /** 見せない場所を置き換える。だめなら理由を投げる */
  async hide(deny: string[]): Promise<void> {
    try {
      set({ privacy: await apiJson<AgentPrivacyView>(agentApi.privacy(), json('PUT', { deny })) })
    } catch (error: unknown) {
      throw new Error(reasonOf(error))
    }
  },

  async abort(): Promise<void> {
    const id = state.session?.id
    if (id === undefined) return
    try {
      await apiJson(agentApi.abort(id), { method: 'POST' })
    } catch (error: unknown) {
      set({ error: reasonOf(error) })
    }
  },

  async send(currentPath: string | null): Promise<void> {
    const text = state.draft.trim()
    if (text === '' || state.sending || state.session?.running === true) return
    const { editing } = state
    const before = state.session
    set({ sending: true, error: null })
    let id: string
    let response: Response
    const mine = new AbortController()
    try {
      // 書きかけを先に保存する。エージェントに古い中身を読ませない
      await drafts.flushAll()
      const session = before ?? await apiJson<SessionDetail>(
        agentApi.sessions(), json('POST', state.grants === null ? {} : { permissions: state.grants }))
      // 待っている間に会話を替えていたら送らない (書いた文は残す)
      if (state.session?.id !== before?.id) { set({ sending: false }); return }
      id = session.id
      window.localStorage.setItem(LAST, id)
      reading?.abort()
      reading = mine
      set({ session })
      const request: SendRequest = {
        text,
        ...(state.attach && currentPath !== null ? { currentPath } : {}),
        ...(editing === null ? {} : { replaceFrom: editing }),
      }
      response = await apiResponse(agentApi.messages(id), { ...json('POST', request), signal: mine.signal })
    } catch (error: unknown) {
      set({ sending: false, ...(mine.signal.aborted ? {} : { error: reasonOf(error) }) })
      return
    }
    // 受け付けられてから画面を進める。断られたときに、書いた文も会話も失わない
    set({ sending: false, ...(state.session?.id === id ? { draft: '', editing: null } : {}) })
    patch(id, (session) => {
      const users = session.messages.flatMap((item, index) => (item.role === 'user' ? [index] : []))
      const kept = editing === null ? session.messages : session.messages.slice(0, users[editing])
      const { notice: _, ...rest } = session
      return { ...rest, title: rest.title === '' ? text : rest.title, messages: [...kept, { role: 'user', text }], running: true }
    })
    try {
      await readEvents(response, (event) => {
        if (!mine.signal.aborted) patch(id, (session) => ({ ...session, messages: applyEvent(session.messages, event) }))
      })
    } catch { /* 切れただけ。下で取り直す */ }
    if (!mine.signal.aborted) await follow(id)
  },
}

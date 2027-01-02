import {
  useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent, type JSX, type KeyboardEvent, type ReactNode,
} from 'react'
import {
  ArrowDown, ArrowUp, Check, ChevronDown, ChevronRight, EyeOff, FileText, LoaderCircle, Pencil, Plug, Plus, ShieldCheck, Sparkles, Square, Trash2, X,
} from 'lucide-react'
import { CAPABILITIES, grantsInMode, PRESETS, privacyMatcher, sortGrants, WEB_WARNING, type Capability } from '@loamium/shared'
import { ConfirmDialog, Dialog } from '@loamium/ui/src/components/Dialog'
import { SaveActions, useSave } from '@loamium/ui/src/components/SaveForm'
import { Markdown } from '@loamium/ui/src/components/Markdown'
import { defineUiFeature, useShell } from '@loamium/ui/src/feature'
import { chat, type ChatState } from './chat'
import type { AgentApi, ChatMessage, SessionSummary, ToolUse } from './contract'

/**
 * エージェントとの対話 (task #29)。右パネルの「Agent」タブに出す。
 * 状態は `chat.ts` が持つので、タブを替えても・パネルを閉じても途中で切れない。
 */

const useChat = (): ChatState => useSyncExternalStore(chat.subscribe, chat.get)

// ---------------------------------------------------------------- 重ねるもの (Dialog は overlay から描く)

type Modal = { kind: 'connection' } | { kind: 'privacy' } | { kind: 'remove'; session: SessionSummary } | null
let modal: Modal = null
const modalListeners = new Set<() => void>()
const showModal = (next: Modal): void => {
  modal = next
  for (const listener of modalListeners) listener()
}
const subscribeModal = (listener: () => void): (() => void) => {
  modalListeners.add(listener)
  return () => { modalListeners.delete(listener) }
}

function Overlay(): JSX.Element | null {
  const shown = useSyncExternalStore(subscribeModal, () => modal)
  const close = (): void => { showModal(null) }
  if (shown === null) return null
  if (shown.kind === 'connection') return <Dialog title="エージェントの接続先" sub={CONNECTION_SUB} onClose={close}><ConnectionForm onClose={close} /></Dialog>
  if (shown.kind === 'privacy') return <Dialog title="エージェントに見せない場所" sub={PRIVACY_SUB} onClose={close}><PrivacyForm onClose={close} /></Dialog>
  return (
    <ConfirmDialog
      title="会話を削除"
      sub={titleOf(shown.session)}
      message="この会話は元に戻せません。エージェントが変えたノートはそのまま残ります。"
      confirmLabel="削除"
      onClose={close}
      onConfirm={() => { close(); void chat.remove(shown.session.id) }}
    />
  )
}

const CONNECTION_SUB = '話した内容と、エージェントが読んだノートの中身が、この接続先に送られます。'
const PRIVACY_SUB = 'どの権限を付けても、読むことも変えることもできません。一覧や検索にも出ません。'

const APIS: { id: AgentApi; label: string; url: string }[] = [
  { id: 'openai', label: 'OpenAI 互換', url: 'https://api.openai.com/v1' },
  { id: 'anthropic', label: 'Anthropic 互換', url: 'https://api.anthropic.com' },
]

function ConnectionForm({ onClose }: { onClose?: () => void }): JSX.Element {
  const { config } = useChat()
  const [api, setApi] = useState<AgentApi>(config?.api ?? 'openai')
  const [baseUrl, setBaseUrl] = useState(config?.baseUrl === undefined || config.baseUrl === '' ? 'https://api.openai.com/v1' : config.baseUrl)
  const [model, setModel] = useState(config?.model ?? '')
  const [apiKey, setApiKey] = useState('')
  const save = useSave(onClose)
  const saved = config?.hasKey === true

  const submit = (event: FormEvent): void => {
    event.preventDefault()
    save.run(async () => {
      await chat.configure({ api, baseUrl, model, ...(apiKey === '' ? {} : { apiKey }) })
      setApiKey('')
    })
  }

  return (
    <form onSubmit={submit} onChange={save.touch}>
      <div className="dialog-field" role="radiogroup" aria-label="API の種類">
        <span>API の種類</span>
        <div className="dialog-choices">
          {APIS.map((item) => (
            <label key={item.id}>
              <input
                type="radio"
                name="agent-api"
                checked={api === item.id}
                onChange={() => {
                  setApi(item.id)
                  // 自分で書いた URL は変えない
                  if (baseUrl === '' || APIS.some((other) => other.url === baseUrl)) setBaseUrl(item.url)
                }}
              />
              {item.label}
            </label>
          ))}
        </div>
      </div>
      <label className="dialog-field">
        <span>URL</span>
        <input type="text" inputMode="url" autoComplete="off" autoCapitalize="none" spellCheck={false} value={baseUrl} onChange={(event) => { setBaseUrl(event.target.value) }} />
      </label>
      <p className="dialog-hint">手元の LLM なら、そのサーバーの URL (Ollama は http://localhost:11434/v1)</p>
      <label className="dialog-field">
        <span>モデル</span>
        <input type="text" autoComplete="off" autoCapitalize="none" spellCheck={false} value={model} placeholder="接続先で使うモデルの名前" onChange={(event) => { setModel(event.target.value) }} />
      </label>
      <label className="dialog-field">
        <span>API キー</span>
        <input type="password" autoComplete="off" value={apiKey} placeholder={saved ? '保存済み (変えるときだけ入力)' : '要らなければ空のまま'} onChange={(event) => { setApiKey(event.target.value) }} />
      </label>
      <p className="dialog-hint">サーバーの .loamium/agent.json に保存します。$OPENAI_API_KEY のように書くと、サーバーの環境変数を使います</p>
      <SaveActions save={save} disabled={baseUrl.trim() === '' || model.trim() === ''} onClose={onClose} />
    </form>
  )
}

/** Web の検索先。空なら組み込みのものを使う */
function SearchForm(): JSX.Element {
  const { config } = useChat()
  const [url, setUrl] = useState(config?.searchUrl ?? '')
  const [key, setKey] = useState('')
  const save = useSave()
  const submit = (event: FormEvent): void => {
    event.preventDefault()
    save.run(async () => {
      await chat.configure({ searchUrl: url, ...(key === '' ? {} : { searchKey: key }) })
      setKey('')
    })
  }
  return (
    <form onSubmit={submit} onChange={save.touch}>
      <label className="dialog-field">
        <span>検索先の URL</span>
        <input type="text" inputMode="url" autoComplete="off" autoCapitalize="none" spellCheck={false} value={url} placeholder="空なら DuckDuckGo" onChange={(event) => { setUrl(event.target.value) }} />
      </label>
      <p className="dialog-hint">検索語を q に付けて呼ぶと JSON で返すもの (SearXNG は http://localhost:8888/search?format=json)</p>
      <label className="dialog-field">
        <span>検索の API キー</span>
        <input type="password" autoComplete="off" value={key} placeholder={config?.hasSearchKey === true ? '保存済み (変えるときだけ入力)' : '要らなければ空のまま'} onChange={(event) => { setKey(event.target.value) }} />
      </label>
      <SaveActions save={save} />
    </form>
  )
}

/** 見せない場所の設定。書いている間に、いくつのノートに当てはまるかを出す (書き間違いは、見せてしまってからでは遅い) */
function PrivacyForm({ onClose }: { onClose?: () => void }): JSX.Element {
  const { privacy } = useChat()
  const { notes, currentPath } = useShell()
  const [text, setText] = useState(privacy.deny.join('\n'))
  const save = useSave(onClose)
  const lines = text.split('\n').map((line) => line.trim()).filter((line) => line !== '')
  const found = notes.filter(privacyMatcher(lines))
  const unused = lines.filter((line) => !notes.some(privacyMatcher([line])))

  const submit = (event: FormEvent): void => {
    event.preventDefault()
    save.run(() => chat.hide(lines))
  }

  return (
    <form onSubmit={submit} onChange={save.touch}>
      {privacy.problem !== undefined && (
        <p className="dialog-error" role="alert">設定のファイルが壊れているので、いまは全部を隠しています。保存すると作り直します。({privacy.problem})</p>
      )}
      <label className="dialog-field">
        <span>フォルダかノート (1 行に 1 つ)</span>
        <textarea rows={5} autoCapitalize="none" spellCheck={false} value={text} placeholder={'日記\n仕事/給与'} onChange={(event) => { setText(event.target.value) }} />
      </label>
      {currentPath !== null && !privacyMatcher(lines)(currentPath) && (
        <button type="button" className="btn" onClick={() => { save.touch(); setText([...lines, currentPath.replace(/\.md$/i, '')].join('\n')) }}>開いているノートを足す</button>
      )}
      <p className="dialog-hint" role="status">
        {lines.length === 0 ? '何も隠していません' : `いまのノート ${String(found.length)} 件が隠れます`}
        {unused.length > 0 && `。当てはまるノートが無い行: ${unused.join('、')}`}
      </p>
      <p className="dialog-hint">フォルダは中身ごと隠れます。* も使えます (例: **/*.secret.md)。すでに会話で読んだ中身は、その会話に残っています</p>
      <SaveActions save={save} onClose={onClose} />
    </form>
  )
}

// ---------------------------------------------------------------- 設定の画面

/** 今の設定が届いてから出す。古い中身のまま出すと、保存したときに上書きしてしまう */
function Loaded({ children }: { children: () => ReactNode }): JSX.Element {
  const { error } = useChat()
  const { mode } = useShell()
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  useEffect(() => {
    let live = true
    void chat.loadSettings().then((ok) => { if (live) setState(ok ? 'ready' : 'failed') })
    return () => { live = false }
  }, [])
  if (state === 'loading') return <p className="dialog-hint">読み込んでいます…</p>
  if (state === 'failed') return <p className="dialog-error" role="alert">{error ?? '設定を読めませんでした'}</p>
  return <fieldset className="settings-fields" disabled={mode !== 'full'}>{children()}</fieldset>
}

/** 新しい会話に付ける権限。押すたびに保存する */
function DefaultGrants(): JSX.Element {
  const [granted, setGranted] = useState<readonly Capability[]>(() => chat.get().config?.permissions ?? [])
  const [error, setError] = useState<string | null>(null)
  const queue = useRef(Promise.resolve())
  const change = (next: readonly Capability[]): void => {
    setGranted(next)
    setError(null)
    // 続けて押しても、押した順に保存する
    queue.current = queue.current.then(() => chat.configure({ permissions: [...next] })).catch((cause: unknown) => {
      setGranted(chat.get().config?.permissions ?? [])
      setError(cause instanceof Error ? cause.message : String(cause))
    })
  }
  return (
    <>
      <Grants granted={granted} onChange={change} />
      {error !== null && <p className="dialog-error" role="alert">{error}</p>}
    </>
  )
}

const AgentSettings = (): JSX.Element => (
  <Loaded>
    {() => (
      <>
        <h3>接続先</h3>
        <p className="dialog-hint">{CONNECTION_SUB}</p>
        <ConnectionForm />
        <h3>新しい会話の権限</h3>
        <p className="dialog-hint">選ぶとすぐに保存します。もう始めた会話の権限は、その会話の上にある盾のボタンで変えます</p>
        <DefaultGrants />
        <h3>Web の検索先</h3>
        <p className="dialog-hint">「Web を調べる」を付けた会話で使います。検索語がここに送られます</p>
        <SearchForm />
      </>
    )}
  </Loaded>
)

// ---------------------------------------------------------------- 上のバー

const titleOf = (session: { title: string }): string => (session.title === '' ? '新しい会話' : session.title)

const ago = (iso: string): string => {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString('ja', { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleDateString('ja', { month: 'numeric', day: 'numeric' })
}

/** ボタンの下に開く面。外を押すか Escape で閉じる */
function Popover({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }): JSX.Element {
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const restoreTo = document.activeElement instanceof HTMLElement ? document.activeElement : null
    panel.current?.focus()
    return () => { restoreTo?.focus() }
  }, [])
  return (
    <>
      <div className="menu-backdrop" onClick={onClose} />
      <div
        ref={panel}
        className="agent-popover"
        role="dialog"
        aria-label={label}
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          event.stopPropagation()
          onClose()
        }}
      >
        {children}
      </div>
    </>
  )
}

function Sessions({ onClose }: { onClose: () => void }): JSX.Element {
  const { sessions, session } = useChat()
  return (
    <Popover label="会話の一覧" onClose={onClose}>
      {sessions.length === 0 && <p className="agent-popover-note">まだ会話はありません</p>}
      {sessions.map((item) => (
        <div key={item.id} className={`agent-session${item.id === session?.id ? ' is-current' : ''}`}>
          <button type="button" onClick={() => { onClose(); void chat.open(item.id) }}>
            <span>{titleOf(item)}</span><time>{ago(item.updatedAt)}</time>
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label={`「${titleOf(item)}」を削除`}
            title="削除"
            onClick={() => { onClose(); showModal({ kind: 'remove', session: item }) }}
          >
            <Trash2 size={13} />
          </button>
        </div>
      ))}
    </Popover>
  )
}

const same = (a: readonly Capability[], b: readonly Capability[]): boolean =>
  sortGrants(a).join() === sortGrants(b).join()

/** 権限を選ぶ欄 */
function Grants({ granted, locked = false, onChange }: { granted: readonly Capability[]; locked?: boolean; onChange: (next: Capability[]) => void }): JSX.Element {
  const { mode } = useShell()
  const usable = grantsInMode(CAPABILITIES.map((item) => item.id), mode)
  const change = (next: readonly Capability[]): void => { onChange(sortGrants(next)) }
  return (
    <>
      <div className="agent-presets">
        {PRESETS.map((preset) => (
          <button key={preset.id} type="button" disabled={locked} aria-pressed={same(preset.grants, granted)} onClick={() => { change(preset.grants) }}>
            {preset.label}
          </button>
        ))}
      </div>
      {mode !== 'full' && (
        <p className="agent-popover-note">サーバーが{mode === 'read-only' ? '読み取り専用' : '追記のみ'}で動いているので、選べない権限は付けても使えません</p>
      )}
      <div className="agent-grants">
        {CAPABILITIES.map((item) => (
          <label key={item.id}>
            <input
              type="checkbox"
              disabled={locked || !usable.includes(item.id)}
              checked={granted.includes(item.id) && usable.includes(item.id)}
              onChange={(event) => { change(event.target.checked ? [...granted, item.id] : granted.filter((id) => id !== item.id)) }}
            />
            <span>{item.label}<small>{item.hint}</small></span>
          </label>
        ))}
      </div>
      <div role="status">{granted.includes('web') && <p className="dialog-warn agent-web-warning">{WEB_WARNING}</p>}</div>
    </>
  )
}

function Permissions({ granted, locked, onClose }: { granted: readonly Capability[]; locked: boolean; onClose: () => void }): JSX.Element {
  const { config, privacy } = useChat()
  const { mode } = useShell()
  const isDefault = config !== null && same(config.permissions, granted)
  return (
    <Popover label="エージェントの権限" onClose={onClose}>
      <p className="agent-popover-title">この会話でエージェントにさせてよいこと</p>
      <Grants granted={granted} locked={locked} onChange={(next) => { void chat.setPermissions(next) }} />
      {locked && <p className="agent-popover-note">応答の途中は変えられません</p>}
      <button
        type="button"
        className="btn"
        disabled={isDefault || mode !== 'full'}
        onClick={() => { chat.configure({ permissions: [...granted] }).catch(() => { /* つながらないだけ。ボタンは押せるまま残る */ }) }}
      >
        {isDefault ? '新しい会話の既定です' : '新しい会話の既定にする'}
      </button>
      <button type="button" className="btn" onClick={() => { onClose(); showModal({ kind: 'privacy' }) }}>
        見せない場所{privacy.problem !== undefined ? ' (要確認)' : privacy.deny.length > 0 ? ` (${String(privacy.deny.length)})` : ''}
      </button>
    </Popover>
  )
}

function Bar(): JSX.Element {
  const { session, config, grants } = useChat()
  const { mode } = useShell()
  const [open, setOpen] = useState<'sessions' | 'permissions' | null>(null)
  const close = (): void => { setOpen(null) }
  const granted = session?.permissions ?? grants ?? config?.permissions ?? []
  const usable = grantsInMode(granted, mode)
  return (
    <div className="agent-bar">
      <button type="button" className="agent-bar-title" aria-haspopup="dialog" aria-expanded={open === 'sessions'} title="会話の一覧" onClick={() => { setOpen('sessions') }}>
        <span>{session === null ? '新しい会話' : titleOf(session)}</span><ChevronDown size={13} />
      </button>
      <button
        type="button"
        className="agent-bar-grants"
        aria-haspopup="dialog"
        aria-expanded={open === 'permissions'}
        aria-label={`権限 (${String(usable.length)} / ${String(CAPABILITIES.length)})`}
        title="エージェントの権限"
        onClick={() => { setOpen('permissions') }}
      >
        <ShieldCheck size={15} /><span>{usable.length}</span>
      </button>
      <button type="button" className="icon-button" aria-label="接続先" title="接続先" onClick={() => { showModal({ kind: 'connection' }) }}><Plug size={15} /></button>
      <button type="button" className="icon-button" aria-label="新しい会話" title="新しい会話" disabled={session === null} onClick={chat.newChat}><Plus size={16} /></button>
      {open === 'sessions' && <Sessions onClose={close} />}
      {open === 'permissions' && <Permissions granted={granted} locked={session?.running === true} onClose={close} />}
    </div>
  )
}

// ---------------------------------------------------------------- 会話

const STATUS: Record<ToolUse['status'], string> = { running: '実行中', done: '終わりました', failed: '失敗しました', stopped: '中断しました' }

function Tool({ tool }: { tool: ToolUse }): JSX.Element {
  return (
    <div className={`agent-tool is-${tool.status}`}>
      <span className="agent-tool-status" role="img" aria-label={STATUS[tool.status]}>
        {tool.status === 'running' ? <LoaderCircle size={12} /> : tool.status === 'done' ? <Check size={12} /> : <X size={12} />}
      </span>
      <span className="agent-tool-name">{tool.name}</span>
      {tool.summary !== '' && <span className="agent-tool-summary" title={tool.summary}>{tool.summary}</span>}
      {tool.message !== undefined && <small>{tool.message}</small>}
    </div>
  )
}

function Reply({ message, live }: { message: Extract<ChatMessage, { role: 'assistant' }>; live: boolean }): JSX.Element {
  const empty = message.text === '' && message.tools.length === 0
  return (
    <div className="agent-reply">
      {message.reasoning !== '' && (
        <details className="agent-reasoning">
          <summary><ChevronRight size={12} />{live && empty ? '考えています…' : '考えたこと'}</summary>
          <p>{message.reasoning}</p>
        </details>
      )}
      {message.text !== '' && <Markdown text={message.text} />}
      {message.tools.map((tool) => <Tool key={tool.id} tool={tool} />)}
      {live && empty && message.reasoning === '' && <Waiting />}
      {message.error !== undefined && <p className="agent-error" role="alert">{message.error}</p>}
      {message.stopped === true && <p className="agent-note">中断しました</p>}
      {!live && empty && message.error === undefined && message.stopped !== true && <p className="agent-note">何も返ってきませんでした</p>}
    </div>
  )
}

const Waiting = (): JSX.Element => <p className="agent-waiting" role="status"><LoaderCircle size={13} />応答を待っています…</p>

function Messages(): JSX.Element {
  const { session, editing, config } = useChat()
  const box = useRef<HTMLDivElement>(null)
  /** 一番下を見ている間だけ、伸びに合わせて送る (読み返している人を連れ戻さない) */
  const [stick, setStick] = useState(true)
  const messages = session?.messages ?? []
  const running = session?.running === true
  const toBottom = (): void => { box.current?.scrollTo({ top: box.current.scrollHeight }) }

  useLayoutEffect(() => { setStick(true) }, [session?.id])
  useLayoutEffect(() => { if (stick) toBottom() }, [stick, session])
  // 自分が送ったら、どこを見ていても下へ
  const mine = messages.filter((item) => item.role === 'user').length
  useLayoutEffect(() => { setStick(true) }, [mine])

  let asked = -1
  return (
    <div className="agent-scroll">
      <div
        ref={box}
        className="agent-messages"
        tabIndex={0}
        role="log"
        aria-label="会話"
        onScroll={(event) => {
          const el = event.currentTarget
          setStick(el.scrollHeight - el.scrollTop - el.clientHeight < 40)
        }}
      >
        {messages.length === 0 && session?.running !== true && (
          <div className="agent-empty">
            <Sparkles size={22} />
            {config?.ready === false ? (
              <>
                <p>{config.problem ?? 'ノートの調べものや下書きを頼めます。はじめに、使う LLM の接続先を設定してください。'}</p>
                <button type="button" className="btn is-primary" onClick={() => { showModal({ kind: 'connection' }) }}>接続先を設定</button>
              </>
            ) : <p>ノートのことを聞いたり、下書きや整理を頼んだりできます。</p>}
          </div>
        )}
        {messages.map((message, index) => {
          if (message.role === 'assistant') return <Reply key={index} message={message} live={running && index === messages.length - 1} />
          asked += 1
          const at = asked
          return (
            <div key={index} className={`agent-ask${editing === at ? ' is-editing' : ''}`}>
              {!running && (
                <button type="button" className="icon-button" aria-label="この発言を書き直す" title="この発言を書き直す" onClick={() => { chat.edit(at) }}>
                  <Pencil size={13} />
                </button>
              )}
              <p>{message.text}</p>
            </div>
          )
        })}
        {running && messages.at(-1)?.role !== 'assistant' && <Waiting />}
        {session?.notice !== undefined && <p className="agent-note">{session.notice}</p>}
      </div>
      {!stick && (
        <button type="button" className="agent-to-bottom" aria-label="一番下へ" title="一番下へ" onClick={toBottom}><ArrowDown size={16} /></button>
      )}
    </div>
  )
}

/** 指で触る画面では Enter を改行にする (ソフトキーボードには Shift+Enter が無い) */
const isTouch = (): boolean => window.matchMedia('(pointer: coarse)').matches

function Composer(): JSX.Element {
  const { draft, editing, attach, session, sending, config, privacy } = useChat()
  const { currentPath } = useShell()
  const input = useRef<HTMLTextAreaElement>(null)
  const running = session?.running === true
  const ready = config?.ready === true
  const hidden = currentPath !== null && (privacy.problem !== undefined || privacyMatcher(privacy.deny)(currentPath))
  const send = (): void => { void chat.send(currentPath) }

  // 書いた行数だけ伸ばす (上限は CSS)
  useLayoutEffect(() => {
    const el = input.current
    if (el === null) return
    el.style.height = 'auto'
    el.style.height = `${String(el.scrollHeight + 2)}px`
  }, [draft])
  useEffect(() => { if (editing !== null) input.current?.focus() }, [editing])

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape' && editing !== null) {
      event.preventDefault()
      event.stopPropagation()
      chat.cancelEdit()
    }
    if (event.key !== 'Enter' || event.shiftKey || (isTouch() && !event.ctrlKey && !event.metaKey)) return
    event.preventDefault()
    if (ready) send()
  }

  return (
    <div className="agent-composer">
      {editing !== null && (
        <div className="agent-editing">
          <span>書き直して送ると、この発言より後ろの会話は消えます</span>
          <button type="button" onClick={chat.cancelEdit}>やめる</button>
        </div>
      )}
      {hidden && <p className="agent-context"><EyeOff size={11} /><span>開いているノートは、見せない設定です</span></p>}
      {currentPath !== null && !hidden && (
        <button
          type="button"
          className="agent-context"
          aria-pressed={attach}
          title={attach ? '「このノート」で通じるように、開いているノートの場所を伝えます (押すと伝えません)' : '開いているノートを伝えていません (押すと伝えます)'}
          onClick={() => { chat.setAttach(!attach) }}
        >
          <FileText size={11} /><span>{currentPath.slice(currentPath.lastIndexOf('/') + 1).replace(/\.md$/i, '')}</span>
        </button>
      )}
      <div className="agent-input">
        <textarea
          ref={input}
          rows={1}
          value={draft}
          aria-label="エージェントへの発言"
          placeholder={ready ? 'エージェントに頼む' : '接続先を設定すると使えます'}
          onChange={(event) => { chat.setDraft(event.target.value) }}
          onKeyDown={onKeyDown}
        />
        {running
          ? <button type="button" className="agent-stop" aria-label="中断" title="中断" onClick={() => { void chat.abort() }}><Square size={13} /></button>
          : <button type="button" className="agent-send" aria-label="送信" title="送信 (Enter)" disabled={!ready || sending || draft.trim() === ''} onClick={send}><ArrowUp size={16} /></button>}
      </div>
    </div>
  )
}

function Pane(): JSX.Element {
  const { error } = useChat()
  useEffect(() => { void chat.enter() }, [])
  return (
    <div className="agent-pane">
      <Bar />
      <Messages />
      {error !== null && <p className="agent-error is-bar" role="alert">{error}</p>}
      <Composer />
    </div>
  )
}

export default defineUiFeature({
  name: 'agent',
  requires: 'agent',
  panelTab: { label: 'Agent', icon: <Sparkles size={13} />, render: () => <Pane /> },
  overlay: () => <Overlay />,
  settings: [
    { id: 'agent', title: 'エージェント', icon: <Sparkles size={16} />, render: () => <AgentSettings /> },
    { id: 'agent-privacy', title: '見せない場所', icon: <EyeOff size={16} />, sub: `エージェントに見せないノートを決めます。${PRIVACY_SUB}`, render: () => <Loaded>{() => <PrivacyForm />}</Loaded> },
  ],
  commands: (shell) => [{ id: 'agent.open', title: 'エージェントを開く', run: () => { shell.openPanel('agent') } }],
})

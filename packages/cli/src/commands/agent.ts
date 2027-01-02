import { CAPABILITIES, normalizePrivacyPattern, PRESETS, WEB_WARNING } from '@loamium/shared'
import { api } from '../client'
import { FailedError, need, textOf, UsageError, type Args, type Command, type Io } from '../command'

/** 権限の指定を読む。プリセットの名前か、権限の名前のカンマ区切り。知らない名前があれば断る */
function grantsOf(text: string, io: Io): string | string[] {
  if (PRESETS.some((preset) => preset.id === text)) return text
  const names = text.split(',').map((name) => name.trim()).filter((name) => name !== '')
  const unknown = names.find((name) => !CAPABILITIES.some((item) => item.id === name))
  if (unknown !== undefined) {
    throw new UsageError(`権限「${unknown}」はありません。使えるもの: ${[...PRESETS, ...CAPABILITIES].map((item) => item.id).join(' ')}`)
  }
  if (names.includes('web')) io.note(`注意: ${WEB_WARNING}\n`)
  return names
}

/** 応答を流す。答えだけを標準出力へ、途中経過は標準エラーへ (パイプで受けられるように) */
async function ask(id: string, text: string, note: string | undefined, io: Io): Promise<void> {
  const stop = (): void => { void api.stopAgent(id).catch(() => { process.exit(130) }) }
  process.once('SIGINT', stop)
  const names = new Map<string, string>()
  const errors: string[] = []
  let open = false
  const line = (): void => { if (open) io.out('\n'); open = false }
  try {
    for await (const event of api.askAgent(id, text, note)) {
      if (event.type === 'text') { io.out(event.text); open = !event.text.endsWith('\n') }
      else if (event.type === 'assistant') line()
      else if (event.type === 'tool') {
        line()
        names.set(event.id, event.name)
        io.note(`  › ${event.name} ${event.summary}\n`)
      } else if (event.type === 'tool_end' && event.message !== undefined) {
        io.note(`  ✗ ${names.get(event.id) ?? ''}: ${event.message}\n`)
      } else if (event.type === 'error') {
        line()
        errors.push(event.message)
      }
    }
  } finally {
    process.off('SIGINT', stop)
  }
  line()
  const { notice } = await api.agentSession(id)
  if (notice !== undefined) io.note(`${notice}\n`)
  if (errors.length > 0) throw new FailedError(errors.join('\n'), 'agent_failed')
}

async function config(args: Args, io: Io): Promise<void> {
  const allow = args.value('allow')
  const change = Object.fromEntries(Object.entries({
    api: args.value('api'), baseUrl: args.value('url'), model: args.value('model'), apiKey: args.value('key'),
    permissions: allow === undefined ? undefined : grantsOf(allow, io),
    searchUrl: args.value('search-url'), searchKey: args.value('search-key'),
  }).filter(([, value]) => value !== undefined))
  const now = Object.keys(change).length === 0 ? await api.agentConfig() : await api.setAgentConfig(change)
  io.out(`接続先: ${now.baseUrl === '' ? '(未設定)' : `${now.baseUrl} (${now.api})`}\n`)
  io.out(`モデル: ${now.model === '' ? '(未設定)' : now.model}\nAPI キー: ${now.hasKey ? 'あり' : 'なし'}\n`)
  io.out(`新しい会話の権限: ${now.permissions.join(' ')}\n`)
  io.out(`Web の検索先: ${now.searchUrl === '' ? '組み込み (DuckDuckGo)' : `${now.searchUrl} (API キー: ${now.hasSearchKey ? 'あり' : 'なし'})`}\n`)
  if (now.problem !== undefined) io.note(`${now.problem}\n`)
}

async function privacy(hide: boolean, rest: readonly string[], io: Io): Promise<void> {
  const names = rest.map(normalizePrivacyPattern)
  if (!hide && names.length === 0) throw new UsageError('見せない場所から外すものを指定してください')
  const now = await api.agentPrivacy()
  // 壊れたまま足すと、読めなかった分が消えて見えるようになってしまう
  if (now.problem !== undefined) throw new FailedError(`.loamium/agent-privacy.json が壊れているので、全部を隠しています: ${now.problem}`, 'broken_privacy')
  const missing = hide ? [] : names.filter((name) => !now.deny.includes(name))
  if (missing.length > 0) throw new FailedError(`一覧にありません: ${missing.join(' ')}`, 'not_found')
  const { deny } = names.length === 0 ? now
    : await api.setAgentPrivacy(hide ? [...now.deny, ...names] : now.deny.filter((name) => !names.includes(name)))
  io.out(deny.length === 0 ? '見せない場所はありません\n' : `${deny.join('\n')}\n`)
}

async function show(id: string, io: Io): Promise<void> {
  const session = await api.agentSession(id)
  io.out(`# ${session.title}\n\n権限: ${session.permissions.join(' ')}${session.running ? ' (応答の途中)' : ''}\n`)
  for (const message of session.messages) {
    io.out(`\n${message.role === 'user' ? '> ' : ''}${message.text.replace(/\n/g, message.role === 'user' ? '\n> ' : '\n')}\n`)
    for (const tool of message.tools ?? []) {
      io.out(`  › ${tool.name} ${tool.summary}${tool.status === 'done' ? '' : ` [${tool.message ?? tool.status}]`}\n`)
    }
    if (message.error !== undefined) io.out(`エラー: ${message.error}\n`)
    if (message.stopped === true) io.out('(中断しました)\n')
  }
}

export const agentCommands: Record<string, Command> = {
  agent: {
    usage: [
      ['agent', 'エージェントとの会話の一覧'],
      ['agent ask <text>', 'エージェントに頼む (--session <id> で続きから / --allow 権限 / --note <path> で対象のノート)'],
      ['agent show <id>', '会話を表示する'],
      ['agent allow <id> <権限>', '会話の権限を変える (read-only / notes-rw / full か、権限の名前をカンマ区切りで)'],
      ['agent stop <id>', '応答を中断する'],
      ['agent rm <id>', '会話を削除する'],
      ['agent hide [path...]', 'エージェントに見せない場所を表示する・足す'],
      ['agent unhide <path...>', '見せない場所から外す'],
      ['agent config', '接続先を表示・変更する (--api openai|anthropic --url --model --key --allow 新しい会話の権限 --search-url --search-key Web の検索先)'],
    ],
    options: ['session', 'allow', 'note', 'api', 'url', 'model', 'key', 'search-url', 'search-key'],
    async run(args, io) {
      const [action, ...rest] = args.rest
      switch (action) {
        case undefined:
          for (const { id, title, updatedAt } of await api.agentSessions()) io.out(`${id}  ${updatedAt}  ${title}\n`)
          return
        case 'config': return config(args, io)
        case 'hide': return privacy(true, rest, io)
        case 'unhide': return privacy(false, rest, io)
        case 'ask': {
          const text = need((await textOf(rest, io)).trim(), '頼むこと')
          const allow = args.value('allow')
          const grants = allow === undefined ? undefined : grantsOf(allow, io)
          let id = args.value('session')
          if (id === undefined) {
            id = (await api.newAgentSession(grants)).id
            io.note(`会話: ${id}\n`)
          } else if (grants !== undefined) await api.allowAgent(id, grants)
          return ask(id, text, args.value('note'), io)
        }
        case 'show': case 'allow': case 'stop': case 'rm': break
        default: throw new UsageError(`未知の操作: agent ${action}`)
      }
      const id = need(rest[0], '会話の id (`loamium agent` で一覧) ')
      if (action === 'show') return show(id, io)
      if (action === 'stop') { await api.stopAgent(id); io.out('中断しました\n'); return }
      if (action === 'rm') { await api.removeAgentSession(id); io.out(`削除しました: ${id}\n`); return }
      io.out(`この会話の権限: ${(await api.allowAgent(id, grantsOf(need(rest[1], '権限'), io))).permissions.join(' ')}\n`)
    },
  },
}

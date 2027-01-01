#!/usr/bin/env node
import { CAPABILITIES, normalizePrivacyPattern, PRESETS } from '@loamium/shared'
import { api, ApiError, baseUrl, type TreeNode } from './client'

const USAGE = `loamium — ローカル Markdown ノート

使い方:
  loamium ls                     ノートのパス一覧
  loamium tree                   フォルダ階層を表示する
  loamium cat <path>             ノートを読む
  loamium write <path>           標準入力からノートを書く (既存は上書き)
  loamium append <path> [text]   ノートに追記する (--section=見出し / --top。text が無ければ標準入力)
  loamium patch <path> <old> <new>  1 か所だけ置き換える (無い・複数あると失敗)
  loamium new <path>             ノートを新規作成する (既存があれば失敗)
  loamium new --template <名前>  テンプレートから作る (--var 変数=値 を必要なだけ / --date YYYY-MM-DD)
  loamium templates              テンプレートと、埋める変数の一覧
  loamium template-options <名前> <変数>  動く選択肢 (optionsQuery) の候補 (--var 変数=値)
  loamium commands               スマートコマンドと、聞く値の一覧
  loamium command run <id>       スマートコマンドを実行する (--param 名前=値 を必要なだけ)
  loamium command options <id> <名前>  動く選択肢 (optionsQuery) の候補 (--param 名前=値)
  loamium mv <from> <to>         ノート/フォルダをリネーム・移動する
  loamium rm <path>              ノート/フォルダを削除する (フォルダは中身ごと)
  loamium mkdir <path>           フォルダを作る
  loamium journal [date]         デイリージャーナルを表示する (無ければ作る)
  loamium journal-append <text>  ジャーナルに追記する (--date=YYYY-MM-DD --section=見出し)
  loamium search <query>         ノート名と本文を全文検索する (--limit=N)
  loamium watch                  vault の変更を 1 行ずつ流す (Ctrl+C で終了)
  loamium fmt [--dry-run]        vault 全体を標準 Markdown へ正規化する
  loamium agent                  エージェントとの会話の一覧
  loamium agent ask <text>       エージェントに頼む (--session <id> で続きから / --allow 権限 / --note <path> で対象のノート)
  loamium agent show <id>        会話を表示する
  loamium agent allow <id> <権限>  会話の権限を変える (read-only / notes-rw / full か、権限の名前をカンマ区切りで)
  loamium agent stop <id>        応答を中断する
  loamium agent rm <id>          会話を削除する
  loamium agent hide [path...]   エージェントに見せない場所を表示する・足す
  loamium agent unhide <path...> 見せない場所から外す
  loamium agent config           接続先を表示・変更する (--api openai|anthropic --url --model --key --allow 新しい会話の権限)
  loamium tools                  エージェント操作ツールの一覧
  loamium help [topic]           help 知識ベースを引く

接続先は LOAMIUM_URL (既定: ${baseUrl()})。先に \`make serve\` でサーバを起動してください。
`

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const c of process.stdin) chunks.push(Buffer.from(c))
  return Buffer.concat(chunks).toString('utf8')
}

/** `--name=値` の値 */
function optionOf(args: string[], name: string): string | undefined {
  return args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)
}

/** `--name=値` と `--name 値` のどちらでも受け、書いた順に全部返す。残りの引数も返す */
function takeOptions(args: string[], names: readonly string[]): { values: Record<string, string[]>; rest: string[] } {
  const values: Record<string, string[]> = Object.fromEntries(names.map((name) => [name, []]))
  const rest: string[] = []
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? ''
    const name = names.find((item) => arg === `--${item}` || arg.startsWith(`--${item}=`))
    if (name === undefined) { rest.push(arg); continue }
    if (arg === `--${name}`) i += 1
    values[name]?.push(arg === `--${name}` ? args[i] ?? '' : arg.slice(name.length + 3))
  }
  return { values, rest }
}

/** `変数=値` の並び。`=` が無いものがあれば null */
function varsOf(pairs: readonly string[]): Record<string, string> | null {
  if (pairs.some((pair) => pair.indexOf('=') < 1)) return null
  return Object.fromEntries(pairs.map((pair) => [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)]))
}

/** 権限の指定を読む。プリセットの名前か、権限の名前のカンマ区切り。知らない名前があれば投げる */
function grantsOf(text: string): string | string[] {
  if (PRESETS.some((preset) => preset.id === text)) return text
  const names = text.split(',').map((name) => name.trim()).filter((name) => name !== '')
  const unknown = names.find((name) => !CAPABILITIES.some((item) => item.id === name))
  if (unknown !== undefined) {
    throw new Error(`権限「${unknown}」はありません。使えるもの: ${[...PRESETS, ...CAPABILITIES].map((item) => item.id).join(' ')}`)
  }
  return names
}

/** 応答を流す。答えだけを標準出力へ、途中経過は標準エラーへ (パイプで受けられるように) */
async function ask(id: string, text: string, note: string | undefined): Promise<number> {
  const stop = (): void => { void api.stopAgent(id).catch(() => { process.exit(130) }) }
  process.once('SIGINT', stop)
  const names = new Map<string, string>()
  let failed = false
  let open = false
  const line = (): void => { if (open) process.stdout.write('\n'); open = false }
  try {
    for await (const event of api.askAgent(id, text, note)) {
      if (event.type === 'text') { process.stdout.write(event.text); open = !event.text.endsWith('\n') }
      else if (event.type === 'assistant') line()
      else if (event.type === 'tool') {
        line()
        names.set(event.id, event.name)
        process.stderr.write(`  › ${event.name} ${event.summary}\n`)
      } else if (event.type === 'tool_end' && event.message !== undefined) {
        process.stderr.write(`  ✗ ${names.get(event.id) ?? ''}: ${event.message}\n`)
      } else if (event.type === 'error') {
        line()
        failed = true
        process.stderr.write(`エラー: ${event.message}\n`)
      }
    }
  } finally {
    process.off('SIGINT', stop)
  }
  line()
  const { notice } = await api.agentSession(id)
  if (notice !== undefined) process.stderr.write(`${notice}\n`)
  return failed ? 1 : 0
}

async function agent(args: string[]): Promise<number> {
  const { values, rest: [action, ...rest] } = takeOptions(args, ['session', 'allow', 'note', 'api', 'url', 'model', 'key'])
  const option = (name: string): string | undefined => values[name]?.at(-1)
  const allow = option('allow')

  if (action === undefined) {
    for (const { id, title, updatedAt } of await api.agentSessions()) process.stdout.write(`${id}  ${updatedAt}  ${title}\n`)
    return 0
  }
  if (action === 'config') {
    const change = Object.fromEntries(Object.entries({
      api: option('api'), baseUrl: option('url'), model: option('model'), apiKey: option('key'),
      permissions: allow === undefined ? undefined : grantsOf(allow),
    }).filter(([, value]) => value !== undefined))
    const config = Object.keys(change).length === 0 ? await api.agentConfig() : await api.setAgentConfig(change)
    process.stdout.write(`接続先: ${config.baseUrl === '' ? '(未設定)' : `${config.baseUrl} (${config.api})`}\n`)
    process.stdout.write(`モデル: ${config.model === '' ? '(未設定)' : config.model}\nAPI キー: ${config.hasKey ? 'あり' : 'なし'}\n`)
    process.stdout.write(`新しい会話の権限: ${config.permissions.join(' ')}\n`)
    if (config.problem !== undefined) process.stderr.write(`${config.problem}\n`)
    return 0
  }
  if (action === 'hide' || action === 'unhide') {
    const names = rest.map(normalizePrivacyPattern)
    const now = await api.agentPrivacy()
    // 壊れたまま足すと、読めなかった分が消えて見えるようになってしまう
    if (now.problem !== undefined) { process.stderr.write(`.loamium/agent-privacy.json が壊れているので、全部を隠しています: ${now.problem}\n`); return 1 }
    const missing = action === 'unhide' ? names.filter((name) => !now.deny.includes(name)) : []
    if (missing.length > 0) { process.stderr.write(`一覧にありません: ${missing.join(' ')}\n`); return 1 }
    const { deny } = names.length === 0 ? now
      : await api.setAgentPrivacy(action === 'hide' ? [...now.deny, ...names] : now.deny.filter((name) => !names.includes(name)))
    process.stdout.write(deny.length === 0 ? '見せない場所はありません\n' : `${deny.join('\n')}\n`)
    return 0
  }
  if (action === 'ask') {
    const text = rest.length > 0 ? rest.join(' ') : process.stdin.isTTY === true ? '' : await readStdin()
    if (text.trim() === '') { process.stderr.write('頼むことを書いてください\n'); return 2 }
    const grants = allow === undefined ? undefined : grantsOf(allow)
    let id = option('session')
    if (id === undefined) {
      id = (await api.newAgentSession(grants)).id
      process.stderr.write(`会話: ${id}\n`)
    } else if (grants !== undefined) await api.allowAgent(id, grants)
    return ask(id, text, option('note'))
  }

  const [id, grants] = rest
  if (!['show', 'allow', 'stop', 'rm'].includes(action)) { process.stderr.write(`未知の操作: agent ${action}\n`); return 2 }
  if (id === undefined) { process.stderr.write('会話の id を指定してください (`loamium agent` で一覧)\n'); return 2 }
  if (action === 'stop') { await api.stopAgent(id); process.stdout.write('中断しました\n'); return 0 }
  if (action === 'rm') { await api.removeAgentSession(id); process.stdout.write(`削除しました: ${id}\n`); return 0 }
  if (action === 'allow') {
    if (grants === undefined) { process.stderr.write('権限を指定してください\n'); return 2 }
    process.stdout.write(`この会話の権限: ${(await api.allowAgent(id, grantsOf(grants))).permissions.join(' ')}\n`)
    return 0
  }
  const session = await api.agentSession(id)
  process.stdout.write(`# ${session.title}\n\n権限: ${session.permissions.join(' ')}${session.running ? ' (応答の途中)' : ''}\n`)
  for (const message of session.messages) {
    process.stdout.write(`\n${message.role === 'user' ? '> ' : ''}${message.text.replace(/\n/g, message.role === 'user' ? '\n> ' : '\n')}\n`)
    for (const tool of message.tools ?? []) {
      process.stdout.write(`  › ${tool.name} ${tool.summary}${tool.status === 'done' ? '' : ` [${tool.message ?? tool.status}]`}\n`)
    }
    if (message.error !== undefined) process.stdout.write(`エラー: ${message.error}\n`)
    if (message.stopped === true) process.stdout.write('(中断しました)\n')
  }
  return 0
}

async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv
  switch (cmd) {
    case undefined:
    case '-h':
    case '--help':
      process.stdout.write(USAGE)
      return 0

    case 'ls': {
      for (const p of await api.listNotes()) process.stdout.write(`${p}\n`)
      return 0
    }

    case 'tree': {
      const render = (nodes: TreeNode[], indent: string): void => {
        for (const n of nodes) {
          process.stdout.write(`${indent}${n.type === 'folder' ? `${n.name}/` : n.name}\n`)
          if (n.children) render(n.children, `${indent}  `)
        }
      }
      render(await api.tree(), '')
      return 0
    }

    case 'cat': {
      const path = rest[0]
      if (path === undefined) { process.stderr.write('パスを指定してください\n'); return 2 }
      process.stdout.write(await api.readNote(path))
      return 0
    }

    case 'write': {
      const path = rest[0]
      if (path === undefined) { process.stderr.write('パスを指定してください\n'); return 2 }
      await api.writeNote(path, await readStdin())
      process.stdout.write(`書き込みました: ${path}\n`)
      return 0
    }

    case 'append': {
      const [path, ...words] = rest.filter((a) => a !== '--top' && !a.startsWith('--section='))
      if (path === undefined) { process.stderr.write('パスを指定してください\n'); return 2 }
      const text = words.length > 0 ? words.join(' ') : process.stdin.isTTY === true ? '' : await readStdin()
      if (text.trim() === '') { process.stderr.write('追記する内容を指定してください\n'); return 2 }
      const section = optionOf(rest, 'section')
      await api.append(path, text, section !== undefined ? { section } : rest.includes('--top') ? { at: 'top' } : {})
      process.stdout.write(`追記しました: ${path}\n`)
      return 0
    }

    case 'patch': {
      const [path, old, next] = rest
      if (path === undefined || old === undefined || old === '' || next === undefined) {
        process.stderr.write('パスと、置き換える前後の文字列を指定してください\n'); return 2
      }
      await api.patch(path, old, next)
      process.stdout.write(`置き換えました: ${path}\n`)
      return 0
    }

    case 'new': {
      const { values, rest: [path] } = takeOptions(rest, ['template', 'var', 'date'])
      const template = values['template']?.at(-1)
      if (template !== undefined) {
        const vars = varsOf(values['var'] ?? [])
        if (vars === null) { process.stderr.write('--var は 変数=値 の形で指定してください\n'); return 2 }
        process.stdout.write(`作成しました: ${await api.instantiate(template, vars, values['date']?.at(-1))}\n`)
        return 0
      }
      if (path === undefined) { process.stderr.write('パスを指定してください\n'); return 2 }
      // 標準入力がパイプされていれば本文として使う (対話なら空ノート)
      await api.createNote(path, process.stdin.isTTY === true ? '' : await readStdin())
      process.stdout.write(`作成しました: ${path}\n`)
      return 0
    }

    case 'templates': {
      for (const { name, description, target, vars } of await api.templates()) {
        process.stdout.write(`${name}${description === undefined ? '' : ` — ${description}`}\n`)
        process.stdout.write(`  保存先: ${target ?? name}\n`)
        for (const item of vars) {
          const notes = [item.type, ...(item.required ? ['必須'] : []), ...(item.options === undefined ? [] : [item.options.join(' / ')])]
          process.stdout.write(`  ${item.name} (${notes.join('、')})\n`)
        }
      }
      return 0
    }

    case 'template-options': {
      const { values, rest: [name, varName] } = takeOptions(rest, ['var'])
      const vars = varsOf(values['var'] ?? [])
      if (name === undefined || varName === undefined || vars === null) {
        process.stderr.write('テンプレートと変数の名前を指定してください (--var は 変数=値 の形)\n'); return 2
      }
      const { options, truncated } = await api.templateOptions(name, varName, vars)
      for (const option of options) process.stdout.write(`${option}\n`)
      if (truncated) process.stderr.write('(件数が多いため打ち切りました)\n')
      return 0
    }

    case 'commands': {
      for (const { id, name, description, params, problem } of await api.commands()) {
        process.stdout.write(`${id} — ${name}${description === undefined ? '' : `: ${description}`}\n`)
        if (problem !== undefined) process.stdout.write(`  ⚠ ${problem}\n`)
        for (const item of params) {
          const notes = [item.type, ...(item.required ? ['必須'] : []), ...(item.options === undefined ? [] : [item.options.join(' / ')])]
          process.stdout.write(`  ${item.name} (${notes.join('、')})\n`)
        }
      }
      return 0
    }

    case 'command': {
      const { values, rest: [action, id, param] } = takeOptions(rest, ['param'])
      const params = varsOf(values['param'] ?? [])
      if (params === null) { process.stderr.write('--param は 名前=値 の形で指定してください\n'); return 2 }
      if (action === 'run' && id !== undefined) {
        const { ok, results, open } = await api.runCommand(id, params)
        // 1 手順 1 行 (タブ区切り)
        const marks = { done: 'ok', skipped: 'skip', failed: 'fail', waiting: 'wait' }
        for (const item of results) {
          process.stdout.write(`${[marks[item.status], item.kind, item.path ?? (item.status === 'done' ? '' : item.message ?? '')].join('\t').trimEnd()}\n`)
          // AI の返事。何行にもなるので、次の行から出す
          if (item.status === 'done' && item.message !== undefined) process.stdout.write(`${item.message}\n`)
        }
        if (open !== undefined) process.stdout.write(`open\t${open}\n`)
        return ok ? 0 : 1
      }
      if (action === 'options' && id !== undefined && param !== undefined) {
        const { options, truncated } = await api.commandOptions(id, param, params)
        for (const option of options) process.stdout.write(`${option}\n`)
        if (truncated) process.stderr.write('(件数が多いため打ち切りました)\n')
        return 0
      }
      process.stderr.write('command run <id> か command options <id> <名前> の形で指定してください\n')
      return 2
    }

    case 'mv': {
      const [from, to] = rest
      if (from === undefined || to === undefined) {
        process.stderr.write('移動元と移動先を指定してください\n'); return 2
      }
      await api.move(from, to)
      process.stdout.write(`${from} → ${to}\n`)
      return 0
    }

    case 'rm': {
      const path = rest[0]
      if (path === undefined) { process.stderr.write('パスを指定してください\n'); return 2 }
      // フォルダかノートかはサーバー側が判別する。CLI は入口を分けない
      if (path.endsWith('.md')) await api.removeNote(path)
      else await api.removeFolder(path)
      process.stdout.write(`削除しました: ${path}\n`)
      return 0
    }

    case 'mkdir': {
      const path = rest[0]
      if (path === undefined) { process.stderr.write('パスを指定してください\n'); return 2 }
      await api.createFolder(path)
      process.stdout.write(`作成しました: ${path}/\n`)
      return 0
    }

    case 'journal': {
      // date は today / yesterday / +3d / YYYY-MM-DD。省略時は今日
      const { content, path, created } = await api.journal(rest[0])
      process.stdout.write(content)
      if (created) process.stderr.write(`(${path} を新規作成しました)\n`)
      return 0
    }

    case 'journal-append': {
      const text = rest.filter((a) => !a.startsWith('--date=') && !a.startsWith('--section=')).join(' ')
      if (text === '') { process.stderr.write('追記する内容を指定してください\n'); return 2 }
      const { path } = await api.journalAppend(text, optionOf(rest, 'date'), optionOf(rest, 'section'))
      process.stdout.write(`追記しました: ${path}\n`)
      return 0
    }

    case 'search': {
      const limitArg = rest.find((a) => a.startsWith('--limit='))
      const query = rest.filter((a) => !a.startsWith('--limit=')).join(' ')
      if (query === '') { process.stderr.write('検索語を指定してください\n'); return 2 }
      const { hits, truncated } = await api.search(
        query, limitArg === undefined ? undefined : Number(limitArg.slice('--limit='.length)))
      for (const h of hits) {
        // grep 互換の `path:line: text` 形式にして、エディタから飛べるようにする
        process.stdout.write(`${h.path}:${h.line}: ${h.snippet}\n`)
      }
      if (hits.length === 0) process.stderr.write('一致するノートはありませんでした\n')
      else if (truncated) process.stderr.write('(件数が多いため打ち切りました。--limit で増やせます)\n')
      return 0
    }

    case 'watch': {
      for await (const { op, path } of api.events()) process.stdout.write(`${op} ${path}\n`)
      return 0
    }

    case 'fmt': {
      const dryRun = rest.includes('--dry-run')
      const { scanned, changed } = await api.fmt(dryRun)
      for (const p of changed) process.stdout.write(`  ${dryRun ? 'M' : '正規化'} ${p}\n`)
      process.stdout.write(
        changed.length === 0
          ? `${scanned} 件を確認。すべて正規形です。\n`
          : dryRun
            ? `\n${scanned} 件中 ${changed.length} 件が変更されます (--dry-run のため書き込んでいません)。\n`
            : `\n${scanned} 件中 ${changed.length} 件を正規化しました。\n`,
      )
      return 0
    }

    case 'agent': return agent(rest)

    case 'tools': {
      for (const t of await api.tools()) {
        process.stdout.write(`  ${t.name.padEnd(14)} [${t.capability}] ${t.description}\n`)
      }
      return 0
    }

    case 'help': {
      const topic = rest[0]
      if (topic === undefined) {
        for (const t of await api.helpTopics()) process.stdout.write(`  ${t}\n`)
        return 0
      }
      process.stdout.write(await api.help(topic))
      return 0
    }

    default:
      process.stderr.write(`未知のコマンド: ${cmd}\n\n${USAGE}`)
      return 2
  }
}

// `| head` などで受け手が先に閉じただけなら、黙って終わる
process.stdout.on('error', (error: NodeJS.ErrnoException) => { process.exit(error.code === 'EPIPE' ? 0 : 1) })

try {
  process.exitCode = await main(process.argv.slice(2))
} catch (err: unknown) {
  if (err instanceof ApiError) {
    process.stderr.write(`エラー: ${err.message}\n`)
    if (err.status === 0 || err.status >= 500) {
      process.stderr.write(`サーバが起動しているか確認してください (${baseUrl()})\n`)
    }
  } else if (err instanceof Error && err.message.includes('fetch failed')) {
    process.stderr.write(`サーバに接続できません (${baseUrl()})。\`make serve\` で起動してください。\n`)
  } else {
    process.stderr.write(`エラー: ${err instanceof Error ? err.message : String(err)}\n`)
  }
  process.exitCode = 1
}

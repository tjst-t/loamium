#!/usr/bin/env node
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
          process.stdout.write(`${[marks[item.status], item.kind, item.path ?? item.message ?? ''].join('\t').trimEnd()}\n`)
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
    process.stderr.write(`エラー: ${String(err)}\n`)
  }
  process.exitCode = 1
}

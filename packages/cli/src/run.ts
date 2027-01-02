import { VaultPathError } from '@loamium/shared'
import { ApiError, baseUrl, latest, UnreachableError } from './client'
import { FailedError, parseArgs, UsageError, type Command, type Io } from './command'
import { agentCommands } from './commands/agent'
import { automationCommands } from './commands/automation'
import { findCommands } from './commands/find'
import { noteCommands } from './commands/notes'
import { syncCommands } from './commands/sync'

/** 全部のコマンド。使い方の表示も、ここから作る */
export const COMMANDS: Readonly<Record<string, Command>> = {
  ...noteCommands, ...findCommands, ...automationCommands, ...syncCommands, ...agentCommands,
}

const GROUPS: readonly (readonly [string, Record<string, Command>])[] = [
  ['ノート', noteCommands], ['調べる・直す', findCommands], ['テンプレート・スマートコマンド・サーバー', automationCommands], ['同期', syncCommands], ['エージェント', agentCommands],
]

const linesOf = (command: Command): string =>
  command.usage.map(([form, about]) => `  loamium ${form}\n      ${about}\n`).join('')

export const usage = (): string => `loamium — ローカル Markdown ノート

${GROUPS.map(([title, commands]) => `${title}:\n${Object.values(commands).map(linesOf).join('')}`).join('\n')}
どのコマンドにも付けられるもの:
  --json   REST の応答をそのまま JSON で出す (失敗したら標準エラーに {"error","message"} を 1 行)
  --help   そのコマンドの使い方
  --       ここから後ろは、-- で始まっていても文字として扱う

終了コード: 0 = できた / 1 = 失敗した・サーバーに届かない / 2 = 使い方の間違い
接続先は LOAMIUM_URL (既定: ${baseUrl()})。先に \`make serve\` でサーバを起動してください。
`

export function findCommand(name: string): Command | undefined {
  if (Object.hasOwn(COMMANDS, name)) return COMMANDS[name]
  return Object.values(COMMANDS).find((command) => command.aliases?.includes(name) === true)
}

export interface Streams {
  stdout(data: string | Uint8Array): void
  stderr(text: string): void
  stdin(): Promise<string>
}

/** `--json` と `--help` はどのコマンドにも付けられる。`--` から後ろは見ない */
function takeCommon(argv: readonly string[]): { json: boolean; help: boolean; args: string[] } {
  const end = argv.includes('--') ? argv.indexOf('--') : argv.length
  const before = argv.slice(0, end)
  const common = ['--json', '--help', '-h']
  return {
    json: before.includes('--json'),
    help: before.includes('--help') || before.includes('-h'),
    args: [...before.filter((arg) => !common.includes(arg)), ...argv.slice(end)],
  }
}

function describe(error: unknown): { code: string; message: string; exit: number } {
  const message = error instanceof Error ? error.message : String(error)
  if (error instanceof UsageError) return { code: 'usage', message, exit: 2 }
  if (error instanceof VaultPathError) return { code: 'invalid_path', message, exit: 1 }
  if (error instanceof UnreachableError) {
    return { code: 'unreachable', message: `サーバに接続できません (${baseUrl()})。\`make serve\` で起動してください。`, exit: 1 }
  }
  return { code: error instanceof ApiError || error instanceof FailedError ? error.code : 'failed', message, exit: 1 }
}

/** 1 回ぶん実行して、終了コードを返す */
export async function run(argv: readonly string[], streams: Streams): Promise<number> {
  const { json, help, args: [name, ...rest] } = takeCommon(argv)
  const io: Io = {
    json,
    out: (text) => { if (!json) streams.stdout(text) },
    note: (text) => { if (!json) streams.stderr(text) },
    raw: (data) => { streams.stdout(data) },
    stdin: () => streams.stdin(),
  }
  latest.body = undefined
  const printJson = (body: unknown): void => { if (json && body !== undefined) streams.stdout(`${JSON.stringify(body)}\n`) }
  try {
    if (name === undefined) { streams.stdout(usage()); return 0 }
    const command = findCommand(name)
    if (command === undefined) throw new UsageError(`未知のコマンド: ${name} (\`loamium --help\` で一覧)`)
    if (help) { streams.stdout(linesOf(command)); return 0 }
    const outcome = await command.run(parseArgs(rest, command), io)
    printJson(outcome === undefined ? latest.body : outcome.json)
    return 0
  } catch (error: unknown) {
    const { code, message, exit } = describe(error)
    // 届いた応答が「失敗した」と言っているときは、その中身も渡す (どの手順まで済んだかなど)
    if (error instanceof FailedError) printJson(latest.body)
    streams.stderr(json ? `${JSON.stringify({ error: code, message })}\n` : `エラー: ${message}\n`)
    return exit
  }
}

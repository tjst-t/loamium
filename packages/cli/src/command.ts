/** 使い方の間違い (終了コード 2) */
export class UsageError extends Error {
  override readonly name = 'UsageError'
}

/** 届いたが、うまくいかなかった (終了コード 1) */
export class FailedError extends Error {
  override readonly name = 'FailedError'
  constructor(message: string, readonly code = 'failed') { super(message) }
}

export interface Io {
  /** 結果。`--json` のときは出さない (代わりに応答の JSON が出る) */
  out(text: string): void
  /** 途中経過や添え書き。標準エラーへ。`--json` のときは出さない */
  note(text: string): void
  /** `--json` でもそのまま標準出力へ */
  raw(data: string | Uint8Array): void
  json: boolean
  /** パイプされた標準入力。対話 (端末) なら空 */
  stdin(): Promise<string>
}

export interface Args {
  /** オプション以外の引数 */
  rest: string[]
  /** 最後に書かれた値 */
  value(name: string): string | undefined
  /** 書いた順の全部 */
  values(name: string): string[]
  has(flag: string): boolean
}

/** `json` は `--json` の中身。省くと、最後に受け取った REST の応答 */
export type Outcome = void | { json: unknown }

export interface Command {
  /** 使い方の行: [書き方, 説明] */
  usage: readonly (readonly [string, string])[]
  /** 値を取るオプション (`--name 値` / `--name=値`) */
  options?: readonly string[]
  /** 値の無いオプション */
  flags?: readonly string[]
  /** 別名 (旧版の名前) */
  aliases?: readonly string[]
  run(args: Args, io: Io): Promise<Outcome>
}

/**
 * 引数を分ける。`--` から後ろは、`-` で始まっていても普通の引数として扱う。
 * 知らない `--名前` は断る (打ち間違いを黙って本文や検索語に混ぜない)。
 */
export function parseArgs(argv: readonly string[], spec: Pick<Command, 'options' | 'flags'>): Args {
  const values = new Map<string, string[]>()
  const flags = new Set<string>()
  const rest: string[] = []
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? ''
    if (arg === '--') { rest.push(...argv.slice(i + 1)); break }
    const [, name, inline] = /^--([a-z][a-z-]*)(?:=([\s\S]*))?$/.exec(arg) ?? []
    if (name === undefined) { rest.push(arg); continue }
    if (spec.flags?.includes(name) === true && inline === undefined) { flags.add(name); continue }
    if (spec.options?.includes(name) !== true) {
      throw new UsageError(`使えないオプションです: ${arg} (文字として渡すなら、その前に -- を置いてください)`)
    }
    const value = inline ?? argv[i + 1]
    if (value === undefined) throw new UsageError(`--${name} の値を指定してください`)
    if (inline === undefined) i += 1
    values.set(name, [...values.get(name) ?? [], value])
  }
  return {
    rest,
    value: (name) => values.get(name)?.at(-1),
    values: (name) => values.get(name) ?? [],
    has: (flag) => flags.has(flag),
  }
}

/** 必ず要る引数。無い・空なら使い方の間違い */
export function need(value: string | undefined, what: string): string {
  if (value === undefined || value === '') throw new UsageError(`${what}を指定してください`)
  return value
}

/** `変数=値` の並び */
export function pairsOf(args: Args, option: string): Record<string, string> {
  return Object.fromEntries(args.values(option).map((pair) => {
    const at = pair.indexOf('=')
    if (at < 1) throw new UsageError(`--${option} は 名前=値 の形で指定してください`)
    return [pair.slice(0, at), pair.slice(at + 1)]
  }))
}

/** 0 以上の整数 */
export function wholeNumber(text: string, what: string): number {
  if (!/^\d+$/.test(text)) throw new UsageError(`${what}は数で指定してください: ${text}`)
  return Number(text)
}

/** 引数に書かれた本文。無ければ標準入力 */
export async function textOf(words: readonly string[], io: Io): Promise<string> {
  return words.length > 0 ? words.join(' ') : io.stdin()
}

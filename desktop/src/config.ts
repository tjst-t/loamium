import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/** この端末だけの設定。ノートのフォルダには置かない */
export interface Config {
  /** 最後に開いたフォルダ */
  vault?: string
  /** 最後に使ったポート。変わると、画面が覚えていること (幅や開閉) が別のものになる */
  port?: number
  window?: { width: number; height: number; x?: number; y?: number; maximized?: boolean }
}

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/** 壊れていても起動できるように、読めるところだけを使う */
export function parseConfig(text: string): Config {
  let raw: unknown
  try { raw = JSON.parse(text) } catch { return {} }
  if (typeof raw !== 'object' || raw === null) return {}
  const { vault, port, window } = raw as Record<string, unknown>
  const config: Config = {}
  if (typeof vault === 'string' && vault !== '') config.vault = vault
  if (Number.isInteger(port) && (port as number) > 0 && (port as number) < 65536) config.port = port as number
  if (typeof window === 'object' && window !== null) {
    const { width, height, x, y, maximized } = window as Record<string, unknown>
    if (isNumber(width) && isNumber(height)) {
      config.window = {
        width, height,
        ...(isNumber(x) && isNumber(y) ? { x, y } : {}),
        ...(maximized === true ? { maximized } : {}),
      }
    }
  }
  return config
}

export function readConfig(file: string): Config {
  try { return parseConfig(readFileSync(file, 'utf8')) } catch { return {} }
}

/** 書いている途中で落ちても、前のものが残る */
export function writeConfig(file: string, config: Config): void {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(`${file}.tmp`, `${JSON.stringify(config, null, 2)}\n`)
  renameSync(`${file}.tmp`, file)
}

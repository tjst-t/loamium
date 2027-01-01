import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { privacyMatcher } from '@loamium/shared'

/**
 * エージェントに見せない場所の一覧 (ADR-0018)。`{ "deny": ["private", "仕事/給与"] }`
 * パスが並ぶだけで秘密は含まないので、接続先 (`agent.json`) と分けて git で追う。
 */
export const PRIVACY_FILE = '.loamium/agent-privacy.json'

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** 読めない・形が違うときは `problem` に理由を入れる */
export async function readPrivacy(root: string): Promise<{ deny: string[]; problem?: string }> {
  let text: string
  try {
    text = await readFile(join(root, PRIVACY_FILE), 'utf8')
  } catch (error: unknown) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return { deny: [] }
    return { deny: [], problem: messageOf(error) }
  }
  try {
    const value: unknown = JSON.parse(text)
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      const deny = 'deny' in value ? value.deny : []
      if (Array.isArray(deny) && deny.every((item) => typeof item === 'string')) return { deny }
    }
    return { deny: [], problem: '{ "deny": ["フォルダ"] } の形で書いてください' }
  } catch (error: unknown) {
    return { deny: [], problem: messageOf(error) }
  }
}

/** 毎回読み直す (変えたらすぐ効く)。**壊れていたら全部を隠す** — 見せてしまうと取り返せない */
export async function loadPrivacy(root: string): Promise<(path: string) => boolean> {
  const { deny, problem } = await readPrivacy(root)
  return problem === undefined ? privacyMatcher(deny) : () => true
}

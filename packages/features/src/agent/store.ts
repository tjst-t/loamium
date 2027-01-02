import { randomUUID } from 'node:crypto'
import { chmod, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Message } from '@earendil-works/pi-ai'
import { normalizePrivacyPattern, parseGrants, type Capability } from '@loamium/shared'
import { PRIVACY_FILE, readPrivacy } from '@loamium/server/src/agent-privacy'
import { InputError, VaultNotFoundError } from '@loamium/server/src/errors'
import type { Context } from 'cordis'
import type { AgentApi, AgentConfigRequest, AgentConfigView, AgentPrivacyView, SessionSummary } from './contract'

/**
 * 接続の設定と会話の保存。どちらも `.loamium/` に置く (このマシンだけのもので、消してもノートは無傷)。
 * ノートの API からは届かない場所なので、`ctx.vault` は通さずここだけが触る。
 */

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const textOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** 無ければ null。読めないときは投げる */
export async function readText(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8')
  } catch (error: unknown) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null
    throw error
  }
}

/** 途中で落ちても壊れたファイルを残さない。鍵や会話が入るので、本人だけが読めるようにする */
export async function writeJson(ctx: Context, dir: string, name: string, value: unknown): Promise<void> {
  await ctx.vault.ensureDir(dir)
  const temporary = join(dir, `${name}.${randomUUID()}.tmp`)
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  await chmod(temporary, 0o600)
  await rename(temporary, join(dir, name))
}

export const homeOf = (ctx: Context): string => join(ctx.vault.config.root, '.loamium')

// ---------------------------------------------------------------- 接続の設定

const CONFIG = 'agent.json'

/** 実際に話しかけるときに使う値 */
export interface Connection { api: AgentApi; baseUrl: string; model: string; apiKey: string }

async function readRaw(ctx: Context): Promise<Record<string, unknown>> {
  const text = await readText(join(homeOf(ctx), CONFIG))
  if (text === null) return {}
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error: unknown) {
    throw new InputError('invalid_config', `.loamium/agent.json を読めません: ${messageOf(error)}`)
  }
  if (!isRecord(value)) throw new InputError('invalid_config', '.loamium/agent.json の形が違います ({ … } で書いてください)')
  return value
}

const isHttpUrl = (text: string): boolean => {
  try { return ['http:', 'https:'].includes(new URL(text).protocol) } catch { return false }
}

/** 足りない・違うところ。無ければ null。まだ何も書いていないときは空文字 */
function problemOf(raw: Record<string, unknown>): string | null {
  const baseUrl = textOf(raw['baseUrl'])
  const model = textOf(raw['model'])
  if (baseUrl === '' && model === '') return ''
  if (raw['api'] !== 'openai' && raw['api'] !== 'anthropic') return 'API の種類 (api) は openai か anthropic で書いてください'
  if (!isHttpUrl(baseUrl)) return '接続先の URL は http:// か https:// で始めてください'
  if (model === '') return 'モデルの名前がありません'
  if (parseGrants(raw['permissions']) === null) return '権限 (permissions) の書き方が違います'
  const key = textOf(raw['apiKey'])
  if (key.startsWith('$') && (process.env[key.slice(1)] ?? '') === '') return `環境変数 ${key.slice(1)} がサーバーにありません`
  return null
}

/** Web の検索先 (旧版と同じ `webSearch: { endpoint, apiKey }`) */
function searchOf(raw: Record<string, unknown>): { url: string; apiKey: string } {
  const search = isRecord(raw['webSearch']) ? raw['webSearch'] : {}
  return { url: textOf(search['endpoint']), apiKey: textOf(search['apiKey']) }
}

const secretOf = (key: string): string => (key.startsWith('$') ? process.env[key.slice(1)] ?? '' : key)

function viewOf(raw: Record<string, unknown>): AgentConfigView {
  const problem = problemOf(raw)
  return {
    ready: problem === null,
    ...(problem === null || problem === '' ? {} : { problem }),
    api: raw['api'] === 'anthropic' ? 'anthropic' : 'openai',
    baseUrl: textOf(raw['baseUrl']),
    model: textOf(raw['model']),
    hasKey: textOf(raw['apiKey']) !== '',
    permissions: parseGrants(raw['permissions']) ?? [],
    searchUrl: searchOf(raw).url,
    hasSearchKey: searchOf(raw).apiKey !== '',
  }
}

export async function readConfig(ctx: Context): Promise<AgentConfigView> {
  try {
    return viewOf(await readRaw(ctx))
  } catch (error: unknown) {
    return { ...viewOf({}), permissions: [], ready: false, problem: messageOf(error) }
  }
}

/** 毎回読み直す (書き換えたら次の発言から効く) */
export async function connectionOf(ctx: Context): Promise<Connection> {
  const raw = await readRaw(ctx)
  const problem = problemOf(raw)
  if (problem !== null) throw new InputError('not_configured', problem === '' ? 'エージェントの接続先が設定されていません' : problem)
  const key = textOf(raw['apiKey'])
  return {
    api: raw['api'] === 'anthropic' ? 'anthropic' : 'openai',
    baseUrl: textOf(raw['baseUrl']),
    model: textOf(raw['model']),
    // ローカルの LLM は鍵が要らないが、SDK は空だと動かない
    apiKey: secretOf(key) || 'none',
  }
}

/** Web の検索先。決めていなければ null (組み込みのものを使う) */
export async function searchTargetOf(ctx: Context): Promise<{ url: string; apiKey: string } | null> {
  const { url, apiKey } = searchOf(await readRaw(ctx))
  if (url === '') return null
  if (!isHttpUrl(url)) throw new InputError('invalid_config', 'Web の検索先の URL は http:// か https:// で始めてください')
  const secret = secretOf(apiKey)
  if (apiKey !== '' && secret === '') throw new InputError('invalid_config', `環境変数 ${apiKey.slice(1)} がサーバーにありません`)
  return { url, apiKey: secret }
}

/** 画面から好きな環境変数を読んで外へ送れないように、鍵らしい名前だけを受ける */
function assertKey(key: string): void {
  if (key.startsWith('$') && !/^\$[A-Za-z0-9_]*API_KEY$/.test(key)) {
    throw new InputError('invalid_config', '環境変数は、名前が API_KEY で終わるものだけ使えます')
  }
}

function withSearch(before: Record<string, unknown>, { searchUrl, searchKey }: AgentConfigRequest): Record<string, unknown> {
  if (searchUrl === undefined && searchKey === undefined) return before
  for (const value of [searchUrl, searchKey]) {
    if (value !== undefined && typeof value !== 'string') throw new InputError('invalid_config', '検索先は文字で書いてください')
  }
  const { webSearch: _, ...rest } = before
  const old = searchOf(before)
  const url = (searchUrl ?? old.url).trim()
  if (url === '') return rest
  if (!isHttpUrl(url)) throw new InputError('invalid_config', 'Web の検索先の URL は http:// か https:// で始めてください')
  // 接続先と同じ。URL だけを替えて、保存してある鍵を別のサーバーへ送らせない
  if (url !== old.url && old.apiKey !== '' && searchKey === undefined) {
    throw new InputError('key_required', '検索先を変えるときは、検索の API キーも入れ直してください')
  }
  const apiKey = (searchKey ?? old.apiKey).trim()
  if (searchKey !== undefined) assertKey(apiKey)
  return { ...rest, webSearch: { endpoint: url, ...(apiKey === '' ? {} : { apiKey }) } }
}

/** 知らない欄 (旧版の設定など) は残す */
export async function writeConfig(ctx: Context, request: AgentConfigRequest): Promise<AgentConfigView> {
  const before = await readRaw(ctx)
  const next = { ...withSearch(before, request) }
  if (request.api !== undefined) next['api'] = request.api
  for (const key of ['baseUrl', 'model', 'apiKey'] as const) {
    if (request[key] === undefined) continue
    if (typeof request[key] !== 'string') throw new InputError('invalid_config', `${key} は文字で書いてください`)
    next[key] = request[key].trim()
  }
  if (request.permissions !== undefined) {
    const grants = parseGrants(request.permissions)
    if (grants === null) throw new InputError('invalid_permissions', '権限の書き方が違います')
    next['permissions'] = grants
  }
  const key = textOf(next['apiKey'])
  // 接続先を差し替えるだけで、保存してある鍵を別のサーバーへ送らせない
  const moved = textOf(before['baseUrl']) !== textOf(next['baseUrl'])
  if (moved && textOf(before['apiKey']) !== '' && request.apiKey === undefined) {
    throw new InputError('key_required', '接続先を変えるときは、API キーも入れ直してください')
  }
  if (request.apiKey !== undefined) assertKey(key)
  const connecting = request.api !== undefined || request.baseUrl !== undefined || request.model !== undefined
  const problem = problemOf(next)
  if (connecting && problem !== null) throw new InputError('invalid_config', problem === '' ? '接続先の URL とモデルを入れてください' : problem)
  await writeJson(ctx, homeOf(ctx), CONFIG, next)
  return viewOf(next)
}

// ---------------------------------------------------------------- 見せない場所

export const privacyOf = (ctx: Context): Promise<AgentPrivacyView> => readPrivacy(ctx.vault.config.root)

/** 全体を置き換える */
export async function writePrivacy(ctx: Context, raw: unknown): Promise<AgentPrivacyView> {
  if (!Array.isArray(raw) || !raw.every((item) => typeof item === 'string')) {
    throw new InputError('invalid_privacy', 'deny は、フォルダやノートのパスの配列で指定してください')
  }
  const deny = [...new Set(raw.map(normalizePrivacyPattern).filter((item) => item !== ''))]
  await writeJson(ctx, homeOf(ctx), PRIVACY_FILE.slice(PRIVACY_FILE.lastIndexOf('/') + 1), { deny })
  return { deny }
}

// ---------------------------------------------------------------- 会話

export interface Session {
  id: string
  title: string
  createdAt: string
  updatedAt: string
  permissions: Capability[]
  messages: Message[]
  notice?: string
  /** 定期実行が作った会話なら、その予定の名前。人が続きを話したら外す (ふつうの会話になり、古くなっても消えない) */
  job?: string
}

const dirOf = (ctx: Context): string => join(homeOf(ctx), 'agent-sessions')

/** ファイル名に使うので、作ったときの形のものだけを通す */
function fileOf(id: string): string {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new VaultNotFoundError('この会話はありません')
  return `${id}.json`
}

function parseSession(text: string): Session | null {
  try {
    const value: unknown = JSON.parse(text)
    if (!isRecord(value) || typeof value['id'] !== 'string' || !Array.isArray(value['messages'])) return null
    return {
      id: value['id'],
      title: textOf(value['title']),
      createdAt: textOf(value['createdAt']),
      updatedAt: textOf(value['updatedAt']),
      // 読めない権限は「何も許さない」に倒す
      permissions: (value['permissions'] === undefined ? [] : parseGrants(value['permissions'])) ?? [],
      messages: value['messages'] as Message[],
      ...(typeof value['notice'] === 'string' ? { notice: value['notice'] } : {}),
      ...(typeof value['job'] === 'string' ? { job: value['job'] } : {}),
    }
  } catch {
    return null
  }
}

async function allSessions(ctx: Context): Promise<Session[]> {
  let names: string[]
  try {
    names = (await readdir(dirOf(ctx))).filter((name) => /^[0-9a-f-]{36}\.json$/.test(name))
  } catch {
    return [] // まだ 1 度も話していない
  }
  const found = await Promise.all(names.map(async (name) => parseSession((await readText(join(dirOf(ctx), name))) ?? '')))
  return found
    .filter((item): item is Session => item !== null)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

export const listSessions = async (ctx: Context): Promise<SessionSummary[]> =>
  (await allSessions(ctx)).map(({ id, title, updatedAt }) => ({ id, title, updatedAt }))

/** 定期実行の会話を、新しいほうから `keep` 件だけ残す */
export async function pruneJobSessions(ctx: Context, job: string, keep: number): Promise<void> {
  for (const { id } of (await allSessions(ctx)).filter((item) => item.job === job).slice(keep)) {
    await rm(join(dirOf(ctx), fileOf(id)), { force: true })
  }
}

export async function readSession(ctx: Context, id: string): Promise<Session> {
  const text = await readText(join(dirOf(ctx), fileOf(id)))
  const session = text === null ? null : parseSession(text)
  if (session === null) throw new VaultNotFoundError('この会話はありません')
  return session
}

export async function saveSession(ctx: Context, session: Session): Promise<void> {
  session.updatedAt = new Date().toISOString()
  await writeJson(ctx, dirOf(ctx), fileOf(session.id), session)
}

export async function createSession(ctx: Context, permissions: Capability[], job?: string): Promise<Session> {
  const now = new Date().toISOString()
  const session: Session = { id: randomUUID(), title: job ?? '', createdAt: now, updatedAt: now, permissions, messages: [], ...(job === undefined ? {} : { job }) }
  await saveSession(ctx, session)
  return session
}

export async function removeSession(ctx: Context, id: string): Promise<void> {
  await readSession(ctx, id)
  await rm(join(dirOf(ctx), fileOf(id)))
}

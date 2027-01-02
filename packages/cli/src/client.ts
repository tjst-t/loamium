import { encodePath, normalizeVaultPath, type Property, type PropertyType, type ServerMode } from '@loamium/shared'
import { agentJobsApi, type AgentJobsView, type AgentJobView } from '@loamium/features/agent/contract'
import { bookmarksApi, type Bookmark } from '@loamium/features/bookmarks/contract'
import { browseApi, type BrowseResult } from '@loamium/features/browse/contract'
import { commandsApi } from '@loamium/features/commands/contract'
import { dataviewApi, type QueryResponse } from '@loamium/features/dataview/contract'
import { embedApi, type EmbedResult } from '@loamium/features/embed/contract'
import { exportApi, type ExportCheck, type ExportFormat } from '@loamium/features/export/contract'
import { filesApi, type VaultFile } from '@loamium/features/files/contract'
import { generalApi, type GeneralChange, type GeneralSettings } from '@loamium/features/general/contract'
import { linksApi, type Backlink, type OutgoingLink } from '@loamium/features/links/contract'
import { propertiesApi, type NoteProperties, type PropertyKeyCount, type PropertyTypeChange, type PropertyTypes } from '@loamium/features/properties/contract'
import { samplesApi, type SamplesStatus, type SeedResult } from '@loamium/features/samples/contract'
import { searchApi, type SearchFilters, type SearchResult } from '@loamium/features/search/contract'
import { smartFoldersApi, type SmartFolder, type SmartFolderInput, type SmartFolderResult } from '@loamium/features/smart-folders/contract'
import { syncApi, type SyncConfigRequest, type SyncConflict, type SyncLinkRequest, type SyncPick, type SyncResult, type SyncStatus } from '@loamium/features/sync/contract'
import { tagsApi, type TagCount } from '@loamium/features/tags/contract'
import { tasksApi, type TaskItem, type TaskVocab, type TaskVocabChange } from '@loamium/features/tasks/contract'

/** CLI は REST API を叩くだけの薄いラッパー。エンドポイントと 1:1 で対応させる。 */
export class ApiError extends Error {
  override readonly name = 'ApiError'
  constructor(message: string, readonly status: number, readonly code: string) { super(message) }
}

/** サーバーに届かない */
export class UnreachableError extends Error {
  override readonly name = 'UnreachableError'
}

export function baseUrl(): string {
  return process.env['LOAMIUM_URL'] ?? `http://127.0.0.1:${process.env['PORT'] ?? 8200}`
}

async function request(path: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(`${baseUrl()}${path}`, init).catch((error: unknown) => {
    throw new UnreachableError(error instanceof Error ? error.message : String(error))
  })
  if (!res.ok) {
    let body: { message?: string; error?: string } = {}
    try {
      body = (await res.json()) as typeof body
    } catch { /* 本文が JSON でないことはある */ }
    const detail = body.message ?? body.error
    throw new ApiError(
      `${init?.method ?? 'GET'} ${path} → ${res.status}${detail === undefined ? '' : `: ${detail}`}`, res.status, body.error ?? 'http_error')
  }
  return res
}

/** 最後に受け取った JSON。`--json` はこれをそのまま出す (REST の応答と食い違わせない) */
export const latest: { body: unknown } = { body: undefined }

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  latest.body = await (await request(path, init)).json()
  return latest.body as T
}

/** `..` は URL の側で畳まれて別の API に届いてしまうので、送る前に断る */
const inUrl = (path: string): string => encodePath(normalizeVaultPath(path))
const noteUrl = (path: string): string => `/api/notes/${inUrl(path)}`

export interface TreeNode {
  name: string
  path: string
  type: 'folder' | 'note'
  children?: TreeNode[]
}

export interface TemplateDto {
  name: string
  description?: string
  target: string | null
  vars: { name: string; type: string; required: boolean; options?: string[]; default?: string }[]
}

export interface CommandDto {
  id: string
  name: string
  description?: string
  problem?: string
  params: { name: string; type: string; required: boolean; options?: string[] }[]
}

export interface CommandRunDto {
  ok: boolean
  open?: string
  results: { kind: string; status: 'done' | 'skipped' | 'failed' | 'waiting'; path?: string; message?: string }[]
}

export interface AgentConfigDto {
  ready: boolean
  problem?: string
  api: string
  baseUrl: string
  model: string
  hasKey: boolean
  permissions: string[]
  searchUrl: string
  hasSearchKey: boolean
}

export interface AgentSessionDto {
  id: string
  title: string
  updatedAt: string
  permissions: string[]
  running: boolean
  notice?: string
  messages: {
    role: 'user' | 'assistant'
    text: string
    tools?: { name: string; summary: string; status: string; message?: string }[]
    error?: string
    stopped?: boolean
  }[]
}

export type AgentEventDto =
  | { type: 'assistant' | 'done' }
  | { type: 'text' | 'reasoning'; text: string }
  | { type: 'tool'; id: string; name: string; summary: string }
  | { type: 'tool_end'; id: string; message?: string }
  | { type: 'error'; message: string }

const json = (method: string, body: unknown): RequestInit =>
  ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const sessionUrl = (id: string): string => `/api/agent/sessions/${encodeURIComponent(id)}`

/** `data:` の行を 1 つずつ JSON として流す */
async function* dataLines(response: Response): AsyncGenerator<unknown> {
  if (response.body === null) return
  const decoder = new TextDecoder()
  let rest = ''
  for await (const chunk of response.body) {
    rest += decoder.decode(chunk as Uint8Array, { stream: true })
    const lines = rest.split('\n')
    rest = lines.pop() ?? ''
    for (const line of lines) if (line.startsWith('data: ')) yield JSON.parse(line.slice(6))
  }
}

interface Options { options: string[]; truncated: boolean }

export const api = {
  health: () => call<{ ok: boolean; version: string; mode: ServerMode; notes: number; sseClients: number }>('/api/health'),

  // ノート
  listNotes: async () => (await call<{ paths: string[] }>('/api/notes')).paths,
  tree: async () => (await call<{ tree: TreeNode[] }>('/api/tree')).tree,
  readNote: async (path: string) => (await request(noteUrl(path))).text(),
  writeNote: (path: string, body: string) => call(noteUrl(path), { method: 'POST', body }),
  createNote: (path: string, body: string) => call(noteUrl(path), { method: 'PUT', body }),
  append: (path: string, text: string, position: { at?: 'top'; section?: string }) =>
    call('/api/append', json('POST', { path, text, ...position })),
  patch: (path: string, old: string, next: string) => call('/api/patch', json('POST', { path, old, new: next })),
  move: (from: string, to: string) => call<{ linksUpdated: string[] }>('/api/move', json('POST', { from, to })),
  copy: (path: string, to?: string) => call<{ path: string }>('/api/copy', json('POST', { path, ...(to === undefined ? {} : { to }) })),
  removeNote: (path: string) => call(noteUrl(path), { method: 'DELETE' }),
  createFolder: (path: string) => call(`/api/folders/${inUrl(path)}`, { method: 'POST' }),
  removeFolder: (path: string) => call(`/api/folders/${inUrl(path)}`, { method: 'DELETE' }),
  journal: (date?: string) =>
    call<{ date: string; path: string; content: string; created: boolean }>(`/api/journal${date === undefined ? '' : `?date=${encodeURIComponent(date)}`}`),
  journalAppend: (text: string, date?: string, section?: string) =>
    call<{ date: string; path: string }>('/api/journal/append', json('POST', { text, date, section })),
  fmt: (dryRun: boolean) =>
    call<{ scanned: number; changed: string[] }>(`/api/vault/fmt${dryRun ? '?dry-run=1' : ''}`, { method: 'POST' }),
  checkExport: (path: string) => call<ExportCheck>(exportApi.check(path)),
  exportNote: async (path: string, format: ExportFormat) => new Uint8Array(await (await request(exportApi.file(path, format))).arrayBuffer()),
  samples: () => call<SamplesStatus>(samplesApi.status()),
  seedSamples: (force: boolean) => call<SeedResult>(samplesApi.seed(), json('POST', { force })),

  // 調べる
  search: (query: string, filters: SearchFilters) => call<SearchResult>(searchApi.search(query, filters)),
  query: (query: string) => call<QueryResponse>(dataviewApi.run(), json('POST', { query })),
  backlinks: async (path: string) => (await call<{ backlinks: Backlink[] }>(linksApi.backlinks(path))).backlinks,
  links: async (path: string) => (await call<{ links: OutgoingLink[] }>(linksApi.links(path))).links,
  brokenLinks: async () => (await call<{ broken: { from: string; target: string; line: number }[] }>(linksApi.broken())).broken,
  tags: async () => (await call<{ tags: TagCount[] }>(tagsApi.list())).tags,
  taggedNotes: async (tag: string) => (await call<{ notes: { path: string }[] }>(tagsApi.notes(tag))).notes,
  embed: (target: string, from: string) => call<EmbedResult>(embedApi.resolve(target, from)),

  // プロパティ・ブックマーク・タスク
  propertyKeys: async () => (await call<{ keys: PropertyKeyCount[] }>(propertiesApi.keys())).keys,
  properties: async (path: string): Promise<Property[]> => (await call<NoteProperties>(propertiesApi.ofNote(path))).properties,
  propertyTypes: async () => (await call<PropertyTypes>(propertiesApi.types())).types,
  savePropertyType: async (change: PropertyTypeChange) => (await call<PropertyTypes>(propertiesApi.types(), json('PUT', change))).types,
  editProperty: (path: string, key: string, change: { type?: PropertyType; value: string } | { remove: true } | { renameTo: string }) =>
    call(propertiesApi.edit(), json('PUT', { path, key, ...change })),
  bookmarks: async () => (await call<{ bookmarks: Bookmark[] }>(bookmarksApi.list())).bookmarks,
  setBookmark: (path: string, bookmark: boolean) => call(bookmarksApi.toggle(), json('PUT', { path, bookmark })),
  tasks: async (path?: string) => (await call<{ tasks: TaskItem[] }>(tasksApi.list(path))).tasks,
  settings: () => call<GeneralSettings>(generalApi.settings()),
  saveSettings: (change: GeneralChange) => call<GeneralSettings>(generalApi.settings(), json('PUT', change)),
  taskVocab: () => call<TaskVocab>(tasksApi.vocab()),
  saveTaskVocab: (change: TaskVocabChange) => call<TaskVocab>(tasksApi.vocab(), json('PUT', change)),
  patchTask: (path: string, line: number, raw: string | undefined, change: { checked: boolean } | { key: string; value: string | null }) =>
    call(tasksApi.patch(), json('PATCH', { path, line, raw, ...change })),

  // スマートフォルダ・テンプレート・スマートコマンド
  smartFolders: async () => (await call<{ folders: SmartFolder[] }>(smartFoldersApi.list())).folders,
  runSmartFolder: (id: string) => call<SmartFolderResult>(smartFoldersApi.run(id)),
  saveSmartFolder: (folder: SmartFolderInput) =>
    call<SmartFolder>(smartFoldersApi.save(), json('POST', folder)),
  orderSmartFolders: async (ids: readonly string[]) =>
    (await call<{ folders: SmartFolder[] }>(smartFoldersApi.order(), json('PUT', { ids }))).folders,
  removeSmartFolder: (id: string) => call(smartFoldersApi.remove(id), { method: 'DELETE' }),
  templates: async () => (await call<{ templates: TemplateDto[] }>('/api/templates')).templates,
  templateOptions: (name: string, varName: string, vars: Record<string, string>) =>
    call<Options>('/api/templates/options', json('POST', { name, var: varName, vars })),
  instantiate: async (name: string, vars: Record<string, string>, date?: string) =>
    (await call<{ path: string }>('/api/templates/instantiate', json('POST', { name, vars, date }))).path,
  commands: async () => (await call<{ commands: CommandDto[] }>('/api/commands')).commands,
  runCommand: (id: string, params: Record<string, string>) => call<CommandRunDto>('/api/commands/run', json('POST', { id, params })),
  saveCommand: (id: string, source: string, overwrite: boolean) =>
    call<CommandDto>(commandsApi.definition(normalizeVaultPath(id)), json('PUT', { source, overwrite })),
  removeCommand: (id: string) => call(commandsApi.definition(normalizeVaultPath(id)), { method: 'DELETE' }),
  commandOptions: (id: string, param: string, params: Record<string, string>) =>
    call<Options>('/api/commands/options', json('POST', { id, param, params })),

  // 添付
  files: async () => (await call<{ files: VaultFile[] }>(filesApi.list())).files,
  browse: (folder: string, deep: boolean) => call<BrowseResult>(browseApi.list(folder, deep)),
  readFile: async (path: string) => new Uint8Array(await (await request(filesApi.raw(normalizeVaultPath(path)))).arrayBuffer()),
  upload: (path: string, body: Uint8Array<ArrayBuffer>) => call<{ path: string; size: number }>(filesApi.upload(normalizeVaultPath(path)), { method: 'POST', body }),

  // 同期
  syncStatus: () => call<SyncStatus>(syncApi.status()),
  syncNow: () => call<SyncResult>(syncApi.now(), { method: 'POST' }),
  syncConflicts: async () => (await call<{ conflicts: SyncConflict[] }>(syncApi.conflicts())).conflicts,
  linkSync: (request: SyncLinkRequest) => call<SyncResult>(syncApi.link(), json('POST', request)),
  resolveSync: (files: readonly SyncPick[]) => call<SyncResult>(syncApi.resolve(), json('POST', { files })),
  setSync: (change: SyncConfigRequest) => call<SyncStatus>(syncApi.config(), json('PUT', change)),

  // エージェント
  agentConfig: () => call<AgentConfigDto>('/api/agent/config'),
  setAgentConfig: (change: Record<string, unknown>) => call<AgentConfigDto>('/api/agent/config', json('PUT', change)),
  agentPrivacy: () => call<{ deny: string[]; problem?: string }>('/api/agent/privacy'),
  setAgentPrivacy: (deny: readonly string[]) => call<{ deny: string[]; problem?: string }>('/api/agent/privacy', json('PUT', { deny })),
  agentSessions: async () => (await call<{ sessions: Pick<AgentSessionDto, 'id' | 'title' | 'updatedAt'>[] }>('/api/agent/sessions')).sessions,
  newAgentSession: (permissions?: string | string[]) => call<AgentSessionDto>('/api/agent/sessions', json('POST', { permissions })),
  agentSession: (id: string) => call<AgentSessionDto>(sessionUrl(id)),
  removeAgentSession: (id: string) => call(sessionUrl(id), { method: 'DELETE' }),
  allowAgent: (id: string, permissions: string | string[]) => call<AgentSessionDto>(`${sessionUrl(id)}/permissions`, json('PUT', { permissions })),
  stopAgent: (id: string) => call(`${sessionUrl(id)}/abort`, { method: 'POST' }),
  async* askAgent(id: string, text: string, currentPath?: string): AsyncGenerator<AgentEventDto> {
    yield* dataLines(await request(`${sessionUrl(id)}/messages`, json('POST', { text, currentPath }))) as AsyncGenerator<AgentEventDto>
  },
  agentJobs: () => call<AgentJobsView>(agentJobsApi.all()),
  addAgentJob: (job: Record<string, unknown>) => call<AgentJobView>(agentJobsApi.all(), json('POST', job)),
  setAgentJob: (name: string, change: Record<string, unknown>) => call<AgentJobView>(agentJobsApi.job(name), json('PUT', change)),
  removeAgentJob: (name: string) => call<{ ok: boolean }>(agentJobsApi.job(name), { method: 'DELETE' }),
  runAgentJob: (name: string) => call<{ sessionId: string }>(agentJobsApi.run(name), json('POST', {})),
  tools: async () => (await call<{ tools: { name: string; description: string; capability: string }[] }>('/api/agent/tools')).tools,
  helpTopics: async () => (await call<{ topics: string[] }>('/api/agent/help')).topics,
  help: async (topic: string) => (await request(`/api/agent/help/${encodeURIComponent(topic)}`)).text(),

  /** vault の変更を届いた順に流す (サーバーが止まるまで終わらない) */
  async* events(): AsyncGenerator<{ op: string; path: string }> {
    yield* dataLines(await request('/api/events')) as AsyncGenerator<{ op: string; path: string }>
  },
}

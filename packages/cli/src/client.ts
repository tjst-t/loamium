/** CLI は REST API を叩くだけの薄いラッパー。エンドポイントと 1:1 で対応させる。 */
export class ApiError extends Error {
  override readonly name = 'ApiError'
  constructor(message: string, readonly status: number) { super(message) }
}

export function baseUrl(): string {
  return process.env['LOAMIUM_URL'] ?? `http://127.0.0.1:${process.env['PORT'] ?? 8200}`
}

async function request(path: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(`${baseUrl()}${path}`, init)
  if (!res.ok) {
    let detail = ''
    try {
      const body = (await res.json()) as { message?: string; error?: string }
      detail = body.message ?? body.error ?? ''
    } catch { /* 本文が JSON でないことはある */ }
    throw new ApiError(`${init?.method ?? 'GET'} ${path} → ${res.status}${detail ? `: ${detail}` : ''}`, res.status)
  }
  return res
}

export interface SearchHitDto {
  path: string
  line: number
  snippet: string
  kind: 'title' | 'body'
}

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

export const api = {
  async listNotes(): Promise<string[]> {
    const r = await request('/api/notes')
    return ((await r.json()) as { paths: string[] }).paths
  },
  async readNote(path: string): Promise<string> {
    return (await request(`/api/notes/${encodeURI(path)}`)).text()
  },
  async writeNote(path: string, body: string): Promise<void> {
    await request(`/api/notes/${encodeURI(path)}`, { method: 'POST', body })
  },
  async append(path: string, text: string, position: { at?: 'top'; section?: string }): Promise<void> {
    await request('/api/append', { method: 'POST', body: JSON.stringify({ path, text, ...position }) })
  },
  async patch(path: string, old: string, next: string): Promise<void> {
    await request('/api/patch', { method: 'POST', body: JSON.stringify({ path, old, new: next }) })
  },
  async tree(): Promise<TreeNode[]> {
    const r = await request('/api/tree')
    return ((await r.json()) as { tree: TreeNode[] }).tree
  },
  async createNote(path: string, body: string): Promise<void> {
    await request(`/api/notes/${encodeURI(path)}`, { method: 'PUT', body })
  },
  async templates(): Promise<TemplateDto[]> {
    const r = await request('/api/templates')
    return ((await r.json()) as { templates: TemplateDto[] }).templates
  },
  async templateOptions(name: string, varName: string, vars: Record<string, string>): Promise<{ options: string[]; truncated: boolean }> {
    const r = await request('/api/templates/options', { method: 'POST', body: JSON.stringify({ name, var: varName, vars }) })
    return (await r.json()) as { options: string[]; truncated: boolean }
  },
  async instantiate(name: string, vars: Record<string, string>, date?: string): Promise<string> {
    const r = await request('/api/templates/instantiate', { method: 'POST', body: JSON.stringify({ name, vars, date }) })
    return ((await r.json()) as { path: string }).path
  },
  async commands(): Promise<CommandDto[]> {
    return ((await (await request('/api/commands')).json()) as { commands: CommandDto[] }).commands
  },
  async runCommand(id: string, params: Record<string, string>): Promise<CommandRunDto> {
    const r = await request('/api/commands/run', { method: 'POST', body: JSON.stringify({ id, params }) })
    return (await r.json()) as CommandRunDto
  },
  async commandOptions(id: string, param: string, params: Record<string, string>): Promise<{ options: string[]; truncated: boolean }> {
    const r = await request('/api/commands/options', { method: 'POST', body: JSON.stringify({ id, param, params }) })
    return (await r.json()) as { options: string[]; truncated: boolean }
  },
  async move(from: string, to: string): Promise<void> {
    await request('/api/move', { method: 'POST', body: JSON.stringify({ from, to }) })
  },
  async removeNote(path: string): Promise<void> {
    await request(`/api/notes/${encodeURI(path)}`, { method: 'DELETE' })
  },
  async createFolder(path: string): Promise<void> {
    await request(`/api/folders/${encodeURI(path)}`, { method: 'POST' })
  },
  async removeFolder(path: string): Promise<void> {
    await request(`/api/folders/${encodeURI(path)}`, { method: 'DELETE' })
  },
  async journal(date?: string): Promise<{ date: string; path: string; content: string; created: boolean }> {
    const q = date === undefined ? '' : `?date=${encodeURIComponent(date)}`
    const r = await request(`/api/journal${q}`)
    return (await r.json()) as { date: string; path: string; content: string; created: boolean }
  },
  async journalAppend(text: string, date?: string, section?: string): Promise<{ date: string; path: string }> {
    const r = await request('/api/journal/append', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text, date, section }),
    })
    return (await r.json()) as { date: string; path: string }
  },
  async search(query: string, limit?: number): Promise<{ hits: SearchHitDto[]; truncated: boolean }> {
    const q = `?q=${encodeURIComponent(query)}${limit === undefined ? '' : `&limit=${limit}`}`
    const r = await request(`/api/search${q}`)
    return (await r.json()) as { hits: SearchHitDto[]; truncated: boolean }
  },
  async fmt(dryRun: boolean): Promise<{ scanned: number; changed: string[]; dryRun: boolean }> {
    const r = await request(`/api/vault/fmt${dryRun ? '?dry-run=1' : ''}`, { method: 'POST' })
    return (await r.json()) as { scanned: number; changed: string[]; dryRun: boolean }
  },
  async tools(): Promise<{ name: string; description: string; capability: string }[]> {
    const r = await request('/api/agent/tools')
    return ((await r.json()) as { tools: { name: string; description: string; capability: string }[] }).tools
  },
  async helpTopics(): Promise<string[]> {
    const r = await request('/api/agent/help')
    return ((await r.json()) as { topics: string[] }).topics
  },
  async help(topic: string): Promise<string> {
    return (await request(`/api/agent/help/${encodeURIComponent(topic)}`)).text()
  },
  /** vault の変更を届いた順に流す (サーバーが止まるまで終わらない) */
  async *events(): AsyncGenerator<{ op: string; path: string }> {
    const r = await request('/api/events')
    if (r.body === null) return
    const decoder = new TextDecoder()
    let rest = ''
    for await (const chunk of r.body) {
      const lines = (rest + decoder.decode(chunk, { stream: true })).split('\n')
      rest = lines.pop() ?? ''
      for (const line of lines) {
        if (line.startsWith('data: ')) yield JSON.parse(line.slice('data: '.length)) as { op: string; path: string }
      }
    }
  },
}

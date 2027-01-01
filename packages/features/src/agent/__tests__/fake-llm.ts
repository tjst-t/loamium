import { createServer, type IncomingHttpHeaders, type Server, type ServerResponse } from 'node:http'

/** 1 回の応答。`hang` は途中で黙る (中断の確認用)、`status` は HTTP のエラー */
export type Reply =
  | { text?: string; reasoning?: string; tool?: { name: string; args: Record<string, unknown> }; hang?: boolean }
  | { status: number; message: string }

export interface Seen {
  url: string
  headers: IncomingHttpHeaders
  body: { messages: { role: string; content: unknown }[]; tools?: { name?: string; function?: { name: string } }[]; system?: unknown }
}

/** OpenAI 互換と Anthropic 互換の両方を話す、台本どおりに答えるサーバー */
export class FakeLlm {
  readonly seen: Seen[] = []
  script: (Reply | ((seen: Seen) => Reply))[] = []
  private server: Server | null = null
  private ids = 0
  /** 黙っている応答を、呼んだ側が切った数 */
  dropped = 0

  async start(): Promise<string> {
    const server = createServer((request, response) => {
      const chunks: Buffer[] = []
      request.on('data', (chunk: Buffer) => { chunks.push(chunk) })
      request.on('end', () => {
        const seen: Seen = {
          url: request.url ?? '', headers: request.headers,
          body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as Seen['body'],
        }
        this.seen.push(seen)
        const next = this.script.shift() ?? { text: '(台本切れ)' }
        const reply = typeof next === 'function' ? next(seen) : next
        if ('status' in reply) {
          response.writeHead(reply.status, { 'content-type': 'application/json' })
          response.end(JSON.stringify({ error: { message: reply.message } }))
          return
        }
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        if (seen.url.includes('/messages')) this.anthropic(response, reply)
        else this.openai(response, reply)
      })
    })
    this.server = server
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    const address = server.address()
    return `http://127.0.0.1:${String(typeof address === 'object' && address !== null ? address.port : 0)}`
  }

  async stop(): Promise<void> {
    this.server?.closeAllConnections()
    await new Promise<void>((resolve) => { if (this.server === null) resolve(); else this.server.close(() => { resolve() }) })
  }

  private openai(response: ServerResponse, reply: Exclude<Reply, { status: number }>): void {
    const send = (delta: unknown, finish: string | null = null): void => {
      response.write(`data: ${JSON.stringify({ id: 'x', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`)
    }
    if (reply.reasoning !== undefined) send({ reasoning_content: reply.reasoning })
    for (const part of reply.text?.match(/[\s\S]{1,4}/g) ?? []) send({ content: part })
    if (reply.hang === true) { response.on('close', () => { this.dropped += 1 }); return }
    if (reply.tool !== undefined) {
      this.ids += 1
      const { name, args } = reply.tool
      send({ tool_calls: [{ index: 0, id: `call_${String(this.ids)}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] })
    }
    send({}, reply.tool === undefined ? 'stop' : 'tool_calls')
    response.end('data: [DONE]\n\n')
  }

  private anthropic(response: ServerResponse, reply: Exclude<Reply, { status: number }>): void {
    const send = (type: string, data: object): void => { response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`) }
    send('message_start', { message: { id: 'm', type: 'message', role: 'assistant', content: [], model: 'm', usage: { input_tokens: 1, output_tokens: 1 } } })
    if (reply.tool !== undefined) {
      this.ids += 1
      send('content_block_start', { index: 0, content_block: { type: 'tool_use', id: `toolu_${String(this.ids)}`, name: reply.tool.name, input: {} } })
      send('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(reply.tool.args) } })
    } else {
      send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
      send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: reply.text ?? '' } })
    }
    send('content_block_stop', { index: 0 })
    send('message_delta', { delta: { stop_reason: reply.tool === undefined ? 'end_turn' : 'tool_use' }, usage: { output_tokens: 2 } })
    send('message_stop', {})
    response.end()
  }
}

import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { stripVTControlCharacters } from 'node:util'

/** 同梱した loamium-server の起こし方と終わらせ方。Electron は知らない */

const HOST = '127.0.0.1'
const START_MS = 30_000
/** サーバーは、終わる前の同期を長くて 8 秒待つ (packages/server/src/index.ts) */
const STOP_MS = 10_000

function listen(port: number): Promise<number | null> {
  return new Promise((resolve) => {
    const probe = createServer()
    probe.once('error', () => { resolve(null) })
    probe.listen(port, HOST, () => {
      const address = probe.address()
      probe.close(() => { resolve(typeof address === 'object' && address !== null ? address.port : null) })
    })
  })
}

/** いつものポートが空いていればそれを、ふさがっていれば空いているものを返す */
export async function choosePort(usual: number): Promise<number> {
  const port = await listen(usual) ?? await listen(0)
  if (port === null) throw new Error('空いているポートがありません')
  return port
}

export interface RunningServer {
  url: string
  /** 書きかけを終えさせてから止める。止まってから解決する */
  stop: () => Promise<void>
}

export interface ServerOptions {
  command: string
  args?: string[]
  vault: string
  port: number
  log: (line: string) => void
  /** 頼んでいないのに終わった */
  onCrash: (code: number | null) => void
}

export async function startServer(options: ServerOptions): Promise<RunningServer> {
  const { LOAMIUM_UI_DIST: _ui, ...env } = process.env
  const child = spawn(options.command, options.args ?? [], {
    env: {
      ...env,
      LOAMIUM_VAULT: options.vault,
      LOAMIUM_HOST: HOST,
      PORT: String(options.port),
      // Windows には SIGTERM が無い。入力を閉じたら終わってもらう。アプリが落ちたときも残らない
      LOAMIUM_EXIT_WITH_STDIN: '1',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })
  let asked = false
  let started = false
  const gone = new Promise<number | null>((resolve) => {
    child.once('exit', (code) => { resolve(code) })
    child.once('error', () => { resolve(null) })
  })
  child.stdin.on('error', () => { /* 先に終わっていた */ })

  const stop = async (): Promise<void> => {
    asked = true
    child.stdin.end()
    const force = setTimeout(() => { child.kill('SIGKILL') }, STOP_MS)
    await gone
    clearTimeout(force)
  }

  let output = ''
  const url = await new Promise<string>((resolve, reject) => {
    const fail = (why: string): void => { reject(new Error(`${why}\n${output.trim()}`.trim())) }
    const timer = setTimeout(() => { fail('サーバーが時間内に起きませんでした') }, START_MS)
    const read = (chunk: Buffer): void => {
      const text = stripVTControlCharacters(chunk.toString())
      options.log(text.trimEnd())
      if (started) return
      output = (output + text).slice(-4000)
      const port = /listening on http:\/\/\S*:(\d+)/.exec(output)?.[1]
      if (port === undefined) return
      started = true
      clearTimeout(timer)
      resolve(`http://${HOST}:${port}`)
    }
    child.stdout.on('data', read)
    child.stderr.on('data', read)
    child.once('error', (error) => { clearTimeout(timer); fail(error.message) })
    child.once('exit', (code) => {
      clearTimeout(timer)
      fail(`サーバーが終わりました (終了コード ${String(code)})`)
      if (started && !asked) options.onCrash(code)
    })
  }).catch(async (error: unknown) => {
    await stop()
    throw error
  })
  return { url, stop }
}

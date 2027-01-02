import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseConfig, readConfig, writeConfig } from './config'
import { choosePort, startServer, type ServerOptions } from './server'

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'loamium-desktop-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

describe('設定', () => {
  it('書いたものを読み戻し、途中のファイルを残さない', () => {
    const file = join(dir, 'a', 'loamium.json')
    const config = { vault: '/ノート', port: 57312, window: { width: 900, height: 700, x: -5, y: 3, maximized: true } }
    writeConfig(file, config)
    expect(readConfig(file)).toEqual(config)
    expect(readdirSync(join(dir, 'a'))).toEqual(['loamium.json'])
  })

  it('無い・壊れているときは、読めるところだけを使う', () => {
    expect(readConfig(join(dir, 'none.json'))).toEqual({})
    expect(parseConfig('{"vault": ')).toEqual({})
    expect(parseConfig('null')).toEqual({})
    expect(parseConfig('{"vault":"","port":70000,"window":{"width":"x","height":1}}')).toEqual({})
    expect(parseConfig('{"vault":"/v","port":1.5,"window":{"width":800,"height":600,"x":1}}'))
      .toEqual({ vault: '/v', window: { width: 800, height: 600 } })
  })
})

describe('ポート', () => {
  it('空いていればいつもの、ふさがっていれば別のものにする', async () => {
    const taken = createServer()
    await new Promise<void>((resolve) => { taken.listen(0, '127.0.0.1', resolve) })
    const { port } = taken.address() as { port: number }
    const other = await choosePort(port)
    expect(other).not.toBe(port)
    expect(other).toBeGreaterThan(0)
    await new Promise((resolve) => { taken.close(resolve) })
    expect(await choosePort(port)).toBe(port)
  })
})

describe('サーバー', () => {
  const run = (script: string, more: Partial<ServerOptions> = {}): Promise<Awaited<ReturnType<typeof startServer>>> => {
    const file = join(dir, 'server.mjs')
    writeFileSync(file, script)
    return startServer({
      command: process.execPath, args: [file], vault: dir, port: 4321, log: () => undefined, onCrash: () => undefined, ...more,
    })
  }
  const LISTEN = 'console.log("\\u001b[32mlistening on http://127.0.0.1:" + process.env.PORT + "\\u001b[0m");'

  it('起きたら開く先を返し、入力を閉じて終わらせる', async () => {
    const lines: string[] = []
    const crashes: unknown[] = []
    const server = await run(`${LISTEN}
      console.log(JSON.stringify([process.env.LOAMIUM_VAULT, process.env.LOAMIUM_HOST, process.env.LOAMIUM_EXIT_WITH_STDIN]))
      process.stdin.on('end', () => { console.log('bye'); process.exit(0) }).resume()`,
    { log: (line) => { lines.push(line) }, onCrash: (code) => { crashes.push(code) } })
    expect(server.url).toBe('http://127.0.0.1:4321')
    await server.stop()
    expect(lines.join('\n')).toContain(JSON.stringify([dir, '127.0.0.1', '1']))
    expect(crashes).toEqual([])
    await server.stop() // 2 度呼んでも固まらない
  })

  it('起きられなければ、サーバーの言い分をつけて断る', async () => {
    await expect(run('console.error("vault が読めません"); process.exit(3)')).rejects.toThrow(/終了コード 3[^]*vault が読めません/)
    await expect(run('', { command: join(dir, 'none') })).rejects.toThrow(/ENOENT/)
  })

  it('動いている途中で落ちたら知らせる', async () => {
    const code = await new Promise((resolve, reject) => {
      run(`${LISTEN} setTimeout(() => process.exit(7), 50)`, { onCrash: resolve }).catch(reject)
    })
    expect(code).toBe(7)
  })
})

import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripVTControlCharacters } from 'node:util'
import { expect, test as base, type Locator } from '@playwright/test'
import { preview } from 'vite'
import { uiDist, uiRoot } from './build-ui'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const localBun = join(homedir(), '.bun/bin/bun')
const bun = existsSync(localBun) ? localBun : 'bun'

/** テスト 1 件だけが使う vault。中身は本物のファイルで、終わると消える */
export interface Vault {
  write(path: string, body: string): Promise<void>
  read(path: string): Promise<string>
  has(path: string): boolean
}

interface Fixtures {
  /** 始めから入れておくノート (パス → 中身)。`test.use({ notes })` で渡す */
  notes: Record<string, string>
  vault: Vault
  /** ノートを開いて、本文が触れるようになるまで待つ */
  openNote: (path: string) => Promise<Locator>
}

/** 空いているポートで起こし、サーバー自身が出したポートを読む (先に探すと、ほかに取られることがある) */
async function startServer(root: string): Promise<{ port: number; stop: () => Promise<void> }> {
  const child = spawn(bun, ['run', 'packages/server/src/index.ts'], {
    cwd: repoRoot,
    env: { PATH: process.env['PATH'], HOME: root, TZ: 'Asia/Tokyo', LOAMIUM_VAULT: root, PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const stop = (): Promise<void> => stopChild(child)
  try {
    return { port: await listeningPort(child), stop }
  } catch (error) {
    await stop()
    throw error
  }
}

function listeningPort(child: ChildProcess): Promise<number> {
  return new Promise((resolve, reject) => {
    let log = ''
    const fail = (why: string): void => { reject(new Error(`サーバーが起きません (${why})\n${log}`)) }
    const timer = setTimeout(() => { fail('時間切れ') }, 15_000)
    const read = (chunk: Buffer): void => {
      log += stripVTControlCharacters(chunk.toString())
      const port = /listening on http:\/\/\S*:(\d+)/.exec(log)?.[1]
      if (port === undefined) return
      clearTimeout(timer)
      resolve(Number(port))
    }
    // 読むのをやめるとパイプが詰まってサーバーが止まるので、最後まで読み続ける
    child.stdout?.on('data', read)
    child.stderr?.on('data', read)
    child.once('error', (error) => { clearTimeout(timer); fail(error.message) })
    child.once('exit', (code) => { clearTimeout(timer); fail(`終了コード ${String(code)}`) })
  })
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return
  const gone = new Promise<void>((resolve) => { child.once('exit', () => { resolve() }) })
  child.kill('SIGTERM')
  const force = setTimeout(() => { child.kill('SIGKILL') }, 5_000)
  await gone
  clearTimeout(force)
}

export const test = base.extend<Fixtures & { vaultRoot: string }>({
  notes: [{}, { option: true }],

  // 何も使わなくても、Playwright は分割代入の形を要る
  vaultRoot: async ({}, use) => {
    const root = await mkdtemp(join(tmpdir(), 'loamium-e2e-'))
    await use(root)
    await rm(root, { recursive: true, force: true })
  },

  vault: async ({ vaultRoot, notes }, use) => {
    const vault: Vault = {
      write: async (path, body) => {
        await mkdir(dirname(join(vaultRoot, path)), { recursive: true })
        await writeFile(join(vaultRoot, path), body)
      },
      read: (path) => readFile(join(vaultRoot, path), 'utf8'),
      has: (path) => existsSync(join(vaultRoot, path)),
    }
    for (const [path, body] of Object.entries(notes)) await vault.write(path, body)
    await use(vault)
  },

  // vault を先に作ってからサーバーを起こす
  baseURL: async ({ vaultRoot, vault: _ready }, use) => {
    const server = await startServer(vaultRoot)
    const ui = await preview({
      root: uiRoot,
      configFile: false,
      logLevel: 'error',
      build: { outDir: uiDist },
      preview: { host: '127.0.0.1', port: 0, proxy: { '/api': `http://127.0.0.1:${String(server.port)}` } },
    })
    const address = ui.httpServer.address()
    if (address === null || typeof address === 'string') throw new Error('画面のポートが分かりません')
    await use(`http://127.0.0.1:${String(address.port)}`)
    await ui.close()
    await server.stop()
  },

  // 画面で例外が出ていたら、操作が通っていても落とす
  page: async ({ page }, use) => {
    const errors: string[] = []
    page.on('pageerror', (error) => { errors.push(error.stack ?? error.message) })
    await use(page)
    expect(errors, '画面で例外が出ました').toEqual([])
  },

  openNote: async ({ page }, use) => {
    await use(async (path) => {
      await page.goto(`/?path=${encodeURIComponent(path)}`)
      const body = page.locator('.ProseMirror')
      await expect(body).toBeVisible()
      return body
    })
  },
})

export { expect }

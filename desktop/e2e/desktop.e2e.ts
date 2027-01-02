import { existsSync } from 'node:fs'
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'

const out = fileURLToPath(new URL('../../dist/desktop/', import.meta.url))
const executablePath = process.platform === 'win32'
  ? join(out, 'win-unpacked', 'Loamium.exe') : join(out, 'linux-unpacked', 'loamium-desktop')

let base: string
let app: ElectronApplication | null = null

test.beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'loamium-desktop-'))
})
test.afterEach(async () => {
  await app?.close().catch(() => undefined)
  app = null
  await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

/** 空白と日本語の入った名前のフォルダ */
async function makeVault(name: string, notes: Record<string, string>): Promise<string> {
  const root = join(base, `ノート ${name}`)
  await mkdir(root, { recursive: true })
  for (const [path, body] of Object.entries(notes)) await writeFile(join(root, path), body)
  return root
}

async function freePort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>((resolve) => { probe.listen(0, '127.0.0.1', resolve) })
  const address = probe.address()
  await new Promise((resolve) => { probe.close(resolve) })
  if (typeof address !== 'object' || address === null) throw new Error('no port')
  return address.port
}

async function launch(config?: object): Promise<Page> {
  const data = join(base, 'data')
  await mkdir(data, { recursive: true })
  if (config !== undefined) await writeFile(join(data, 'loamium.json'), JSON.stringify(config))
  app = await _electron.launch({
    executablePath,
    // root では、付けないと Chromium が起きない
    args: [`--user-data-dir=${data}`, ...(process.getuid?.() === 0 ? ['--no-sandbox'] : [])],
  })
  return app.firstWindow()
}

/** 人が窓の × を押したのと同じ。アプリが終わるまで待つ */
async function closeByHand(): Promise<void> {
  const running = app
  if (running === null) throw new Error('起きていない')
  const exited = new Promise((resolve) => { running.process().once('exit', resolve) })
  await running.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.close() })
  await exited
  app = null
}

const alive = (port: number): Promise<boolean> => (
  fetch(`http://127.0.0.1:${String(port)}/api/health`).then((res) => res.ok, () => false))

const openNote = async (page: Page, name: string): Promise<void> => {
  await page.getByRole('button', { name, exact: true }).first().click()
  await expect(page.locator('.ProseMirror')).toBeVisible()
}

test('打った直後に閉じても保存され、サーバーも残らない', async () => {
  const vault = await makeVault('A', { 'メモ.md': '# メモ\n\nはじめ\n' })
  const port = await freePort()
  const page = await launch({ vault, port })
  await openNote(page, 'メモ')
  expect(await alive(port)).toBe(true)

  await page.locator('.ProseMirror p').click()
  await page.keyboard.press('End')
  await page.keyboard.type(' typed just now')
  await closeByHand()

  expect(await readFile(join(vault, 'メモ.md'), 'utf8')).toBe('# メモ\n\nはじめ typed just now\n')
  expect(await alive(port)).toBe(false)
  // 途中で切らずに、サーバー自身が終わっている
  expect(await readFile(join(base, 'data', 'logs', 'loamium.log'), 'utf8')).toContain('sse disposed')
})

test('次に起こすと、同じフォルダが開く。外での変更も届く', async () => {
  const vault = await makeVault('A', { 'メモ.md': '# メモ\n\nはじめ\n' })
  await launch({ vault, port: await freePort() })
  await closeByHand()

  const page = await launch()
  await openNote(page, 'メモ')
  await appendFile(join(vault, 'メモ.md'), '\n外で足した\n')
  await expect(page.locator('.ProseMirror')).toContainText('外で足した', { timeout: 15_000 })
})

test('別のフォルダに替えられ、覚えていることは混ざらない', async () => {
  const first = await makeVault('A', { '一つ目.md': '一つ目\n' })
  const second = await makeVault('B', { '二つ目.md': '二つ目\n' })
  const page = await launch({ vault: first, port: await freePort() })
  await expect(page.getByRole('button', { name: '一つ目', exact: true }).first()).toBeVisible()
  await page.evaluate(() => { localStorage.setItem('chk', 'A') })

  const next = app?.waitForEvent('window')
  await app?.evaluate(({ dialog, Menu }, folder) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] })
    Menu.getApplicationMenu()?.getMenuItemById('switch-vault')?.click()
  }, second)
  const opened = await next
  if (opened === undefined) throw new Error('窓が開かない')
  await expect(opened.getByRole('button', { name: '二つ目', exact: true }).first()).toBeVisible()
  await expect(opened.getByRole('button', { name: '一つ目', exact: true })).toHaveCount(0)
  expect(await opened.evaluate(() => localStorage.getItem('chk'))).toBeNull()
  await closeByHand()
  expect(JSON.parse(await readFile(join(base, 'data', 'loamium.json'), 'utf8'))).toMatchObject({ vault: second })
  expect(existsSync(join(first, '二つ目.md'))).toBe(false)
})

test('ほかのサイトは、いつものブラウザで開く', async () => {
  const vault = await makeVault('A', { 'メモ.md': '本文\n' })
  const page = await launch({ vault, port: await freePort() })
  await openNote(page, 'メモ')
  await app?.evaluate(({ shell }) => {
    const opened: string[] = []
    Object.assign(globalThis, { opened })
    shell.openExternal = (url) => { opened.push(url); return Promise.resolve() }
  })
  await page.evaluate(() => {
    window.open('https://example.com/a', '_blank')
    window.open('file:///etc/passwd', '_blank')
    window.location.href = 'https://example.com/b'
  })
  await expect.poll(() => app?.evaluate(() => (globalThis as unknown as { opened: string[] }).opened))
    .toEqual(['https://example.com/a', 'https://example.com/b'])
  expect(app?.windows()).toHaveLength(1)
  // 止めた移動を Playwright は「移動中」と見て待ち続けるので、アプリの側から画面を見る。画面には Node を渡していない
  const inside = await app?.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.webContents.executeJavaScript(
    '({ text: document.querySelector(".ProseMirror")?.textContent, node: typeof require })') as Promise<unknown>)
  expect(inside).toEqual({ text: '本文', node: 'undefined' })
})

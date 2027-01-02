import { createHash } from 'node:crypto'
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import {
  app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, screen, session, shell, type MenuItemConstructorOptions,
} from 'electron'
import { readConfig, writeConfig, type Config } from './config'
import { choosePort, startServer, type RunningServer } from './server'

/**
 * デスクトップ版 (task #47 / ADR-0027)。**薄い殻に徹する。**
 * 同梱した loamium-server を選んだフォルダで起こし、その画面を開くだけで、機能はここに足さない。
 * 画面に渡すのは、枠なしの窓のための 2 つだけ (preload.ts)。Node も Electron も渡していない。
 */

const USUAL_PORT = 57312
const SAVE_WAIT_MS = 3000
/** 窓のボタンの高さ。画面の上の帯 (48px) の罫線にかからないようにする */
const BAR_HEIGHT = 47
/** OS の枠を出さず、画面の上の帯を使う (task #92)。macOS はまだ配っていないので、ふつうの枠のまま */
const frameless = process.platform !== 'darwin'

app.setName('Loamium')
if (process.platform === 'win32') app.setAppUserModelId('com.loamium.app')

const configFile = join(app.getPath('userData'), 'loamium.json')
const logFile = join(app.getPath('userData'), 'logs', 'loamium.log')

let config: Config = {}
let vault = ''
let win: BrowserWindow | null = null
let server: RunningServer | null = null
/** フォルダを替えている間は、窓が無くなっても終わらない */
let switching = false
let leaving = false

function log(line: string): void {
  try { appendFileSync(logFile, `${new Date().toISOString()} ${line}\n`) } catch { /* 記録できなくても動かす */ }
}

function save(change: Partial<Config>): void {
  config = { ...config, ...change }
  try { writeConfig(configFile, config) } catch (error: unknown) { log(`設定を保存できません: ${String(error)}`) }
}

const isFolder = (path: string): boolean => {
  try { return statSync(path).isDirectory() } catch { return false }
}

const isWeb = (url: string): boolean => /^(https?|mailto):/i.test(url)
/** ほかのアプリで開くのは、ウェブとメールだけ。ノートに書かれた file: などは開かない */
const openOutside = (url: string): void => { if (isWeb(url)) void shell.openExternal(url) }

async function pickFolder(): Promise<string | null> {
  const options: Electron.OpenDialogOptions = {
    title: 'ノートのフォルダを選ぶ', buttonLabel: 'このフォルダを開く', properties: ['openDirectory', 'createDirectory'],
  }
  const { canceled, filePaths } = win === null ? await dialog.showOpenDialog(options) : await dialog.showOpenDialog(win, options)
  return canceled ? null : filePaths[0] ?? null
}

/** 始めに開くフォルダ。やめたら null */
async function firstFolder(): Promise<string | null> {
  const last = config.vault
  for (;;) {
    if (last !== undefined && isFolder(last)) return last
    // 外付けや共有のフォルダが、つながっていないだけのことがある。空のフォルダを作って始めない
    const buttons = last === undefined ? ['フォルダを選ぶ', '終了'] : ['もう一度試す', '別のフォルダを選ぶ', '終了']
    const { response } = await dialog.showMessageBox({
      type: last === undefined ? 'info' : 'warning',
      title: 'Loamium',
      message: last === undefined ? 'ノートを入れるフォルダを選んでください' : '前に開いていたフォルダが見つかりません',
      detail: last === undefined
        ? 'ノートは、このフォルダの中の Markdown ファイルになります。今あるフォルダでも、新しいフォルダでもかまいません。'
        : last,
      buttons, defaultId: 0, cancelId: buttons.length - 1, noLink: true,
    })
    const chosen = buttons[response]
    if (chosen === '終了') return null
    if (chosen === 'もう一度試す') continue
    const folder = await pickFolder()
    if (folder !== null) return folder
  }
}

/** 同梱したサーバー。手元では make build の出力を使う */
function serverCommand(): string {
  const dir = app.isPackaged ? join(process.resourcesPath, 'server') : join(app.getAppPath(), '..', 'dist')
  return join(dir, process.platform === 'win32' ? 'loamium-server.exe' : 'loamium-server')
}

async function open(folder: string): Promise<void> {
  const port = await choosePort(config.port ?? USUAL_PORT)
  server = await startServer({
    command: serverCommand(), vault: folder, port, log, onCrash: (code) => { void crashed(code) },
  })
  vault = folder
  save({ vault: folder, port })
  app.addRecentDocument(folder)
  win = createWindow(server.url)
}

/** 開けなかったときに、別のフォルダを選ばせるか終わる */
async function openOrAsk(folder: string): Promise<void> {
  let next: string | null = folder
  while (next !== null) {
    try {
      await open(next)
      return
    } catch (error: unknown) {
      log(`開けません: ${String(error)}`)
      const { response } = await dialog.showMessageBox({
        type: 'error', title: 'Loamium', message: 'ノートを開けませんでした',
        detail: `${next}\n\n${error instanceof Error ? error.message : String(error)}`,
        buttons: ['もう一度試す', '別のフォルダを選ぶ', '終了'], defaultId: 0, cancelId: 2, noLink: true,
      })
      if (response === 1) next = await pickFolder() ?? next
      else if (response === 2) next = null
    }
  }
  await leave()
}

async function crashed(code: number | null): Promise<void> {
  log(`サーバーが止まりました: ${String(code)}`)
  server = null
  if (leaving || switching) return
  const options: Electron.MessageBoxOptions = {
    type: 'error', title: 'Loamium', message: 'サーバーが止まりました',
    detail: '保存できていない変更は画面に残っていて、起動し直すと保存されます。',
    buttons: ['起動し直す', '終了'], defaultId: 0, cancelId: 1, noLink: true,
  }
  const { response } = win === null ? await dialog.showMessageBox(options) : await dialog.showMessageBox(win, options)
  if (response === 1) { await leave(); return }
  await reopen(vault)
}

/** 窓を閉じ、サーバーを止めてから、フォルダを開き直す */
async function reopen(folder: string): Promise<void> {
  if (switching || leaving) return
  switching = true
  try {
    if (!await closeWindow()) return
    await server?.stop()
    server = null
    await openOrAsk(folder)
  } finally {
    switching = false
  }
}

async function leave(): Promise<void> {
  if (leaving) return
  leaving = true
  await server?.stop()
  log('終わりました')
  app.exit(0)
}

/**
 * 打った直後の変更を保存させる。画面は離れるとき (pagehide) に保存を始めるが、閉じると通信ごと消える。
 * 控え (`loamium.draft:`、packages/ui/src/drafts.ts) が無くなるまで待つ。ぶつかっているものは残るので、待つのは少しだけ
 */
async function flush(target: BrowserWindow): Promise<void> {
  const script = `(async () => {
    window.dispatchEvent(new Event('pagehide'))
    const end = Date.now() + ${String(SAVE_WAIT_MS)}
    while (Date.now() < end && Object.keys(localStorage).some((key) => key.startsWith('loamium.draft:'))) {
      await new Promise((resolve) => setTimeout(resolve, 30))
    }
  })()`
  const limit = new Promise((resolve) => { setTimeout(resolve, SAVE_WAIT_MS + 1000) })
  await Promise.race([target.webContents.executeJavaScript(script).catch(() => undefined), limit])
}

/** 閉じられたら true。人が「閉じない」を選んだら false */
function closeWindow(): Promise<boolean> {
  const target = win
  if (target === null) return Promise.resolve(true)
  return new Promise((resolve) => {
    target.once('closed', () => { resolve(true) })
    target.webContents.once('will-prevent-unload', (event) => {
      // ここで止めなかったときは、閉じるのをやめている
      if (!event.defaultPrevented) resolve(false)
    })
    target.close()
  })
}

function createWindow(url: string): BrowserWindow {
  const { width = 1280, height = 800, x, y, maximized } = config.window ?? {}
  // 外したモニターの位置に出さない
  const onScreen = x !== undefined && y !== undefined && screen.getAllDisplays().some(({ workArea: area }) => (
    x < area.x + area.width - 50 && x + width > area.x + 50 && y >= area.y - 10 && y < area.y + area.height - 50))
  // 画面が覚えていること (書きかけの控え・開いていた会話) を、ほかのフォルダと混ぜない
  const own = session.fromPartition(`persist:vault-${createHash('sha256').update(vault).digest('hex').slice(0, 16)}`)
  const allowed = new Set(['clipboard-read', 'clipboard-sanitized-write', 'fullscreen'])
  own.setPermissionRequestHandler((_contents, permission, answer) => { answer(allowed.has(permission)) })
  own.setPermissionCheckHandler((_contents, permission) => allowed.has(permission))

  const created = new BrowserWindow({
    width, height, ...(onScreen ? { x, y } : {}),
    minWidth: 360, minHeight: 400,
    title: `${basename(vault)} - Loamium`,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1a1b21' : '#f4f4f6',
    ...(frameless ? {
      titleBarStyle: 'hidden' as const,
      // 色は画面が描いたものを透かす。記号の色は、画面がテーマに合わせて送ってくる
      titleBarOverlay: {
        color: '#00000000', symbolColor: nativeTheme.shouldUseDarkColors ? '#e2e3ec' : '#23242b', height: BAR_HEIGHT,
      },
    } : {}),
    // 辞書をほかのサイトへ取りに行くので使わない
    webPreferences: {
      session: own, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false,
      ...(frameless ? { preload: join(app.getAppPath(), 'build', 'preload.cjs') } : {}),
    },
    ...(process.platform === 'linux' ? { icon: join(app.getAppPath(), 'resources', 'icon.png') } : {}),
  })
  if (maximized === true) created.maximize()

  created.on('page-title-updated', (event) => { event.preventDefault() })
  const contents = created.webContents
  contents.setWindowOpenHandler(({ url: target }) => { openOutside(target); return { action: 'deny' } })
  contents.on('will-navigate', (event) => {
    if (new URL(event.url).origin === new URL(url).origin) return
    event.preventDefault()
    openOutside(event.url)
  })
  contents.on('context-menu', (_event, params) => { contextMenu(created, params) })
  contents.on('will-prevent-unload', (event) => {
    const stay = dialog.showMessageBoxSync(created, {
      type: 'warning', title: 'Loamium', message: '保存できていない変更があります',
      detail: 'このまま閉じると、その変更は失われます。', buttons: ['閉じない', '閉じる'], defaultId: 0, cancelId: 0, noLink: true,
    }) === 0
    if (stay) { flushed = false; return }
    event.preventDefault()
  })
  contents.on('render-process-gone', (_event, details) => {
    log(`画面が止まりました: ${details.reason}`)
    if (!leaving && details.reason !== 'clean-exit') created.reload()
  })

  let flushed = false
  created.on('close', (event) => {
    save({ window: { ...created.getNormalBounds(), maximized: created.isMaximized() } })
    if (flushed || contents.isCrashed()) return
    event.preventDefault()
    void flush(created).then(() => {
      flushed = true
      if (!created.isDestroyed()) created.close()
    })
  })
  created.on('closed', () => {
    win = null
    if (!switching) void leave()
  })
  void created.loadURL(url).catch((error: unknown) => { log(`画面を読めません: ${String(error)}`) })
  return created
}

/** Electron は右クリックのメニューを出さない。アプリが自分のメニューを出す所では、ここは呼ばれない */
function contextMenu(target: BrowserWindow, params: Electron.ContextMenuParams): void {
  const groups: MenuItemConstructorOptions[][] = []
  if (params.mediaType === 'image' && params.srcURL !== '') {
    groups.push([
      { label: '画像をコピー', click: () => { target.webContents.copyImageAt(params.x, params.y) } },
      { label: '画像を保存…', click: () => { target.webContents.downloadURL(params.srcURL) } },
    ])
  }
  if (isWeb(params.linkURL) && (server === null || !params.linkURL.startsWith(server.url))) {
    groups.push([
      { label: 'リンクを開く', click: () => { openOutside(params.linkURL) } },
      { label: 'リンクのアドレスをコピー', click: () => { clipboard.writeText(params.linkURL) } },
    ])
  }
  if (params.isEditable) {
    groups.push([
      { label: '切り取り', role: 'cut', enabled: params.editFlags.canCut },
      { label: 'コピー', role: 'copy', enabled: params.editFlags.canCopy },
      { label: '貼り付け', role: 'paste', enabled: params.editFlags.canPaste },
      { label: 'すべて選択', role: 'selectAll' },
    ])
  } else if (params.selectionText.trim() !== '') {
    groups.push([{ label: 'コピー', role: 'copy' }])
  }
  if (groups.length === 0) return
  const items = groups.flatMap((group, index) => (index === 0 ? group : [{ type: 'separator' as const }, ...group]))
  Menu.buildFromTemplate(items).popup({ window: target })
}

const switchFolder = (): void => {
  void pickFolder().then((folder) => (folder === null || folder === vault ? undefined : reopen(folder)))
}
const showFolder = (): void => { void shell.openPath(vault) }
const showLog = (): void => { void shell.openPath(logFile) }

/** 左上の名前から出すメニュー。キーは、見えないだけで効いている setMenu() のものを書いておく */
function appMenu(): Menu {
  return Menu.buildFromTemplate([
    { id: 'switch-vault', label: '別のフォルダを開く…', accelerator: 'CmdOrCtrl+Shift+O', click: switchFolder },
    { label: 'ノートのフォルダを表示', click: showFolder },
    { type: 'separator' },
    { label: '再読み込み', role: 'reload' },
    { label: '拡大', role: 'zoomIn', accelerator: 'CmdOrCtrl+=' },
    { label: '縮小', role: 'zoomOut' },
    { label: '元の大きさ', role: 'resetZoom' },
    { label: '全画面', role: 'togglefullscreen' },
    { type: 'separator' },
    { label: 'ログを開く', click: showLog },
    { label: '開発者ツール', role: 'toggleDevTools' },
    { label: `Loamium ${app.getVersion()}`, enabled: false },
    { type: 'separator' },
    { label: '終了', role: 'quit' },
  ])
}

/** 画面から届くもの。ノートに埋め込まれたほかのページからのものは受けない */
function listenToPage(): void {
  const fromPage = (event: Electron.IpcMainEvent): boolean => (
    win !== null && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame)
  ipcMain.on('window:menu', (event, x: unknown, y: unknown) => {
    if (win === null || !fromPage(event) || !Number.isFinite(x) || !Number.isFinite(y)) return
    // 画面の拡大のぶんを、窓の中の位置に直す
    const zoom = win.webContents.getZoomFactor()
    appMenu().popup({ window: win, x: Math.round(Number(x) * zoom), y: Math.round(Number(y) * zoom) })
  })
  ipcMain.on('window:colors', (event, symbol: unknown, background: unknown) => {
    const isColor = (value: unknown): value is string => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)
    if (win === null || !fromPage(event) || !isColor(symbol) || !isColor(background)) return
    win.setBackgroundColor(background)
    win.setTitleBarOverlay({ color: '#00000000', symbolColor: symbol, height: BAR_HEIGHT })
  })
}

function setMenu(): void {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: 'ファイル',
      submenu: [
        {
          id: 'switch-vault', label: '別のフォルダを開く…', accelerator: 'CmdOrCtrl+Shift+O',
          click: switchFolder,
        },
        { label: 'ノートのフォルダを表示', click: showFolder },
        { type: 'separator' },
        { label: '終了', role: 'quit' },
      ],
    },
    // macOS では、これが無いとコピーや貼り付けのキーが効かない。ほかでは「元に戻す」がエディタの履歴とずれるので出さない
    ...(process.platform === 'darwin' ? [{ label: '編集', role: 'editMenu' as const }] : []),
    {
      label: '表示',
      submenu: [
        { label: '再読み込み', role: 'reload' },
        { type: 'separator' },
        { label: '拡大', role: 'zoomIn', accelerator: 'CmdOrCtrl+=' },
        { label: '縮小', role: 'zoomOut' },
        { label: '元の大きさ', role: 'resetZoom' },
        { label: '全画面', role: 'togglefullscreen' },
      ],
    },
    {
      label: 'ヘルプ',
      submenu: [
        { label: 'ログを開く', click: showLog },
        { label: '開発者ツール', role: 'toggleDevTools' },
        { type: 'separator' },
        { label: `Loamium ${app.getVersion()}`, enabled: false },
      ],
    },
  ]))
}

function startLog(): void {
  try {
    mkdirSync(join(logFile, '..'), { recursive: true })
    try { renameSync(logFile, `${logFile}.old`) } catch { /* 初めて */ }
  } catch { /* 記録できなくても動かす */ }
  log(`Loamium ${app.getVersion()} (${process.platform} ${process.arch})`)
}

// 2 つ目は開かず、今の窓を前に出す。終わりかけなら、終わってから開き直す
if (!app.requestSingleInstanceLock()) {
  app.exit(0)
} else {
  app.on('second-instance', () => {
    if (leaving) { app.relaunch(); return }
    if (win?.isMinimized() === true) win.restore()
    win?.focus()
  })
  app.on('window-all-closed', () => { /* 終わりは leave() が決める */ })
  process.on('SIGTERM', () => { app.quit() })
  void app.whenReady().then(async () => {
    startLog()
    config = readConfig(configFile)
    setMenu()
    listenToPage()
    switching = true
    const folder = await firstFolder()
    if (folder === null) { await leave(); return }
    await openOrAsk(folder)
    switching = false
  })
}

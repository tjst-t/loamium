import { execFile } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { promisify } from 'node:util'
import { InputError } from '@loamium/server/src/errors'

/**
 * HTML を PDF にする。**入っている Chrome か Chromium を使い、同梱もダウンロードもしない** (ADR-0006)。
 */

const NAMES = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'chrome', 'microsoft-edge', 'chrome.exe', 'msedge.exe']
const PLACES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
]
/** 図の多いノートでも終わる長さ。止まったままのものは片付ける */
const TIMEOUT_MS = 60_000

const runs = (path: string): boolean => {
  try { accessSync(path, constants.X_OK); return true } catch { return false }
}

/** PDF を作るのに使うブラウザ。無ければ null。`LOAMIUM_CHROME` で指定でき、空にすると使わない */
export function findChrome(env: NodeJS.ProcessEnv = process.env): string | null {
  const chosen = env['LOAMIUM_CHROME']
  if (chosen !== undefined) return chosen !== '' && runs(chosen) ? chosen : null
  const dirs = (env['PATH'] ?? '').split(delimiter).filter((dir) => dir !== '')
  return [...NAMES.flatMap((name) => dirs.map((dir) => join(dir, name))), ...PLACES].find(runs) ?? null
}

/** 1 つずつ作る。続けて頼まれても、ブラウザをいくつも同時に起こさない */
let last: Promise<unknown> = Promise.resolve()

export function toPdf(html: string): Promise<Uint8Array> {
  const job = last.then(() => print(html))
  last = job.catch(() => undefined)
  return job
}

async function print(html: string): Promise<Uint8Array> {
  const chrome = findChrome()
  if (chrome === null) {
    throw new InputError('pdf_unavailable', 'このサーバーには Chrome か Chromium が無いので、PDF を作れません。HTML で書き出して、ブラウザの印刷から PDF に保存してください')
  }
  const dir = await mkdtemp(join(tmpdir(), 'loamium-export-'))
  try {
    await writeFile(join(dir, 'note.html'), html)
    await promisify(execFile)(chrome, [
      '--headless', '--disable-gpu', '--no-first-run', '--disable-extensions', '--disable-background-networking', '--disable-dev-shm-usage',
      // 中身は CSP でも外へ出られない。ブラウザ自身の通信も止める
      '--host-resolver-rules=MAP * ~NOTFOUND',
      // root では、付けないと Chrome が起きない (コンテナの中はたいてい root)
      ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []),
      `--user-data-dir=${join(dir, 'profile')}`,
      // 図を描き終わるまで待つ
      '--virtual-time-budget=30000', '--no-pdf-header-footer', `--print-to-pdf=${join(dir, 'note.pdf')}`,
      join(dir, 'note.html'),
    ], { timeout: TIMEOUT_MS, killSignal: 'SIGKILL' })
    return await readFile(join(dir, 'note.pdf'))
  } catch (error: unknown) {
    const why = (error as { killed?: boolean }).killed === true ? '時間がかかりすぎました'
      : error instanceof Error ? error.message.trim().split('\n').at(-1) ?? '' : String(error)
    throw new InputError('pdf_failed', `PDF を作れませんでした: ${why}`)
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}

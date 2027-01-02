import { parseServerMode, SERVER_MODES } from '@loamium/shared'
import { createApp } from './app'
import { parseAllowedHosts } from './plugins/guard'
import { findUi } from './plugins/ui-files'

const mode = parseServerMode(process.env['LOAMIUM_MODE'])
if (mode === null) {
  // 制限したつもりで制限なしのまま動かさない
  console.error(`LOAMIUM_MODE が正しくありません: ${process.env['LOAMIUM_MODE'] ?? ''} (${SERVER_MODES.join(' / ')} のどれか)`)
  process.exit(1)
}

let uiDir: string | null
try {
  uiDir = findUi(process.env['LOAMIUM_UI_DIST'], process.execPath)
} catch (error: unknown) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
}

const ctx = await createApp({
  vaultRoot: process.env['LOAMIUM_VAULT'] ?? './dev-vault',
  port: Number(process.env['PORT'] ?? 3000),
  hostname: process.env['LOAMIUM_HOST'] ?? '127.0.0.1',
  mode,
  uiDir: uiDir ?? undefined,
  allowedHosts: parseAllowedHosts(process.env['LOAMIUM_ALLOWED_HOSTS']),
})

let ending = false
const shutdown = (): void => {
  if (ending) return
  ending = true
  // 逆順チェーンを手書きしない。fiber.dispose() が effect を全部畳む
  void ctx.fiber.dispose().then(() => process.exit(0))
  // 終わる前に残りを同期することがある (task #75)。つながらないときは待たない
  setTimeout(() => process.exit(0), 8000).unref()
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
// デスクトップ版 (task #47) は、入力を閉じて終わりを知らせる。Windows には SIGTERM が無く、
// 起こした側が落ちたときにサーバーだけが残ることも無くなる
if (process.env['LOAMIUM_EXIT_WITH_STDIN'] === '1') {
  process.stdin.on('end', shutdown).on('error', shutdown).resume()
}

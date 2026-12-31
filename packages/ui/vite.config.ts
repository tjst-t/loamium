import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

// リポジトリ直下の .env (git 管理外) も読む。開発サーバを起こし直さずに設定を変えられるように。
const repoRoot = fileURLToPath(new URL('../..', import.meta.url))

// リバースプロキシのサブドメイン経由で開くときの許可ホスト (旧 main と同じ変数名)。
// 未設定なら Vite の既定 (localhost / IP のみ)。カンマ区切り、先頭ドットでサブドメイン全部、`all` で無制限。
const parseAllowedHosts = (raw: string | undefined): true | string[] | undefined => {
  if (raw === undefined || raw.trim() === '') return undefined
  if (raw.trim() === 'all') return true
  return raw.split(',').map((h) => h.trim()).filter((h) => h !== '')
}

/** サイドバーに出す版。リリースでは LOAMIUM_VERSION、手元では git から取る */
function appVersion(): string {
  const fromEnv = process.env['LOAMIUM_VERSION']?.trim() ?? ''
  if (fromEnv !== '') return fromEnv.startsWith('v') ? fromEnv : `v${fromEnv}`
  try {
    const described = execFileSync('git', ['describe', '--tags', '--always'], {
      cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    return described === '' || described.startsWith('v') ? described : `v${described}`
  } catch {
    return '' // git が無い環境では出さない
  }
}

export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, repoRoot, 'LOAMIUM_'), ...process.env }
  const allowedHosts = parseAllowedHosts(env['LOAMIUM_UI_ALLOWED_HOSTS'])
  return {
    plugins: [react()],
    define: { __APP_VERSION__: JSON.stringify(appVersion()) },
    server: {
      port: Number(process.env['UI_PORT'] ?? 5173),
      proxy: { '/api': `http://127.0.0.1:${process.env['PORT'] ?? 8200}` },
      ...(allowedHosts !== undefined ? { allowedHosts } : {}),
    },
  }
})

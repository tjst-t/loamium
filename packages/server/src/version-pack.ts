import { execFileSync } from 'node:child_process'

/**
 * 組み立てたときの版。リリースでは LOAMIUM_VERSION (タグの名前)、手元では git から取る。
 *
 * サーバーには **bun のマクロとして**埋め込み (`version.ts`)、画面は vite.config.ts が同じ関数を呼ぶ。
 */
export function packVersion(): string {
  const fromEnv = process.env['LOAMIUM_VERSION']?.trim() ?? ''
  if (fromEnv !== '') return withPrefix(fromEnv)
  try {
    return withPrefix(execFileSync('git', ['describe', '--tags', '--always'], {
      cwd: import.meta.dirname, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim())
  } catch {
    return '' // git が無い環境では出さない
  }
}

const withPrefix = (version: string): string => (version === '' || version.startsWith('v') ? version : `v${version}`)

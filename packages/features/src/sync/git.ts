import { spawn } from 'node:child_process'

export interface GitResult { code: number; stdout: string; stderr: string }

export interface GitOptions {
  cwd: string
  env?: Record<string, string>
  timeoutMs?: number
}

export class GitMissingError extends Error {
  override readonly name = 'GitMissingError'
}

/** 時間切れのときの終了コード (coreutils の timeout と同じ) */
export const TIMED_OUT = 124

/** git フックの中などから起動されたときに引き継ぐと、別のリポジトリを触ってしまう */
const INHERITED = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_COMMON_DIR', 'GIT_NAMESPACE', 'GIT_PREFIX']

/**
 * システムの git を動かす (ADR-0032: 同梱しない)。0 以外で終わっても投げず、`code` で返す。
 *
 * ⚠️ **何も聞かせない。** 認証が通らないと git や ssh は端末に聞きにいき、サーバーが黙って止まる。
 * 入力を閉じ、端末からも切り離して (`detached`)、聞く代わりに失敗させる。
 */
export function git(args: readonly string[], options: GitOptions): Promise<GitResult> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LC_ALL: 'C', // 理由を文で見分けるので、言葉を固定する
    GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '', GIT_EDITOR: 'true',
    ...options.env,
  }
  for (const name of INHERITED) delete env[name]
  const grouped = process.platform !== 'win32'

  return new Promise((resolve, reject) => {
    const child = spawn('git', args, { cwd: options.cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: grouped, windowsHide: true })
    const out: Buffer[] = []
    const err: Buffer[] = []
    child.stdout.on('data', (chunk: Buffer) => { out.push(chunk) })
    child.stderr.on('data', (chunk: Buffer) => { err.push(chunk) })

    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      // ssh などの子も一緒に止める。残ると出力が閉じず、いつまでも終わらない
      try {
        if (grouped && child.pid !== undefined) process.kill(-child.pid, 'SIGKILL')
        else child.kill('SIGKILL')
      } catch { /* ちょうど終わったところ */ }
    }, options.timeoutMs ?? 120_000)

    child.on('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer)
      reject(error.code === 'ENOENT' ? new GitMissingError('git が見つかりません') : error)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({
        code: timedOut ? TIMED_OUT : code ?? 1,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: timedOut ? 'timed out' : Buffer.concat(err).toString('utf8'),
      })
    })
  })
}

/** URL に書かれたパスワードを伏せる */
export const redact = (text: string): string => text.replace(/(\w+:\/\/[^/@\s:]*):[^/@\s]+@/g, '$1:***@')

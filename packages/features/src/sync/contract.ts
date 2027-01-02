/** sync 機能の REST 契約。**両側が import する**ので React も Node も含めない */

/**
 * うまくいかなかった理由。**次に何をすればよいか**が変わるものだけを分ける。
 *
 * - `no_git` / `no_repo` / `no_remote` / `no_branch`: 準備ができていない
 * - `in_progress`: 人が途中にしている rebase や merge がある
 * - `private_tracked`: 鍵の入る `.loamium/` が git に入っている
 * - `conflict`: 同じ場所を両方で変えた。手元のノートは変えていない
 * - `unrelated`: 同期先に、つながりのない別の履歴がある
 */
export type SyncCode =
  | 'no_git' | 'no_repo' | 'no_remote' | 'no_branch' | 'in_progress' | 'private_tracked'
  | 'conflict' | 'unrelated' | 'offline' | 'auth' | 'not_found' | 'rejected' | 'failed'

export interface SyncProblem {
  code: SyncCode
  message: string
  /** git が出した文 (鍵は伏せてある) */
  detail?: string
}

const NEEDS_HAND: readonly SyncCode[] = ['conflict', 'auth', 'not_found', 'unrelated', 'private_tracked']

/** 人が直すまで、何度やっても同じ結果になるか。自動の同期はこのとき休む */
export const needsHand = ({ code }: SyncProblem): boolean => NEEDS_HAND.includes(code)

export interface SyncStatus {
  /** すぐ同期できるか。できないときは `problem` に足りないもの */
  ready: boolean
  problem?: SyncProblem
  /** 同期先 (git の origin)。未設定なら空 */
  remoteUrl: string
  branch: string
  hasToken: boolean
  /** トークンが環境変数から来ている (画面からは変えられない) */
  tokenFromEnv: boolean
  /** 自動で同期する */
  auto: boolean
  running: boolean
  /** まだ記録していない、変えたファイルの数 */
  changed: number
  /** 記録したが、まだ送っていない回数 */
  unsent: number
  /** 最後にうまくいった時刻 (ISO)。まだなら null */
  lastSyncAt: string | null
  /** 最後の同期の結果。サーバーを起動し直すと消える */
  last: SyncResult | null
}

export interface SyncResult {
  ok: boolean
  /** 手元の変更を記録した */
  committed: boolean
  /** 届いて変わったファイル */
  pulled: string[]
  /** 送った */
  pushed: boolean
  problem?: SyncProblem
  /** ぶつかったファイル (`problem.code` が `conflict` のとき) */
  conflicts: string[]
}

export interface SyncConfigRequest {
  remoteUrl?: string
  /** アクセストークン。空なら消す */
  token?: string
  auto?: boolean
}

export const syncApi = {
  status: (): string => '/api/sync/status',
  now: (): string => '/api/sync/now',
  config: (): string => '/api/sync/config',
}

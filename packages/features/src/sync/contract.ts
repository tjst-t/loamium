/** sync 機能の REST 契約。**両側が import する**ので React も Node も含めない */

/**
 * うまくいかなかった理由。**次に何をすればよいか**が変わるものだけを分ける。
 *
 * - `no_git` / `no_repo` / `no_remote` / `no_branch`: 準備ができていない
 * - `not_owner`: フォルダの持ち主が違い、git が使わせてくれない
 * - `in_progress`: 人が途中にしている rebase や merge がある
 * - `private_tracked`: 鍵の入る `.loamium/` が git に入っている
 * - `conflict`: 同じ場所を両方で変えた。手元のノートは変えていない
 * - `unrelated`: 同期先に、別々に作られたノートがある。合わせてよいと人が決める (`link`) まで混ぜない
 */
export type SyncCode =
  | 'no_git' | 'no_repo' | 'not_owner' | 'no_remote' | 'no_branch' | 'in_progress' | 'private_tracked'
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
  /** 別々に作られたノートを合わせたとき、その前の手元を残した git のブランチ */
  backup?: string
}

/** ぶつかったファイルの、片方の中身 */
export interface SyncSide {
  /** git の blob。**選んでいる間に変わっていないか**をこれで確かめる */
  oid: string
  size: number
  /** 見せられる文のときだけ */
  text?: string
}

export interface SyncConflict {
  path: string
  /** この端末の中身。消していれば null */
  mine: SyncSide | null
  theirs: SyncSide | null
  /** 別々に変える前の文。あれば、行ごとに選んで合わせられる (`merge3`) */
  base?: string
}

/**
 * ぶつかったファイルの直し方。`mine` と `theirs` は見て選んだものの `oid` で、変わっていたら使わない。
 * `both` は、同期先のものを別の名前で残す
 */
export type SyncPick = { path: string; mine: string | null; theirs: string | null } & (
  | { take: 'mine' | 'theirs' | 'both'; text?: undefined }
  | { text: string; take?: undefined }
)

export interface SyncConfigRequest {
  remoteUrl?: string
  /** アクセストークン。空なら消す */
  token?: string
  auto?: boolean
}

/** 同期先につなぐ。URL を省くと、いまの同期先と合わせる */
export type SyncLinkRequest = Pick<SyncConfigRequest, 'remoteUrl' | 'token'>

export const syncApi = {
  status: (): string => '/api/sync/status',
  now: (): string => '/api/sync/now',
  link: (): string => '/api/sync/link',
  conflicts: (): string => '/api/sync/conflicts',
  resolve: (): string => '/api/sync/resolve',
  config: (): string => '/api/sync/config',
}

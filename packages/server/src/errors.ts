/**
 * サービス層のドメインエラー。HTTP への写像は `plugins/http.ts` の onError が一箇所で行う。
 * ルートハンドラで status を組み立てないこと (REST と CLI で挙動が食い違う原因になる)。
 */
export class VaultConflictError extends Error {
  override readonly name = 'VaultConflictError'
}

export class VaultNotFoundError extends Error {
  override readonly name = 'VaultNotFoundError'
}

/** 渡された値では実行できない。何が足りないか・違うかを `message` と、項目の名前 (`vars`) で伝える */
export class InputError extends Error {
  override readonly name = 'InputError'
  constructor(readonly code: string, message: string, readonly vars: readonly string[] = []) { super(message) }
}

/** エージェントに許していない操作。**人がその権限を付ければできる**ことは `message` で伝える */
export class CapabilityError extends Error {
  override readonly name = 'CapabilityError'
}

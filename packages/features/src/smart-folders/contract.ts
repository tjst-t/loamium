import type { QueryResult } from '@loamium/shared'

/** smart-folders 機能の REST 契約。**両側が import する**ので React も Node も含めない */
export interface SmartFolder {
  /** ファイル名 (`system/smart-folders/<id>.yaml`)。YAML の中には書かない */
  id: string
  /** YAML では `title`。ピン留めで書いていなければ、指している先の名前 */
  name: string
  /** アイコンの名前か絵文字 (無ければ既定) */
  icon?: string
  /** dataview と同じクエリ。**`query` と `pin` はどちらか片方だけ** */
  query?: string
  /** ピン留めした先。`.md` で終わればノート、ほかはフォルダ (ADR-0005) */
  pin?: string
  /** 並び順 (小さいほど上) */
  order?: number
}

/** 置き場所。**vault の中の普通の YAML** なので、ノートと一緒に旅をする (ADR-0010) */
export const SMART_FOLDER_DIR = 'system/smart-folders'
/** `system/` に揃える前の置き場所。読めるが、ここには書かない (直すと上へ移る) */
export const OLD_SMART_FOLDER_DIR = 'smart-folders'

/** 保存するもの。`id` を省くと新しく作る */
export interface SmartFolderInput {
  id?: string
  /** ピン留めでは省ける (指している先の名前になり、リネームにも付いていく) */
  name?: string
  /** 省くと今のまま。空文字なら既定に戻す */
  icon?: string
  query?: string
  pin?: string
  order?: number
}

/** `icon:` に書ける名前。ほかは絵文字ならそのまま、知らない名前なら既定の絵になる */
export const ICON_NAMES = [
  'clock', 'calendar', 'flame', 'check-square', 'star', 'bookmark', 'hash', 'inbox', 'folder', 'file-text', 'list', 'search', 'pin',
] as const

/** ノートのピンか (フォルダのピンは中身を展開する) */
export const isNotePin = (folder: SmartFolder): boolean => folder.pin?.endsWith('.md') === true

/** パスの最後の名前。ノートは拡張子を出さない */
export const pinName = (path: string): string => path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '')

export interface SmartFolderResult {
  folder: SmartFolder
  result?: QueryResult
  /** 書き方が違うときは理由 (黙って空にしない) */
  error?: string
}

export const smartFoldersApi = {
  list: (): string => '/api/smart-folders',
  run: (id: string): string => `/api/smart-folders/${encodeURIComponent(id)}/run`,
  save: (): string => '/api/smart-folders',
  order: (): string => '/api/smart-folders/order',
  remove: (id: string): string => `/api/smart-folders/${encodeURIComponent(id)}`,
}

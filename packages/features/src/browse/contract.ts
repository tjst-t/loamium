/** browse 機能の REST 契約。**両側が import する**ので React も Node も含めない */

export interface BrowseFile {
  path: string
  type: 'note' | 'file'
  size: number
  /** ISO 8601 */
  mtime: string
}

export interface BrowseFolder {
  path: string
  /** 下の階層まで全部数えた、ノートと添付の数 */
  files: number
}

export interface BrowseResult {
  /** 見ているフォルダ。一番上の階層は空文字 */
  folder: string
  folders: BrowseFolder[]
  files: BrowseFile[]
}

export const browseApi = {
  /** フォルダの中身。`deep` なら下の階層まで全部 */
  list: (folder = '', deep = false): string => {
    const query = new URLSearchParams({ ...(folder === '' ? {} : { folder }), ...(deep ? { deep: '1' } : {}) }).toString()
    return `/api/browse${query === '' ? '' : `?${query}`}`
  },
}

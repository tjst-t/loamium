/** export 機能の REST 契約。**両側が import する**ので React も Node も含めない */

export const EXPORT_FORMATS = ['pdf', 'html'] as const
export type ExportFormat = (typeof EXPORT_FORMATS)[number]

export interface ExportCheck {
  /** このサーバーで PDF を作れるか (Chrome か Chromium が入っているか) */
  pdf: boolean
  /** ノートに書いてあるが見つからないので、抜けるもの (`![[…]]` や画像の行き先) */
  missing: string[]
  /** ほかのサイトにある画像。HTML では開いたときに読み込み、PDF には入らない */
  remote: string[]
}

export const exportApi = {
  check: (path: string): string => `/api/export/check?path=${encodeURIComponent(path)}`,
  file: (path: string, format: ExportFormat): string => `/api/export?path=${encodeURIComponent(path)}&format=${format}`,
}

/** 書き出したファイルの名前。ノートの名前の拡張子だけを替える */
export const exportName = (path: string, format: ExportFormat): string =>
  `${path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '')}.${format}`

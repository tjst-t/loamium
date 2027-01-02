import { attachmentKind, extensionOf } from '@loamium/shared'
import type { BrowseFile, BrowseFolder, BrowseResult } from './contract'

/** 一覧の並べ方と、行に出す言葉。画面の部品から切り離してある */

export const SORT_KEYS = ['name', 'kind', 'size', 'updated'] as const
export type SortKey = (typeof SORT_KEYS)[number]
export interface Sort { key: SortKey; desc: boolean }

export const parentOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')))

/** ノートは拡張子を出さない。添付は中身が分かるように残す */
export const nameOf = ({ path, type }: Pick<BrowseFile, 'path' | 'type'>): string => {
  const name = path.slice(path.lastIndexOf('/') + 1)
  return type === 'note' ? name.replace(/\.md$/i, '') : name
}

const KIND_NAMES: Partial<Record<ReturnType<typeof attachmentKind>, string>> = {
  image: '画像', pdf: '文書', audio: '音声', video: '動画', csv: 'データ',
}

/** 「PNG 画像」のような種別 */
export function kindOf({ path, type }: Pick<BrowseFile, 'path' | 'type'>): string {
  if (type === 'note') return 'ノート'
  const ext = extensionOf(path).toUpperCase()
  return ext === '' ? 'ファイル' : `${ext} ${KIND_NAMES[attachmentKind(path)] ?? 'ファイル'}`
}

export function sizeText(bytes: number): string {
  let value = bytes
  for (const unit of ['B', 'KB', 'MB']) {
    if (value < 1024) return `${unit === 'B' || value >= 10 ? String(Math.round(value)) : value.toFixed(1)} ${unit}`
    value /= 1024
  }
  return `${value.toFixed(1)} GB`
}

export function dateText(iso: string): string {
  const at = new Date(iso)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${String(at.getFullYear())}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`
}

/** 本文に貼る形。ノートはリンク、添付は中身を見せる埋め込み */
export const linkOf = ({ path, type }: Pick<BrowseFile, 'path' | 'type'>): string =>
  (type === 'note' ? `[[${path.replace(/\.md$/i, '')}]]` : `![[${path}]]`)

const byName = (a: string, b: string): number => a.localeCompare(b, 'ja', { numeric: true })

const COMPARE: Record<SortKey, (a: BrowseFile, b: BrowseFile) => number> = {
  name: (a, b) => byName(nameOf(a), nameOf(b)),
  kind: (a, b) => byName(kindOf(a), kindOf(b)),
  size: (a, b) => a.size - b.size,
  updated: (a, b) => a.mtime.localeCompare(b.mtime),
}

const fold = (text: string): string => text.normalize('NFKC').toLowerCase()

/** 消えた・名前が変わったフォルダを見ていたら、残っている一番近い親へ */
export function nearestFolder(data: BrowseResult, folder: string): string {
  let at = folder
  while (at !== '' && !data.folders.some((item) => item.path === at)) at = parentOf(at)
  return at
}

/**
 * 画面に並べるもの。ふだんはそのフォルダの直下だけ、絞り込んでいる間は**下の階層まで**探す
 * (どこに置いたか忘れたものを探すのに使うので、直下だけだと見つからない)。
 */
export function contentsOf(
  data: BrowseResult, folder: string, query: string, sort: Sort,
): { folders: BrowseFolder[]; files: BrowseFile[]; size: number } {
  const words = fold(query).split(/\s+/).filter((word) => word !== '')
  const prefix = folder === '' ? '' : `${folder}/`
  const compare = COMPARE[sort.key]
  const files = data.files
    .filter(({ path }) => path.startsWith(prefix) && (words.length === 0
      ? parentOf(path) === folder
      : words.every((word) => fold(path.slice(prefix.length)).includes(word))))
    // 同じ値のものは、向きを変えても名前順のまま
    .sort((a, b) => (sort.desc ? compare(b, a) : compare(a, b)) || byName(a.path, b.path))
  const folders = words.length > 0 ? [] : data.folders.filter(({ path }) => parentOf(path) === folder)
    .sort((a, b) => (sort.key === 'name' && sort.desc ? byName(b.path, a.path) : byName(a.path, b.path)))
  return { folders, files, size: files.reduce((sum, file) => sum + file.size, 0) }
}

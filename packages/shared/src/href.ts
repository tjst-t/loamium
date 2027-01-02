/**
 * 標準 Markdown のリンク `[名前](行き先)` の行き先を決める (task #57)。
 *
 * **開いてよいスキームだけを通す。** `javascript:` や `file:` は、他人から受け取ったノートに
 * 書かれていることがあるので、知らないものは全部開かない。
 */
import { isAttachment } from './attachment'
import { normalizeVaultPath, VaultPathError } from './vault-path'
import { foldTarget, resolveWikiLink } from './wikilink'

export type HrefTarget =
  /** ブラウザ (メール) に任せる */
  | { kind: 'external'; url: string }
  | { kind: 'note'; path: string }
  /** ノート以外のファイル。あるかどうかは見ていない */
  | { kind: 'file'; path: string }
  /** まだ無いノート */
  | { kind: 'missing'; path: string }

export function isExternalHref(href: string): boolean {
  return /^(https?:|mailto:)/i.test(href)
}

/** `../` を畳んで vault 相対パスにする。vault の外へ出るなら null */
function joinPath(dir: string, relative: string): string | null {
  const out = dir === '' ? [] : dir.split('/')
  for (const segment of relative.replace(/\\/g, '/').split('/')) {
    if (segment !== '..') out.push(segment)
    else if (out.pop() === undefined) return null
  }
  try {
    return normalizeVaultPath(out.join('/'))
  } catch (err: unknown) {
    if (err instanceof VaultPathError) return null
    throw err
  }
}

function decode(text: string): string {
  try {
    return decodeURIComponent(text)
  } catch {
    return text // `100%.md` のように、エンコードされていない `%`
  }
}

/**
 * リンクの行き先。開けないもの (知らないスキーム・vault の外・同じノートの `#見出し`) は null。
 *
 * 相対パスは**リンク元のフォルダから**数える (標準 Markdown の読み方)。そこに無ければ、
 * `[[…]]` と同じ規則 (vault の直下から → ノート名) で探す。
 */
export function resolveHref(href: string, notes: readonly string[], from: string): HrefTarget | null {
  const trimmed = href.trim()
  if (isExternalHref(trimmed)) return { kind: 'external', url: trimmed }
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) || /^[\\/]{2}/.test(trimmed)) return null

  const target = decode(trimmed.replace(/[#?].*$/s, ''))
  // フォルダ (`./`・`..`・`資料/`) は開く画面が無い
  if (target === '' || /(^|[\\/])\.{0,2}$/.test(target)) return null
  const dir = target.startsWith('/') || !from.includes('/') ? '' : from.slice(0, from.lastIndexOf('/'))
  const path = joinPath(dir, target)
  if (path === null) return null

  const asNote = /\.md$/i.test(path) ? path : `${path}.md`
  const exact = notes.find((note) => foldTarget(note) === foldTarget(asNote))
    ?? resolveWikiLink(target.replace(/^(\.{0,2}\/)+/, ''), notes, from)
  if (exact !== null) return { kind: 'note', path: exact }
  return isAttachment(path) ? { kind: 'file', path } : { kind: 'missing', path: asNote }
}

/** 本文に直接書いた URL を拾う。末尾の句読点と、対になっていない `)` は含めない (GFM と同じ) */
export function findBareUrls(text: string): { start: number; end: number; url: string }[] {
  const out: { start: number; end: number; url: string }[] = []
  for (const match of text.matchAll(/(?<![\p{L}\p{N}_]|\[\[)https?:\/\/[^\s<]+/giu)) {
    let url = match[0]
    for (;;) {
      const next = url.replace(/[?!.,:*_~'"]+$/, '')
      const unbalanced = next.endsWith(')') && next.split(')').length > next.split('(').length
      const shorter = unbalanced ? next.slice(0, -1) : next
      if (shorter === url) break
      url = shorter
    }
    if (/^https?:\/\/[^/]/i.test(url)) out.push({ start: match.index, end: match.index + url.length, url })
  }
  return out
}

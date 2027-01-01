/**
 * エージェントに見せない場所の書き方 (ADR-0018)。サーバーの判定と、設定の画面の確かめが同じものを使う。
 *
 * 1 つの書き方は、その名前のノート (`.md` は省ける)・ファイル・フォルダと、その中身全部に当てはまる。
 * `*` は `/` をまたがない文字の並び、`**` は任意の深さ、`?` は 1 文字。
 * 迷うところは**隠すほうに倒す** (見せすぎは取り返せない)。
 */

/** 表記のゆれを吸収する。Windows は名前の末尾の `.` と空白を無視して同じファイルを開く */
const plain = (path: string): string => path.normalize('NFC').replace(/\\/g, '/').replace(/[. ]+(?=\/|$)/g, '')

function sourceOf(pattern: string): string {
  return pattern.replace(/\*\*\/|\*\*|\*|\?|[.+^${}()|[\]\\]/g, (token) => {
    if (token === '**/') return '(?:.*/)?'
    if (token === '**') return '.*'
    if (token === '*') return '[^/]*'
    return token === '?' ? '[^/]' : `\\${token}`
  })
}

/** 書き方を整える。先頭と末尾の `/`、`フォルダ/**` の `/**` は、あっても無くても同じ意味 */
export const normalizePrivacyPattern = (raw: string): string =>
  raw.trim().normalize('NFC').replace(/\\/g, '/').replace(/^(?:\.?\/)+/, '').replace(/(?:\/\*\*|\/)+$/, '')

/** 当てはまるかを返す関数を作る。空なら何も隠さない */
export function privacyMatcher(patterns: readonly string[]): (path: string) => boolean {
  const rules = patterns.map(normalizePrivacyPattern).filter((item) => item !== '')
    .map((item) => new RegExp(`^${sourceOf(plain(item))}(?:\\.md|/.*)?$`, 'isu'))
  return (path) => { const target = plain(path); return rules.some((rule) => rule.test(target)) }
}

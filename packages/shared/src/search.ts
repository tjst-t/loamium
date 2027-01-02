/**
 * 全文検索のマッチング。**サーバーと UI で同じ規則を使う**ためここに置く
 * (サーバーは検索そのものに、UI は開いた先で一致した箇所を探すのに使う)。
 *
 * 語は空白で区切り、**全部の語を含むノート**を返す (ノート名と本文に分かれていてもよい)。
 * 1 件も無いときだけ、綴りの近いものを探す。
 */

export interface MatchRange { start: number; length: number }

export interface SearchHit {
  /** vault 相対パス */
  path: string
  /** 1 始まりの行番号。ファイル名だけの一致なら 0 */
  line: number
  /** 該当行を抜き出したもの (前後は省略記号) */
  snippet: string
  /** snippet 内でのマッチ開始位置と長さ (UI のハイライト用) */
  match: MatchRange
  /** ほかの語の位置。語が 1 つ、または続けて現れたときは無い */
  also?: MatchRange[]
  /** 一致の弱さ。無ければ打ったとおりの一致。1 = 語が同じ行に離れてある、2 = 語の一部だけ、3 以上 = 綴りが近いだけ */
  rank?: number
  /** 並び順の根拠。title = ファイル名が一致 */
  kind: 'title' | 'body'
}

/** 大小文字・全角半角・濁点の合成のゆれを吸収する */
export function foldForSearch(text: string): string {
  return text.normalize('NFKC').toLowerCase()
}

/** 検索語を空白 (全角も) で語に分ける。重なりは除く */
export function searchWords(query: string): string[] {
  return [...new Set(foldForSearch(query).split(/\s+/).filter((word) => word !== ''))]
}

const SNIPPET_BEFORE = 24
const SNIPPET_AFTER = 56
/** 語が離れていても、ここまでの幅なら 1 つのスニペットに収める */
const SNIPPET_SPAN = 120

/** 該当行から前後を切り詰めたスニペットを作る */
export function makeSnippet(line: string, matchStart: number, matchLength: number): SearchHit['snippet'] {
  const from = Math.max(0, matchStart - SNIPPET_BEFORE)
  const to = Math.min(line.length, matchStart + matchLength + SNIPPET_AFTER)
  return `${from > 0 ? '…' : ''}${line.slice(from, to)}${to < line.length ? '…' : ''}`
}

const graphemes = new Intl.Segmenter('ja', { granularity: 'grapheme' })

/** ゆれを吸収した文字列での位置を、元の文字列の位置に戻す (`ｶﾞ` → `ガ` のように長さが変わる) */
function toOriginal(text: string, ranges: MatchRange[]): MatchRange[] {
  // eslint-disable-next-line no-control-regex
  if (/^[\x00-\x7f]*$/.test(text)) return ranges
  const starts: number[] = []
  const ends: number[] = []
  for (const { segment, index } of graphemes.segment(text)) {
    for (let i = foldForSearch(segment).length; i > 0; i -= 1) {
      starts.push(index)
      ends.push(index + segment.length)
    }
  }
  return ranges.map(({ start, length }) => {
    const from = starts[start] ?? text.length
    return { start: from, length: (ends[start + length - 1] ?? text.length) - from }
  })
}

/** 前から並べ、重なるものは 1 つにする */
function merge(ranges: MatchRange[]): MatchRange[] {
  const out: MatchRange[] = []
  for (const range of [...ranges].sort((a, b) => a.start - b.start)) {
    const last = out.at(-1)
    if (last !== undefined && range.start < last.start + last.length) {
      last.length = Math.max(last.length, range.start + range.length - last.start)
    } else out.push({ ...range })
  }
  return out
}

/** 何文字までの違いを許すか。短い語と数字は、違えば別のものなので許さない */
function tolerance(word: string): number {
  if (word.length < 4 || /^[\d\p{P}\p{S}]+$/u.test(word)) return 0
  return word.length < 8 ? 1 : 2
}

type Found = MatchRange & { errors: number }

/** 綴りの近い箇所を探す。抜け・余分・違い・隣どうしの入れ替わりを 1 と数える。1 文字目は合っていること */
function findLoose(text: string, word: string): Found | null {
  const exact = text.indexOf(word)
  if (exact >= 0) return { start: exact, length: word.length, errors: 0 }
  const max = tolerance(word)
  if (max === 0) return null

  let best: Found | null = null
  const size = word.length
  for (let at = text.indexOf(word.charAt(0)); at >= 0; at = text.indexOf(word.charAt(0), at + 1)) {
    let before: number[] = []
    let previous = Array.from({ length: size + 1 }, (_, i) => i)
    for (let n = 1; n <= size + max && at + n <= text.length; n += 1) {
      const row = [n]
      for (let i = 1; i <= size; i += 1) {
        const same = word[i - 1] === text[at + n - 1]
        let cost = Math.min((previous[i] ?? 0) + 1, (row[i - 1] ?? 0) + 1, (previous[i - 1] ?? 0) + (same ? 0 : 1))
        if (i > 1 && n > 1 && word[i - 1] === text[at + n - 2] && word[i - 2] === text[at + n - 1]) {
          cost = Math.min(cost, (before[i - 2] ?? 0) + 1)
        }
        row.push(cost)
      }
      const errors = row[size] ?? Infinity
      // 空白で終わる所は取らない。同じ近さなら、打った語と長さの近いほうを取る
      if (errors <= max && /\S/.test(text.charAt(at + n - 1)) && (best === null || errors < best.errors
        || (errors === best.errors && at === best.start && Math.abs(n - size) < Math.abs(best.length - size)))) {
        best = { start: at, length: n, errors }
      }
      if (Math.min(...row) > max) break
      before = previous
      previous = row
    }
  }
  return best
}

const findExact = (text: string, word: string): Found | null => {
  const start = text.indexOf(word)
  return start < 0 ? null : { start, length: word.length, errors: 0 }
}

/** 1 行 (またはノート名) の中で、どの語がどこにあったか */
interface LineMatch { text: string; line: number; found: Map<string, Found>; phrase: Found | null }

function toHit(path: string, { text, line, found, phrase }: LineMatch, total: number, loose: boolean): SearchHit {
  const kind = line === 0 ? 'title' : 'body'
  const [first = { start: 0, length: 0 }, ...others] = merge(
    toOriginal(text, phrase !== null ? [phrase] : [...found.values()]))
  const near = others.filter((range) => range.start + range.length - first.start <= SNIPPET_SPAN)
  const last = near.at(-1) ?? first
  const shift = kind === 'title' || first.start <= SNIPPET_BEFORE ? 0 : first.start - SNIPPET_BEFORE - 1
  const move = (range: MatchRange): MatchRange => ({ start: range.start - shift, length: range.length })
  const errors = [...found.values()].reduce((sum, item) => sum + item.errors, 0)
  const rank = loose ? 3 + errors : phrase !== null ? 0 : found.size === total ? 1 : 2
  return {
    path,
    line,
    snippet: kind === 'title' ? text : makeSnippet(text, first.start, last.start + last.length - first.start),
    match: move(first),
    ...(near.length > 0 ? { also: near.map(move) } : {}),
    ...(rank > 0 ? { rank } : {}),
    kind,
  }
}

/**
 * 1 ファイル分の検索。**1 行につき 1 件**返す。索引を持たない素朴な走査。
 *
 * 全部の語がある行 (語の一部がノート名にあるなら、残りの語がある行) をすべて返す。
 * そういう行が無ければ、それぞれの語が最初に出てくる行だけを返す。
 */
export function searchNote(path: string, content: string, query: string, loose = false): SearchHit[] {
  const words = searchWords(query)
  if (words.length === 0) return []
  const phrase = foldForSearch(query.trim())
  const find = loose ? findLoose : findExact

  // ほとんどのノートはここで落ちる。行に分けるのは当たったものだけ
  const name = path.slice(path.lastIndexOf('/') + 1)
  if (!loose) {
    const all = `${foldForSearch(name)}\n${foldForSearch(content)}`
    if (!words.every((word) => all.includes(word))) return []
  }

  const scan = (text: string, line: number): LineMatch => {
    const folded = foldForSearch(text)
    const found = new Map<string, Found>()
    for (const word of words) {
      const at = find(folded, word)
      if (at !== null) found.set(word, at)
    }
    return { text, line, found, phrase: findExact(folded, phrase) }
  }

  const title = scan(name, 0)
  const lines = content.split('\n').map((text, i) => scan(text, i + 1)).filter(({ found }) => found.size > 0)
  const seen = new Set([title, ...lines].flatMap(({ found }) => [...found.keys()]))
  if (seen.size < words.length) return []

  const rest = words.filter((word) => !title.found.has(word))
  const needed = rest.length > 0 ? rest : words
  let picked = lines.filter(({ found }) => needed.every((word) => found.has(word)))
  if (picked.length === 0) {
    picked = lines.filter((line) => rest.some((word) => lines.find(({ found }) => found.has(word)) === line))
  }
  // ファイル名の一致は本文より上に出す (探し物はたいていノート名で覚えている)
  return [...(title.found.size > 0 ? [title] : []), ...picked].map((match) => toHit(path, match, words.length, loose))
}

/** 語が全部あるノート名を先頭に置く。一部だけ・綴りが近いだけの名前は、本文の一致と強さで比べる */
const tier = ({ kind, rank = 0 }: SearchHit): number => kind === 'title' && rank < 2 ? rank - 2 : rank

/** タイトル一致 → 一致の強さ → パス順 → 行順。安定した並びにする */
export function rankHits(hits: SearchHit[]): SearchHit[] {
  return [...hits].sort((a, b) => {
    if (tier(a) !== tier(b)) return tier(a) - tier(b)
    if (a.kind !== b.kind) return a.kind === 'title' ? -1 : 1
    if (a.path !== b.path) return a.path.localeCompare(b.path, 'ja')
    return a.line - b.line
  })
}

/** 並び順。relevance = 一致の強さ、updated = 更新の新しい順、name = ノート名順 */
export const SEARCH_SORTS = ['relevance', 'updated', 'name'] as const
export type SearchSort = typeof SEARCH_SORTS[number]

export const isSearchSort = (value: unknown): value is SearchSort => SEARCH_SORTS.some((sort) => sort === value)

/** ノートごとにまとめて並べ替える。1 つのノートの中の並びは変えない */
export function sortHits(hits: readonly SearchHit[], sort: SearchSort, updated: ReadonlyMap<string, string>): SearchHit[] {
  if (sort === 'relevance') return [...hits]
  const notes = new Map<string, SearchHit[]>()
  for (const hit of hits) notes.set(hit.path, [...notes.get(hit.path) ?? [], hit])
  const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '')
  const byPath = (a: string, b: string): number => a.localeCompare(b, 'ja', { numeric: true })
  return [...notes].sort(([a], [b]) => {
    // ISO 8601 は文字のまま比べられる
    const first = sort === 'name' ? byPath(nameOf(a), nameOf(b)) : (updated.get(b) ?? '').localeCompare(updated.get(a) ?? '', 'en')
    return first !== 0 ? first : byPath(a, b)
  }).flatMap(([, own]) => own)
}

/** ノートをまたいで探して並べる。打ったとおりでは 1 件も無いときだけ、綴りの近いものを探す (`loose`) */
export function searchNotes(
  notes: readonly { path: string; content: string }[], query: string,
): { hits: SearchHit[]; loose: boolean } {
  const run = (loose: boolean): SearchHit[] =>
    rankHits(notes.flatMap(({ path, content }) => searchNote(path, content, query, loose)))
  const exact = run(false)
  if (exact.length > 0 || !searchWords(query).some((word) => tolerance(word) > 0)) return { hits: exact, loose: false }
  const near = run(true)
  return { hits: near, loose: near.length > 0 }
}

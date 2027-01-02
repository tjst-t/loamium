/** @vitest-environment node */
import { describe, it, expect } from 'vitest'
import { foldForSearch, makeSnippet, rankHits, searchNote, searchNotes, type SearchHit } from '../search'

describe('検索のマッチング', () => {
  it('本文の一致を行番号つきで返す', () => {
    const hits = searchNote('a.md', '# 見出し\n\n監査ログの話\n別の行\n', '監査ログ')
    expect(hits).toEqual([{
      path: 'a.md', line: 3, snippet: '監査ログの話',
      match: { start: 0, length: 4 }, kind: 'body',
    }])
  })

  it('ファイル名の一致は kind=title、行番号 0 で返す', () => {
    const hits = searchNote('projects/監査ログ.md', '本文には無い\n', '監査')
    expect(hits).toHaveLength(1)
    expect(hits[0]).toMatchObject({ kind: 'title', line: 0, snippet: '監査ログ.md' })
  })

  it('同じファイルの複数行をすべて返す', () => {
    const hits = searchNote('a.md', 'foo\nbar\nfoo\n', 'foo')
    expect(hits.map((h) => h.line)).toEqual([1, 3])
  })

  it('大文字小文字を区別しない', () => {
    expect(searchNote('a.md', 'Hello World\n', 'hello world')).toHaveLength(1)
    expect(searchNote('a.md', 'hello\n', 'HELLO')).toHaveLength(1)
  })

  it('NFC 正規化を通す (濁点の合成ゆれを吸収する)', () => {
    // "ガ" の合成済み (U+30AC) と分解形 (U+30AB U+3099)
    expect(foldForSearch('ガ')).toBe(foldForSearch('が'.replace('か', 'カ')))
    expect(searchNote('a.md', 'ガラス\n', 'ガラス')).toHaveLength(1)
  })

  it('空のクエリは何も返さない', () => {
    expect(searchNote('a.md', 'なんでもある\n', '   ')).toEqual([])
  })

  it('長い行はスニペットに切り詰め、省略記号を付ける', () => {
    const line = `${'あ'.repeat(60)}目印${'い'.repeat(80)}`
    const hits = searchNote('a.md', `${line}\n`, '目印')
    const snippet = hits[0]?.snippet ?? ''
    expect(snippet.startsWith('…')).toBe(true)
    expect(snippet.endsWith('…')).toBe(true)
    expect(snippet.length).toBeLessThan(line.length)
    // ハイライト位置がスニペット内の「目印」を指している
    const { start, length } = hits[0]?.match ?? { start: 0, length: 0 }
    expect(snippet.slice(start, start + length)).toBe('目印')
  })

  it('短い行はそのまま。ハイライト位置がずれない', () => {
    const hits = searchNote('a.md', '短い行に目印がある\n', '目印')
    const { snippet, match } = hits[0] ?? { snippet: '', match: { start: 0, length: 0 } }
    expect(snippet).toBe('短い行に目印がある')
    expect(snippet.slice(match.start, match.start + match.length)).toBe('目印')
  })

  it('makeSnippet は単体でも同じ規則で切る', () => {
    expect(makeSnippet('abc', 0, 1)).toBe('abc')
  })
})

describe('並び順', () => {
  it('タイトル一致 → パス順 → 行順', () => {
    const ranked = rankHits([
      { path: 'b.md', line: 5, snippet: '', match: { start: 0, length: 1 }, kind: 'body' },
      { path: 'b.md', line: 2, snippet: '', match: { start: 0, length: 1 }, kind: 'body' },
      { path: 'z.md', line: 0, snippet: '', match: { start: 0, length: 1 }, kind: 'title' },
      { path: 'a.md', line: 1, snippet: '', match: { start: 0, length: 1 }, kind: 'body' },
    ])
    expect(ranked.map((h) => `${h.path}:${h.line}`)).toEqual(['z.md:0', 'a.md:1', 'b.md:2', 'b.md:5'])
  })
})

/** 強調される文字。位置のずれはここで分かる */
const marked = (hit: SearchHit | undefined): string[] =>
  hit === undefined ? [] : [hit.match, ...(hit.also ?? [])].map(({ start, length }) => hit.snippet.slice(start, start + length))

describe('複数の語', () => {
  it('空白 (全角も) で区切った語を全部含むノートだけを返し、それぞれを強調する', () => {
    for (const query of ['監査 ログ', 'ログ　監査']) {
      const hits = searchNote('a.md', '監査だけ\n監査とログの話\n', query)
      expect(hits).toHaveLength(1)
      expect(hits[0]).toMatchObject({ line: 2, rank: 1 })
      expect(marked(hits[0])).toEqual(['監査', 'ログ'])
    }
    expect(searchNote('a.md', '監査だけ\n', '監査 ログ')).toEqual([])
  })

  it('語が別々の行にあれば、それぞれ最初の行だけを返す', () => {
    const hits = searchNote('a.md', '監査\n監査\n\nログ\nログ\n', '監査 ログ')
    expect(hits.map((hit) => [hit.line, hit.rank])).toEqual([[1, 2], [4, 2]])
  })

  it('ノート名と本文に分かれていても見つかり、残りの語がある行は全部返す', () => {
    const hits = searchNote('議事録.md', '予算A\nほか\n予算B\n', '議事録 予算')
    expect(hits.map((hit) => [hit.kind, hit.line])).toEqual([['title', 0], ['body', 1], ['body', 3]])
  })

  it('続けて現れる所 → 同じ行 → 離れた行、の順に並ぶ', () => {
    const { hits, loose } = searchNotes([
      { path: 'a.md', content: 'audit\nlog\n' },
      { path: 'b.md', content: 'log of audit\n' },
      { path: 'c.md', content: 'the audit log\n' },
    ], 'audit log')
    expect(hits.map((hit) => hit.path)).toEqual(['c.md', 'b.md', 'a.md', 'a.md'])
    expect(marked(hits[0])).toEqual(['audit log'])
    expect(loose).toBe(false)
  })

  it('語が全部あるノート名は先頭。一部だけのノート名は、本文に全部ある行より後', () => {
    const { hits } = searchNotes([
      { path: '監査メモ.md', content: 'ログを集める\n' },
      { path: '手順.md', content: '監査 ログを見る\n' },
      { path: '監査とログ.md', content: '' },
    ], '監査 ログ')
    expect(hits.map((hit) => `${hit.path}:${String(hit.line)}`)).toEqual(['監査とログ.md:0', '手順.md:1', '監査メモ.md:0', '監査メモ.md:1'])
  })

  it('重なる語の強調は 1 つにまとめ、遠すぎる語はスニペットに入れない', () => {
    expect(marked(searchNote('a.md', '監査ログ\n', '監査ロ 査ログ')[0])).toEqual(['監査ログ'])
    const far = searchNote('a.md', `${'前'.repeat(40)}監査${'間'.repeat(300)}ログ\n`, '監査 ログ')[0]
    expect(marked(far)).toEqual(['監査'])
    const near = searchNote('a.md', `${'前'.repeat(40)}監査${'間'.repeat(80)}ログ\n`, '監査 ログ')[0]
    expect(marked(near)).toEqual(['監査', 'ログ'])
  })
})

describe('全角半角のゆれ', () => {
  it('吸収しても、強調の位置は元の文字に合う', () => {
    expect(marked(searchNote('a.md', 'これはＡＰＩの話\n', 'api')[0])).toEqual(['ＡＰＩ'])
    expect(marked(searchNote('a.md', 'ｶﾞｲﾄﾞとﾛｸﾞの話\n', 'ガイド ログ')[0])).toEqual(['ｶﾞｲﾄﾞ', 'ﾛｸﾞ'])
    expect(marked(searchNote('a.md', '㈱と①のあとの目印\n', '目印')[0])).toEqual(['目印'])
    expect(marked(searchNote('a.md', '\u304b\u3099のあとの目印\n', '目印')[0])).toEqual(['目印'])
  })
})

describe('綴りの近いもの', () => {
  const notes = [
    { path: 'a.md', content: '来週のミーティング\n' },
    { path: 'b.md', content: 'about loamium sync\n' },
    { path: 'c.md', content: '2026 年の cat\n' },
  ]
  const near = (query: string): string[][] => searchNotes(notes, query).hits.map(marked)

  it('1 件も無いときだけ、抜け・余分・違い・入れ替わりを許して探す', () => {
    expect(near('ミーテング')).toEqual([['ミーティング']])
    expect(near('loamuim')).toEqual([['loamium']])
    expect(near('loamiumm')).toEqual([['loamium']])
    expect(near('loamiun sync')).toEqual([['loamium', 'sync']])
    expect(searchNotes(notes, 'ミーテング').loose).toBe(true)
  })

  it('打ったとおりのものがあれば、近いものは混ぜない', () => {
    const result = searchNotes([...notes, { path: 'd.md', content: 'ミーテング\n' }], 'ミーテング')
    expect(result.hits.map((hit) => hit.path)).toEqual(['d.md'])
    expect(result.loose).toBe(false)
  })

  it('短い語と数字は、違えば出さない', () => {
    expect(near('car')).toEqual([])
    expect(near('2027')).toEqual([])
    expect(searchNotes(notes, 'まったく無い語')).toEqual({ hits: [], loose: false })
  })

  it('近い順に並ぶ', () => {
    const { hits } = searchNotes([
      { path: 'a.md', content: 'configurtn\n' },
      { path: 'b.md', content: 'configuration\n' },
    ], 'configuraton')
    expect(hits.map((hit) => hit.path)).toEqual(['b.md', 'a.md'])
  })
})

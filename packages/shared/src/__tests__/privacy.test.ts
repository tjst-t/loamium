import { describe, expect, it } from 'vitest'
import { privacyMatcher } from '../privacy'

const hits = (pattern: string, ...paths: string[]): string[] => paths.filter(privacyMatcher([pattern]))

describe('見せない場所の書き方', () => {
  it('空なら何も隠さない', () => {
    for (const pattern of ['', ' ', '/', '///']) expect(hits(pattern, 'a.md', 'x/y.md')).toEqual([])
    expect(privacyMatcher([])('a.md')).toBe(false)
  })

  it.each(['private', 'private/', '/private', './private', 'private/**', '/private/**', 'private\\'])('フォルダは中身ごと、境目を守って: %s', (pattern) => {
    expect(hits(pattern, 'private', 'private/a.md', 'private/x/図.png', 'private2/a.md', 'privatex.md', 'x/private/a.md'))
      .toEqual(['private', 'private/a.md', 'private/x/図.png'])
  })

  it('ノートは .md を省いても当たる', () => {
    expect(hits('仕事/給与', '仕事/給与.md', '仕事/給与2.md', '給与.md')).toEqual(['仕事/給与.md'])
    expect(hits('仕事/給与.md', '仕事/給与.md')).toEqual(['仕事/給与.md'])
  })

  it('* は / をまたがず、** はまたぐ', () => {
    expect(hits('*.md', 'a.md', 'x/a.md', 'a.txt')).toEqual(['a.md'])
    expect(hits('x/*.md', 'x/a.md', 'x/y/b.md')).toEqual(['x/a.md'])
    expect(hits('**/*.secret.md', 'a.secret.md', 'x/y/b.secret.md', 'a.md')).toEqual(['a.secret.md', 'x/y/b.secret.md'])
    expect(hits('**/日記', '日記.md', 'x/日記/a.md', 'x/絵日記.md')).toEqual(['日記.md', 'x/日記/a.md'])
    expect(hits('a/**/b', 'a/b.md', 'a/x/y/b.md', 'a/bb.md')).toEqual(['a/b.md', 'a/x/y/b.md'])
    expect(hits('note?', 'note1.md', 'note.md', 'note12.md')).toEqual(['note1.md'])
    expect(hits('**', 'a.md', 'x/y.png')).toEqual(['a.md', 'x/y.png'])
  })

  it('記号は文字として読む', () => {
    expect(hits('a.b(1)+[x].md', 'a.b(1)+[x].md', 'aXb(1)+[x].md')).toEqual(['a.b(1)+[x].md'])
  })

  it('大文字小文字・濁点の合成・Windows の末尾の点を吸収する', () => {
    expect(hits('Private', 'PRIVATE/a.md', 'private./a.md', 'private /a.md')).toHaveLength(3)
    expect(hits('ガイド'.normalize('NFD'), 'ガイド/a.md'.normalize('NFC'))).toHaveLength(1)
    expect(hits('ガイド'.normalize('NFC'), 'ガイド/a.md'.normalize('NFD'))).toHaveLength(1)
  })
})

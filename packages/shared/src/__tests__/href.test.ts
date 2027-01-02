import { describe, expect, it } from 'vitest'
import { findBareUrls, resolveHref } from '../href'

const NOTES = ['index.md', '計画.md', '仕事/計画.md', '仕事/メモ 1.md', '仕事/週報/今週.md', '仕事/v1.2 の変更.md']
const from = '仕事/週報/今週.md'
const at = (href: string, source = from): unknown => resolveHref(href, NOTES, source)

describe('resolveHref', () => {
  it('http / https / mailto は外へ', () => {
    for (const url of ['https://example.com/', 'HTTP://example.com', 'mailto:a@example.com']) {
      expect(at(url)).toEqual({ kind: 'external', url })
    }
  })

  it('知らないスキームと // は開かない', () => {
    for (const href of ['javascript:alert(1)', ' JavaScript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'vbscript:x', '//evil.example', '\\\\evil']) {
      expect(at(href), href).toBeNull()
    }
  })

  it('リンク元のフォルダから数える', () => {
    expect(at('../計画.md')).toEqual({ kind: 'note', path: '仕事/計画.md' })
    expect(at('../../計画.md')).toEqual({ kind: 'note', path: '計画.md' })
    expect(at('/計画.md')).toEqual({ kind: 'note', path: '計画.md' })
    expect(at('計画.md', '仕事/メモ 1.md')).toEqual({ kind: 'note', path: '仕事/計画.md' })
  })

  it('エンコード・見出し・拡張子なしでも届く', () => {
    expect(at('../%E3%83%A1%E3%83%A2%201.md#見出し')).toEqual({ kind: 'note', path: '仕事/メモ 1.md' })
    expect(at('../計画')).toEqual({ kind: 'note', path: '仕事/計画.md' })
    expect(at('../v1.2 の変更')).toEqual({ kind: 'note', path: '仕事/v1.2 の変更.md' })
  })

  it('そこに無ければ vault の直下から探す', () => {
    expect(at('仕事/計画.md')).toEqual({ kind: 'note', path: '仕事/計画.md' })
  })

  it('ノート以外とまだ無いノートを分ける', () => {
    expect(at('../assets/資料.pdf')).toEqual({ kind: 'file', path: '仕事/assets/資料.pdf' })
    expect(at('../無い.md')).toEqual({ kind: 'missing', path: '仕事/無い.md' })
    expect(at('100%.md', 'index.md')).toEqual({ kind: 'missing', path: '100%.md' })
  })

  it('vault の外・同じノートの見出し・空は開かない', () => {
    for (const href of ['../../../x.md', '%2e%2e/%2e%2e/%2e%2e/x.md', '#見出し', '', '.', '..', '../', '資料/']) {
      expect(at(href, from), href).toBeNull()
    }
  })
})

describe('findBareUrls', () => {
  const urls = (text: string): string[] => findBareUrls(text).map((hit) => hit.url)

  it('句読点と閉じ括弧を含めない', () => {
    expect(urls('見て https://a.example/x?y=1. (https://b.example/c) https://d.example/e_(f)'))
      .toEqual(['https://a.example/x?y=1', 'https://b.example/c', 'https://d.example/e_(f)'])
  })

  it('URL でないもの・[[…]] の中は拾わない', () => {
    expect(urls('https:// と xhttps://a.example と [[https://a.example]]')).toEqual([])
  })
})

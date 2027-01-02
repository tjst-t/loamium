/** 添付の判定 (task #16)。**ノートと添付の境目**を固定する (二重描画の元になるため) */
import { describe, it, expect } from 'vitest'
import {
  attachmentKind, attachmentName, contentTypeOf, followAttachment, isAttachment, isTextual, parseDelimited, resolveAttachment,
} from '../attachment'

describe('添付かどうか', () => {
  it('拡張子が無いもの・.md はノート', () => {
    expect(isAttachment('ノート')).toBe(false)
    expect(isAttachment('機能ガイド/テーブル')).toBe(false)
    expect(isAttachment('ノート.md')).toBe(false)
    expect(isAttachment('ノート#見出し')).toBe(false)
  })

  it('拡張子があれば添付', () => {
    expect(isAttachment('assets/図.png')).toBe(true)
    expect(isAttachment('資料.PDF')).toBe(true)
  })

  it('種類と Content-Type', () => {
    expect(attachmentKind('a.png')).toBe('image')
    expect(attachmentKind('a.pdf')).toBe('pdf')
    expect(attachmentKind('a.csv')).toBe('csv')
    expect(attachmentKind('a.ts')).toBe('code')
    expect(attachmentKind('a.bin')).toBe('other')
    expect(contentTypeOf('a.png')).toBe('image/png')
    // 分からないものはブラウザに解釈させない
    expect(contentTypeOf('a.bin')).toBe('application/octet-stream')
    expect(isTextual('a.csv')).toBe(true)
    expect(isTextual('a.png')).toBe(false)
  })
})

describe('保存する名前', () => {
  it('危険な文字を落とし、空白は - にする', () => {
    expect(attachmentName('スクリーン ショット.png', [])).toBe('スクリーン-ショット.png')
    // 先頭のドットは落とす (隠しファイルや `..` をそのまま名前にしない)
    expect(attachmentName('../etc/passwd', [])).toBe('-etc-passwd')
  })

  it('ぶつかったら連番 (黙って上書きしない)', () => {
    expect(attachmentName('図.png', ['図.png'])).toBe('図-2.png')
    expect(attachmentName('図.png', ['図.png', '図-2.png'])).toBe('図-3.png')
  })
})

describe('CSV', () => {
  it('引用符つきのセルを 1 つとして読む', () => {
    expect(parseDelimited('a,b\n"1,2",3\n')).toEqual([['a', 'b'], ['1,2', '3']])
    expect(parseDelimited('a\tb\n1\t2', '\t')).toEqual([['a', 'b'], ['1', '2']])
  })
})

describe('画像の大きさ (Obsidian と同じ `|幅`)', () => {
  it('WikiLink の表示名の枠をそのまま使う (独自記法ではない)', async () => {
    const { parseWikiLinks } = await import('../wikilink')
    const [link] = parseWikiLinks('![[assets/図.png|420]]')
    expect(link).toMatchObject({ target: 'assets/図.png', alias: '420', embed: true })
    expect(isAttachment(link?.target ?? '')).toBe(true)
  })

  it('保存の正規化で消えない', async () => {
    const { normalizeForSave } = await import('../markdown/index')
    expect(normalizeForSave('![[assets/図.png|420]]\n')).toBe('![[assets/図.png|420]]\n')
  })
})

describe('埋め込みを消したあと', () => {
  it('Milkdown が置く `<br />` はファイルに残らない', async () => {
    const { normalizeForSave } = await import('../markdown/index')
    expect(normalizeForSave('# 見出し\n\n<br />\n\nあと。\n')).toBe('# 見出し\n\nあと。\n')
    // 本文中の <br /> は残す (書式ではなく内容として書かれたもの)
    expect(normalizeForSave('行1<br />行2\n')).toContain('<br />')
  })
})

describe('添付の解決とリネーム追従 (task #64)', () => {
  const move = (target: string, before: string[], pairs: Record<string, string>): string | null => {
    const moved = new Map(Object.entries(pairs))
    return followAttachment(target, before, before.map((p) => moved.get(p) ?? p).sort(), moved)
  }

  it('パス → ファイル名の順に探し、大小文字と NFC のゆれは最後に吸収する', () => {
    const files = ['a/X.png', 'b/x.png', 'x.png', 'assets/ガ.png']
    expect(resolveAttachment('x.png', files)).toBe('x.png')
    expect(resolveAttachment('./b/x.png', files)).toBe('b/x.png')
    expect(resolveAttachment('X.png', files)).toBe('x.png')
    expect(resolveAttachment('別/x.png', files)).toBe('b/x.png')
    expect(resolveAttachment('assets/ガ.png'.normalize('NFD'), files)).toBe('assets/ガ.png')
    expect(resolveAttachment('無い.png', files)).toBeNull()
  })

  it('フォルダ付きはフォルダ付き、名前だけは名前だけのまま直す', () => {
    expect(move('assets/x.png', ['assets/x.png'], { 'assets/x.png': 'assets/y.png' })).toBe('assets/y.png')
    expect(move('assets/x.png', ['assets/x.png'], { 'assets/x.png': '図/x.png' })).toBe('図/x.png')
    expect(move('x.png', ['assets/x.png'], { 'assets/x.png': 'assets/y.png' })).toBe('y.png')
    expect(move('x.png', ['assets/x.png'], { 'assets/x.png': '図/x.png' })).toBeNull()
  })

  it('同じ名前のものに替わってしまうときは、フォルダ付きにする', () => {
    // 動かした先で後ろに回り、b/x.png が先に選ばれるようになる
    expect(move('x.png', ['a/x.png', 'b/x.png'], { 'a/x.png': 'c/x.png' })).toBe('c/x.png')
    // 動かしていない b/x.png を指していたのに、a/ へ来たものが先に選ばれるようになる
    expect(move('x.png', ['b/x.png', 'c/x.png'], { 'c/x.png': 'a/x.png' })).toBe('b/x.png')
  })

  it('関係ないものと、記法に書けない名前は触らない', () => {
    expect(move('z.png', ['z.png', 'x.png'], { 'x.png': 'y.png' })).toBeNull()
    expect(move('x.png', ['x.png'], { 'x.png': '図#1.png' })).toBeNull()
  })
})

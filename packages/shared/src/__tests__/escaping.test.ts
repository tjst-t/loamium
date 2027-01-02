/** @vitest-environment node */
/**
 * エスケープの取り扱い。**一律で切っても、一律で残してもいけない**領域。
 *
 * - 切りすぎると内容が壊れる (表セルの `\|` を剥がして 2 列の表が 4 列に化けた)
 * - 残しすぎると記法が壊れる (`#tag` が `\#tag` に、`[[link]]` が `\[\[link]]` に化ける)
 *
 * どちらも実際に踏んだので、両方向をテストで固定する。
 */
import { describe, it, expect } from 'vitest'
import { normalizeForSave, roundTrip, parseMarkdown } from '../markdown/index'

const trip = (s: string): string => roundTrip(s).trim()

describe('エスケープを戻すべきもの (記法を壊さない)', () => {
  it.each([
    ['#sample-book の実データノート', '段落先頭のインラインタグ'],
    ['タグは #book と #sf', '行中のタグ'],
    ['[[WikiLink]] を書く', 'WikiLink'],
    ['> [!tip] callout', 'callout'],
    ['詳細は [[読書メモ 失敗の科学]] を参照', '日本語 WikiLink'],
    ['note_edit と {{a_b}}', '単語の中の _'],
  ])('%s は原文のまま (%s)', (src) => {
    expect(trip(src)).toBe(src.trim())
  })
})

describe('エスケープを維持すべきもの (意味を壊さない)', () => {
  it('URL に含まれる \\ は消さない', () => {
    expect(trip('https://例.jp\\[[メモ')).toBe('<https://例.jp\\[[メモ>')
  })

  it('表セル内の \\| は剥がさない (剥がすと列が増える)', () => {
    const src = '| a | b |\n| - | - |\n| x \\| y | z |\n'
    const out = roundTrip(src)
    expect(out).toContain('\\|')
    // 再パースして列数が変わらないこと
    expect(JSON.stringify(parseMarkdown(out))).toContain('tableCell')
    const cells = (JSON.stringify(parseMarkdown(out)).match(/tableCell/g) ?? []).length
    const before = (JSON.stringify(parseMarkdown(src)).match(/tableCell/g) ?? []).length
    expect(cells).toBe(before)
  })

  it('\\# + 空白 は見出しに化けさせない', () => {
    expect(trip('\\# 見出しではない')).toBe('\\# 見出しではない')
    expect(parseMarkdown(trip('\\# 見出しではない')).children[0]?.type).toBe('paragraph')
  })

  it('\\# 単体 は見出しに化けさせない', () => {
    expect(parseMarkdown(trip('\\#')).children[0]?.type).toBe('paragraph')
  })

  it('本物の見出しはそのまま', () => {
    expect(trip('# 見出し')).toBe('# 見出し')
    expect(parseMarkdown('# 見出し').children[0]?.type).toBe('heading')
  })
})

describe('`&` `@` `:` のエスケープ (task #78)', () => {
  it.each(['R&D と AT&T', '**R&D**です', 'root@nas:/srv と user@host', 'https:// で始まる', '| a |\n| - |\n| R&D \\| x |'])('要らないものは付けない: %j', (src) => {
    expect(trip(src)).toBe(src)
  })

  it.each(['a\\&copy;b', '\\&lt;b>', 'C:\\\\\\&b'])('文字参照に化けるものは残す: %j', (src) => {
    expect(trip(src)).toBe(src)
  })

  it.each([
    'http\\://nas/', '_http\\://nas_ と *b*', 'nas*http\\://nas*nas', 'a\\&**copy;**', ')*\\@.com>***',
  ])('外すと別のものに読まれるときは、読み直しても同じ文のまま: %j', (src) => {
    const textOf = (md: string): string => {
      const out: string[] = []
      const walk = (node: unknown): void => {
        const { type, value, children } = node as { type: string; value?: string; children?: unknown[] }
        out.push(value ?? `<${type}>`)
        for (const child of children ?? []) walk(child)
      }
      walk(parseMarkdown(md))
      return out.join('')
    }
    expect(textOf(roundTrip(src))).toBe(textOf(src))
  })
})

describe('打った URL (task #78)', () => {
  // エディタは URL をただの文として持つので、保存の入口には `http\://` の形で届く
  it.each([
    ['http\\://localhost:5290/?path=a_b.md&q=1', '<http://localhost:5290/?path=a_b.md&q=1>'],
    ['見て http\\://nas/ と (https\\://nas/x)', '見て <http://nas/> と (<https://nas/x>)'],
    ['**http\\://nas**', '**<http://nas>**'],
    ['- http\\://nas/', '- <http://nas/>'],
    ['http\\://example.com/', '<http://example.com/>'],
  ])('%j', (src, want) => {
    const once = normalizeForSave(src).trim()
    expect(once).toBe(want)
    expect(normalizeForSave(once).trim()).toBe(want)
  })

  it('コード・リンクの名前・WikiLink の別名の中は変えない', () => {
    for (const src of ['`http://nas/`', '[名前](http://nas/)', '[[メモ|http://nas/]] を見る']) {
      expect(normalizeForSave(src).trim()).toBe(src)
    }
  })
})

describe('日本語の文の中の太字・斜体・取り消し線 (task #96)', () => {
  const typesIn = (md: string): string => JSON.stringify(parseMarkdown(md)).match(/"type":"(strong|emphasis|delete)"/g)?.join() ?? ''

  it.each([
    ['**「大事」**です', 'strong'], ['これは**データベース(DB)**の話', 'strong'], ['**[[ノート]]**です', 'strong'], ['**`code`**です', 'strong'],
    ['これは*大事*です', 'emphasis'], ['これは*「大事」*です', 'emphasis'],
    ['これは~~「大事」~~です', 'delete'], ['これは***両方。***です', 'strong'],
  ])('%s は書いたとおりに残る', (src, type) => {
    expect(typesIn(src)).toContain(type)
    expect(normalizeForSave(src).trim()).toBe(src)
  })

  it('前の版が番号にした文字は、次の保存で読める形に戻る', () => {
    expect(normalizeForSave('これ&#x306F;**「大事」**&#x3067;す').trim()).toBe('これは**「大事」**です')
    expect(normalizeForSave('これ&#x306F;_&#x5927;&#x4E8B;_&#x3067;す').trim()).toBe('これは*大事*です')
  })

  it('空白で区切った斜体は今までどおり _ で書く', () => {
    expect(normalizeForSave('a *b* c').trim()).toBe('a _b_ c')
  })

  it('波線 1 つは取り消し線にしない', () => {
    expect(typesIn('10~20 と 30~40')).toBe('')
  })
})

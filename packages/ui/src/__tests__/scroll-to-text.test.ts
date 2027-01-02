import { describe, it, expect, beforeEach, vi } from 'vitest'
import { scrollToText } from '../scroll-to-text'

const scrolled: (string | null)[] = []
beforeEach(() => {
  scrolled.length = 0
  Element.prototype.animate = vi.fn()
  Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this.textContent) }
})

function rendered(html: string): HTMLElement {
  const root = document.createElement('div')
  root.innerHTML = html
  return root
}

describe('検索結果から開いたときの行き先', () => {
  it('続けて現れる所を、語が散っている所より優先する', () => {
    expect(scrollToText(rendered('<p>ログと監査</p><p>監査 ログ</p>'), { text: '監査 ログ' })).toBe(true)
    expect(scrolled).toEqual(['監査 ログ'])
    expect(Element.prototype.animate).toHaveBeenCalledOnce()
  })

  it('続けて現れなければ、語がいちばん多く揃う段落へ行く (装飾で分かれていてもよい)', () => {
    scrollToText(rendered('<p>監査だけ</p><p><strong>監査</strong>と<em>ログ</em>の話</p>'), { text: '監査 ログ' })
    expect(scrolled).toEqual(['監査とログの話'])
  })

  it('光らせるときに DOM を変えない (変えるとエディタが描き直して消える)', () => {
    const root = rendered('<p>監査</p>')
    scrollToText(root, { text: '監査' })
    expect(root.innerHTML).toBe('<p>監査</p>')
  })

  it('埋め込んだノートの中ではなく、このノートの文へ行く', () => {
    scrollToText(rendered('<p>![[別]]<div class="embed-card"><p>監査 ログ</p></div></p><p>監査</p>'), { text: '監査 ログ' })
    expect(scrolled).toEqual(['監査'])
  })

  it('どの語も無ければ動かない', () => {
    expect(scrollToText(rendered('<p>ほか</p><div class="query-result"><button>監査 ログ</button></div>'), { text: '監査 ログ' })).toBe(false)
    expect(scrollToText(rendered('<p>ほか</p>'), { text: '  ' })).toBe(false)
    expect(scrolled).toEqual([])
  })
})

describe('行番号が分かるときの行き先', () => {
  const go = (html: string, source: string, line: number, text = '監査'): boolean => scrollToText(rendered(html), { text, line }, source)

  it('同じ文が何度出ても、その行の段落へ行く', () => {
    const html = '<p>監査</p><h2>ほか</h2><ul><li><p>監査</p></li><li><p>監査</p></li></ul>'
    const source = '---\ntitle: 監査\n---\n監査\n\n## ほか\n\n- 監査\n- 監査\n'
    const root = rendered(html)
    const hit: Element[] = []
    Element.prototype.scrollIntoView = function (this: Element) { hit.push(this) }
    for (const line of [4, 8, 9]) scrollToText(root, { text: '監査', line }, source)
    expect(hit).toEqual([...root.querySelectorAll('p')])
  })

  it('ファイルに無い塊が画面にあって数が合わなければ、文の近いほうへ行く', () => {
    go('<p>監査の記録</p><div class="chip">監査</div><p>次の監査は来月</p>', '監査の記録\n\n次の**監査**は来月\n', 3)
    expect(scrolled).toEqual(['次の監査は来月'])
  })

  it('表は、その行の語のあるマスへ行く', () => {
    go('<table><tr><th>名前</th><th>監査</th></tr><tr><td>い</td><td>監査</td></tr><tr><td>ろ</td><td>監査 済</td></tr></table>',
      '| 名前 | 監査 |\n| --- | --- |\n| い | 監査 |\n| ろ | 監査 済 |\n', 4)
    expect(scrolled).toEqual(['監査 済'])
  })

  it('描画されない所 (リンクの URL) の一致でも、その段落へ行く', () => {
    go('<p>はじめの文</p><p>詳しくは資料を見る</p>', 'はじめの文\n\n詳しくは[資料](https://example.com/kansa)を見る\n', 3, 'kansa')
    expect(scrolled).toEqual(['詳しくは資料を見る'])
  })

  it('一致した文字を塗る。1 つの塊に何度も出るときは、その行のもの', () => {
    const ranges: Range[] = []
    vi.stubGlobal('Highlight', class { constructor(range: Range) { ranges.push(range) } })
    vi.stubGlobal('CSS', { highlights: new Map() })
    const code = 'ｶﾝｻ 1\nほか\nカンサ 2\nカンサ 3'
    go(`<pre><code>${code}</code></pre>`, `\`\`\`\n${code}\n\`\`\`\n`, 4, 'カンサ')
    go('<p>監査 1<br>次の<strong>監査</strong></p>', '監査 1\n次の**監査**\n', 2)
    vi.unstubAllGlobals()
    expect(ranges.map((range) => [range.toString(), range.startOffset])).toEqual([['カンサ', code.indexOf('カンサ 2')], ['監査', 0]])
    expect(ranges[1]?.startContainer.parentElement?.tagName).toBe('STRONG')
  })
})

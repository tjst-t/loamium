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
    expect(scrollToText(rendered('<p>ログと監査</p><p>監査 ログ</p>'), '監査 ログ')).toBe(true)
    expect(scrolled).toEqual(['監査 ログ'])
    expect(Element.prototype.animate).toHaveBeenCalledOnce()
  })

  it('続けて現れなければ、語がいちばん多く揃う段落へ行く (装飾で分かれていてもよい)', () => {
    scrollToText(rendered('<p>監査だけ</p><p><strong>監査</strong>と<em>ログ</em>の話</p>'), '監査 ログ')
    expect(scrolled).toEqual(['監査とログの話'])
  })

  it('光らせるときに DOM を変えない (変えるとエディタが描き直して消える)', () => {
    const root = rendered('<p>監査</p>')
    scrollToText(root, '監査')
    expect(root.innerHTML).toBe('<p>監査</p>')
  })

  it('埋め込んだノートの中ではなく、このノートの文へ行く', () => {
    scrollToText(rendered('<p>![[別]]<div class="embed-card"><p>監査 ログ</p></div></p><p>監査</p>'), '監査 ログ')
    expect(scrolled).toEqual(['監査'])
  })

  it('どの語も無ければ動かない', () => {
    expect(scrollToText(rendered('<p>ほか</p><div class="query-result"><button>監査 ログ</button></div>'), '監査 ログ')).toBe(false)
    expect(scrollToText(rendered('<p>ほか</p>'), '  ')).toBe(false)
    expect(scrolled).toEqual([])
  })
})

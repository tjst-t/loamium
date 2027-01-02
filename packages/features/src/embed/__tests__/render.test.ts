/** 埋め込みの中身の描画 (task #61) */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { resetEditorEnv, setEditorEnv } from '@loamium/ui/src/editor/editor-env'
import { renderMarkdown } from '../render'

const open = vi.fn()
const create = vi.fn()
const openTag = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  setEditorEnv({ notes: ['index.md', '資料/元.md', '資料/隣.md'], tags: [], currentPath: 'index.md', open, create, openTag })
})
afterEach(() => { resetEditorEnv(); vi.unstubAllGlobals() })

function draw(markdown: string): HTMLElement {
  const box = document.createElement('div')
  box.append(renderMarkdown(markdown, {
    from: '資料/元.md',
    embed: (target) => Object.assign(document.createElement('div'), { className: 'nested', textContent: target }),
  }))
  return box
}
const press = (node: Element | null): void => { node?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) }

describe('埋め込みの中身を Markdown として描く', () => {
  it('見出し・太字・リスト・表・コード', () => {
    const box = draw('# 題\n\n**太字** と _斜体_ と ~~消し~~ と `code`\n\n- 親\n  - 子\n\n3. 三\n\n| a | b |\n| - | -: |\n| x | y |\n\n```ts\nconst a = 1\n```\n')
    expect(box.querySelector('h1')?.textContent).toBe('題')
    expect(box.querySelector('strong')?.textContent).toBe('太字')
    expect(box.querySelector('em')?.textContent).toBe('斜体')
    expect(box.querySelector('del')?.textContent).toBe('消し')
    expect(box.querySelector('ul ul li')?.textContent).toBe('子')
    expect(box.querySelector('ol')?.start).toBe(3)
    expect(box.querySelectorAll('th')).toHaveLength(2)
    expect(box.querySelectorAll('td')[1]?.style.textAlign).toBe('right')
    expect(box.querySelector('pre')?.dataset['language']).toBe('ts')
    expect(box.querySelector('pre')?.textContent).toBe('const a = 1')
    expect(box.querySelector('.tok-keyword')?.textContent).toBe('const')
  })

  it('チェックボックスは見るだけ。状態や期限はピルで出す', () => {
    const box = draw('- [x] 済み\n- [ ] まだ [due:: 2027-01-05]\n')
    const checks = [...box.querySelectorAll('input')]
    expect(checks.map((c) => [c.checked, c.disabled])).toEqual([[true, true], [false, true]])
    expect(box.querySelector('.task-field')?.textContent).toBe('期限 2027-01-05')
  })

  it('callout は 1 行目を題、続きを本文にする', () => {
    const box = draw('> [!tip] **大事** な題\n> 本文\n\n> [!note]\n> 題なし\n\n> ただの引用\n')
    const [tip, note, quote] = [...box.querySelectorAll('blockquote')]
    expect(tip?.className).toBe('callout callout-tip')
    expect(tip?.querySelector('.callout-title')?.textContent).toBe('大事 な題')
    expect(tip?.textContent).toBe('大事 な題本文')
    expect(note?.querySelector('p')?.dataset['untitled']).toBe('メモ')
    expect(note?.textContent).toBe('題なし')
    expect(quote?.className).toBe('')
  })

  it('畳める callout は、埋め込みの中でも開け閉めできる', () => {
    const box = draw('> [!question]- 題\n> 本文\n\n> [!note]- 題だけ\n')
    const [quote, alone] = [...box.querySelectorAll('blockquote')]
    const button = quote?.querySelector('button')
    expect(quote?.className).toBe('callout callout-note')
    expect(quote?.textContent).toBe('題本文')
    expect([quote?.dataset['folded'], button?.getAttribute('aria-expanded')]).toEqual(['true', 'false'])
    button?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    expect([quote?.dataset['folded'], button?.getAttribute('aria-expanded')]).toEqual([undefined, 'true'])
    expect(alone?.querySelector('button')).toBeNull()
  })

  it('リンクの行き先は、書かれているノートから数える', () => {
    const box = draw('[[隣|となり]] と [[無い]] と [相対](隣.md) と #仕事 と ==強調==\n')
    const [near, missing] = [...box.querySelectorAll('.wikilink')]
    expect(near?.textContent).toBe('となり')
    press(near ?? null)
    expect(open).toHaveBeenLastCalledWith('資料/隣.md')
    expect(missing?.className).toContain('is-broken')
    press(missing ?? null)
    expect(create).toHaveBeenLastCalledWith('/資料/無い')
    press(box.querySelector('.md-link'))
    expect(open).toHaveBeenCalledTimes(2)
    press(box.querySelector('.tag-chip'))
    expect(openTag).toHaveBeenLastCalledWith('仕事')
    expect(box.querySelector('.highlight')?.textContent).toBe('強調')
  })

  it('外のリンクは別のタブで開き、知らないスキームは開かない', () => {
    const go = vi.fn()
    vi.stubGlobal('open', go)
    const [web, bad] = [...draw('[外](https://example.com/) [悪](javascript:alert(1))\n').querySelectorAll('a')]
    press(web ?? null)
    expect(go).toHaveBeenCalledWith('https://example.com/', '_blank', 'noopener,noreferrer')
    expect(bad?.hasAttribute('href')).toBe(false)
    press(bad ?? null)
    expect(go).toHaveBeenCalledOnce()
  })

  it('画像は、書かれているノートのフォルダから探す', () => {
    const box = draw('![図](img/a.png) ![外](https://example.com/b.png) ![悪](javascript:x)\n')
    expect([...box.querySelectorAll('img')].map((i) => i.getAttribute('src')))
      .toEqual([`/api/files/${encodeURIComponent('資料')}/img/a.png`, 'https://example.com/b.png'])
    expect(box.textContent).toContain('画像を出せません: 悪')
  })

  it('書かれた HTML は文字のまま。要素にしない', () => {
    const box = draw('<img src=x onerror="alert(1)">\n\n文 <script>alert(1)</script> 終わり\n')
    expect(box.querySelector('img, script')).toBeNull()
    expect(box.textContent).toContain('<script>alert(1)</script>')
  })

  it('コードの中の記法には触らない', () => {
    const box = draw('`[[隣]] #tag`\n\n```\n![[隣]]\n```\n')
    expect(box.querySelector('.wikilink, .tag-chip, .nested')).toBeNull()
  })

  it('入れ子の埋め込みを渡す', () => {
    expect(draw('![[隣#節]]\n').querySelector('.nested')?.textContent).toBe('隣#節')
  })
})

import { describe, it, expect } from 'vitest'
import { insertMarkdown } from '../insert'
import { normalizeForSave } from '../markdown/index'

const DOC = '---\n# 目的\ntags: [a]\n---\n# 題\n\n## 目的\n\n本文。\n\n### 補足\n\n- a\n\n## 次\n\n終わり。\n'

describe('insertMarkdown', () => {
  it('末尾: 段落は離し、リストの続きは同じリストにする', () => {
    expect(insertMarkdown('一。\n', '二。')).toBe('一。\n\n二。\n')
    expect(insertMarkdown('- a\n', '- b\n')).toBe('- a\n- b\n')
    expect(insertMarkdown('- a\n', '  - 子')).toBe('- a\n  - 子\n')
    expect(insertMarkdown('- a\n', '1. b')).toBe('- a\n\n1. b\n')
    expect(insertMarkdown('', '- b')).toBe('- b\n')
  })

  it('先頭: frontmatter の後ろに入る', () => {
    expect(insertMarkdown('---\na: 1\n---\n本文\n', '新しい', { at: 'top' })).toBe('---\na: 1\n---\n新しい\n\n本文\n')
    expect(insertMarkdown('---\na: 1\n---\n', '新しい', { at: 'top' })).toBe('---\na: 1\n---\n新しい\n')
  })

  it('見出し: 下位の見出しも含めた節の末尾に入り、frontmatter のコメントは見出しにしない', () => {
    expect(insertMarkdown(DOC, '- b', { section: '目的' }))
      .toBe(DOC.replace('- a\n', '- a\n- b\n'))
  })

  it('見出し: 最後の節・中身の無い節', () => {
    expect(insertMarkdown(DOC, '追記', { section: '次' })).toBe(`${DOC}\n追記\n`)
    expect(insertMarkdown('## A\n\n## B\n', 'x', { section: 'A' })).toBe('## A\n\nx\n\n## B\n')
  })

  it('見出し: コードの中の # には書き込まない', () => {
    const doc = '```sh\n# 手順\n```\n\n## 手順\n\n1\n'
    expect(insertMarkdown(doc, '2', { section: '手順' })).toBe(`${doc}\n2\n`)
  })

  it('見出し: 大小文字と NFC と ## 付きの指定を吸収する', () => {
    for (const section of ['todo', '## Todo', ' TODO ']) {
      expect(insertMarkdown('## Todo\n', '- x', { section })).toBe('## Todo\n\n- x\n')
    }
    expect(insertMarkdown('## ガ\n', 'x', { section: 'ガ'.normalize('NFD') })).toBe('## ガ\n\nx\n')
  })

  it('見出し: 無ければ末尾に作る', () => {
    expect(insertMarkdown('本文\n', '- x', { section: 'Todo' })).toBe('本文\n\n## Todo\n\n- x\n')
    expect(insertMarkdown('本文\n', '- x', { section: '### Todo' })).toBe('本文\n\n### Todo\n\n- x\n')
  })

  it('正規形のノートに足したものは、保存の正規化で変わらない', () => {
    const doc = normalizeForSave(DOC)
    for (const position of [{}, { at: 'top' as const }, { section: '目的' }, { section: '無い' }]) {
      const out = insertMarkdown(doc, '- b\n- c', position)
      expect(normalizeForSave(out)).toBe(out)
    }
  })
})

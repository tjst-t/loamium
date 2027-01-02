import { describe, expect, it } from 'vitest'
import { convertLists } from '../list'

describe('リストの種類を変える', () => {
  it('入れ子もチェックボックスも保ち、字下げを合わせる', () => {
    const before = '- 一\n  - 子\n\n    続き\n- [ ] 二\n'
    const after = convertLists(before, 'ordered')
    expect(after?.lists).toBe(2)
    expect(after?.content).toMatch(/^1\. 一\n/)
    expect(after?.content).toMatch(/^ {3}1\. 子\n\n {6}続き$/m)
    expect(after?.content).toMatch(/^2\. \[ \] 二$/m)
    expect(convertLists(after?.content ?? '', 'bullet')?.content).toMatch(/^- 一\n[\s\S]*^- \[ \] 二$/m)
  })

  it('コードの中の - はリストと取り違えない', () => {
    const text = '```\n- a\n```\n'
    expect(convertLists(text, 'ordered')).toEqual({ content: text, lists: 0 })
  })

  it('節を渡すと、その見出しの下 (下位の見出しも) だけを変える', () => {
    const text = '---\ntags: [a]\n---\n\n- 前\n\n## 手順\n\n- a\n\n### 細かく\n\n- b\n\n## 後\n\n- c\n'
    const after = convertLists(text, 'ordered', '## 手順')
    expect(after?.lists).toBe(2)
    expect(after?.content).toContain('tags: [a]')
    for (const line of ['- 前', '1. a', '1. b', '- c']) expect(after?.content.split('\n')).toContain(line)
    expect(convertLists(text, 'ordered', '無い')).toBeNull()
  })
})

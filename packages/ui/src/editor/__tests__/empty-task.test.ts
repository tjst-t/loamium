/**
 * 何も書いていないチェックボックス (`- [ ]`)。GFM はこれをただの文字と読むが、テンプレートの
 * 記入欄としてよく使われるので、エディタではチェックボックスとして出し、消さずに書き戻す。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { normalizeForSave } from '@loamium/shared'
import { createMilkdownTransform, type MilkdownTransform } from '../milkdown-transform'

let transform: MilkdownTransform
beforeAll(async () => { transform = await createMilkdownTransform(document.createElement('div')) })
afterAll(async () => { await transform.destroy() })

const checksIn = (markdown: string): unknown[] => {
  const found: unknown[] = []
  transform.parse(markdown).descendants((node) => { if (node.type.name === 'list_item') found.push([node.attrs['checked'] ?? null, node.textContent]) })
  return found
}

describe('空のチェックボックス', () => {
  it('チェックボックスとして読む。文の続く `[ ]` やただの項目は変えない', () => {
    expect(checksIn('- [ ]\n- [x]\n- [ ] a\n- b\n-\n')).toEqual([[false, ''], [true, ''], [false, 'a'], [null, 'b'], [null, '']])
  })

  it.each(['- [ ]\n', '- [x]\n', '# 予定\n\n- [ ]\n- [ ] a\n\n## 次\n', '- [ ]\n  - [ ]\n', '1. [ ]\n', '1. [ ] a\n2. [ ]\n3. b\n', '-\n'])('保存しても変わらない: %j', (markdown) => {
    expect(normalizeForSave(transform.serialize(transform.parse(markdown)))).toBe(markdown)
    expect(normalizeForSave(markdown)).toBe(markdown)
  })
})

import { describe, it, expect } from 'vitest'
import { clipMarkdown, parseMarkdown } from '../index'

describe('長い Markdown を切る', () => {
  it('収まるものはそのまま', () => {
    expect(clipMarkdown('# A\n\n本文', 100)).toEqual({ text: '# A\n\n本文', truncated: false })
  })

  it('段落の切れ目で切る', () => {
    expect(clipMarkdown(`${'あ'.repeat(60)}\n\n${'い'.repeat(60)}`, 100)).toEqual({ text: 'あ'.repeat(60), truncated: true })
  })

  it('1 つの塊が長いときは、リストや表の行の切れ目で切る', () => {
    const { text } = clipMarkdown(Array.from({ length: 50 }, (_, i) => `- 項目 ${String(i)}`).join('\n'), 100)
    expect(text.length).toBeGreaterThan(80)
    expect(text.split('\n').every((line) => /^- 項目 \d+$/.test(line))).toBe(true)
  })

  it('太字やリンクの途中では切らない', () => {
    const lead = 'あ'.repeat(90)
    for (const tail of ['**太字がここから始まって長く続く**', '[名前](https://example.com/long/path)', '![[長い名前のノート#長い見出し]]', '[[長い名前のノート|表示名]]']) {
      expect(clipMarkdown(`${lead}${tail}${'い'.repeat(50)}`, 100).text).toBe(lead)
    }
  })

  it('長い太字が 1 つだけでも空にはしない', () => {
    expect(clipMarkdown(`**${'あ'.repeat(200)}**`, 100).text.length).toBe(100)
  })

  it('絵文字を半分に割らない', () => {
    expect(clipMarkdown(`${'あ'.repeat(99)}😀${'い'.repeat(9)}`, 100).text).toBe('あ'.repeat(99))
  })

  it('長いコードは途中までのコードとして読める', () => {
    const { text } = clipMarkdown(`\`\`\`ts\n${'const a = 1\n'.repeat(50)}\`\`\`\n`, 100)
    expect(parseMarkdown(text).children).toMatchObject([{ type: 'code', lang: 'ts' }])
  })
})

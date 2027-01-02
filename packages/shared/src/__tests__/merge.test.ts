import { describe, expect, it } from 'vitest'
import { commonBase, merge3, mergedText, movedOffset, type MergePart } from '../merge'

const conflicts = (parts: readonly MergePart[]): unknown[] =>
  parts.flatMap((part) => (part.kind === 'conflict' ? [{ mine: part.mine, theirs: part.theirs }] : []))
const merged = (base: string, mine: string, theirs: string): string | null => mergedText(merge3(base, mine, theirs))

describe('merge3', () => {
  it('離れた所の変更は両方残す', () => {
    expect(merged('あ\n\nい\n\nう\n', 'あ1\n\nい\n\nう\n', 'あ\n\nい\n\nう2\n\nえ\n')).toBe('あ1\n\nい\n\nう2\n\nえ\n')
    expect(merged('あ\n\nい\n\nう\n', 'い\n\nう\n', 'あ\n\nい\n\nう\n\nえ\n')).toBe('い\n\nう\n\nえ\n')
  })

  it('チェックリストの隣り合う項目は、別々に直したものとして合わせる', () => {
    expect(merged('- [ ] a\n- [ ] b\n', '- [x] a\n- [ ] b\n', '- [ ] a\n- [x] b\n')).toBe('- [x] a\n- [x] b\n')
  })

  it('同じ変更は 1 回だけ入れる', () => {
    expect(merged('あ\n', 'あ\n\nい\n', 'あ\n\nい\n')).toBe('あ\n\nい\n')
  })

  it('同じ行を別々に変えたら、そこだけをぶつかったことにする', () => {
    const parts = merge3('頭\n\nあ\n\n末\n', '頭1\n\nあA\n\n末\n', '頭\n\nあB\n\n末2\n')
    expect(conflicts(parts)).toEqual([{ mine: ['あA'], theirs: ['あB'] }])
    expect(mergedText(parts)).toBeNull()
    expect(mergedText(parts, ['mine'])).toBe('頭1\n\nあA\n\n末2\n')
    expect(mergedText(parts, ['theirs'])).toBe('頭1\n\nあB\n\n末2\n')
  })

  it('片方が消して片方が直したら、ぶつかったことにする', () => {
    const parts = merge3('あ\n\nい\n', 'い\n', 'あ1\n\nい\n')
    expect(conflicts(parts)).toHaveLength(1)
    expect(mergedText(parts, ['mine'])).toBe('い\n')
    expect(mergedText(parts, ['theirs'])).toBe('あ1\n\nい\n')
  })

  it('同じ所への挿入は、順番を決められないので選んでもらう', () => {
    const parts = merge3('あ\n', 'あ\n\nい\n', 'あ\n\nう\n')
    expect(conflicts(parts)).toEqual([{ mine: ['い'], theirs: ['う'] }])
    // 段落がくっついて 1 つにならない
    expect(mergedText(parts, ['both'])).toBe('あ\n\nい\n\nう\n')
    // リストは間を空けない
    expect(mergedText(merge3('- a\n', '- a\n- b\n', '- a\n- c\n'), ['both'])).toBe('- a\n- b\n- c\n')
  })

  it('元が空でも選べる', () => {
    const parts = merge3('', 'い\n', 'う\n')
    expect(mergedText(parts, ['both'])).toBe('い\n\nう\n')
    expect(merged('', '', 'う\n')).toBe('う\n')
    expect(merged('あ\n', '', 'あ\n')).toBe('')
  })

  it('大きく違う長い文でも、片方だけの変更ならそのまま採る', () => {
    const long = (name: string): string => Array.from({ length: 3000 }, (_, i) => `${name}${String(i)}\n`).join('')
    expect(merged(long('a'), long('b'), long('a'))).toBe(long('b'))
  })

  it('どんな組み合わせでも、選んだ側の文に戻せて、左右を入れ替えても同じ所がぶつかる', () => {
    let seed = 11
    const random = (n: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n }
    const words = ['', 'あ', 'い', 'う', '- a']
    const word = (): string => words[random(words.length)] ?? ''
    const text = (lines: readonly string[]): string => lines.map((line) => `${line}\n`).join('')
    const edit = (lines: readonly string[]): string[] => lines.flatMap((line) => {
      const dice = random(8)
      return dice === 0 ? [] : dice === 1 ? [`${line}*`] : dice === 2 ? [line, word()] : [line]
    })
    let clean = 0
    for (let round = 0; round < 3000; round += 1) {
      const base = Array.from({ length: random(8) }, word)
      const [mine, theirs] = [edit(base), edit(base)]
      const parts = merge3(text(base), text(mine), text(theirs))
      const where = JSON.stringify({ base, mine, theirs })
      expect(merged(text(base), text(mine), text(base)), where).toBe(text(mine))
      expect(merged(text(base), text(base), text(theirs)), where).toBe(text(theirs))
      expect(merged(text(base), text(mine), text(mine)), where).toBe(text(mine))
      const flipped = merge3(text(base), text(theirs), text(mine))
      expect(conflicts(flipped), where).toEqual(conflicts(parts).map((item) => {
        const { mine: a, theirs: b } = item as { mine: unknown; theirs: unknown }
        return { mine: b, theirs: a }
      }))
      const result = mergedText(parts)
      if (result === null) continue
      clean += 1
      expect(mergedText(flipped), where).toBe(result)
      // 書き足した行は、どちらの側のものも残る
      for (const line of [...mine, ...theirs]) if (line.endsWith('*')) expect(result.split('\n'), where).toContain(line)
    }
    expect(clean).toBeGreaterThan(500)
  })
})

describe('movedOffset', () => {
  const at = (before: string, after: string): string => {
    const offset = before.indexOf('|')
    const moved = movedOffset(before.replace('|', ''), after, offset)
    return `${after.slice(0, moved)}|${after.slice(moved)}`
  }
  it('前後に行が足されても、同じ行の同じ桁を指す', () => {
    expect(at('あ\nいう|え\nお\n', '新\nあ\nいうえ\nお\n後\n')).toBe('新\nあ\nいう|え\nお\n後\n')
  })
  it('いた行が変わったら同じ桁、消えたらその場所', () => {
    expect(at('あ\nいう|え\nお\n', 'あ\nい\nお\n')).toBe('あ\nい|\nお\n')
    expect(at('あ\nいう|え\nお\n', 'あ\nお\n')).toBe('あ\n|お\n')
  })
})

describe('commonBase', () => {
  it('元が無い 2 つは、片方にしか無い行がどれも残るように合わさる', () => {
    const [mine, theirs] = ['# 日\n\n- 自分\n\n## 予定\n', '# 日\n\n## 予定\n\n- 相手\n']
    expect(mergedText(merge3(commonBase(mine, theirs), mine, theirs))).toBe('# 日\n\n- 自分\n\n## 予定\n\n- 相手\n')
    expect(commonBase('a\n', 'b\n')).toBe('')
  })
})

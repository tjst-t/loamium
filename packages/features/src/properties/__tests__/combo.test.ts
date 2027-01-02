import { describe, expect, it } from 'vitest'
import { matchChoices } from '../combo'

describe('候補の絞り込み', () => {
  const of = (...values: string[]): { value: string }[] => values.map((value) => ({ value }))
  const names = (typed: string, choices: { value: string; hint?: string }[]): string[] => matchChoices(choices, typed).map(({ value }) => value)

  it('前から一致するものを先に、同じなら元の順で出す', () => {
    expect(names('仕', of('家の仕事', '仕事', '読書', '仕込み'))).toEqual(['仕事', '仕込み', '家の仕事'])
    expect(names('', of('b', 'a'))).toEqual(['b', 'a'])
  })

  it('大文字小文字と濁点の書き方を区別しない', () => {
    expect(names('HYDRA', of('Hydra'))).toEqual(['Hydra'])
    expect(names('か\u3099', of('が'))).toEqual(['が'])
  })

  it('ノートはフォルダの名前でも探せる', () => {
    expect(names('案件', [{ value: 'Hydra', hint: '案件/Hydra.md' }, { value: '日記', hint: '日記.md' }])).toEqual(['Hydra'])
  })
})

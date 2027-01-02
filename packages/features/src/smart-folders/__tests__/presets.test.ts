import { describe, expect, it } from 'vitest'
import { parseQuery } from '@loamium/shared'
import { choiceOf, nameOf, pinTarget, queryOf, reordered, WAYS, type Choice } from '../presets'

const choice = (part: Partial<Choice>): Choice => ({ way: 'recent', count: 10, tag: '仕事', query: 'LIST', pin: '', ...part })

describe('集め方', () => {
  it('どれも読めるクエリになり、開き直しても同じ集め方に見える', () => {
    for (const { way } of WAYS.filter((item) => item.way !== 'pin')) {
      const query = queryOf(choice({ way, count: 7, query: 'LIST WHERE x = 1' })) ?? ''
      expect(() => parseQuery(query), way).not.toThrow()
      expect(choiceOf({ id: 'x', name: 'x', query }).way, way).toBe(way)
    }
    expect(choiceOf({ id: 'x', name: 'x', query: 'LIST SORT file.mtime DESC LIMIT 7' }).count).toBe(7)
    expect(choiceOf({ id: 'x', name: 'x', query: 'LIST FROM #a/b SORT file.mtime DESC' }).tag).toBe('a/b')
  })

  it('少しでも違うクエリは、書き換えずに「自分で書く」で出す', () => {
    for (const query of ['LIST FROM #a', 'LIST SORT file.mtime DESC', 'LIST FROM #a WHERE b SORT file.mtime DESC']) {
      expect(choiceOf({ id: 'x', name: 'x', query })).toMatchObject({ way: 'query', query })
    }
  })

  it('タグは # を付けても付けなくてもよく、空なら作れない', () => {
    expect(queryOf(choice({ way: 'tag', tag: ' #仕事 ' }))).toBe('LIST FROM #仕事 SORT file.mtime DESC')
    expect(nameOf(choice({ way: 'tag', tag: '仕事' }))).toBe('#仕事')
    expect(queryOf(choice({ way: 'tag', tag: '#' }))).toBeNull()
  })

  it('件数が数でなくても、1 件以上にする', () => {
    expect(queryOf(choice({ count: Number.NaN }))).toMatch(/LIMIT 1$/)
    expect(queryOf(choice({ count: -3 }))).toMatch(/LIMIT 1$/)
  })
})

describe('ピン留めする先', () => {
  const notes = ['案件.md', '案件/計画.md']
  it('拡張子や末尾の / を省いても決まり、無いものは null', () => {
    expect(pinTarget('案件/計画', notes, ['案件'])).toBe('案件/計画.md')
    expect(pinTarget('案件/', notes, ['案件'])).toBe('案件')
    expect(pinTarget('案件', notes, ['案件'])).toBe('案件.md')
    expect(pinTarget('無い', notes, ['案件'])).toBeNull()
  })

  it('今あるピンは、開いて保存し直しても同じ先のまま (同じ名前のノートがあっても)', () => {
    for (const pin of ['案件', '案件.md', '案件/計画.md']) {
      expect(pinTarget(choiceOf({ id: 'x', name: 'x', pin }).pin, notes, ['案件'])).toBe(pin)
    }
  })
})

it('並べ替え: 前か後ろへ入り、動かせないときはそのまま', () => {
  const ids = ['a', 'b', 'c']
  expect(reordered(ids, 'a', 'c', true)).toEqual(['b', 'c', 'a'])
  expect(reordered(ids, 'c', 'a', false)).toEqual(['c', 'a', 'b'])
  expect(reordered(ids, 'a', 'a', true)).toEqual(ids)
  expect(reordered(ids, 'a', '無い', true)).toEqual(ids)
})

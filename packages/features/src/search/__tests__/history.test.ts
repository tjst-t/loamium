// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { EMPTY_SEARCH } from '@loamium/ui/src/route'
import { addHistory, clearHistory, labelOf, readHistory } from '../history'

describe('検索の履歴', () => {
  beforeEach(() => { window.localStorage.clear() })

  it('新しいものが前。同じ条件は 1 つにまとめ、並び順は後のものを残す', () => {
    addHistory({ ...EMPTY_SEARCH, q: 'a', tags: ['x', 'y'] })
    addHistory({ ...EMPTY_SEARCH, q: 'b' })
    addHistory({ ...EMPTY_SEARCH, q: 'a ', tags: ['y', 'x'], sort: 'name' })
    expect(readHistory()).toEqual([{ q: 'a', tags: ['y', 'x'], folder: '', sort: 'name' }, { ...EMPTY_SEARCH, q: 'b' }])
    expect(clearHistory()).toEqual([])
    expect(readHistory()).toEqual([])
  })

  it('空の条件は残さず、多すぎるものは古いほうから落とす', () => {
    addHistory({ ...EMPTY_SEARCH, q: '  ' })
    expect(readHistory()).toEqual([])
    for (let i = 0; i < 20; i += 1) addHistory({ ...EMPTY_SEARCH, q: String(i) })
    expect(readHistory().map(({ q }) => q)).toEqual(Array.from({ length: 12 }, (_, i) => String(19 - i)))
  })

  it('壊れた中身でも落ちない', () => {
    window.localStorage.setItem('loamium.search-history', '{')
    expect(readHistory()).toEqual([])
    window.localStorage.setItem('loamium.search-history', '[1,{"q":"a","tags":[1,"t"],"folder":"","sort":"?"},{"q":2}]')
    expect(readHistory()).toEqual([{ q: 'a', tags: ['t'], folder: '', sort: 'relevance' }])
  })

  it('条件を 1 行で表す', () => {
    expect(labelOf({ ...EMPTY_SEARCH, q: '監査', tags: ['仕事'], folder: '資料' })).toBe('監査 #仕事 資料/')
  })
})

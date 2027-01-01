import { describe, expect, it } from 'vitest'
import { CAPABILITIES, parseGrants } from '../capability'

describe('エージェントの権限', () => {
  it('決めていなければ読み取りのみ', () => {
    expect(parseGrants(undefined)).toEqual(['read'])
  })

  it('プリセットの名前を読む', () => {
    expect(parseGrants('notes-rw')).toEqual(['read', 'journal_append', 'note_create', 'note_edit'])
    expect(parseGrants('full')).toEqual(CAPABILITIES.map((item) => item.id))
  })

  it('配列は決まった順に揃え、重複と知らない名前を落とす', () => {
    expect(parseGrants(['note_edit', 'web', 'read', 'read'])).toEqual(['read', 'note_edit'])
    expect(parseGrants([])).toEqual([])
  })

  it('読めない形は広い権限にせず、エラーにする', () => {
    for (const raw of ['all', null, 1, {}, [1]]) expect(parseGrants(raw)).toBeNull()
  })
})

import { describe, expect, it } from 'vitest'
import { CAPABILITIES, parseGrants, PRESETS } from '../capability'

describe('エージェントの権限', () => {
  it('決めていなければ読み取りのみ', () => {
    expect(parseGrants(undefined)).toEqual(['read'])
  })

  it('プリセットの名前を読む', () => {
    expect(parseGrants('notes-rw')).toEqual(['read', 'journal_append', 'note_create', 'note_edit'])
    expect(parseGrants('full')).toEqual(CAPABILITIES.map((item) => item.id).filter((id) => id !== 'web'))
  })

  it('配列は決まった順に揃え、重複と知らない名前を落とす', () => {
    expect(parseGrants(['note_edit', 'まだ無い権限', 'read', 'read'])).toEqual(['read', 'note_edit'])
    expect(parseGrants([])).toEqual([])
  })

  it('Web は、名前で 1 つだけ選んだときにしか付かない (ADR-0017)', () => {
    for (const preset of PRESETS) expect(parseGrants(preset.id)).not.toContain('web')
    expect(parseGrants(undefined)).not.toContain('web')
    expect(parseGrants(['web', 'read'])).toEqual(['read', 'web'])
  })

  it('読めない形は広い権限にせず、エラーにする', () => {
    for (const raw of ['all', null, 1, {}, [1]]) expect(parseGrants(raw)).toBeNull()
  })
})

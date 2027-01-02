import { describe, expect, it } from 'vitest'
import { cronOf, describeCron, nextRun, parseCron, scheduleOf } from '../cron'

const next = (text: string, from: string): string | undefined => {
  const at = nextRun(parseCron(text), new Date(from))
  return at === null ? undefined : `${at.toLocaleDateString('sv')} ${at.toLocaleTimeString('sv', { hour: '2-digit', minute: '2-digit' })}`
}

describe('予定を読む', () => {
  it('次に動く時刻。ちょうどの時刻は「もう動いた」とみなす', () => {
    expect(next('0 7 * * *', '2027-01-02T06:59:59')).toBe('2027-01-02 07:00')
    expect(next('0 7 * * *', '2027-01-02T07:00:00')).toBe('2027-01-03 07:00')
    expect(next('*/15 9-17 * * 1-5', '2027-01-02T10:00:00')).toBe('2027-01-04 09:00')
    expect(next('5/20 * * * *', '2027-01-02T10:26:00')).toBe('2027-01-02 10:45')
    expect(next('0 0 1 1,7 *', '2027-01-02T00:00:00')).toBe('2027-07-01 00:00')
  })

  it('7 も日曜。日と曜日の両方を絞ると、どちらかに当たる日に動く', () => {
    expect(next('0 9 * * 7', '2027-01-02T10:00:00')).toBe('2027-01-03 09:00')
    expect(next('0 9 15 * 1', '2027-01-12T00:00:00')).toBe('2027-01-15 09:00')
    expect(next('0 9 15 * 1', '2027-01-16T00:00:00')).toBe('2027-01-18 09:00')
  })

  it('うるう年まで待つ。来ない日は null', () => {
    expect(next('0 0 29 2 *', '2027-01-02T00:00:00')).toBe('2028-02-29 00:00')
    expect(next('0 0 31 * *', '2027-02-01T00:00:00')).toBe('2027-03-31 00:00')
    expect(next('0 0 30 2 *', '2027-01-02T00:00:00')).toBeUndefined()
  })

  it.each(['', '0 7 * *', '60 * * * *', '* 24 * * *', '* * 0 * *', '* * * 13 *', '* * * * 8', '5-1 * * * *', '*/0 * * * *', 'a * * * *', '1,,2 * * * *', '-1 * * * *'])(
    '読めないものは断る: %s', (text) => { expect(() => parseCron(text)).toThrow() })
})

describe('画面で選べる形', () => {
  it.each([
    ['5 * * * *', '毎時 05 分'], ['0 7 * * *', '毎日 7:00'], ['30 18 * * 1,3', '毎週月・水 18:30'], ['0 9 1 * *', '毎月 1 日 9:00'],
  ])('%s は「%s」で、元に戻る', (text, label) => {
    expect(describeCron(text)).toBe(label)
    expect(cronOf(scheduleOf(text))).toBe(text)
  })

  it('言い表せないものは、変えずに書いたまま出す', () => {
    for (const text of ['*/5 * * * *', '0 7 1 1 *', '0 9 15 * 1', '0 8,20 * * *', 'こわれた']) expect(scheduleOf(text)).toEqual({ kind: 'custom', text })
    expect(describeCron('0 9 * * 1-5')).toBe('毎週月・火・水・木・金 9:00')
  })
})

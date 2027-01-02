import { describe, it, expect } from 'vitest'
import { CommandError, commandValues, invalidParams, isTruthy, parseCommand, planCommand, type Command } from '../command'
import { VaultPathError } from '../vault-path'
import { JournalDateError } from '../journal'

const NOW = new Date(2027, 0, 5, 9, 30)
const parse = (yaml: string): Command => parseCommand('test', yaml)
const plan = (yaml: string, given: Record<string, string> = {}): ReturnType<typeof planCommand> => {
  const command = parse(yaml)
  return planCommand(command, commandValues(command.params, given, NOW), NOW)
}

describe('parseCommand', () => {
  it('名前が無ければ id、type が無ければ 1 行の文字', () => {
    const command = parse('params: [{ name: a }]\nsteps: [{ kind: note-create, target: x, content: "{{a}}" }]')
    expect(command.name).toBe('test')
    expect(command.params).toEqual([{ name: 'a', type: 'string', required: false }])
  })

  it('どこがおかしいかを言う', () => {
    const fails = (yaml: string, message: string | RegExp): void => { expect(() => parse(yaml)).toThrow(message); expect(() => parse(yaml)).toThrow(CommandError) }
    fails('', '中身がありません')
    fails('name: [', /YAML として読めません/)
    fails('name: a', 'steps がありません')
    fails('steps: 3', 'steps は一覧')
    fails('steps: [{ kind: shell, content: x }]', 'steps の 1 番目の kind が違います: shell')
    fails('steps: [{ kind: note-append, content: x }]', 'target がありません')
    fails('steps: [{ kind: journal-append, content: x, position: middle }]', 'position')
    fails('params: [{ name: a, type: select }]\nsteps: [{ kind: journal-append, content: x }]', 'options か optionsQuery')
    fails('params: [{ name: a }, { name: a }]\nsteps: [{ kind: journal-append, content: x }]', '同じ name')
  })

  it('params に書き忘れた名前は必須として足す。when だけで使う名前は足さない', () => {
    const command = parse('steps: [{ kind: journal-append, content: "{{a}} {{date:YYYY}} {{b|なし}}", when: "{{c}}" }]')
    expect(command.params).toEqual([{ name: 'a', type: 'string', required: true }])
  })
})

describe('値', () => {
  const { params } = parse(`
params:
  - { name: due, type: date }
  - { name: day, type: date, required: true }
  - { name: done, type: boolean, default: true, required: true }
  - { name: count, type: number }
  - { name: rank, type: select, options: [高, 低] }
steps: [{ kind: journal-append, content: x }]`)

  it('任意の日付は空のまま、必須の日付は今日。外したチェックは既定値に戻さない', () => {
    expect(commandValues(params, {}, NOW)).toMatchObject({ due: '', day: '2027-01-05', done: 'true' })
    expect(commandValues(params, { done: '' }, NOW)).toMatchObject({ done: '' })
  })

  it('足りない値・数でない値・選択肢に無い値を断る', () => {
    expect(invalidParams(params, { day: '', count: 'abc', rank: '中' }).map((item) => item.name)).toEqual(['day', 'count', 'rank'])
    expect(invalidParams(params, { day: '2027-01-05', count: '3.5', rank: '高' })).toEqual([])
  })

  it('空・false・0 は偽', () => {
    expect(['', ' ', 'false', ' 0 '].map(isTruthy)).toEqual([false, false, false, false])
    expect(['true', '1', 'いいえ'].map(isTruthy)).toEqual([true, true, true])
  })
})

describe('planCommand', () => {
  it('when / when-not で飛ばす。無い名前は偽', () => {
    const yaml = `
params: [{ name: a }]
steps:
  - { kind: journal-append, content: "1", when: "{{a}}" }
  - { kind: journal-append, content: "2", when-not: "{{a}}" }
  - { kind: journal-append, content: "3", when: "{{nothing}}" }`
    expect(plan(yaml, { a: 'x' }).map((item) => item !== null)).toEqual([true, false, false])
    expect(plan(yaml).map((item) => item !== null)).toEqual([false, true, false])
  })

  it('普通の値はパスの 1 区間に収め、ノートの値はパスとして入れる', () => {
    const yaml = `
params: [{ name: title }, { name: note, type: note }]
steps:
  - { kind: note-create, target: "メモ/{{title}}", content: x }
  - { kind: note-append, target: "{{note}}", content: x }`
    expect(plan(yaml, { title: '../a/b', note: 'projects/alpha' })).toMatchObject([
      { target: 'メモ/ab.md' }, { target: 'projects/alpha.md' },
    ])
  })

  it('書き込む先や日付がおかしければ、計画の段階で投げる', () => {
    const noteStep = 'params: [{ name: note, type: note }]\nsteps: [{ kind: note-append, target: "{{note}}", content: x }]'
    for (const note of ['', '../x', 'a/../../x', '.loamium/x']) expect(() => plan(noteStep, { note })).toThrow(VaultPathError)
    expect(() => plan('steps: [{ kind: journal-append, content: x, date: "2027-02-31" }]')).toThrow(JournalDateError)
  })

  it('値だけの欄は、数とチェックの型を保って書く', () => {
    const [step] = plan(`
params: [{ name: n, type: number }, { name: b, type: boolean }, { name: s }]
steps:
  - { kind: prop-set, target: x, set: { n: "{{n}}", b: "{{b}}", s: "{{s}}", t: "{{n}}点", fixed: 3 } }`, { n: '4', b: '', s: '5' })
    expect(step).toMatchObject({ set: { n: 4, b: false, s: '5', t: '4点', fixed: 3 } })
  })

  it('日付の書式と相対の日付を読む', () => {
    expect(plan('steps: [{ kind: journal-append, content: "{{now:HH:mm}}", date: "+1d", section: "メモ" }]'))
      .toEqual([{ kind: 'journal-append', content: '09:30', date: '2027-01-06', section: 'メモ', top: false, open: false }])
  })
})

describe('agent-run', () => {
  const action = (extra: string): unknown => parseCommand('a', `steps: [{ kind: agent-run, prompt: x${extra} }]`).steps[0]?.action

  it('権限を書かなければ読み取りだけ。上限にも既定がある', () => {
    expect(action('')).toEqual({ kind: 'agent-run', prompt: 'x', permissions: ['read'], maxTurns: 20, timeoutSec: 120 })
    expect(action(', permissions: notes-rw, maxTurns: 5, timeoutSec: 600')).toMatchObject({
      permissions: ['read', 'journal_append', 'note_create', 'note_edit'], maxTurns: 5, timeoutSec: 600,
    })
    // 旧版の定義にある、まだ無い権限は捨てる
    expect(action(', permissions: [read, まだ無い権限]')).toMatchObject({ permissions: ['read'] })
  })

  it.each([', permissions: everything', ', maxTurns: 51', ', timeoutSec: 5', ', timeoutSec: 1.5'])('書き間違いは断る:%s', (extra) => {
    expect(() => action(extra)).toThrow(CommandError)
  })
})

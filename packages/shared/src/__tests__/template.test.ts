import { describe, it, expect } from 'vitest'
import {
  fillJournalTemplate, fillTemplate, missingVars, normalizeForSave, parseTemplate, previewTarget, queryOptions,
  resolveTemplate, templateScope,
} from '../index'

const now = new Date(2026, 6, 6, 9, 5, 3)
const scope = (vars: Record<string, string> = {}) => ({ vars, date: now, now })
const resolve = (text: string, vars?: Record<string, string>): string => resolveTemplate(text, scope(vars)).text

describe('{{…}} の解決', () => {
  it('日付は書式のとおりに、前後の日は月をまたいで出る', () => {
    expect(resolve('{{date:YYYY-MM-DD}} {{now:HH:mm:ss}}')).toBe('2026-07-06 09:05:03')
    expect(resolve('{{date:-6d:YYYY-MM-DD}} {{ date:+1d:MM/DD }}')).toBe('2026-06-30 07/07')
  })

  it('値の無い変数は残して名前を返し、代わりがあればそれを使う', () => {
    expect(resolveTemplate('{{a}} {{b|なし}} {{c|なし}}', scope({ c: '' })))
      .toEqual({ text: '{{a}} なし なし', unresolved: ['a'] })
  })

  it('{{date}} は日付ではなく変数', () => {
    expect(resolveTemplate('{{date}}', scope()).unresolved).toEqual(['date'])
  })

  it('値の中の {{…}} は、もう一度は解決しない', () => {
    expect(resolve('{{a}}', { a: '{{b}}', b: 'x' })).toBe('{{b}}')
  })

  it('エディタが保存で付けた \\ があっても読める', () => {
    // `\\_` は 2027-01 より前の版が保存で付けていたもの。その頃のノートも読めること
    const old = '{{a\\_b}}\n\n| a |\n| - |\n| {{x\\|代わり}} |\n'
    for (const text of [old, normalizeForSave(old)]) {
      expect(resolve(text, { a_b: '値' })).toBe('値\n\n| a |\n| - |\n| 代わり |\n')
    }
  })
})

const MINUTES = `---
loamium-template:
  description: 議事録を作る
  target: "議事録/{{date:YYYY}}/{{date:DD}}_{{会議名}}"
  vars:
    - { name: 会議名, type: text, required: true }
    - { name: 参加者, type: tags }
category: "{{会議名}}"
tags: [{{参加者}}]
# 残すコメント
---
# {{会議名}}
`
const make = (content: string, vars: Record<string, string>, name = 'x'): { path: string; content: string } => {
  const template = parseTemplate(name, content)
  return fillTemplate(template, content, templateScope(template, { vars }, now))
}

describe('テンプレートからノートを作る', () => {
  it('設定は残さず、ほかの frontmatter と本文を埋める (引用符の無い {{…}} があっても読める)', () => {
    expect(make(MINUTES, { 会議名: '定例', 参加者: 'a, b' })).toEqual({
      path: '議事録/2026/06_定例.md',
      content: '---\ncategory: "定例"\ntags: [a, b]\n# 残すコメント\n---\n# 定例\n',
    })
  })

  it('設定しか無ければ frontmatter ごと消える', () => {
    expect(make('---\nloamium-template: {}\n---\n本文\n', {}, '日報')).toEqual({ path: '日報.md', content: '本文\n' })
  })

  it('値の引用符で YAML を壊さない', () => {
    const content = '---\na: "{{v}}"\nb: \'{{v}}\'\n---\n{{v}}\n'
    expect(make(content, { v: `"引用" と 's` }).content)
      .toBe(`---\na: "\\"引用\\" と 's"\nb: '"引用" と ''s'\n---\n"引用" と 's\n`)
  })

  it('保存先に入れた値で、別のフォルダや隠しファイルへ出ない', () => {
    expect(make(MINUTES, { 会議名: '../../a/b' }).path).toBe('議事録/2026/06_ab.md')
    const bare = '---\nloamium-template:\n  target: "メモ/{{題|}}"\n---\n'
    expect(make(bare, { 題: '.hidden' }).path).toBe('メモ/hidden.md')
    expect(() => make(bare, { 題: '//' })).toThrow('ファイル名')
    expect(() => make('---\nloamium-template: { target: "../外" }\n---\n', {})).toThrow()
  })

  it('vars に書き忘れた変数は、必須の入力として聞く (代わりがあれば聞かない)', () => {
    const template = parseTemplate('x', '{{題}} {{副題|なし}} {{date:YYYY}}\n')
    expect(template.vars).toEqual([{ name: '題', type: 'text', required: true }])
    expect(missingVars(template, { 題: ' ' })).toEqual(['題'])
  })

  it('設定が壊れていても、ただの雛形として使える', () => {
    expect(make('---\nloamium-template: [\n---\n本文\n', {}, '雛形')).toEqual({ path: '雛形.md', content: '本文\n' })
  })

  it('日付の変数が {{date:…}} の基準になり、既定は今日', () => {
    const template = parseTemplate('x', '---\nloamium-template:\n  target: "{{date:YYYYMMDD}}"\n  vars: [{ name: 日, type: date }]\n---\n')
    const target = (vars: Record<string, string>): string => previewTarget(template, templateScope(template, { vars }, now))
    expect(target({})).toBe('20260706.md')
    expect(target({ 日: '2026-01-02' })).toBe('20260102.md')
    expect(target({ 日: '' })).toBe('20260706.md')
  })

  it('保存先の下見では、まだ空の変数を {{…}} のまま見せる', () => {
    const template = parseTemplate('x', MINUTES)
    expect(previewTarget(template, templateScope(template, {}, now))).toBe('議事録/2026/06_{{会議名}}.md')
  })
})

it('ジャーナルは対象の日で埋め、既定値の無い変数は空にする', () => {
  const content = '---\nloamium-template:\n  vars: [{ name: 気分, default: 普通 }]\n---\n# {{date:YYYY-MM-DD}}\n\n{{気分}}{{知らない}}\n'
  expect(fillJournalTemplate(content, '2026-02-03', now)).toBe('# 2026-02-03\n\n普通\n')
})

describe('動く選択肢', () => {
  const notes = [
    { path: 'projects/alpha/index.md', content: '#project\n' },
    { path: 'beta.md', content: '---\ntitle: 別の題\n---\n#project\n' },
    { path: 'e1.md', content: '---\nproject: alpha\n---\n#epic\n' },
    { path: 'system/templates/p.md', content: '#project\n' },
  ]
  it('ノートの名前を返す。index はフォルダの名前、テンプレート自身は入れない', () => {
    expect(queryOptions('LIST FROM #project', notes, scope())).toEqual(['alpha', 'beta'])
  })
  it('ほかの変数で絞れる。LIST 以外は断る', () => {
    expect(queryOptions('LIST FROM #epic WHERE project = "{{p}}"', notes, scope({ p: 'alpha' }))).toEqual(['e1'])
    expect(() => queryOptions('TASK', notes, scope())).toThrow('LIST')
  })
})

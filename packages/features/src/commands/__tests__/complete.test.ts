/** 補完の約束: 入れたものがそのまま読める YAML になる / 書いてある欄を二重に出さない / 関係ない場所では出さない */
import { describe, expect, it } from 'vitest'
import { CommandError, parseCommand } from '@loamium/shared'
import { candidatesAt, unusedFields, type Found, type Sources } from '../complete'
import { fieldsOf, PARAM_FIELDS, STEP_FIELDS, STEP_KINDS } from '../labels'

const sources: Sources = {
  notes: ['買い物.md', '仕事/C: 計画.md', '仕事/2027.md', 'system/templates/議事録.md', 'system/templates/journal.md'],
  headings: async (target) => (target === null ? ['今日の予定'] : target === '買い物' ? ['野菜', '# 済み'] : []),
}
/** `‸` がカーソル */
const at = (text: string, explicit = false): Promise<Found | null> => candidatesAt(text.replace('‸', ''), text.indexOf('‸'), sources, explicit)
const labels = async (text: string, explicit = false): Promise<string[]> => (await at(text, explicit))?.candidates.map((item) => item.label) ?? []
/** 候補を選んだあとの全文。埋める場所は `x` にする */
async function pick(text: string, label: string): Promise<string> {
  const found = await at(text, true)
  const item = found?.candidates.find((candidate) => candidate.label === label)
  if (found === null || item === undefined) throw new Error(`候補がない: ${label}`)
  const source = text.replace('‸', '')
  const lead = /^ */.exec(source.slice(source.lastIndexOf('\n', found.from - 1) + 1))?.[0] ?? ''
  return source.slice(0, found.from) + item.insert.replaceAll('\n', `\n${lead}`).replaceAll('${}', 'x') + source.slice(text.indexOf('‸'))
}
const HEAD = 'params:\n  - name: memo\n    type: text\n  - { name: note, type: note }\n'

describe('手順', () => {
  it.each(STEP_KINDS)('%s を選ぶと、要る欄まで入って読める定義になる', async (kind) => {
    for (const [lead, more] of [['steps:\n  - ', ''], ['steps:\n- ', ''], ['steps:\n  -   ', ''], ['steps:\n  - when: "1"\n    ', '']] as const) {
      const text = await pick(`${lead}kind: ‸${more}`, kind)
      expect(parseCommand('a', text).steps.map((step) => step.action.kind), text).toEqual([kind])
      expect(unusedFields(text)).toEqual([])
    }
  })

  it('書いてある欄は足さない', async () => {
    const text = await pick('steps:\n  - kind: note-‸\n    target: 買い物\n  - kind: note-create\n    target: a\n    content: b\n', 'note-append')
    expect(text.match(/target/g)).toHaveLength(2)
    expect(parseCommand('a', text).steps).toHaveLength(2)
  })

  it('欄の名前は、その手順に書けるものの残りだけを出す', async () => {
    expect(await labels('steps:\n  - ‸', true)).toEqual(['kind'])
    expect(await labels('steps:\n  - kind: note-append\n    target: a\n    ‸\n    content: b', true)).toEqual(['section', 'position', 'create', 'open', 'when', 'when-not'])
    expect(await labels('steps:\n  - kind: note-append\n    se‸')).toEqual(['section'])
    expect(await labels('steps:\n  - kind: note-append\n    ‸')).toEqual([])
    expect(await labels(`${HEAD}  - name: a\n    ‸`, true)).toEqual(['type', 'label', 'required', 'default', 'options', 'optionsQuery'])
    expect(await labels('name: a\n‸', true)).toEqual(['description', 'params', 'steps'])
    // 値の中の名前は自由に決めるもの
    expect(await labels('steps:\n  - kind: prop-set\n    target: a\n    set:\n      ta‸')).toEqual([])
  })

  it('値の候補', async () => {
    expect(await labels('steps:\n  - kind: note-append\n    position: ‸')).toEqual(['top', 'bottom', 'section'])
    expect(await labels('steps:\n  - kind: template-instantiate\n    template: ‸')).toEqual(['議事録'])
    expect(await labels('steps:\n  - kind: agent-run\n    permissions: ‸')).toEqual(['read-only', 'notes-rw', 'full'])
    expect(await labels('steps:\n  - kind: agent-run\n    permissions: [read, note_‸]')).toEqual(['note_create', 'note_edit', 'note_delete'])
    expect(await labels('params:\n  - name: a\n    type: ‸')).toContain('select')
    expect(await labels('steps:\n  - kind: journal-append\n    section: ‸')).toEqual(['今日の予定'])
    expect(await labels('steps:\n  - kind: note-append\n    target: "買い物"\n    section: 野‸')).toEqual(['野菜'])
    // 打ち終わったものはすすめない
    expect(await labels('steps:\n  - kind: note-append\n    target: 買い物‸')).toEqual([])
  })

  it.each(['target: ‸', 'target: "‸"', "target: '‸'", 'target: "‸'])('書き込む先はどう書き始めても、YAML として同じ値になる (%s)', async (field) => {
    for (const label of ['{{note}}', '仕事/C: 計画', '仕事/2027']) {
      const text = await pick(`${HEAD}steps:\n  - kind: note-append\n    content: a\n    ${field}`, label)
      expect(parseCommand('a', text).steps[0]?.action, text).toMatchObject({ target: label })
    }
  })
})

describe('{{…}}', () => {
  it('聞く値と日付を出し、閉じる括弧を二重にしない', async () => {
    expect(await labels(`${HEAD}steps:\n  - kind: note-create\n    content: "- {{‸"`)).toEqual(['memo', 'note', 'date:YYYY-MM-DD', 'now:HH:mm', 'date:+1d:YYYY-MM-DD'])
    expect(await pick(`${HEAD}steps:\n  - content: "- {{me‸"`, 'memo')).toContain('"- {{memo}}"')
    expect(await pick(`${HEAD}steps:\n  - content: "- {{me‸}}"`, 'memo')).toContain('"- {{memo}}"')
  })

  it('引用符なしで書き始めても、読める形で入れる', async () => {
    const text = await pick(`${HEAD}steps:\n  - kind: note-append\n    content: a\n    target: {{no‸`, 'note')
    expect(parseCommand('a', text).steps[0]?.action).toMatchObject({ target: '{{note}}' })
  })

  it('複数行の文字の中では {{ だけを補う', async () => {
    const block = `${HEAD}steps:\n  - kind: agent-run\n    prompt: |\n      kind: a\n\n      `
    expect(await labels(`${block}{{me‸`)).toEqual(['memo'])
    expect(await labels(`${block}kind: ‸`)).toEqual([])
    expect(await labels(`${block}ki‸`, true)).toEqual([])
    // 抜けたら戻る
    expect(await labels(`${block}a\n    perm‸`)).toEqual(['permissions'])
    expect(await labels('steps:\n  - content: |\n      a\n    ki‸')).toEqual(['kind'])
  })

  it('選択肢のクエリには、上に書いた値だけを出す', async () => {
    expect((await labels('params:\n  - name: a\n  - name: b\n    optionsQuery: "LIST FROM {{‸"\n  - name: c\n')).slice(0, 2)).toEqual(['a', 'date:YYYY-MM-DD'])
  })

  it('コメントの中では出さない', async () => {
    expect(await labels('# {{‸')).toEqual([])
    expect(await labels('steps:\n  # - kind: ‸')).toEqual([])
  })
})

describe('使われない欄', () => {
  it('打ち間違いを、どこのものか付けて出す。正しいものと読めないものには何も言わない', () => {
    expect(unusedFields('nmae: a\nparams:\n  - { name: a, tpye: text }\nsteps:\n  - { kind: prop-set, target: a, open: true }\n  - { kind: nazo, x: 1 }\n'))
      .toEqual(['nmae', 'params の 1 番目の tpye', 'steps の 1 番目の open'])
    expect(unusedFields('a: [')).toEqual([])
  })

  it('すすめる欄は、どれも本当に読まれる', () => {
    for (const kind of STEP_KINDS) for (const name of [...fieldsOf(kind).must, ...fieldsOf(kind).may]) {
      expect(STEP_FIELDS[name], name).toBeDefined()
      if (['open', 'create'].includes(name)) continue // 真偽でないものは、無いのと同じに読む
      const must = Object.fromEntries(fieldsOf(kind).must.map((item) => [item, 'a']))
      const bad = JSON.stringify({ steps: [{ kind, ...must, [name]: [{}] }] })
      expect(() => parseCommand('a', bad), `${kind}.${name}`).toThrow(CommandError)
    }
    expect(Object.keys(PARAM_FIELDS)).toContain('optionsQuery')
  })
})

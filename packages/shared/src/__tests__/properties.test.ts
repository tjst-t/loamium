/**
 * frontmatter プロパティ (task #17)。
 * 一番大事なのは **触っていない行が原文のまま残る**こと (git sync と 3-way merge のため)。
 */
import { describe, it, expect } from 'vitest'
import {
  applyPropertyEdit, countPropertyKeys, inferType, needsDefinition, optionColor, parsePropertyDefs, readProperties,
} from '../properties'

const NOTE = [
  '---',
  '# 下書きのまま置いてある',
  'title: 走り書き',
  'created: 2026-08-23',
  'done: false',
  'count: 3',
  'tags:',
  '  - 仕事',
  '  - 読書',
  '---',
  '',
  '本文はそのまま。',
  '',
].join('\n')

describe('プロパティを読む', () => {
  it('型を当てて順番のまま返す', () => {
    expect(readProperties(NOTE)).toEqual([
      { key: 'title', type: 'text', value: '走り書き' },
      { key: 'created', type: 'date', value: '2026-08-23' },
      { key: 'done', type: 'boolean', value: false },
      { key: 'count', type: 'number', value: 3 },
      { key: 'tags', type: 'tags', value: ['仕事', '読書'] },
    ])
  })

  it('frontmatter が無ければ空', () => {
    expect(readProperties('# 見出し\n')).toEqual([])
  })

  it('入れ子の値は、中身を読める文字にして印を付ける (定義があっても)', () => {
    const content = '---\nconf:\n  target: a\n  vars:\n    - { name: b }\nitems:\n  - { x: 1 }\nlinks:\n  - [[ノート]]\n---\n'
    expect(readProperties(content, { conf: { type: 'list' } })).toEqual([
      { key: 'conf', type: 'text', value: '{"target":"a","vars":[{"name":"b"}]}', nested: true },
      { key: 'items', type: 'text', value: '[{"x":1}]', nested: true },
      { key: 'links', type: 'list', value: ['[[ノート]]'] },
    ])
  })

  it('tags はキー名で決まる (カンマ区切りも受ける)', () => {
    expect(inferType('tags', '仕事, 読書')).toBe('tags')
    expect(readProperties('---\ntags: 仕事, 読書\n---\n本文\n')[0]?.value).toEqual(['仕事', '読書'])
  })
})

describe('プロパティを書く', () => {
  it('触っていない行とコメントを原文のまま残す', () => {
    const next = applyPropertyEdit(NOTE, { key: 'title', value: { type: 'text', value: '清書' } })
    expect(next).toContain('# 下書きのまま置いてある')
    expect(next).toContain('title: 清書')
    expect(next).toContain('  - 読書')
    expect(next.endsWith('\n本文はそのまま。\n')).toBe(true)
  })

  it('キーを消す / 全部消えたら --- ごと消える', () => {
    expect(applyPropertyEdit(NOTE, { key: 'count', remove: true })).not.toContain('count')
    expect(applyPropertyEdit('---\nonly: 1\n---\n本文\n', { key: 'only', remove: true })).toBe('本文\n')
  })

  it('frontmatter が無いノートには作る', () => {
    expect(applyPropertyEdit('本文\n', { key: 'title', value: { type: 'text', value: 'あ' } }))
      .toBe('---\ntitle: あ\n---\n本文\n')
  })

  it('キー名を変えても並びが変わらない', () => {
    const next = applyPropertyEdit(NOTE, { key: 'count', renameTo: 'ページ数' })
    const keys = readProperties(next).map((p) => p.key)
    expect(keys).toEqual(['title', 'created', 'done', 'ページ数', 'tags'])
  })

  it('型どおりに書く (文字列の "3" を数値にできる)', () => {
    const next = applyPropertyEdit('本文\n', { key: 'n', value: { type: 'number', value: '3' } })
    expect(next).toBe('---\nn: 3\n---\n本文\n')
    expect(applyPropertyEdit('本文\n', { key: 'ok', value: { type: 'boolean', value: true } }))
      .toBe('---\nok: true\n---\n本文\n')
    expect(applyPropertyEdit('本文\n', { key: 'tags', value: { type: 'tags', value: ['a', 'b'] } }))
      .toBe('---\ntags:\n  - a\n  - b\n---\n本文\n')
  })
})

describe('vault のキー', () => {
  it('使われている数の多い順に返す', () => {
    expect(countPropertyKeys([{ content: NOTE }, { content: '---\ntitle: b\n---\n' }])).toEqual([
      { key: 'title', type: 'text', count: 2 },
      { key: 'count', type: 'number', count: 1 },
      { key: 'created', type: 'date', count: 1 },
      { key: 'done', type: 'boolean', count: 1 },
      { key: 'tags', type: 'tags', count: 1 },
    ])
  })
})

describe('意味のある種類 (task #60)', () => {
  const only = (yaml: string, defs = {}): unknown => readProperties(`---\n${yaml}\n---\n`, defs)[0]

  it('キー名と値の両方が合うときだけ当てる', () => {
    expect([inferType('rating', 4), inferType('rating', 80), inferType('rating', 4.5)]).toEqual(['star', 'number', 'number'])
    expect([inferType('progress', 40), inferType('進捗', '前半')]).toEqual(['progress', 'text'])
    expect([inferType('status', '進行中'), inferType('status', 1)]).toEqual(['select', 'number'])
    expect([inferType('x', 'https://example.com/a'), inferType('x', 'https は安全')]).toEqual(['url', 'text'])
    expect([inferType('x', '[[企画]]'), inferType('x', '[[企画]] を見る')]).toEqual(['note-link', 'text'])
  })

  it('引用符の無い [[ノート]] もリンクとして読む', () => {
    expect(only('parent: [[企画]]')).toEqual({ key: 'parent', type: 'note-link', value: '[[企画]]' })
    expect(only('rel:\n  - [[企画]]\n  - "[[案]]"')).toEqual({ key: 'rel', type: 'list', value: ['[[企画]]', '[[案]]'] })
  })

  it('定義が勝つ。値が合わないノートでは、その値の種類で見せる', () => {
    const defs = parsePropertyDefs({ 面白さ: { type: 'star' }, when: { type: 'date' }, kind: { type: 'multi-select' } })
    expect(only('面白さ: 3', defs)).toMatchObject({ type: 'star', value: 3 })
    expect(only('面白さ: とても', defs)).toMatchObject({ type: 'text', value: 'とても' })
    expect(only('面白さ: 80', defs)).toMatchObject({ type: 'number', value: 80 })
    expect(only('面白さ:', defs)).toMatchObject({ type: 'star', value: null })
    expect(only('when: 来週', defs)).toMatchObject({ type: 'text' })
    // 1 つだけ書いてあるものは、カンマで割らずにそのまま 1 つと読む
    expect(only('kind: a, b', defs)).toMatchObject({ type: 'multi-select', value: ['a, b'] })
  })

  it('書くのは普通の YAML。範囲を外れた数を丸めない', () => {
    const write = (type: 'star' | 'note-link' | 'select' | 'multi-select', value: string | string[]): string =>
      applyPropertyEdit('', { key: 'k', value: { type, value } })
    expect(write('star', '80')).toContain('k: 80\n')
    expect(write('note-link', '企画')).toContain('k: "[[企画]]"\n')
    expect(write('note-link', '')).toContain('k: ""\n')
    expect(write('select', '進行中')).toContain('k: 進行中\n')
    expect(write('multi-select', ['a'])).toContain('k:\n  - a\n')
  })

  it('値から当たらない種類だけ、定義が要る', () => {
    expect(needsDefinition('k', 'select', '進行中')).toBe(true)
    expect(needsDefinition('status', 'select', '進行中')).toBe(false)
    expect(needsDefinition('k', 'number', '3')).toBe(false)
    expect(needsDefinition('rating', 'number', '3')).toBe(true)
  })

  it('壊れた定義は飛ばし、旧版の書き方 (checkbox) も読む', () => {
    expect(parsePropertyDefs({
      a: { type: 'checkbox' }, b: { type: '謎' }, c: 'select',
      d: { type: 'select', options: ['x', { value: 'y', color: 'red' }, { value: 'z', color: '虹' }, 'x', { color: 'red' }, 2026] },
    })).toEqual({
      a: { type: 'boolean' },
      d: { type: 'select', options: [{ value: 'x' }, { value: 'y', color: 'red' }, { value: 'z' }, { value: '2026' }] },
    })
    expect(parsePropertyDefs(['a'])).toEqual({})
  })

  it('色は決めたものが先。決めていなければ、いつも同じ色', () => {
    expect(optionColor('x', [{ value: 'x', color: 'gray' }])).toBe('gray')
    expect(optionColor('進行中')).toBe(optionColor('進行中', [{ value: '進行中' }]))
  })

  it('キーの一覧に、選べる値と、まだ使っていない定義も入れる', () => {
    const notes = ['進行中', '完了', '完了'].map((status) => ({ content: `---\nstatus: ${status}\n---\n` }))
    expect(countPropertyKeys([{ content: '---\nstatus: "{{状態}}"\n---\n' }])).toEqual([{ key: 'status', type: 'select', count: 1, values: [] }])
    expect(countPropertyKeys(notes)).toEqual([{ key: 'status', type: 'select', count: 3, values: ['完了', '進行中'] }])
    const defs = parsePropertyDefs({ status: { type: 'select', options: ['未着手'] }, 面白さ: { type: 'star' } })
    expect(countPropertyKeys(notes, defs)).toEqual([
      { key: 'status', type: 'select', count: 3, values: ['未着手', '完了', '進行中'] },
      { key: '面白さ', type: 'star', count: 0 },
    ])
  })

  it('constructor のような名前のキーでも壊れない', () => {
    expect(only('constructor: 1')).toEqual({ key: 'constructor', type: 'number', value: 1 })
  })
})

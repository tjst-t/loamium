import { describe, it, expect } from 'vitest'
import { Schema } from '@milkdown/kit/prose/model'
import { EditorState, TextSelection } from '@milkdown/kit/prose/state'
import { replaceDoc } from '../replace-doc'

const schema = new Schema({
  nodes: {
    doc: { content: 'block*' },
    paragraph: { group: 'block', content: 'text*' },
    heading: { group: 'block', content: 'text*', attrs: { id: { default: '' }, level: { default: 1 } } },
    text: {},
  },
})
const docOf = (lines: readonly string[]): ReturnType<typeof schema.node> =>
  schema.node('doc', null, lines.map((line) => (line.startsWith('#')
    ? schema.node('heading', { id: line }, line.length > 1 ? [schema.text(line.slice(1))] : [])
    : schema.node('paragraph', null, line === '' ? [] : [schema.text(line)]))))

/** 見出しの id はプラグインが振り直すので、ここでは見ない */
const shape = (doc: ReturnType<typeof docOf>): string =>
  JSON.stringify(doc.toJSON(), (key, value: unknown) => (key === 'id' ? undefined : value))

describe('replaceDoc', () => {
  it('どんな組み合わせでも、結果は渡した doc と同じになる', () => {
    // 種を固定した擬似乱数。落ちたら同じ並びで再現できる
    let seed = 7
    const random = (n: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n }
    const words = ['', 'あ', 'ああ', 'あいあ', 'い', '#見出し', '#あ']
    const lines = (): string[] => Array.from({ length: random(9) }, () => words[random(words.length)] ?? '')
    for (let round = 0; round < 2000; round += 1) {
      const [from, to] = [lines(), lines()]
      const state = EditorState.create({ doc: docOf(from) })
      const tr = replaceDoc(state, docOf(to))
      const result = tr === null ? state.doc : tr.doc
      expect(shape(result), JSON.stringify({ from, to })).toBe(shape(docOf(to)))
    }
  })

  it('頼めば、カーソルのある空の段落を残す', () => {
    const doc = docOf(['あ', '', 'い'])
    const state = EditorState.create({ doc, selection: TextSelection.create(doc, 4) })
    const tr = replaceDoc(state, docOf(['新', 'あ', 'い2']), true)
    expect(shape(tr?.doc ?? doc)).toBe(shape(docOf(['新', 'あ', '', 'い2'])))
    expect(tr?.selection.$from.parent.content.size).toBe(0)
    expect(replaceDoc(state, docOf(['あ', 'い']), true)).toBeNull()
    expect(shape(replaceDoc(state, docOf(['あ', 'い']))?.doc ?? doc)).toBe(shape(docOf(['あ', 'い'])))
  })

  it('同じなら何もしない。見出しの id の違いは数えない', () => {
    const state = EditorState.create({ doc: docOf(['#見出し', 'あ']) })
    const plain = schema.node('doc', null, [
      schema.node('heading', null, [schema.text('見出し')]), schema.node('paragraph', null, [schema.text('あ')]),
    ])
    expect(replaceDoc(state, plain)).toBeNull()
  })
})

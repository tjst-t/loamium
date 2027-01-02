/**
 * 埋め込み `![[…]]` (task #13)。
 *
 * 大事なのは **本文の文字列が変わらないこと**。カードは decoration なので、
 * 保存される Markdown は `![[…]]` のまま。
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import { Editor, rootCtx, parserCtx, serializerCtx, editorViewCtx } from '@milkdown/kit/core'
import { commonmark } from '@milkdown/kit/preset/commonmark'
import { gfm } from '@milkdown/kit/preset/gfm'
import { TextSelection } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import { normalizeForSave, parseWikiLinks } from '@loamium/shared'
import { applyLoamiumStringifyOptions } from '@loamium/ui/src/editor/markdown-config'
import { setEditorEnv, resetEditorEnv } from '@loamium/ui/src/editor/editor-env'
import { vaultEvents } from '@loamium/ui/src/vault-events'
import { embed, primeEmbed } from '../embed'

let editor: Editor
let view: EditorView
let host: HTMLElement

beforeAll(async () => {
  host = document.createElement('div')
  document.body.appendChild(host)
  setEditorEnv({
    notes: ['メモ.md'], tags: [], currentPath: 'index.md',
    open: () => {}, create: () => {}, openTag: () => {},
  })
  primeEmbed('index.md', 'メモ', { path: 'メモ.md', heading: null, excerpt: '中身です', truncated: false })
  primeEmbed('index.md', 'メモ#目的', { path: 'メモ.md', heading: '目的', excerpt: '目的の中身', truncated: false })
  primeEmbed('index.md', '無いノート', { path: null, heading: null, excerpt: '', truncated: false })
  editor = await Editor.make()
    .config((ctx) => { ctx.set(rootCtx, host); applyLoamiumStringifyOptions(ctx) })
    .use(commonmark).use(gfm).use(embed)
    .create()
  editor.action((ctx) => { view = ctx.get(editorViewCtx) })
})
afterAll(async () => { await editor?.destroy(); host?.remove(); resetEditorEnv() })

function load(markdown: string): void {
  editor.action((ctx) => {
    const doc = ctx.get(parserCtx)(markdown)
    if (!doc) throw new Error('parse failed')
    view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, doc.content))
  })
}

const save = (): string => {
  let out = ''
  editor.action((ctx) => { out = normalizeForSave(ctx.get(serializerCtx)(view.state.doc)) })
  return out
}

interface DecoLike { from: number; to: number; type: { attrs?: Record<string, string>; toDOM?: unknown } }
function decorations(): DecoLike[] {
  const out: DecoLike[] = []
  for (const plugin of view.state.plugins) {
    const set = plugin.props.decorations?.call(plugin, view.state) as { find?: () => DecoLike[] } | undefined
    if (set?.find !== undefined) out.push(...set.find())
  }
  return out
}

const cards = (): HTMLElement[] => [...host.querySelectorAll<HTMLElement>('.embed-card')]

describe('解析 (shared)', () => {
  it('`![[…]]` は埋め込みとして拾う', () => {
    const [link] = parseWikiLinks('![[メモ]]')
    expect(link).toMatchObject({ embed: true, target: 'メモ', raw: '![[メモ]]' })
  })

  it('`[[…]]` は埋め込みではない', () => {
    expect(parseWikiLinks('[[メモ]]')[0]?.embed).toBe(false)
  })
})

describe('表示', () => {
  it('中身のカードが出る', () => {
    load('![[メモ]]\n')
    expect(cards()).toHaveLength(1)
    expect(cards()[0]?.textContent).toContain('中身です')
  })

  it('見出しを指すとその節が出る', () => {
    load('![[メモ#目的]]\n')
    expect(cards()[0]?.textContent).toContain('目的の中身')
  })

  it('無いノートは壊れリンクとして出す', () => {
    load('![[無いノート]]\n')
    expect(cards()[0]?.className).toContain('is-broken')
  })

  it('記法は普段隠し、カーソルが中に入ったら出す', () => {
    load('![[メモ]]\n')
    const hidden = (): number => decorations().filter((d) => d.type.attrs?.['class'] === 'embed-syntax').length
    expect(hidden()).toBe(1)
    view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(3))))
    expect(hidden()).toBe(0)
  })

  it('コードの中は埋め込みにしない', () => {
    load('```\n![[メモ]]\n```\n')
    expect(cards()).toHaveLength(0)
  })
})

describe('入れ子', () => {
  const prime = (from: string, target: string, path: string, excerpt: string, heading: string | null = null): void => {
    primeEmbed(from, target, { path, heading, excerpt, truncated: false })
  }

  it('中の埋め込みも開き、行って戻ったら止める', () => {
    prime('index.md', 'A', 'A.md', '# Aの題\n\n![[B]]')
    prime('A.md', 'B', 'B.md', '**Bの中身**\n\n![[A]]')
    prime('B.md', 'A', 'A.md', '# Aの題\n\n![[B]]')
    load('![[A]]\n')
    expect(cards()).toHaveLength(3)
    expect(cards()[1]?.querySelector('strong')?.textContent).toBe('Bの中身')
    expect(cards()[2]?.textContent).toBe('埋め込みが一周しています: index → A → B → A')
  })

  it('自分自身の丸ごとは止め、別の節は出す', () => {
    prime('index.md', 'index', 'index.md', '![[index]]')
    prime('index.md', 'index#節', 'index.md', '節の中身', '節')
    load('![[index]]\n\n![[index#節]]\n')
    expect(cards()[0]?.className).toContain('is-broken')
    expect(cards()[1]?.textContent).toContain('節の中身')
  })

  it('深すぎるもの・多すぎるものは止める', () => {
    for (let i = 0; i < 9; i += 1) prime(i === 0 ? 'index.md' : `d${String(i)}.md`, `d${String(i + 1)}`, `d${String(i + 1)}.md`, `![[d${String(i + 2)}]]`)
    load('![[d1]]\n')
    expect(cards()).toHaveLength(5)
    expect(cards()[4]?.textContent).toContain('深すぎます')

    const many = (to: string): string => Array.from({ length: 12 }, () => `![[${to}]]`).join('\n\n')
    prime('index.md', 'x1', 'x1.md', many('x2'))
    prime('x1.md', 'x2', 'x2.md', many('x3'))
    prime('x2.md', 'x3', 'x3.md', '末端')
    load('![[x1]]\n')
    expect(cards().filter((card) => !card.classList.contains('is-broken'))).toHaveLength(40)
  })

  it('長いものには続きの入口を出し、見出しが無いときはそう言う', () => {
    primeEmbed('index.md', '長い', { path: '長い.md', heading: null, excerpt: '途中', truncated: true })
    primeEmbed('index.md', 'メモ#無い節', { path: 'メモ.md', heading: '無い節', excerpt: '', truncated: false, headingMissing: true })
    load('![[長い]]\n\n![[メモ#無い節]]\n')
    expect(cards()[0]?.querySelector('.embed-more')).not.toBeNull()
    expect(cards()[1]?.textContent).toContain('見出しが見つかりません')
  })
})

describe('取ってくる', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('届いたら入れ替わる。元のノートが変わったら、中の入れ子も描き直す', async () => {
    let inner = '前'
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const target = new URL(url, 'http://x').searchParams.get('target')
      return Promise.resolve(Response.json(target === '外側'
        ? { path: '外側.md', heading: null, excerpt: '![[内側]]', truncated: false }
        : { path: '内側.md', heading: null, excerpt: inner, truncated: false }))
    }))
    load('![[外側]]\n')
    expect(cards()[0]?.textContent).toBe('読み込んでいます…')
    await vi.waitFor(() => { expect(cards()[1]?.textContent).toContain('前') })

    inner = '後'
    vaultEvents.touch('内側.md')
    await vi.waitFor(() => { expect(cards()[1]?.textContent).toContain('後') })
  })

  it('取れなければそう出し、次の機会に取り直す', async () => {
    let up = false
    vi.stubGlobal('fetch', vi.fn(async () => (up
      ? Promise.resolve(Response.json({ path: '不通.md', heading: null, excerpt: '届いた', truncated: false }))
      : Promise.reject(new Error('down')))))
    load('![[不通]]\n')
    await vi.waitFor(() => { expect(cards()[0]?.textContent).toContain('読み込めませんでした') })
    up = true
    vaultEvents.touch(null)
    await vi.waitFor(() => { expect(cards()[0]?.textContent).toContain('届いた') })
  })
})

describe('保存', () => {
  it('本文は `![[…]]` のまま動かない', () => {
    const body = '参照: ![[メモ#目的]] です\n'
    load(body)
    expect(save()).toBe(body)
  })
})

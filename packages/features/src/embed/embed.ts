import { $prose } from '@milkdown/kit/utils'
import { Plugin, PluginKey, type EditorState } from '@milkdown/kit/prose/state'
import { Decoration, DecorationSet, type EditorView } from '@milkdown/kit/prose/view'
import { isAttachment, parseWikiLinks } from '@loamium/shared'
import { apiJson } from '@loamium/ui/src/api'
import { vaultEvents } from '@loamium/ui/src/vault-events'
import { getEditorEnv } from '@loamium/ui/src/editor/editor-env'
import { embedApi, type EmbedResult } from './contract'
import { renderMarkdown } from './render'

/**
 * 埋め込み `![[ノート#見出し]]` の表示 (task #13)。
 *
 * **スキーマは触らない。** 本文では `![[…]]` はテキストのまま置き、その下に中身のカードを
 * widget decoration で差し込む。編集しているのは常に `![[…]]` という文字列なので、
 * serializer にも round-trip にも影響しない。
 *
 * 中身は**読むためのもの**なので編集できない (直したいなら元のノートを開く)。
 */
interface Found {
  from: number
  to: number
  target: string
}

function embedsIn(state: EditorState): Found[] {
  const out: Found[] = []
  state.doc.descendants((node, pos, parent) => {
    if (!node.isText || node.text === null || node.text === undefined) return true
    if (parent?.type.spec.code === true) return false
    // ⚠️ インラインコードの中は「書き方の説明」。ここを拾うと、ガイドに書いた
    //    `![[assets/図.png]]` の例までプレビューされる (実機で二重に出た)
    if (node.marks.some((mark) => mark.type.spec.code === true || mark.type.name === 'inlineCode')) return true
    for (const link of parseWikiLinks(node.text)) {
      // 添付 (画像・PDF など) は files 機能が描く。ここで触ると二重になる
      if (!link.embed || isAttachment(link.target)) continue
      const target = link.heading === null || link.heading === ''
        ? link.target
        : `${link.target}#${link.heading}`
      out.push({ from: pos + link.start, to: pos + link.end, target })
    }
    return true
  })
  return out
}

/** 取ってきた中身。キーは「どのノートから見た target か」 */
const cache = new Map<string, EmbedResult>()
const loading = new Map<string, Promise<EmbedResult | null>>()

const cacheKey = (from: string, target: string): string => `${from}\n${target}`

/** 取れなければ null */
function load(from: string, target: string): Promise<EmbedResult | null> {
  const key = cacheKey(from, target)
  const job = loading.get(key) ?? apiJson<EmbedResult>(embedApi.resolve(target, from))
    .then((result) => { cache.set(key, result); return result })
    .catch(() => null)
    .finally(() => { loading.delete(key) })
  loading.set(key, job)
  return job
}

/** 埋め込みの深さの上限 (開いているノートを 1 と数える)。旧版と同じ */
const MAX_DEPTH = 5
/** 1 つの埋め込みの中で開く数の上限。並べた埋め込みが入れ子になると、掛け算で増える */
const MAX_CARDS = 40

interface Step { path: string; heading: string | null }

/** 本文にある埋め込み 1 つを描く間に共有するもの */
interface Run {
  left: number
  /** 使った中身。変わったら描き直す */
  used: Map<string, { from: string; target: string }>
}

/** 本文にあるカード。中の入れ子が変わったときも、ここから描き直す */
interface RootCard { el: HTMLElement; run: Run; fill: () => void }
const roots = new Set<RootCard>()

function rootCard(target: string): HTMLElement {
  const { currentPath } = getEditorEnv()
  const el = emptyCard()
  const root: RootCard = {
    el,
    run: { left: MAX_CARDS, used: new Map() },
    fill: () => {
      root.run = { left: MAX_CARDS, used: new Map() }
      fillCard(el, target, currentPath, [{ path: currentPath, heading: null }], root.run)
    },
  }
  root.fill()
  roots.add(root)
  return el
}

/** エディタの外で、ノート 1 つを読むだけの形で描く (検索のプレビュー)。`markdown` は frontmatter を除いた本文 */
export function readOnlyNote(path: string, markdown: string): HTMLElement {
  const el = document.createElement('div')
  el.className = 'embed-body'
  const root: RootCard = {
    el,
    run: { left: MAX_CARDS, used: new Map() },
    fill: () => {
      root.run = { left: MAX_CARDS, used: new Map() }
      el.replaceChildren(renderMarkdown(markdown, {
        from: path,
        embed: (target) => {
          const card = emptyCard()
          fillCard(card, target, path, [{ path, heading: null }], root.run)
          return card
        },
      }))
    },
  }
  root.fill()
  // 憶えている中身が古いかもしれない
  void refreshEmbeds(() => [root])
  return el
}

/** この画面に出ているカード。外れたものは忘れる */
function rootsIn(view: EditorView): RootCard[] {
  for (const root of roots) if (!root.el.isConnected) roots.delete(root)
  return [...roots].filter((root) => view.dom.contains(root.el))
}

/** 埋め込み元が変わったかもしれない。届くまでいまの中身を出しておく */
async function refreshEmbeds(shown: () => readonly RootCard[]): Promise<void> {
  const used = new Map(shown().flatMap((root) => [...root.run.used]))
  const changed = new Set<string>()
  await Promise.all([...used].map(async ([key, { from, target }]) => {
    const before = JSON.stringify(cache.get(key))
    const after = await load(from, target)
    // 取り直せないだけなら、前の中身を出し続ける
    if (after !== null && JSON.stringify(after) !== before) changed.add(key)
  }))
  if (changed.size === 0) return
  for (const root of shown()) if ([...root.run.used.keys()].some((key) => changed.has(key))) root.fill()
}

function emptyCard(): HTMLElement {
  const card = document.createElement('div')
  card.className = 'embed-card'
  card.contentEditable = 'false'
  return card
}

function notice(card: HTMLElement, state: 'is-loading' | 'is-broken', text: string): void {
  card.className = `embed-card ${state}`
  card.textContent = text
}

const titleOf = (path: string): string => path.replace(/^.*\//, '').replace(/\.md$/i, '')
const labelOf = ({ path, heading }: Step): string => (heading === null ? titleOf(path) : `${titleOf(path)} › ${heading}`)

function fillCard(card: HTMLElement, target: string, from: string, chain: readonly Step[], run: Run): void {
  const key = cacheKey(from, target)
  run.used.set(key, { from, target })
  const found = cache.get(key)
  if (found === undefined) {
    notice(card, 'is-loading', '読み込んでいます…')
    void load(from, target).then((result) => {
      if (result === null) notice(card, 'is-broken', `${target} — 読み込めませんでした`)
      else fillCard(card, target, from, chain, run)
    })
    return
  }
  if (found.path === null) { notice(card, 'is-broken', `${target} — まだ無いノート`); return }

  const { path } = found
  const step: Step = { path, heading: found.heading === '' ? null : found.heading }
  const route = [...chain, step].map(labelOf).join(' → ')
  // 同じノートの別の節は、埋め込んでも終わりがある
  if (chain.some((seen) => seen.path === path && (step.heading === null || seen.heading === step.heading))) {
    notice(card, 'is-broken', `埋め込みが一周しています: ${route}`)
    return
  }
  if (chain.length >= MAX_DEPTH) { notice(card, 'is-broken', `埋め込みが深すぎます: ${route}`); return }
  if (found.headingMissing === true) { notice(card, 'is-broken', `${labelOf(step)} — 見出しが見つかりません`); return }
  if (run.left <= 0) { notice(card, 'is-broken', `${labelOf(step)} — 埋め込みが多すぎるため、ここでは開きません`); return }
  run.left -= 1

  const open = (event: Event): void => {
    event.preventDefault()
    event.stopPropagation()
    getEditorEnv().open(path)
  }
  const head = document.createElement('button')
  head.type = 'button'
  head.className = 'embed-head'
  head.title = path
  head.textContent = labelOf(step)
  head.addEventListener('mousedown', open)

  const body = document.createElement('div')
  body.className = 'embed-body'
  if (found.excerpt === '') body.textContent = '(空のノート)'
  else {
    body.append(renderMarkdown(found.excerpt, {
      from: path,
      embed: (nested) => {
        const inner = emptyCard()
        fillCard(inner, nested, path, [...chain, step], run)
        return inner
      },
    }))
  }

  card.className = 'embed-card'
  card.replaceChildren(head, body)
  if (!found.truncated) return
  const more = document.createElement('button')
  more.type = 'button'
  more.className = 'embed-more'
  more.textContent = '続きは元のノートで'
  more.addEventListener('mousedown', open)
  card.append(more)
}

const embedPlugin = new Plugin({
  key: new PluginKey('loamium-embed'),
  view(view) {
    // 別のノートを直して戻ってきたときのために、開いた時点でも確かめる
    const shown = (): RootCard[] => rootsIn(view)
    void refreshEmbeds(shown)
    let { notes } = getEditorEnv()
    return {
      update() {
        // ノートが増減すると、中の `[[リンク]]` の行き先 (と、無いことの赤い印) が変わる
        const next = getEditorEnv().notes
        if (next === notes) return
        const same = next.length === notes.length && next.every((path, index) => path === notes[index])
        notes = next
        if (!same) for (const root of rootsIn(view)) root.fill()
      },
      destroy: vaultEvents.subscribe(() => { void refreshEmbeds(shown) }),
    }
  },
  props: {
    decorations(state) {
      const { from: selFrom, to: selTo } = state.selection
      const decorations: Decoration[] = []
      for (const found of embedsIn(state)) {
        decorations.push(Decoration.inline(found.from, found.to, {
          class: 'embed-source',
          'data-target': found.target,
        }))
        // 段落が埋め込みだけなら、隠れたテキストのぶんの空行を詰める
        const $pos = state.doc.resolve(found.from)
        const parent = $pos.parent
        if (parent.textContent.trim() === state.doc.textBetween(found.from, found.to)) {
          decorations.push(Decoration.node($pos.before(), $pos.after(), { class: 'is-embed-only' }))
        }
        // カードは**常に**出す。埋め込みだけの行にカーソルが来ただけで中身が消えると、
        // 「ノートの先頭に埋め込みを置く」よくある書き方で何も見えなくなる
        // 中身はカードが自分で入れ替えるので、key は「どこから見た何か」だけでよい
        decorations.push(Decoration.widget(found.to, () => rootCard(found.target), {
          side: 1,
          key: `embed-${cacheKey(getEditorEnv().currentPath, found.target)}`,
          ignoreSelection: true,
        }))
        // 記法そのものは、カーソルが**中に入っている**ときだけ見せる
        if (selFrom > found.from && selTo < found.to) continue
        decorations.push(Decoration.inline(found.from, found.to, { class: 'embed-syntax' }))
      }
      return DecorationSet.create(state.doc, decorations)
    },
  },
})

/** テスト用: 取得済みの中身を差し込む */
export function primeEmbed(currentPath: string, target: string, result: EmbedResult): void {
  cache.set(cacheKey(currentPath, target), result)
}

export const embed = [$prose(() => embedPlugin)]

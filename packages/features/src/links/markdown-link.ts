import { $inputRule, $prose } from '@milkdown/kit/utils'
import { InputRule } from '@milkdown/kit/prose/inputrules'
import { NodeSelection, Plugin, PluginKey, type EditorState } from '@milkdown/kit/prose/state'
import { Decoration, DecorationSet, type EditorView } from '@milkdown/kit/prose/view'
import { findBareUrls, isExternalHref, resolveHref } from '@loamium/shared'
import { getEditorEnv } from '@loamium/ui/src/editor/editor-env'

/**
 * 標準 Markdown のリンク `[名前](行き先)` と、本文に書いた URL を開く (task #57)。
 * 開き方は `[[リンク]]` と同じで、クリックで開く。
 */

interface Link { from: number; to: number; href: string }

const isCode = (name: string): boolean => name === 'inlineCode'

function linksInDoc(state: EditorState): Link[] {
  const out: Link[] = []
  state.doc.descendants((node, pos, parent) => {
    if (!node.isInline) return node.type.spec.code !== true
    if (parent?.type.spec.code === true) return false
    const mark = node.marks.find((m) => m.type.name === 'link')
    if (mark !== undefined) {
      out.push({ from: pos, to: pos + node.nodeSize, href: String(mark.attrs['href']) })
    } else if (node.text !== undefined && !node.marks.some((m) => isCode(m.type.name))) {
      // 打ったばかりの URL。保存して開き直すとリンクになるので、先に同じように見せる
      for (const hit of findBareUrls(node.text)) out.push({ from: pos + hit.start, to: pos + hit.end, href: hit.url })
    }
    return true
  })
  return out
}

/** 行き先は見えないので、重ねたときに出す */
export function describeLink(href: string, from = getEditorEnv().currentPath): { title: string; broken: boolean } {
  const env = getEditorEnv()
  const target = resolveHref(href, env.notes, from)
  if (target === null) return { title: `${href} — ここからは開けないリンク`, broken: false }
  switch (target.kind) {
    case 'external': return { title: target.url, broken: false }
    case 'missing': return { title: `${target.path} — まだ無いノート (クリックで作成)`, broken: true }
    default: return { title: target.path, broken: false }
  }
}

export function followLink(href: string, from = getEditorEnv().currentPath): void {
  const env = getEditorEnv()
  const target = resolveHref(href, env.notes, from)
  if (target === null) return
  switch (target.kind) {
    case 'external': window.open(target.url, '_blank', 'noopener,noreferrer'); return
    // 先頭の `/` は「vault の直下から」。付けないとリンク元のフォルダに作られる
    case 'missing': env.create(`/${target.path}`); return
    default: env.open(target.path)
  }
}

/** 部品 (添付・クエリ結果など) が自分で持っているリンクは、その部品に任せる */
function linkAt(view: EditorView, event: MouseEvent): HTMLElement | null {
  const el = event.target instanceof Element ? event.target.closest<HTMLElement>('.md-link, a') : null
  if (el === null || !view.dom.contains(el)) return null
  const island = el.closest('[contenteditable="false"]')
  return island === null || island === view.dom ? el : null
}

const markdownLinkPlugin = new Plugin({
  key: new PluginKey('loamium-markdown-link'),
  props: {
    decorations(state) {
      return DecorationSet.create(state.doc, linksInDoc(state).map((link) => {
        const { title, broken } = describeLink(link.href)
        return Decoration.inline(link.from, link.to, {
          class: broken ? 'md-link is-broken' : 'md-link', 'data-href': link.href, title,
        })
      }))
    },

    handleDOMEvents: {
      /**
       * ⚠️ `handleClick` では足りない。読み取り専用のときは `<a>` が普通のリンクとして働き、
       * アプリごと別のページへ移ってしまうので、ブラウザの動きを必ず止める
       */
      click(view, event) {
        const el = linkAt(view, event)
        if (el === null) return false
        event.preventDefault()
        // なぞって選んだだけなら開かない (画像のリンクは、押すと画像が選ばれる)
        const selection = el.ownerDocument.getSelection()
        const dragged = selection !== null && !selection.isCollapsed && !(view.state.selection instanceof NodeSelection)
        if (event.button !== 0 || dragged) return false
        const href = el.dataset['href'] ?? el.querySelector<HTMLElement>('.md-link')?.dataset['href']
        if (href === undefined) return false
        followLink(href)
        return true
      },
    },
  },
})

/** `[名前](行き先)` と打ち終えたらリンクにする */
const linkInputRule = $inputRule(() => new InputRule(
  /(?<![![\\])\[([^[\]]+)\]\(([^\s()]+)\)$/,
  (state, match, start, end) => {
    const [, label = '', href = ''] = match
    const type = state.schema.marks['link']
    if (type === undefined) return null
    const env = getEditorEnv()
    if (!isExternalHref(href) && resolveHref(href, env.notes, env.currentPath) === null) return null
    let code = false
    state.doc.nodesBetween(start, end, (node) => { code ||= node.marks.some((m) => isCode(m.type.name)) })
    if (code) return null
    const marks = [...state.doc.resolve(start + 1).marks().filter((m) => m.type !== type), type.create({ href })]
    return state.tr.replaceWith(start, end, state.schema.text(label, marks)).removeStoredMark(type)
  },
))

export const markdownLink = [$prose(() => markdownLinkPlugin), linkInputRule]

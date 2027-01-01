import type { MilkdownPlugin } from '@milkdown/kit/ctx'
import { parserCtx } from '@milkdown/kit/core'
import { clipboard } from '@milkdown/kit/plugin/clipboard'
import { Slice, type Fragment, type Node as ProseNode } from '@milkdown/kit/prose/model'
import { Plugin } from '@milkdown/kit/prose/state'
import { $prose } from '@milkdown/kit/utils'

/**
 * 「書式なしで貼り付け」(Ctrl+Shift+V) は、記法として読まずに書いてあるとおりの文字で入れる。
 * 貼り付けのイベントからは Shift を押していたか分からないので、キーの側で憶える。
 */
const pasteAsIs = $prose(() => {
  let shift = false
  const track = (_: unknown, event: KeyboardEvent): boolean => { shift = event.shiftKey; return false }
  return new Plugin({
    props: {
      handleDOMEvents: { keydown: track, keyup: track, blur: () => { shift = false; return false } },
      handlePaste: (view, event, slice) => {
        // Shift+Insert は普通の貼り付け。HTML が付いていれば書式なしの貼り付けではない
        if (!shift || (event.clipboardData?.getData('text/html') ?? '') !== '') return false
        view.dispatch(view.state.tr.replaceSelection(slice).scrollIntoView())
        return true
      },
    },
  })
})

/**
 * 貼る中身の両端。段落は前後の文とつなぎ、見出し・表・コードブロックはそのままの塊で入れる
 * (つなぐと種類が落ちて、ただの文になる)。リストは、リストの中に貼ったときだけ項目どうしをつなぐ。
 */
function sliceOf(content: Fragment, inList: boolean): Slice {
  const { openStart, openEnd } = Slice.maxOpen(content, false)
  const joins = (node: ProseNode | null): boolean =>
    node?.type.name === 'paragraph' || (inList && node?.type.name.endsWith('_list') === true)
  return new Slice(content, joins(content.firstChild) ? openStart : 0, joins(content.lastChild) ? openEnd : 0)
}

/** VSCode はいつも色付きの HTML を添えるので、文章のファイルから写したものは文字のほうを使う */
function isProseFromVSCode(data: DataTransfer): boolean {
  return /"mode":"(markdown|plaintext)"/.test(data.getData('vscode-editor-data'))
}

/**
 * 文字だけの貼り付けを Markdown として読む。
 *
 * ⚠️ 下の `clipboard` も同じことをするが、いったん HTML にして読み直すため、表の区切りが `:-` に
 * 変わり、`` `- ` `` の中の空白が落ちる。読んだツリーをそのまま入れる。
 */
const pasteText = $prose((ctx) => new Plugin({
  props: {
    handlePaste: (view, event) => {
      const data = event.clipboardData
      if (data === null || view.state.selection.$from.parent.type.spec.code === true) return false
      const text = data.getData('text/plain')
      const vscode = data.getData('vscode-editor-data') !== ''
      if (text === '' || (vscode || data.getData('text/html') !== '') && !isProseFromVSCode(data)) return false
      const { content } = ctx.get(parserCtx)(text)
      const { $from } = view.state.selection
      const inList = $from.depth > 1 && $from.node(-1).type.name === 'list_item'
      view.dispatch(view.state.tr.replaceSelection(sliceOf(content, inList)).scrollIntoView().setMeta('paste', true))
      return true
    },
  },
}))

/**
 * Markdown の文字を貼ったら記法として取り込み、コピーした本文は Markdown の文字で渡す (task #73)。
 * コードブロックの中では、どちらも文字のまま。
 */
export const pasteMarkdown: MilkdownPlugin[] = [pasteAsIs, pasteText, clipboard].flat()

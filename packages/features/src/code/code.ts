import { $prose } from '@milkdown/kit/utils'
import { Plugin, PluginKey, type EditorState } from '@milkdown/kit/prose/state'
import { Decoration, DecorationSet } from '@milkdown/kit/prose/view'
import { tokenize } from './tokens'

/**
 * コードフェンスの色付け (task #14)。
 *
 * **スキーマも serializer も触らない。** コードはテキストのまま置き、字句だけを
 * decoration で塗る。テーマ CSS は読み込まず、このアプリの配色 (インクとアクセント) に
 * 合わせて自分で色を当てる — 外から持ってきた配色は画面から浮くため。
 */

function decorationsFor(state: EditorState): Decoration[] {
  const decorations: Decoration[] = []
  state.doc.descendants((node, pos) => {
    if (node.type.spec.code !== true || !node.isTextblock) return true
    const language = String(node.attrs['language'] ?? '')
    if (language === '') return true
    for (const token of tokenize(node.textContent, language)) {
      decorations.push(Decoration.inline(
        pos + 1 + token.start,
        pos + 1 + token.end,
        { class: `tok tok-${token.type}` },
      ))
    }
    return true
  })
  return decorations
}

const codePlugin = new Plugin({
  key: new PluginKey('loamium-code'),
  props: {
    decorations: (state) => DecorationSet.create(state.doc, decorationsFor(state)),
  },
})

export const code = [$prose(() => codePlugin)]

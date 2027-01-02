import { acceptCompletion, autocompletion, completionKeymap, snippet, startCompletion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { yaml } from '@codemirror/lang-yaml'
import { HighlightStyle, indentUnit, syntaxHighlighting } from '@codemirror/language'
import { EditorState, Prec } from '@codemirror/state'
import { drawSelection, EditorView, keymap } from '@codemirror/view'
import { tags } from '@lezer/highlight'
import { candidatesAt, type Sources } from './complete'

/**
 * 補完つきの YAML の欄 (task #27)。CodeMirror は大きいので、**編集を始めるときに読み込む**
 * (`settings.tsx` の `import()` からだけ使う)。ノートの本文には使わない。
 */

const colors = HighlightStyle.define([
  { tag: [tags.definition(tags.propertyName), tags.propertyName], color: 'var(--accent-strong)' },
  { tag: [tags.string, tags.special(tags.string), tags.content], color: 'var(--ink)' },
  { tag: tags.comment, color: 'var(--ink-2)' },
  { tag: [tags.separator, tags.punctuation, tags.squareBracket, tags.brace, tags.meta], color: 'var(--ink-2)' },
])

export interface YamlEditorOptions {
  parent: HTMLElement
  value: string
  label: string
  /** 最初からここに打てるようにする */
  focus: boolean
  sources: () => Sources
  onChange: (value: string) => void
  onSave: () => void
}

const complete = (sources: () => Sources) => async (context: CompletionContext): Promise<CompletionResult | null> => {
  const found = await candidatesAt(context.state.doc.toString(), context.pos, sources(), context.explicit)
  if (found === null) return null
  return {
    from: found.from,
    filter: false,
    options: found.candidates.map((item) => ({
      label: item.label,
      ...(item.detail === undefined ? {} : { detail: item.detail }),
      apply: (view, completion, from, to) => {
        if (item.snippet === true) snippet(item.insert)(view, completion, from, to)
        else {
          const lead = /^ */.exec(view.state.doc.lineAt(from).text)?.[0] ?? ''
          const insert = item.insert.replaceAll('\n', `\n${lead}`)
          view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, userEvent: 'input.complete', scrollIntoView: true })
        }
        if (item.again === true) startCompletion(view)
      },
    })),
  }
}

export function mountYamlEditor({ parent, value, label, focus, sources, onChange, onSave }: YamlEditorOptions): EditorView {
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: value,
      extensions: [
        history(), drawSelection(), yaml(), indentUnit.of('  '), syntaxHighlighting(colors),
        autocompletion({ override: [complete(sources)], icons: false }),
        Prec.high(keymap.of([
          { key: 'Mod-Enter', run: () => { onSave(); return true } },
          { key: 'Tab', run: acceptCompletion },
        ])),
        keymap.of([...completionKeymap, ...defaultKeymap, ...historyKeymap, indentWithTab]),
        // 差し込んだ続きの行も見えるように、端から 2 行分空けて止める
        EditorView.scrollMargins.of(() => ({ top: 20, bottom: 44 })),
        EditorView.contentAttributes.of({ 'aria-label': label, spellcheck: 'false', autocapitalize: 'off', autocorrect: 'off' }),
        EditorView.updateListener.of((update) => { if (update.docChanged) onChange(update.state.doc.toString()) }),
      ],
    }),
  })
  if (focus) view.focus()
  return view
}

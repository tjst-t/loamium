import { useState, type JSX } from 'react'
import { mergedText, type MergeChoice, type MergePart } from '@loamium/shared'
import { Dialog } from './Dialog'

export interface MergeDialogProps {
  title: string
  sub: string
  parts: readonly MergePart[]
  /** 自分の側の呼び名。省くと「自分の編集」 */
  mineLabel?: string
  /** 相手の呼び名 (ほかの場所の変更・同期先など) */
  theirsLabel: string
  /** 決めるボタンの名前。省くと「この内容で保存」 */
  confirmLabel?: string
  onResolve: (text: string) => void
  onClose: () => void
}

/** 2 つの文の、頭と末尾の同じ所を除いた真ん中。長い段落の中の小さな違いを見つけやすくする */
function differing(text: string, other: string): { head: string; middle: string; tail: string } {
  const [a, b] = [Array.from(text), Array.from(other)]
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a.at(-1 - tail) === b.at(-1 - tail)) tail += 1
  const cut = (from: number, to: number): string => a.slice(from, to).join('')
  return { head: cut(0, head), middle: cut(head, a.length - tail), tail: cut(a.length - tail, a.length) }
}

/** 前後の空行は、見せても分からないので省く */
const shown = (lines: readonly string[]): string => lines.join('\n').replace(/^(?:[ \t]*\n)+|\s+$/g, '')

function Side({ label, lines, other, picked, onPick }: {
  label: string; lines: readonly string[]; other: readonly string[]; picked: boolean; onPick: () => void
}): JSX.Element {
  const { head, middle, tail } = differing(shown(lines), shown(other))
  return (
    <button type="button" className="merge-side" aria-pressed={picked} onClick={onPick}>
      <strong>{label}</strong>
      {lines.every((line) => line.trim() === '') ? <em>ここの文を消す</em> : (
        <span className="merge-text">{head}{middle !== '' && <mark>{middle}</mark>}{tail}</span>
      )}
    </button>
  )
}

/**
 * 同じ所を別々に変えた文を、1 か所ずつ選んで合わせるダイアログ (task #39)。
 * ぶつかっていない所は、もう合わさっているので出さない。
 */
export function MergeDialog({
  title, sub, parts, mineLabel = '自分の編集', theirsLabel, confirmLabel = 'この内容で保存', onResolve, onClose,
}: MergeDialogProps): JSX.Element {
  // どの辺りかが分かるように、直前の文を添える
  const conflicts = parts.flatMap((part, index) => {
    if (part.kind !== 'conflict') return []
    const before = parts[index - 1]
    const near = before?.kind === 'same' ? before.lines.findLast((line) => line.trim() !== '') : undefined
    return [{ ...part, near }]
  })
  const [choices, setChoices] = useState<readonly (MergeChoice | null)[]>(() => conflicts.map(() => null))
  const pick = (at: number, choice: MergeChoice): void => {
    setChoices((now) => now.map((item, index) => (index === at ? choice : item)))
  }
  const text = mergedText(parts, choices)
  const left = choices.filter((choice) => choice === null).length

  return (
    <Dialog title={title} sub={sub} onClose={onClose}>
      {conflicts.length > 1 && (
        <div className="merge-all">
          <button type="button" className="btn" onClick={() => { setChoices(conflicts.map(() => 'mine')) }}>すべて{mineLabel}</button>
          <button type="button" className="btn" onClick={() => { setChoices(conflicts.map(() => 'theirs')) }}>すべて{theirsLabel}</button>
        </div>
      )}
      <ol className="merge-parts">
        {conflicts.map(({ mine, theirs, near }, index) => (
          <li key={index} role="group" aria-label={`${String(index + 1)} か所目`}>
            <p className="merge-near">{near === undefined ? 'ノートの先頭' : `「${near.trim()}」の後`}</p>
            <div className="merge-sides">
              <Side label={mineLabel} lines={mine} other={theirs} picked={choices[index] === 'mine'} onPick={() => { pick(index, 'mine') }} />
              <Side label={theirsLabel} lines={theirs} other={mine} picked={choices[index] === 'theirs'} onPick={() => { pick(index, 'theirs') }} />
            </div>
            {mine.length > 0 && theirs.length > 0 && (
              <button type="button" className="btn merge-both" aria-pressed={choices[index] === 'both'} onClick={() => { pick(index, 'both') }}>両方残す</button>
            )}
          </li>
        ))}
      </ol>
      <div className="dialog-actions">
        <span className="merge-left" role="status">{left === 0 ? '' : `あと ${String(left)} か所`}</span>
        <button type="button" className="btn" onClick={onClose}>あとで決める</button>
        <button type="button" className="btn is-primary" disabled={text === null} onClick={() => { if (text !== null) onResolve(text) }}>{confirmLabel}</button>
      </div>
    </Dialog>
  )
}

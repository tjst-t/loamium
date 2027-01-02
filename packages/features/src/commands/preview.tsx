import type { JSX } from 'react'
import type { Command, CommandStep } from '@loamium/shared'
import { LABELS, PARAM_LABELS } from './labels'

/** 定義を読んだ結果 (task #27)。**見るだけ**で、直すのは YAML のほう */

const short = (text: string): string => {
  const line = text.trim().replace(/\s*\n\s*/g, ' ⏎ ')
  return line.length > 90 ? `${line.slice(0, 90)}…` : line
}

/** 手順の行き先と中身。書いた欄がどう読まれたかが分かるように並べる */
function linesOf({ action, when, whenNot }: CommandStep): (readonly [string, string])[] {
  const place = (item: { section?: string; top: boolean }): string => (item.top ? '本文の先頭' : item.section === undefined ? '末尾' : `「${item.section}」の下`)
  const condition = [
    ...(when === undefined ? [] : [['条件', `${when} に値があるとき`] as const]),
    ...(whenNot === undefined ? [] : [['条件', `${whenNot} に値が無いとき`] as const]),
  ]
  const body = ((): (readonly [string, string])[] => {
    switch (action.kind) {
      case 'journal-append': return [['日付', action.date ?? '今日'], ['場所', place(action)], ['中身', short(action.content)]]
      case 'note-append': return [['ノート', `${action.target}${action.create ? ' (無ければ作る)' : ''}`], ['場所', place(action)], ['中身', short(action.content)]]
      case 'note-create': return [['ノート', action.target], ['中身', short(action.content)]]
      case 'template-instantiate': return [['テンプレート', action.template], ...Object.entries(action.vars).map(([name, value]) => [name, short(value)] as const)]
      case 'prop-set': return [
        ['ノート', action.target],
        ...Object.entries(action.set).map(([name, value]) => [name, short(Array.isArray(value) ? value.join('、') : String(value))] as const),
        ...(action.unset.length === 0 ? [] : [['消す', action.unset.join('、')] as const]),
      ]
      case 'note-patch': return [['ノート', action.target], ['今', short(action.old)], ['新しく', action.new === '' ? '(消す)' : short(action.new)]]
      case 'agent-run': return [['頼むこと', short(action.prompt)], ['許すこと', action.permissions.join('、')], ['上限', `${String(action.maxTurns)} 回・${String(action.timeoutSec)} 秒`]]
    }
  })()
  const opens = 'open' in action && action.open ? [['終わったら', 'このノートを開く'] as const] : []
  return [...body, ...opens, ...condition].filter(([, value]) => value !== '')
}

export function CommandPreview({ command, stale }: { command: Command; stale: boolean }): JSX.Element {
  return (
    <div className={`command-preview${stale ? ' is-stale' : ''}`}>
      <p className="command-preview-name"><strong>{command.name}</strong>{command.description !== undefined && <small>{command.description}</small>}</p>
      <h3>聞く値</h3>
      {command.params.length === 0 ? <p className="dialog-hint">なし。選ぶとすぐ実行します</p> : (
        <ul aria-label="聞く値">
          {command.params.map((item) => {
            const choices = item.optionsQuery ?? item.options?.join(' / ')
            return (
              <li key={item.name}>
                <span>{item.label ?? item.name}{item.required && <b className="is-required" aria-label="必須">*</b>}</span>
                <small>{[PARAM_LABELS[item.type], ...(choices === undefined ? [] : [choices]), ...(item.default === undefined ? [] : [`最初の値: ${item.default}`])].join('・')}</small>
              </li>
            )
          })}
        </ul>
      )}
      <h3>手順</h3>
      <ol aria-label="手順">
        {command.steps.map((step, index) => (
          <li key={index}>
            <span>{LABELS[step.action.kind]}</span>
            <dl>{linesOf(step).map(([name, value], at) => <div key={at}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
          </li>
        ))}
      </ol>
    </div>
  )
}

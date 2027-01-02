import { useCallback, useEffect, useState, type JSX } from 'react'
import { createPortal } from 'react-dom'
import { defOf, optionColor, PROPERTY_TYPES, type PropertyDef } from '@loamium/shared'
import { apiJson } from '@loamium/ui/src/api'
import { useShell } from '@loamium/ui/src/feature'
import { propertiesApi, type PropertyKeyCount, type PropertyTypeChange } from './contract'
import { loadDefs, saveDef, useKnownDefs } from './defs'
import { AUTO, TYPE_ICON, TYPE_LABEL } from './labels'
import { OptionsDialog } from './options-dialog'

/** 設定の画面の「プロパティ」(task #85)。vault で使っているキーを並べ、種類と選択肢を 1 キーずつ決める */

/** 直前の保存の結果。長い一覧でも見えるように、変えた行の中に出す */
interface Result { key: string; error: string | null }

function KeyRow({ item, def, result, onType, onOptions }: {
  item: PropertyKeyCount
  def: PropertyDef | undefined
  result: Result | null
  onType: (type: PropertyDef['type'] | null) => void
  onOptions: () => void
}): JSX.Element {
  const { key, count } = item
  const type = def?.type ?? item.type
  const Icon = TYPE_ICON[type]
  return (
    <li>
      <span className="def-name">
        <Icon size={14} />
        <span>{key}</span>
        <small>{count === 0 ? '未使用' : `${String(count)} 件`}</small>
      </span>
      <select
        value={def?.type ?? AUTO}
        aria-label={`${key} の種類`}
        onChange={(event) => { onType(PROPERTY_TYPES.find((name) => name === event.target.value) ?? null) }}
      >
        <option value={AUTO}>{def === undefined ? `自動: ${TYPE_LABEL[type]}` : '自動 (値から決める)'}</option>
        {PROPERTY_TYPES.map((name) => <option key={name} value={name}>{TYPE_LABEL[name]}</option>)}
      </select>
      {(type === 'select' || type === 'multi-select') && (
        <span className="def-options">
          <span className="property-pills">
            {def?.options === undefined
              ? <span className="property-empty">選択肢は決めていません</span>
              : def.options.map(({ value }) => <span key={value} className={`property-pill is-${optionColor(value, def.options)}`}>{value}</span>)}
          </span>
          <button type="button" className="btn" aria-label={`${key} の選択肢を編集`} onClick={onOptions}>編集…</button>
        </span>
      )}
      {result !== null && (result.error === null
        ? <span className="settings-saved" role="status">保存しました</span>
        : <span className="dialog-error" role="alert">{result.error}</span>)}
    </li>
  )
}

const messageOf = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause))

export function DefsSettings(): JSX.Element {
  const { mode } = useShell()
  const defs = useKnownDefs()
  const [keys, setKeys] = useState<PropertyKeyCount[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<Result | null>(null)
  const [editing, setEditing] = useState<PropertyKeyCount | null>(null)

  const load = useCallback(async (): Promise<void> => {
    const [found] = await Promise.all([apiJson<{ keys: PropertyKeyCount[] }>(propertiesApi.keys()), loadDefs()])
    setKeys(found.keys)
  }, [])
  useEffect(() => { load().catch((cause: unknown) => { setError(messageOf(cause)) }) }, [load])

  /** 選んだらすぐ保存する。種類をやめると当たる種類が変わるので、一覧も取り直す */
  const save = (change: PropertyTypeChange): void => {
    const { key } = change
    setResult(null)
    saveDef(change).then(() => {
      setResult({ key, error: null })
      return load()
    }).catch((cause: unknown) => { setResult({ key, error: messageOf(cause) }) })
  }

  return (
    <>
      {error !== null && <p className="dialog-error" role="alert">{error}</p>}
      {keys === null && error === null && <p className="dialog-hint">読み込んでいます…</p>}
      {keys?.length === 0 && <p className="dialog-hint">まだプロパティを使っていません。ノートの本文の上の「プロパティを追加」で足すと、ここに並びます</p>}
      {keys !== null && keys.length > 0 && (
        <fieldset className="settings-fields" disabled={mode !== 'full'}>
          <ul className="def-list" aria-label="プロパティ">
            {keys.map((item) => (
              <KeyRow
                key={item.key}
                item={item}
                def={defOf(defs, item.key)}
                result={result?.key === item.key ? result : null}
                onType={(type) => { save({ key: item.key, type }) }}
                onOptions={() => { setEditing(item) }}
              />
            ))}
          </ul>
          <p className="dialog-hint">選ぶとすぐに保存します。ノートに書いてある値は変わらず、種類に合わない値は、その値に合う種類で見えます</p>
        </fieldset>
      )}
      {editing !== null && createPortal(
        <OptionsDialog
          name={editing.key}
          options={defOf(defs, editing.key)?.options}
          onSave={(options) => {
            setEditing(null)
            save({ key: editing.key, type: defOf(defs, editing.key)?.type ?? editing.type, options })
          }}
          onClose={() => { setEditing(null) }}
        />, document.body)}
    </>
  )
}

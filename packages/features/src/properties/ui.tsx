import { useEffect, useMemo, useRef, useState, type JSX } from 'react'
import {
  Calendar, CheckSquare, ChevronDown, ChevronRight, CircleDot, FileText, Gauge, Hash, Link, List, ListChecks, Plus,
  SlidersHorizontal, Star, Tags, Type, X, type LucideIcon,
} from 'lucide-react'
import { createPortal } from 'react-dom'
import { ApiError, apiJson } from '@loamium/ui/src/api'
import { PanelSection } from '@loamium/ui/src/components/PanelSection'
import { defineUiFeature, useShell } from '@loamium/ui/src/feature'
import {
  applyPropertyEdit, defOf, isListType, needsDefinition, PROPERTY_TYPES, readProperties,
  type Property, type PropertyEdit, type PropertyType,
} from '@loamium/shared'
import { propertiesApi, type PropertyKeyCount } from './contract'
import { saveDef, useDefs, useKnownDefs } from './defs'
import { OptionsDialog } from './options-dialog'
import { ListCell, LinkCell, ProgressCell, SelectCell, Shown, StarCell, textOf, toList, type CellProps } from './values'

/**
 * frontmatter プロパティ (task #17)。
 *
 * **エディタの中には入れない。** frontmatter はデータモデルの第一級市民であって
 * 本文ではない (VISION / ADR-0035)。編集は本文の**上**に置いた別の欄で、
 * 右の情報パネルは読むだけ。
 *
 * 書き込みは 1 キーずつ REST を叩き、**画面はローカルで同じ変換をかけて合わせる**
 * (読み直すとエディタが作り直され、カーソルとスクロールが飛ぶため)。
 */

const TYPE_LABEL: Record<PropertyType, string> = {
  text: 'テキスト', number: '数値', date: '日付', boolean: '真偽', list: 'リスト', tags: 'タグ',
  select: '選択肢 (1 つ)', 'multi-select': '選択肢 (複数)', star: '星', progress: '進捗', url: 'URL', 'note-link': 'ノートリンク',
}
const TYPE_ICON: Record<PropertyType, LucideIcon> = {
  text: Type, number: Hash, date: Calendar, boolean: CheckSquare, list: List, tags: Tags,
  select: CircleDot, 'multi-select': ListChecks, star: Star, progress: Gauge, url: Link, 'note-link': FileText,
}
/** 種類の欄で「決めた種類をやめる」を表す値 */
const AUTO = 'auto'
const OPEN_KEY = 'loamium.properties-open'

/** 値の入力欄。種類に合ったものを出す */
function ValueCell(props: CellProps): JSX.Element {
  const { property, onEdit } = props
  const { key, type } = property
  const [draft, setDraft] = useState(() => textOf(property.value))
  // 外から (別の書き手やタイプ変更で) 値が変わったら追従する
  useEffect(() => { setDraft(textOf(property.value)) }, [property.value, type])

  if (isListType(type)) return <ListCell {...props} />
  if (type === 'select') return <SelectCell {...props} />
  if (type === 'star') return <StarCell {...props} />
  if (type === 'progress') return <ProgressCell {...props} />
  if (type === 'url' || type === 'note-link') return <LinkCell {...props} />
  if (type === 'boolean') {
    return (
      <input
        type="checkbox"
        className="check"
        checked={property.value === true}
        aria-label={`${key} の値`}
        onChange={(e) => { onEdit({ key, value: { type, value: e.target.checked } }) }}
      />
    )
  }
  return (
    <input
      className="property-input"
      type={type === 'number' ? 'number' : type === 'date' && !draft.includes(':') ? 'date' : 'text'}
      value={draft}
      placeholder="空"
      aria-label={`${key} の値`}
      onChange={(e) => { setDraft(e.target.value) }}
      onBlur={(e) => { if (e.target.value !== textOf(property.value)) onEdit({ key, value: { type, value: e.target.value } }) }}
      onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur() }}
    />
  )
}

function Row(props: CellProps & { onType: (type: PropertyType | null) => void }): JSX.Element {
  const { property, onEdit, onType, def } = props
  const { key, type } = property
  const Icon = TYPE_ICON[type]
  // ⚠️ キー名は **1 文字ごとに送らない。** 送ると 1 打鍵で行が別のキーになり、
  //    入力欄が作り直されて 2 文字目が打てない (実機で発生)。確定はフォーカスを外したとき
  const [keyDraft, setKeyDraft] = useState(key)
  useEffect(() => { setKeyDraft(key) }, [key])

  return (
    <div className="property-row">
      <div className="property-key">
        {/* 種類のアイコンが、そのまま種類を変える選択欄になる */}
        <span className="property-type" title={`種類: ${TYPE_LABEL[type]}`}>
          <Icon size={12} />
          <select
            value={type}
            aria-label={`${key} の種類`}
            onChange={(e) => { onType(PROPERTY_TYPES.find((name) => name === e.target.value) ?? null) }}
          >
            {PROPERTY_TYPES.map((name) => <option key={name} value={name}>{TYPE_LABEL[name]}</option>)}
            {def !== undefined && <option value={AUTO}>自動 (値から決める)</option>}
          </select>
        </span>
        <input
          className="property-key-input"
          value={keyDraft}
          aria-label={`${key} のキー名`}
          onChange={(e) => { setKeyDraft(e.target.value) }}
          onBlur={() => {
            const next = keyDraft.trim()
            if (next === '' || next === key) setKeyDraft(key)
            else onEdit({ key, renameTo: next })
          }}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur() }}
        />
      </div>
      <div className="property-value">
        <ValueCell {...props} />
        <button
          type="button"
          className="property-remove"
          title={`${key} を削除`}
          aria-label={`${key} を削除`}
          onClick={() => { onEdit({ key, remove: true }) }}
        >
          <X size={12} />
        </button>
      </div>
    </div>
  )
}

/** キーを先に決めてから値を入れる (Obsidian と同じ順番。種類はキーから当てる) */
function AddRow({ taken, onAdd, onClose }: {
  taken: readonly string[]
  onAdd: (key: string, type: PropertyType) => void
  onClose: () => void
}): JSX.Element {
  const [key, setKey] = useState('')
  const [keys, setKeys] = useState<PropertyKeyCount[]>([])
  useEffect(() => {
    let live = true
    apiJson<{ keys: PropertyKeyCount[] }>(propertiesApi.keys())
      .then((body) => { if (live) setKeys(body.keys) })
      .catch(() => { /* 補完が出ないだけ。編集は続けられる */ })
    return () => { live = false }
  }, [])
  const suggestions = keys.filter((k) => !taken.includes(k.key))

  const add = (): void => {
    const name = key.trim()
    if (name === '' || taken.includes(name)) return
    onAdd(name, suggestions.find((k) => k.key === name)?.type ?? (name === 'tags' ? 'tags' : 'text'))
  }

  return (
    <div className="property-add">
      <input
        className="property-new"
        list="loamium-property-keys"
        autoFocus
        value={key}
        placeholder="名前 (例: status)"
        aria-label="追加するプロパティの名前"
        onChange={(e) => { setKey(e.target.value) }}
        onBlur={() => { if (key.trim() === '') onClose() }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); add() }
          if (e.key === 'Escape') { e.preventDefault(); onClose() }
        }}
      />
      <datalist id="loamium-property-keys">
        {suggestions.map((k) => <option key={k.key} value={k.key}>{TYPE_LABEL[k.type]}</option>)}
      </datalist>
      <button type="button" className="btn" disabled={key.trim() === '' || taken.includes(key.trim())} onClick={add}>追加</button>
      {taken.includes(key.trim()) && <span className="property-hint">同じ名前がもうあります</span>}
    </div>
  )
}

/** 畳んだときに値だけを 1 行に並べる */
function Summary({ properties }: { properties: Property[] }): JSX.Element {
  const filled = properties.filter((p) => textOf(p.value) !== '')
  if (filled.length === 0) return <>{properties.map((p) => p.key).join(' · ')}</>
  return (
    <>
      {filled.map((p) => (
        <span key={p.key} className="property-summary-item" title={p.key}>
          {p.type === 'boolean' && `${p.key}: `}<Shown property={p} />
        </span>
      ))}
    </>
  )
}

/** 本文の上の編集欄 */
function PropertyEditor({ path }: { path: string }): JSX.Element | null {
  const { content, patchContent, mode } = useShell()
  const locked = mode !== 'full'
  const [open, setOpen] = useState(() => window.localStorage.getItem(OPEN_KEY) === 'true')
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [options, setOptions] = useState<string | null>(null)
  const rows = useRef<HTMLDivElement>(null)
  const defs = useDefs(path)
  const properties = useMemo(() => (content === null ? [] : readProperties(content, defs)), [content, defs])
  if (content === null || (locked && properties.length === 0)) return null

  const failed = (what: string) => (reason: unknown): void => {
    setError(`${what}を保存できませんでした${reason instanceof ApiError ? `: ${reason.message}` : ''}`)
  }
  const define: CellProps['onDefine'] = (key, type, choices) => {
    setError(null)
    saveDef({ key, type, ...(choices === undefined ? {} : { options: choices }) }).catch(failed('種類'))
  }
  const edit = (change: PropertyEdit): void => {
    // 名前を変えても、決めた種類と選択肢は付いていく
    const moved = change.renameTo === undefined || defOf(defs, change.renameTo) !== undefined ? undefined : defOf(defs, change.key)
    if (moved !== undefined && change.renameTo !== undefined) define(change.renameTo, moved.type, moved.options)
    // 画面はローカルで先に合わせる (読み直すとエディタが作り直される)
    patchContent(applyPropertyEdit(content, change))
    setError(null)
    apiJson(propertiesApi.edit(), {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path, ...change, ...(change.value ? { type: change.value.type, value: change.value.value } : {}) }),
    }).catch(failed('プロパティ'))
  }
  /** 種類を選ぶ。値の形から当たるものは、値を直すだけで定義を残さない */
  const changeType = (property: Property, next: PropertyType | null): void => {
    const { key } = property
    if (next === null) { define(key, null); return }
    const value = isListType(next) ? (Array.isArray(property.value) ? property.value : toList(textOf(property.value))) : textOf(property.value)
    if (defOf(defs, key) !== undefined || needsDefinition(key, next, value)) define(key, next)
    edit({ key, value: { type: next, value } })
  }
  const toggle = (): void => {
    setOpen(!open)
    setAdding(false)
    window.localStorage.setItem(OPEN_KEY, String(!open))
  }

  const addRow = (
    <AddRow
      taken={properties.map((p) => p.key)}
      onClose={() => { setAdding(false) }}
      onAdd={(key, type) => {
        setAdding(false)
        setOpen(true)
        edit({ key, value: { type, value: isListType(type) ? [] : '' } })
        // 続けて値を打てるように、足した行へ移る
        window.setTimeout(() => {
          rows.current?.querySelector<HTMLElement>('.property-row:last-child .property-value :is(input, button)')?.focus()
        }, 0)
      }}
    />
  )

  return (
    <section className="note-header" aria-label="プロパティ">
      {properties.length === 0 ? (adding ? addRow : (
        <button type="button" className="property-start" onClick={() => { setAdding(true) }}>
          <ChevronRight size={11} /><Plus size={12} /> プロパティを追加
        </button>
      )) : (
        <>
          <button
            type="button"
            className="property-toggle"
            aria-expanded={open}
            aria-label={open ? 'プロパティを畳む' : 'プロパティを開く'}
            onClick={toggle}
          >
            {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            <span className="property-summary">{open ? 'プロパティ' : <Summary properties={properties} />}</span>
          </button>
          {open && (
            <fieldset className="property-body" disabled={locked}>
              <div ref={rows}>
                {properties.map((property) => (
                  <Row
                    key={property.key}
                    property={property}
                    def={defOf(defs, property.key)}
                    path={path}
                    onEdit={edit}
                    onDefine={define}
                    onEditOptions={() => {
                      // 先に候補を閉じる。残すと、ダイアログを閉じたときにフォーカスが戻ってまた開く
                      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
                      setOptions(property.key)
                    }}
                    onType={(next) => { changeType(property, next) }}
                  />
                ))}
              </div>
              {locked ? null : adding ? addRow : (
                <button type="button" className="property-more" onClick={() => { setAdding(true) }}>
                  <Plus size={12} /> プロパティを追加
                </button>
              )}
            </fieldset>
          )}
        </>
      )}
      {options !== null && createPortal(
        <OptionsDialog
          name={options}
          options={defOf(defs, options)?.options}
          onSave={(next) => {
            setOptions(null)
            define(options, properties.find((p) => p.key === options)?.type ?? 'select', next)
          }}
          onClose={() => { setOptions(null) }}
        />, document.body)}
      {error !== null && <p className="property-error" role="alert">{error}</p>}
    </section>
  )
}

/** 右の情報パネル。読むだけ (直すのは本文の上)。タグは別の節があるので出さない */
function PropertyFacts(): JSX.Element | null {
  const { content, currentPath } = useShell()
  const defs = useKnownDefs()
  const properties = useMemo(
    () => (content === null ? [] : readProperties(content, defs).filter((p) => p.key !== 'tags' && p.key !== 'tag')), [content, defs])
  if (properties.length === 0) return null
  return (
    <PanelSection icon={<SlidersHorizontal size={13} />} title="プロパティ" count={properties.length}>
      <dl className="fact-list">
        {properties.map((p) => (
          <div key={p.key}>
            <dt title={p.key}>{p.key}</dt>
            <dd>{textOf(p.value) === '' ? '—' : <Shown property={p} path={currentPath} />}</dd>
          </div>
        ))}
      </dl>
    </PanelSection>
  )
}

export default defineUiFeature({
  name: 'properties',
  requires: 'properties',
  noteHeader: ({ path }) => <PropertyEditor path={path} />,
  panelOrder: 20,
  panelSection: () => <PropertyFacts />,
})

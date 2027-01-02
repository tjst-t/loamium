import { useEffect, useMemo, useRef, useState, type JSX } from 'react'
import {
  Calendar, CheckSquare, ChevronDown, ChevronRight, Hash, List, Plus, SlidersHorizontal, Tags, Type, X, type LucideIcon,
} from 'lucide-react'
import { ApiError, apiJson } from '@loamium/ui/src/api'
import { PanelSection } from '@loamium/ui/src/components/PanelSection'
import { defineUiFeature, useShell } from '@loamium/ui/src/feature'
import {
  applyPropertyEdit, readProperties,
  type Property, type PropertyEdit, type PropertyType,
} from '@loamium/shared'
import { propertiesApi, type PropertyKeyCount } from './contract'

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
}
const TYPE_ICON: Record<PropertyType, LucideIcon> = {
  text: Type, number: Hash, date: Calendar, boolean: CheckSquare, list: List, tags: Tags,
}
const TYPES = Object.keys(TYPE_LABEL) as PropertyType[]
const OPEN_KEY = 'loamium.properties-open'

const itemsOf = (value: Property['value']): string[] => (Array.isArray(value) ? value : [])
const textOf = (value: Property['value']): string => (Array.isArray(value) ? value.join(', ') : String(value ?? ''))
const toList = (text: string): string[] => text.split(',').map((s) => s.trim()).filter((s) => s !== '')

/** 値の入力欄。種類に合ったものを出す */
function ValueCell({ property, onEdit }: { property: Property; onEdit: (edit: PropertyEdit) => void }): JSX.Element {
  const { key, type } = property
  const [draft, setDraft] = useState(() => textOf(property.value))
  // 外から (別の書き手やタイプ変更で) 値が変わったら追従する
  useEffect(() => { setDraft(textOf(property.value)) }, [property.value, type])

  if (type === 'list' || type === 'tags') return <ListCell property={property} onEdit={onEdit} />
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

/** リストとタグ。1 つずつチップにする */
function ListCell({ property, onEdit }: { property: Property; onEdit: (edit: PropertyEdit) => void }): JSX.Element {
  const { key, type } = property
  const { openTag } = useShell()
  const [draft, setDraft] = useState('')
  const items = itemsOf(property.value)
  const save = (next: string[]): void => { onEdit({ key, value: { type, value: next } }) }
  const add = (): void => {
    const added = toList(draft).map((item) => (type === 'tags' ? item.replace(/^#/, '') : item))
      .filter((item) => item !== '' && !items.includes(item))
    setDraft('')
    if (added.length > 0) save([...items, ...added])
  }

  return (
    <>
      {items.map((item) => (
        <span key={item} className="property-chip">
          {type === 'tags'
            ? <button type="button" className="property-chip-label" title={`#${item} で絞り込む`} onClick={() => { openTag(item) }}>#{item}</button>
            : <span className="property-chip-label">{item}</span>}
          <button type="button" className="property-chip-remove" aria-label={`${item} を外す`} onClick={() => { save(items.filter((other) => other !== item)) }}>
            <X size={11} />
          </button>
        </span>
      ))}
      <input
        className="property-input is-adding"
        value={draft}
        placeholder="追加…"
        aria-label={`${key} に追加`}
        onChange={(e) => { setDraft(e.target.value) }}
        onBlur={add}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); add() }
          if (e.key === 'Backspace' && draft === '' && items.length > 0) save(items.slice(0, -1))
        }}
      />
    </>
  )
}

function Row({ property, onEdit }: { property: Property; onEdit: (edit: PropertyEdit) => void }): JSX.Element {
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
            onChange={(e) => {
              const next = e.target.value as PropertyType
              const text = textOf(property.value)
              onEdit({ key, value: { type: next, value: next === 'list' || next === 'tags' ? toList(text) : text } })
            }}
          >
            {TYPES.map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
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
        <ValueCell property={property} onEdit={onEdit} />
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
          {p.type === 'tags' ? itemsOf(p.value).map((tag) => <span key={tag} className="property-summary-tag">#{tag}</span>)
            : p.type === 'boolean' ? `${p.key}: ${p.value === true ? 'はい' : 'いいえ'}`
              : textOf(p.value)}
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
  const rows = useRef<HTMLDivElement>(null)
  const properties = useMemo(() => (content === null ? [] : readProperties(content)), [content])
  if (content === null || (locked && properties.length === 0)) return null

  const edit = (change: PropertyEdit): void => {
    // 画面はローカルで先に合わせる (読み直すとエディタが作り直される)
    patchContent(applyPropertyEdit(content, change))
    setError(null)
    apiJson(propertiesApi.edit(), {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path, ...change, ...(change.value ? { type: change.value.type, value: change.value.value } : {}) }),
    }).catch((reason: unknown) => { setError(`プロパティを保存できませんでした${reason instanceof ApiError ? `: ${reason.message}` : ''}`) })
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
        edit({ key, value: { type, value: type === 'list' || type === 'tags' ? [] : '' } })
        // 続けて値を打てるように、足した行へ移る
        window.setTimeout(() => {
          rows.current?.querySelector<HTMLElement>('.property-row:last-child .property-value input')?.focus()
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
                {properties.map((property) => <Row key={property.key} property={property} onEdit={edit} />)}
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
      {error !== null && <p className="property-error" role="alert">{error}</p>}
    </section>
  )
}

/** 右の情報パネル。読むだけ (直すのは本文の上)。タグは別の節があるので出さない */
function PropertyFacts(): JSX.Element | null {
  const { content } = useShell()
  const properties = useMemo(
    () => (content === null ? [] : readProperties(content).filter((p) => p.type !== 'tags')), [content])
  if (properties.length === 0) return null
  return (
    <PanelSection icon={<SlidersHorizontal size={13} />} title="プロパティ" count={properties.length}>
      <dl className="fact-list">
        {properties.map((p) => (
          <div key={p.key}>
            <dt title={p.key}>{p.key}</dt>
            <dd>{p.type === 'boolean' ? (p.value === true ? 'はい' : 'いいえ') : textOf(p.value) === '' ? '—' : textOf(p.value)}</dd>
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

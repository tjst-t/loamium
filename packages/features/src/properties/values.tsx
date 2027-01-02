import { Fragment, useEffect, useMemo, useState, type JSX } from 'react'
import { ExternalLink, Pencil, Settings2, Star, X } from 'lucide-react'
import {
  defOf, optionColor, parseWikiLinks, preferredWikiTarget, resolveWikiLink, STAR_MAX,
  type Property, type PropertyDef, type PropertyEdit, type PropertyOption, type PropertyType,
} from '@loamium/shared'
import { apiJson } from '@loamium/ui/src/api'
import { useShell } from '@loamium/ui/src/feature'
import { Combo, type Choice } from './combo'
import { propertiesApi, type PropertyKeyCount } from './contract'
import { useKnownDefs } from './defs'

/** 種類ごとの、値の見せ方と直し方 (task #60)。**書く値は普通の YAML のまま** */

export interface CellProps {
  property: Property
  def: PropertyDef | undefined
  /** 開いているノート */
  path: string
  onEdit: (edit: PropertyEdit) => void
  /** そのキーの種類 (null で決めるのをやめる) と選択肢を、vault 全体の決まりとして残す */
  onDefine: (key: string, type: PropertyType | null, options?: PropertyOption[]) => void
  onEditOptions: () => void
}

const itemsOf = (value: Property['value']): string[] => (Array.isArray(value) ? value : [])
export const textOf = (value: Property['value']): string => (Array.isArray(value) ? value.join(', ') : String(value ?? ''))
export const toList = (text: string): string[] => text.split(',').map((s) => s.trim()).filter((s) => s !== '')

/** 開いてよい URL だけ (`javascript:` などを押せるようにしない) */
const isLink = (text: string): boolean => /^\[\[.+\]\]$/.test(text)
const safeUrl = (text: string): string | null => (/^(https?:\/\/|mailto:)\S+$/i.test(text) ? text : null)

/** `[[企画#予定|表示名]]` を読む。括弧の無い名前も、ノートの名前として扱う */
function linkOf(value: string): { target: string; label: string } {
  const link = parseWikiLinks(value)[0]
  if (link === undefined) return { target: value, label: value }
  return { target: link.target, label: link.alias ?? (link.heading === null ? link.target : `${link.target} › ${link.heading}`) }
}

function NoteLink({ value, path }: { value: string; path: string | null }): JSX.Element {
  const { notes, openNote } = useShell()
  const { target, label } = linkOf(value)
  const found = useMemo(() => resolveWikiLink(target, notes, path ?? undefined), [target, notes, path])
  if (found === null) return <span className="property-link is-broken" title={`ノートが見つかりません: ${target}`}>{label}</span>
  return <button type="button" className="property-link" title={`${found} を開く`} onClick={() => { openNote(found) }}>{label}</button>
}

function OptionPill({ value, options }: { value: string; options?: readonly PropertyOption[] | undefined }): JSX.Element {
  return <span className={`property-pill is-${optionColor(value, options)}`}>{value}</span>
}

/** 読むための値。`path` を渡すと、リンクを押して開ける (要約の行はそれ自体がボタンなので渡さない) */
export function Shown({ property, path }: { property: Property; path?: string | null }): JSX.Element {
  const { key, type, value } = property
  const options = defOf(useKnownDefs(), key)?.options
  const text = textOf(value)
  if (type === 'boolean') return <>{value === true ? 'はい' : 'いいえ'}</>
  if (type === 'tags') return <>{itemsOf(value).map((tag) => <span key={tag} className="property-summary-tag">#{tag}</span>)}</>
  if (type === 'select' && text !== '') return <OptionPill value={text} options={options} />
  if (type === 'multi-select') return <span className="property-pills">{itemsOf(value).map((item) => <OptionPill key={item} value={item} options={options} />)}</span>
  if (type === 'star') return <span className="property-stars-text" role="img" aria-label={`${text} / ${String(STAR_MAX)}`}>{'★'.repeat(Number(value))}{'☆'.repeat(STAR_MAX - Number(value))}</span>
  if (type === 'progress') return <span className="property-progress"><progress max={100} value={Number(value)} aria-hidden />{text}%</span>
  if (type === 'note-link') return path === undefined ? <>{linkOf(text).label}</> : <NoteLink value={text} path={path} />
  if (type === 'list') {
    return (
      <>
        {itemsOf(value).map((item, i) => (
          <Fragment key={item}>{i > 0 && ', '}{!isLink(item) ? item : path === undefined ? linkOf(item).label : <NoteLink value={item} path={path} />}</Fragment>
        ))}
      </>
    )
  }
  const url = safeUrl(text)
  if (type === 'url' && url !== null && path !== undefined) return <a className="property-link" href={url} target="_blank" rel="noreferrer">{text}</a>
  return <>{text}</>
}

/** vault で使われている値。候補を開いたときにだけ取る */
function useUsedValues(key: string, wanted: boolean): string[] {
  const [values, setValues] = useState<string[]>([])
  useEffect(() => {
    if (!wanted) return undefined
    let live = true
    apiJson<{ keys: PropertyKeyCount[] }>(propertiesApi.keys())
      .then(({ keys }) => { if (live) setValues(keys.find((item) => item.key === key)?.values ?? []) })
      .catch(() => { /* 候補が出ないだけ。打てば入る */ })
    return () => { live = false }
  }, [key, wanted])
  return values
}

const optionChoices = (values: readonly string[], options: readonly PropertyOption[] | undefined): Choice[] =>
  values.map((value) => ({ value, show: <OptionPill value={value} options={options} /> }))

/** 選択肢が決めてあるキーで新しい値を入れたら、次から選べるように足す */
function remember({ property, def, onDefine }: CellProps, added: readonly string[]): void {
  const options = def?.options ?? []
  const fresh = added.filter((value) => !options.some((option) => option.value === value))
  if (options.length > 0 && fresh.length > 0) onDefine(property.key, property.type, [...options, ...fresh.map((value) => ({ value }))])
}

const OptionsFooter = ({ onEditOptions }: CellProps): JSX.Element => (
  <button type="button" className="property-menu-footer" tabIndex={-1} onClick={onEditOptions}><Settings2 size={12} /> 選択肢を編集…</button>
)
const ClearFooter = ({ onClear }: { onClear: () => void }): JSX.Element => (
  <button type="button" className="property-menu-footer" tabIndex={-1} onClick={onClear}><X size={12} /> 値を空にする</button>
)

/** 1 つ選ぶ。押すと候補が開く */
export function SelectCell(props: CellProps): JSX.Element {
  const { property: { key, type, value }, def, onEdit } = props
  const [open, setOpen] = useState(false)
  // 選び終わったらボタンへ戻す (キーボードで続けられるように)。ほかを押して閉じたときは奪わない
  const [back, setBack] = useState(false)
  const used = useUsedValues(key, open && def?.options === undefined)
  const text = textOf(value)
  const choices = def?.options?.map((option) => option.value) ?? used
  const close = (toButton: boolean): void => { setBack(toButton); setOpen(false) }
  const put = (next: string): void => { close(true); if (next !== text) onEdit({ key, value: { type, value: next } }) }

  if (!open) {
    return (
      <button type="button" className="property-pick" autoFocus={back} aria-haspopup="listbox" aria-label={`${key} の値: ${text === '' ? '空' : text}`} onClick={() => { setOpen(true) }}>
        {text === '' ? <span className="property-empty">選ぶ…</span> : <OptionPill value={text} options={def?.options} />}
      </button>
    )
  }
  return (
    <Combo
      label={`${key} の値`}
      placeholder={text === '' ? '選ぶか、打って足す' : text}
      choices={optionChoices(text === '' || choices.includes(text) ? choices : [text, ...choices], def?.options)}
      pickFirst
      current={text}
      autoFocus
      createLabel={(typed) => `「${typed}」を足す`}
      onPick={(next) => { remember(props, [next]); put(next) }}
      onClose={close}
      footer={<>{text !== '' && <ClearFooter onClear={() => { put('') }} />}<OptionsFooter {...props} /></>}
    />
  )
}

/** いくつも持つもの (リスト・タグ・複数の選択肢)。1 つずつチップにする */
export function ListCell(props: CellProps): JSX.Element {
  const { property: { key, type, value }, def, path, onEdit } = props
  const { openTag, tags } = useShell()
  const picks = type === 'multi-select'
  const [touched, setTouched] = useState(false)
  const used = useUsedValues(key, picks && touched && def?.options === undefined)
  const items = itemsOf(value)
  const save = (next: string[]): void => { onEdit({ key, value: { type, value: next } }) }
  const add = (text: string): void => {
    const added = [...new Set(toList(text).map((item) => (type === 'tags' ? item.replace(/^#/, '') : item)))]
      .filter((item) => item !== '' && !items.includes(item))
    if (added.length === 0) return
    if (picks) remember(props, added)
    save([...items, ...added])
  }
  const known = type === 'tags' ? tags : picks ? def?.options?.map((option) => option.value) ?? used : []
  const rest = known.filter((item) => !items.includes(item))

  return (
    <>
      {items.map((item) => (
        <span key={item} className={`property-chip${picks ? ` property-pill is-${optionColor(item, def?.options)}` : ''}`}>
          {type === 'tags'
            ? <button type="button" className="property-chip-label" title={`#${item} で絞り込む`} onClick={() => { openTag(item) }}>#{item}</button>
            : type === 'list' && isLink(item) ? <NoteLink value={item} path={path} />
              : <span className="property-chip-label">{item}</span>}
          <button type="button" className="property-chip-remove" aria-label={`${item} を外す`} onClick={() => { save(items.filter((other) => other !== item)) }}>
            <X size={11} />
          </button>
        </span>
      ))}
      <span className="property-combo-slot" onFocus={() => { setTouched(true) }}>
        <Combo
          label={`${key} に追加`}
          placeholder="追加…"
          choices={type === 'tags' ? rest.map((tag) => ({ value: tag, show: `#${tag}` })) : optionChoices(rest, def?.options)}
          createLabel={(typed) => `「${typed}」を足す`}
          onPick={add}
          onLeave={add}
          onBackspace={() => { if (items.length > 0) save(items.slice(0, -1)) }}
          {...(picks ? { footer: <OptionsFooter {...props} /> } : {})}
        />
      </span>
    </>
  )
}

/** 星。今の数をもう一度押すと 0 に戻る */
export function StarCell({ property: { key, type, value }, onEdit }: CellProps): JSX.Element {
  const now = Number(value ?? 0)
  return (
    <span className="property-stars" role="group" aria-label={`${key} の値: ${String(now)} / ${String(STAR_MAX)}`}>
      {Array.from({ length: STAR_MAX }, (_, i) => i + 1).map((n) => (
        <button
          key={n}
          type="button"
          className={n <= now ? 'is-on' : ''}
          aria-pressed={n === now}
          aria-label={n === now ? '星を 0 にする' : `星を ${String(n)} にする`}
          onClick={() => { onEdit({ key, value: { type, value: n === now ? 0 : n } }) }}
        >
          <Star size={15} />
        </button>
      ))}
    </span>
  )
}

/** 進捗。動かしている間は見た目だけを変え、**離したときに 1 回だけ書く** */
export function ProgressCell({ property: { key, type, value }, onEdit }: CellProps): JSX.Element {
  const saved = Number(value ?? 0)
  const [draft, setDraft] = useState(saved)
  useEffect(() => { setDraft(saved) }, [saved])
  const commit = (): void => { if (draft !== saved) onEdit({ key, value: { type, value: draft } }) }
  return (
    <span className="property-progress">
      <input
        type="range"
        min={0}
        max={100}
        value={draft}
        aria-label={`${key} の値`}
        aria-valuetext={`${String(draft)}%`}
        onChange={(event) => { setDraft(Number(event.target.value)) }}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
      />
      {draft}%
    </span>
  )
}

/** URL とノートへのリンク。普段は押して開けるもの、鉛筆で直す */
export function LinkCell({ property: { key, type, value }, path, onEdit }: CellProps): JSX.Element {
  const { notes } = useShell()
  const [editing, setEditing] = useState(false)
  const text = textOf(value)
  const put = (next: string): void => { setEditing(false); if (next !== text) onEdit({ key, value: { type, value: next } }) }
  const choices = useMemo((): Choice[] => (type === 'note-link' && editing
    ? notes.filter((note) => !note.startsWith('system/')).map((note) => ({ value: preferredWikiTarget(note, notes), hint: note }))
    : []), [type, editing, notes])

  if (!editing) {
    const url = safeUrl(text)
    return (
      <>
        {text === '' ? <button type="button" className="property-pick" aria-label={`${key} の値: 空`} onClick={() => { setEditing(true) }}><span className="property-empty">{type === 'url' ? 'URL を入れる…' : 'ノートを選ぶ…'}</span></button>
          : type === 'note-link' ? <NoteLink value={text} path={path} />
            : url === null ? <span>{text}</span>
              : <a className="property-link" href={url} target="_blank" rel="noreferrer">{text}<ExternalLink size={11} /></a>}
        {text !== '' && <button type="button" className="property-remove" title={`${key} を直す`} aria-label={`${key} を直す`} onClick={() => { setEditing(true) }}><Pencil size={11} /></button>}
      </>
    )
  }
  if (type === 'url') {
    return (
      <input
        className="property-input"
        type="url"
        autoFocus
        defaultValue={text}
        placeholder="https://…"
        aria-label={`${key} の値`}
        onBlur={(event) => { put(event.target.value.trim()) }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur()
          if (event.key === 'Escape') { event.stopPropagation(); setEditing(false) }
        }}
      />
    )
  }
  return (
    <Combo
      label={`${key} の値`}
      placeholder={text === '' ? 'ノートを探す' : linkOf(text).label}
      choices={choices}
      pickFirst
      current={linkOf(text).target}
      autoFocus
      createLabel={(typed) => `「${typed}」へのリンクにする (まだ無いノート)`}
      onPick={(next) => { put(`[[${next.replace(/^\[\[|\]\]$/g, '')}]]`) }}
      onClose={() => { setEditing(false) }}
      {...(text === '' ? {} : { footer: <ClearFooter onClear={() => { put('') }} /> })}
    />
  )
}

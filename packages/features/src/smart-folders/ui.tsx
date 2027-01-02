import { useEffect, useId, useState, useSyncExternalStore, type DragEvent, type JSX } from 'react'
import {
  ArrowDown, ArrowUp, Bookmark, CalendarDays, ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, Clock, FilePlus2, FileText,
  Flame, Folder, FolderSearch, Hash, Inbox, List, MoreHorizontal, Pencil, Pin, PinOff, Plus, Search, SquareCheck, Star, Trash2, X,
  type LucideIcon,
} from 'lucide-react'
import { apiJson, type TreeNode } from '@loamium/ui/src/api'
import { ContextMenu, menuPointOf, useMenuTrigger, type MenuItem, type MenuPoint } from '@loamium/ui/src/components/ContextMenu'
import { ConfirmDialog, Dialog, NameDialog } from '@loamium/ui/src/components/Dialog'
import { DefinitionList } from '@loamium/ui/src/components/DefinitionList'
import { defineUiFeature, useShell } from '@loamium/ui/src/feature'
import { useIsTouch } from '@loamium/ui/src/use-media'
import { useVaultRevision } from '@loamium/ui/src/vault-events'
import { ICON_NAMES, isNotePin, smartFoldersApi, type SmartFolder, type SmartFolderInput, type SmartFolderResult } from './contract'
import { choiceOf, hasCount, nameOf, pinTarget, queryOf, reordered, WAYS, type Choice } from './presets'

/**
 * スマートフォルダ (task #25)。
 *
 * **普通のフォルダと同じ操作語彙で開ける**: 行を押すと中身がその場に出る。
 * 一覧の画面・編集・削除は行のメニューから。ただし**物理ツリーには混ぜない** (別のタブに置く) — ツリーの行は
 * 「ディスクにこう置かれている」の写像で、移動やドラッグはパスを意味する。
 * 条件で集まるものを同じ見た目で混ぜると、その意味が定義できなくなる。
 *
 * 中身は dataview と同じクエリか、ピン留めしたノート・フォルダ (task #59)。選んでいるフォルダはこの機能が持つ
 * (何を見せるかは機能、画面を前に出しているかはシェル)。
 */

let folders: SmartFolder[] = []
let opened: string | null = null
/** 開いているメニューとダイアログ。サイドバーの外 (画面全体) に描くのでここに持つ */
let menu: { folder: SmartFolder; at: MenuPoint } | null = null
let dialog: { kind: 'create' } | { kind: 'edit' | 'delete' | 'note'; folder: SmartFolder; inSettings?: true } | null = null
/** ほかのタブから操作したときの知らせ (一覧が見えていないので、結果を言葉で返す) */
let notice: string | null = null
/** ドラッグしている行と、いま落とすと入る場所 */
let drag: { id: string; over: { id: string; after: boolean } | null } | null = null
/** 展開しているフォルダと、その中身 */
const expanded = new Set<string>()
const contents = new Map<string, SmartFolderResult>()

const listeners = new Set<() => void>()
const publish = (): void => { for (const listener of listeners) listener() }
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

async function refresh(): Promise<void> {
  try {
    folders = (await apiJson<{ folders: SmartFolder[] }>(smartFoldersApi.list())).folders
    publish()
  } catch {
    // 取れないだけ。他の機能は動く
  }
}

/** 開いているものを数え直す。届くまで前の中身を出しておく */
const reload = (): void => { for (const id of expanded) void load(id) }

async function load(id: string): Promise<void> {
  try {
    contents.set(id, await apiJson<SmartFolderResult>(smartFoldersApi.run(id)))
  } catch {
    // 下で「読めません」を出す
  }
  publish()
}

function toggle(id: string): void {
  if (expanded.has(id)) expanded.delete(id)
  else {
    expanded.add(id)
    // 開くたびに数え直す (索引を持たないので、常にいまの vault が出る)
    void load(id)
  }
  publish()
}

function toggleAll(open: boolean): void {
  expanded.clear()
  if (open) for (const { id } of folders.filter((folder) => !isNotePin(folder))) { expanded.add(id); void load(id) }
  publish()
}

function open(id: string | null): void {
  opened = id
  publish()
}

function show(next: { menu?: typeof menu; dialog?: typeof dialog }): void {
  notice = null
  if (next.menu !== undefined) menu = next.menu
  if (next.dialog !== undefined) dialog = next.dialog
  publish()
}

const say = (text: string | null): void => { notice = text; publish() }
const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : '変えられませんでした')

async function save(input: SmartFolderInput): Promise<void> {
  await apiJson<SmartFolder>(smartFoldersApi.save(), {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
  })
  await refresh()
  if (input.id !== undefined && expanded.has(input.id)) await load(input.id)
}

/** 並べ替える。先に画面を動かし、断られたら元に戻す */
function arrange(ids: readonly string[]): void {
  if (ids.every((id, index) => folders[index]?.id === id)) return
  folders = ids.flatMap((id) => folders.find((folder) => folder.id === id) ?? [])
  publish()
  apiJson(smartFoldersApi.order(), {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids }),
  }).catch((error: unknown) => { say(reasonOf(error)) }).finally(() => { void refresh() })
}

async function pin(node: TreeNode): Promise<void> {
  try {
    await save({ pin: node.path })
    say(`「${node.name.replace(/\.md$/i, '')}」をスマートにピン留めしました`)
  } catch (error: unknown) { say(reasonOf(error)) }
}

/** 消すのは定義だけ。ピンはまた付けられるので確認しない */
async function unpin(folder: SmartFolder): Promise<void> {
  try {
    await apiJson(smartFoldersApi.remove(folder.id), { method: 'DELETE' })
    say(`「${folder.name}」のピン留めを外しました`)
  } catch (error: unknown) { say(reasonOf(error)) }
  await refresh()
}

const ICONS: Record<(typeof ICON_NAMES)[number], LucideIcon> = {
  bookmark: Bookmark, calendar: CalendarDays, 'check-square': SquareCheck, clock: Clock, 'file-text': FileText, flame: Flame, folder: Folder,
  hash: Hash, inbox: Inbox, list: List, pin: Pin, search: Search, star: Star,
}
const isIconName = (name: string): name is keyof typeof ICONS => Object.hasOwn(ICONS, name)
/** 絵文字はそのまま出す (旧版で書けた)。知らない名前は既定の絵にする */
const isEmoji = (icon: string): boolean => /\p{Extended_Pictographic}/u.test(icon)

function FolderIcon({ folder }: { folder: Pick<SmartFolder, 'icon' | 'pin'> }): JSX.Element {
  const icon = folder.icon ?? ''
  if (isEmoji(icon)) return <span className="smart-emoji" aria-hidden="true">{icon}</span>
  const Icon = isIconName(icon) ? ICONS[icon] : folder.pin === undefined ? FolderSearch : folder.pin.endsWith('.md') ? FileText : Folder
  return <Icon size={14} />
}

/** ツリーのドラッグとは別の名前にして、互いに落とせないようにする */
const DRAG_TYPE = 'application/x-loamium-smart-folder'

const useStore = <T,>(read: () => T): T => useSyncExternalStore(subscribe, read)

/** サイドバーの一覧。フォルダのように開ける */
function FolderList(): JSX.Element {
  const list = useStore(() => folders)
  const revision = useVaultRevision()
  useEffect(reload, [revision])

  if (list.length === 0) return <p className="sidebar-empty">スマートフォルダはまだありません。右上の + から作れます。</p>
  return <ul className="tree-list">{list.map((folder) => <SmartRow key={folder.id} folder={folder} />)}</ul>
}

/** 行をつかんで並べ替える。同じことはメニューの「上へ」「下へ」でもできる */
function useRowDrag(id: string): { className: string; handlers: Record<string, unknown> } {
  const dragged = useStore(() => drag?.id === id)
  const over = useStore(() => (drag?.over?.id === id ? (drag.over.after ? 'after' : 'before') : null))
  // 指では長押しがメニューなので、ドラッグと取り合わせない
  const canDrag = !useIsTouch()
  const aim = (next: NonNullable<typeof drag>['over']): void => {
    if (drag === null || (drag.over?.id === next?.id && drag.over?.after === next?.after)) return
    drag = { ...drag, over: next }
    publish()
  }
  return {
    className: `${dragged ? ' is-dragged' : ''}${over === null ? '' : ` is-drop-${over}`}`,
    handlers: !canDrag ? {} : {
      draggable: true,
      onDragStart: (event: DragEvent) => {
        event.dataTransfer.setData(DRAG_TYPE, id)
        event.dataTransfer.effectAllowed = 'move'
        // ⚠️ この場で DOM を変えると Chrome がドラッグをやめるので、始まったあとに描く
        setTimeout(() => { drag = { id, over: null }; publish() }, 0)
      },
      onDragEnd: () => { setTimeout(() => { drag = null; publish() }, 0) },
      onDragOver: (event: DragEvent) => {
        if (drag === null) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'move'
        const box = event.currentTarget.getBoundingClientRect()
        aim(drag.id === id ? null : { id, after: event.clientY > box.top + box.height / 2 })
      },
      onDragLeave: () => { if (drag?.over?.id === id) aim(null) },
      onDrop: (event: DragEvent) => {
        if (drag === null) return
        event.preventDefault()
        const { id: moving, over: to } = drag
        drag = null
        publish()
        if (to !== null) arrange(reordered(folders.map((folder) => folder.id), moving, to.id, to.after))
      },
    },
  }
}

function ListActions(): JSX.Element {
  return (
    <>
      <button type="button" className="icon-button" title="すべて展開" aria-label="すべて展開" onClick={() => { toggleAll(true) }}>
        <ChevronsUpDown size={15} />
      </button>
      <button type="button" className="icon-button" title="すべて折りたたむ" aria-label="すべて折りたたむ" onClick={() => { toggleAll(false) }}>
        <ChevronsDownUp size={15} />
      </button>
      <button
        type="button"
        className="icon-button"
        title="スマートフォルダを作る"
        aria-label="スマートフォルダを作る"
        onClick={() => { show({ dialog: { kind: 'create' } }) }}
      >
        <Plus size={16} />
      </button>
    </>
  )
}

function SmartRow({ folder }: { folder: SmartFolder }): JSX.Element {
  const isOpen = useStore(() => expanded.has(folder.id))
  const found = useStore(() => contents.get(folder.id))
  const { openNote, currentPath } = useShell()
  const isNote = isNotePin(folder)
  const row = useRowDrag(folder.id)
  const openMenu = (at: MenuPoint): void => { show({ menu: { folder, at } }) }
  const trigger = useMenuTrigger(openMenu)

  return (
    <li>
      <div className={`tree-row${row.className}`} {...row.handlers} {...trigger}>
        <button
          type="button"
          className="tree-label"
          title={folder.pin ?? folder.query}
          {...(isNote ? { 'aria-current': folder.pin === currentPath } : { 'aria-expanded': isOpen })}
          onClick={() => { if (isNote && folder.pin !== undefined) openNote(folder.pin); else toggle(folder.id) }}
        >
          {!isNote && (isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />)}
          <FolderIcon folder={folder} />
          <span className="tree-name">{folder.name}</span>
          {isOpen && found?.result !== undefined && <span className="tree-count">{found.result.rows.length}</span>}
        </button>
        <button
          type="button"
          className="icon-button"
          title={`${folder.name} の操作`}
          aria-label={`${folder.name} の操作`}
          aria-haspopup="menu"
          onClick={(event) => { openMenu(menuPointOf(event)) }}
        >
          <MoreHorizontal size={15} />
        </button>
      </div>
      {isOpen && !isNote && (
        <ul className="tree-children">
          {found === undefined && <li className="tree-note">数えています…</li>}
          {found?.error !== undefined && <li className="tree-note is-flag">{found.error}</li>}
          {found?.result?.rows.length === 0 && <li className="tree-note">当てはまるものはありません</li>}
          {found?.result?.rows.map((row) => (
            <li key={`${row.path}:${String(row.task?.line ?? 0)}`} className="tree-row">
              <button
                type="button"
                className="tree-label"
                aria-current={row.path === currentPath}
                onClick={() => { openNote(row.path) }}
                title={row.path}
              >
                <FileText size={14} />
                <span className="tree-name">{row.task?.text ?? row.title}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </li>
  )
}

function Overlay(): JSX.Element | null {
  const currentMenu = useStore(() => menu)
  const currentDialog = useStore(() => dialog)
  const text = useStore(() => notice)
  const { createEntry } = useShell()
  const revision = useVaultRevision()
  // ツリーのメニュー (ピン留めしてあるか) にも使うので、一覧のタブを開いていなくても読む
  useEffect(() => { void refresh() }, [revision])
  const close = (): void => { show({ dialog: null }) }

  if (currentMenu !== null) return <RowMenu {...currentMenu} />
  if (currentDialog === null) return text === null ? null : <Notice text={text} />
  if (currentDialog.kind === 'create') return <FolderDialog onClose={close} />
  const { folder } = currentDialog
  if (currentDialog.kind === 'edit') return <FolderDialog folder={folder} onClose={close} />
  if (currentDialog.kind === 'note') {
    return (
      <NameDialog
        title="新規ノート"
        sub={`${folder.pin ?? ''} に作ります。`}
        initial=""
        placeholder="ノート名"
        confirmLabel="作成"
        onClose={close}
        onConfirm={(name) => { close(); createEntry(folder.pin ?? '', name, 'note') }}
      />
    )
  }
  return <DeleteDialog folder={folder} inSettings={currentDialog.inSettings === true} onClose={close} />
}

function RowMenu({ folder, at }: { folder: SmartFolder; at: MenuPoint }): JSX.Element {
  const { openNote, openFeatureView, dismiss } = useShell()
  const list = useStore(() => folders)
  const index = list.findIndex((item) => item.id === folder.id)
  const ids = list.map((item) => item.id)
  const { pin: target } = folder
  const beside = (step: 1 | -1): MenuItem[] => {
    const other = list[index + step]
    return index < 0 || other === undefined ? [] : [{
      label: step === -1 ? '上へ移動' : '下へ移動',
      icon: step === -1 ? <ArrowUp size={14} /> : <ArrowDown size={14} />,
      run: () => { arrange(reordered(ids, folder.id, other.id, step === 1)) },
    }]
  }
  const moves = [...beside(-1), ...beside(1)]
  const items: MenuItem[] = [
    isNotePin(folder)
      ? { label: '開く', icon: <FileText size={14} />, run: () => { openNote(target ?? '') } }
      : {
          label: '一覧で開く',
          icon: <List size={14} />,
          run: () => { open(folder.id); openFeatureView('smartFolders'); dismiss() },
        },
    ...(target === undefined || isNotePin(folder) ? [] : [
      { label: 'このフォルダに新規ノート', icon: <FilePlus2 size={14} />, run: () => { show({ dialog: { kind: 'note', folder } }) } },
    ]),
    { label: target === undefined ? '条件やアイコンを直す…' : '名前やアイコンを直す…', icon: <Pencil size={14} />, run: () => { show({ dialog: { kind: 'edit', folder } }) } },
    ...(moves.length === 0 ? [] : ['separator' as const, ...moves]),
    'separator',
    target === undefined
      ? { label: '削除…', icon: <Trash2 size={14} />, danger: true, run: () => { show({ dialog: { kind: 'delete', folder } }) } }
      : { label: 'ピン留めを外す', icon: <PinOff size={14} />, run: () => { void unpin(folder) } },
  ]
  return <ContextMenu at={at} label={`${folder.name} の操作`} onClose={() => { show({ menu: null }) }} items={items} />
}

const NOTICE_MS = 4000

function Notice({ text }: { text: string }): JSX.Element {
  useEffect(() => {
    const timer = setTimeout(() => { say(null) }, NOTICE_MS)
    return () => { clearTimeout(timer) }
  }, [text])
  return (
    <div className="notice" role="status">
      <span>{text}</span>
      <button type="button" className="icon-button" aria-label="閉じる" onClick={() => { say(null) }}><X size={14} /></button>
    </div>
  )
}

function DeleteDialog({ folder, inSettings, onClose }: { folder: SmartFolder; inSettings: boolean; onClose: () => void }): JSX.Element {
  const { openFeatureView } = useShell()
  return (
    <ConfirmDialog
      title="スマートフォルダを削除"
      sub={folder.name}
      message="条件だけを削除します。集まっていたノートは消えません。"
      confirmLabel="削除する"
      onClose={onClose}
      onConfirm={() => {
        onClose()
        void apiJson(smartFoldersApi.remove(folder.id), { method: 'DELETE' }).then(() => {
          if (opened === folder.id) {
            open(null)
            // 設定の画面から消したときは、そのまま設定に残る
            if (!inSettings) openFeatureView(null)
          }
          void refresh()
        }, () => { /* 残ったまま見えるので、もう一度押せる */ })
      }}
    />
  )
}

const foldersIn = (nodes: readonly TreeNode[]): string[] =>
  nodes.flatMap((node) => (node.type === 'folder' ? [node.path, ...foldersIn(node.children ?? [])] : []))

/** 作る / 直すダイアログ。集め方を選べば、クエリを知らなくても作れる */
function FolderDialog({ folder, onClose }: { folder?: SmartFolder; onClose: () => void }): JSX.Element {
  const { notes, tags, tree } = useShell()
  const [choice, setChoice] = useState(() => choiceOf(folder))
  // ピンの名前は、先の名前と違うときだけ定義にある。同じなら空にして、付いていくことが見えるようにする
  const [name, setName] = useState(folder === undefined || folder.name === nameOf(choiceOf(folder)) ? '' : folder.name)
  const [icon, setIcon] = useState(folder?.icon ?? '')
  const [error, setError] = useState<string | null>(null)
  const listId = useId()
  const change = (next: Partial<Choice>): void => { setChoice({ ...choice, ...next }); setError(null) }
  const { way } = choice
  const query = queryOf(choice)
  const auto = nameOf(choice)
  const pinFolders = way === 'pin' ? foldersIn(tree) : []
  const suggestions = way === 'tag' ? tags : way === 'pin' ? [...pinFolders.map((path) => `${path}/`), ...notes] : []
  const filled = way === 'pin' ? choice.pin.trim() !== '' : query !== null && (name.trim() !== '' || auto !== '')

  const submit = (): void => {
    const target = way === 'pin' ? pinTarget(choice.pin, notes, pinFolders) : null
    if (way === 'pin' && target === null) { setError(`見つかりません: ${choice.pin.trim()}`); return }
    const title = name.trim() === '' ? auto : name.trim()
    if (way !== 'pin' && folders.some((item) => item.id !== folder?.id && item.name === title)) {
      setError(`「${title}」という名前は、もう使っています。別の名前を付けてください。`)
      return
    }
    save({
      ...(folder === undefined ? {} : { id: folder.id }),
      ...(target === null ? { name: title, query: query ?? '' } : { pin: target, ...(name.trim() === '' ? {} : { name: title }) }),
      ...(icon === (folder?.icon ?? '') ? {} : { icon }),
    }).then(onClose, (cause: unknown) => {
      // 壊れたクエリは保存されない。理由をその場に出す
      setError(cause instanceof Error ? cause.message : '保存できませんでした')
    })
  }

  return (
    <Dialog
      title={folder === undefined ? 'スマートフォルダを作る' : 'スマートフォルダを直す'}
      sub="条件に当てはまるノートを集めるか、よく使うノートやフォルダをピン留めします。"
      onClose={onClose}
    >
      <form onSubmit={(event) => { event.preventDefault(); if (filled) submit() }}>
        <label className="dialog-field">
          <span>集め方</span>
          <select autoFocus value={way} onChange={(e) => { change({ way: e.target.value as Choice['way'], query: query ?? choice.query }) }}>
            {WAYS.map((item) => <option key={item.way} value={item.way}>{item.label}</option>)}
          </select>
        </label>
        {hasCount(way) && (
          <label className="dialog-field">
            <span>件数</span>
            <input type="number" min={1} max={999} value={choice.count} onChange={(e) => { change({ count: e.target.valueAsNumber || 1 }) }} />
          </label>
        )}
        {way === 'tag' && (
          <label className="dialog-field">
            <span>タグ</span>
            <input type="text" list={listId} placeholder="仕事" value={choice.tag} onChange={(e) => { change({ tag: e.target.value }) }} />
          </label>
        )}
        {way === 'pin' ? (
          <label className="dialog-field">
            <span>ノートかフォルダ</span>
            <input type="text" list={listId} placeholder="フォルダ/ か フォルダ/ノート" value={choice.pin} onChange={(e) => { change({ pin: e.target.value }) }} />
          </label>
        ) : (
          <label className="dialog-field">
            <span>クエリ{way === 'query' ? ' (書き方は dataview と同じ)' : ' (書き換えると「条件を自分で書く」になります)'}</span>
            <textarea
              className="mono"
              rows={2}
              spellCheck={false}
              value={way === 'query' ? choice.query : query ?? ''}
              onChange={(e) => { change({ way: 'query', query: e.target.value }) }}
            />
          </label>
        )}
        <datalist id={listId}>{suggestions.map((item) => <option key={item} value={item} />)}</datalist>
        <label className="dialog-field">
          <span>名前</span>
          <input type="text" value={name} placeholder={auto} onChange={(e) => { setName(e.target.value); setError(null) }} />
        </label>
        <IconPicker icon={icon} pin={way === 'pin' ? choice.pin : undefined} onPick={setIcon} />
        {error !== null && <p className="dialog-error" role="alert">{error}</p>}
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose}>キャンセル</button>
          <button type="submit" className="btn is-primary" disabled={!filled}>保存</button>
        </div>
      </form>
    </Dialog>
  )
}

const ICON_LABELS: Record<keyof typeof ICONS, string> = {
  clock: '時計', calendar: 'カレンダー', flame: '炎', 'check-square': 'チェック', star: '星', bookmark: 'しおり', hash: 'ハッシュ', inbox: '受信箱',
  folder: 'フォルダ', 'file-text': 'ノート', list: 'リスト', search: '検索', pin: 'ピン',
}

function IconPicker({ icon, pin: target, onPick }: { icon: string; pin: string | undefined; onPick: (icon: string) => void }): JSX.Element {
  const group = useId()
  // 絵文字や知らない名前が書いてあれば、それも選択肢に残す (開いただけで失わない)
  const [own] = useState(icon)
  const names = ['', ...(own === '' || isIconName(own) ? [] : [own]), ...ICON_NAMES]
  return (
    <fieldset className="dialog-field icon-picker">
      <legend>アイコン</legend>
      {names.map((item) => {
        const label = item === '' ? '既定' : isIconName(item) ? ICON_LABELS[item] : item
        return (
          <label key={item} title={label}>
            <input type="radio" name={group} aria-label={label} checked={item === icon} onChange={() => { onPick(item) }} />
            {item === '' ? '既定' : <FolderIcon folder={{ icon: item, ...(target === undefined ? {} : { pin: target }) }} />}
          </label>
        )
      })}
    </fieldset>
  )
}

/** 設定の画面の「スマートフォルダ」(task #86)。サイドバーと同じ一覧・同じダイアログを使う */
function FoldersSettings(): JSX.Element {
  const { mode } = useShell()
  const list = useStore(() => folders)
  const ids = list.map(({ id }) => id)
  const step = (index: number, by: 1 | -1, name: string): JSX.Element => {
    const other = ids[index + by]
    const label = by === -1 ? '上へ移動' : '下へ移動'
    return (
      <button
        type="button"
        className="icon-button"
        aria-label={`${name} を${label}`}
        title={label}
        disabled={other === undefined}
        onClick={() => { arrange(reordered(ids, ids[index] ?? '', other ?? '', by === 1)) }}
      >
        {by === -1 ? <ArrowUp size={15} /> : <ArrowDown size={15} />}
      </button>
    )
  }
  return (
    <fieldset className="settings-fields" disabled={mode !== 'full'}>
      <DefinitionList
        label="スマートフォルダ"
        empty="まだありません。作ると、左のスマートのタブに並びます"
        rows={list.map((folder, index) => ({
          id: folder.id,
          icon: <FolderIcon folder={folder} />,
          name: folder.name,
          sub: folder.pin === undefined ? folder.query : `ピン留め: ${folder.pin}`,
          actions: (
            <>
              {step(index, -1, folder.name)}
              {step(index, 1, folder.name)}
              <button type="button" className="btn" aria-label={`${folder.name} を編集`} onClick={() => { show({ dialog: { kind: 'edit', folder } }) }}>編集</button>
              {folder.pin === undefined
                ? <button type="button" className="icon-button" aria-label={`${folder.name} を削除`} title="削除" onClick={() => { show({ dialog: { kind: 'delete', folder, inSettings: true } }) }}><Trash2 size={15} /></button>
                : <button type="button" className="icon-button" aria-label={`${folder.name} のピン留めを外す`} title="ピン留めを外す" onClick={() => { void unpin(folder) }}><PinOff size={15} /></button>}
            </>
          ),
        }))}
      />
      <button type="button" className="btn" onClick={() => { show({ dialog: { kind: 'create' } }) }}><Plus size={14} />スマートフォルダを作る</button>
    </fieldset>
  )
}

/** 一覧の画面 (件数が多いとき) */
function FolderView(): JSX.Element {
  const id = useStore(() => opened)
  // 条件を直すと一覧も変わるので、定義が入れ替わったら取り直す
  const folder = useStore(() => folders.find((item) => item.id === id))
  const { openNote, openFeatureView } = useShell()
  const [found, setFound] = useState<SmartFolderResult | null>(null)
  const revision = useVaultRevision()

  useEffect(() => { setFound(null) }, [id])
  useEffect(() => {
    if (id === null) return undefined
    let live = true
    apiJson<SmartFolderResult>(smartFoldersApi.run(id))
      .then((body) => { if (live) setFound(body) }, () => { if (live) setFound(null) })
    return () => { live = false }
  }, [id, folder?.query, folder?.pin, revision])

  if (id === null || folder === undefined) return <p className="empty">スマートフォルダを選んでください</p>

  return (
    <div className="search-page">
      <header className="search-bar">
        <strong className="smart-title">{folder.name}</strong>
        <code className="smart-query">{folder.pin ?? folder.query}</code>
        <span className="search-count">{found?.result === undefined ? '' : `${String(found.result.rows.length)} 件`}</span>
        <button type="button" className="btn" onClick={() => { show({ dialog: { kind: 'edit', folder } }) }}>直す</button>
        <button type="button" className="btn" onClick={() => { open(null); openFeatureView(null) }}>閉じる</button>
      </header>
      {found === null && <p className="search-empty">数えています…</p>}
      {found?.error !== undefined && <p className="search-empty is-flag">{found.error}</p>}
      {found?.result?.rows.length === 0 && <p className="search-empty">当てはまるものはありません</p>}
      <ul className="search-results">
        {found?.result?.rows.map((row) => (
          <li key={`${row.path}:${String(row.task?.line ?? 0)}`}>
            <button type="button" className="search-result" onClick={() => { openNote(row.path) }}>
              <span className="search-result-top">
                <span className="search-result-title">{row.task?.text ?? row.title}</span>
                <span className="search-result-path">{row.path}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

export default defineUiFeature({
  name: 'smartFolders',
  requires: 'smartFolders',
  sidebarView: { tab: 'smart', actions: () => <ListActions />, render: () => <FolderList /> },
  overlay: () => <Overlay />,
  settings: [
    { id: 'smart-folders', title: 'スマートフォルダ', icon: <FolderSearch size={16} />, sub: '条件で集めたノートや、ピン留めしたものです。左のスマートのタブに、この順で並びます。', render: () => <FoldersSettings /> },
  ],
  entryMenu: (node) => {
    if (node.type === 'file') return []
    const pinned = folders.find((folder) => folder.pin === node.path)
    return [pinned === undefined
      ? { label: 'スマートにピン留め', icon: <Pin size={14} />, run: () => { void pin(node) } }
      : { label: 'ピン留めを外す', icon: <PinOff size={14} />, run: () => { void unpin(pinned) } }]
  },
  view: {
    title: 'スマートフォルダ',
    match: (route) => route.feature === 'smartFolders' && opened !== null,
    render: () => <FolderView />,
  },
  commands: (shell) => [
    {
      id: 'smart-folders.close',
      title: 'スマートフォルダを閉じる',
      hidden: opened === null,
      run: () => { open(null); shell.openFeatureView(null); shell.dismiss() },
    },
  ],
})

import { useEffect, useState, useSyncExternalStore, type JSX } from 'react'
import {
  Bookmark, CalendarDays, ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, Clock, FileText, Flame, Folder,
  FolderSearch, Hash, Inbox, List, MoreHorizontal, Pencil, Plus, Star, Trash2, type LucideIcon,
} from 'lucide-react'
import { apiJson } from '@loamium/ui/src/api'
import { ContextMenu, menuPointOf, useMenuTrigger, type MenuPoint } from '@loamium/ui/src/components/ContextMenu'
import { ConfirmDialog, Dialog } from '@loamium/ui/src/components/Dialog'
import { defineUiFeature, useShell } from '@loamium/ui/src/feature'
import { useVaultRevision } from '@loamium/ui/src/vault-events'
import { smartFoldersApi, type SmartFolder, type SmartFolderResult } from './contract'

/**
 * スマートフォルダ (task #25)。
 *
 * **普通のフォルダと同じ操作語彙で開ける**: 行を押すと中身がその場に出る。
 * 一覧の画面・編集・削除は行のメニューから。ただし**物理ツリーには混ぜない** (別のタブに置く) — ツリーの行は
 * 「ディスクにこう置かれている」の写像で、移動やドラッグはパスを意味する。
 * 条件で集まるものを同じ見た目で混ぜると、その意味が定義できなくなる。
 *
 * 中身は dataview と同じクエリ。選んでいるフォルダはこの機能が持つ
 * (何を見せるかは機能、画面を前に出しているかはシェル)。
 */

let folders: SmartFolder[] = []
let opened: string | null = null
/** 開いているメニューとダイアログ。サイドバーの外 (画面全体) に描くのでここに持つ */
let menu: { folder: SmartFolder; at: MenuPoint } | null = null
let dialog: { kind: 'create' } | { kind: 'edit' | 'delete'; folder: SmartFolder } | null = null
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
    // 開いているものは数え直す。届くまで前の中身を出しておく
    await Promise.all([...expanded].map(load))
  } catch {
    // 取れないだけ。他の機能は動く
  }
}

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
  if (open) for (const { id } of folders) { expanded.add(id); void load(id) }
  publish()
}

function open(id: string | null): void {
  opened = id
  publish()
}

function show(next: { menu?: typeof menu; dialog?: typeof dialog }): void {
  if (next.menu !== undefined) menu = next.menu
  if (next.dialog !== undefined) dialog = next.dialog
  publish()
}

/** YAML の `icon:` に書ける名前。知らない名前は既定の絵にする */
const ICONS: Record<string, LucideIcon> = {
  bookmark: Bookmark, calendar: CalendarDays, clock: Clock, flame: Flame, folder: Folder,
  hash: Hash, inbox: Inbox, list: List, star: Star,
}
const iconOf = (folder: SmartFolder): LucideIcon => ICONS[folder.icon ?? ''] ?? FolderSearch

const useStore = <T,>(read: () => T): T => useSyncExternalStore(subscribe, read)

/** サイドバーの一覧。フォルダのように開ける */
function FolderList(): JSX.Element {
  const list = useStore(() => folders)
  const revision = useVaultRevision()
  useEffect(() => { void refresh() }, [revision])

  if (list.length === 0) return <p className="sidebar-empty">スマートフォルダはまだありません。右上の + から作れます。</p>
  return <ul className="tree-list">{list.map((folder) => <SmartRow key={folder.id} folder={folder} />)}</ul>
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
  const Icon = iconOf(folder)
  const openMenu = (at: MenuPoint): void => { show({ menu: { folder, at } }) }
  const trigger = useMenuTrigger(openMenu)

  return (
    <li>
      <div className="tree-row" {...trigger}>
        <button type="button" className="tree-label" aria-expanded={isOpen} title={folder.query} onClick={() => { toggle(folder.id) }}>
          {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          <Icon size={14} />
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
      {isOpen && (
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
  const { openFeatureView, dismiss } = useShell()
  const close = (): void => { show({ dialog: null }) }

  if (currentMenu !== null) {
    const { folder, at } = currentMenu
    return (
      <ContextMenu
        at={at}
        label={`${folder.name} の操作`}
        onClose={() => { show({ menu: null }) }}
        items={[
          {
            label: '一覧で開く',
            icon: <List size={14} />,
            run: () => { open(folder.id); openFeatureView('smartFolders'); dismiss() },
          },
          { label: '条件を直す…', icon: <Pencil size={14} />, run: () => { show({ dialog: { kind: 'edit', folder } }) } },
          'separator',
          { label: '削除…', icon: <Trash2 size={14} />, danger: true, run: () => { show({ dialog: { kind: 'delete', folder } }) } },
        ]}
      />
    )
  }
  if (currentDialog === null) return null
  if (currentDialog.kind === 'create') return <FolderDialog onClose={close} />
  const { folder } = currentDialog
  if (currentDialog.kind === 'edit') return <FolderDialog folder={folder} onClose={close} />
  return (
    <ConfirmDialog
      title="スマートフォルダを削除"
      sub={folder.name}
      message="条件だけを削除します。集まっていたノートは消えません。"
      confirmLabel="削除する"
      onClose={close}
      onConfirm={() => {
        close()
        void apiJson(smartFoldersApi.remove(folder.id), { method: 'DELETE' }).then(() => {
          if (opened === folder.id) { open(null); openFeatureView(null) }
          void refresh()
        }, () => { /* 残ったまま見えるので、もう一度押せる */ })
      }}
    />
  )
}

/** 作る / 直すダイアログ。クエリは dataview と同じ文字列 */
function FolderDialog({ folder, onClose }: { folder?: SmartFolder; onClose: () => void }): JSX.Element {
  const [name, setName] = useState(folder?.name ?? '')
  const [query, setQuery] = useState(folder?.query ?? 'LIST FROM #')
  const [error, setError] = useState<string | null>(null)

  const save = (): void => {
    apiJson<SmartFolder>(smartFoldersApi.save(), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...(folder === undefined ? {} : { id: folder.id }), name, query }),
    }).then(() => { onClose(); void refresh() }, (cause: unknown) => {
      // 壊れたクエリは保存されない。理由をその場に出す
      setError(cause instanceof Error ? cause.message : '保存できませんでした')
    })
  }

  return (
    <Dialog
      title={folder === undefined ? 'スマートフォルダを作る' : 'スマートフォルダの条件を直す'}
      sub="条件に当てはまるノートが集まります。書き方は dataview のクエリと同じです。"
      onClose={onClose}
    >
      <label className="dialog-field">
        <span>名前</span>
        <input type="text" autoFocus value={name} onChange={(e) => { setName(e.target.value) }} />
      </label>
      <label className="dialog-field">
        <span>クエリ</span>
        <textarea className="mono" rows={3} spellCheck={false} value={query} onChange={(e) => { setQuery(e.target.value) }} />
      </label>
      {error !== null && <p className="dialog-error" role="alert">{error}</p>}
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={onClose}>キャンセル</button>
        <button type="button" className="btn is-primary" disabled={name.trim() === ''} onClick={save}>保存</button>
      </div>
    </Dialog>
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
  }, [id, folder?.query, revision])

  if (id === null || folder === undefined) return <p className="empty">スマートフォルダを選んでください</p>

  return (
    <div className="search-page">
      <header className="search-bar">
        <strong className="smart-title">{folder.name}</strong>
        <code className="smart-query">{folder.query}</code>
        <span className="search-count">{found?.result === undefined ? '' : `${String(found.result.rows.length)} 件`}</span>
        <button type="button" className="btn" onClick={() => { show({ dialog: { kind: 'edit', folder } }) }}>条件を直す</button>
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

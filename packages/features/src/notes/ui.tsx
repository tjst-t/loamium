import { useEffect, useMemo, useState, type DragEvent, type JSX } from 'react'
import {
  ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, Clock, CopyPlus, FilePlus2, FileText, Folder, FolderInput, FolderPlus,
  MoreHorizontal, Paperclip, Pencil, Trash2,
} from 'lucide-react'
import { fetchModifiedAt, type TreeNode } from '@loamium/ui/src/api'
import { ContextMenu, menuPointOf, useMenuTrigger, type MenuItem, type MenuPoint } from '@loamium/ui/src/components/ContextMenu'
import { ConfirmDialog, NameDialog } from '@loamium/ui/src/components/Dialog'
import { PanelSection } from '@loamium/ui/src/components/PanelSection'
import { defineUiFeature, useShell } from '@loamium/ui/src/feature'
import { useIsTouch } from '@loamium/ui/src/use-media'
import { useVaultRevision } from '@loamium/ui/src/vault-events'
import { splitFrontmatter } from '@loamium/shared'
import { newNoteFolder } from '@loamium/ui/src/new-note-folder'
import { joinPath, movedPath, parentOf } from './move'
import { MoveDialog } from './MoveDialog'
import { currentFolder, revealPath, setTree, toggleFolder, useTree } from './store'
import { visibleNodes } from './visible'

/** ドラッグの中身の種類。**独自の名前だけ**にして、本文やほかのアプリに落としても何も入らないようにする */
const DRAG_TYPE = 'application/x-loamium-path'
/** 閉じたフォルダの上で止まると開くまでの時間 */
const SPRING_MS = 700

/** ノートは拡張子を出さない。添付は中身が分かるように残す */
const labelOf = (node: TreeNode): string => (node.type === 'note' ? node.name.replace(/\.md$/i, '') : node.name)

const walk = (nodes: readonly TreeNode[]): TreeNode[] =>
  nodes.flatMap((node) => [node, ...walk(node.children ?? [])])
const foldersIn = (nodes: readonly TreeNode[]): string[] =>
  walk(nodes).filter((node) => node.type === 'folder').map((node) => node.path)

/** サイドバーのフォルダツリー (task #1)。並びはディスクのまま。添付と設定はふだん出さない */
function NotesTree(): JSX.Element {
  const { tree, currentPath, renameEntry } = useShell()
  const { showAll, collapsed, drag, dropFolder } = useTree()
  // 指では長押しがメニューなので、ドラッグと取り合わせない
  const canDrag = !useIsTouch()

  // 検索やリンクから開いたノートも、ツリーの中のどこにあるか分かるようにする
  useEffect(() => { if (currentPath !== null) revealPath(currentPath) }, [currentPath])
  useEffect(() => {
    if (currentPath === null) return
    document.querySelector('.tree-label[aria-current="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [currentPath, tree, showAll])

  // 閉じたフォルダの上で止まったら開く (中のフォルダにも落とせるように)
  useEffect(() => {
    if (dropFolder === null || !collapsed.has(dropFolder)) return undefined
    const timer = setTimeout(() => { revealPath(`${dropFolder}/`) }, SPRING_MS)
    return () => { clearTimeout(timer) }
  }, [dropFolder, collapsed])

  /** その場所に落としたときの行き先。落とせなければ null */
  const landing = (event: DragEvent): { folder: string; to: string } | null => {
    const folder = (event.target as Element).closest('[data-drop]')?.getAttribute('data-drop') ?? null
    const to = drag === null || folder === null ? null : movedPath(drag, folder)
    return folder === null || to === null ? null : { folder, to }
  }
  const hover = (folder: string | null): void => { if (folder !== dropFolder) setTree({ dropFolder: folder }) }

  if (visibleNodes(tree, showAll).length === 0) return <p className="sidebar-empty">まだノートがありません</p>
  return (
    <div
      onDragOver={(event) => {
        const found = landing(event)
        hover(found?.folder ?? null)
        if (found === null) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'move'
      }}
      onDragLeave={(event) => {
        if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) hover(null)
      }}
      onDrop={(event) => {
        const found = landing(event)
        if (drag === null || found === null) return
        event.preventDefault()
        setTree({ drag: null, dropFolder: null })
        moveInto(drag, found.folder, renameEntry)
      }}
    >
      <Level nodes={tree} canDrag={canDrag} root />
      {drag !== null && parentOf(drag.path) !== '' && (
        <div className={`tree-drop-root${dropFolder === '' ? ' is-drop' : ''}`} data-drop="">一番上の階層へ移動</div>
      )}
    </div>
  )
}

/** フォルダへ移して、移した先を開いておく */
function moveInto(node: TreeNode, folder: string, rename: (from: string, to: string) => void): void {
  const to = movedPath(node, folder)
  if (to === null) return
  revealPath(to)
  rename(node.path, to)
}

function Level({ nodes, canDrag, root = false }: { nodes: readonly TreeNode[]; canDrag: boolean; root?: boolean }): JSX.Element {
  const { showAll } = useTree()
  return (
    <ul className={root ? 'tree-list' : 'tree-children'}>
      {visibleNodes(nodes, showAll).map((node) => <Row key={node.path} node={node} canDrag={canDrag} />)}
    </ul>
  )
}

function Row({ node, canDrag }: { node: TreeNode; canDrag: boolean }): JSX.Element {
  const { collapsed, menu, drag, dropFolder } = useTree()
  const { currentPath, openNote } = useShell()
  const isFolder = node.type === 'folder'
  const isOpen = isFolder && !collapsed.has(node.path)
  const openMenu = (at: MenuPoint): void => { setTree({ menu: { node, at } }) }
  const trigger = useMenuTrigger(openMenu)
  const state = `${drag?.path === node.path ? ' is-dragged' : ''}${isFolder && dropFolder === node.path ? ' is-drop' : ''}`

  return (
    <li>
      <div
        className={`tree-row${state}`}
        data-drop={isFolder ? node.path : parentOf(node.path)}
        draggable={canDrag}
        onDragStart={(event) => {
          event.dataTransfer.setData(DRAG_TYPE, node.path)
          event.dataTransfer.effectAllowed = 'move'
          // ⚠️ この場で DOM を変えると Chrome がドラッグをやめるので、始まったあとに描く
          setTimeout(() => { setTree({ drag: node }) }, 0)
        }}
        onDragEnd={() => { setTimeout(() => { setTree({ drag: null, dropFolder: null }) }, 0) }}
        {...trigger}
      >
        <button
          type="button"
          className="tree-label"
          aria-current={node.path === currentPath}
          title={node.path}
          {...(isFolder ? { 'aria-expanded': isOpen } : {})}
          onClick={() => { if (isFolder) toggleFolder(node.path); else openNote(node.path) }}
          onKeyDown={(event) => {
            if (event.key !== 'F2') return
            event.preventDefault()
            setTree({ dialog: { kind: 'rename', node } })
          }}
        >
          {isFolder
            ? (isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />)
            : node.type === 'file' ? <Paperclip size={14} /> : <FileText size={14} />}
          <span className="tree-name">{labelOf(node)}</span>
        </button>
        <button
          type="button"
          className="icon-button"
          title={`${labelOf(node)} の操作`}
          aria-label={`${labelOf(node)} の操作`}
          aria-haspopup="menu"
          aria-expanded={menu?.node.path === node.path}
          onClick={(event) => { openMenu(menuPointOf(event)) }}
        >
          <MoreHorizontal size={15} />
        </button>
      </div>
      {isOpen && node.children !== undefined && node.children.length > 0 && <Level nodes={node.children} canDrag={canDrag} />}
    </li>
  )
}

/** 最後に触ったフォルダ。消したフォルダを憶えたままにしない */
const lastFolder = (tree: readonly TreeNode[]): string => (foldersIn(tree).includes(currentFolder()) ? currentFolder() : '')

/** 新しいノートの置き場所。設定で決めてあればそこ (まだ無いフォルダなら、作るときにできる) */
const noteFolder = (tree: readonly TreeNode[]): string => newNoteFolder() ?? lastFolder(tree)

function TreeActions(): JSX.Element {
  const { tree, newNoteWays } = useShell()
  const { newNoteMenu } = useTree()
  return (
    <>
      <ActionButton label="ツリーをすべて展開" onClick={() => { setTree({ collapsed: new Set() }) }}>
        <ChevronsUpDown size={15} />
      </ActionButton>
      <ActionButton label="ツリーをすべて折りたたむ" onClick={() => { setTree({ collapsed: new Set(foldersIn(tree)) }) }}>
        <ChevronsDownUp size={15} />
      </ActionButton>
      <button
        type="button"
        className="icon-button"
        title="新規ノート"
        aria-label="新規ノート"
        {...(newNoteWays.length === 0 ? {} : { 'aria-haspopup': 'menu', 'aria-expanded': newNoteMenu !== null })}
        onClick={(event) => {
          // ほかの作り方が無ければ、選ばせずに空のノートへ進む
          setTree(newNoteWays.length === 0
            ? { dialog: { kind: 'create', what: 'note', parent: noteFolder(tree) } }
            : { newNoteMenu: menuPointOf(event) })
        }}
      >
        <FilePlus2 size={15} />
      </button>
      <ActionButton label="新規フォルダ" onClick={() => { setTree({ dialog: { kind: 'create', what: 'folder', parent: lastFolder(tree) } }) }}>
        <FolderPlus size={15} />
      </ActionButton>
    </>
  )
}

/** 添付や設定のファイルも出すかの切り替え。押した状態は憶える */
function TreeFooter(): JSX.Element {
  const { showAll } = useTree()
  return (
    <button
      type="button"
      className="sidebar-footer-button"
      aria-pressed={showAll}
      title="画像などの添付と、テンプレートやスマートフォルダの設定もツリーに出す"
      onClick={() => { setTree({ showAll: !showAll }) }}
    >
      <Folder size={14} />すべてのファイル
    </button>
  )
}

function ActionButton({ label, onClick, children }: { label: string; onClick: () => void; children: JSX.Element }): JSX.Element {
  return <button type="button" className="icon-button" title={label} aria-label={label} onClick={onClick}>{children}</button>
}

/** ツリーのメニューとダイアログ。サイドバーに切られないように画面全体に重ねる */
function TreeOverlay(): JSX.Element | null {
  const { menu, dialog, newNoteMenu } = useTree()
  const { tree, openNote, newNoteWays, copyEntry, entryMenu } = useShell()
  if (newNoteMenu !== null) {
    return (
      <ContextMenu
        at={newNoteMenu}
        label="新規ノートの作り方"
        onClose={() => { setTree({ newNoteMenu: null }) }}
        items={[
          {
            label: '空のノート',
            icon: <FilePlus2 size={14} />,
            run: () => { setTree({ dialog: { kind: 'create', what: 'note', parent: noteFolder(tree) } }) },
          },
          'separator',
          ...newNoteWays,
        ]}
      />
    )
  }
  if (menu !== null) {
    const { node, at } = menu
    const parent = node.type === 'folder' ? node.path : parentOf(node.path)
    const items: MenuItem[] = [
      ...(node.type === 'folder' ? [] : [
        { label: '開く', icon: <FileText size={14} />, run: () => { openNote(node.path) } },
      ]),
      {
        label: node.type === 'folder' ? 'このフォルダに新規ノート' : '同じフォルダに新規ノート',
        icon: <FilePlus2 size={14} />,
        run: () => { setTree({ dialog: { kind: 'create', what: 'note', parent } }) },
      },
      ...(node.type === 'folder' ? [{
        label: 'このフォルダに新規フォルダ',
        icon: <FolderPlus size={14} />,
        run: () => { setTree({ dialog: { kind: 'create', what: 'folder', parent } }) },
      }] : []),
      'separator',
      { label: '名前の変更…', icon: <Pencil size={14} />, run: () => { setTree({ dialog: { kind: 'rename', node } }) } },
      { label: '移動…', icon: <FolderInput size={14} />, run: () => { setTree({ dialog: { kind: 'move', node } }) } },
      ...(node.type === 'folder' ? [] : [
        { label: '複製', icon: <CopyPlus size={14} />, run: () => { copyEntry(node.path) } },
      ]),
      ...entryMenu(node),
      'separator',
      { label: '削除…', icon: <Trash2 size={14} />, danger: true, run: () => { setTree({ dialog: { kind: 'delete', node } }) } },
    ]
    return <ContextMenu at={at} label={`${labelOf(node)} の操作`} items={items} onClose={() => { setTree({ menu: null }) }} />
  }
  return dialog === null ? null : <TreeDialogs />
}

function TreeDialogs(): JSX.Element | null {
  const { dialog, showAll } = useTree()
  const { tree, createEntry, renameEntry, deleteEntry } = useShell()
  const folders = useMemo(() => {
    const shown = (nodes: readonly TreeNode[]): TreeNode[] => visibleNodes(nodes, showAll)
      .filter((node) => node.type === 'folder').flatMap((node) => [node, ...shown(node.children ?? [])])
    return shown(tree).map((node) => `${node.path}/`)
  }, [tree, showAll])
  const close = (): void => { setTree({ dialog: null }) }
  if (dialog === null) return null

  if (dialog.kind === 'create') {
    const isNote = dialog.what === 'note'
    return (
      <NameDialog
        title={isNote ? '新規ノート' : '新規フォルダ'}
        sub={isNote ? '「フォルダ/名前」の形で書くと、そのフォルダに作ります。' : '「フォルダ/名前」の形で書くと、その中に作ります。'}
        initial={dialog.parent === '' ? '' : `${dialog.parent}/`}
        placeholder={isNote ? 'ノート名' : 'フォルダ名'}
        confirmLabel="作成"
        suggestions={folders}
        onClose={close}
        onConfirm={(path) => { close(); createEntry('', path, dialog.what) }}
      />
    )
  }

  const { node } = dialog
  if (dialog.kind === 'rename') {
    return (
      <NameDialog
        title="名前の変更"
        sub={node.path}
        initial={labelOf(node)}
        confirmLabel="変更"
        note={node.type === 'note'
          ? 'このノートを指している [[リンク]] も自動で書き換わります。'
          : node.type === 'file'
            ? 'このファイルを表示している ![[…]] も自動で書き換わります。'
            : '中のノートや添付を指しているリンクも自動で書き換わります。'}
        onClose={close}
        onConfirm={(name) => {
          close()
          // 拡張子は書かせない。`.md` が無ければ足す
          const to = joinPath(parentOf(node.path), node.type === 'note' && !name.endsWith('.md') ? `${name}.md` : name)
          if (to !== node.path) renameEntry(node.path, to)
        }}
      />
    )
  }

  if (dialog.kind === 'move') {
    return (
      <MoveDialog
        node={node}
        tree={tree}
        showAll={showAll}
        onClose={close}
        onMove={(folder) => { close(); moveInto(node, folder, renameEntry) }}
      />
    )
  }

  const inside = walk(node.children ?? []).filter((child) => child.type !== 'folder').length
  return (
    <ConfirmDialog
      title={node.type === 'folder' ? 'フォルダを削除' : node.type === 'file' ? 'ファイルを削除' : 'ノートを削除'}
      sub={node.path}
      message={node.type !== 'folder'
        ? 'ディスクから削除します。vault を git で管理していれば、履歴から戻せます。'
        : inside === 0
          ? 'このフォルダは空です。'
          : `中にある ${String(inside)} 件のファイルごと、ディスクから削除します。vault を git で管理していれば、履歴から戻せます。`}
      confirmLabel="削除する"
      onClose={close}
      onConfirm={() => { close(); deleteEntry(node) }}
    />
  )
}

/** 日本語は空白で区切らないので、語の切れ目はブラウザの辞書に任せる */
const segmenter = new Intl.Segmenter('ja', { granularity: 'word' })
const countWords = (text: string): number => {
  let count = 0
  for (const segment of segmenter.segment(text)) if (segment.isWordLike === true) count += 1
  return count
}

const formatDate = (date: Date): string => {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** ノートの大きさと更新日時 (task #35) */
function NoteFacts({ path }: { path: string }): JSX.Element {
  const { content } = useShell()
  const revision = useVaultRevision()
  const [modified, setModified] = useState<Date | null>(null)

  useEffect(() => { setModified(null) }, [path])
  useEffect(() => {
    let live = true
    fetchModifiedAt(path).then((date) => { if (live) setModified(date) }, () => { /* 出ないだけ */ })
    return () => { live = false }
  }, [path, revision])

  const body = useMemo(() => (content === null ? null : splitFrontmatter(content).body.trim()), [content])
  const facts: [string, string][] = [
    ['単語数', body === null ? '—' : countWords(body).toLocaleString()],
    ['文字数', body === null ? '—' : body.length.toLocaleString()],
    ['更新日時', modified === null ? '—' : formatDate(modified)],
  ]
  return (
    <PanelSection icon={<Clock size={13} />} title="メタ情報">
      <dl className="fact-list">
        {facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
      </dl>
    </PanelSection>
  )
}

/** ノートのブラウズと基本操作 (task #1) */
export default defineUiFeature({
  name: 'notes',
  requires: 'notes',
  sidebarView: { tab: 'notes', actions: () => <TreeActions />, render: () => <NotesTree />, footer: () => <TreeFooter /> },
  panelOrder: 40,
  panelSection: ({ path }) => <NoteFacts path={path} />,
  overlay: () => <TreeOverlay />,
  commands: (shell) => [
    {
      id: 'notes.create',
      title: '新規ノートを作成',
      welcome: true,
      run: () => { setTree({ dialog: { kind: 'create', what: 'note', parent: noteFolder(shell.tree) } }) },
    },
  ],
})

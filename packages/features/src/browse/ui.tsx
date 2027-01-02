import { useEffect, useMemo, useState, type JSX } from 'react'
import { ArrowDown, ArrowUp, Copy, Folder, MoreHorizontal, Search, Table2 } from 'lucide-react'
import { apiJson, type TreeNode } from '@loamium/ui/src/api'
import { menuPointOf, useMenuTrigger, type MenuPoint } from '@loamium/ui/src/components/ContextMenu'
import { copyText } from '@loamium/ui/src/editor/clipboard'
import { defineUiFeature, useShell, type Shell } from '@loamium/ui/src/feature'
import { useIsMobile, useIsTablet } from '@loamium/ui/src/use-media'
import { useVaultRevision } from '@loamium/ui/src/vault-events'
import { setTree, useTree } from '../notes/store'
import { Preview } from '../search/preview'
import { browseApi, type BrowseFile, type BrowseFolder, type BrowseResult } from './contract'
import { KindIcon } from './icon'
import { FilePane } from './preview'
import { setBrowse, useBrowse } from './store'
import { contentsOf, dateText, kindOf, linkOf, nameOf, nearestFolder, parentOf, sizeText, SORT_KEYS, type SortKey } from './view'

const NAME = 'browse'
const TITLE = 'ファイルの一覧'
/** 一度に描く行の数。絞り込みで何千件も当たったときに、打つたびに固まらないように */
const PAGE = 300

const SORT_LABELS: Record<SortKey, string> = { name: '名前', kind: '種別', size: 'サイズ', updated: '更新日時' }

/** そのフォルダの中身を前に出す */
function show(shell: Pick<Shell, 'openFeatureView' | 'dismiss'>, folder?: string): void {
  if (folder !== undefined) setBrowse({ folder, query: '', picked: null })
  shell.openFeatureView(NAME)
  shell.dismiss()
}

function findNode(nodes: readonly TreeNode[], path: string): TreeNode | undefined {
  for (const node of nodes) {
    if (node.path === path) return node
    if (path.startsWith(`${node.path}/`)) return findNode(node.children ?? [], path)
  }
  return undefined
}

/**
 * フォルダの中身を表で見渡す画面 (task #21)。
 *
 * 左のツリーが「場所を知っているノートを開く」ためのものなのに対し、こちらは
 * 添付も含めて**大きさ・新しさ・種別で見渡す**ためのもの。幅があれば隣で中を確かめられる。
 * 行の操作 (名前の変更・移動・削除など) はツリーと同じメニューを出す。
 */
function BrowsePage(): JSX.Element {
  const shell = useShell()
  const { query, sort, picked, ...at } = useBrowse()
  const [data, setData] = useState<BrowseResult | null>(null)
  const [failed, setFailed] = useState(false)
  const [limit, setLimit] = useState(PAGE)
  const narrow = [useIsMobile(), useIsTablet()].includes(true)
  const revision = useVaultRevision()

  // 変更の知らせ (revision) のほかに、この画面からの操作ではツリーが先に新しくなる
  useEffect(() => {
    let live = true
    apiJson<BrowseResult>(browseApi.list('', true)).then(
      (next) => { if (live) { setData(next); setFailed(false) } },
      () => { if (live) setFailed(true) })
    return () => { live = false }
  }, [revision, shell.tree])

  const folder = data === null ? at.folder : nearestFolder(data, at.folder)
  useEffect(() => { setLimit(PAGE) }, [folder, query, sort])
  const found = useMemo(() => (data === null ? null : contentsOf(data, folder, query, sort)), [data, folder, query, sort])

  const pickedFile = data?.files.find((file) => file.path === picked)
  // 狭い画面では、ノートは開いて読み、添付は一覧の代わりに出す
  const preview = narrow && pickedFile?.type === 'note' ? undefined : pickedFile
  const close = (): void => { setBrowse({ picked: null }) }
  const enter = (path: string): void => { setBrowse({ folder: path, query: '', picked: null }) }
  const pick = (file: BrowseFile): void => {
    if (narrow && file.type === 'note') shell.openNote(file.path)
    else setBrowse({ picked: file.path })
  }
  const openMenu = (path: string) => (point: MenuPoint): void => {
    const node = findNode(shell.tree, path)
    if (node !== undefined) setTree({ menu: { node, at: point } })
  }
  const steps = folder === '' ? [] : folder.split('/')
  const filtering = query.trim() !== ''

  return (
    <div className={`search-page is-advanced browse-page${preview !== undefined ? ' has-preview' : ''}`}>
      <div className="search-bar">
        <nav className="browse-crumbs" aria-label="フォルダの階層">
          <button type="button" aria-current={folder === '' ? 'page' : undefined} onClick={() => { enter('') }}>すべて</button>
          {steps.map((step, index) => {
            const path = steps.slice(0, index + 1).join('/')
            return (
              <span key={path}>
                /<button type="button" aria-current={path === folder ? 'page' : undefined} onClick={() => { enter(path) }}>{step}</button>
              </span>
            )
          })}
        </nav>
        <label className="search-field">
          <Search size={14} />
          <input
            type="search"
            value={query}
            placeholder="名前で絞り込む (下の階層まで。例: .png)"
            aria-label="名前で絞り込む"
            onChange={(event) => { setBrowse({ query: event.target.value }) }}
          />
        </label>
        <span className="search-count" role="status">
          {found === null ? '' : `${String(found.files.length)} 件 · ${sizeText(found.size)}`}
        </span>
      </div>

      <div className="search-main">
        <div className="search-list">
          {found === null && <p className="search-empty">{failed ? '一覧を読み込めませんでした。上の再読み込みで、もう一度試せます' : '読み込んでいます…'}</p>}
          {found !== null && found.files.length + found.folders.length === 0 && (
            <p className="search-empty">{filtering ? '当てはまるファイルはありません' : 'このフォルダは空です'}</p>
          )}
          {found !== null && found.files.length + found.folders.length > 0 && (
            <table className="browse-table" aria-label={TITLE}>
              <thead>
                <tr>
                  {SORT_KEYS.map((key) => (
                    <th key={key} className={`is-${key}`} aria-sort={sort.key !== key ? 'none' : sort.desc ? 'descending' : 'ascending'}>
                      {/* 大きさと日時は、大きい・新しいほうから見たい */}
                      <button type="button" onClick={() => { setBrowse({ sort: { key, desc: sort.key === key ? !sort.desc : key === 'size' || key === 'updated' } }) }}>
                        {SORT_LABELS[key]}{sort.key === key && (sort.desc ? <ArrowDown size={12} /> : <ArrowUp size={12} />)}
                      </button>
                    </th>
                  ))}
                  <th className="is-menu" aria-label="操作" />
                </tr>
              </thead>
              <tbody>
                {found.folders.map((item) => (
                  <FolderRow key={item.path} folder={item} onEnter={() => { enter(item.path) }} onMenu={openMenu(item.path)} />
                ))}
                {found.files.slice(0, limit).map((file) => (
                  <FileRow
                    key={file.path}
                    file={file}
                    // 絞り込みは下の階層にも当たるので、どこにあるかを添える
                    place={filtering ? parentOf(file.path) : ''}
                    current={file.path === preview?.path}
                    onPick={() => { pick(file) }}
                    onOpen={() => { shell.openNote(file.path) }}
                    onMenu={openMenu(file.path)}
                  />
                ))}
              </tbody>
            </table>
          )}
          {found !== null && found.files.length > limit && (
            <button type="button" className="btn browse-more" onClick={() => { setLimit(limit + PAGE) }}>
              続きを出す (あと {found.files.length - limit} 件)
            </button>
          )}
        </div>
        {preview !== undefined && (preview.type === 'note'
          ? <NotePane path={preview.path} onClose={close} />
          : <FilePane file={preview} onClose={close} />)}
      </div>
    </div>
  )
}

/** 詳細検索と同じ、読むだけのノート。描き直すたびに先頭へ戻らないよう、渡すものを保つ */
function NotePane({ path, onClose }: { path: string; onClose: () => void }): JSX.Element {
  const picked = useMemo(() => ({ path, needle: '' }), [path])
  return <Preview picked={picked} onClose={onClose} />
}

function FolderRow({ folder, onEnter, onMenu }: { folder: BrowseFolder; onEnter: () => void; onMenu: (at: MenuPoint) => void }): JSX.Element {
  const name = folder.path.slice(folder.path.lastIndexOf('/') + 1)
  return (
    <tr onClick={onEnter} {...useMenuTrigger(onMenu)}>
      <td className="is-name"><button type="button" className="browse-name" aria-label={name} title={folder.path}><Folder size={15} /><span>{name}<small className="browse-sub">{folder.files} 件</small></span></button></td>
      <td className="is-kind">フォルダ</td>
      <td className="is-size">{folder.files} 件</td>
      <td className="is-updated" />
      <MenuCell name={name} path={folder.path} onMenu={onMenu} />
    </tr>
  )
}

function FileRow({ file, place, current, onPick, onOpen, onMenu }: {
  file: BrowseFile
  place: string
  current: boolean
  onPick: () => void
  onOpen: () => void
  onMenu: (at: MenuPoint) => void
}): JSX.Element {
  return (
    <tr aria-current={current ? 'true' : undefined} onClick={onPick} onDoubleClick={onOpen} {...useMenuTrigger(onMenu)}>
      <td className="is-name">
        <button type="button" className="browse-name" aria-label={nameOf(file)} title={file.path}>
          <KindIcon file={file} />
          <span>
            {nameOf(file)}{place !== '' && <small>{place}</small>}
            <small className="browse-sub">{kindOf(file)} · {sizeText(file.size)} · {dateText(file.mtime)}</small>
          </span>
        </button>
      </td>
      <td className="is-kind">{kindOf(file)}</td>
      <td className="is-size">{sizeText(file.size)}</td>
      <td className="is-updated"><time dateTime={file.mtime}>{dateText(file.mtime)}</time></td>
      <MenuCell name={nameOf(file)} path={file.path} onMenu={onMenu} />
    </tr>
  )
}

function MenuCell({ name, path, onMenu }: { name: string; path: string; onMenu: (at: MenuPoint) => void }): JSX.Element {
  const { menu } = useTree()
  return (
    <td className="is-menu" onDoubleClick={(event) => { event.stopPropagation() }}>
      <button
        type="button"
        className="icon-button"
        title={`${name} の操作`}
        aria-label={`${name} の操作`}
        aria-haspopup="menu"
        aria-expanded={menu?.node.path === path}
        onClick={(event) => { event.stopPropagation(); onMenu(menuPointOf(event)) }}
      >
        <MoreHorizontal size={15} />
      </button>
    </td>
  )
}

function OpenButton(): JSX.Element {
  const shell = useShell()
  return (
    <button
      type="button"
      className="sidebar-footer-button"
      title="フォルダの中身を、種別・サイズ・更新日時つきの表で見る"
      onClick={() => { show(shell) }}
    >
      <Table2 size={14} />一覧で見る
    </button>
  )
}

export default defineUiFeature({
  name: NAME,
  requires: NAME,
  sidebarView: { tab: 'notes', render: () => null, footer: () => <OpenButton /> },
  view: { title: TITLE, match: (route) => route.feature === NAME, render: () => <BrowsePage /> },
  entryMenu: (node, shell) => {
    if (node.type === 'folder') return [{ label: '一覧で見る', icon: <Table2 size={14} />, run: () => { show(shell, node.path) } }]
    const file = { path: node.path, type: node.type }
    return [{
      label: `${node.type === 'note' ? '[[リンク]]' : '![[…]]'} をコピー`,
      icon: <Copy size={14} />,
      run: () => { void copyText(linkOf(file)) },
    }]
  },
  commands: (shell) => [{ id: 'browse.open', title: TITLE, run: () => { show(shell) } }],
})

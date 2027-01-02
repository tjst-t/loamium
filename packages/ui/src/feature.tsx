import { createContext, useContext, type JSX, type ReactNode } from 'react'
import type { MilkdownPlugin } from '@milkdown/kit/ctx'
import type { ServerMode } from '@loamium/shared'
import type { TreeNode } from './api'
import type { MenuItem } from './components/ContextMenu'
import type { SearchParams } from './route'

/**
 * UI 側の 1 機能 = 1 プラグイン (task: UI プラガブル化)。
 *
 * サーバーの `defineFeature` と対になる。実体は
 * `packages/features/<機能名>/ui.tsx` に置き、`packages/ui/src/features.ts` が静的に登録する。
 * **登録行を消せば機能が丸ごと消える**のがこの仕組みの目的。
 *
 * ⚠️ **動的 import は使わない** (CLAUDE.md)。着脱は「登録行を消す」か、
 * サーバー側の機能の有無 (`requires`) による。反映はリロードで足りる。
 */
export interface UiFeature {
  name: string
  /**
   * このサーバー機能が登録されていなければ、UI 側も丸ごと無効になる。
   * `app.ts` から `ctx.plugin(tagsFeature)` を消すと、リロードでタグの UI が消える。
   */
  requires?: string
  /**
   * Milkdown プラグイン。
   * ⚠️ **順序が意味を持つ。** `[[` や `#` の補完は Enter / Tab をリストのコマンドより
   * 先に拾う必要があるので `before-preset`。順序をコメントではなく型で持たせる。
   */
  editor?: { order: 'before-preset' | 'after-preset'; plugins: MilkdownPlugin[] }
  /** 情報パネルに足す節 (`PanelSection` で包む) */
  panelSection?: (props: { path: string }) => JSX.Element | null
  /** 情報パネルの並び (小さいほど上)。登録順はエディタの都合で決まるので別に持つ */
  panelOrder?: number
  /**
   * 右パネルに足すタブ (「インフォ」の隣)。ノートを開いていなくても出る。
   * ⚠️ **隠れている間は外される**ので、残したい状態は機能のストアに置く。
   * 高さはタブがいっぱいに使う。スクロールする場所は機能が決める
   */
  panelTab?: { label: string; icon: JSX.Element; render: () => JSX.Element }
  /** 本文の上に出すもの (プロパティ)。**エディタの外**なので doc には入らない */
  noteHeader?: (props: { path: string }) => JSX.Element | null
  /**
   * 開いているノートに対する操作。エディタの上のバー (保存の左) に並ぶ。
   * ★ のように「いま見ているノート 1 枚」に効くものだけを置くこと。
   */
  noteAction?: (props: { path: string }) => JSX.Element | null
  /** 左サイドバーの上に常に出す区画 (並び順は features.ts の登録順) */
  sidebarItem?: () => JSX.Element | null
  /** ロゴの右に並べるボタン (モバイルではドロワーの頭) */
  sidebarAction?: () => JSX.Element | null
  /** 左サイドバーのタブの中身。同じタブに複数の機能が出してよい (登録順に並ぶ) */
  sidebarView?: {
    tab: SidebarTab
    /** タブの右に並べるボタン */
    actions?: () => JSX.Element | null
    render: () => JSX.Element | null
    /** 一覧の下に固定する帯 */
    footer?: () => JSX.Element | null
  }
  /** 新規ノートの作り方を足す (テンプレートなど)。「新規ノート」のボタンを押したときに並ぶ */
  newNote?: NewNoteWay
  /** ツリーの行のメニューに足す項目 (ノート・フォルダ・添付)。足さないなら空 */
  entryMenu?: (node: TreeNode, shell: Shell) => MenuItem[]
  /** 設定の画面に足す項目。保存は機能がする */
  settings?: SettingsPane[]
  /** 画面全体に重ねるもの (コマンドパレットなど)。開閉は機能側が持つ */
  overlay?: () => JSX.Element | null
  /**
   * メイン領域を占める画面 (検索ページ・スマートフォルダなど)。
   *
   * ⚠️ **開いているかどうかはシェルが持つ** (`shell.openFeatureView(name)`)。
   * 機能側のモジュール変数だけで決めると、シェルが描き直す理由が無く画面が変わらない
   * (実機でスマートフォルダを押しても何も起きなかった)。
   * *何を*開いているか (どのフォルダか) は機能が持ってよい。
   */
  view?: {
    /** 上のバーに出す、画面の名前 */
    title: string
    match: (route: { path: string | null; search: SearchParams | null; feature: string | null }) => boolean
    render: () => JSX.Element
  }
  /**
   * コマンド。`keys` を書けばシェルがキーバインドとして張る (task #28 の統合パレットもここから引く)。
   * 表記は `Mod+k` / `Mod+Shift+f` (`Mod` = Ctrl / macOS では Cmd)。
   */
  commands?: (shell: Shell) => UiCommand[]
  /** vault から読むコマンド (スマートコマンド)。コマンドの一覧を開くたびに呼ばれる */
  loadCommands?: (shell: Shell) => Promise<UiCommand[]>
}

/** 左サイドバーのタブ。notes = ディスクの並びのまま、smart = 条件で集めたもの */
export type SidebarTab = 'notes' | 'smart'

export interface NewNoteWay {
  label: string
  icon: JSX.Element
  run: () => void
}

/** 設定の画面の 1 項目 */
export interface SettingsPane {
  id: string
  title: string
  icon: JSX.Element
  /** 題の下に出す説明 */
  sub?: string
  /** 中身。サーバーが書き込みを断るとき (`shell.mode`) は、変えられないように出す */
  render: () => JSX.Element
}

export interface UiCommand {
  id: string
  title: string
  /** 何も開いていない画面に、最初の一歩のボタンとして出す */
  welcome?: boolean
  /** 名前の下に出す説明。絞り込みの対象にもなる */
  description?: string
  /** いま実行できない理由。一覧には出すが選べない */
  disabled?: string
  /** コマンドの一覧に出さない (一覧そのものを開くコマンドなど) */
  hidden?: boolean
  /** 例: `Mod+k` / `Mod+Shift+f`。省略するとキーバインドは張られない */
  keys?: string
  run: () => void
}

/** `Mod+Shift+f` のような表記とキーイベントを突き合わせる */
export function matchesKeys(keys: string, event: KeyboardEvent): boolean {
  const parts = keys.toLowerCase().split('+')
  const key = parts.at(-1) ?? ''
  const want = {
    mod: parts.includes('mod'),
    shift: parts.includes('shift'),
    alt: parts.includes('alt'),
  }
  return event.key.toLowerCase() === key
    && want.mod === (event.metaKey || event.ctrlKey)
    && want.shift === event.shiftKey
    && want.alt === event.altKey
}

export function defineUiFeature(feature: UiFeature): UiFeature {
  return feature
}

/**
 * シェルが機能へ渡すもの。**機能どうしは直接つながらない**ので、
 * 機能を外しても他が壊れない (props のバケツリレーもここで止まる)。
 */
export interface Shell {
  /** サーバーが許している操作。`full` でなければ、今あるノートは変えられない (最後に断るのはサーバー) */
  mode: ServerMode
  notes: readonly string[]
  tags: readonly string[]
  tree: TreeNode[]
  currentPath: string | null
  /** 開いているノートの中身 (frontmatter を含む)。開いていなければ null */
  content: string | null
  /**
   * 開いているノートの中身を差し替える (frontmatter の書き換えなど、**本文の外**から触るとき)。
   * ファイルへの書き込みは機能が自分で済ませてから呼ぶこと — ここは画面を合わせるだけ。
   */
  patchContent: (next: string) => void
  search: SearchParams | null
  /** ノートを開く */
  openNote: (path: string) => void
  /** 検索結果を開いて該当箇所へ。`line` (ファイルの行番号) があれば、同じ語が何度出てもその行へ行く */
  openHit: (path: string, needle: string, line?: number) => void
  /** タグで絞った検索ページへ */
  openTag: (tag: string) => void
  /** 空の検索ページへ */
  openSearch: () => void
  /** 機能の画面を前に出す (閉じるときは null)。**どの機能か**だけを持つ */
  openFeatureView: (name: string | null) => void
  /** 右パネルを開いて、その機能のタブを前に出す (`panelTab`) */
  openPanel: (name: string) => void
  /** 検索条件を変える */
  setSearch: (next: Partial<SearchParams>) => void
  /**
   * 重なっている面 (モバイルのドロワー) を閉じる。デスクトップでは何も起きない。
   * **画面遷移や本文内ジャンプを起こした機能は、これを呼ぶ。**
   * どこに置かれているかを機能が知らなくても、モバイルで正しく畳める。
   */
  dismiss: () => void
  /** 全部の機能のコマンド */
  commands: () => UiCommand[]
  /** `commands` に、vault から読むコマンドを足したもの */
  loadCommands: () => Promise<UiCommand[]>
  /** その日のジャーナルを開く (省略時は今日) */
  openJournal: (date?: string) => void
  /** ノート / フォルダを作る */
  createEntry: (parent: string, name: string, kind: 'folder' | 'note') => void
  /** 空のノートのほかに、機能が足した作り方 */
  newNoteWays: readonly NewNoteWay[]
  /** 機能が足した、設定の画面の項目 */
  settings: readonly SettingsPane[]
  /** 機能が足した、ツリーの行のメニューの項目 */
  entryMenu: (node: TreeNode) => MenuItem[]
  /** リネーム・移動 (本文中の [[リンク]] はサーバー側で追従する) */
  renameEntry: (from: string, to: string) => void
  /** ノートか添付を同じフォルダに複製する。ノートなら複製したほうを開く */
  copyEntry: (path: string) => void
  /** 削除 (フォルダは中身ごと)。**確認は呼ぶ側が済ませる** */
  deleteEntry: (node: TreeNode) => void
}

const ShellContext = createContext<Shell | null>(null)

export function ShellProvider({ value, children }: { value: Shell; children: ReactNode }): JSX.Element {
  return <ShellContext.Provider value={value}>{children}</ShellContext.Provider>
}

export function useShell(): Shell {
  const shell = useContext(ShellContext)
  if (shell === null) throw new Error('ShellProvider の外で useShell を呼んでいる')
  return shell
}

import {
  useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type JSX, type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { Editor as MilkdownEditor, rootCtx, defaultValueCtx, editorViewCtx, parserCtx, serializerCtx } from '@milkdown/kit/core'
import { TextSelection } from '@milkdown/kit/prose/state'
import type { Node as ProseNode } from '@milkdown/kit/prose/model'
import type { EditorView } from '@milkdown/kit/prose/view'
import { commonmark } from '@milkdown/kit/preset/commonmark'
import { gfm } from '@milkdown/kit/preset/gfm'
import { history } from '@milkdown/kit/plugin/history'
import { listener, listenerCtx } from '@milkdown/kit/plugin/listener'
import { Milkdown, MilkdownProvider, useEditor } from '@milkdown/react'
import { movedOffset, type ServerMode } from '@loamium/shared'
import { Lock } from 'lucide-react'
import { MergeDialog } from '../components/MergeDialog'
import { drafts, type DraftConflict, type DraftSnapshot, type SaveStatus } from '../drafts'
import { applyLoamiumStringifyOptions } from './markdown-config'
import { replaceDoc } from './replace-doc'
import { exitNodeKeymap } from './exit-node'
import { cjkEmphasisPlugins } from './cjk-emphasis'
import { tightListItem } from './tight-list'
import { lineBreaks } from './line-break'
import { pasteMarkdown } from './paste-markdown'
import { setEditorEnv } from './editor-env'
import { ALLOW_LOCKED, lockDoc } from './lock-doc'
import type { MilkdownPlugin } from '@milkdown/kit/ctx'
import { getNoteViewState, saveNoteViewState, type NoteViewState } from './view-state'

export type Mode = 'wysiwyg' | 'source'

/**
 * 実際にスクロールしている祖先を探す。
 *
 * ⚠️ **`.milkdown` を決め打ちしないこと。** CSS 上は `.milkdown` が `overflow: auto` だが、
 * flex の高さがそのまま伸びるため、実際にスクロールしているのは `.main` 側だった。
 * クラス名ではなく「スクロールできるか」で選ぶ。
 */
function scrollParentOf(node: HTMLElement | null): HTMLElement | null {
  let fallback: HTMLElement | null = null
  for (let el = node; el !== null; el = el.parentElement) {
    const overflowY = window.getComputedStyle(el).overflowY
    if (overflowY !== 'auto' && overflowY !== 'scroll') continue
    if (el.scrollHeight > el.clientHeight) return el
    fallback ??= el
  }
  return fallback
}

interface MilkdownHostProps {
  /** 表示状態を憶える単位。ノートのパス */
  path: string
  initialBody: string
  /** vault の全ノート。リンク解決と `[[` 補完に使う */
  notes: readonly string[]
  /** vault のタグ。`#` 補完に使う */
  tags: readonly string[]
  onOpenLink: (path: string, find?: string, line?: number) => void
  onCreateLink: (target: string) => void
  onOpenTag: (tag: string) => void
  /** 有効な機能が持ち込む Milkdown プラグイン (preset の前/後) */
  beforePreset: MilkdownPlugin[]
  afterPreset: MilkdownPlugin[]
  locked: boolean
}

function MilkdownHost({
  path, initialBody, notes, tags, onOpenLink, onCreateLink, onOpenTag,
  beforePreset, afterPreset, locked,
}: MilkdownHostProps): JSX.Element {
  // 最新の表示状態。アンマウント時にこれをそのまま保存する
  const viewState = useRef<NoteViewState>({ cursor: 0, scrollTop: 0 })

  /** 下書きに渡し終えた doc。これと違えば、まだ渡していない編集がある */
  const pushedDoc = useRef<ProseNode | null>(null)
  const pull = useRef<() => string | null>(() => null)

  const { loading, get: getLatest } = useEditor((root) =>
    MilkdownEditor.make()
      .config((ctx) => {
        ctx.set(rootCtx, root)
        ctx.set(defaultValueCtx, initialBody)
        // shared の remark-stringify 設定を注入する (これを忘れると gate を外れる)
        applyLoamiumStringifyOptions(ctx)
        ctx.get(listenerCtx).updated(() => {
          const markdown = pull.current()
          if (markdown !== null) drafts.edit(path, markdown)
        })
        ctx.get(listenerCtx).selectionUpdated((_, selection) => {
          viewState.current.cursor = selection.from
        })
      })
      // ⚠️ 順序が意味を持つ。補完系 (`[[` / `#`) は Enter / Tab をリストのコマンドより
      // 先に拾う必要があるので preset より**前**。並びの出所は features.ts の 1 か所だけ
      .use(beforePreset)
      .use(commonmark)
      .use(gfm)
      .use(cjkEmphasisPlugins)
      .use(tightListItem)
      .use(lineBreaks)
      .use(history)
      .use(listener)
      .use(exitNodeKeymap)
      .use(afterPreset)
      // 添付の貼り付け (files) が先に拾えるよう、貼り付けは最後
      .use(pasteMarkdown)
      .use(locked ? lockDoc : []),
  )
  // ⚠️ Milkdown の `get` は描画のたびに別の関数になる。そのまま依存に入れると下の effect が
  //    毎回走り、まだ渡していない編集を「渡し終えた」と数えて落とし、選択も解いてしまう
  const latest = useRef(getLatest)
  latest.current = getLatest
  const get = useCallback(() => latest.current(), [])

  pull.current = () => {
    let markdown: string | null = null
    if (pushedDoc.current === null) return null
    get()?.action((ctx) => {
      const { doc } = ctx.get(editorViewCtx).state
      if (pushedDoc.current?.eq(doc) !== false) return
      pushedDoc.current = doc
      markdown = ctx.get(serializerCtx)(doc)
    })
    return markdown
  }

  // 最初の doc は「渡し終えたもの」。開いただけで保存が走らないように、ここを基準にする
  useLayoutEffect(() => {
    if (loading) return
    get()?.action((ctx) => { pushedDoc.current = ctx.get(editorViewCtx).state.doc })
  }, [loading, get])

  // ⚠️ layout effect で外す。listener は 200ms まとめてから知らせ、消えるときは捨てるので、
  //    エディタが壊される前に残りを取りに行かないと最後の数文字が落ちる
  useLayoutEffect(() => drafts.attach(path, {
    pull: () => pull.current(),
    replace: (body) => {
      get()?.action((ctx) => {
        const view = ctx.get(editorViewCtx)
        const tr = replaceDoc(view.state, ctx.get(parserCtx)(body), true)
        if (tr !== null) view.dispatch(tr.setMeta(ALLOW_LOCKED, true))
        pushedDoc.current = view.state.doc
      })
    },
  }), [path, get])

  /**
   * リンク解決に要るものを React 側から差し込む。
   * ノート一覧が変わったら空の transaction を投げて decoration を貼り直す
   * (decoration の再計算は state の変化でしか起きないため)。
   */
  useEffect(() => {
    setEditorEnv({
      notes, tags, currentPath: path, open: onOpenLink, create: onCreateLink, openTag: onOpenTag,
    })
    if (loading) return
    get()?.action((ctx) => {
      const view = ctx.get(editorViewCtx)
      view.dispatch(view.state.tr)
    })
  }, [loading, get, notes, tags, path, onOpenLink, onCreateLink, onOpenTag])

  /**
   * ノートを開き直したときにスクロールとカーソルを戻す (task #2)。
   *
   * 復元でフォーカスは奪わない。ツリーやパレットから開いた直後に
   * キー入力の行き先が勝手に本文へ移ると、続けて操作している側が壊れるため。
   */
  useEffect(() => {
    if (loading) return undefined
    let view: EditorView | undefined
    get()?.action((ctx) => { view = ctx.get(editorViewCtx) })
    if (view === undefined) return undefined
    const pmView = view
    const scroller = scrollParentOf(pmView.dom.parentElement)

    const saved = getNoteViewState(path)
    if (saved !== undefined) {
      const pos = Math.min(Math.max(saved.cursor, 0), pmView.state.doc.content.size)
      pmView.dispatch(pmView.state.tr.setSelection(TextSelection.near(pmView.state.doc.resolve(pos))))
      if (scroller !== null) scroller.scrollTop = saved.scrollTop
      viewState.current = { ...saved }
    }

    const onScroll = (): void => {
      viewState.current.scrollTop = scroller?.scrollTop ?? 0
    }
    scroller?.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      scroller?.removeEventListener('scroll', onScroll)
      saveNoteViewState(path, { ...viewState.current })
    }
  }, [loading, get, path])

  return <Milkdown />
}

export interface EditorProps {
  /** 開いているノートの vault パス。表示状態を憶える単位になる */
  path: string
  /** vault の全ノート。`[[リンク]]` の解決と補完に使う */
  notes: readonly string[]
  /** vault のタグ。`#` の補完に使う */
  tags: readonly string[]
  /** リンクをクリックしたとき */
  onOpenLink: (path: string, find?: string, line?: number) => void
  /** 壊れリンクをクリックしたとき (新規作成) */
  onCreateLink: (target: string) => void
  /** タグをクリックしたとき (詳細検索へ) */
  onOpenTag: (tag: string) => void
  /** 有効な機能が持ち込む Milkdown プラグイン */
  beforePreset: MilkdownPlugin[]
  afterPreset: MilkdownPlugin[]
  /** バーの左側 (履歴の移動といまいる場所)。シェルが作る */
  lead?: ReactNode
  /** 本文の上に出すもの (プロパティ)。どちらの表示モードでも出す */
  header?: ReactNode
  /** 機能が差し込むノート操作 (★ など)。シェルが集めて渡す */
  actions?: ReactNode
  /** `full` でなければ、読むだけにする */
  serverMode?: ServerMode
  /** 自分の編集を捨てて、ファイルの中身を読み直す (保存が競合したとき) */
  onDiscard: () => void
}

const EMPTY_DRAFT: DraftSnapshot = { body: '', status: 'saved' }

/**
 * 自動保存なので、待っているだけの間は点の色だけ変える。
 * 文字まで赤くするのは**人が何かしないと進まないとき**だけ (ui-design-system)
 */
const SAVE_LABEL: Record<SaveStatus, string> = {
  saved: '保存済み',
  pending: '未保存',
  saving: '保存中…',
  error: '保存できません。もう一度試す',
  conflict: '保存を止めています',
}

/**
 * ソースモードのトグルは一級市民 (ADR-0035 の受け入れ条件 1)。
 * 外部エディタ・git・エージェントが同じファイルを直接触る以上、必須。
 * **文書単位**で切り替える (行単位ではない)。
 */
export function Editor({
  path, notes, tags, onDiscard, onOpenLink, onCreateLink, onOpenTag, beforePreset, afterPreset, actions, lead, header,
  serverMode = 'full',
}: EditorProps): JSX.Element {
  const locked = serverMode !== 'full'
  const [mode, setMode] = useState<Mode>('wysiwyg')
  const [merging, setMerging] = useState<DraftConflict | null>(null)
  const { body, status, gone } = useSyncExternalStore(drafts.subscribe, () => drafts.get(path) ?? EMPTY_DRAFT)

  // ノートを離れるときは待たずに保存する
  useEffect(() => () => { void drafts.flush(path) }, [path])

  /**
   * ソースモードは**中身の高さまで伸ばす**。textarea の中でスクロールさせると、
   * 本文のスクロール (`.main`) と二重になって迷子になる。
   */
  const sourceRef = useRef<HTMLTextAreaElement | null>(null)
  /** ソースモードで最後に見えていた文と、カーソルの位置 */
  const sourceShown = useRef<{ body: string | null; at: readonly [number, number] }>({ body: null, at: [0, 0] })
  useLayoutEffect(() => {
    const area = sourceRef.current
    if (area === null) return
    // 外の変更が入ると、ブラウザはカーソルを末尾へ飛ばす。いた所に戻す
    const shown = sourceShown.current
    sourceShown.current = { body, at: shown.at }
    if (shown.body !== null && shown.body !== body) {
      const [start, end] = shown.at.map((offset) => movedOffset(shown.body ?? '', body, offset))
      if (document.activeElement === area) area.setSelectionRange(start ?? 0, end ?? 0)
    }
    area.style.height = 'auto'
    area.style.height = `${String(area.scrollHeight)}px`
  }, [body, mode])

  const save = useCallback(() => { void drafts.flush(path) }, [path])

  return (
    <div className="editor">
      <div className="editor-toolbar">
        <div className="toolbar-inner">
        {lead}
        <div className="mode-toggle segments" role="group" aria-label="表示モード">
          <button
            type="button"
            aria-pressed={mode === 'wysiwyg'}
            onClick={() => setMode('wysiwyg')}
          >
            {locked ? '表示' : '編集'}
          </button>
          <button
            type="button"
            aria-pressed={mode === 'source'}
            onClick={() => setMode('source')}
          >
            .md
          </button>
        </div>
        {/*
          ⚠️ **frontmatter の有無でバーの中身を増やさない。** 以前は「frontmatter」バッジを
          出していたが、★ を押した瞬間にバッジが現れて右のものが動いた。
          frontmatter があるかどうかは、右のプロパティパネルを見れば分かる。
        */}
        {locked ? (
          <span className="server-mode" title={`サーバーが LOAMIUM_MODE=${serverMode} で動いているので、ここでは直せません`}>
            <Lock size={12} />{serverMode === 'read-only' ? '読み取り専用' : '追記のみ'}
          </span>
        ) : (
          <button
            type="button"
            className={`save-status is-${status}`}
            title={status === 'pending' ? '今すぐ保存 (Ctrl+S)' : undefined}
            onClick={save}
            disabled={status !== 'pending' && status !== 'error'}
          >
            {SAVE_LABEL[status]}
          </button>
        )}
        {actions}
        </div>
        {/* 上に貼り付くバーの中に置く。本文側だとスクロール中に見えない */}
        {status === 'conflict' && (
          <div className="save-conflict" role="alert">
            <p>{gone === true ? 'このノートは別の場所で削除されました' : '同じ所が、別の場所でも変更されています。選ぶまで保存を止めています'}</p>
            {gone === true
              ? <button type="button" onClick={() => { void drafts.overwrite(path) }}>この本文で作り直す</button>
              : <button type="button" onClick={() => { setMerging(drafts.conflict(path)) }}>違いを見て選ぶ</button>}
            <button type="button" onClick={onDiscard}>自分の編集を捨てる</button>
          </div>
        )}
      </div>
      {/* 貼り付くバーや本文の重なりに巻き込まれないよう、画面の上に直に出す */}
      {merging !== null && createPortal(
        <MergeDialog
          title="どちらを残しますか"
          sub={path}
          parts={merging.parts}
          theirsLabel="別の場所の変更"
          onResolve={(text) => { setMerging(null); void drafts.resolve(path, text, merging.theirs) }}
          onClose={() => { setMerging(null) }}
        />,
        document.body,
      )}

      {/* 変換中かどうかは本文だけの話なので、下の onComposition の外に置く */}
      {header}

      <div
        className="editor-body"
        onCompositionStart={() => { drafts.setComposing(path, true) }}
        onCompositionEnd={() => { drafts.setComposing(path, false) }}
      >
        {mode === 'wysiwyg' ? (
        <MilkdownProvider>
          {/*
            ⚠️ **本文を key にしない。** 保存のたびに作り直されて、カーソルとスクロールが飛ぶ。
            ノートの切り替えと読み直しは、シェルが Editor ごと作り直す。
          */}
          <MilkdownHost
            path={path}
            initialBody={body}
            notes={notes}
            tags={tags}
            onOpenLink={onOpenLink}
            onCreateLink={onCreateLink}
            onOpenTag={onOpenTag}
            beforePreset={beforePreset}
            afterPreset={afterPreset}
            locked={locked}
          />
        </MilkdownProvider>
        ) : (
          <textarea
            ref={sourceRef}
            className="source-view"
            value={body}
            spellCheck={false}
            readOnly={locked}
            onSelect={(e) => {
              const { value, selectionStart, selectionEnd } = e.currentTarget
              sourceShown.current = { body: value, at: [selectionStart, selectionEnd] }
            }}
            onChange={(e) => {
              const { value, selectionStart, selectionEnd } = e.target
              sourceShown.current = { body: value, at: [selectionStart, selectionEnd] }
              drafts.edit(path, value)
            }}
          />
        )}
      </div>
    </div>
  )
}

export { editorViewCtx, serializerCtx }

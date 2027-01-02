import {
  Fragment, useCallback, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type JSX,
} from 'react'
import { FileText } from 'lucide-react'
import { joinFrontmatter, splitFrontmatter, type ServerMode } from '@loamium/shared'
import { Editor } from './editor/Editor'
import { InfoPanel } from './components/InfoPanel'
import { Resizer } from './components/Resizer'
import { AppBar } from './components/AppBar'
import { AppMenuButton } from './components/AppMenuButton'
import { LogoMark } from './components/LogoMark'
import { isFrameless } from './window-frame'
import { PageLead } from './components/PageLead'
import { SidebarActions, SidebarBody, SidebarBrand } from './components/Sidebar'
import { Drawer } from './components/Drawer'
import { drafts } from './drafts'
import { vaultEvents } from './vault-events'
import { BREAKPOINT, useIsMobile } from './use-media'
import { matchesKeys, ShellProvider, type Shell } from './feature'
import { editorPlugins, enabledFeatures } from './features'
import { scrollToTextWhenReady, type Spot } from './scroll-to-text'
import { EMPTY_SEARCH, pathFromSearch, searchParamsFromSearch, useRoute } from './route'
import { forgetNoteViewState, renameNoteViewState } from './editor/view-state'
import {
  ApiError, createFolder, createNote, fetchJournal, fetchServerInfo, fetchTags, fetchTree,
  copyPath, fileUrl, listNotes, movePath, readNote, removePath, type TreeNode,
} from './api'

const PANEL_KEY = 'loamium.panel-open'
/** ペインの幅は憶えておく (毎回引き直させない) */
const SIDEBAR_W_KEY = 'loamium.sidebar-width'
const PANEL_W_KEY = 'loamium.panel-width'
const SIDEBAR_W = { min: 200, max: 460, default: 264 }
const PANEL_W = { min: 220, max: 520, default: 300 }

const storedWidth = (key: string, fallback: number, min: number, max: number): number => {
  const value = Number(window.localStorage.getItem(key))
  return Number.isFinite(value) && value > 0 ? Math.min(Math.max(value, min), max) : fallback
}

export function App(): JSX.Element {
  // 開いているノートは URL が持つ。戻る/進むがそのままノート履歴になる (task #2)
  const { path: current, search, canBack, canForward, navigate, navigateSearch } = useRoute()
  const [tree, setTree] = useState<TreeNode[]>([])
  /** vault の全ノート。`[[リンク]]` の解決と補完に渡す */
  const [notes, setNotes] = useState<string[]>([])
  /** vault のタグ。`#` の補完に渡す */
  const [tags, setTags] = useState<string[]>([])
  /**
   * サーバーに登録されている機能。**これが UI 機能の有効・無効を決める** (取得前は null)。
   * `app.ts` から機能を外すと、リロードで UI 側も消える
   */
  const [serverFeatures, setServerFeatures] = useState<string[] | null>(null)
  const [mode, setMode] = useState<ServerMode>('full')
  const [content, setContent] = useState<string | null>(null)
  /** 開こうとしたノートが無い (外で消された・名前が変わった) */
  const [missing, setMissing] = useState(false)
  const currentRef = useRef(current)
  currentRef.current = current
  /** 保存できずに残っているノート。別のノートへ移ったあとも気づけるように出す */
  const troubled = useSyncExternalStore(drafts.subscribe, drafts.troubled).filter((path) => path !== current)
  const [error, setError] = useState<string | null>(null)
  /** 本文を強制的に読み直すための世代番号 (リネームでリンクが書き換わったときなど) */
  const [reloadToken, setReloadToken] = useState(0)
  /** 前に出ている機能の画面 (どの機能か。何を見せるかは機能が持つ) */
  const [featureView, setFeatureView] = useState<string | null>(null)
  /** モバイルのドロワー。**開閉はシェルが持つ** (機能はどこに置かれるかを知らない) */
  const isMobile = useIsMobile()
  const [navOpen, setNavOpen] = useState(false)
  const [infoOpen, setInfoOpen] = useState(false)
  /** 右パネルの前に出ているタブ (機能の名前)。null = インフォ */
  const [panelTab, setPanelTab] = useState<string | null>(null)
  const [sidebarWidth, setSidebarWidth] = useState(
    () => storedWidth(SIDEBAR_W_KEY, SIDEBAR_W.default, SIDEBAR_W.min, SIDEBAR_W.max))
  const [panelWidth, setPanelWidth] = useState(
    () => storedWidth(PANEL_W_KEY, PANEL_W.default, PANEL_W.min, PANEL_W.max))
  const [panelOpen, setPanelOpen] = useState(() => {
    const stored = window.localStorage.getItem(PANEL_KEY)
    // 画面が狭いときは既定で閉じる (本文の場所を先に確保する)
    if (stored === null) return !window.matchMedia(`(max-width: ${String(BREAKPOINT.tablet)}px)`).matches
    return stored !== 'false'
  })
  /** 開いた直後に本文中で光らせる語 (検索から飛んできたとき) */
  const [pendingNeedle, setPendingNeedle] = useState<Spot | null>(null)

  /** 失敗しても画面は生かす。理由はそのまま出す (409「すでに存在します」等) */
  const run = useCallback(async (fn: () => Promise<void>): Promise<void> => {
    try {
      setError(null)
      await fn()
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.message : String(err))
    }
  }, [])

  const refresh = useCallback(async (): Promise<void> => {
    const [nextTree, nextNotes, nextTags] = await Promise.all([fetchTree(), listNotes(), fetchTags()])
    setTree(nextTree)
    setNotes(nextNotes)
    setTags(nextTags.map((entry) => entry.tag))
  }, [])

  // 未保存の編集を守る (task #53)。前回の控えの引き取りは、ノートを読む effect より先に済ませる
  useEffect(() => {
    drafts.recover()
    const offSaved = drafts.onSaved((path, body) => {
      vaultEvents.touch(path)
      if (path !== currentRef.current) return
      // frontmatter は画面のものを残す (プロパティの変更が書き込み途中でも戻さない)
      setContent((prev) => (prev === null
        ? null : joinFrontmatter({ frontmatter: splitFrontmatter(prev).frontmatter, body })))
    })
    const offSynced = drafts.onSynced((path, text) => {
      if (path === currentRef.current) setContent((prev) => (prev === null ? null : text))
    })
    const flush = (): void => { void drafts.flushAll() }
    const onVisibility = (): void => { if (document.visibilityState === 'hidden') flush() }
    const onBeforeUnload = (event: BeforeUnloadEvent): void => {
      if (drafts.wouldLoseWork()) event.preventDefault()
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('beforeunload', onBeforeUnload)
    window.addEventListener('pagehide', flush)
    window.addEventListener('online', flush)
    return () => {
      offSaved()
      offSynced()
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('beforeunload', onBeforeUnload)
      window.removeEventListener('pagehide', flush)
      window.removeEventListener('online', flush)
    }
  }, [])

  // 外からの変更に追従する (task #46)。機能はそれぞれ vaultEvents を購読して取り直す
  useEffect(() => {
    const off = vaultEvents.subscribe((paths) => {
      refresh().catch(() => { /* つながらないだけ。戻ればまた知らせが来る */ })
      const path = currentRef.current
      if (path !== null && (paths === null || paths.has(path))) void drafts.sync(path)
    })
    const disconnect = vaultEvents.connect()
    return () => { off(); disconnect() }
  }, [refresh])

  /** ジャーナルを開く。遅延生成されたらツリーを引き直す */
  const openJournal = useCallback((date?: string) => {
    void run(async () => {
      const journal = await fetchJournal(date)
      setFeatureView(null)
      setNavOpen(false)
      navigate(journal.path)
      if (journal.created) await refresh()
    })
  }, [navigate, refresh, run])

  // 起動時: URL にノートが載っていればそれを開く。無ければ今日のジャーナルへ着地する
  // (VISION: ジャーナル中心のワークフロー)。着地は履歴に積まない
  useEffect(() => {
    fetchServerInfo().then((info) => { setServerFeatures(info.features); setMode(info.mode) })
      .catch(() => { setServerFeatures(null) })
    void run(refresh)
    const nowhere = (): boolean => (
      pathFromSearch(window.location.search) === null && searchParamsFromSearch(window.location.search) === null)
    if (nowhere()) {
      void run(async () => {
        const journal = await fetchJournal()
        // 待っている間に人がノートや検索を開いていたら、そちらを残す
        if (nowhere()) navigate(journal.path, { replace: true })
        if (journal.created) await refresh()
      })
    }
    // 起動時に一度だけ
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const dismiss = useCallback(() => {
    setNavOpen(false)
    setInfoOpen(false)
  }, [])

  const open = useCallback((path: string) => {
    // 添付 (.md 以外) はノートとして開けない。そのまま配る URL を別タブで見せる
    if (!path.endsWith('.md')) { window.open(fileUrl(path), '_blank', 'noreferrer'); return }
    // ノートを開いたら本文が主役。機能の画面は引っ込める
    setFeatureView(null)
    setPendingNeedle(null)
    navigate(path)
    dismiss()
  }, [dismiss, navigate])

  // URL のノートを読む。戻る/進むで来たときもここを通る
  useEffect(() => {
    if (current === null) {
      setContent(null)
      return undefined
    }
    let live = true
    setContent(null)
    setMissing(false)
    void run(async () => {
      // 離れたときの保存が終わる前に読むと、古い中身を掴む
      await drafts.flush(current)
      let text: string
      try {
        text = await readNote(current)
      } catch (err: unknown) {
        // 読めなくても、手元に残っている編集は見せる
        const unsaved = drafts.unsavedText(current)
        if (unsaved === null) {
          if (live && err instanceof ApiError && err.status === 404) { setMissing(true); return }
          throw err
        }
        if (live) setContent(unsaved)
        return
      }
      if (!live) return
      drafts.open(current, text)
      setContent(text)
    })
    return () => { live = false }
  }, [current, reloadToken, run])

  // ESC で選択解除と blur。エディタ内で既に処理済み (ノードを抜ける等) なら触らない。
  // ⚠️ 機能のコマンドとは別扱い: これはシェル自身の挙動 (どの機能にも属さない)
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      const active = document.activeElement
      if (active instanceof HTMLElement && active !== document.body) active.blur()
      window.getSelection()?.removeAllRanges()
    }
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('keydown', onKey) }
  }, [])

  /** 検索結果を開く。本文が描画されてから該当箇所までスクロールする */
  const openHit = useCallback((path: string, needle: string, line?: number) => {
    if (path !== current) open(path) // 同じノート内の移動は再読み込み不要
    setPendingNeedle({ text: needle, line })
  }, [current, open])

  const openLink = useCallback((path: string, find?: string, line?: number) => {
    if (find === undefined) open(path)
    else openHit(path, find, line)
  }, [open, openHit])

  useEffect(() => {
    if (pendingNeedle === null || content === null) return undefined
    // 済んだら忘れる。残すと、自動保存で本文が変わるたびにそこへ引き戻される
    return scrollToTextWhenReady(pendingNeedle, content, () => { setPendingNeedle(null) })
  }, [pendingNeedle, content])

  /**
   * 壊れリンクをクリックしたら、その名前でノートを作って開く (task #4)。
   * 置き場所は**リンク元と同じフォルダ**。`[[フォルダ/名前]]` と書いてあればそのパス。
   * 先頭が `/` なら vault の直下から。
   */
  const createFromLink = useCallback((target: string) => {
    const clean = target.trim().replace(/\.md$/i, '')
    const dir = current !== null && current.includes('/') ? current.slice(0, current.lastIndexOf('/')) : ''
    const path = clean.includes('/') || dir === '' ? `${clean.replace(/^\/+/, '')}.md` : `${dir}/${clean}.md`
    void run(async () => {
      const title = clean.slice(clean.lastIndexOf('/') + 1)
      await createNote(path, `# ${title}\n`)
      await refresh()
      navigate(path)
    })
  }, [current, navigate, refresh, run])

  /** 詳細検索ページを開く (task #8) */
  const openSearchPage = useCallback(() => {
    setFeatureView(null)
    navigateSearch(EMPTY_SEARCH, { replace: false })
    dismiss()
  }, [dismiss, navigateSearch])

  /** タグをクリックしたら詳細検索へ (task #8 / #9) */
  const openTag = useCallback((tag: string) => {
    setFeatureView(null)
    navigateSearch({ ...EMPTY_SEARCH, tags: [tag] }, { replace: false })
    dismiss()
  }, [dismiss, navigateSearch])

  // 情報パネルの開閉は憶えておく (毎回開き直させない)
  useEffect(() => { window.localStorage.setItem(PANEL_KEY, String(panelOpen)) }, [panelOpen])

  const discardDraft = useCallback(() => {
    if (current === null) return
    setContent(null)
    drafts.discard(current)
    setReloadToken((v) => v + 1)
  }, [current])

  // Mod+S。保存はどの機能にも属さないのでシェルが持つ。ブラウザの「ページを保存」は出さない
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (!matchesKeys('Mod+s', e)) return
      e.preventDefault()
      if (!e.isComposing && currentRef.current !== null) void drafts.flush(currentRef.current)
    }
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('keydown', onKey) }
  }, [])

  /** 取り直す。編集中の本文は捨てない (`drafts` が突き合わせる) */
  const reload = useCallback(() => {
    vaultEvents.touch(null)
    if (content === null) setReloadToken((v) => v + 1)
  }, [content])

  const onCreate = useCallback((parent: string, name: string, kind: 'folder' | 'note') => {
    const path = parent === '' ? name : `${parent}/${name}`
    void run(async () => {
      if (kind === 'folder') {
        await createFolder(path)
      } else {
        const notePath = path.endsWith('.md') ? path : `${path}.md`
        await createNote(notePath, `# ${notePath.slice(notePath.lastIndexOf('/') + 1).replace(/\.md$/, '')}\n`)
        await refresh()
        open(notePath)
        return
      }
      await refresh()
    })
  }, [open, refresh, run])

  const onRename = useCallback((from: string, to: string) => {
    void run(async () => {
      // 先に書き出す。リンクの書き換えはディスクの中身に対して行われる
      await drafts.flushAll()
      await movePath(from, to)
      drafts.rename(from, to)
      await refresh()
      renameNoteViewState(from, to)
      // 移動で本文中の [[リンク]] がサーバー側で書き換わることがある。
      // 開いているノートが対象だと画面が古いままになるので読み直す
      setReloadToken((v) => v + 1)
      // 開いているノート (またはその親フォルダ) が動いたら追従する。
      // 履歴には積まない — 戻ると存在しないパスに着地してしまうため
      if (current === from) navigate(to, { replace: true })
      else if (current !== null && current.startsWith(`${from}/`)) {
        navigate(to + current.slice(from.length), { replace: true })
      }
    })
  }, [current, navigate, refresh, run])

  const onCopy = useCallback((path: string) => {
    void run(async () => {
      // 打ったばかりの文字も複製に入れる
      await drafts.flushAll()
      const copied = await copyPath(path)
      await refresh()
      if (copied.endsWith('.md')) open(copied)
    })
  }, [open, refresh, run])

  const onDelete = useCallback((node: TreeNode) => {
    void run(async () => {
      // 書き込み途中のものが、消したあとにファイルを作り直さないように待つ
      await drafts.flushAll()
      await removePath(node.path, node.type)
      drafts.forget(node.path)
      await refresh()
      forgetNoteViewState(node.path)
      if (current !== null && (current === node.path || current.startsWith(`${node.path}/`))) {
        navigate(null, { replace: true })
      }
    })
  }, [current, navigate, refresh, run])

  const features = enabledFeatures(serverFeatures)
  const shell: Shell = {
    mode,
    notes,
    tags,
    tree,
    currentPath: current,
    content,
    patchContent: setContent,
    search,
    openNote: open,
    openHit,
    openTag,
    openSearch: openSearchPage,
    openFeatureView: setFeatureView,
    openPanel: (name) => {
      setPanelTab(name)
      setNavOpen(false)
      if (isMobile) setInfoOpen(true)
      else setPanelOpen(true)
    },
    setSearch: (next) => { navigateSearch(next) },
    dismiss,
    commands: () => features.flatMap((feature) => feature.commands?.(shell) ?? []),
    // 1 つの機能が読めなくても、ほかのコマンドは出す
    loadCommands: async () => [
      ...shell.commands(),
      ...(await Promise.all(features.map((feature) => feature.loadCommands?.(shell).catch(() => []) ?? []))).flat(),
    ],
    openJournal,
    createEntry: onCreate,
    newNoteWays: features.flatMap((feature) => feature.newNote ?? []),
    settings: features.flatMap((feature) => feature.settings ?? []),
    entryMenu: (node) => features.flatMap((feature) => feature.entryMenu?.(node, shell) ?? []),
    renameEntry: onRename,
    copyEntry: onCopy,
    deleteEntry: onDelete,
  }
  const viewFor = (params: typeof search): (typeof features)[number] | undefined => features.find((feature) =>
    feature.view?.match({ path: current, search: params, feature: featureView }) === true)
  // 機能が前に出した画面が先。検索の途中で設定などを開いても、検索の画面に隠れない
  const view = (featureView === null ? undefined : viewFor(null)) ?? viewFor(search)
  /** 一覧の画面を重ねている間は、裏のノートの情報を出さない */
  const infoPath = view === undefined ? current : null

  /** いまどこにいるか (上のバーに出す) */
  const crumbs = view?.view !== undefined
    ? [view.view.title]
    : current === null ? [] : current.replace(/\.md$/i, '').split('/')
  const title = crumbs.at(-1) ?? 'Loamium'
  const commands = shell.commands()

  /**
   * 機能が宣言したキーバインドを張る。**シェルは何のキーかを知らない。**
   * 入力欄にいても効かせる (パレットは打鍵中に開きたい)。
   */
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent): void => {
      const hit = commands.find((command) => command.keys !== undefined && matchesKeys(command.keys, e))
      if (hit === undefined) return
      e.preventDefault()
      hit.run()
    }
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('keydown', onKey) }
  })

  const errorBar = error === null ? null : <p className="app-error is-bar" role="alert">{error}</p>
  // モバイルでは上部バーが同じ役目を持つ
  const lead = isMobile ? null : (
    <PageLead canBack={canBack} canForward={canForward} onReload={reload} crumbs={crumbs} error={error} />
  )
  /** エディタ以外の画面にも同じバーを出す (画面ごとに上端の高さを変えない) */
  const plainBar = lead === null ? null : <div className="editor-toolbar"><div className="toolbar-inner">{lead}</div></div>

  return (
    <ShellProvider value={shell}>
    <div
      className={`app${panelOpen ? ' panel-open' : ''}${isMobile ? ' is-mobile' : ''}`}
      style={{ '--sidebar-w': `${String(sidebarWidth)}px`, '--panel-w': `${String(panelWidth)}px` } as CSSProperties}
    >
      {isMobile && (
        <AppBar
          title={title}
          canOpenInfo={infoPath !== null || features.some((feature) => feature.panelTab !== undefined)}
          onOpenNav={() => { setNavOpen(true) }}
          onOpenInfo={() => { setInfoOpen(true) }}
          // パレットから詳細検索にもコマンドにも行ける。検索の機能が無ければ、その画面だけ開く
          onSearch={commands.find((command) => command.id === 'search.palette')?.run ?? openSearchPage}
        />
      )}
      {!isMobile && (
      <aside className="sidebar">
        <SidebarBrand features={features} />
        <SidebarBody features={features} />
      </aside>
      )}
      {!isMobile && (
      <Resizer
        side="left"
        width={sidebarWidth}
        min={SIDEBAR_W.min}
        max={SIDEBAR_W.max}
        reset={SIDEBAR_W.default}
        onChange={setSidebarWidth}
        onCommit={(w) => { window.localStorage.setItem(SIDEBAR_W_KEY, String(w)) }}
        label="サイドバーの幅"
      />
      )}
      <main className="main">
        {isMobile && errorBar}
        {(view !== undefined || current === null || content === null) && plainBar}
        {view !== undefined ? (
          view.view?.render()
        ) : current === null ? (
          <div className="empty-state">
            <span className="empty-glyph"><FileText size={30} /></span>
            <h2>ようこそ Loamium へ</h2>
            <p>
              ノートが開かれていません。今日のジャーナルを開いて書き始めるのがおすすめです。
              ノートはすべて普通の Markdown ファイルとして vault に保存されます。
            </p>
            <div className="empty-actions">
              {commands.filter((command) => command.welcome === true).map((command, index) => (
                <button key={command.id} type="button" className={`btn${index === 0 ? ' is-primary' : ''}`} onClick={command.run}>
                  {command.title}
                </button>
              ))}
            </div>
            <div className="empty-hint">
              {!isMobile && <span><kbd>Ctrl</kbd>+<kbd>K</kbd> で探す</span>}
              <span><code>[[</code> でノートにリンク</span>
              <span><code>/</code> で見出しや表を入れる</span>
            </div>
          </div>
        ) : content === null ? (
          <p className="empty">{missing ? (mode === 'read-only' ? 'このノートはありません。サーバーが読み取り専用なので、新しくは作れません' : 'このノートは見つかりません。消されたか、名前が変わっています') : '読み込んでいます'}</p>
        ) : (
          <Editor
            // 編集できるかは、作るときに決まる
            key={`${mode}:${current}`}
            path={current}
            serverMode={mode}
            notes={notes}
            tags={tags}
            onDiscard={discardDraft}
            onOpenLink={openLink}
            onCreateLink={createFromLink}
            onOpenTag={openTag}
            lead={lead}
            header={features.map((f) => (
              f.noteHeader === undefined ? null : <Fragment key={f.name}>{f.noteHeader({ path: current })}</Fragment>
            ))}
            actions={features.map((f) => (
              f.noteAction === undefined ? null : <Fragment key={f.name}>{f.noteAction({ path: current })}</Fragment>
            ))}
            beforePreset={editorPlugins(features, 'before-preset')}
            afterPreset={editorPlugins(features, 'after-preset')}
          />
        )}
        {troubled.length > 0 && (
          <div className="unsaved-notice" role="status">
            <span>保存できていないノート</span>
            {troubled.map((path) => (
              <button type="button" key={path} onClick={() => { open(path) }}>{path}</button>
            ))}
          </div>
        )}
      </main>
      {panelOpen && !isMobile && (
        <Resizer
          side="right"
          width={panelWidth}
          min={PANEL_W.min}
          max={PANEL_W.max}
          reset={PANEL_W.default}
          onChange={setPanelWidth}
          onCommit={(w) => { window.localStorage.setItem(PANEL_W_KEY, String(w)) }}
          label="情報パネルの幅"
        />
      )}
      {!isMobile && (
        <InfoPanel
          open={panelOpen}
          onToggle={() => { setPanelOpen((v) => !v) }}
          path={infoPath}
          features={features}
          tab={panelTab}
          onTab={setPanelTab}
        />
      )}
    </div>
    {/* モバイルの 2 面はドロワーで重ねる (縦に積まない) */}
    {isMobile && (
      <Drawer open={navOpen} onClose={() => { setNavOpen(false) }} side="left" title="ノート" actions={(
        <>
          {/* 狭い窓ではサイドバーの頭が無いので、アプリのメニューはここに出す */}
          {isFrameless() && <AppMenuButton><LogoMark /></AppMenuButton>}
          <SidebarActions features={features} />
        </>
      )}>
        <SidebarBody features={features} />
      </Drawer>
    )}
    {isMobile && (
      <Drawer open={infoOpen} onClose={() => { setInfoOpen(false) }} side="right" title="情報">
        <InfoPanel open onToggle={() => { setInfoOpen(false) }} path={infoPath} features={features} tab={panelTab} onTab={setPanelTab} />
      </Drawer>
    )}
    {/* 重ねるものはグリッドの外に出す。中に置くと余分な行ができて本文の高さが縮む */}
    {features.map((feature) => (
      feature.overlay === undefined ? null : <Fragment key={feature.name}>{feature.overlay()}</Fragment>
    ))}
    </ShellProvider>
  )
}

import { joinFrontmatter, merge3, mergedText, normalizeForSave, splitFrontmatter, type MergePart } from '@loamium/shared'
import { ApiError, readNoteWithRevision, writeNote } from './api'

/**
 * 編集中の本文と、その自動保存 (task #53)。
 *
 * **React の外に置く。** エディタは画面の切り替えやノートの移動でいつでも消えるので、
 * 下書きをコンポーネントに持たせると一緒に消える (実際に消えていた)。
 *
 * 約束していること:
 * - 打つのが止まったら保存する。ノートを離れる・画面が隠れるときは待たずに保存する
 * - 保存できるまで localStorage に控えを残し、次に開いたときに続きから保存する
 * - **自分の知らない変更を黙って上書きしない。** 書く前にディスクを読み、本文が
 *   最後に見たものと違えば、離れた所の変更は合わせ (`merge3`)、同じ所を変えていたときだけ
 *   `conflict` で止めて人に選んでもらう (task #39 / ADR-0030)
 * - frontmatter は**ディスクにあるものを使う**。プロパティや ★ は別経路で 1 キーずつ
 *   書かれるので、手元の古いものを書き戻すと巻き戻してしまう
 */
export const AUTOSAVE_DELAY_MS = 1500
const RETRY_DELAYS_MS = [2000, 5000, 15_000, 30_000]
/** ほかのタブの控えは、これだけ放置されていたら引き取る (いま打っている最中のものには触らない) */
const ORPHAN_MS = 10_000
const JOURNAL_PREFIX = 'loamium.draft:'
const TAB_KEY = 'loamium.tab-id'

export type SaveStatus = 'saved' | 'pending' | 'saving' | 'error' | 'conflict'

export interface DraftSnapshot {
  /** いまの本文 (frontmatter を除く)。正規化はしていない */
  body: string
  status: SaveStatus
  /** `conflict` の理由が、ノートごと消されたこと */
  gone?: true
}

/** ぶつかっている所と、相手の本文 */
export interface DraftConflict { parts: MergePart[]; theirs: string }

export interface DraftIo {
  /** 無ければ null */
  read: (path: string) => Promise<{ text: string; revision: string | null } | null>
  /** `revision` から変わっていたら 'stale' を返し、書かない。null なら無条件に書く */
  write: (path: string, text: string, revision: string | null) => Promise<'ok' | 'stale'>
}

/** 開いているエディタとの口 */
export interface EditorPort {
  /** まだ知らせていない編集を取りに行く。無ければ null */
  pull: () => string | null
  /** 外で変わった本文に差し替える。カーソルは保つこと */
  replace: (body: string) => void
}

interface Entry {
  path: string
  frontmatter: string | null
  /** 最後に見たディスクの本文 (正規形) */
  base: string
  draft: string
  snapshot: DraftSnapshot
  timer: ReturnType<typeof setTimeout> | null
  inFlight: Promise<void> | null
  retries: number
  /** IME の変換中。確定するまで自動保存しない */
  composing: boolean
  /** 手が離せない間に「外で変わった」と知らされた。終わったら確かめる */
  stale: boolean
  /** 控えを localStorage に残せているか */
  journaled: boolean
  /** 最後の保存を、サーバーが許さなかった */
  refused: boolean
  /** ぶつかっている相手の本文 (正規形)。消されていれば null。`conflict` のときだけ意味を持つ */
  theirs: string | null
}

interface JournalRecord { frontmatter: string | null; base: string; draft: string; tab: string; at: number }

function parseJournal(raw: string | null): JournalRecord | null {
  if (raw === null) return null
  try {
    const value: unknown = JSON.parse(raw)
    if (typeof value !== 'object' || value === null) return null
    const { frontmatter, base, draft, tab, at } = value as Record<string, unknown>
    if (typeof base !== 'string' || typeof draft !== 'string' || typeof tab !== 'string' || typeof at !== 'number') {
      return null
    }
    return { frontmatter: typeof frontmatter === 'string' ? frontmatter : null, base, draft, tab, at }
  } catch {
    return null
  }
}

const isUnder = (path: string, root: string): boolean => path === root || path.startsWith(`${root}/`)

export class DraftStore {
  private entries = new Map<string, Entry>()
  private ports = new Map<string, EditorPort>()
  private listeners = new Set<() => void>()
  private savedListeners = new Set<(path: string, body: string) => void>()
  private syncedListeners = new Set<(path: string, text: string) => void>()
  private troubledPaths: readonly string[] = []

  constructor(private io: DraftIo, private storage: Storage | null, private tab: string) {}

  // --- 購読 ---

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  get(path: string): DraftSnapshot | undefined {
    return this.entries.get(path)?.snapshot
  }

  /** 保存できずに残っているノート */
  readonly troubled = (): readonly string[] => this.troubledPaths

  /** 保存が終わるたびに呼ぶ。`body` は書いた本文 (正規形) */
  onSaved(listener: (path: string, body: string) => void): () => void {
    this.savedListeners.add(listener)
    return () => { this.savedListeners.delete(listener) }
  }

  /** 外の変更を取り込むたびに呼ぶ。`text` は画面に出すべき全文 */
  onSynced(listener: (path: string, text: string) => void): () => void {
    this.syncedListeners.add(listener)
    return () => { this.syncedListeners.delete(listener) }
  }

  // --- エディタとの接続 ---

  /**
   * エディタは変更をまとめてから知らせてくる (200ms)。その前に離れても落とさないよう、
   * 保存の直前にこちらから取りに行く。
   */
  attach(path: string, port: EditorPort): () => void {
    this.ports.set(path, port)
    // 変換の途中で画面が消えると確定の知らせが来ない。開き直したら仕切り直す
    this.setComposing(path, false)
    return () => {
      this.pull(path)
      if (this.ports.get(path) === port) this.ports.delete(path)
    }
  }

  private pull(path: string): void {
    const body = this.ports.get(path)?.pull() ?? null
    if (body !== null) this.edit(path, body)
  }

  /** ディスクから読んだものを渡す。未保存の下書きがあればそちらを残す */
  open(path: string, text: string): void {
    const { frontmatter, body } = splitFrontmatter(text)
    const disk = normalizeForSave(body)
    const entry = this.entries.get(path) ?? this.fromJournal(path)
    if (entry === undefined || !this.isDirty(entry) || normalizeForSave(entry.draft) === disk) {
      if (entry !== undefined) this.stopTimer(entry)
      const next = this.create(path, frontmatter, disk, body)
      this.dropJournal(next)
      this.publish(next, 'saved')
      return
    }
    entry.frontmatter = frontmatter
    this.absorb(entry, disk)
  }

  /** 手元に残っている下書きの全文。ディスクを読めないときに見せる */
  unsavedText(path: string): string | null {
    const entry = this.entries.get(path) ?? this.fromJournal(path)
    if (entry === undefined || !this.isDirty(entry)) return null
    return joinFrontmatter({ frontmatter: entry.frontmatter, body: entry.draft })
  }

  edit(path: string, body: string): void {
    const entry = this.entries.get(path)
    if (entry === undefined || entry.draft === body) return
    entry.draft = body
    if (!this.isDirty(entry) && entry.inFlight === null) {
      this.stopTimer(entry)
      this.dropJournal(entry)
      const stopped = entry.snapshot.status === 'conflict'
      this.publish(entry, 'saved')
      // 自分の編集を元に戻した。ぶつかっていた相手の変更は、まだ画面に無い
      if (stopped) void this.sync(path)
      return
    }
    this.writeJournal(entry)
    // 競合は人が選ぶまで解けない。打ち続けても保存中・競合の表示は変えない
    const keep = entry.snapshot.status === 'conflict' || entry.inFlight !== null
    this.publish(entry, keep ? entry.snapshot.status : 'pending')
    if (!keep) this.schedule(entry)
  }

  setComposing(path: string, composing: boolean): void {
    const entry = this.entries.get(path)
    if (entry === undefined) return
    entry.composing = composing
    if (composing) return
    if (this.isDirty(entry) && entry.snapshot.status !== 'conflict') this.schedule(entry)
    if (entry.stale) void this.sync(path)
  }

  /**
   * ディスクが変わったかもしれないときに呼ぶ (task #46)。**自分の保存の跳ね返りでも呼ばれる**ので、
   * 中身が最後に見たものと同じなら何もしない。編集していなければその場で差し替え、
   * 編集していれば競合にして人に選んでもらう。
   */
  async sync(path: string): Promise<void> {
    for (;;) {
      const entry = this.entries.get(path)
      if (entry === undefined) return
      // 保存中・変換中に本文を差し替えない
      if (entry.inFlight !== null || entry.composing) { entry.stale = true; return }
      entry.stale = false
      const seen = entry.base
      let disk: Awaited<ReturnType<DraftIo['read']>>
      try {
        disk = await this.io.read(path)
      } catch {
        return // つながらないだけ。戻ったときにまた知らせが来る
      }
      if (this.entries.get(path) !== entry) return
      if (entry.inFlight !== null || entry.composing) { entry.stale = true; return }
      if (entry.base !== seen) continue // 読んでいる間に保存が済んだ。いま読んだものは古い
      this.pull(path)
      if (disk === null) { // 外で消された。画面の中身は残して選んでもらう
        this.stopTimer(entry)
        entry.theirs = null
        this.publish(entry, 'conflict')
        return
      }
      this.merge(entry, disk.text)
      return
    }
  }

  private merge(entry: Entry, text: string): void {
    const { frontmatter, body } = splitFrontmatter(text)
    const theirs = normalizeForSave(body)
    entry.frontmatter = frontmatter
    const same = normalizeForSave(entry.draft) === theirs
    if (same || !this.isDirty(entry)) {
      entry.base = theirs
      entry.retries = 0
      if (!same) {
        entry.draft = body
        this.ports.get(entry.path)?.replace(body)
      }
      this.stopTimer(entry)
      this.dropJournal(entry)
      this.publish(entry, 'saved')
    } else if (theirs !== entry.base) {
      this.absorb(entry, theirs)
    } else if (entry.snapshot.status === 'conflict') { // 外の変更が元に戻った
      this.publish(entry, 'pending')
      this.schedule(entry)
    }
    const shown = joinFrontmatter({ frontmatter, body: entry.draft })
    for (const listener of this.syncedListeners) listener(entry.path, shown)
  }

  /** 編集を残したまま、外の変更 `theirs` を取り入れる。ぶつかったら止めて選んでもらう */
  private absorb(entry: Entry, theirs: string): void {
    this.stopTimer(entry)
    if (!this.combine(entry, theirs)) { this.publish(entry, 'conflict'); return }
    if (this.isDirty(entry)) {
      this.writeJournal(entry)
      this.publish(entry, 'pending')
      this.schedule(entry)
    } else {
      this.dropJournal(entry)
      this.publish(entry, 'saved')
    }
  }

  /** 合わせられたら、画面の本文も差し替えて true。だめなら相手の本文を控えて false */
  private combine(entry: Entry, theirs: string): boolean {
    if (theirs === entry.base) return true
    const text = mergedText(merge3(entry.base, normalizeForSave(entry.draft), theirs))
    if (text === null) { entry.theirs = theirs; return false }
    this.adopt(entry, text, theirs)
    return true
  }

  private adopt(entry: Entry, text: string, theirs: string): void {
    entry.base = theirs
    if (normalizeForSave(text) === normalizeForSave(entry.draft)) return
    entry.draft = text
    this.ports.get(entry.path)?.replace(text)
  }

  /** ぶつかっている所。ぶつかっていない・ノートごと消されたなら null */
  conflict(path: string): DraftConflict | null {
    this.pull(path)
    const entry = this.entries.get(path)
    if (entry === undefined || entry.snapshot.status !== 'conflict' || entry.theirs === null) return null
    const { theirs } = entry
    return { parts: merge3(entry.base, normalizeForSave(entry.draft), theirs), theirs }
  }

  /**
   * ぶつかった所を選び終えた本文にする。`theirs` は選ぶときに見ていた相手の本文。
   * 選んでいる間にまた変わっていれば、保存の手前でもう一度合わせる
   */
  async resolve(path: string, text: string, theirs: string): Promise<void> {
    const entry = this.entries.get(path)
    if (entry === undefined || entry.inFlight !== null) return
    this.adopt(entry, text, theirs)
    this.writeJournal(entry)
    this.publish(entry, 'pending')
    await this.flush(path)
    // 相手とまったく同じ文を選んだときは、書くものが無い
    if (!this.isDirty(entry) && entry.snapshot.status === 'pending') {
      this.dropJournal(entry)
      this.publish(entry, 'saved')
    }
  }

  // --- 保存 ---

  /** いますぐ保存する。保存し終えた (または保存するものが無い) なら true */
  async flush(path: string): Promise<boolean> {
    this.pull(path)
    for (;;) {
      const entry = this.entries.get(path)
      if (entry === undefined) return true
      if (entry.inFlight !== null) {
        await entry.inFlight
        if (entry.snapshot.status === 'error') return false
        continue
      }
      if (!this.isDirty(entry)) return true
      if (entry.snapshot.status === 'conflict') return false
      await this.start(entry, false)
      if (this.failed(entry)) return false
    }
  }

  async flushAll(): Promise<boolean> {
    const results = await Promise.all([...this.entries.keys()].map((path) => this.flush(path)))
    return results.every(Boolean)
  }

  /** 競合したとき: 自分の編集で上書きする */
  async overwrite(path: string): Promise<void> {
    this.pull(path)
    const entry = this.entries.get(path)
    if (entry === undefined || entry.inFlight !== null) return
    await this.start(entry, true)
  }

  /** 競合したとき: 自分の編集を捨てる。このあと読み直すこと */
  discard(path: string): void {
    this.ports.delete(path)
    this.forget(path)
  }

  private failed(entry: Entry): boolean {
    return entry.snapshot.status === 'error' || entry.snapshot.status === 'conflict'
  }

  private start(entry: Entry, force: boolean): Promise<void> {
    this.stopTimer(entry)
    const run = this.save(entry, force).finally(() => { entry.inFlight = null; this.settle(entry) })
    entry.inFlight = run
    this.publish(entry, 'saving')
    return run
  }

  private outcome = new WeakMap<Entry, SaveStatus>()

  private async save(entry: Entry, force: boolean): Promise<void> {
    // **書き戻しは必ず normalizeForSave を通す** (エディタとサーバーの正規形を一致させる)
    try {
      for (;;) {
        let mine = normalizeForSave(entry.draft)
        const disk = await this.io.read(entry.path)
        const split = disk === null ? null : splitFrontmatter(disk.text)
        const theirs = split === null ? null : normalizeForSave(split.body)
        if (theirs !== mine) {
          if (!force && theirs !== entry.base) {
            // 変換中に本文を差し替えると、打っている文字が壊れる。確定したら合わせる
            if (entry.composing) entry.stale = true
            this.pull(entry.path)
            if (theirs === null || entry.composing || !this.combine(entry, theirs)) {
              entry.theirs = theirs
              this.outcome.set(entry, 'conflict')
              return
            }
            this.writeJournal(entry)
            mine = normalizeForSave(entry.draft)
          }
          const frontmatter = split === null ? entry.frontmatter : split.frontmatter
          const text = joinFrontmatter({ frontmatter, body: mine })
          // 読んでから書くまでに変わっていたら、読み直して判定からやり直す
          if (await this.io.write(entry.path, text, disk?.revision ?? null) === 'stale') continue
          entry.frontmatter = frontmatter
        }
        entry.base = mine
        this.outcome.set(entry, 'saved')
        return
      }
    } catch (error: unknown) {
      entry.refused = error instanceof ApiError && error.status === 403
      this.outcome.set(entry, 'error')
    }
  }

  /** 保存が終わったあとの後始末。待っている間に打たれた分があれば続ける */
  private settle(entry: Entry): void {
    if (this.entries.get(entry.path) !== entry) return // 消された・読み直された
    const outcome = this.outcome.get(entry) ?? 'error'
    if (outcome === 'conflict') { if (!entry.composing) entry.stale = false; this.publish(entry, 'conflict'); return }
    if (outcome === 'error') {
      const delay = RETRY_DELAYS_MS[Math.min(entry.retries, RETRY_DELAYS_MS.length - 1)] ?? AUTOSAVE_DELAY_MS
      entry.retries += 1
      this.publish(entry, 'error')
      // サーバーが書き込みを許していないときは、待っても通らない
      if (!entry.refused) this.schedule(entry, delay)
      return
    }
    entry.retries = 0
    if (this.isDirty(entry)) {
      this.writeJournal(entry)
      this.publish(entry, 'pending')
      this.schedule(entry)
    } else {
      this.dropJournal(entry)
      this.publish(entry, 'saved')
    }
    for (const listener of this.savedListeners) listener(entry.path, entry.base)
    if (entry.stale) void this.sync(entry.path)
  }

  private schedule(entry: Entry, delay = AUTOSAVE_DELAY_MS): void {
    this.stopTimer(entry)
    entry.timer = setTimeout(() => {
      entry.timer = null
      // 変換中に保存を挟まない。確定したら setComposing がもう一度予約する
      if (!entry.composing) void this.flush(entry.path)
    }, delay)
  }

  private stopTimer(entry: Entry): void {
    if (entry.timer !== null) clearTimeout(entry.timer)
    entry.timer = null
  }

  // --- 移動・削除・離脱 ---

  /** リネーム・移動に追従する (フォルダなら中身ごと) */
  rename(from: string, to: string): void {
    for (const entry of [...this.entries.values()]) {
      if (!isUnder(entry.path, from)) continue
      this.entries.delete(entry.path)
      this.dropJournal(entry)
      entry.path = to + entry.path.slice(from.length)
      this.entries.set(entry.path, entry)
      if (this.isDirty(entry)) this.writeJournal(entry)
    }
    this.emit()
  }

  /** 下書きを忘れる (ノートを消したとき。フォルダなら中身ごと) */
  forget(path: string): void {
    for (const entry of [...this.entries.values()]) {
      if (!isUnder(entry.path, path)) continue
      this.stopTimer(entry)
      this.entries.delete(entry.path)
      this.dropJournal(entry)
    }
    this.emit()
  }

  /**
   * ページを離れる直前に呼ぶ。控えを残せていれば次に開いたときに続きから保存できるので、
   * **本当に失われるときだけ** true を返す (毎回「離れますか?」と聞かない)。
   */
  wouldLoseWork(): boolean {
    for (const path of [...this.ports.keys()]) this.pull(path)
    return [...this.entries.values()].some((entry) => this.isDirty(entry) && !entry.journaled)
  }

  /** 前回保存できなかった控えを引き取って保存する。起動時に一度呼ぶ */
  recover(now = Date.now()): void {
    if (this.storage === null) return
    const keys = Array.from({ length: this.storage.length }, (_, i) => this.storage?.key(i) ?? '')
    for (const key of keys) {
      if (!key.startsWith(JOURNAL_PREFIX)) continue
      const path = key.slice(JOURNAL_PREFIX.length)
      if (!this.entries.has(path) && this.fromJournal(path, now) === undefined) continue
      void this.flush(path)
    }
  }

  // --- 控え ---

  private fromJournal(path: string, now = Date.now()): Entry | undefined {
    const record = parseJournal(this.storage?.getItem(JOURNAL_PREFIX + path) ?? null)
    if (record === null) return undefined
    if (record.tab !== this.tab && now - record.at < ORPHAN_MS) return undefined
    const entry = this.create(path, record.frontmatter, record.base, record.draft)
    entry.journaled = true
    this.publish(entry, 'pending')
    return entry
  }

  private writeJournal(entry: Entry): void {
    const { frontmatter, base, draft } = entry
    const record: JournalRecord = { frontmatter, base, draft, tab: this.tab, at: Date.now() }
    try {
      this.storage?.setItem(JOURNAL_PREFIX + entry.path, JSON.stringify(record))
      entry.journaled = this.storage !== null
    } catch {
      entry.journaled = false // 容量切れなど。離脱時に確認を出す
    }
  }

  private dropJournal(entry: Entry): void {
    entry.journaled = false
    // 別のタブが打っている最中の控えは消さない
    const record = parseJournal(this.storage?.getItem(JOURNAL_PREFIX + entry.path) ?? null)
    if (record !== null && record.tab !== this.tab && Date.now() - record.at < ORPHAN_MS) return
    this.storage?.removeItem(JOURNAL_PREFIX + entry.path)
  }

  // --- 内部 ---

  private create(path: string, frontmatter: string | null, base: string, draft: string): Entry {
    const entry: Entry = {
      path, frontmatter, base, draft,
      snapshot: { body: draft, status: 'saved' },
      timer: null, inFlight: null, retries: 0, composing: false, stale: false, journaled: false, refused: false, theirs: null,
    }
    this.entries.set(path, entry)
    return entry
  }

  /**
   * ⚠️ **正規形どうしで比べる。** Milkdown の serializer と `normalizeForSave()` は出力が
   * 違うので、素の文字列で比べると開いただけ・保存した直後でも「未保存」になる。
   */
  private isDirty(entry: Entry): boolean {
    return entry.draft !== entry.base && normalizeForSave(entry.draft) !== entry.base
  }

  private publish(entry: Entry, status: SaveStatus): void {
    const gone = status === 'conflict' && entry.theirs === null
    if (entry.snapshot.status !== status || entry.snapshot.body !== entry.draft || (entry.snapshot.gone === true) !== gone) {
      entry.snapshot = { body: entry.draft, status, ...(gone ? { gone } : {}) }
    }
    this.emit()
  }

  private emit(): void {
    const next = [...this.entries.values()].filter((entry) => this.failed(entry) || entry.retries > 0).map((entry) => entry.path)
    if (next.join('\n') !== this.troubledPaths.join('\n')) this.troubledPaths = next
    for (const listener of this.listeners) listener()
  }
}

const restIo: DraftIo = {
  read: async (path) => {
    try {
      return await readNoteWithRevision(path)
    } catch (err: unknown) {
      if (err instanceof ApiError && err.status === 404) return null
      throw err
    }
  },
  write: async (path, text, revision) => {
    try {
      await writeNote(path, text, revision)
      return 'ok'
    } catch (err: unknown) {
      if (err instanceof ApiError && err.status === 412) return 'stale'
      throw err
    }
  },
}

function browserStorage(): Storage | null {
  try { return window.localStorage } catch { return null }
}

/** リロードしても同じ、タブごとの名前 */
function tabId(): string {
  try {
    const known = window.sessionStorage.getItem(TAB_KEY)
    if (known !== null) return known
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
    window.sessionStorage.setItem(TAB_KEY, id)
    return id
  } catch {
    return 'no-session'
  }
}

export const drafts = new DraftStore(restIo, browserStorage(), tabId())

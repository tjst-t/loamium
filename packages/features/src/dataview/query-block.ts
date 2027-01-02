import { $prose } from '@milkdown/kit/utils'
import { Plugin, PluginKey, TextSelection, type EditorState } from '@milkdown/kit/prose/state'
import { Decoration, DecorationSet, type EditorView } from '@milkdown/kit/prose/view'
import { formatJournalDate } from '@loamium/shared'
import { ApiError, apiJson } from '@loamium/ui/src/api'
import { drafts } from '@loamium/ui/src/drafts'
import { vaultEvents } from '@loamium/ui/src/vault-events'
import { attachActions } from '@loamium/ui/src/editor/block-actions'
import { copyText } from '@loamium/ui/src/editor/clipboard'
import { rangeToDelete } from '@loamium/ui/src/editor/hidden-range'
import { getEditorEnv } from '@loamium/ui/src/editor/editor-env'
import { tasksApi, type TaskItem } from '@loamium/features/tasks/contract'
import { fieldButton, onPress, openFieldMenu, openTaskMenu } from '@loamium/features/tasks/task-fields'
import { dataviewApi, QUERY_LANG, type QueryResponse, type QueryResult } from './contract'

/**
 * クエリブロックの描画 (task #20)。
 *
 * **スキーマも serializer も触らない。** ファイルにあるのは ` ```dataview ` の
 * コードフェンスそのままで、結果を widget decoration で添える (mermaid と同じ作り)。
 *
 * 読んでいる間はフェンスを畳み、直すときは**操作バーの「編集」**から開く。
 * 隠したものは Backspace / Delete でまるごと消せる (エディタ規約)。
 */

interface Found {
  /** フェンスノードの位置 */
  pos: number
  to: number
  source: string
}

function queriesIn(state: EditorState): Found[] {
  const out: Found[] = []
  state.doc.descendants((node, pos) => {
    if (node.type.name !== 'code_block') return true
    const language = String(node.attrs['language'] ?? '')
    if (language.toLowerCase() !== QUERY_LANG) return false
    out.push({ pos, to: pos + node.nodeSize, source: node.textContent })
    return false
  })
  return out
}

/** そのフェンスを直している最中か (カーソルが中にある) */
function isEditing(state: EditorState, found: Found): boolean {
  const { from, to } = state.selection
  return from > found.pos && to < found.to
}

/** クエリ文字列 → 結果。同じ文字列は使い回す (打つたびに投げない) */
const cache = new Map<string, QueryResponse>()
const pending = new Set<string>()
/** 結果の中身が変わった回数。widget の key に入れて描き直させる */
const versions = new Map<string, number>()

const runQuery = (query: string): Promise<QueryResponse> => apiJson<QueryResponse>(dataviewApi.run(), {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ query }),
})

/**
 * vault が変わったら結果を取り直す。**届くまで今の結果を出しておく** —
 * 自動保存のたびに「数えています…」へ戻すと、打っている横で高さが揺れる。
 */
async function refreshQueries(view: EditorView): Promise<void> {
  const sources = new Set(queriesIn(view.state).map((found) => found.source))
  await Promise.all([...sources].map(async (source) => {
    const before = cache.get(source)
    if (before === undefined) return
    try {
      const after = await runQuery(source)
      // 待っている間に捨てられた・取り直された。遅れて届いた古い結果で上書きしない
      if (cache.get(source) !== before) return
      if (JSON.stringify(after) === JSON.stringify(before)) return
      cache.set(source, after)
      versions.set(source, (versions.get(source) ?? 0) + 1)
      if (!view.isDestroyed) view.dispatch(view.state.tr)
    } catch {
      // 取り直せないだけ。前の結果を出し続ける
    }
  }))
}

type Task = NonNullable<QueryResult['rows'][number]['task']>
type Change = { checked: boolean } | { key: string; value: string | null }

/** 書けなかった理由。取り直して描き直しても残るように、外に置く */
const notices = new Map<string, string>()

/** 同じタスクか。行番号は見ない (ずれたものを探すときに使う) */
const sameTask = (a: Task, b: TaskItem): boolean =>
  a.text === b.text && a.checked === b.checked && JSON.stringify(a.fields) === JSON.stringify(b.fields)

/** 行がずれたタスクを探し直す。**1 つに決まらなければ選ばない** (別のタスクを書き換えない) */
async function relocate(path: string, task: Task): Promise<void> {
  const { tasks } = await apiJson<{ tasks: TaskItem[] }>(tasksApi.list(path))
  const still = tasks.find((item) => item.line === task.line && item.raw === task.raw)
  const found = still !== undefined ? [still] : tasks.filter((item) => sameTask(task, item))
  const [only] = found
  if (only === undefined || found.length > 1) throw new Error('元のノートが変わっていたので、書かずに読み直しました。もう一度押してください')
  task.line = only.line
  task.raw = only.raw
}

/** 元のファイルの、その 1 行に書く */
async function writeTask(path: string, task: Task, change: Change): Promise<void> {
  const send = async (): Promise<void> => {
    const { raw } = await apiJson<{ raw: string }>(tasksApi.patch(), {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path, line: task.line, raw: task.raw, ...change }),
    })
    task.raw = raw // 描き直す前に続けて押されても、いまの行として通る
  }
  if (drafts.get(path) !== undefined) {
    // 書き出していない編集があると行番号がずれている。保存してから数え直す。
    // ⚠️ 状態を見て省かない。打った直後はまだ「保存済み」に見える (エディタの知らせは 200ms 遅れる)
    if (!await drafts.flush(path)) throw new Error('保存できていない編集があるので、変えられません')
    await relocate(path, task)
  }
  try {
    await send()
  } catch (error: unknown) {
    if (!(error instanceof ApiError) || (error.status !== 409 && error.status !== 404)) throw error
    await relocate(path, task)
    await send()
  }
}

/** 続けて押しても順番に書く。前の書き込みが済む前に次の行番号を決めない */
let writing: Promise<void> = Promise.resolve()

function changeTask(view: EditorView, source: string, path: string, task: Task, change: Change): void {
  writing = writing.then(async () => {
    notices.delete(source)
    try {
      await writeTask(path, task, change)
      // 開いているノート自身の行を変えたら、エディタの中身も古くなっている
      await drafts.sync(path)
    } catch (error: unknown) {
      notices.set(source, error instanceof Error ? error.message : String(error))
    }
    // 結果が同じでも描き直す (押して変わった見た目を、本当の値に戻す)
    versions.set(source, (versions.get(source) ?? 0) + 1)
    await refreshQueries(view)
    if (!view.isDestroyed) view.dispatch(view.state.tr)
  })
}

/** ファイルが変わったら結果は古い。保存やノート切り替えのたびに捨てる */
export function forgetQueries(): void {
  cache.clear()
}

function openNote(path: string): void {
  getEditorEnv().open(path)
}

/** `[[リンク]]` は表示名だけにする (結果は読むためのもの) */
const plain = (text: string): string =>
  text.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_all, target: string, alias?: string) => alias ?? target)

/** ISO の日時は読める形にする (`2026-08-23T04:24:05.356Z` のまま出さない) */
function show(value: unknown): string {
  if (Array.isArray(value)) return value.map((item) => show(item)).join(', ')
  const text = String(value ?? '')
  const iso = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(text)
  if (iso === null) return plain(text)
  return `${iso[1] ?? ''}-${iso[2] ?? ''}-${iso[3] ?? ''} ${iso[4] ?? ''}:${iso[5] ?? ''}`
}

function renderList(result: QueryResult, box: HTMLElement): void {
  const list = document.createElement('ul')
  list.className = 'query-list'
  for (const row of result.rows) {
    const item = document.createElement('li')
    const link = document.createElement('button')
    link.type = 'button'
    link.className = 'query-link'
    link.textContent = row.title
    link.title = row.path
    link.addEventListener('mousedown', (event) => { event.preventDefault(); openNote(row.path) })
    item.append(link)
    list.append(item)
  }
  box.append(list)
}

function renderTable(result: QueryResult, box: HTMLElement): void {
  const table = document.createElement('table')
  table.className = 'query-table'
  const head = document.createElement('tr')
  for (const label of ['ノート', ...result.columns]) {
    const th = document.createElement('th')
    th.textContent = label
    head.append(th)
  }
  table.append(head)
  for (const row of result.rows) {
    const tr = document.createElement('tr')
    const first = document.createElement('td')
    const link = document.createElement('button')
    link.type = 'button'
    link.className = 'query-link'
    link.textContent = row.title
    link.title = row.path
    link.addEventListener('mousedown', (event) => { event.preventDefault(); openNote(row.path) })
    first.append(link)
    tr.append(first)
    for (const value of row.values) {
      const td = document.createElement('td')
      td.textContent = show(value)
      tr.append(td)
    }
    table.append(tr)
  }
  box.append(table)
}

/** 一覧から足せるフィールド */
const ADDABLE = [['status', '状態'], ['priority', '優先度'], ['due', '期限']] as const

/** 開け閉めした子タスク。描き直しても保つ (既定は、当てはまる子が居れば開く) */
const folds = new Map<string, boolean>()

/** 行の文を、本文に出ているのと同じ文字にする (対になった記号だけを外す) */
const spoken = (text: string): string => plain(text)
  .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/(\*\*|__|~~|==|`)(?=\S)(.+?)\1/g, '$2')
  .replace(/(^|[^\w*])\*(?=\S)([^*]+)\*(?![\w*])/g, '$1$2')
  .trim()

/**
 * その行を探す言葉。本文の `[[名前|表示]]` は隠れているだけで文字は残るので、
 * リンクの前後で切らないと続きの文として見つからない
 */
const needleOf = (text: string): string => spoken(text.replace(/\[\[.+?\]\]/g, ' $& ')).replace(/\s+/g, ' ')

const familyOf = (task: Task): Task[] => (task.children ?? []).flatMap((child) => [child, ...familyOf(child)])

function button(className: string, label: string, run: () => void): HTMLButtonElement {
  const out = document.createElement('button')
  out.type = 'button'
  out.className = className
  out.textContent = label
  onPress(out, run)
  return out
}

function renderTasks(view: EditorView, source: string, result: QueryResult, box: HTMLElement): void {
  const keyOf = (path: string, task: Task): string => `${path}:${String(task.line)}`
  const matched = new Set<string>()
  /** 親も結果に居るもの。親の下に出すので、並びには出さない */
  const nested = new Set<string>()
  for (const { path, task } of result.rows) {
    if (task === undefined) continue
    matched.add(keyOf(path, task))
    for (const child of familyOf(task)) nested.add(keyOf(path, child))
  }
  const today = formatJournalDate(new Date())

  const taskItem = (path: string, task: Task): HTMLElement => {
    const item = document.createElement('li')
    const line = document.createElement('div')
    line.className = 'query-task'
    const change = (next: Change): void => { changeTask(view, source, path, task, next) }

    const check = document.createElement('input')
    check.type = 'checkbox'
    check.className = 'check'
    check.checked = task.checked
    check.disabled = !view.editable
    const words = spoken(task.text)
    check.setAttribute('aria-label', words)
    // ⚠️ **元のファイルを書き換える。** ここで押したチェックは、そのノートの
    //    その行に入る (tasks 機能の PATCH を通すので完了と status の同期も効く)
    check.addEventListener('change', () => { change({ checked: check.checked }) })

    const label = button(`query-task-text${task.checked ? ' is-done' : ''}`, words, () => {
      getEditorEnv().open(path, needleOf(task.text), task.line + 1)
    })
    label.title = `${path} のこの行へ`
    line.append(check, label)

    for (const [key, value] of Object.entries(task.fields)) {
      if (value === '') continue
      const pill = fieldButton(key, value, (next) => { change({ key, value: next }) })
      pill.disabled = !view.editable
      // 期限切れは色だけで伝えない
      if (key === 'due' && !task.checked && /^\d{4}-\d{2}-\d{2}/.test(value)) {
        if (value < today) { pill.classList.add('is-overdue'); pill.textContent = `期限切れ ${value}` }
        else if (value.startsWith(today)) { pill.classList.add('is-today'); pill.textContent = `今日まで ${value}` }
      }
      line.append(pill)
    }

    const missing = ADDABLE.filter(([key]) => (task.fields[key] ?? '') === '')
    if (view.editable && missing.length > 0) {
      const add: HTMLButtonElement = button('query-task-add', '+', () => {
        openTaskMenu(add, missing.map(([key, name]) => ({
          label: `${name}を付ける`,
          run: () => { openFieldMenu(add, key, '', (value) => { if (value !== null) change({ key, value }) }, () => { add.focus() }) },
        })), () => { add.focus() })
      })
      add.title = `${missing.map(([, name]) => name).join('・')}を付ける`
      add.setAttribute('aria-label', add.title)
      label.after(add) // 隠れている間の隙間が、ピルの間に空かないように
    }
    item.append(line)

    const children = task.children ?? []
    if (children.length > 0) {
      const family = familyOf(task)
      const key = `${source}\n${path}\n${task.text}`
      const list = document.createElement('ul')
      list.className = 'query-subtasks'
      list.append(...children.map((child) => taskItem(path, child)))
      const count = `${String(family.filter((child) => child.checked).length)}/${String(family.length)}`
      const fold = button('query-task-fold', count, () => { folds.set(key, list.hidden === true); show() })
      fold.title = `子タスク ${count} 完了`
      fold.setAttribute('aria-label', fold.title)
      const show = (): void => {
        const open = folds.get(key) ?? family.some((child) => matched.has(keyOf(path, child)))
        list.hidden = !open
        fold.setAttribute('aria-expanded', String(open))
      }
      show()
      line.append(fold)
      item.append(list)
    }
    return item
  }

  const list = document.createElement('ul')
  list.className = 'query-tasks'
  let lastPath: string | null = null
  for (const row of result.rows) {
    const task = row.task
    if (task === undefined || nested.has(keyOf(row.path, task))) continue
    // 同じノートの行が続く間は、ノート名を 1 回だけ出す
    if (row.path !== lastPath) {
      lastPath = row.path
      const head = document.createElement('li')
      head.className = 'query-task-source'
      const where = button('query-link is-source', row.title, () => { openNote(row.path) })
      where.title = row.path
      head.append(where)
      list.append(head)
    }
    list.append(taskItem(row.path, task))
  }
  box.append(list)
}

/**
 * 結果。**編集中はフェンスと 1 枚のカードになる** (`is-attached`)。
 * 上が式、下がその答え、という関係を隙間ではなく継ぎ目で示す。
 */
function resultFor(view: EditorView, source: string, editPos: number, editing: boolean): HTMLElement {
  const box = document.createElement('div')
  box.className = `query-result${editing ? ' is-attached' : ''}`
  box.contentEditable = 'false'
  attachActions(box, [
    {
      // 画面に出ているのは結果なので、クエリを直す入口が要る (mermaid と同じ)
      label: '編集',
      run: () => {
        view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(editPos))))
        view.focus()
        return false
      },
    },
    { label: 'クエリをコピー', run: async () => copyText(source) },
  ])

  const seam = document.createElement('div')
  seam.className = 'query-count'
  box.append(seam)

  const found = cache.get(source)
  if (found === undefined) {
    box.classList.add('is-loading')
    seam.textContent = editing ? '結果 · 数えています…' : '数えています…'
    if (!pending.has(source)) {
      pending.add(source)
      runQuery(source).then((response) => {
        cache.set(source, response)
      }, () => {
        cache.set(source, { error: 'クエリを実行できませんでした' })
      }).finally(() => {
        pending.delete(source)
        if (!view.isDestroyed) view.dispatch(view.state.tr)
      })
    }
    return box
  }

  if (found.error !== undefined || found.result === undefined) {
    // ⚠️ 書き方が違っても黙って空にしない (なぜ 0 件なのかが分からなくなる)
    box.classList.add('is-broken')
    seam.textContent = editing ? '結果 · 書き方を直してください' : '書き方を直してください'
    const why = document.createElement('p')
    why.className = 'query-why'
    why.textContent = found.error ?? 'クエリを実行できませんでした'
    box.append(why)
    return box
  }

  const notice = notices.get(source)
  if (notice !== undefined) {
    const why = document.createElement('p')
    why.className = 'query-why is-notice'
    why.setAttribute('role', 'alert')
    why.textContent = notice
    box.append(why)
  }

  const result = found.result
  seam.textContent = editing
    ? `結果 · ${String(result.rows.length)} 件`
    : `${String(result.rows.length)} 件`
  if (result.rows.length === 0) {
    const empty = document.createElement('p')
    empty.className = 'query-empty'
    empty.textContent = `当てはまるものはありません (${String(result.scanned)} 件を見ました)`
    box.append(empty)
    return box
  }
  if (result.kind === 'TABLE') renderTable(result, box)
  else if (result.kind === 'TASK') renderTasks(view, source, result, box)
  else renderList(result, box)
  return box
}

const queryPlugin = new Plugin({
  key: new PluginKey('loamium-dataview'),
  view(view) {
    // ノートを開き直した = 中身が変わったかもしれない。結果は取り直す
    forgetQueries()
    const off = vaultEvents.subscribe(() => { void refreshQueries(view) })
    return { destroy: off }
  },
  props: {
    /** 畳んだフェンスは Backspace / Delete で 1 回で消せる (エディタ規約) */
    handleKeyDown(view, event) {
      if (event.key !== 'Backspace' && event.key !== 'Delete') return false
      const blocks = queriesIn(view.state)
        .filter((found) => !isEditing(view.state, found))
        .map((found) => ({ from: found.pos, to: found.to }))
      const range = rangeToDelete(view.state, event.key === 'Backspace', blocks)
      if (range === null) return false
      event.preventDefault()
      view.dispatch(view.state.tr.delete(range.from, range.to).scrollIntoView())
      return true
    },

    decorations(state) {
      const decorations: Decoration[] = []
      for (const found of queriesIn(state)) {
        const response = cache.get(found.source)
        // 中にカーソルがあるときはクエリを直している最中。畳まずに見せる
        const editing = isEditing(state, found)
        decorations.push(Decoration.node(found.pos, found.to, {
          class: `query-source ${editing ? 'is-editing' : 'is-rendered'}`,
        }))
        // ⚠️ key に**中身の段階**まで入れる。入れないと「数えています…」の DOM が
        //    使い回されて、結果が届いても止まったままになる (embed / mermaid と同じ罠)
        const phase = response === undefined ? 'loading' : response.error === undefined ? 'ready' : 'broken'
        decorations.push(Decoration.widget(found.to, (view) => resultFor(view, found.source, found.to - 1, editing), {
          side: 1,
          // 編集中かどうかで見え方が変わるので key にも入れる (入れないと DOM が使い回される)
          key: `query-${String(found.pos)}-${phase}-${String(versions.get(found.source) ?? 0)}-${editing ? 'edit' : 'read'}-${found.source}`,
          ignoreSelection: true,
          // 結果の中のボタンで押した Enter などを、本文への入力にしない
          stopEvent: (event) => event.type.startsWith('key'),
        }))
      }
      return DecorationSet.create(state.doc, decorations)
    },
  },
})

export const queryBlock = [$prose(() => queryPlugin)]

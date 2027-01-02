import { isNotePin, pinName, type SmartFolder } from './contract'

/**
 * よく使う集め方 (task #59)。**クエリの書き方を知らなくても作れるように**する。
 * 保存するのはクエリの文字列だけで、どれで作ったかは書かない (開き直したときは文字列から見分ける)。
 */
export type Way = 'recent' | 'tag' | 'journal' | 'todo' | 'bookmark' | 'query' | 'pin'

export const WAYS: readonly { way: Way; label: string }[] = [
  { way: 'recent', label: '最近更新したノート' },
  { way: 'tag', label: 'タグが付いたノート' },
  { way: 'journal', label: '最近のジャーナル' },
  { way: 'todo', label: '未完了のタスクがあるノート' },
  { way: 'bookmark', label: 'ブックマークしたノート' },
  { way: 'pin', label: 'ノートやフォルダをピン留め' },
  { way: 'query', label: '条件を自分で書く' },
]

export interface Choice {
  way: Way
  /** 件数 (最近のもの) */
  count: number
  tag: string
  query: string
  pin: string
}

export const hasCount = (way: Way): boolean => way === 'recent' || way === 'journal'

/** 選んだ集め方のクエリ。まだ決まらない (タグが空) なら null。ピン留めにクエリは無い */
export function queryOf({ way, count, tag, query }: Choice): string | null {
  const limit = `LIMIT ${String(Math.max(1, Math.floor(count) || 1))}`
  const name = tag.trim().replace(/^#/, '')
  switch (way) {
    case 'recent': return `LIST SORT file.mtime DESC ${limit}`
    case 'journal': return `LIST FROM "journals" SORT file.name DESC ${limit}`
    case 'tag': return name === '' ? null : `LIST FROM #${name} SORT file.mtime DESC`
    case 'todo': return 'LIST WHERE file.open_tasks SORT file.mtime DESC'
    case 'bookmark': return 'LIST WHERE bookmark SORT file.mtime DESC'
    case 'query': return query.trim() === '' ? null : query.trim()
    case 'pin': return null
  }
}

/** 名前を書かなかったときの名前 */
export function nameOf(choice: Choice): string {
  switch (choice.way) {
    case 'recent': return '最近の更新'
    case 'journal': return '最近のジャーナル'
    case 'tag': return choice.tag.trim().replace(/^#?/, '#')
    case 'todo': return '未完了のタスク'
    case 'bookmark': return 'ブックマーク'
    case 'pin': return pinName(choice.pin.trim().replace(/\/+$/, ''))
    case 'query': return ''
  }
}

/** 今ある定義が、どの集め方で書かれているか。同じ文字列にならないものは「自分で書く」のまま */
export function choiceOf(folder: SmartFolder | undefined): Choice {
  const base: Choice = { way: 'recent', count: 10, tag: '', query: folder?.query ?? '', pin: folder?.pin ?? '' }
  if (folder === undefined) return base
  // フォルダは `/` を付けて出す。同じ名前のノートがあっても、保存し直したときに取り違えない
  if (folder.pin !== undefined) return { ...base, way: 'pin', pin: isNotePin(folder) ? folder.pin : `${folder.pin}/` }
  const query = base.query.trim().replace(/\s+/g, ' ')
  const count = Number(/ LIMIT (\d+)$/.exec(query)?.[1] ?? base.count)
  const tag = /^LIST FROM #(\S+)/.exec(query)?.[1] ?? ''
  const found = (['recent', 'journal', 'tag', 'todo', 'bookmark'] as const)
    .map((way): Choice => ({ ...base, way, count, tag }))
    .find((choice) => queryOf(choice) === query)
  return found ?? { ...base, way: 'query' }
}

/** 打った文字から、ピン留めする先を決める。ノートは `.md` を、フォルダは末尾の `/` を省いてよい。無ければ null */
export function pinTarget(text: string, notes: readonly string[], folders: readonly string[]): string | null {
  const path = text.trim().replace(/\/+$/, '')
  if (notes.includes(path)) return path
  // `資料/` と書いたらフォルダ。同じ名前のノートがあっても取り違えない
  if (folders.includes(path) && (text.trim().endsWith('/') || !notes.includes(`${path}.md`))) return path
  return notes.includes(`${path}.md`) ? `${path}.md` : null
}

/** `id` を `target` の前か後ろへ動かした並び */
export function reordered(ids: readonly string[], id: string, target: string, after: boolean): string[] {
  if (id === target) return [...ids]
  const rest = ids.filter((item) => item !== id)
  const at = rest.indexOf(target)
  return at < 0 ? [...ids] : rest.toSpliced(at + (after ? 1 : 0), 0, id)
}

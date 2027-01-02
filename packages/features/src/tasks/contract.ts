/** tasks 機能の REST 契約。**両側が import する**ので React も Node も含めない */

export interface VocabItem {
  /** ファイルに書かれる値 (`[status:: progress]` の progress) */
  key: string
  /** 画面に出す言葉 */
  label: string
  /** その状態は「完了」か (チェックボックスと同期する) */
  done?: boolean
}

export interface TaskVocab {
  status: VocabItem[]
  priority: VocabItem[]
}

export interface TaskItem {
  path: string
  line: number
  checked: boolean
  text: string
  fields: Record<string, string>
  /** 行そのもの。書き換えるときに渡すと、別の行になっていたら断る */
  raw: string
}

/** 語彙を変える (PUT)。渡したほうだけを、渡した並びに置き換える */
export type TaskVocabChange = Partial<TaskVocab>

/** 語彙として保存できないわけ。できるなら null。画面とサーバーで同じものを使う */
export function vocabProblem(items: readonly VocabItem[]): string | null {
  if (items.length === 0) return '選択肢を 1 つは残してください'
  const keys = items.map((item) => item.key)
  // ファイルには `[status:: 値]` と書く。記法と混ざる文字は、書いたあとに読めなくなる
  const broken = keys.find((key) => key.trim() !== key || key === '' || /[[\]`*<>|\\\r\n]/.test(key))
  if (broken !== undefined) return `ファイルに書く値に使えない文字があります: ${broken} ([ ] * < > | \\ \` は使えません)`
  const twice = keys.find((key, i) => keys.indexOf(key) !== i)
  return twice === undefined ? null : `ファイルに書く値が同じものが 2 つあります: ${twice}`
}

export const tasksApi = {
  /** 語彙 (status / priority の取りうる値)。PUT で変える */
  vocab: (): string => '/api/tasks/vocab',
  /** タスクの一覧。path を渡すとそのノートだけ */
  list: (path?: string): string =>
    path === undefined ? '/api/tasks' : `/api/tasks?path=${encodeURIComponent(path)}`,
  /** 1 行だけ書き換える (PATCH)。`raw` を渡すと、いまの行と違えば 409 で断る */
  patch: (): string => '/api/tasks',
}

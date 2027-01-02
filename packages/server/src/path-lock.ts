/**
 * vault の書き込みを、ぶつかるパスどうしだけ 1 つずつ順番に通す (task #55)。
 *
 * ファイルは「読んで、直して、書く」で更新するので、ほぼ同時に 2 つ来ると
 * 後の書き込みが先の変更を消す。**同じファイルは順番に、別のファイルは並べて**走らせる。
 * 空のパスは vault 全体で、どれともぶつかる。
 * フォルダの移動・削除は中身にも触るので、親子のパスもぶつかるとみなす。
 *
 * 必要なパスは最初にまとめて渡し、自分より先に並んだものだけを待つので、待ち合って固まることはない。
 * ⚠️ `task` の中から同じパスで `run` を呼ばないこと (自分を待って固まる)。
 */
export class PathLock {
  private readonly queue = new Set<{ keys: string[]; done: Promise<void> }>()

  async run<T>(paths: string[], task: () => Promise<T>): Promise<T> {
    // 大文字小文字を区別しないファイルシステムでは同じファイルになるので寄せる
    const keys = paths.map((p) => p.toLowerCase())
    const ahead = [...this.queue].filter((e) => e.keys.some((a) => keys.some((b) => overlaps(a, b))))
    const result = Promise.all(ahead.map((e) => e.done)).then(task)
    const entry = { keys, done: result.then(() => {}, () => {}) }
    this.queue.add(entry)
    try {
      return await result
    } finally {
      this.queue.delete(entry)
    }
  }
}

const overlaps = (a: string, b: string): boolean =>
  a === '' || b === '' || a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`)

/**
 * 自動保存と未保存の編集の保護 (task #53)。
 * **編集が黙って消えない / 他人の変更を黙って消さない**の 2 つを固定する。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { ApiError } from '../api'
import { AUTOSAVE_DELAY_MS, DraftStore, type DraftIo } from '../drafts'

let files: Map<string, string>
let writes: string[]
let down: boolean
/** 書き込みの直前に割り込む (読んでから書くまでの間の変更を再現する) */
let beforeWrite: (() => void) | null
let store: DraftStore

const io: DraftIo = {
  read: async (path) => {
    if (down) throw new Error('offline')
    const text = files.get(path)
    return text === undefined ? null : { text, revision: text }
  },
  write: async (path, text, revision) => {
    if (down) throw new Error('offline')
    beforeWrite?.()
    beforeWrite = null
    if (revision !== null && files.get(path) !== revision) return 'stale'
    files.set(path, text)
    writes.push(text)
    return 'ok'
  },
}
const make = (tab = 'tab-1'): DraftStore => new DraftStore(io, window.localStorage, tab)
const open = (path = 'a.md'): void => { store.open(path, files.get(path) ?? '') }
const wait = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => {
  vi.useFakeTimers()
  window.localStorage.clear()
  files = new Map([['a.md', '最初\n'], ['b.md', 'b\n']])
  writes = []
  down = false
  beforeWrite = null
  store = make()
})
afterEach(() => { vi.useRealTimers() })

describe('自動保存', () => {
  it('打つのが止まったら保存する。打っている間は待つ', async () => {
    open()
    store.edit('a.md', '一')
    await wait(AUTOSAVE_DELAY_MS - 100)
    store.edit('a.md', '一二')
    await wait(AUTOSAVE_DELAY_MS - 100)
    expect(writes).toEqual([])
    await wait(100)
    expect(files.get('a.md')).toBe('一二\n')
    expect(store.get('a.md')?.status).toBe('saved')
  })

  it('開いただけ・正規形が同じだけなら書かない', async () => {
    files.set('a.md', '-   ゆるい\n')
    open()
    store.edit('a.md', '- ゆるい\n')
    await wait(AUTOSAVE_DELAY_MS * 2)
    expect(await store.flush('a.md')).toBe(true)
    expect(writes).toEqual([])
  })

  it('IME の変換中は保存せず、確定してから保存する', async () => {
    open()
    store.setComposing('a.md', true)
    store.edit('a.md', 'にほn')
    await wait(AUTOSAVE_DELAY_MS * 3)
    expect(writes).toEqual([])
    store.edit('a.md', '日本')
    store.setComposing('a.md', false)
    await wait(AUTOSAVE_DELAY_MS)
    expect(writes).toEqual(['日本\n'])
  })

  it('保存の直前に、エディタがまだ知らせていない編集を取りに行く', async () => {
    open()
    const detach = store.attach('a.md', { pull: () => '最後の一文字まで', replace: () => {} })
    detach()
    await store.flush('a.md')
    expect(files.get('a.md')).toBe('最後の一文字まで\n')
  })

  it('保存中に打った分も続けて保存する', async () => {
    open()
    store.edit('a.md', '一')
    beforeWrite = () => { store.edit('a.md', '一二') }
    expect(await store.flush('a.md')).toBe(true)
    expect(files.get('a.md')).toBe('一二\n')
  })
})

describe('ほかの書き手', () => {
  it('frontmatter はディスクのものを使う (★ やプロパティを巻き戻さない)', async () => {
    open()
    files.set('a.md', '---\nbookmark: true\n---\n最初\n')
    store.edit('a.md', '本文')
    await store.flush('a.md')
    expect(files.get('a.md')).toBe('---\nbookmark: true\n---\n本文\n')
  })

  it('本文が変わっていたら上書きせずに止める。選べば上書きできる', async () => {
    open()
    store.edit('a.md', '自分')
    files.set('a.md', '他人\n')
    expect(await store.flush('a.md')).toBe(false)
    expect(files.get('a.md')).toBe('他人\n')
    expect(store.get('a.md')).toEqual({ body: '自分', status: 'conflict' })
    // 打ち続けても勝手に上書きしない
    store.edit('a.md', '自分2')
    await wait(60_000)
    expect(files.get('a.md')).toBe('他人\n')
    await store.overwrite('a.md')
    expect(files.get('a.md')).toBe('自分2\n')
    expect(store.troubled()).toEqual([])
  })

  it('読んでから書くまでに変わっても気づく', async () => {
    open()
    store.edit('a.md', '自分')
    beforeWrite = () => { files.set('a.md', '他人\n') }
    expect(await store.flush('a.md')).toBe(false)
    expect(files.get('a.md')).toBe('他人\n')
  })

  it('外で消されたノートを勝手に作り直さない', async () => {
    open()
    store.edit('a.md', '自分')
    files.delete('a.md')
    expect(await store.flush('a.md')).toBe(false)
    expect(files.has('a.md')).toBe(false)
  })

  it('捨てて読み直すと外の内容になる', async () => {
    open()
    store.edit('a.md', '自分')
    files.set('a.md', '他人\n')
    await store.flush('a.md')
    store.discard('a.md')
    open()
    expect(store.get('a.md')).toEqual({ body: '他人\n', status: 'saved' })
    expect(window.localStorage.length).toBe(0)
  })
})

describe('外の変更への追従 (task #46)', () => {
  let replaced: string[]
  let shown: string[]
  beforeEach(() => {
    replaced = []
    shown = []
    open()
    store.attach('a.md', { pull: () => null, replace: (body) => { replaced.push(body) } })
    store.onSynced((_path, text) => { shown.push(text) })
  })

  it('編集していなければ、その場で差し替える', async () => {
    files.set('a.md', '---\nk: 1\n---\n外から\n')
    await store.sync('a.md')
    expect(replaced).toEqual(['外から\n'])
    expect(shown).toEqual(['---\nk: 1\n---\n外から\n'])
    expect(store.get('a.md')).toEqual({ body: '外から\n', status: 'saved' })
  })

  it('自分の保存の跳ね返りでは、差し替えない', async () => {
    store.edit('a.md', '自分')
    await store.flush('a.md')
    await store.sync('a.md')
    expect(replaced).toEqual([])
    expect(store.get('a.md')?.status).toBe('saved')
  })

  it('frontmatter だけの変更では本文に触らず、編集も止めない', async () => {
    store.edit('a.md', '自分')
    files.set('a.md', '---\nk: 1\n---\n最初\n')
    await store.sync('a.md')
    expect(replaced).toEqual([])
    expect(shown).toEqual(['---\nk: 1\n---\n自分'])
    await wait(AUTOSAVE_DELAY_MS)
    expect(files.get('a.md')).toBe('---\nk: 1\n---\n自分\n')
  })

  it('編集中に本文が変わったら競合にし、編集も外の変更も残す', async () => {
    store.edit('a.md', '自分')
    files.set('a.md', '他人\n')
    await store.sync('a.md')
    await wait(60_000)
    expect(replaced).toEqual([])
    expect(store.get('a.md')).toEqual({ body: '自分', status: 'conflict' })
    expect(files.get('a.md')).toBe('他人\n')
  })

  it('変換中は差し替えず、終わってから追いつく', async () => {
    store.setComposing('a.md', true)
    files.set('a.md', '外から\n')
    await store.sync('a.md')
    expect(replaced).toEqual([])
    store.setComposing('a.md', false)
    await wait(0)
    expect(replaced).toEqual(['外から\n'])
  })

  it('外で消えたら、画面の中身を残して選んでもらう', async () => {
    files.delete('a.md')
    await store.sync('a.md')
    expect(store.get('a.md')).toEqual({ body: '最初\n', status: 'conflict', gone: true })
    await store.overwrite('a.md')
    expect(files.get('a.md')).toBe('最初\n')
  })
})

describe('離れた所の変更を合わせる (task #39)', () => {
  let screen: string | null
  let replaced: string[]
  beforeEach(() => {
    files.set('a.md', 'あ\n\nい\n\nう\n')
    screen = null
    replaced = []
    open()
    store.attach('a.md', {
      pull: () => { const body = screen; screen = null; return body },
      replace: (body) => { replaced.push(body) },
    })
  })

  it('知らせが来たときに合わせ、画面にも出し、保存する', async () => {
    store.edit('a.md', 'あ1\n\nい\n\nう\n')
    files.set('a.md', '---\nk: 1\n---\nあ\n\nい\n\nう2\n')
    await store.sync('a.md')
    expect(replaced).toEqual(['あ1\n\nい\n\nう2\n'])
    expect(store.get('a.md')?.status).toBe('pending')
    await wait(AUTOSAVE_DELAY_MS)
    expect(files.get('a.md')).toBe('---\nk: 1\n---\nあ1\n\nい\n\nう2\n')
    expect(store.get('a.md')?.status).toBe('saved')
  })

  it('知らせより先に保存が来ても合わせる。エディタが知らせていない分も落とさない', async () => {
    store.edit('a.md', 'あ1\n\nい\n\nう\n')
    beforeWrite = () => { files.set('a.md', 'あ\n\nい\n\nう2\n'); screen = 'あ12\n\nい\n\nう\n' }
    expect(await store.flush('a.md')).toBe(true)
    expect(files.get('a.md')).toBe('あ12\n\nい\n\nう2\n')
    expect(store.get('a.md')?.body).toBe('あ12\n\nい\n\nう2\n')
  })

  it('変換中は差し替えず、確定してから合わせて保存する', async () => {
    store.edit('a.md', 'あ1\n\nい\n\nう\n')
    store.setComposing('a.md', true)
    files.set('a.md', 'あ\n\nい\n\nう2\n')
    await store.flush('a.md') // 画面が隠れたとき
    expect(replaced).toEqual([])
    store.setComposing('a.md', false)
    await wait(AUTOSAVE_DELAY_MS)
    expect(files.get('a.md')).toBe('あ1\n\nい\n\nう2\n')
  })

  it('控えから戻したときも合わせる', async () => {
    down = true
    store.edit('a.md', 'あ1\n\nい\n\nう\n')
    await store.flush('a.md')
    down = false
    files.set('a.md', 'あ\n\nい\n\nう2\n')
    const next = make()
    next.open('a.md', files.get('a.md') ?? '')
    expect(next.get('a.md')).toEqual({ body: 'あ1\n\nい\n\nう2\n', status: 'pending' })
    await next.flush('a.md')
    expect(files.get('a.md')).toBe('あ1\n\nい\n\nう2\n')
  })

  it('ぶつかった所を選ぶと、その文で保存する。選ぶ間に増えた変更も残る', async () => {
    store.edit('a.md', 'あ1\n\nい\n\nう\n')
    files.set('a.md', 'あ2\n\nい\n\nう\n')
    await store.sync('a.md')
    const found = store.conflict('a.md')
    expect(found?.parts[0]).toEqual({ kind: 'conflict', mine: ['あ1'], theirs: ['あ2'] })
    files.set('a.md', 'あ2\n\nい\n\nう3\n')
    await store.resolve('a.md', 'あ1\n\nあ2\n\nい\n\nう\n', found?.theirs ?? '')
    expect(files.get('a.md')).toBe('あ1\n\nあ2\n\nい\n\nう3\n')
    expect(store.get('a.md')?.status).toBe('saved')
    expect(store.conflict('a.md')).toBeNull()
    expect(window.localStorage.length).toBe(0)
  })

  it('全部相手の文を選んだら、書かずに終わる', async () => {
    store.edit('a.md', 'あ1\n\nい\n\nう\n')
    files.set('a.md', 'あ2\n\nい\n\nう\n')
    await store.sync('a.md')
    await store.resolve('a.md', 'あ2\n\nい\n\nう\n', store.conflict('a.md')?.theirs ?? '')
    expect(writes).toEqual([])
    expect(store.get('a.md')).toEqual({ body: 'あ2\n\nい\n\nう\n', status: 'saved' })
  })

  it('ぶつかったあと自分の編集を元に戻したら、外の変更が入る', async () => {
    store.edit('a.md', 'あ1\n\nい\n\nう\n')
    files.set('a.md', 'あ2\n\nい\n\nう\n')
    await store.sync('a.md')
    store.edit('a.md', 'あ\n\nい\n\nう\n')
    await wait(0)
    expect(store.get('a.md')).toEqual({ body: 'あ2\n\nい\n\nう\n', status: 'saved' })
  })
})

describe('保存できないとき', () => {
  it('編集を残し、つながったら自動で保存する', async () => {
    open()
    down = true
    store.edit('a.md', '電車の中')
    await wait(AUTOSAVE_DELAY_MS)
    expect(store.get('a.md')).toEqual({ body: '電車の中', status: 'error' })
    expect(store.troubled()).toEqual(['a.md'])
    down = false
    await wait(60_000)
    expect(files.get('a.md')).toBe('電車の中\n')
    expect(store.troubled()).toEqual([])
  })

  it('別のノートを開いて戻っても残る', async () => {
    open()
    down = true
    store.edit('a.md', '下書き')
    await store.flush('a.md')
    open('b.md')
    open()
    expect(store.get('a.md')?.body).toBe('下書き')
  })

  it('リロードしても控えから戻り、保存される', async () => {
    files.set('a.md', '---\nk: 1\n---\n最初\n')
    open()
    down = true
    store.edit('a.md', '下書き')
    await store.flush('a.md')
    expect(store.wouldLoseWork()).toBe(false)

    const next = make()
    expect(next.unsavedText('a.md')).toBe('---\nk: 1\n---\n下書き')
    down = false
    next.recover()
    await wait(0)
    expect(files.get('a.md')).toBe('---\nk: 1\n---\n下書き\n')
    expect(window.localStorage.length).toBe(0)
  })

  it('控えを取ったあとに外で変わっていたら、戻したときに競合にする', async () => {
    open()
    down = true
    store.edit('a.md', '下書き')
    await store.flush('a.md')
    down = false
    files.set('a.md', '他人\n')
    const next = make()
    next.open('a.md', '他人\n')
    expect(next.get('a.md')).toEqual({ body: '下書き', status: 'conflict' })
  })

  it('ほかのタブが打っている最中の控えには触らず、放置されていれば引き取る', async () => {
    open()
    store.edit('a.md', '別タブ')
    const other = make('tab-2')
    other.recover()
    expect(other.get('a.md')).toBeUndefined()
    other.open('a.md', '最初\n')
    expect(window.localStorage.length).toBe(1)
    const later = make('tab-3')
    later.recover(Date.now() + 60_000)
    expect(later.get('a.md')?.body).toBe('別タブ')
  })

  it('控えを残せなければ、離れる前に確認が要る', () => {
    const full = { getItem: () => null, removeItem: () => {}, setItem: () => { throw new Error('quota') } }
    store = new DraftStore(io, full as unknown as Storage, 'tab-1')
    open()
    expect(store.wouldLoseWork()).toBe(false)
    store.edit('a.md', '大事')
    expect(store.wouldLoseWork()).toBe(true)
  })
})

describe('移動と削除', () => {
  it('フォルダの移動に追従する', async () => {
    files.set('x/a.md', '最初\n')
    open('x/a.md')
    down = true
    store.edit('x/a.md', '下書き')
    await store.flush('x/a.md')
    files.delete('x/a.md')
    files.set('y/a.md', '最初\n')
    down = false
    store.rename('x', 'y')
    expect(await store.flush('y/a.md')).toBe(true)
    expect(files.get('y/a.md')).toBe('下書き\n')
    expect(files.has('x/a.md')).toBe(false)
  })

  it('消したノートの下書きは忘れる', async () => {
    open()
    store.edit('a.md', '下書き')
    files.delete('a.md')
    store.forget('a.md')
    await wait(60_000)
    expect(files.has('a.md')).toBe(false)
    expect(window.localStorage.length).toBe(0)
  })
})

describe('サーバーが書き込みを許していないとき', () => {
  it('何度も送り直さない。編集は手元に残る', async () => {
    let tries = 0
    store = new DraftStore({
      ...io, write: () => { tries += 1; return Promise.reject(new ApiError('読み取り専用です', 403)) },
    }, window.localStorage, 'tab-1')
    open()
    store.edit('a.md', '直した')
    await wait(AUTOSAVE_DELAY_MS + 120_000)
    expect(tries).toBe(1)
    expect(store.get('a.md')).toMatchObject({ status: 'error', body: '直した' })
    expect(store.unsavedText('a.md')).toBe('直した')
  })
})

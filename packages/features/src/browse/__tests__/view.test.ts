import { describe, expect, it } from 'vitest'
import type { BrowseResult } from '../contract'
import { contentsOf, kindOf, linkOf, nearestFolder, sizeText, type Sort } from '../view'

const file = (path: string, size = 1, day = 1): BrowseResult['files'][number] =>
  ({ path, type: path.endsWith('.md') ? 'note' : 'file', size, mtime: `2026-01-0${String(day)}T00:00:00.000Z` })
const data: BrowseResult = {
  folder: '',
  folders: [{ path: '案件', files: 3 }, { path: '案件/A', files: 1 }, { path: '空', files: 0 }],
  files: [file('b.md', 10, 2), file('a.md', 30, 1), file('案件/2.png', 20, 3), file('案件/10.PNG', 5, 3), file('案件/A/計画.md', 7, 2)],
}
const byName: Sort = { key: 'name', desc: false }
const paths = (folder: string, query = '', sort = byName): string[] => contentsOf(data, folder, query, sort).files.map(({ path }) => path)

describe('一覧の中身', () => {
  it('ふだんは直下だけ。サブフォルダと、件数・大きさの合計が分かる', () => {
    const top = contentsOf(data, '', '', byName)
    expect(top.folders.map(({ path }) => path)).toEqual(['案件', '空'])
    expect(top.files.map(({ path }) => path)).toEqual(['a.md', 'b.md'])
    expect(top.size).toBe(40)
    expect(contentsOf(data, '案件', '', byName).folders.map(({ path }) => path)).toEqual(['案件/A'])
  })

  it('絞り込むと下の階層まで探す。大文字小文字と全角は区別せず、語は全部を含むもの', () => {
    expect(paths('', '.png')).toEqual(['案件/2.png', '案件/10.PNG'])
    expect(paths('', '案件 ＰＮＧ')).toHaveLength(2)
    expect(paths('案件', '計画')).toEqual(['案件/A/計画.md'])
    // 見ているフォルダ自身の名前には当てない
    expect(paths('案件', '案件')).toEqual([])
    expect(contentsOf(data, '', 'png', byName).folders).toEqual([])
  })

  it('並べ替え。数字は数として、同じ値なら名前順', () => {
    expect(paths('案件')).toEqual(['案件/2.png', '案件/10.PNG'])
    expect(paths('', '', { key: 'size', desc: true })).toEqual(['a.md', 'b.md'])
    expect(paths('', '', { key: 'updated', desc: true })).toEqual(['b.md', 'a.md'])
    expect(paths('案件', '', { key: 'updated', desc: true })).toEqual(['案件/2.png', '案件/10.PNG'])
  })

  it('見ているフォルダが消えたら、残っている親へ', () => {
    expect(nearestFolder(data, '案件/A')).toBe('案件/A')
    expect(nearestFolder(data, '案件/無い/中')).toBe('案件')
    expect(nearestFolder(data, '無い')).toBe('')
  })
})

describe('行に出す言葉', () => {
  it.each([[0, '0 B'], [1023, '1023 B'], [1536, '1.5 KB'], [20 * 1024, '20 KB'], [3.2 * 1024 ** 2, '3.2 MB'], [5 * 1024 ** 3, '5.0 GB']])(
    '%i バイト → %s', (bytes, text) => { expect(sizeText(bytes)).toBe(text) })

  it('種別と、貼る形', () => {
    expect(['a.md', 'x.png', 'x.pdf', 'x.csv', 'x.zip', 'LICENSE'].map((path) => kindOf(file(path))))
      .toEqual(['ノート', 'PNG 画像', 'PDF 文書', 'CSV データ', 'ZIP ファイル', 'ファイル'])
    expect([linkOf(file('案件/a.md')), linkOf(file('assets/x.png'))]).toEqual(['[[案件/a]]', '![[assets/x.png]]'])
  })
})

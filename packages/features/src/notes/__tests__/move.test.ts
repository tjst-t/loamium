import { describe, expect, it } from 'vitest'
import type { TreeNode } from '@loamium/ui/src/api'
import { destinations, movedPath } from '../move'

const note = (path: string): TreeNode => ({ name: path.split('/').at(-1) ?? '', path, type: 'note' })
const folder = (path: string, children: TreeNode[] = []): TreeNode => ({ name: path.split('/').at(-1) ?? '', path, type: 'folder', children })
const image: TreeNode = { name: '図.png', path: 'assets/図.png', type: 'file' }
const work = folder('仕事', [folder('仕事/会議', [note('仕事/会議/a.md')]), note('仕事/b.md')])
const tree = [folder('assets', [image]), folder('仕事2'), work, folder('system', [note('system/t.md')]), note('c.md')]

const paths = (node: TreeNode, query = '', showAll = false): string[] =>
  destinations(tree, node, query, showAll).map((item) => `${item.kind}:${item.path}`)

describe('movedPath', () => {
  it('名前はそのままで、フォルダだけ変わる', () => {
    expect(movedPath(note('仕事/b.md'), '仕事2')).toBe('仕事2/b.md')
    expect(movedPath(note('仕事/b.md'), '')).toBe('b.md')
    expect(movedPath(work, '仕事2')).toBe('仕事2/仕事')
  })

  it('今の場所と、フォルダの自分の中へは動かさない', () => {
    expect(movedPath(note('仕事/b.md'), '仕事')).toBeNull()
    expect(movedPath(note('c.md'), '')).toBeNull()
    expect(movedPath(work, '仕事')).toBeNull()
    expect(movedPath(work, '仕事/会議')).toBeNull()
  })
})

describe('destinations', () => {
  it('今の場所は選べない印が付き、添付と設定のフォルダはふだん出ない', () => {
    expect(paths(note('仕事/b.md'))).toEqual(['folder:', 'folder:仕事2', 'current:仕事', 'folder:仕事/会議'])
    expect(paths(note('仕事/b.md'), '', true)).toContain('folder:system')
  })

  it('添付は、添付だけのフォルダへも動かせる', () => {
    expect(paths(image)).toContain('current:assets')
    expect(paths({ ...image, path: '図.png' })).toContain('folder:assets')
  })

  it('フォルダの移動では、自分とその中を出さない', () => {
    expect(paths(work)).toEqual(['current:', 'folder:仕事2'])
  })

  it('打った語を全部含むものに絞り、無い名前なら作る', () => {
    expect(paths(note('c.md'), '仕事 会議')).toEqual(['folder:仕事/会議', 'new:仕事 会議'])
    expect(paths(note('c.md'), ' 仕事/会議/ ')).toEqual(['folder:仕事/会議'])
    expect(paths(note('c.md'), '/新しい//箱/')).toEqual(['new:新しい/箱'])
  })

  it('フォルダを、自分の中に作るフォルダへは動かせない', () => {
    expect(paths(work, '仕事/新しい')).toEqual([])
  })
})

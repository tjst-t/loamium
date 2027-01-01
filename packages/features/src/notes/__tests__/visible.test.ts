import { describe, expect, it } from 'vitest'
import type { TreeNode } from '@loamium/ui/src/api'
import { visibleNodes } from '../visible'

const leaf = (path: string): TreeNode =>
  ({ name: path.split('/').at(-1) ?? path, path, type: path.endsWith('.md') ? 'note' : 'file' })
const folder = (path: string, ...children: TreeNode[]): TreeNode =>
  ({ name: path.split('/').at(-1) ?? path, path, type: 'folder', children })

const tree = [
  folder('assets', leaf('assets/図.png')),
  folder('journals', leaf('journals/2027-01-01.md')),
  folder('smart-folders', leaf('smart-folders/todos.yaml')),
  folder('system', folder('system/templates', leaf('system/templates/a.md'))),
  folder('templates', leaf('templates/議事録.md')),
  folder('仕事', folder('仕事/assets', leaf('仕事/assets/b.png')), folder('仕事/templates', leaf('仕事/templates/c.md')), leaf('仕事/d.pdf')),
  folder('空'),
  leaf('index.md'),
  leaf('表.csv'),
]
const paths = (nodes: readonly TreeNode[]): string[] => nodes.map((node) => node.path)

describe('ツリーに出すもの', () => {
  it('ノートと、ノートのあるフォルダ・空のフォルダだけを出す', () => {
    expect(paths(visibleNodes(tree, false))).toEqual(['journals', '仕事', '空', 'index.md'])
  })

  it('設定フォルダと見なすのは直下だけ。中の添付も隠す', () => {
    const work = visibleNodes(tree, false).find((node) => node.path === '仕事')
    expect(paths(visibleNodes(work?.children ?? [], false))).toEqual(['仕事/templates'])
    // 消すときの件数のために、隠したものも持っている
    expect(work?.children).toHaveLength(3)
  })

  it('すべて出すときは何も落とさない', () => {
    expect(visibleNodes(tree, true)).toEqual(tree)
  })
})

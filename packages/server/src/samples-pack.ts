import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** 同梱するファイル。文字のものは `text`、画像は `base64` */
export type PackedFile = { path: string; text: string } | { path: string; base64: string }

/**
 * `samples/` を丸ごと読む。**bun のマクロとして呼ぶ** (`samples-bundle.ts`)。
 * ビルドのときに実行されて結果が埋め込まれるので、`bun --compile` した 1 ファイルの中にも入る。
 * vitest ではふつうの関数として、動かしたときに読む。
 */
export function packSamples(): PackedFile[] {
  const root = join(import.meta.dirname, 'samples')
  const walk = (dir: string): PackedFile[] => readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry): PackedFile[] => {
    if (entry.name.startsWith('.')) return []
    // リポジトリの取り出し方で分解された濁点になっていても、ノートの名前は合成済みにそろえる
    const path = dir === '' ? entry.name : `${dir}/${entry.name}`
    if (entry.isDirectory()) return walk(path)
    const full = join(root, path)
    return [/\.(md|ya?ml)$/.test(path)
      ? { path: path.normalize('NFC'), text: readFileSync(full, 'utf8') }
      : { path: path.normalize('NFC'), base64: readFileSync(full, 'base64') }]
  })
  return walk('').sort((a, b) => (a.path < b.path ? -1 : 1))
}

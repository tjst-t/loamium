import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

/** 書き出した HTML に、要るときだけ入れるもの */
export interface ExportAssets {
  /** 数式の見た目。字形も中に入っている */
  katexCss: string
  /** Mermaid の図を描くもの (3MB ほど) */
  mermaidJs: string
}

/**
 * 書き出した HTML を 1 ファイルで読めるようにするための部品。**bun のマクロとして呼ぶ** (`export-assets.ts`)。
 * `bun --compile` した 1 ファイルの中にも入る (仕組みは `samples-pack.ts` と同じ)。
 */
export function packExportAssets(): ExportAssets {
  // 両方とも @loamium/features が使っている版
  const require = createRequire(join(import.meta.dirname, '../../features/package.json'))
  const katex = dirname(require.resolve('katex'))
  const css = readFileSync(join(katex, 'katex.min.css'), 'utf8').replace(
    /src:url\((fonts\/[\w-]+\.woff2)\)[^;}]*/g,
    (_all, font: string) => `src:url(data:font/woff2;base64,${readFileSync(join(katex, font), 'base64')}) format("woff2")`)
  if (css.includes('url(fonts/')) throw new Error('KaTeX の字形を全部は埋め込めませんでした')
  const mermaid = readFileSync(join(dirname(require.resolve('mermaid')), 'mermaid.min.js'), 'utf8')
  // 文字の中の終了タグで、script が途中で切れないように
  return { katexCss: css, mermaidJs: mermaid.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--') }
}

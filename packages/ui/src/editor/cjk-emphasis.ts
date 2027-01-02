import { $remark } from '@milkdown/kit/utils'
import { cjkEmphasis } from '@loamium/shared'

const [friendly, strikethrough] = cjkEmphasis

/** `**「大事」**です` を太字として読み書きする。理由は shared の processor.ts にある。gfm より後に入れる */
export const cjkEmphasisPlugins = [
  $remark('loamiumCjkEmphasis', () => friendly),
  $remark('loamiumCjkStrikethrough', () => strikethrough, { singleTilde: false }),
].flat()

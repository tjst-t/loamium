import type { Context } from 'cordis'
import { isMap, parseDocument, type Document } from 'yaml'
import { VaultConflictError } from './errors'

/** 機能ごとの設定を置くファイル。それぞれが自分のキーだけを持つ (`tasks:` `properties:`) */
export const SETTINGS_PATH = 'system/settings.yaml'

/**
 * 設定ファイルの一部だけを書き換える。ほかの設定とコメントは残る。書いたあとの全文を返す。
 * `what` は保存しようとしたもの (断るときの文に出す)。
 */
export async function updateSettings(ctx: Context, op: string, what: string, change: (doc: Document) => void): Promise<string> {
  // 設定ファイルがまだ無くても「足す」ではない。追記だけのサーバーでは、見え方を変えさせない
  await ctx.vault.assertMode(op, SETTINGS_PATH, 'change')
  const { content } = await ctx.vault.update(SETTINGS_PATH, (text) => {
    const parsed = parseDocument(text)
    // ⚠️ 壊れた設定を新しいもので置き換えない。ほかの機能の設定まで消える
    if (parsed.errors.length > 0 || (parsed.contents !== null && !isMap(parsed.contents))) {
      throw new VaultConflictError(`${SETTINGS_PATH} を読めないので、${what}を保存できません。ファイルを直してください`)
    }
    const doc = parsed as Document
    if (doc.contents === null) doc.contents = doc.createNode({})
    change(doc)
    return doc.toString({ lineWidth: 0 })
  }, { initial: '' })
  return content
}

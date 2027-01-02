/** samples 機能の REST 契約。**両側が import する**ので React も Node も含めない */

export interface SamplesStatus {
  /** サンプルの置き場所。まだ無ければ、入れると作られる場所。空文字は一番上の階層 */
  folder: string
  /** 目次のノート。まだ無ければ null */
  index: string | null
  /** 同梱しているファイルの数 */
  total: number
  /** そのうち、vault にまだ無いものの数 */
  missing: number
}

export interface SeedRequest {
  /** 置き場所にあるサンプルのノートと画像を、同梱のもので上書きする。`system/` のものには効かない */
  force?: boolean
}

export interface SeedResult {
  /** 書いたファイルの数 */
  seeded: number
  /** もうあったので触らなかった数 */
  skipped: number
  /** 目次のノート */
  index: string
}

export const samplesApi = {
  status: (): string => '/api/vault/samples',
  seed: (): string => '/api/vault/seed',
}

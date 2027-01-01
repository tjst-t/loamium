import { AsyncLocalStorage } from 'node:async_hooks'
import type { Capability } from '@loamium/shared'
import { CapabilityError } from './errors'

/**
 * 「いまエージェントのツールとして動いているか」と、その権限。
 *
 * ツールの `run` から先の非同期の呼び出し全部に付いて回るので、**vault の側で 1 か所だけ**確かめれば、
 * どのツール (スマートコマンドやテンプレートを含む) から書いても同じ制限が効く。
 * ツールごとに確認を書くと、足し忘れた 1 つが抜け道になる。
 */
const scope = new AsyncLocalStorage<{ granted: readonly Capability[] }>()

export const runAsAgent = <T>(granted: readonly Capability[], task: () => Promise<T>): Promise<T> =>
  scope.run({ granted }, task)

export const isAgent = (): boolean => scope.getStore() !== undefined

/** `system/` の中で、その権限があれば書いてよい場所。ほか (コマンドの定義・設定) はエージェントには書かせない */
const SETTINGS: readonly { dir: string; needs: Capability }[] = [
  { dir: 'system/smart-folders/', needs: 'smartfolder_write' },
]

/**
 * エージェントが `rel` に書いてよいか。だめなら投げる。人の操作 (REST / CLI) では何もしない。
 *
 * - 設定の置き場 (`system/`) に書けると、コマンドの定義を差し替えて**自分の権限を広げられる**
 * - ノート以外のファイルは `file_write` が要る (`.md` を別の拡張子に変えて持ち出す・持ち込むのも同じ)
 */
export function assertAgentMayWrite(rel: string, kind: 'file' | 'folder'): void {
  const current = scope.getStore()
  if (current === undefined) return
  // 大文字小文字を区別しないファイルシステムでは同じ場所になる
  const path = rel.toLowerCase()
  if (path === 'system' || path.startsWith('system/')) {
    const place = SETTINGS.find((item) => path.startsWith(item.dir))
    if (place !== undefined && current.granted.includes(place.needs)) return
    throw new CapabilityError(`設定の置き場なので、エージェントからは変えられません: ${rel}`)
  }
  if (kind === 'file' && !path.endsWith('.md') && !current.granted.includes('file_write')) {
    throw new CapabilityError(`ノート以外のファイルを変えるには file_write の権限が要ります: ${rel}`)
  }
}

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
interface Scope {
  granted: readonly Capability[]
  /** 見せない場所か (ADR-0018)。**権限より優先する** */
  hidden: (path: string) => boolean
}
const scope = new AsyncLocalStorage<Scope>()

export const runAsAgent = <T>(granted: readonly Capability[], hidden: Scope['hidden'], task: () => Promise<T>): Promise<T> =>
  scope.run({ granted, hidden }, task)

export const isAgent = (): boolean => scope.getStore() !== undefined

/** いまの相手に見せない場所か。人の操作 (REST / CLI) ではいつも false */
export const isHidden = (path: string): boolean => scope.getStore()?.hidden(path) ?? false

/**
 * 見せない場所も含めて動かす。**結果をエージェントに返すものには使わない。**
 * 移動に付いてくるリンクの書き換えなど、人のノートを壊さないために全部を見る必要があるところだけ。
 */
export function seeingAll<T>(task: () => Promise<T>): Promise<T> {
  const current = scope.getStore()
  return current === undefined ? task() : scope.run({ ...current, hidden: () => false }, task)
}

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

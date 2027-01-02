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
  /** 中身を確かめる専用のツールが、いま開けている設定の置き場 */
  opened?: string
}
const scope = new AsyncLocalStorage<Scope>()

export const runAsAgent = <T>(granted: readonly Capability[], hidden: Scope['hidden'], task: () => Promise<T>): Promise<T> =>
  scope.run({ granted, hidden }, task)

/** いま動いているエージェントの権限。人の操作なら undefined */
export const agentGrants = (): readonly Capability[] | undefined => scope.getStore()?.granted

/** 中身を確かめてから書くツールだけが使う。`checked` の置き場は、この中でしか書けない */
export function openingSetting<T>(dir: string, task: () => Promise<T>): Promise<T> {
  const current = scope.getStore()
  return current === undefined ? task() : scope.run({ ...current, opened: dir.toLowerCase() }, task)
}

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

/**
 * エージェントの操作に付いてくる後始末を、アプリの操作として動かす (権限も、見せない場所の制限もかからない)。
 * ⚠️ **エージェントが中身を選べる書き込みには使わない。** 移動した先にピンを付け替えるような、結果が 1 つに決まるものだけ。
 */
export const asHost = <T>(task: () => Promise<T>): Promise<T> => scope.exit(task)

/**
 * `system/` の中で、その権限があれば書いてよい場所。ほか (`settings.yaml` など) はエージェントには書かせない。
 * `checked` は、権限があっても専用のツール (`openingSetting`) からしか書けない。コマンドの定義は中身を確かめないと、
 * `write_note` などで自分より強い権限の手順を書けてしまう
 */
const SETTINGS: readonly { dir: string; needs: Capability; checked?: true }[] = [
  { dir: 'system/templates/', needs: 'template_edit' },
  { dir: 'system/commands/', needs: 'command_write', checked: true },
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
    if (place !== undefined && current.granted.includes(place.needs)) {
      if (place.checked !== true || current.opened === place.dir) return
      throw new CapabilityError(`設定の置き場なので、専用のツール (save_command / delete_command) でだけ変えられます: ${rel}`)
    }
    throw new CapabilityError(`設定の置き場なので、エージェントからは変えられません: ${rel}`)
  }
  if (kind === 'file' && !path.endsWith('.md') && !current.granted.includes('file_write')) {
    throw new CapabilityError(`ノート以外のファイルを変えるには file_write の権限が要ります: ${rel}`)
  }
}

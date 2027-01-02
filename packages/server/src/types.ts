import type { VaultService } from './plugins/vault'
import type { NoteIndexService } from './plugins/note-index'
import type { SseService } from './plugins/sse'
import type { WatcherService } from './plugins/watcher'
import type { HttpService } from './plugins/http'
import type { ToolsService } from './plugins/tools'

declare module 'cordis' {
  interface Context {
    vault: VaultService
    noteIndex: NoteIndexService
    sse: SseService
    watcher: WatcherService
    http: HttpService
    tools: ToolsService
  }
  interface Events {
    /**
     * vault 上のファイルやフォルダが変わった (かもしれない)。リスナーは何本でも張れる。
     * API 経由の書き込みでは、書いた直後とファイル監視からの 2 回来る。何度来ても同じ結果になる処理にすること
     */
    'vault/change'(path: string, op: 'upsert' | 'remove'): void
    /**
     * ノート・フォルダ・添付を動かした (フォルダなら 1 回だけ来る)。`vault.move` は全部のリスナーが終わるのを待つ。
     * パスを憶えている設定を付いていかせるためのもの
     */
    'vault/move'(from: string, to: string): void | Promise<void>
  }
}
export {}

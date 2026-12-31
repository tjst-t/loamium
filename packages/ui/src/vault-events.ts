import { useSyncExternalStore } from 'react'

/**
 * vault が変わった知らせ (task #46)。ほかのエディタ・git・エージェント・別のタブ・自分の保存、
 * どれも同じ入口に集める。
 *
 * **「変わったかもしれない」だけを伝える。** 受け取った側が取り直して比べる。
 * git の checkout のように一度に大量に来るので、まとめてから 1 回だけ知らせる。
 */
const SETTLE_MS = 300
const RECONNECT_MS = 5000

/** null は「何が変わったか分からない」(切れている間の変更など) */
export type ChangedPaths = ReadonlySet<string> | null
type Listener = (paths: ChangedPaths) => void

export class VaultEvents {
  private listeners = new Set<Listener>()
  private pending = new Set<string>()
  private unknown = false
  private timer: ReturnType<typeof setTimeout> | null = null
  private count = 0

  readonly subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** 知らせるたびに増える番号 */
  readonly revision = (): number => this.count

  touch(path: string | null): void {
    if (path === null) this.unknown = true
    else this.pending.add(path)
    // 途切れず来続けても、最初の 1 件から SETTLE_MS で必ず知らせる
    this.timer ??= setTimeout(() => {
      this.timer = null
      const paths = this.unknown ? null : this.pending
      this.pending = new Set()
      this.unknown = false
      this.count += 1
      for (const listener of this.listeners) listener(paths)
    }, SETTLE_MS)
  }

  /**
   * サーバーにつなぐ。**画面が隠れている間は切る** — ブラウザは 1 つのサーバーへの接続数に
   * 上限があり、タブを並べると全部の通信が止まる。戻ったときに取り直す。
   */
  connect(url = '/api/events'): () => void {
    let source: EventSource | null = null
    let retry: ReturnType<typeof setTimeout> | null = null
    let connectedBefore = false

    const close = (): void => {
      if (retry !== null) clearTimeout(retry)
      retry = null
      source?.close()
      source = null
    }
    const open = (): void => {
      close()
      const next = new EventSource(url)
      source = next
      next.onopen = () => {
        if (connectedBefore) this.touch(null) // 切れている間の変更は分からない
        connectedBefore = true
      }
      next.onmessage = (event: MessageEvent<string>) => {
        const path = pathOf(event.data)
        if (path !== null) this.touch(path)
      }
      next.onerror = () => {
        // 途切れただけならブラウザがつなぎ直す。断られた (500 など) ときは諦めるので、こちらで続ける
        if (next.readyState === EventSource.CLOSED && source === next) retry = setTimeout(open, RECONNECT_MS)
      }
    }
    const onVisibility = (): void => {
      if (document.visibilityState === 'hidden') close()
      else if (source === null) open()
    }
    document.addEventListener('visibilitychange', onVisibility)
    onVisibility()
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      close()
    }
  }
}

function pathOf(data: string): string | null {
  try {
    const value: unknown = JSON.parse(data)
    if (typeof value !== 'object' || value === null) return null
    const { path } = value as Record<string, unknown>
    return typeof path === 'string' ? path : null
  } catch {
    return null
  }
}

export const vaultEvents = new VaultEvents()

/** effect の依存に入れると、vault が変わるたびに取り直せる */
export function useVaultRevision(): number {
  return useSyncExternalStore(vaultEvents.subscribe, vaultEvents.revision)
}

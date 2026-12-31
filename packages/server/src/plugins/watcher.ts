import { Service, type Context } from 'cordis'
import { watch } from 'chokidar'
import { relative } from 'node:path'

/**
 * vault の外からの変更 (ほかのエディタ・git・エージェント) を `vault/change` にして撒く (task #46)。
 *
 * **自分の書き込みも跳ね返ってくるが、消さない。** 見分けようとすると、直後に来た他人の変更まで
 * 落としうる。受け手は「変わったかもしれない」として扱い、画面は中身を比べて同じなら何もしない。
 */
export class WatcherService extends Service {
  static readonly inject = ['vault', 'noteIndex']
  /** 監視が始まった。ここから先の変更は取りこぼさない */
  readonly ready: Promise<void>

  constructor(ctx: Context) {
    super(ctx, 'watcher')
    const root = ctx.vault.config.root
    const toRel = (full: string): string => relative(root, full).split(/[\\/]/).join('/')
    let markReady = (): void => {}
    this.ready = new Promise((resolve) => { markReady = resolve })

    ctx.effect(() => {
      const watcher = watch(root, {
        ignoreInitial: true, // 起動時の全走査は noteIndex が済ませる
        // `.loamium` / `.git` / `.obsidian` など。監査ログの追記で自分を起こさないためにも要る
        ignored: (full) => toRel(full).split('/').some((name) => name.startsWith('.') && name !== '..'),
        // 書き込み途中のファイルを読ませない
        awaitWriteFinish: { stabilityThreshold: 150, pollInterval: 30 },
      })
      const emit = (op: 'upsert' | 'remove') => (full: string): void => {
        const rel = toRel(full)
        if (rel !== '') ctx.emit('vault/change', rel, op)
      }
      watcher
        .on('add', emit('upsert')).on('change', emit('upsert')).on('addDir', emit('upsert'))
        .on('unlink', emit('remove')).on('unlinkDir', emit('remove'))
        // 監視できなくてもアプリは使える (inotify の上限など)。理由はログに残す
        .on('error', (err) => { ctx.logger('watcher').error('watch failed: %s', String(err)) })
        .on('ready', () => {
          // 最初の走査から監視が始まるまでに足されたものを拾う
          ctx.noteIndex.start().catch((err: unknown) => {
            ctx.logger('watcher').error('rescan failed: %s', String(err))
          }).finally(markReady)
        })
      return () => watcher.close()
    })
  }
}

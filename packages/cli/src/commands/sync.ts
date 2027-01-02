import { mergedText, merge3 } from '@loamium/shared'
import type { SyncConflict, SyncPick, SyncResult, SyncStatus } from '@loamium/features/sync/contract'
import { api } from '../client'
import { FailedError, UsageError, type Command, type Io } from '../command'

function printStatus(now: SyncStatus, io: Io): void {
  io.out(`同期先: ${now.remoteUrl === '' ? '(未設定)' : now.remoteUrl}${now.branch === '' ? '' : ` (${now.branch})`}\n`)
  io.out(`トークン: ${now.hasToken ? `あり${now.tokenFromEnv ? ' (環境変数)' : ''}` : 'なし'}\n`)
  io.out(`自動: ${now.auto ? 'する' : 'しない'}\n`)
  io.out(`最後の同期: ${now.lastSyncAt ?? 'まだ'}\n送っていない変更: ${String(now.changed)} ファイル、記録 ${String(now.unsent)} 回ぶん\n`)
  const problem = now.problem ?? now.last?.problem
  if (problem !== undefined) io.note(`⚠ ${problem.message}\n`)
}

function printResult(result: SyncResult, io: Io): void {
  for (const path of result.pulled) io.out(`受け取り\t${path}\n`)
  for (const path of result.conflicts) io.out(`ぶつかり\t${path}\n`)
  if (result.problem !== undefined) {
    if (result.problem.detail !== undefined) io.note(`${result.problem.detail}\n`)
    throw new FailedError(result.problem.message, result.problem.code)
  }
  io.out(result.pushed ? '送りました\n' : result.pulled.length > 0 ? '受け取りました\n' : '変わったものはありません\n')
}

type Side = 'mine' | 'theirs' | 'both'
const SIDES: readonly Side[] = ['mine', 'theirs', 'both']

/** ノートは、ぶつかった所だけそちらを選ぶ (ほかの所の変更は両方残る)。ほかのファイルは丸ごと */
function pickOf({ path, mine, theirs, base }: SyncConflict, side: Side): SyncPick {
  const seen = { path, mine: mine?.oid ?? null, theirs: theirs?.oid ?? null }
  if (base === undefined || mine?.text === undefined || theirs?.text === undefined) return { ...seen, take: side }
  const parts = merge3(base, mine.text, theirs.text)
  return { ...seen, text: mergedText(parts, parts.filter((part) => part.kind === 'conflict').map(() => side)) ?? mine.text }
}

/** git の同期先とそろえる */
export const syncCommands: Record<string, Command> = {
  sync: {
    usage: [
      ['sync', '今すぐ同期する (記録 → 受け取り → 送る)'],
      ['sync status', '同期先と、まだ送っていない変更'],
      ['sync conflicts', 'ぶつかったファイルと、両方の様子'],
      ['sync resolve [mine|theirs|both] [--mine <path>] [--theirs <path>] [--both <path>]', 'この端末・同期先・両方のどれを残すかを決めて同期する。ファイルごとの指定が先に効く'],
      ['sync config [--remote <url>] [--token -] [--no-token] [--auto on|off]', '同期先と、自動で同期するかを決める。トークンは標準入力から渡す'],
    ],
    options: ['remote', 'token', 'auto', ...SIDES],
    flags: ['no-token'],
    async run(args, io) {
      const [action = 'now', all] = args.rest
      if (action === 'now') { printResult(await api.syncNow(), io); return }
      if (action === 'status') { printStatus(await api.syncStatus(), io); return }
      if (action === 'conflicts') {
        const state = (side: SyncConflict['mine']): string => (side === null ? '消した' : `${String(side.size)} バイト`)
        for (const { path, mine, theirs } of await api.syncConflicts()) io.out(`${path}\tこの端末: ${state(mine)}\t同期先: ${state(theirs)}\n`)
        return
      }
      if (action === 'resolve') {
        const rest = SIDES.find((side) => side === all)
        if (all !== undefined && rest === undefined) throw new UsageError('mine・theirs・both のどれかを指定してください')
        const conflicts = await api.syncConflicts()
        const named = SIDES.flatMap((side) => args.values(side).map((path) => [path, side] as const))
        const unknown = named.find(([path]) => !conflicts.some((file) => file.path === path))
        if (unknown !== undefined) throw new UsageError(`ぶつかっていないファイルです: ${unknown[0]}`)
        const picks = conflicts.map((file) => {
          const side = named.find(([path]) => path === file.path)?.[1] ?? rest
          if (side === undefined) throw new UsageError(`どちらを残すか決まっていません: ${file.path}`)
          return pickOf(file, side)
        })
        printResult(await api.resolveSync(picks), io)
        return
      }
      if (action !== 'config') throw new UsageError('sync / sync status / sync conflicts / sync resolve / sync config のどれかを指定してください')
      const remoteUrl = args.value('remote')
      const token = args.value('token')
      const auto = args.value('auto')
      if (auto !== undefined && auto !== 'on' && auto !== 'off') throw new UsageError('--auto は on か off です')
      // 引数に書いたトークンは、シェルの履歴と ps に残る
      if (token !== undefined && token !== '-') throw new UsageError('トークンは標準入力から渡してください: loamium sync config --token - < ファイル')
      const secret = args.has('no-token') ? '' : token === undefined ? undefined : (await io.stdin()).trim()
      if (token !== undefined && secret === '') throw new UsageError('標準入力にトークンがありません')
      const change = { ...(remoteUrl === undefined ? {} : { remoteUrl }), ...(secret === undefined ? {} : { token: secret }), ...(auto === undefined ? {} : { auto: auto === 'on' }) }
      printStatus(Object.keys(change).length === 0 ? await api.syncStatus() : await api.setSync(change), io)
    },
  },
}

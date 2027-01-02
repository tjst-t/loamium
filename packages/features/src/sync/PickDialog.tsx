import { useState, type JSX } from 'react'
import { merge3 } from '@loamium/shared'
import { Dialog } from '@loamium/ui/src/components/Dialog'
import { MergeDialog } from '@loamium/ui/src/components/MergeDialog'
import type { SyncConflict, SyncPick, SyncSide } from './contract'

type Take = NonNullable<SyncPick['take']>

/** 長いノートは頭だけ見せる */
const SHOWN = 2_000
const size = (bytes: number): string => (bytes < 1024 ? `${String(bytes)} バイト` : bytes < 1024 * 1024 ? `${String(Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`)

/** 選んだもの。見たときの中身も添える */
export const pickFor = ({ path, mine, theirs }: SyncConflict, choice: { text: string } | { take: Take }): SyncPick =>
  ({ path, mine: mine?.oid ?? null, theirs: theirs?.oid ?? null, ...choice })

function Whole({ label, side, other, picked, onPick }: { label: string; side: SyncSide | null; other: SyncSide | null; picked: boolean; onPick: () => void }): JSX.Element {
  return (
    <button type="button" className="merge-side" aria-pressed={picked} onClick={onPick}>
      <strong>{label}</strong>
      {side === null ? <em>このファイルを消す</em> : (
        <>
          <em>{other === null ? '消さずに残す' : 'この中身にする'} ({size(side.size)})</em>
          {side.text !== undefined && <span className="merge-text">{side.text.slice(0, SHOWN)}{side.text.length > SHOWN && '…'}</span>}
        </>
      )}
    </button>
  )
}

/** 行ごとに合わせられないもの (片方が消した・画像など)。丸ごと選ぶ */
function WholeDialog({ file, sub, onPick, onClose }: { file: SyncConflict; sub: string; onPick: (take: Take) => void; onClose: () => void }): JSX.Element {
  const [take, setTake] = useState<Take | null>(null)
  const { mine, theirs } = file
  return (
    <Dialog title={mine === null || theirs === null ? '残しますか、消しますか' : 'どちらを残しますか'} sub={sub} onClose={onClose}>
      <div className="merge-parts">
        <div role="group" aria-label={file.path}>
          <div className="merge-sides">
            <Whole label="この端末" side={mine} other={theirs} picked={take === 'mine'} onPick={() => { setTake('mine') }} />
            <Whole label="同期先" side={theirs} other={mine} picked={take === 'theirs'} onPick={() => { setTake('theirs') }} />
          </div>
          {mine !== null && theirs !== null && (
            <button type="button" className="btn merge-both" aria-pressed={take === 'both'} onClick={() => { setTake('both') }}>両方残す (同期先のものは別の名前にする)</button>
          )}
        </div>
      </div>
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={onClose}>あとで決める</button>
        <button type="button" className="btn is-primary" disabled={take === null} onClick={() => { if (take !== null) onPick(take) }}>これに決める</button>
      </div>
    </Dialog>
  )
}

/** ぶつかったファイルを 1 つ、どうするか選ぶ (task #82) */
export function PickDialog({ file, count, onPick, onClose }: {
  file: SyncConflict
  /** 何件のうちの何件目か。1 件だけなら空 */
  count: string
  onPick: (pick: SyncPick) => void
  onClose: () => void
}): JSX.Element {
  const { path, mine, theirs, base } = file
  const sub = count === '' ? path : `${count}  ${path}`
  if (base === undefined || mine?.text === undefined || theirs?.text === undefined) {
    return <WholeDialog file={file} sub={sub} onPick={(take) => { onPick(pickFor(file, { take })) }} onClose={onClose} />
  }
  return (
    <MergeDialog
      title="どちらを残しますか"
      sub={sub}
      parts={merge3(base, mine.text, theirs.text)}
      mineLabel="この端末"
      theirsLabel="同期先"
      confirmLabel="これに決める"
      onResolve={(text) => { onPick(pickFor(file, { text })) }}
      onClose={onClose}
    />
  )
}

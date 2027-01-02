import { useEffect, useState, type JSX } from 'react'
import { BookOpen } from 'lucide-react'
import { JOURNAL_FOLDER } from '@loamium/shared'
import { apiJson } from '@loamium/ui/src/api'
import { useSave } from '@loamium/ui/src/components/SaveForm'
import { defineUiFeature, useShell } from '@loamium/ui/src/feature'
import { useVaultRevision } from '@loamium/ui/src/vault-events'
import { samplesApi, type SamplesStatus, type SeedResult } from './contract'

/** 同梱のサンプルと機能ガイド (task #42)。設定の画面と、まだ何も書いていない vault のサイドバーから入れる */

const fetchStatus = (): Promise<SamplesStatus> => apiJson<SamplesStatus>(samplesApi.status())
const seed = (): Promise<SeedResult> => apiJson<SeedResult>(samplesApi.seed(), { method: 'POST' })

function useStatus(): { status: SamplesStatus | null; failed: string | null } {
  const revision = useVaultRevision()
  const [status, setStatus] = useState<SamplesStatus | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    fetchStatus().then(
      (next) => { if (live) { setStatus(next); setFailed(null) } },
      (cause: unknown) => { if (live) setFailed(cause instanceof Error ? cause.message : String(cause)) })
    return () => { live = false }
  }, [revision])
  return { status, failed }
}

function SamplesPane(): JSX.Element {
  const { mode, openNote } = useShell()
  const { status, failed } = useStatus()
  const [result, setResult] = useState<SeedResult | null>(null)
  const save = useSave()
  if (status === null) {
    return failed === null ? <p className="dialog-hint">読み込んでいます…</p> : <p className="dialog-error" role="alert">{failed}</p>
  }
  const { folder, index, missing, total } = status
  return (
    <>
      <p className="dialog-hint">
        {index === null
          ? <>ノートは <code>{folder}/</code> に、テンプレート・スマートコマンド・スマートフォルダの見本は <code>system/</code> に入ります。毎日のジャーナルの雛形も入るので、次の日のジャーナルから見出しが付きます。</>
          : missing === 0
            ? <>全部入っています。ノートは{folder === '' ? '一番上の階層' : <> <code>{folder}/</code> </>}にあります。要らなくなったら、フォルダごと消してかまいません。</>
            : <>{total} 個のうち {missing} 個がありません。新しく増えたガイドか、消したものです。</>}
        {missing > 0 && '今あるファイルは変えません。'}
      </p>
      <div className="samples-actions">
        {index !== null && <button type="button" className="btn is-primary" onClick={() => { openNote(index) }}>機能ガイドを開く</button>}
        {missing > 0 && (
          <button
            type="button"
            className={`btn${index === null ? ' is-primary' : ''}`}
            disabled={mode !== 'full' || save.busy}
            onClick={() => { save.run(async () => { setResult(await seed()) }) }}
          >
            {save.busy ? '入れています…' : index === null ? 'サンプルと機能ガイドを入れる' : `足りない ${String(missing)} 個を入れる`}
          </button>
        )}
      </div>
      {save.error === null
        ? <p className="settings-saved" role="status">{save.done && result !== null && `${String(result.seeded)} 個を入れました`}</p>
        : <p className="dialog-error" role="alert">{save.error}</p>}
    </>
  )
}

/** 自分で書いたノートがまだ無い (ジャーナルは、開くだけで作られる) */
const isFresh = (notes: readonly string[]): boolean =>
  notes.every((path) => path.startsWith(`${JOURNAL_FOLDER}/`) || path.startsWith('system/'))

function FirstStep(): JSX.Element | null {
  const { openNote } = useShell()
  const { status } = useStatus()
  const save = useSave()
  // ノートの一覧は後から届く。サンプルの有無が分かるまでは出さない。
  // ⚠️ 数では決めない。同じ名前の雛形を自分で置いているだけでも、1 つはあることになる
  if (status === null || status.index !== null) return null
  return (
    <div className="samples-first">
      <p>はじめてなら、使い方のノートを入れて触ってみるのが早道です。</p>
      <button type="button" className="btn" disabled={save.busy} onClick={() => { save.run(async () => { openNote((await seed()).index) }) }}>
        <BookOpen size={15} />{save.busy ? '入れています…' : '機能ガイドを入れて開く'}
      </button>
      {save.error !== null && <p className="dialog-error" role="alert">{save.error}</p>}
    </div>
  )
}

function FirstStepWhenFresh(): JSX.Element | null {
  const { mode, notes } = useShell()
  return mode !== 'read-only' && isFresh(notes) ? <FirstStep /> : null
}

export default defineUiFeature({
  name: 'samples',
  requires: 'samples',
  sidebarView: { tab: 'notes', render: () => <FirstStepWhenFresh /> },
  settings: [
    { id: 'samples', title: '機能ガイド', icon: <BookOpen size={16} />, sub: '機能ごとの使い方と、そのまま動く例のノートです。', render: () => <SamplesPane /> },
  ],
  loadCommands: async (shell) => {
    const { index } = await fetchStatus()
    return index === null ? [] : [{ id: 'samples.open', title: '機能ガイドを開く', run: () => { shell.openNote(index) } }]
  },
})

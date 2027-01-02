import { useEffect, useState, type JSX } from 'react'
import { SlidersHorizontal } from 'lucide-react'
import type { TreeNode } from '@loamium/ui/src/api'
import { useSave, type Save } from '@loamium/ui/src/components/SaveForm'
import { defineUiFeature, useShell } from '@loamium/ui/src/feature'
import type { ThemeChoice } from '@loamium/ui/src/theme'
import { useVaultRevision } from '@loamium/ui/src/vault-events'
import { loadGeneral, saveGeneral, useGeneral } from './store'

/** 全体の設定 (task #87)。画面の明るさと、新しいノートの置き場所 */

const LABELS: readonly [ThemeChoice, string][] = [['system', '端末に合わせる'], ['light', '明るい'], ['dark', '暗い']]

/** 開いたときと、vault が変わったときに取り直す (設定のファイルは、ほかの端末や同期でも変わる) */
function Follow(): null {
  const revision = useVaultRevision()
  useEffect(() => { loadGeneral().catch(() => { /* 前に届いたもので使える */ }) }, [revision])
  return null
}

/** 置き場所に選べるフォルダ。設定の置き場は出さない */
const foldersOf = (nodes: readonly TreeNode[]): string[] => nodes
  .filter((node) => node.type === 'folder' && node.path !== 'system')
  .flatMap((node) => [node.path, ...foldersOf(node.children ?? [])])

function Outcome({ save }: { save: Save }): JSX.Element {
  return save.error === null
    ? <p className="settings-saved" role="status">{save.done && '保存しました'}</p>
    : <p className="dialog-error" role="alert">{save.error}</p>
}

/** フォルダ名とぶつからない値。一番上は空文字なので、「決めない」のほうに付ける */
const LAST = '/'

function GeneralSettingsPane(): JSX.Element {
  const { mode, tree } = useShell()
  const settings = useGeneral()
  const [failed, setFailed] = useState<string | null>(null)
  const [theme, folder] = [useSave(), useSave()]
  useEffect(() => {
    loadGeneral().catch((cause: unknown) => { setFailed(cause instanceof Error ? cause.message : String(cause)) })
  }, [])
  if (settings === null) {
    return failed === null ? <p className="dialog-hint">読み込んでいます…</p> : <p className="dialog-error" role="alert">{failed}</p>
  }
  const folders = foldersOf(tree)
  const chosen = settings.newNoteFolder
  return (
    <fieldset className="settings-fields" disabled={mode !== 'full'}>
      <h3>テーマ</h3>
      <div className="dialog-field dialog-choices" role="radiogroup" aria-label="テーマ">
        {LABELS.map(([value, label]) => (
          <label key={value}>
            <input type="radio" name="theme" checked={settings.theme === value} onChange={() => { theme.run(() => saveGeneral({ theme: value })) }} />{label}
          </label>
        ))}
      </div>
      <Outcome save={theme} />
      <h3>新しいノートの置き場所</h3>
      <div className="dialog-field">
        <select
          aria-label="新しいノートの置き場所"
          value={chosen ?? LAST}
          onChange={({ target }) => { folder.run(() => saveGeneral({ newNoteFolder: target.value === LAST ? null : target.value })) }}
        >
          <option value={LAST}>最後に触ったフォルダ</option>
          <option value="">一番上の階層</option>
          {chosen !== null && chosen !== '' && !folders.includes(chosen) && <option value={chosen}>{chosen} (まだありません)</option>}
          {folders.map((path) => <option key={path} value={path}>{path}</option>)}
        </select>
      </div>
      <p className="dialog-hint">「新規ノート」を押したときに最初に入るフォルダです。作るときに、ほかのフォルダへ変えられます</p>
      <Outcome save={folder} />
    </fieldset>
  )
}

export default defineUiFeature({
  name: 'general',
  requires: 'general',
  overlay: () => <Follow />,
  settings: [
    { id: 'general', title: '全体', icon: <SlidersHorizontal size={16} />, sub: '同じ vault を開くほかの端末でも、同じ設定になります。', render: () => <GeneralSettingsPane /> },
  ],
})

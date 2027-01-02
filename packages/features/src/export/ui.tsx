import { useEffect, useState, useSyncExternalStore, type JSX } from 'react'
import { FileDown } from 'lucide-react'
import { apiJson, apiResponse } from '@loamium/ui/src/api'
import { Dialog } from '@loamium/ui/src/components/Dialog'
import { useSave } from '@loamium/ui/src/components/SaveForm'
import { drafts } from '@loamium/ui/src/drafts'
import { defineUiFeature } from '@loamium/ui/src/feature'
import { exportApi, exportName, type ExportCheck, type ExportFormat } from './contract'
import { printHtml } from './print'

/** ノートを PDF か HTML に書き出す (task #36)。作るのはサーバーで、CLI と同じものができる */

let target: string | null = null
const listeners = new Set<() => void>()
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
function choose(path: string | null): void {
  target = path
  for (const listener of listeners) listener()
}

function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  // すぐ消すと、保存が始まる前に無くなることがある
  setTimeout(() => { URL.revokeObjectURL(url) }, 60_000)
}

const fetchFile = (path: string, format: ExportFormat): Promise<Response> => apiResponse(exportApi.file(path, format))

const FORMATS: readonly { id: ExportFormat; label: string }[] = [
  { id: 'pdf', label: 'PDF' },
  { id: 'html', label: 'HTML' },
]

function ExportDialog({ path }: { path: string }): JSX.Element {
  const [format, setFormat] = useState<ExportFormat>('pdf')
  const [check, setCheck] = useState<ExportCheck | null>(null)
  const close = (): void => { choose(null) }
  const save = useSave(close)

  useEffect(() => {
    let live = true
    // 書いている途中の分も入るように、先に保存してから調べる
    drafts.flushAll().then(() => apiJson<ExportCheck>(exportApi.check(path))).then(
      (next) => { if (live) setCheck(next) },
      // 調べられないだけなら、書き出しは試せる (だめな理由はそのときに出る)
      () => { if (live) setCheck({ pdf: true, missing: [], remote: [] }) })
    return () => { live = false }
  }, [path])

  const printing = format === 'pdf' && check?.pdf === false
  const lost = check === null ? [] : [...check.missing, ...(format === 'pdf' && !printing ? check.remote : [])]
  const run = async (): Promise<void> => {
    if (!await drafts.flush(path)) throw new Error('このノートをまだ保存できていません。保存してから、もう一度試してください')
    if (printing) await printHtml(await (await fetchFile(path, 'html')).text())
    else download(await (await fetchFile(path, format)).blob(), exportName(path, format))
  }

  return (
    <Dialog title="ノートを書き出す" sub={path} onClose={close}>
      <form onSubmit={(event) => { event.preventDefault(); save.run(run) }}>
        <div className="dialog-field dialog-choices" role="radiogroup" aria-label="形式">
          {FORMATS.map(({ id, label }) => (
            <label key={id}><input type="radio" name="export-format" checked={format === id} onChange={() => { setFormat(id); save.touch() }} />{label}</label>
          ))}
        </div>
        <p className="dialog-hint">
          {printing
            ? 'このサーバーには Chrome が無いので、ブラウザの印刷の画面を開きます。送信先で「PDF に保存」を選んでください。'
            : format === 'pdf' ? 'A4 の PDF にします。' : '画像や図も中に入った、1 つの HTML ファイルにします。ブラウザで開けます。'}
          ほかのノートへのリンクは文字だけになります。
        </p>
        {lost.length > 0 && (
          <div className="dialog-warn export-lost">
            {format === 'pdf' && !printing && check !== null && check.remote.length > 0
              ? '見つからないものと、ほかのサイトの画像は入りません。'
              : '見つからないものは入りません。'}
            <ul>{lost.map((item) => <li key={item}>{item}</li>)}</ul>
          </div>
        )}
        {save.error !== null && <p className="dialog-error" role="alert">{save.error}</p>}
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={close}>キャンセル</button>
          <button type="submit" className="btn is-primary" disabled={check === null || save.busy}>
            {save.busy ? '作っています…' : printing ? '印刷の画面を開く' : '書き出す'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

function Overlay(): JSX.Element | null {
  const path = useSyncExternalStore(subscribe, () => target)
  return path === null ? null : <ExportDialog key={path} path={path} />
}

export default defineUiFeature({
  name: 'export',
  requires: 'export',
  overlay: () => <Overlay />,
  entryMenu: (node) => (node.type === 'note'
    ? [{ label: '書き出す…', icon: <FileDown size={14} />, run: () => { choose(node.path) } }]
    : []),
  commands: ({ currentPath }) => [
    {
      id: 'export.note',
      title: 'ノートを書き出す (PDF / HTML)',
      ...(currentPath === null ? { disabled: 'ノートを開いているときに使えます' } : {}),
      run: () => { if (currentPath !== null) choose(currentPath) },
    },
  ],
})

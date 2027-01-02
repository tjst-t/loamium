import { useEffect, useRef, useState, type JSX } from 'react'
import { CommandError, JOURNAL_TEMPLATE, listSections, parseCommand, type Command } from '@loamium/shared'
import { apiJson, apiResponse, fileUrl, readNote } from '@loamium/ui/src/api'
import { Dialog } from '@loamium/ui/src/components/Dialog'
import { SaveActions, useSave } from '@loamium/ui/src/components/SaveForm'
import { useShell } from '@loamium/ui/src/feature'
import { unusedFields, type Sources } from './complete'
import { commandsApi, type CommandSummary, type SaveRequest } from './contract'
import { FIELDS, LABELS, STEP_KINDS } from './labels'
import { CommandPreview } from './preview'

/**
 * スマートコマンドの編集 (task #27 / ADR-0023)。**正本は YAML のまま**、左で書いて右で読まれ方を確かめる。
 * 右から YAML を書き換えることはしない。読めない定義は保存できない。
 */

type YamlModule = typeof import('./yaml-editor')
export interface Editing { command: CommandSummary | null; source: string; yaml: YamlModule }

export const sourceOf = async (path: string): Promise<string> => (await apiResponse(fileUrl(path), { cache: 'no-store' })).text()
export const loadYaml = (): Promise<YamlModule> => import('./yaml-editor')

/** 書き込む先にある見出し。ジャーナルは、テンプレートと一番新しい日のもの */
async function headingsOf(notes: readonly string[], target: string | null): Promise<string[]> {
  const day = (path: string): string => /(?:^|\/)(\d{4}-\d\d-\d\d)\.md$/.exec(path)?.[1] ?? ''
  const latest = notes.reduce((found, path) => (day(path) > day(found) ? path : found), '')
  const wanted = target?.replace(/\.md$/i, '').normalize('NFC')
  const paths = target === null ? [JOURNAL_TEMPLATE, latest].filter((path) => notes.includes(path))
    : notes.filter((path) => { const name = path.slice(0, -3).normalize('NFC'); return name === wanted || name.endsWith(`/${wanted ?? ''}`) }).slice(0, 1)
  const texts = await Promise.all(paths.map((path) => readNote(path).catch(() => '')))
  return [...new Set(texts.flatMap(listSections).map(({ heading }) => heading))].filter((heading) => heading !== '' && !heading.includes('{{'))
}

function read(source: string): { command: Command } | { problem: string } {
  try {
    return { command: parseCommand('', source) }
  } catch (error: unknown) {
    if (error instanceof CommandError) return { problem: error.message }
    throw error
  }
}

function SourceField({ yaml, first, focus, onChange, onSave }: { yaml: YamlModule; first: string; focus: boolean; onChange: (source: string) => void; onSave: () => void }): JSX.Element {
  const { notes } = useShell()
  const slot = useRef<HTMLDivElement>(null)
  const latest = useRef({ notes, onChange, onSave })
  useEffect(() => { latest.current = { notes, onChange, onSave } })
  useEffect(() => {
    if (slot.current === null) return undefined
    const headings = new Map<string | null, Promise<string[]>>()
    const sources = (): Sources => ({
      notes: latest.current.notes,
      headings: (target) => {
        const found = headings.get(target) ?? headingsOf(latest.current.notes, target)
        headings.set(target, found)
        return found
      },
    })
    const view = yaml.mountYamlEditor({
      parent: slot.current, value: first, label: '定義 (YAML)', focus, sources,
      onChange: (source) => { latest.current.onChange(source) },
      onSave: () => { latest.current.onSave() },
    })
    return () => { view.destroy() }
  }, [yaml, first, focus])
  // 欄が自分で使ったキー (補完を閉じる Escape など) を、ダイアログに渡さない
  return <div ref={slot} className="yaml-editor" onKeyDown={(event) => { if (event.defaultPrevented) event.stopPropagation() }} />
}

export function CommandEditor({ command, source: first, yaml, onSaved, onRun, onClose }: Editing & {
  onSaved: () => void
  /** 保存したものを実行する */
  onRun: (command: CommandSummary) => void
  onClose: () => void
}): JSX.Element {
  const [id, setId] = useState('')
  const [source, setSource] = useState(first)
  const [leaving, setLeaving] = useState(false)
  const save = useSave(onSaved)
  const result = read(source)
  const problem = 'problem' in result ? result.problem : null
  const unused = problem === null ? unusedFields(source) : []
  // 書いている途中は読めないのがふつうなので、最後に読めたものを薄く残す
  const [good, setGood] = useState<Command | null>('command' in result ? result.command : null)
  const shown = 'command' in result ? result.command : good
  const dirty = source !== first || id !== ''
  const ready = problem === null && (command !== null || id.trim() !== '')
  // 枠の外を押しただけで、書いたものを失わせない
  const close = (): void => { if (dirty) setLeaving(true); else onClose() }

  const submit = (run: boolean): void => {
    if (!ready) return
    setLeaving(false)
    save.run(async () => {
      if (command !== null && await sourceOf(command.path) !== first) {
        throw new Error('開いている間に、ほかで書き換えられました。書いたものを控えてから、開き直してください')
      }
      const body: SaveRequest = { source, ...(command === null ? {} : { overwrite: true }) }
      const saved = await apiJson<CommandSummary>(commandsApi.definition(command?.id ?? id.trim()), {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      })
      if (run) onRun(saved)
    })
  }

  return (
    <Dialog
      title={command === null ? 'スマートコマンドを作る' : 'スマートコマンドを直す'}
      sub={command?.path ?? 'system/commands/ に保存します。'}
      onClose={close}
    >
      <form className="source-form" onSubmit={(event) => { event.preventDefault(); submit(false) }}>
        {command === null && (
          <label className="dialog-field">
            <span>ファイル名</span>
            <input type="text" autoFocus value={id} placeholder="add-memo" onChange={(event) => { setId(event.target.value) }} />
          </label>
        )}
        <div className="source-split">
          <div className="dialog-field">
            <span>定義 (YAML)</span>
            <SourceField
              yaml={yaml}
              first={first}
              focus={command !== null}
              onChange={(next) => {
                const parsed = read(next)
                setSource(next)
                setLeaving(false)
                if ('command' in parsed) setGood(parsed.command)
              }}
              onSave={() => { submit(false) }}
            />
            <p className="dialog-hint source-keys"><kbd>Ctrl</kbd>+<kbd>Space</kbd> で候補、<kbd>Ctrl</kbd>+<kbd>Enter</kbd> で保存</p>
          </div>
          <section className="dialog-field" aria-label="読まれ方">
            <span>読まれ方</span>
            {problem !== null && <p className="dialog-error" role="alert">{problem}</p>}
            {unused.length > 0 && <p className="dialog-warn" role="status">使われない欄があります: {unused.join('、')}</p>}
            {shown !== null && <CommandPreview command={{ ...shown, name: shown.name === '' ? command?.id ?? id.trim() : shown.name }} stale={problem !== null} />}
          </section>
        </div>
        <details className="source-help">
          <summary>steps に書ける手順</summary>
          <dl>
            {STEP_KINDS.map((kind) => <div key={kind}><dt><code>{kind}</code> {LABELS[kind]}</dt><dd><code>{FIELDS[kind]}</code></dd></div>)}
          </dl>
          <p className="dialog-hint">「/」の後ろは省ける欄です。params の type は string・text・date・select・note・boolean・number</p>
        </details>
        {leaving && (
          <div className="dialog-warn" role="alert">
            まだ保存していません。<button type="button" className="btn" onClick={onClose}>保存せずに閉じる</button>
          </div>
        )}
        <SaveActions save={save} disabled={!ready} onClose={close}>
          <button type="button" className="btn" disabled={!ready || save.busy} onClick={() => { submit(true) }}>保存して実行</button>
        </SaveActions>
      </form>
    </Dialog>
  )
}

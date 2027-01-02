import { useEffect, useState, type JSX } from 'react'
import { ArrowUpRight, FileText, Link2, Undo2 } from 'lucide-react'
import { apiJson } from '@loamium/ui/src/api'
import { PanelSection } from '@loamium/ui/src/components/PanelSection'
import { defineUiFeature, useShell } from '@loamium/ui/src/feature'
import { useVaultRevision } from '@loamium/ui/src/vault-events'
import { isAttachment } from '@loamium/shared'
import { linksApi, type Backlink, type OutgoingLink } from './contract'
import { markdownLink } from './markdown-link'
import { wikilink } from './wikilink'

const baseNameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '')

/**
 * サーバーが毎回 vault を走査して数えるので、外部エディタやエージェントが書いた直後でも
 * 最新になる。**開いているノートか vault が変わるたびに取り直す**。読めるまでは null。
 */
function useLinks<T>(path: string, load: (path: string) => Promise<T[]>): T[] | null {
  const [links, setLinks] = useState<T[] | null>(null)
  const revision = useVaultRevision()
  // 前のノートの一覧を残さない。同じノートの取り直しでは消さない (ちらつかせない)
  useEffect(() => { setLinks(null) }, [path])
  useEffect(() => {
    let live = true
    load(path).then((next) => { if (live) setLinks(next) }, () => { if (live) setLinks([]) })
    return () => { live = false }
  }, [path, revision, load])
  return links
}

const loadBacklinks = async (path: string): Promise<Backlink[]> =>
  (await apiJson<{ backlinks: Backlink[] }>(linksApi.backlinks(path))).backlinks
const loadOutgoing = async (path: string): Promise<OutgoingLink[]> => {
  const { links } = await apiJson<{ links: OutgoingLink[] }>(linksApi.links(path))
  // 同じノートを何度指していても 1 行にする
  return [...new Map(links.filter((link) => !isAttachment(link.target)).map((link) => [link.path ?? link.target, link])).values()]
}

/** このノートが指しているノート (task #35) */
function Outgoing({ path }: { path: string }): JSX.Element {
  const { openNote } = useShell()
  const links = useLinks(path, loadOutgoing)
  return (
    <PanelSection icon={<Link2 size={13} />} title="アウトゴーイングリンク" count={links?.length ?? 0}>
      {links === null ? <p className="panel-note">読み込み中…</p>
        : links.length === 0 ? <p className="panel-note">このノートからのリンクはありません</p>
          : (
            <ul className="outgoing-list">
              {links.map((link) => {
                const target = link.path
                return target === null ? (
                  <li key={link.target} className="outgoing-link is-broken" title="まだ無いノート">
                    <FileText size={13} />
                    <span className="outgoing-name">{link.target}</span>
                    <span className="outgoing-badge">未解決</span>
                  </li>
                ) : (
                  <li key={target}>
                    <button type="button" className="outgoing-link" title={target} onClick={() => { openNote(target) }}>
                      <FileText size={13} />
                      <span className="outgoing-name">{baseNameOf(target)}</span>
                      <ArrowUpRight size={12} />
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
    </PanelSection>
  )
}

/** 一致した `[[…]]` に色を付ける (前後の文は素のまま) */
function snippetOf(hit: Backlink): JSX.Element {
  const at = hit.snippet.indexOf(hit.raw)
  if (at === -1) return <>{hit.snippet}</>
  return <>{hit.snippet.slice(0, at)}<mark>{hit.raw}</mark>{hit.snippet.slice(at + hit.raw.length)}</>
}

/** このノートを指しているノート (task #6) */
function Backlinks({ path }: { path: string }): JSX.Element {
  const { openNote } = useShell()
  const backlinks = useLinks(path, loadBacklinks)
  return (
    <PanelSection icon={<Undo2 size={13} />} title="バックリンク" count={backlinks?.length ?? 0}>
      {backlinks === null ? <p className="panel-note">読み込み中…</p>
        : backlinks.length === 0 ? <p className="panel-note">このノートを指しているノートはありません</p>
          : (
            <ul className="backlink-list">
              {backlinks.map((hit) => (
                <li key={`${hit.path}:${String(hit.line)}:${hit.raw}`}>
                  <button type="button" className="backlink" title={hit.path} onClick={() => { openNote(hit.path) }}>
                    <span className="backlink-name"><FileText size={13} />{baseNameOf(hit.path)}</span>
                    <span className="backlink-snippet">{snippetOf(hit)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
    </PanelSection>
  )
}

/** WikiLink `[[…]]` とバックリンク (task #4 / #5 / #6) */
export default defineUiFeature({
  name: 'links',
  requires: 'links',
  // ⚠️ 補完は Enter / Tab をリストのコマンドより先に拾う必要がある
  editor: { order: 'before-preset', plugins: [...wikilink, ...markdownLink].flat() },
  panelOrder: 50,
  panelSection: ({ path }) => <><Outgoing path={path} /><Backlinks path={path} /></>,
})

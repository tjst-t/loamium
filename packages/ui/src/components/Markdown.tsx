import { memo, useMemo, type JSX, type ReactNode } from 'react'
import { parseMarkdown, parseWikiLinks, resolveWikiLink } from '@loamium/shared'
import { useShell } from '../feature'

type Node = ReturnType<typeof parseMarkdown>['children'][number]

interface Links { notes: readonly string[]; openNote: (path: string) => void }

/** 開いてよいリンクか (`javascript:` などを弾く) */
const SAFE_URL = /^(https?:|mailto:)/i

/**
 * Markdown を読むだけの表示にする (チャットの応答など、**人が書いていない文**のため)。
 *
 * HTML は文字のまま出し、画像は読み込まない (URL に中身を載せて外へ送らせない)。
 */
export const Markdown = memo(function Markdown({ text }: { text: string }): JSX.Element {
  const { notes, openNote } = useShell()
  const tree = useMemo(() => parseMarkdown(text), [text])
  return <div className="markdown">{all(tree.children, { notes, openNote })}</div>
})

const all = (nodes: readonly Node[], links: Links): ReactNode[] => nodes.map((node, index) => <One key={index} node={node} links={links} />)

function One({ node, links }: { node: Node; links: Links }): ReactNode {
  switch (node.type) {
    case 'text': return <Text text={node.value} links={links} />
    case 'paragraph': return <p>{all(node.children, links)}</p>
    case 'heading': {
      const Tag = `h${String(node.depth)}` as 'h1'
      return <Tag>{all(node.children, links)}</Tag>
    }
    case 'strong': return <strong>{all(node.children, links)}</strong>
    case 'emphasis': return <em>{all(node.children, links)}</em>
    case 'delete': return <del>{all(node.children, links)}</del>
    case 'blockquote': return <blockquote>{all(node.children, links)}</blockquote>
    case 'list': {
      const items = all(node.children, links)
      return node.ordered === true ? <ol start={node.start ?? 1}>{items}</ol> : <ul>{items}</ul>
    }
    case 'listItem':
      return (
        <li className={typeof node.checked === 'boolean' ? 'is-task' : ''}>
          {typeof node.checked === 'boolean' && <input type="checkbox" checked={node.checked} disabled readOnly />}
          <div>{all(node.children, links)}</div>
        </li>
      )
    case 'link': {
      const children = all(node.children, links)
      return SAFE_URL.test(node.url) ? <a href={node.url} target="_blank" rel="noreferrer">{children}</a> : <>{children}</>
    }
    case 'image': return <span className="markdown-image">[画像: {node.alt === null || node.alt === undefined || node.alt === '' ? node.url : node.alt}]</span>
    case 'inlineCode': case 'inlineMath': return <code>{node.value}</code>
    case 'code': case 'math': return <pre><code>{node.value}</code></pre>
    case 'html': case 'yaml': return <>{node.value}</>
    case 'break': return <br />
    case 'thematicBreak': return <hr />
    case 'table': {
      const [head, ...body] = node.children
      return (
        <div className="markdown-table">
          <table>
            <thead><tr>{head?.children.map((cell, index) => <th key={index}>{all(cell.children, links)}</th>)}</tr></thead>
            <tbody>
              {body.map((row, index) => (
                <tr key={index}>{row.children.map((cell, at) => <td key={at}>{all(cell.children, links)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    }
    default: return 'children' in node ? <>{all(node.children, links)}</> : null
  }
}

/** `[[リンク]]` を開けるようにする。`![[…]]` も中身は広げず、リンクとして出す */
function Text({ text, links }: { text: string; links: Links }): ReactNode {
  const found = parseWikiLinks(text)
  if (found.length === 0) return text
  const parts: ReactNode[] = []
  let at = 0
  for (const link of found) {
    const path = resolveWikiLink(link.target, links.notes)
    const label = link.alias ?? (link.heading === null ? link.target : `${link.target} › ${link.heading}`)
    parts.push(text.slice(at, link.start), path === null
      ? <span key={link.start} className="markdown-wikilink is-broken" title="ノートが見つかりません">{label}</span>
      : <button key={link.start} type="button" className="markdown-wikilink" title={path} onClick={() => { links.openNote(path) }}>{label}</button>)
    at = link.end
  }
  return [...parts, text.slice(at)]
}

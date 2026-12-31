import { useMemo, type JSX } from 'react'
import { Tag } from 'lucide-react'
import { PanelSection } from '@loamium/ui/src/components/PanelSection'
import { defineUiFeature, useShell } from '@loamium/ui/src/feature'
import { collectTags } from '@loamium/shared'
import { tag } from './tag'

/** このノートに付いているタグ (本文の `#tag` と frontmatter の両方) */
function NoteTags(): JSX.Element {
  const { content, openTag } = useShell()
  const tags = useMemo(() => (content === null ? [] : collectTags(content)), [content])
  return (
    <PanelSection icon={<Tag size={13} />} title="タグ" count={tags.length}>
      {tags.length === 0
        ? <p className="panel-note">タグはありません。<code>#タグ</code> と本文に書くか、プロパティの <code>tags</code> に足します</p>
        : (
          <div className="tag-list">
            {tags.map((name) => (
              <button key={name} type="button" className="tag-pill" title={`#${name} で絞り込む`} onClick={() => { openTag(name) }}>
                <span className="tag-hash">#</span>{name}
              </button>
            ))}
          </div>
        )}
    </PanelSection>
  )
}

/**
 * タグ `#tag` (task #9)。
 *
 * 表示・クリックでの絞り込み・`#` の補完。タグ一覧そのものは検索機能 (search/ui.tsx) が出す。
 */
export default defineUiFeature({
  name: 'tags',
  requires: 'tags',
  // ⚠️ 補完は Enter / Tab をリストのコマンドより先に拾う必要がある
  editor: { order: 'before-preset', plugins: tag },
  panelOrder: 30,
  panelSection: () => <NoteTags />,
})

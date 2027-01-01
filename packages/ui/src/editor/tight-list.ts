import { extendListItemSchemaForTask } from '@milkdown/kit/preset/gfm'

/**
 * エディタで作ったリスト項目を、詰めた書き方 (`- 親\n  - 子`) で保存する (task #74)。
 *
 * preset の既定は `spread: true` で、`- ` と Tab で作った入れ子の親と子の間に空行が入る。
 * ファイルから読んだ項目は元の書き方を自分で持っているので、変わるのは新しく作った項目だけ。
 *
 * ⚠️ gfm より**後**に足すこと。同じ `list_item` を差し替えているので、先に足すと上書きされる。
 */
export const tightListItem = extendListItemSchemaForTask.extendSchema((prev) => (ctx) => {
  const base = prev(ctx)
  return { ...base, attrs: { ...base.attrs, spread: { default: false, validate: 'boolean' } } }
})

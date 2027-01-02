import { defineUiFeature } from '@loamium/ui/src/feature'
import { ListChecks } from 'lucide-react'
import { taskFields } from './task-fields'
import { VocabSettings } from './vocab-settings'

/**
 * タスク (task #19 / ADR-0029)。
 * チェックボックスは preset (GFM) のもの。ここが足すのは
 * `[status:: …]` のようなインラインフィールドのピルと、完了との同期だけ。
 */
export default defineUiFeature({
  name: 'tasks',
  requires: 'tasks',
  editor: { order: 'after-preset', plugins: taskFields },
  settings: [
    { id: 'tasks', title: 'タスク', icon: <ListChecks size={16} />, sub: 'タスクに付ける状態と優先度の選択肢を決めます。上から順に並びます。', render: () => <VocabSettings /> },
  ],
})

import { isBlankTask, parseTasks, setTaskChecked, setTaskField } from '@loamium/shared'
import { InputError, VaultConflictError, VaultNotFoundError } from '@loamium/server/src/errors'
import { defineFeature } from '@loamium/server/src/feature'
import { SETTINGS_PATH, updateSettings } from '@loamium/server/src/settings-file'
import type { Context } from 'cordis'
import { isMap, isNode, isSeq, parse as parseYaml, type Document, type YAMLMap } from 'yaml'
import { vocabProblem, type TaskItem, type TaskVocab, type TaskVocabChange, type VocabItem } from './contract'

/**
 * タスク (task #19 / ADR-0029)。
 *
 * チェックボックスは GFM 標準、状態・優先度・期限は Dataview のインラインフィールド
 * `[key:: value]`。**語彙 (取りうる値) はコードに埋めない** — vault の
 * `system/settings.yaml` に書けて、無ければ既定値を使う。
 */

/** 既定の語彙。設定ファイルが無い vault でもそのまま使える */
const DEFAULT_VOCAB: TaskVocab = {
  status: [
    { key: 'todo', label: '未着手' },
    { key: 'progress', label: '進行中' },
    { key: 'blocked', label: 'ブロック' },
    { key: 'done', label: '完了', done: true },
  ],
  priority: [
    { key: 'low', label: '低' },
    { key: 'medium', label: '中' },
    { key: 'high', label: '高' },
    { key: 'urgent', label: '緊急' },
  ],
}

function toItems(raw: unknown, fallback: VocabItem[]): VocabItem[] {
  if (!Array.isArray(raw)) return fallback
  const items = raw.flatMap((entry): VocabItem[] => {
    if (typeof entry !== 'object' || entry === null) return []
    const record = entry as Record<string, unknown>
    const key = typeof record['key'] === 'string' ? record['key'] : null
    if (key === null) return []
    const label = typeof record['label'] === 'string' ? record['label'] : key
    return [record['done'] === true ? { key, label, done: true } : { key, label }]
  })
  return items.length === 0 ? fallback : items
}

export async function vocabOf(ctx: Context): Promise<TaskVocab> {
  try {
    const raw: unknown = parseYaml(await ctx.vault.read(SETTINGS_PATH))
    const tasks = (raw as { tasks?: Record<string, unknown> } | null)?.tasks
    if (tasks === undefined) return DEFAULT_VOCAB
    return {
      status: toItems(tasks['status'], DEFAULT_VOCAB.status),
      priority: toItems(tasks['priority'], DEFAULT_VOCAB.priority),
    }
  } catch {
    // 設定が無い / 壊れている vault でもタスクは使えるべき
    return DEFAULT_VOCAB
  }
}

const KINDS = ['status', 'priority'] as const

/** 1 つの語彙を `items` の並びにする。残る選択肢は元の行を使い、コメントや知らない欄 (旧版の `color` など) を消さない */
function writeItems(doc: Document, kind: (typeof KINDS)[number], items: readonly VocabItem[]): void {
  const at = ['tasks', kind]
  const list = doc.getIn(at)
  if (!isSeq(list)) { doc.setIn(at, doc.createNode(items)); return }
  const old = new Map<string, YAMLMap>()
  for (const node of list.items) {
    const key = isMap(node) ? node.get('key') : undefined
    if (typeof key === 'string' && !old.has(key)) old.set(key, node as YAMLMap)
  }
  // 読めない行は、選択肢として出していないだけ。消さずに後ろへ残す
  const unread = list.items.filter((node) => toItems([isNode(node) ? node.toJS(doc) : node], []).length === 0)
  list.items = [...items.map((item) => {
    const node = old.get(item.key)
    if (node === undefined) return doc.createNode(item)
    if ((node.get('label') ?? item.key) !== item.label) node.set('label', item.label)
    if (item.done !== true) node.delete('done')
    else if (node.get('done') !== true) node.set('done', true)
    return node
  }), ...unread]
}

async function saveVocab(ctx: Context, change: TaskVocabChange): Promise<TaskVocab> {
  await updateSettings(ctx, 'task-vocab', '選択肢', (doc) => {
    if (!isMap(doc.get('tasks'))) doc.set('tasks', doc.createNode({}))
    for (const kind of KINDS) {
      const items = change[kind]
      if (items !== undefined) writeItems(doc, kind, items)
    }
  })
  return vocabOf(ctx)
}

function vocabChangeOf(raw: unknown): TaskVocabChange {
  const body = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
  const change: TaskVocabChange = {}
  for (const kind of KINDS) {
    const list = body[kind]
    if (list === undefined) continue
    const items = toItems(list, [])
    if (!Array.isArray(list) || items.length !== list.length) throw new InputError('invalid_vocab', `${kind} は { key, label } の並びで渡してください`, [kind])
    const problem = vocabProblem(items)
    if (problem !== null) throw new InputError('invalid_vocab', problem, [kind])
    change[kind] = items
  }
  if (Object.keys(change).length === 0) throw new InputError('vocab_required', 'status か priority を渡してください', [...KINDS])
  return change
}

async function listTasks(ctx: Context, only?: string): Promise<TaskItem[]> {
  const paths = only === undefined ? ctx.noteIndex.paths() : [only]
  const found = await Promise.all(paths.map(async (path) => {
    try {
      return parseTasks(await ctx.vault.read(path)).filter((task) => !isBlankTask(task)).map((task) => ({
        path, line: task.line, checked: task.checked, text: task.text, fields: task.fields, raw: task.raw,
      }))
    } catch {
      return []
    }
  }))
  return found.flat()
}

interface Patch {
  path: string
  line: number
  /** 呼ぶ側が読んだときの行。行番号は上に行が増えるだけで別のタスクを指す */
  raw?: string
  checked?: boolean
  key?: string
  value?: string | null
}

/**
 * 1 行だけ書き換える。
 *
 * 完了と status は**互いに追従する** (ADR-0029): `done: true` の status を選べば
 * チェックも入り、チェックを外せば status も未完了側に戻る。
 * status を持たないタスクはチェックボックスだけで完結する (何も足さない)。
 */
async function patchTask(ctx: Context, patch: Patch): Promise<{ path: string; line: number; raw: string }> {
  const vocab = await vocabOf(ctx)
  let raw = ''
  await ctx.vault.update(patch.path, (content) => {
    const task = parseTasks(content).find((t) => t.line === patch.line)
    // 行番号がずれている (外部から書き換わった) ときもここに来る
    if (task === undefined) throw new VaultNotFoundError(`タスクが見つかりません: ${patch.path}:${String(patch.line)}`)
    if (patch.raw !== undefined && patch.raw !== task.raw) {
      throw new VaultConflictError(`読んだあとに行が変わっています: ${patch.path}:${String(patch.line)} (読み直してください)`)
    }

    let next = content
    if (patch.key !== undefined) {
      next = setTaskField(next, patch.line, patch.key, patch.value ?? null)
      if (patch.key === 'status' && patch.value !== undefined && patch.value !== null) {
        const item = vocab.status.find((s) => s.key === patch.value)
        if (item !== undefined) next = setTaskChecked(next, patch.line, item.done === true)
      }
    }
    if (patch.checked !== undefined) {
      next = setTaskChecked(next, patch.line, patch.checked)
      // status を持っているタスクだけ追従させる (持たないものに勝手に足さない)
      // もう合っている状態は変えない (「完了」とみなす状態は 2 つ以上あってよい)
      const fits = vocab.status.some((s) => s.key === task.fields['status'] && (s.done === true) === patch.checked)
      if (task.fields['status'] !== undefined && !fits) {
        const wanted = patch.checked
          ? vocab.status.find((s) => s.done === true)
          : vocab.status.find((s) => s.done !== true)
        if (wanted !== undefined) next = setTaskField(next, patch.line, 'status', wanted.key)
      }
    }
    raw = next.split('\n')[patch.line] ?? ''
    return next
  })
  return { path: patch.path, line: patch.line, raw }
}

export const tasksFeature = defineFeature({
  name: 'tasks',
  inject: ['vault', 'noteIndex'],

  routes: (app, ctx) => {
    app.get('/api/tasks/vocab', async (c) => c.json(await vocabOf(ctx)))
    app.put('/api/tasks/vocab', async (c) => c.json(await saveVocab(ctx, vocabChangeOf(await c.req.json()))))

    app.get('/api/tasks', async (c) => c.json({ tasks: await listTasks(ctx, c.req.query('path')) }))

    app.patch('/api/tasks', async (c) => {
      const raw: unknown = await c.req.json()
      const body = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
      const path = typeof body['path'] === 'string' ? body['path'] : null
      const line = typeof body['line'] === 'number' ? body['line'] : null
      if (path === null || line === null) return c.json({ error: 'path_and_line_required' }, 400)
      const patch: Patch = { path, line }
      if (typeof body['raw'] === 'string') patch.raw = body['raw']
      if (typeof body['checked'] === 'boolean') patch.checked = body['checked']
      if (typeof body['key'] === 'string') {
        patch.key = body['key']
        patch.value = typeof body['value'] === 'string' ? body['value'] : null
      }
      return c.json(await patchTask(ctx, patch))
    })
  },

  tools: [
    {
      name: 'list_tasks',
      description: 'vault のタスク (`- [ ]` の行) を返す。path を渡すとそのノートだけ。',
      capability: 'read',
      parameters: { path: { type: 'string', description: 'vault 内のノートのパス (省略すると全部)', note: true } },
      run: async (ctx, args) => {
        const path = typeof args['path'] === 'string' ? args['path'] : undefined
        return { tasks: await listTasks(ctx, path) }
      },
    },
    {
      name: 'task_vocab',
      description: 'タスクの status / priority に使える値 (語彙) を返す。',
      capability: 'read',
      run: async (ctx) => vocabOf(ctx),
    },
    {
      name: 'set_task',
      description: 'タスク 1 行の完了状態やインラインフィールド ([status:: …] など) を書き換える。',
      capability: 'note_edit',
      parameters: {
        path: { type: 'string', description: 'vault 内のノートのパス', note: true, required: true },
        line: { type: 'number', description: '0 始まりの行番号 (list_tasks が返す)', required: true },
        raw: { type: 'string', description: 'list_tasks が返した raw。渡すと、そのあと行が変わっていたときに書かずに断る' },
        checked: { type: 'boolean', description: 'チェックの入り切り' },
        key: { type: 'string', description: 'インラインフィールドの名前 (status / priority / due)' },
        value: { type: 'string', description: '値。省略するとそのフィールドを消す' },
      },
      run: async (ctx, args) => {
        const patch: Patch = { path: String(args['path']), line: Number(args['line']) }
        if (typeof args['raw'] === 'string') patch.raw = args['raw']
        if (typeof args['checked'] === 'boolean') patch.checked = args['checked']
        if (typeof args['key'] === 'string') {
          patch.key = args['key']
          patch.value = typeof args['value'] === 'string' ? args['value'] : null
        }
        return patchTask(ctx, patch)
      },
    },
  ],

  help: [
    {
      name: 'tasks',
      body: `# タスク

チェックボックスは GFM 標準です。単純なものはこれだけで完結します。

\`\`\`
- [ ] 資料を集める
- [x] 下書きを書く
\`\`\`

## 状態・優先度・期限

必要なときだけ、行末に **Dataview のインラインフィールド** を足します
(ブロック ID も独自記法も使いません)。

\`\`\`
- [ ] レビュー [status:: progress] [priority:: high] [due:: 2026-08-30]
\`\`\`

## 語彙

\`status\` / \`priority\` に使える値は vault の \`system/settings.yaml\` で決められます。
無ければ既定 (status: todo / progress / blocked / done、priority: low / medium / high / urgent)。

\`\`\`yaml
tasks:
  status:
    - key: progress
      label: 進行中
    - key: done
      label: 完了
      done: true
\`\`\`

\`done: true\` の status を付けるとチェックも入り、チェックを外すと status も未完了側に戻ります。
**status を持たないタスクには何も足しません。**
語彙を変えられるのは人だけです (設定の画面・CLI)。

## ツール

- \`list_tasks\` — タスクの一覧 (パス・行番号・フィールド)
- \`task_vocab\` — 使える値
- \`set_task\` — 1 行だけ書き換える (行番号は \`list_tasks\` が返すもの。\`raw\` も渡すと、行がずれていたら書かずに断る)
`,
    },
  ],
})

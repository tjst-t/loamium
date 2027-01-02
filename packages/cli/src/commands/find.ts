import { isSearchSort, OPTION_COLORS, PROPERTY_TYPES as TYPES, SEARCH_SORTS, type PropertyDef, type PropertyOption, type PropertyType, type QueryResult } from '@loamium/shared'
import type { SmartFolder } from '@loamium/features/smart-folders/contract'
import type { TaskVocab, VocabItem } from '@loamium/features/tasks/contract'
import { api } from '../client'
import { FailedError, need, textOf, UsageError, wholeNumber, type Command, type Io } from '../command'

function typeOf(wanted: string): PropertyType {
  const type = TYPES.find((item) => item === wanted)
  if (type === undefined) throw new UsageError(`種類は ${TYPES.join(' / ')} のどれかです: ${wanted}`)
  return type
}

/** `未着手:gray,進行中` → 選択肢。色の名前でない `:` は値の一部 */
const optionsOf = (text: string): PropertyOption[] => text.split(',').map((item) => item.trim()).filter((item) => item !== '').map((item) => {
  const at = item.lastIndexOf(':')
  const color = OPTION_COLORS.find((name) => at > 0 && name === item.slice(at + 1))
  return color === undefined ? { value: item } : { value: item.slice(0, at), color }
})

function printTypes(types: Readonly<Record<string, PropertyDef>>, io: Io): void {
  for (const [key, { type, options = [] }] of Object.entries(types)) {
    io.out(`${key}\t${type}\t${options.map(({ value, color }) => (color === undefined ? value : `${value}:${color}`)).join(',')}\n`)
  }
}

/** `todo=未着手 done=完了` → 語彙。書かなかった名前と完了は、今のものを引き継ぐ */
function vocabOf(words: readonly string[], now: readonly VocabItem[], done: string | undefined): VocabItem[] {
  const finished = done?.split(',').map((key) => key.trim()).filter((key) => key !== '') ?? now.filter((item) => item.done === true).map(({ key }) => key)
  const items = words.map((word): VocabItem => {
    const at = word.indexOf('=')
    const key = at < 0 ? word : word.slice(0, at)
    const label = at < 0 ? now.find((item) => item.key === key)?.label ?? key : word.slice(at + 1)
    return { key, label, ...(finished.includes(key) ? { done: true } : {}) }
  })
  const unknown = done === undefined ? undefined : finished.find((key) => !items.some((item) => item.key === key))
  if (unknown !== undefined) throw new UsageError(`--done の値が選択肢にありません: ${unknown}`)
  return items
}

function printVocab(vocab: TaskVocab, io: Io): void {
  for (const kind of ['status', 'priority'] as const) {
    for (const { key, label, done } of vocab[kind]) io.out(`${kind}\t${key}\t${label}${done === true ? '\t完了' : ''}\n`)
  }
}

const show = (value: unknown): string => Array.isArray(value) ? value.join(', ') : value === null ? '' : String(value)

/** タスク 1 行。番号は REST・ツールと同じ 0 始まりで、`task done` などにそのまま渡せる */
const taskRow = (path: string, task: { line: number; checked: boolean; text: string }): string =>
  `${path}\t${task.line}\t[${task.checked ? 'x' : ' '}] ${task.text}\n`

function printResult({ result, error }: { result?: QueryResult; error?: string }, io: Io): void {
  if (result === undefined) throw new FailedError(error ?? 'クエリを実行できませんでした', 'invalid_query')
  if (result.kind === 'TABLE') io.out(`${['path', ...result.columns].join('\t')}\n`)
  for (const row of result.rows) {
    if (row.task !== undefined) io.out(taskRow(row.path, row.task))
    else io.out(`${[row.path, ...row.values.map(show)].join('\t')}\n`)
  }
}

function printFolders(folders: readonly SmartFolder[], io: Io): void {
  for (const { id, name, query, pin } of folders) io.out(`${id}\t${name}\t${pin ?? query?.trim().replace(/\s*\n\s*/g, ' ') ?? ''}\n`)
}

/** 調べる・プロパティ・タスク */
export const findCommands: Record<string, Command> = {
  search: {
    usage: [['search <query>', 'ノート名と本文を全文検索する。語を並べると全部を含むもの (--limit N)'],
      ['  --tag T --folder P', '絞り込む。--tag を並べると全部が付いたもの。検索語は省ける'],
      ['  --sort updated|name', '更新の新しい順・ノート名順に並べる (省くと一致の強い順)']],
    options: ['limit', 'tag', 'folder', 'sort'],
    async run(args, io) {
      const limit = args.value('limit')
      const tags = args.values('tag')
      const folder = args.value('folder')
      const sort = args.value('sort') ?? 'relevance'
      if (!isSearchSort(sort)) throw new UsageError(`--sort は ${SEARCH_SORTS.join(' / ')} のどれかです: ${sort}`)
      const query = args.rest.join(' ')
      const { hits, truncated, loose } = await api.search(tags.length > 0 || folder !== undefined ? query : need(query, '検索語'), {
        tags, sort,
        ...(folder === undefined ? {} : { folder }),
        ...(limit === undefined ? {} : { limit: wholeNumber(limit, '--limit ') }),
      })
      // grep 互換の `path:line: text` 形式にして、エディタから飛べるようにする
      for (const hit of hits) io.out(`${hit.path}:${hit.line}: ${hit.snippet}\n`)
      if (hits.length === 0) io.note('一致するノートはありませんでした\n')
      if (loose === true) io.note('(打ったとおりの一致は無いので、綴りの近いものを出しています)\n')
      if (truncated) io.note('(件数が多いため打ち切りました。--limit で増やせます)\n')
    },
  },
  query: {
    usage: [['query [dql]', 'dataview のクエリを実行する (例: \'LIST FROM #仕事\'。省くと標準入力)']],
    async run({ rest }, io) {
      printResult(await api.query(need((await textOf(rest, io)).trim(), 'クエリ')), io)
    },
  },
  backlinks: {
    usage: [['backlinks <path>', 'そのノートへの [[リンク]] を探す']],
    async run({ rest: [path] }, io) {
      for (const link of await api.backlinks(need(path, 'パス'))) io.out(`${link.path}:${link.line}: ${link.snippet}\n`)
    },
  },
  links: {
    usage: [['links <path>', 'そのノートから出ている [[リンク]] (行・書いた名前・行き先。無ければ -)']],
    async run({ rest: [path] }, io) {
      for (const link of await api.links(need(path, 'パス'))) io.out(`${link.line}\t${link.target}\t${link.path ?? '-'}\n`)
    },
  },
  'broken-links': {
    usage: [['broken-links', '行き先の無い [[リンク]] を vault 全体から探す']],
    async run(_args, io) {
      for (const { from, line, target } of await api.brokenLinks()) io.out(`${from}:${line}: [[${target}]]\n`)
    },
  },
  tags: {
    usage: [['tags', 'タグと件数の一覧']],
    async run(_args, io) {
      for (const { tag, count } of await api.tags()) io.out(`#${tag}\t${count}\n`)
    },
  },
  tag: {
    usage: [['tag <名前>', 'そのタグが付いたノート (子タグも含む)']],
    async run({ rest: [tag] }, io) {
      for (const { path } of await api.taggedNotes(need(tag, 'タグ'))) io.out(`${path}\n`)
    },
  },
  embed: {
    usage: [['embed <ノート#見出し>', '![[…]] が指す中身を読む (--from ノート で、同じ名前のときの近い方を選ぶ)']],
    options: ['from'],
    async run(args, io) {
      const target = need(args.rest[0], '埋め込み先')
      const { path, excerpt, truncated, headingMissing } = await api.embed(target, args.value('from') ?? '')
      if (path === null) throw new FailedError(`見つかりません: ${target}`, 'not_found')
      if (headingMissing === true) throw new FailedError(`見出しが見つかりません: ${target}`, 'not_found')
      io.out(`${excerpt}\n`)
      if (truncated) io.note(`(長いため途中までです。全部は loamium cat ${path})\n`)
    },
  },
  props: {
    usage: [['props [path]', 'ノートのプロパティ (path を省くと、vault で使われているキーと件数)']],
    async run({ rest: [path] }, io) {
      if (path === undefined) for (const { key, type, count } of await api.propertyKeys()) io.out(`${key}\t${type}\t${count}\n`)
      else for (const { key, value } of await api.properties(path)) io.out(`${key}\t${show(value)}\n`)
    },
  },
  prop: {
    usage: [
      ['prop set <path> <key> <値>', `プロパティを設定する (--type ${TYPES.join('|')}。list・tags・multi-select はカンマ区切り)`],
      ['prop unset <path> <key>', 'プロパティを消す'],
      ['prop rename <path> <key> <新しいkey>', 'プロパティの名前を変える'],
      ['prop types', 'キーごとに決めてある種類と選択肢'],
      ['prop type <key> <種類>', 'キーの種類を決める (--options 未着手:gray,進行中:blue で選択肢。auto で決めた種類を消す)'],
    ],
    options: ['type', 'options'],
    async run(args, io) {
      const [action, target, name, value] = args.rest
      if (action === 'types') { printTypes(await api.propertyTypes(), io); return }
      if (action === 'type') {
        const key = need(target, 'プロパティの名前')
        const wanted = need(name, '種類')
        const options = args.value('options')
        printTypes(await api.savePropertyType({
          key, type: wanted === 'auto' ? null : typeOf(wanted), ...(options === undefined ? {} : { options: optionsOf(options) }),
        }), io)
        return
      }
      if (action !== 'set' && action !== 'unset' && action !== 'rename') throw new UsageError('prop set / unset / rename / types / type のどれかを指定してください')
      const path = need(target, 'パス')
      const key = need(name, 'プロパティの名前')
      if (action === 'unset') await api.editProperty(path, key, { remove: true })
      else if (action === 'rename') await api.editProperty(path, key, { renameTo: need(value, '新しい名前') })
      else {
        if (value === undefined) throw new UsageError('値を指定してください')
        const wanted = args.value('type')
        const type = wanted === undefined ? undefined : typeOf(wanted)
        await api.editProperty(path, key, { value, ...(type === undefined ? {} : { type }) })
      }
      io.out(`${action === 'unset' ? '消しました' : '変更しました'}: ${path}\n`)
    },
  },
  bookmarks: {
    usage: [['bookmarks', 'ブックマークしたノート']],
    async run(_args, io) {
      for (const { path, title } of await api.bookmarks()) io.out(`${path}\t${title}\n`)
    },
  },
  bookmark: {
    usage: [['bookmark <path> [--off]', 'ブックマークを付ける (--off で外す)']],
    flags: ['off'],
    async run(args, io) {
      const path = need(args.rest[0], 'パス')
      await api.setBookmark(path, !args.has('off'))
      io.out(`ブックマークを${args.has('off') ? '外しました' : '付けました'}: ${path}\n`)
    },
  },
  tasks: {
    usage: [['tasks [path]', 'タスクの一覧 (パス・行番号・状態)。行番号は 0 始まりで、task にそのまま渡せる']],
    async run({ rest: [path] }, io) {
      for (const task of await api.tasks(path)) io.out(taskRow(task.path, task))
    },
  },
  task: {
    usage: [
      ['task done <path> <行番号>', 'タスクを完了にする (undone で戻す)'],
      ['task set <path> <行番号> <key> <値>', '状態・優先度・期限などを変える (例: priority high)'],
      ['task unset <path> <行番号> <key>', '状態・優先度・期限などを消す'],
      ['task vocab', '状態と優先度に使える値'],
      ['task vocab <status|priority> <値[=名前]...>', '選択肢を、渡した並びに置き換える (--done 値,値 で完了とみなす状態。省くと今の名前と完了を引き継ぐ)'],
    ],
    options: ['done'],
    async run(args, io) {
      const [action, target, lineText, key, value] = args.rest
      if (action === 'vocab') {
        const now = await api.taskVocab()
        if (target === undefined) { printVocab(now, io); return }
        if (target !== 'status' && target !== 'priority') throw new UsageError('変えるものは status か priority です')
        need(lineText, '選択肢')
        printVocab(await api.saveTaskVocab({ [target]: vocabOf(args.rest.slice(2), now[target], args.value('done')) }), io)
        return
      }
      if (action !== 'done' && action !== 'undone' && action !== 'set' && action !== 'unset') {
        throw new UsageError('task done / undone / set / unset / vocab のどれかを指定してください')
      }
      const path = need(target, 'パス')
      const line = wholeNumber(need(lineText, '行番号 (`loamium tasks` で出ます) '), '行番号')
      const change = action === 'done' || action === 'undone' ? { checked: action === 'done' }
        : { key: need(key, '変えるもの (status / priority / due) '), value: action === 'unset' ? null : need(value, '値') }
      // どの行を変えたかを返す (番号の取り違えに気づけるように)
      const task = (await api.tasks(path)).find((item) => item.line === line)
      await api.patchTask(path, line, task?.raw, change)
      io.out(`変更しました: ${task?.text ?? `${path} ${line}`}\n`)
    },
  },
  'smart-folders': {
    usage: [['smart-folders', 'スマートフォルダの一覧 (id・名前・クエリかピン留めの先)']],
    async run(_args, io) { printFolders(await api.smartFolders(), io) },
  },
  'smart-folder': {
    usage: [
      ['smart-folder run <id>', 'スマートフォルダに当てはまるノート'],
      ['smart-folder save <名前> <dql>', '作る・書き換える (--id --icon --order)'],
      ['smart-folder pin <path>', 'ノートかフォルダをピン留めする (--name --id --icon --order)'],
      ['smart-folder order <id...>', '渡した順に先頭から並べる'],
      ['smart-folder rm <id>', '消す (ノートは消えない)'],
    ],
    options: ['id', 'icon', 'order', 'name'],
    async run(args, io) {
      const [action, target, query] = args.rest
      if (action === 'run') printResult(await api.runSmartFolder(need(target, 'id')), io)
      else if (action === 'order') printFolders(await api.orderSmartFolders([need(target, 'id'), ...args.rest.slice(2)]), io)
      else if (action === 'rm') {
        await api.removeSmartFolder(need(target, 'id'))
        io.out(`削除しました: ${target ?? ''}\n`)
      } else if (action === 'save' || action === 'pin') {
        const [id, icon, order, name] = [args.value('id'), args.value('icon'), args.value('order'), args.value('name')]
        const saved = await api.saveSmartFolder({
          ...(action === 'save'
            ? { name: need(target, '名前'), query: need(query, 'クエリ') }
            : { pin: need(target, 'パス'), ...(name === undefined ? {} : { name }) }),
          ...(id === undefined ? {} : { id }),
          ...(icon === undefined ? {} : { icon }),
          ...(order === undefined ? {} : { order: wholeNumber(order, '--order ') }),
        })
        io.out(`保存しました: ${saved.id}\n`)
      } else throw new UsageError('smart-folder run / save / pin / order / rm のどれかを指定してください')
    },
  },
}

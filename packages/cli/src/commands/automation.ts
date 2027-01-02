import { THEMES, type GeneralSettings } from '@loamium/features/general/contract'
import { api } from '../client'
import { FailedError, need, pairsOf, textOf, UsageError, type Command, type Io } from '../command'

interface Field { name: string; type: string; required: boolean; options?: string[] }

const fieldRow = ({ name, type, required, options }: Field): string =>
  `  ${name} (${[type, ...(required ? ['必須'] : []), ...(options === undefined ? [] : [options.join(' / ')])].join('、')})\n`

function printOptions({ options, truncated }: { options: string[]; truncated: boolean }, io: Io): void {
  for (const option of options) io.out(`${option}\n`)
  if (truncated) io.note('(件数が多いため打ち切りました)\n')
}

const MARKS = { done: 'ok', skipped: 'skip', failed: 'fail', waiting: 'wait' }

/** テンプレート・スマートコマンド・サーバーの様子 */
export const automationCommands: Record<string, Command> = {
  templates: {
    usage: [['templates', 'テンプレートと、埋める変数の一覧']],
    async run(_args, io) {
      for (const { name, description, target, vars } of await api.templates()) {
        io.out(`${name}${description === undefined ? '' : ` — ${description}`}\n  保存先: ${target ?? name}\n`)
        for (const item of vars) io.out(fieldRow(item))
      }
    },
  },
  'template-options': {
    usage: [['template-options <名前> <変数>', '動く選択肢 (optionsQuery) の候補 (--var 変数=値)']],
    options: ['var'],
    async run(args, io) {
      const [name, varName] = args.rest
      printOptions(await api.templateOptions(need(name, 'テンプレート'), need(varName, '変数の名前'), pairsOf(args, 'var')), io)
    },
  },
  commands: {
    usage: [['commands', 'スマートコマンドと、聞く値の一覧']],
    async run(_args, io) {
      for (const { id, name, description, params, problem } of await api.commands()) {
        io.out(`${id} — ${name}${description === undefined ? '' : `: ${description}`}\n`)
        if (problem !== undefined) io.out(`  ⚠ ${problem}\n`)
        for (const item of params) io.out(fieldRow(item))
      }
    },
  },
  command: {
    usage: [
      ['command run <id>', 'スマートコマンドを実行する (--param 名前=値 を必要なだけ)'],
      ['command options <id> <名前>', '動く選択肢 (optionsQuery) の候補 (--param 名前=値)'],
      ['command save <id> [YAML]', '定義を作る。省くと標準入力から読む (今あるものは --overwrite で書き換える)'],
      ['command rm <id>', '定義を消す'],
    ],
    options: ['param'],
    flags: ['overwrite'],
    async run(args, io) {
      const [action, id, param] = args.rest
      const params = pairsOf(args, 'param')
      if (action === 'options') {
        printOptions(await api.commandOptions(need(id, 'コマンドの id'), need(param, '聞く値の名前'), params), io)
        return
      }
      if (action === 'save') {
        const source = need((await textOf(args.rest.slice(2), io)).trim(), '定義 (YAML)')
        const saved = await api.saveCommand(need(id, 'コマンドの id'), `${source}\n`, args.has('overwrite'))
        io.out(`保存しました: ${saved.id}\n`)
        if (saved.problem !== undefined) io.note(`⚠ ${saved.problem}\n`)
        return
      }
      if (action === 'rm') {
        await api.removeCommand(need(id, 'コマンドの id'))
        io.out(`削除しました: ${id ?? ''}\n`)
        return
      }
      if (action !== 'run') throw new UsageError('command run / options / save / rm のどれかを指定してください')
      const { ok, results, open } = await api.runCommand(need(id, 'コマンドの id'), params)
      // 1 手順 1 行 (タブ区切り)
      for (const item of results) {
        io.out(`${[MARKS[item.status], item.kind, item.path ?? (item.status === 'done' ? '' : item.message ?? '')].join('\t').trimEnd()}\n`)
        // AI の返事。何行にもなるので、次の行から出す
        if (item.status === 'done' && item.message !== undefined) io.out(`${item.message}\n`)
      }
      if (open !== undefined) io.out(`open\t${open}\n`)
      if (!ok) throw new FailedError(results.find((item) => item.status === 'failed')?.message ?? '最後まで実行できませんでした', 'command_failed')
    },
  },
  settings: {
    usage: [
      ['settings', '全体の設定 (テーマと、新しいノートの置き場所)'],
      ['settings theme <system|light|dark>', '画面の明るさ。system は端末の設定に合わせる'],
      ['settings folder <path>', '「新規ノート」で最初に入るフォルダ。/ は一番上の階層、--last で決めずに最後に触ったフォルダ'],
    ],
    flags: ['last'],
    async run(args, io) {
      const [what, value] = args.rest
      const show = ({ theme, newNoteFolder: folder }: GeneralSettings): void => {
        io.out(`theme\t${theme}\nfolder\t${folder === null ? '(最後に触ったフォルダ)' : folder === '' ? '/' : folder}\n`)
      }
      if (what === undefined) { show(await api.settings()); return }
      if (what === 'theme') {
        const theme = THEMES.find((name) => name === value)
        if (theme === undefined) throw new UsageError(`テーマは ${THEMES.join(' / ')} のどれかです`)
        show(await api.saveSettings({ theme }))
        return
      }
      if (what !== 'folder') throw new UsageError('変えるものは theme か folder です')
      show(await api.saveSettings({ newNoteFolder: args.has('last') ? null : need(value, 'フォルダ') }))
    },
  },
  samples: {
    usage: [['samples', '同梱のサンプルと機能ガイドが、vault に入っているか']],
    async run(_args, io) {
      const { folder, index, total, missing } = await api.samples()
      io.out(`folder\t${folder === '' ? '/' : folder}\nindex\t${index ?? '(まだありません)'}\nfiles\t${total - missing}/${total}\n`)
    },
  },
  'init-samples': {
    usage: [['init-samples', 'サンプルと機能ガイドを入れる。今あるものには触らない (--force でガイドを同梱のものに戻す)']],
    flags: ['force'],
    async run(args, io) {
      const { seeded, skipped, index } = await api.seedSamples(args.has('force'))
      io.out(`${seeded} 個を入れました${skipped === 0 ? '' : ` (もうある ${skipped} 個はそのまま)`}\n目次: ${index}\n`)
    },
  },
  watch: {
    usage: [['watch', 'vault の変更を 1 行ずつ流す (Ctrl+C で終了)']],
    async run(_args, io) {
      for await (const { op, path } of api.events()) io.raw(io.json ? `${JSON.stringify({ op, path })}\n` : `${op} ${path}\n`)
      // 1 行ずつもう出したので、まとめては出さない
      return { json: undefined }
    },
  },
  health: {
    usage: [['health', 'サーバーが動いているかを確かめる']],
    async run(_args, io) {
      const { notes, mode, version } = await api.health()
      const limit = { full: '', 'append-only': '、追記のみ', 'read-only': '、読み取り専用' }[mode]
      io.out(`動いています (${version === '' ? '' : `${version}、`}ノート ${notes} 件${limit})\n`)
    },
  },
  tools: {
    usage: [['tools', 'エージェント操作ツールの一覧']],
    async run(_args, io) {
      for (const { name, capability, description } of await api.tools()) io.out(`  ${name.padEnd(14)} [${capability}] ${description}\n`)
    },
  },
  help: {
    usage: [['help [topic]', 'help 知識ベースを引く']],
    async run({ rest: [topic] }, io) {
      if (topic === undefined) {
        for (const name of await api.helpTopics()) io.out(`  ${name}\n`)
        return
      }
      const body = await api.help(topic)
      io.out(body)
      return { json: { topic, body } }
    },
  },
}

import { readFile, writeFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { EXPORT_FORMATS, exportName } from '@loamium/features/export/contract'
import { api, type TreeNode } from '../client'
import { need, pairsOf, textOf, UsageError, type Command } from '../command'

/** ノート・フォルダ・ジャーナル・添付 */
export const noteCommands: Record<string, Command> = {
  ls: {
    usage: [['ls', 'ノートのパス一覧']],
    aliases: ['list'],
    async run(_args, io) {
      for (const path of await api.listNotes()) io.out(`${path}\n`)
    },
  },
  tree: {
    usage: [['tree', 'フォルダ階層を表示する']],
    async run(_args, io) {
      const render = (nodes: TreeNode[], indent: string): void => {
        for (const node of nodes) {
          io.out(`${indent}${node.name}${node.type === 'folder' ? '/' : ''}\n`)
          if (node.children) render(node.children, `${indent}  `)
        }
      }
      render(await api.tree(), '')
    },
  },
  cat: {
    usage: [['cat <path>', 'ノートを読む']],
    aliases: ['read'],
    async run({ rest: [target] }, io) {
      const path = need(target, 'パス')
      const content = await api.readNote(path)
      io.out(content)
      return { json: { path, content } }
    },
  },
  write: {
    usage: [['write <path> [text]', 'ノートを書く (既存は上書き。text が無ければ標準入力)']],
    async run({ rest: [target, ...words] }, io) {
      const path = need(target, 'パス')
      const text = await textOf(words, io)
      // 本文の付け忘れで、今ある中身を空にしない (空にしたいなら "" と書く)
      if (text === '' && words.length === 0) throw new UsageError('書く内容を指定してください (空にするなら "")')
      await api.writeNote(path, text)
      io.out(`書き込みました: ${path}\n`)
    },
  },
  append: {
    usage: [['append <path> [text]', 'ノートに追記する (--section 見出し / --top。text が無ければ標準入力)']],
    options: ['section'],
    flags: ['top'],
    async run(args, io) {
      const [target, ...words] = args.rest
      const path = need(target, 'パス')
      const text = await textOf(words, io)
      if (text.trim() === '') throw new UsageError('追記する内容を指定してください')
      const section = args.value('section')
      await api.append(path, text, section !== undefined ? { section } : args.has('top') ? { at: 'top' } : {})
      io.out(`追記しました: ${path}\n`)
    },
  },
  patch: {
    usage: [['patch <path> <old> <new>', '1 か所だけ置き換える (無い・複数あると失敗)']],
    async run({ rest: [path, old, next] }, io) {
      if (next === undefined) throw new UsageError('パスと、置き換える前後の文字列を指定してください')
      await api.patch(need(path, 'パス'), need(old, '置き換える前の文字列'), next)
      io.out(`置き換えました: ${path ?? ''}\n`)
    },
  },
  new: {
    usage: [
      ['new <path> [text]', 'ノートを新規作成する (既存があれば失敗。text が無ければ標準入力)'],
      ['new --template <名前>', 'テンプレートから作る (--var 変数=値 を必要なだけ / --date YYYY-MM-DD)'],
    ],
    options: ['template', 'var', 'date'],
    async run(args, io) {
      const template = args.value('template')
      if (template !== undefined) {
        io.out(`作成しました: ${await api.instantiate(template, pairsOf(args, 'var'), args.value('date'))}\n`)
        return
      }
      const [target, ...words] = args.rest
      const path = need(target, 'パス')
      await api.createNote(path, await textOf(words, io))
      io.out(`作成しました: ${path}\n`)
    },
  },
  mv: {
    usage: [['mv <from> <to>', 'ノート/フォルダをリネーム・移動する ([[リンク]] も書き換える)']],
    aliases: ['rename'],
    async run({ rest: [from, to] }, io) {
      const { linksUpdated } = await api.move(need(from, '移動元'), need(to, '移動先'))
      io.out(`${from ?? ''} → ${to ?? ''}\n`)
      if (linksUpdated.length > 0) io.note(`(リンクを書き換えたノート: ${linksUpdated.length} 件)\n`)
    },
  },
  cp: {
    usage: [['cp <path> [to]', 'ノート/添付を複製する (to を省くと同じフォルダに「名前_2」。上書きはしない)']],
    async run({ rest: [target, to] }, io) {
      const { path } = await api.copy(need(target, 'パス'), to)
      io.out(`${path}\n`)
      return { json: { path } }
    },
  },
  rm: {
    usage: [['rm <path>', 'ノート/フォルダ/添付を削除する (フォルダは中身ごと)']],
    async run({ rest: [target] }, io) {
      const path = need(target, 'パス')
      // フォルダか添付かはサーバー側が判別する。CLI は入口を分けない
      await (path.endsWith('.md') ? api.removeNote(path) : api.removeFolder(path))
      io.out(`削除しました: ${path}\n`)
    },
  },
  mkdir: {
    usage: [['mkdir <path>', 'フォルダを作る']],
    async run({ rest: [target] }, io) {
      const path = need(target, 'パス')
      await api.createFolder(path)
      io.out(`作成しました: ${path}/\n`)
    },
  },
  journal: {
    usage: [['journal [date]', 'デイリージャーナルを表示する (無ければ作る。today / yesterday / +3d / YYYY-MM-DD)']],
    async run({ rest: [date] }, io) {
      const { content, path, created } = await api.journal(date)
      io.out(content)
      if (created) io.note(`(${path} を新規作成しました)\n`)
    },
  },
  'journal-append': {
    usage: [['journal-append [text]', 'ジャーナルに追記する (--date 日付 / --section 見出し。text が無ければ標準入力)']],
    options: ['date', 'section'],
    async run(args, io) {
      const text = await textOf(args.rest, io)
      if (text.trim() === '') throw new UsageError('追記する内容を指定してください')
      const { path } = await api.journalAppend(text, args.value('date'), args.value('section'))
      io.out(`追記しました: ${path}\n`)
    },
  },
  dir: {
    usage: [['dir [フォルダ] [--deep]', 'フォルダの中身 (フォルダは件数、ほかはバイト数と更新時刻。--deep で下の階層まで)']],
    flags: ['deep'],
    async run(args, io) {
      const { folders, files } = await api.browse(args.rest[0] ?? '', args.has('deep'))
      for (const folder of folders) io.out(`${folder.path}/\t${String(folder.files)} 件\n`)
      for (const { path, size, mtime } of files) io.out(`${path}\t${String(size)}\t${mtime}\n`)
    },
  },
  files: {
    usage: [['files', '添付ファイルの一覧 (パス・バイト数・更新時刻)']],
    async run(_args, io) {
      for (const { path, size, mtime } of await api.files()) io.out(`${path}\t${size}\t${mtime}\n`)
    },
  },
  file: {
    usage: [['file <path>', '添付ファイルの中身を標準出力へ出す (--out ファイル で保存)']],
    options: ['out'],
    async run(args, io) {
      const path = need(args.rest[0], 'パス')
      const out = args.value('out')
      if (out === undefined && io.json) throw new UsageError('file に --json を付けるときは、--out で保存先を指定してください')
      const bytes = await api.readFile(path)
      if (out === undefined) { io.raw(bytes); return }
      await writeFile(out, bytes)
      io.out(`保存しました: ${out}\n`)
      return { json: { path, out, size: bytes.byteLength } }
    },
  },
  export: {
    usage: [
      ['export <path> [--format html|pdf]', 'ノートを 1 つのファイルに書き出す (--out ファイル。省くと今のフォルダに、同じ名前で)'],
      ['export <path> --check', '書き出すと抜けるもの (見つからない画像など) を調べる'],
    ],
    options: ['format', 'out'],
    flags: ['check'],
    async run(args, io) {
      const path = need(args.rest[0], 'パス')
      const wanted = args.value('format') ?? (/\.pdf$/i.test(args.value('out') ?? '') ? 'pdf' : 'html')
      const format = EXPORT_FORMATS.find((item) => item === wanted)
      if (format === undefined) throw new UsageError(`--format は ${EXPORT_FORMATS.join(' か ')} です: ${wanted}`)
      const { pdf, missing, remote } = await api.checkExport(path)
      const lost = [
        ...missing.map((item) => `見つかりません: ${item}\n`),
        ...remote.map((item) => `ほかのサイトの画像 (PDF には入りません): ${item}\n`),
      ]
      if (args.has('check')) {
        io.out(`pdf\t${pdf ? '作れます' : '作れません (サーバーに Chrome がありません)'}\n${lost.join('')}`)
        return
      }
      const chosen = args.value('out')
      const out = chosen ?? exportName(path, format)
      const bytes = await api.exportNote(path, format)
      // 名前を書いていないのに、たまたまあった同じ名前のファイルを消さない
      await writeFile(out, bytes, { flag: chosen === undefined ? 'wx' : 'w' }).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new UsageError(`もうあるファイルです: ${out} (上書きするなら --out で指定してください)`)
        throw error
      })
      io.out(`書き出しました: ${out}\n`)
      for (const line of format === 'pdf' ? lost : lost.slice(0, missing.length)) io.note(line)
      return { json: { path, out, format, size: bytes.byteLength, missing, remote } }
    },
  },
  upload: {
    usage: [['upload <ファイル> [path]', '手元のファイルを添付する (path を省くと assets/ へ。同じ名前があれば連番)']],
    async run({ rest: [local, to] }, io) {
      const file = need(local, 'ファイル')
      const target = to === undefined ? basename(file) : to.endsWith('/') ? `${to}${basename(file)}` : to
      const { path } = await api.upload(target, new Uint8Array(await readFile(file)))
      io.out(`${path}\n`)
    },
  },
  fmt: {
    usage: [['fmt [--dry-run]', 'vault 全体を標準 Markdown へ正規化する']],
    flags: ['dry-run'],
    async run(args, io) {
      const dryRun = args.has('dry-run')
      const { scanned, changed } = await api.fmt(dryRun)
      for (const path of changed) io.out(`  ${dryRun ? 'M' : '正規化'} ${path}\n`)
      io.out(changed.length === 0 ? `${scanned} 件を確認。すべて正規形です。\n`
        : dryRun ? `\n${scanned} 件中 ${changed.length} 件が変更されます (--dry-run のため書き込んでいません)。\n`
          : `\n${scanned} 件中 ${changed.length} 件を正規化しました。\n`)
    },
  },
}

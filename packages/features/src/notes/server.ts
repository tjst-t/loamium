import { createHash } from 'node:crypto'
import { streamSSE } from 'hono/streaming'
import { VaultNotFoundError } from '@loamium/server/src/errors'
import { defineFeature } from '@loamium/server/src/feature'
import { asNote, noteTarget } from '@loamium/server/src/tool-notes'
import { VERSION } from '@loamium/server/src/version'
import { appendToNote, convertNoteLists, patchNote, positionOf } from './edit'

/** 中身から決まる版。読んだあとに変わったかを確かめるのに使う */
const revisionOf = (content: string): string => `"${createHash('sha256').update(content).digest('hex').slice(0, 32)}"`

/** 途中のプロキシに、黙っている接続を切らせない */
const KEEPALIVE_MS = 25_000

/** 読んだときから変わっていたので書かなかった */
class StaleNoteError extends Error {}

/**
 * ノートのブラウズと基本操作。
 * REST と CLI (`loamium tree` / `ls` / `cat` / `write` / `append` / `patch` / `new` / `mv` / `rm` / `mkdir`) が 1:1 で対応する。
 */
export const notesFeature = defineFeature({
  name: 'notes',
  inject: ['vault', 'noteIndex', 'sse'],

  routes: (app, ctx) => {
    app.get('/api/health', (c) =>
      c.json({ ok: true, version: VERSION, mode: ctx.vault.config.mode, notes: ctx.noteIndex.size, sseClients: ctx.sse.clientCount }))

    /** vault の変更の知らせ。画面が開いている間つなぎっぱなしにする */
    app.get('/api/events', (c) => {
      c.header('cache-control', 'no-cache, no-transform')
      c.header('x-accel-buffering', 'no')
      return streamSSE(c, async (stream) => {
        const send = (chunk: string): void => { stream.write(chunk).catch(() => { /* 切れただけ */ }) }
        const off = ctx.sse.subscribe(send)
        const timer = setInterval(() => { send(': keepalive\n\n') }, KEEPALIVE_MS)
        send(': connected\n\n')
        await new Promise<void>((resolve) => { stream.onAbort(resolve) })
        clearInterval(timer)
        off()
      })
    })

    app.get('/api/notes', (c) => c.json({ paths: ctx.noteIndex.paths() }))

    /** サイドバー用の階層。空フォルダも含む */
    app.get('/api/tree', async (c) => c.json({ tree: await ctx.vault.tree() }))

    // ⚠️ 動詞をパスの末尾に付けない (`/api/notes/foo.md/move`)。`:path{.+}` は貪欲で、
    //    登録順にかかわらず catch-all が先に食う (実測: 動詞付きノートが作られてしまった)。
    //    パスをボディに入れた独立エンドポイントにする。ノートでもフォルダでも同じ入口。
    app.post('/api/move', async (c) => {
      const { from, to } = await c.req.json<{ from?: string; to?: string }>()
      if (typeof from !== 'string' || from === '' || typeof to !== 'string' || to === '') {
        return c.json({ error: 'from_and_to_required' }, 400)
      }
      return c.json({ ok: true, ...(await ctx.vault.move(from, to)) })
    })

    /** ノートか添付を複製する。`to` を省くと同じフォルダに `名前_2` の形で作る */
    app.post('/api/copy', async (c) => {
      const { path, to } = await c.req.json<Record<string, unknown>>()
      if (typeof path !== 'string' || path === '' || (to !== undefined && (typeof to !== 'string' || to === ''))) {
        return c.json({ error: 'path_required' }, 400)
      }
      return c.json({ ok: true, path: await ctx.vault.copy(path, to) })
    })

    /** 全文を書き戻さずに足す (末尾・先頭・見出しの下) */
    app.post('/api/append', async (c) => {
      const { path, text, at, section } = await c.req.json<Record<string, unknown>>()
      if (typeof path !== 'string' || path === '' || typeof text !== 'string' || text.trim() === '') {
        return c.json({ error: 'path_and_text_required' }, 400)
      }
      return c.json({ ok: true, path: await appendToNote(ctx, path, text, positionOf(at, section)) })
    })

    /** 1 か所だけ置き換える。無い・複数あるときは 409 で何も変えない */
    app.post('/api/patch', async (c) => {
      const { path, old, new: next } = await c.req.json<Record<string, unknown>>()
      if (typeof path !== 'string' || path === '' || typeof old !== 'string' || old === '' || typeof next !== 'string') {
        return c.json({ error: 'path_old_and_new_required' }, 400)
      }
      return c.json({ ok: true, path: await patchNote(ctx, path, old, next) })
    })

    /** 新規作成。既存があれば 409 (上書きは POST) */
    app.put('/api/notes/:path{.+}', async (c) => {
      const body = c.req.header('content-length') === '0' ? '' : await c.req.text()
      return c.json({ ok: true, path: await ctx.vault.create(c.req.param('path'), body) })
    })

    app.delete('/api/notes/:path{.+}', async (c) =>
      c.json({ ok: true, path: await ctx.vault.remove(c.req.param('path')) }))

    app.get('/api/notes/:path{.+}', async (c) => {
      try {
        const path = c.req.param('path')
        const [content, mtime] = await Promise.all([ctx.vault.read(path), ctx.vault.mtime(path)])
        if (mtime !== undefined) c.header('last-modified', new Date(mtime).toUTCString())
        c.header('etag', revisionOf(content))
        c.header('cache-control', 'no-cache')
        return c.text(content)
      } catch (err: unknown) {
        // VaultPathError は onError が 400 にする。ここは純粋な not found のみ
        if (err instanceof Error && err.name === 'VaultPathError') throw err
        return c.json({ error: 'not_found' }, 404)
      }
    })

    app.post('/api/notes/:path{.+}', async (c) => {
      const path = c.req.param('path')
      const body = await c.req.text()
      // `If-Match` が付いていれば、読んだときから変わっていないときだけ書く (無ければ従来どおり上書き)。
      // 途中のプロキシが弱い ETag (`W/`) に変えることがあるので外して比べる
      const expected = c.req.header('if-match')?.replace(/^W\//, '')
      if (expected === undefined) {
        await ctx.vault.write(path, body)
        return c.json({ ok: true, path })
      }
      try {
        // 照合と書き込みの間に、ほかの書き込みを挟ませない
        await ctx.vault.update(path, (current) => {
          if (revisionOf(current) !== expected) throw new StaleNoteError()
          return body
        })
        return c.json({ ok: true, path })
      } catch (err: unknown) {
        if (!(err instanceof StaleNoteError || err instanceof VaultNotFoundError)) throw err
        return c.json({ error: 'stale', message: '読んだあとにファイルが変わっています' }, 412)
      }
    })

    app.post('/api/folders/:path{.+}', async (c) =>
      c.json({ ok: true, path: await ctx.vault.createFolder(c.req.param('path')) }))

    /** フォルダは中身ごと消える */
    app.delete('/api/folders/:path{.+}', async (c) =>
      c.json({ ok: true, path: await ctx.vault.remove(c.req.param('path')) }))
  },

  tools: [
    {
      name: 'list_notes',
      description: 'vault 内の Markdown ノートのパス一覧を返す。',
      capability: 'read',
      run: (ctx) => Promise.resolve({ paths: ctx.noteIndex.paths() }),
    },
    {
      name: 'list_tree',
      description: 'vault のフォルダ階層を返す。空フォルダも含む。',
      capability: 'read',
      run: async (ctx) => ({ tree: await ctx.vault.tree() }),
    },
    {
      name: 'read_note',
      description: 'ノートの本文を読む。パスは vault 相対。',
      capability: 'read',
      parameters: { path: { type: 'string', description: 'vault 相対パス', note: true, required: true } },
      run: async (ctx, args) => ({ content: await ctx.vault.read(String(args['path'])) }),
    },
    {
      name: 'write_note',
      description: '既存のノートの全文を書き換える。無ければ失敗する (作るなら note_create)。内容は保存前に標準 Markdown へ正規化される。',
      capability: 'note_edit',
      parameters: {
        path: { type: 'string', description: 'vault 相対パス', note: true, required: true },
        content: { type: 'string', description: 'Markdown 本文', required: true },
      },
      run: async (ctx, args) => {
        // 作るほうは別の権限 (`note_create`) なので、ここでは作らない
        await ctx.vault.update(String(args['path']), () => String(args['content']))
        return { ok: true }
      },
    },
    {
      name: 'note_append',
      description: '既存のノートに追記する。ほかの行には触らない。section を渡すとその見出しの節の末尾に足す (無ければ作る)。',
      capability: 'note_edit',
      parameters: {
        path: { type: 'string', description: 'vault 相対パス (.md)', note: true, required: true },
        text: { type: 'string', description: '追記する Markdown', required: true },
        section: { type: 'string', description: '見出しの文字。省略時はノート全体が対象' },
        at: { type: 'string', description: 'top (frontmatter の直後) か bottom。既定は bottom。section とは併用しない' },
      },
      run: async (ctx, args) => ({
        path: await appendToNote(ctx, String(args['path']), String(args['text']), positionOf(args['at'], args['section'])),
      }),
    },
    {
      name: 'note_patch',
      description: 'ノートの 1 か所だけを old から new に置き換える。old が無い・複数あるときは失敗し、何も変えない。',
      capability: 'note_edit',
      parameters: {
        path: { type: 'string', description: 'vault 相対パス (.md)', note: true, required: true },
        old: { type: 'string', description: '今ある文字列。1 か所に決まるよう前後も含める', required: true },
        new: { type: 'string', description: '置き換えたあとの文字列 (空なら消す)', required: true },
      },
      run: async (ctx, args) => ({
        path: await patchNote(ctx, String(args['path']), String(args['old'] ?? ''), String(args['new'] ?? '')),
      }),
    },
    {
      name: 'note_convert_list',
      description: 'リストを箇条書きか番号付きに変える。入れ子もチェックボックスも保つ。section を渡すとその見出しの節だけ。変えたリストの数 (lists) を返す。',
      capability: 'note_edit',
      parameters: {
        path: { type: 'string', description: 'vault 相対パス (.md)', note: true, required: true },
        to: { type: 'string', description: 'bullet (箇条書き) か ordered (番号付き)', required: true },
        section: { type: 'string', description: '見出しの文字。省略時はノート全体' },
      },
      run: async (ctx, args) => {
        const to = args['to']
        if (to !== 'bullet' && to !== 'ordered') throw new Error('to は bullet か ordered で指定してください')
        const section = args['section']
        return convertNoteLists(ctx, String(args['path']), to, typeof section === 'string' && section.trim() !== '' ? section : undefined)
      },
    },
    {
      name: 'note_create',
      description: 'ノートを新規作成する。すでに存在する場合は失敗する (直すなら note_patch / note_append)。',
      capability: 'note_create',
      parameters: {
        path: { type: 'string', description: 'vault 相対パス (.md)', required: true },
        content: { type: 'string', description: 'Markdown 本文。省略時は空' },
      },
      run: async (ctx, args) => ({
        path: await ctx.vault.create(asNote(String(args['path'])), String(args['content'] ?? '')),
      }),
    },
    {
      name: 'note_move',
      description: 'ノート・フォルダ・添付をリネーム・移動する。指しているリンクと埋め込みも書き換わる。',
      capability: 'note_edit',
      parameters: {
        from: { type: 'string', description: '現在の vault 相対パス', note: true, required: true },
        to: { type: 'string', description: '移動先の vault 相対パス', required: true },
      },
      run: (ctx, args) => ctx.vault.move(String(args['from']), noteTarget(String(args['from']), String(args['to']))),
    },
    {
      name: 'note_copy',
      description: 'ノートか添付を複製する。to を省くと同じフォルダに「名前_2」の形で作る。今あるものは上書きしない。作ったパスを返す。',
      capability: 'note_create',
      parameters: {
        path: { type: 'string', description: '元の vault 相対パス', note: true, required: true },
        to: { type: 'string', description: '作る先の vault 相対パス (拡張子も)' },
      },
      run: async (ctx, args) => ({
        path: await ctx.vault.copy(String(args['path']), typeof args['to'] === 'string' && args['to'] !== '' ? noteTarget(String(args['path']), args['to']) : undefined),
      }),
    },
    {
      name: 'note_delete',
      description: 'ノートまたはフォルダを削除する。フォルダは中身ごと消える。',
      capability: 'note_delete',
      parameters: { path: { type: 'string', description: 'vault 相対パス', note: true, required: true } },
      run: async (ctx, args) => ({ path: await ctx.vault.remove(String(args['path'])) }),
    },
    {
      name: 'folder_create',
      description: 'フォルダを作る。',
      capability: 'note_create',
      parameters: { path: { type: 'string', description: 'vault 相対パス', required: true } },
      run: async (ctx, args) => ({ path: await ctx.vault.createFolder(String(args['path'])) }),
    },
  ],

  help: [
    {
      name: 'notes',
      body: `# ノートのブラウズと基本操作

vault 内のノートは標準 Markdown ファイルです。パスは vault ルートからの相対パスで指定します。

- \`list_notes\` — ノートのパス一覧 (平坦)
- \`list_tree\` — フォルダ階層 (空フォルダも含む)
- \`read_note\` — 本文を読む
- \`write_note\` — 既存のノートの全文を書き換える (無ければ失敗する)
- \`note_append\` — 追記する (末尾・先頭・見出しの下)
- \`note_patch\` — 1 か所だけ置き換える
- \`note_copy\` — ノートか添付を複製する (上書きはしない)
- \`note_convert_list\` — リストを箇条書き ⇄ 番号付きに変える (節だけも可)
- \`note_create\` — 新規作成 (既存なら失敗する)
- \`note_move\` — リネーム / 移動 (ノート・フォルダ・添付のどれでも同じ)
- \`note_delete\` — 削除 (フォルダは中身ごと)
- \`folder_create\` — フォルダ作成

## 使い分け

**新しく作るのは \`note_create\` です。** 既存のノートがあれば失敗するので、壊すことはありません。

**既存のノートを直すときは、全文の \`write_note\` ではなく \`note_append\` か \`note_patch\` を使ってください。**
読んでから書き戻すまでの間に人が編集していると、全文の上書きはその編集を消します。

- \`note_append\` の \`section\` は見出しの文字です (\`Todo\` でも \`## Todo\` でもよい)。次の同じ深さの
  見出しの手前に足し、無ければ末尾に見出しごと作ります。同じ見出しが複数あれば最初のものです
- \`note_patch\` の \`old\` が見つからない・複数あるときは何も変えずに失敗します。\`read_note\` で
  今の中身を確かめ、前後の文字を足して 1 か所に決めてください

移動とリネームは同じ操作です (\`note_move\` の \`to\` にフォルダを含むパスを渡す)。

## 注意

- パスの \`.md\` を省いても、そのノートがあれば補います。違うフォルダのノートには読み替えません
- \`..\` を含むパスと、\`.\` で始まる名前 (\`.loamium\` など) は拒否されます
- \`system/\` は設定の置き場なので、ノートのツールでは変えられません
- 書き込んだ内容は保存前に**標準 Markdown へ正規化**されます。リストマーカーや
  テーブルの桁が揃うことがありますが、意味は変わりません
- 書き込んだ内容は、開いている画面に自動で反映されます。人が同じノートを編集中なら、画面側で
  どちらを残すか選んでもらうことになるので、編集中のノートの全文上書きは避けてください
- 書き込み・移動・削除は \`.loamium/audit.log\` に記録されます
- 移動すると、ほかのノートの本文にある \`[[リンク]]\` も新しい名前に書き換わります
`,
    },
  ],
})

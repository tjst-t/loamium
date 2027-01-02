import { isSearchSort, noteHasTag, normalizeVaultPath, rankHits, searchNotes, SEARCH_SORTS, sortHits, type SearchHit, type SearchSort } from '@loamium/shared'
import { InputError } from '@loamium/server/src/errors'
import { defineFeature } from '@loamium/server/src/feature'
import type { Context } from 'cordis'
import type { SearchResult } from './contract'

/** 1 回の検索で返す最大件数。UI のパレットが扱える量に抑える */
const DEFAULT_LIMIT = 50

export interface SearchOptions {
  query: string
  limit: number
  /** このフォルダ配下だけ (vault 相対) */
  folder?: string | undefined
  /** 全部のタグが付いたノートだけ。親タグは子タグにも一致する */
  tags: readonly string[]
  sort: SearchSort
}

function sortOf(value: unknown): SearchSort {
  if (value === undefined || value === '') return 'relevance'
  if (!isSearchSort(value)) throw new InputError('invalid_sort', `並び順は ${SEARCH_SORTS.join(' / ')} のどれかです: ${String(value)}`)
  return value
}

/**
 * vault 全体を走査して検索する。
 *
 * **本文をキャッシュせず、毎回ファイルから読む。** インデックスは使い捨てという原則を
 * 保てるうえ、外部エディタや git で書き換えられた直後でも結果がずれない。個人用 vault の
 * 規模では十分速い (大規模 vault 向けの索引化は別途)。
 *
 * 検索語が空でも、フォルダ・タグの絞り込みがあれば「その条件のノート一覧」を返す
 * (詳細検索ページはタグだけで絞ることがある)。
 */
async function runSearch(
  ctx: Context, options: SearchOptions,
): Promise<SearchResult> {
  const query = options.query.trim()
  const folder = options.folder === undefined || options.folder === ''
    ? null
    : `${normalizeVaultPath(options.folder)}/`
  const tags = options.tags.filter((tag) => tag.trim() !== '')
  if (query === '' && folder === null && tags.length === 0) return { hits: [], truncated: false, updated: {} }

  const paths = ctx.noteIndex.paths().filter((path) => folder === null || path.startsWith(folder))
  const notes = (await Promise.all(paths.map(async (path) => {
    try {
      const content = await ctx.vault.read(path)
      return tags.every((tag) => noteHasTag(content, tag)) ? [{ path, content }] : []
    } catch {
      // 走査中に消えたファイルで検索全体を落とさない
      return []
    }
  }))).flat()

  // 検索語が無いときは「条件に合うノート」をノート名のヒットとして 1 件ずつ返す
  const { hits, loose } = query === ''
    ? { hits: rankHits(notes.map(({ path }) => nameOnly(path))), loose: false }
    : searchNotes(notes, query)

  // 更新順は、切り詰める前に全部の日時が要る
  const all = options.sort === 'updated' ? await mtimesOf(ctx, hits) : new Map<string, string>()
  const shown = sortHits(hits, options.sort, all).slice(0, options.limit)
  const updated = options.sort === 'updated' ? all : await mtimesOf(ctx, shown)
  return {
    hits: shown,
    truncated: hits.length > options.limit,
    ...(loose ? { loose } : {}),
    updated: Object.fromEntries([...new Set(shown.map((hit) => hit.path))].flatMap((path) => {
      const at = updated.get(path)
      return at === undefined ? [] : [[path, at]]
    })),
  }
}

async function mtimesOf(ctx: Context, hits: readonly SearchHit[]): Promise<Map<string, string>> {
  const paths = [...new Set(hits.map((hit) => hit.path))]
  const found = await Promise.all(paths.map(async (path) => [path, await ctx.vault.mtime(path)] as const))
  return new Map(found.flatMap(([path, at]) => (at === undefined ? [] : [[path, at] as const])))
}

const nameOnly = (path: string): SearchHit => ({
  path, line: 0, snippet: path.slice(path.lastIndexOf('/') + 1), match: { start: 0, length: 0 }, kind: 'title',
})

/**
 * 全文検索。ノート名と本文を横断し、行番号つきで返す。
 * REST と CLI (`loamium search`) が 1:1 で対応する。
 */
export const searchFeature = defineFeature({
  name: 'search',
  inject: ['vault', 'noteIndex'],

  routes: (app, ctx) => {
    app.get('/api/search', async (c) => {
      const query = c.req.query('q') ?? ''
      const limit = Number(c.req.query('limit') ?? DEFAULT_LIMIT)
      const result = await runSearch(ctx, {
        query,
        limit: Number.isFinite(limit) && limit > 0 ? limit : DEFAULT_LIMIT,
        folder: c.req.query('folder'),
        tags: c.req.queries('tag') ?? [],
        sort: sortOf(c.req.query('sort')),
      })
      return c.json({ query, ...result })
    })
  },

  tools: [
    {
      name: 'search',
      description:
        'ノート名と本文を横断して全文検索する。行番号つきで返るので、そのまま read_note で開ける。'
        + '空白で区切ると、全部の語を含むノートを探す。結果に loose: true が付いたら、綴りが近いだけで打った語そのものは無い。',
      capability: 'read',
      parameters: {
        query: { type: 'string', description: '検索語。空白区切りで AND。大小文字・全角半角は区別しない。空でも folder / tag で絞れる' },
        folder: { type: 'string', description: 'このフォルダ配下だけに絞る (vault 相対)' },
        tag: { type: 'string', description: 'このタグが付いたノートだけに絞る。カンマで区切ると全部が付いたもの。親タグは子タグにも一致する' },
        sort: { type: 'string', description: '並び順。relevance (一致の強い順・既定) / updated (更新の新しい順) / name (ノート名順)' },
        limit: { type: 'number', description: `最大件数 (既定 ${DEFAULT_LIMIT})` },
      },
      run: async (ctx, args) => {
        const limit = Number(args['limit'] ?? DEFAULT_LIMIT)
        return runSearch(ctx, {
          query: String(args['query'] ?? ''),
          limit: Number.isFinite(limit) && limit > 0 ? limit : DEFAULT_LIMIT,
          folder: args['folder'] === undefined ? undefined : String(args['folder']),
          tags: String(args['tag'] ?? '').split(','),
          sort: sortOf(args['sort']),
        })
      },
    },
  ],

  help: [
    {
      name: 'search',
      body: `# 全文検索

\`search\` はノート名と本文の両方を対象に、**部分一致**で探します。

- 空白 (全角も可) で区切ると、**全部の語を含むノート**を探します。語がノート名と本文、別々の行に分かれていても見つかります
- 大小文字・全角半角・濁点の合成のゆれは区別しません
- 語が全部あるファイル名の一致 (\`kind: "title"\`) が本文の一致より上に来ます
- 続きで一致したもの → 全部の語がある行 (\`rank: 1\`) → 語の一部だけがある行 (\`rank: 2\`) の順に並びます
- 本文の一致は**行ごと**に返るので、\`line\` でその行を特定できます
- 1 件も無いときだけ、4 文字以上の語について綴りの近いものを探します。そのときは \`loose: true\` が付きます。**打った語そのものは vault にありません**

## 結果の読み方

\`\`\`json
{ "path": "projects/loamium.md", "line": 12, "snippet": "…監査ログに記録する…",
  "match": { "start": 1, "length": 4 }, "kind": "body" }
\`\`\`

語が離れているときは、2 つ目からの位置が \`also\` に入ります。
\`snippet\` は該当行を前後で切り詰めたものです。全文が要るときは \`read_note\` を使ってください。

## 注意

検索は**毎回ファイルを読み直します**。外部エディタや git で変更された直後でも
結果は最新です。ヒットが多いときは \`truncated: true\` が付きます。

## 絞り込み

\`folder\` (vault 相対パス) と \`tag\` で絞れます。\`query\` を空にして \`tag\` だけ渡すと、
そのタグが付いたノートの一覧になります (\`tags\` トピックも参照)。
\`tag\` は \`仕事,進行中\` のようにカンマで並べると、**全部が付いたノート**だけになります (REST では \`tag=\` を並べます)。

## 並び順

\`sort\` は \`relevance\` (一致の強い順・既定)・\`updated\` (更新の新しい順)・\`name\` (ノート名順)。
どれでも、1 つのノートの一致は続けて並びます。\`updated\` の欄に、返したノートの更新日時が入ります。
`,
    },
  ],
})

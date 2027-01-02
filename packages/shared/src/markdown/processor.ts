import { unified, type Processor } from 'unified'
import remarkParse from 'remark-parse'
import remarkStringify from 'remark-stringify'
import remarkGfm from 'remark-gfm'
import remarkFrontmatter from 'remark-frontmatter'
import remarkMath from 'remark-math'
import remarkCjkFriendly from 'remark-cjk-friendly'
import remarkCjkStrikethrough from 'remark-cjk-friendly-gfm-strikethrough'
import type { Parent, Root, RootContent, Text, Break, Emphasis, ListItem } from 'mdast'
import { gfmTaskListItemToMarkdown } from 'mdast-util-gfm-task-list-item'
import { defaultHandlers, type Handle, type Options as ToMarkdownOptions } from 'mdast-util-to-markdown'

const gfmListItem: Handle = gfmTaskListItemToMarkdown().handlers?.listItem ?? defaultHandlers.listItem

const isBackslash = (node: Break): boolean => (node.data as { backslash?: boolean } | undefined)?.backslash === true

/** 行末の `\` で書いた改行に印を付ける。mdast は 2 つの書き方を区別しない */
export function markBreaks(node: unknown, src: string): void {
  if (typeof node !== 'object' || node === null) return
  const { type, position, children } = node as Partial<Parent> & { type?: string }
  if (type === 'break' && position?.start.offset !== undefined && src.charAt(position.start.offset) === '\\') {
    Object.assign(node, { data: { backslash: true } })
  }
  for (const child of children ?? []) markBreaks(child, src)
}

/** 位置を除いた木の形 */
const shapeOf = (src: string): string =>
  JSON.stringify(processor.parse(src), (key, value: unknown) => (key === 'position' ? undefined : value))

/**
 * 対策 6: `R&D` を `R\&D`、`root@nas` を `root\@nas` にしない (task #78)。
 *
 * 既定は「文字参照 (`&copy;`) や自動リンクになりうる」記号を、前後 1 文字だけ見て逃がす。
 * 空白をまたいでそれらになることは無いので、**その語を外す前と後で読み比べ、同じに読めるときだけ** 外す。
 */
function dropNeedlessEscapes(word: string, before: string, after: string): string {
  const plain = word.replace(/(?<!\\)\\(?=[&@:])/g, '')
  if (plain === word) return word
  // 語が隣の太字などにくっついているときは、その記号や、その先のホスト名まで続けて読まれる場合も見ておく
  const head = before.trim()
  const next = after.trim() === '' || /^\s/.test(after) ? '' : after.charAt(0)
  const tails = next === '' ? [''] : [next, `${next}${next}.a.com;`]
  return tails.every((tail) => shapeOf(head + word + tail) === shapeOf(head + plain + tail)) ? plain : word
}

/** 文字にくっついていて、`_` では書けない斜体 (`これは*大事*です`) */
const midWord = new WeakSet<object>()

const isLetter = (char: string | undefined): boolean => char !== undefined && !/[\s\p{P}\p{S}]/u.test(char)

function findMidWord(node: Partial<Parent>): void {
  const children = node.children ?? []
  children.forEach((child, i) => {
    if (child.type === 'emphasis') {
      const prev = children[i - 1]
      const next = children[i + 1]
      const touches = (prev?.type === 'text' && isLetter([...prev.value].at(-1)))
        || (next?.type === 'text' && isLetter([...next.value][0]))
      if (touches) midWord.add(child)
      else midWord.delete(child)
    }
    findMidWord(child as Partial<Parent>)
  })
}

/**
 * 対策 7: 文字に続く斜体は `_` ではなく `*` で書く (task #96)。
 *
 * `_` は語の途中では斜体にならない決まりなので、serializer は隣の文字を `&#x3067;` のような番号に替えて守る。
 * 空白で区切らない日本語ではほとんどの斜体がこれに当たり、ファイルを読めなくしていた。
 */
const emphasis = Object.assign(
  ((node: Emphasis, parent, state, info) => defaultHandlers.emphasis(node, parent, state, info)) as Handle,
  {
    attention: (node: Emphasis) => ({
      construct: 'emphasis', markers: midWord.has(node) ? ['*', '_'] : ['_', '*'], sizes: [1], cjkFriendly: true,
    }),
    peek: (node: Emphasis): string => (midWord.has(node) ? '*' : '_'),
  },
)

/**
 * 太字・斜体・取り消し線を、日本語の文の中でも読み書きできるようにする (task #96)。
 *
 * CommonMark は `**「大事」**です` を太字と読まない。そのままだと画面に `**` が出て、保存で `\*\*` になり、
 * エディタで付けた太字は続きの文字が `&#x3067;` という番号で書かれる。markdown-cjk-friendly の決まりで読み書きする。
 * ⚠️ **shared とエディタの両方に入れる。** 片方だけだと、一方が書いた太字をもう一方が読めない。
 */
export const cjkEmphasis: [typeof remarkCjkFriendly, typeof remarkCjkStrikethrough] = [remarkCjkFriendly, remarkCjkStrikethrough]

/**
 * Loamium の Markdown プロセッサ。不変条件 2 (round-trip 差分ゼロ) の実装点。
 *
 * remark-stringify の既定は「正規化」寄りで、そのままだと 1 文字編集しただけで
 * ファイル全体が書き換わり git sync の diff が爆発する。**原文の書き方を保つ**方向へ倒す。
 * 以下の対策 1〜4 は実測した差分原因への対策 (2026-08-21 / コーパス: 機能ガイド 26 ファイル)。
 */
export const stringifyOptions: ToMarkdownOptions = {
  bullet: '-',
  listItemIndent: 'one',
  emphasis: '_',
  strong: '*',
  fence: '`',
  fences: true,
  rule: '-',
  ruleSpaces: false,
  tightDefinitions: true,
  resourceLink: false,
  setext: false,
  incrementListMarker: true,

  // 対策 1: ブロック間の空行数を原文どおりに保つ。
  // 既定は「常に 1 行空ける」なので、`---` の直後に見出しが続く書き方が崩れる。
  // parse 済みツリーは position を持つので、元の行間から空行数を復元する。
  // (エディタが組んだ position 無しのツリーでは undefined = 既定に委ねる)
  join: [
    (left: RootContent, right: RootContent): number | undefined => {
      const end = left.position?.end.line
      const start = right.position?.start.line
      if (end === undefined || start === undefined) return undefined
      return Math.max(0, start - end - 1)
    },
  ],

  handlers: {
    root: (node: Root, parent, state, info): string => {
      findMidWord(node)
      return defaultHandlers.root(node, parent, state, info)
    },
    emphasis,

    // 対策 2: `[` のエスケープだけを選択的に戻す。
    //
    // 既定は `[` を `\[` に逃がすため `[[WikiLink]]` と callout `> [!tip]` が壊れる。
    // ただし **エスケープを一律で切ってはいけない**: 表セル内の `\|` まで剥がれ、
    // 再パース時に列区切りと解釈されて表が破壊される (実測: Vault同期の使い方.md で
    // 2 列の表が 4 列に化けた)。
    // よって既定のエスケープを通したうえで、`\[` だけを選択的に復元する。
    text: (node: Text, parent, state, info): string => {
      const escaped = defaultHandlers.text(node, parent, state, info)
      // `<https://…>` の中はエスケープされない。そこにある `\\` は URL の一部なので触らない。
      if (state.stack.includes('autolink')) return escaped
      // `\[` `\#` `\==` だけを戻す。`\|` `\*` `\_` などの構造的エスケープには触れない。
      //
      // `\#` は **`#` の並びの後ろが空白でも行末でもないときだけ** 戻す。CommonMark の ATX 見出しは
      // `#` の並びの直後に空白 (または行末) が要るので、`#tag` は見出しにならず戻して安全。
      // 逆に `\# 見出し` `\## 見出し` と `\<行末>` を戻すと本物の見出しに化けるため、そこは触らない。
      // ⚠️ 並びの途中の `#` を「空白でない文字」と数えないこと (`\## 見出し` が化けた。task #72)。
      // これを怠ると Obsidian 互換のインラインタグ `#tag` が `\#tag` に化ける。
      //
      // `\=` は **`==` の対になっているときだけ** 戻す (task #13 のハイライト)。
      // 行頭の `=` は setext 見出しの下線に化けうるので remark が逃がすが、`==強調==` が
      // `\==強調==` になると Obsidian 側でハイライトとして読めない。
      // 単独の `=` (`\= 何か`) には触れない。
      return escaped
        .replace(/\\(?=\[)/g, '')
        // `\\` (文字としての `\`) の 2 つ目を記号のエスケープと読み違えない
        .replace(/(?<!\\)\\(#+)/g, (whole: string, marks: string, at: number, all: string) => {
          // 文の終わりなら、続く太字などの 1 文字目を見る
          const next = all.charAt(at + whole.length) || info.after.charAt(0)
          return next === '' || /\s/.test(next) ? whole : marks
        })
        .replace(/(?<!\\)\\(?==={1,}[^=\s])/g, '')
        .replace(/\S*\\[&@:]\S*/g, (word: string, at: number, all: string) =>
          dropNeedlessEscapes(word, at === 0 ? info.before : '', at + word.length === all.length ? info.after : ''))
    },

    // 対策 3: hard break を `\` ではなく行末 2 スペースで出す (原文の書き方)
    // `\` で書いてあったものは `\` のまま (読むときに markBreaks が印を付ける)
    // 表のセルに改行は書けないので空白にする (そのまま書くと行が割れる)
    break: (node: Break, _parent, state): string => {
      if (state.stack.includes('tableCell')) return ' '
      return isBackslash(node) ? '\\\n' : '  \n'
    },

    // 対策 5: 何も書いていないチェックボックスを `- [ ]` のまま残す。
    // 既定は後ろに文が無いと印を落とし、ただの `-` にしてしまう (エディタで作って保存すると消えた)。
    listItem: (node: ListItem, parent, state, info): string => {
      const [head, ...rest] = node.children
      const written = head?.type === 'paragraph' && head.children.length > 0
      if (typeof node.checked !== 'boolean' || written) return gfmListItem(node, parent, state, info)
      const box: Text = { type: 'text', value: node.checked ? '[x]' : '[ ]' }
      const others = head?.type === 'paragraph' ? rest : node.children
      const shown: ListItem = { ...node, checked: null, children: [{ type: 'paragraph', children: [box] }, ...others] }
      // 番号付きリストの番号は親の中の位置から決まるので、親の側でも差し替える
      const list = parent?.type === 'list'
        ? { ...parent, children: parent.children.map((item) => (item === node ? shown : item)) } : parent
      return gfmListItem(shown, list, state, info)
    },
  },
}

export function createProcessor(): Processor<Root, undefined, undefined, Root, string> {
  return unified()
    .use(remarkParse)
    .use(remarkFrontmatter, ['yaml'])
    // 対策 4: テーブルのセルを桁揃えしない (既定は最長セルに合わせて空白詰め)
    .use(remarkGfm, { singleTilde: false, tablePipeAlign: false, tableCellPadding: true })
    .use(cjkEmphasis[0])
    .use(cjkEmphasis[1], { singleTilde: false })
    .use(remarkMath)
    .use(remarkStringify, stringifyOptions) as unknown as Processor<
      Root, undefined, undefined, Root, string
    >
}

const processor = createProcessor()

export function parseMarkdown(src: string): Root {
  const tree = processor.parse(src)
  markBreaks(tree, src)
  return tree
}

export function serializeMarkdown(tree: Root): string {
  return processor.stringify(tree)
}

/** parse → serialize。不変条件 2 が成立するなら入力とバイト一致する。 */
export function roundTrip(src: string): string {
  return serializeMarkdown(parseMarkdown(src))
}

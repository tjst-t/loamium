import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { commonBase, mergedText, merge3, normalizeForSave } from '@loamium/shared'
import { InputError } from '@loamium/server/src/errors'
import type { SyncConflict, SyncPick, SyncSide } from './contract'

/**
 * 同期でぶつかったファイルを調べ、選んだとおりに片付ける (task #82 / ADR-0032)。
 *
 * ⚠️ **合流の途中の index だけを書き換え、ファイルには書かない。** 同期先から来たシンボリックリンクを
 * たどって、フォルダの外に書いてしまうことがない。
 */

/** 合流の途中の worktree で git を動かす。だめなら投げる */
export type Run = (args: readonly string[]) => Promise<string>

interface Blob { mode: string; oid: string }
interface Unmerged { path: string; base: Blob | null; mine: Blob | null; theirs: Blob | null }

/** 行ごとに合わせてよい形式。JSON などは、行で混ぜると壊れる */
const BY_LINE = /\.(md|ya?ml|txt|csv)$/i
/** これより大きいものは中身を見せず、丸ごと選んでもらう */
const MAX_TEXT = 1_000_000
const isFile = (blob: Blob | null): boolean => blob?.mode.startsWith('100') === true

async function unmerged(run: Run): Promise<Unmerged[]> {
  const files = new Map<string, Unmerged>()
  for (const line of (await run(['ls-files', '--unmerged', '-z'])).split('\0')) {
    const [, mode, oid, stage, path] = /^(\d+) ([0-9a-f]+) ([123])\t([\s\S]+)$/.exec(line) ?? []
    if (mode === undefined || oid === undefined || path === undefined) continue
    const file = files.get(path) ?? { path, base: null, mine: null, theirs: null }
    file[stage === '1' ? 'base' : stage === '2' ? 'mine' : 'theirs'] = { mode, oid }
    files.set(path, file)
  }
  return [...files.values()]
}

/** 見せられる文。大きすぎる・文字でないものは undefined */
async function side(run: Run, path: string, blob: Blob | null): Promise<SyncSide | null> {
  if (blob === null) return null
  if (!isFile(blob)) return { oid: blob.oid, size: 0 } // リンクやサブモジュール
  const size = Number(await run(['cat-file', '-s', blob.oid]))
  if (!BY_LINE.test(path) || size > MAX_TEXT) return { oid: blob.oid, size }
  const text = await run(['cat-file', 'blob', blob.oid])
  return /[\0\uFFFD]/.test(text) ? { oid: blob.oid, size } : { oid: blob.oid, size, text }
}

/** 両方が同じ名前のプロパティを足していると、行で合わせたときに 2 つ並んで読めなくなる */
function repeatsProperty(text: string): boolean {
  const block = /^---\r?\n([\s\S]*?)\n---/.exec(text)?.[1] ?? ''
  const keys = [...block.matchAll(/^([^\s#:-][^:\n]*):/gm)].map((match) => match[1])
  return new Set(keys).size < keys.length
}

/**
 * 行ごとに合わせるときの元の文。合わせられないものは undefined。
 * 両方で作ったノート (同じ日のジャーナルなど) には元が無いので、同じ行を元とみなす — どちらの行も消えない
 */
async function baseOf(run: Run, file: Unmerged, mine: SyncSide | null, theirs: SyncSide | null): Promise<string | undefined> {
  if (mine?.text === undefined || theirs?.text === undefined) return undefined
  const base = file.base === null
    ? (/\.md$/i.test(file.path) ? commonBase(mine.text, theirs.text) : undefined)
    : (await side(run, file.path, file.base))?.text
  if (base === undefined) return undefined
  const merged = mergedText(merge3(base, mine.text, theirs.text))
  return merged !== null && repeatsProperty(merged) ? undefined : base
}

async function put(run: Run, path: string, blob: Blob | null): Promise<void> {
  await run(['update-index', '--force-remove', '--', path])
  if (blob !== null) await run(['update-index', '--add', '--cacheinfo', `${blob.mode},${blob.oid},${path}`])
}

async function blobOf(run: Run, text: string, mode: string): Promise<Blob> {
  const dir = await mkdtemp(join(tmpdir(), 'loamium-merge-'))
  try {
    await writeFile(join(dir, 'text'), text, { mode: 0o600 })
    return { mode, oid: (await run(['hash-object', '-w', '--no-filters', '--', join(dir, 'text')])).trim() }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** `図.png` → `図 (同期先).png`。もうあれば番号を付ける */
async function freeName(run: Run, path: string): Promise<string> {
  const [, stem = path, extension = ''] = /^(.*[^/])(\.[^./]+)$/.exec(path) ?? []
  for (let n = 1; ; n += 1) {
    const name = `${stem} (同期先${n === 1 ? '' : ` ${String(n)}`})${extension}`
    if (await run(['ls-files', '--', `:(literal)${name}`]) === '') return name
  }
}

async function apply(run: Run, file: Unmerged, pick: SyncPick): Promise<void> {
  const { path, mine, theirs } = file
  if (pick.text !== undefined) {
    const text = /\.md$/i.test(path) ? normalizeForSave(pick.text) : pick.text
    await put(run, path, await blobOf(run, text, (mine ?? theirs)?.mode ?? '100644'))
  } else if (pick.take === 'both' && mine !== null && theirs !== null) {
    await put(run, path, mine)
    await put(run, await freeName(run, path), theirs)
  } else {
    await put(run, path, pick.take === 'both' ? mine ?? theirs : pick.take === 'mine' ? mine : theirs)
  }
}

/**
 * 合わせられるものは合わせ、選んであるものはそのとおりにする。**まだ決まっていないものを返す。**
 * 選んだときと中身が違うものは、選んでいないのと同じ (見ていない変更を捨てない)。
 */
export async function settle(run: Run, picks: readonly SyncPick[]): Promise<{ found: number; left: SyncConflict[] }> {
  const files = await unmerged(run)
  const left: SyncConflict[] = []
  for (const file of files) {
    const { path } = file
    // 両方で別の名前に変えたとき、元の名前のものはもうどちらにも無い
    if (file.mine === null && file.theirs === null) { await put(run, path, null); continue }
    const pick = picks.find((item) => item.path === path && item.mine === (file.mine?.oid ?? null) && item.theirs === (file.theirs?.oid ?? null))
    if (pick !== undefined) { await apply(run, file, pick); continue }
    const [mine, theirs] = [await side(run, path, file.mine), await side(run, path, file.theirs)]
    const base = await baseOf(run, file, mine, theirs)
    const merged = base === undefined ? null : mergedText(merge3(base, mine?.text ?? '', theirs?.text ?? ''))
    if (merged !== null) await put(run, path, await blobOf(run, merged, file.mine?.mode ?? '100644'))
    else left.push({ path, mine, theirs, ...(base === undefined ? {} : { base }) })
  }
  return { found: files.length, left }
}

/**
 * 別々に作られた `theirs` のうち、手元と**大文字小文字や文字の組み立て (NFC / NFD) だけが違う名前**を、
 * 手元の名前にそろえた記録を作る。そのままだと、Windows や Mac では片方がもう片方を黙って上書きする。
 * 中身が違えば、同じ名前のファイルとしてぶつかるので、どちらも消えない。
 */
export async function respell(run: Run, theirs: string): Promise<string> {
  const entries = async (at: string): Promise<(Blob & { path: string })[]> => (await run(['ls-tree', '-r', '-z', at])).split('\0').flatMap((line) => {
    const [, mode, oid, path] = /^(\d+) \w+ ([0-9a-f]+)\t([\s\S]+)$/.exec(line) ?? []
    return mode === undefined || oid === undefined || path === undefined ? [] : [{ mode, oid, path }]
  })
  const key = (path: string): string => path.normalize('NFC').toLowerCase()
  const [mine, others] = [await entries('HEAD'), await entries(theirs)]
  const names = new Map(mine.map(({ path }) => [key(path), path]))
  const exact = new Set(mine.map(({ path }) => path))
  const taken = new Set(others.map(({ path }) => path))
  const moves = others.flatMap((file) => {
    const to = names.get(key(file.path))
    if (to === undefined || exact.has(file.path) || taken.has(to)) return []
    taken.add(to)
    return [{ file, to }]
  })
  if (moves.length === 0) return theirs
  await run(['read-tree', theirs])
  for (const { file, to } of moves) {
    await put(run, file.path, null)
    await put(run, to, file)
  }
  const tree = (await run(['write-tree'])).trim()
  const commit = (await run(['commit-tree', '-p', theirs, '-m', 'sync: 名前の書き方をそろえる', tree])).trim()
  await run(['reset', '--quiet', '--hard', 'HEAD'])
  return commit
}

/** 受け取った選び方を確かめる */
export function picksOf(raw: unknown): SyncPick[] {
  const files = typeof raw === 'object' && raw !== null ? (raw as { files?: unknown }).files : undefined
  const isOid = (value: unknown): boolean => value === null || typeof value === 'string'
  const isPick = (item: unknown): item is SyncPick => {
    if (typeof item !== 'object' || item === null) return false
    const { path, mine, theirs, text, take } = item as Record<string, unknown>
    if (typeof path !== 'string' || !isOid(mine) || !isOid(theirs)) return false
    return text === undefined ? take === 'mine' || take === 'theirs' || take === 'both' : typeof text === 'string' && take === undefined
  }
  if (!Array.isArray(files) || !files.every(isPick)) {
    throw new InputError('invalid_picks', 'files に、ぶつかったファイルごとの path・mine・theirs と、take (mine / theirs / both) か text を書いてください')
  }
  return files
}

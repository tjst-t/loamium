/** @vitest-environment node */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from 'cordis'
import { parse } from 'yaml'
import { createApp } from '@loamium/server/src/app'
import { findCommand, run } from '../run'

/**
 * `skill/SKILL.md` は Claude Code がそのまま真似るので、**載せた例を全部、上から順に動かす**。
 * コマンドの名前や引数を変えて Skill を直し忘れると、ここで落ちる。
 */
const skill = await readFile(join(import.meta.dirname, '../../../../skill/SKILL.md'), 'utf8')
const [, head = '', body = ''] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(skill) ?? []

interface Example { args: string[]; stdin: string }

/** シェルの読み方のうち、例で使うもの: '…'・"…"・空白区切り・`<<'EOF'` */
function wordsOf(line: string): string[] {
  return [...line.matchAll(/(?:'[^']*'|"[^"]*"|[^\s'"])+/g)]
    .map(([word]) => word.replace(/'([^']*)'|"([^"]*)"/g, (_, single?: string, double?: string) => single ?? double ?? ''))
}

function examplesOf(markdown: string): Example[] {
  const found: Example[] = []
  let fenced = false
  const lines = markdown.split('\n')
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? ''
    if (line.startsWith('```')) { fenced = !fenced; continue }
    if (!fenced) {
      for (const [, code = ''] of line.matchAll(/`(loamium [^`]+)`/g)) found.push({ args: wordsOf(code).slice(1), stdin: '' })
      continue
    }
    if (!line.startsWith('loamium ')) continue
    const heredoc = line.endsWith(" <<'EOF'")
    const end = heredoc ? lines.indexOf('EOF', i) : i
    found.push({
      args: wordsOf(heredoc ? line.slice(0, -" <<'EOF'".length) : line).slice(1),
      stdin: heredoc ? `${lines.slice(i + 1, end).join('\n')}\n` : '',
    })
    i = end
  }
  return found
}
const examples = examplesOf(body)

let root: string
let ctx: Context
const note = (path: string): Promise<string> => readFile(join(root, path), 'utf8')

async function cli({ args, stdin }: Example): Promise<{ code: number; out: string; err: string }> {
  const result = { code: 0, out: '', err: '' }
  // 手元のファイルの例 (./図.png) は、試験用のフォルダのものに読み替える
  result.code = await run(args.map((arg) => (arg.startsWith('./') ? join(root, 'local', arg) : arg)), {
    stdout: (data) => { result.out += String(data) },
    stderr: (text) => { result.err += text },
    stdin: () => Promise.resolve(stdin),
  })
  return result
}

const online = (): void => {
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => ctx.http.fetch(new Request(url, init)))
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'loamium-skill-'))
  for (const dir of ['プロジェクト', 'local']) await mkdir(join(root, dir), { recursive: true })
  await writeFile(join(root, 'プロジェクト/hydra.md'), '---\nstatus: 進行中\n---\n\n# Hydra\n\n#仕事 監査ログの設計。着手は 8 月\n')
  await writeFile(join(root, '買い物.md'), '# 買い物\n\n- [ ] 牛乳\n- [ ] 卵\n\n[[hydra]]\n')
  await writeFile(join(root, 'local/図.png'), 'png')
  ctx = await createApp({ vaultRoot: root, port: 0, hostname: '127.0.0.1', logLevel: 0 })
  online()
})
afterEach(online)
afterAll(async () => {
  vi.unstubAllGlobals()
  await ctx.fiber.dispose()
  await rm(root, { recursive: true, force: true })
})

describe('skill/SKILL.md', () => {
  it('Claude Code が読める形で、いつ使うかが書いてある', () => {
    const meta = parse(head) as { name: string; description: string }
    expect(meta.name).toBe('loamium')
    expect(meta.description).toMatch(/ジャーナル.*探して/)
    expect(meta.description.length).toBeLessThanOrEqual(1024)
  })

  it('載せた例が、上から順に全部動く', async () => {
    expect(examples.length).toBeGreaterThan(25)
    const failed: string[] = []
    for (const example of examples) {
      const { code, err } = await cli(example)
      if (code !== 0) failed.push(`${example.args.join(' ')} → ${code} ${err}`)
    }
    expect(failed).toEqual([])
    // 動いただけでなく、書いてあるとおりの結果になっている
    const today = (await cli({ args: ['journal'], stdin: '' })).out
    expect(today).toContain('- リリースは金曜に延期')
    expect(today).toMatch(/## 作業ログ\n\n- CLI の実装を終えた\n {2}- テストは `npx vitest run` で全部通った\n- 残り: エラーの文を直す/)
    const hydra = await note('プロジェクト/hydra-v2.md')
    for (const text of ['status: 完了', '着手は 9 月', '## 進捗']) expect(hydra).toContain(text)
    const shopping = await note('買い物.md')
    for (const text of ['- [x] 牛乳', '- [ ] 卵 [due:: 2026-08-01]', '[[hydra-v2]]', '![[assets/図.png]]']) expect(shopping).toContain(text)
  })

  it('文の中で名前だけ出したコマンドも、全部ある', () => {
    const notCommands = ['loamium', 'and', 'or', 'contains', 'usage', 'unreachable', 'conflict', 'today', 'yesterday', 'forbidden']
    const names = [...body.matchAll(/`([a-z][a-z-]*)`/g)].map(([, name = '']) => name).filter((name) => !notCommands.includes(name))
    expect(names).toContain('journal-append')
    expect(names.filter((name) => findCommand(name) === undefined)).toEqual([])
  })

  it('エラーの表は、実際に出るものと合っている', async () => {
    const causes: Record<string, string[]> = {
      unreachable: ['ls'],
      not_found: ['task', 'done', '買い物.md', '99'],
      conflict: ['patch', '買い物.md', '無い文', 'x'],
      invalid_path: ['cat', '../秘密.md'],
      invalid_date: ['journal', '2026-99-99'],
      invalid_query: ['query', 'LIST WHERE a = 1 OR b = 2'],
      forbidden: ['rm', '買い物.md'],
      usage: ['cat'],
    }
    const listed = [...body.matchAll(/^\| `([a-z_]+)` \|/gm)].map(([, code = '']) => code)
    expect(listed).toEqual(Object.keys(causes))
    for (const [code, args] of Object.entries(causes)) {
      if (code === 'unreachable') vi.stubGlobal('fetch', () => Promise.reject(new TypeError('fetch failed')))
      ctx.vault.config.mode = code === 'forbidden' ? 'read-only' : 'full'
      const { err } = await cli({ args: [...args, '--json'], stdin: '' })
      expect(JSON.parse(err)).toMatchObject({ error: code })
      online()
    }
  })
})

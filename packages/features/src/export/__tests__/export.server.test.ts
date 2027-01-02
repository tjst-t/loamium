import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from 'cordis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '@loamium/server/src/app'
import { EXPORT_ASSETS } from '@loamium/server/src/export-assets'
import { exportHtml } from '../html'
import { findChrome } from '../pdf'

let root: string
let ctx: Context
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'loamium-export-test-'))
  ctx = await createApp({ vaultRoot: root, port: 0, hostname: '127.0.0.1', logLevel: 0 })
  await ctx.vault.writeBytes('assets/図.png', PNG)
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await ctx.fiber.dispose()
  await rm(root, { recursive: true, force: true })
})

const get = (query: string): Promise<Response> => Promise.resolve(ctx.http.fetch(new Request(`http://x/api/export${query}`)))
/** 本文だけ (見た目の定義は見ない) */
async function bodyOf(markdown: string, options?: { offline: boolean }): Promise<string> {
  await ctx.vault.write('試し.md', markdown)
  const { html } = await exportHtml(ctx, '試し.md', options)
  // 図を描くものの中にも `</body>` という文字がある
  return (html.slice(html.indexOf('<body>') + 7).split(/<script>|<\/body>/)[0] ?? '').trim()
}

describe('HTML の中身', () => {
  it('見出し・飾り・タグ・フィールド・段落内の改行', async () => {
    expect(await bodyOf('# 題\n\n**太字** ==目立つ== #仕事\n次の行\n')).toBe(
      '<h1 id="h-題">題</h1>\n<p><strong>太字</strong> <mark>目立つ</mark> <span class="tag">#仕事</span><br>次の行</p>')
    expect(await bodyOf('- [x] 済み [status:: done] [due:: 2026-01-02]\n')).toMatch(
      /<li class="task is-done"><input type="checkbox" disabled checked><p>済み <span class="field">[^<]+<\/span> <span class="field">期限 2026-01-02<\/span><\/p><\/li>/)
  })

  it('ノートに書いた HTML とスクリプトは、文字として出る', async () => {
    const out = await bodyOf('<script>alert(1)</script>\n\na <img src=x onerror=alert(1)> b\n\n[押す](javascript:alert(1)) `<b>`\n\n```html\n</code><script>\n```\n\n$<script>$\n')
    expect(out).not.toMatch(/<script|<img|href="javascript/)
    expect(out).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    await ctx.vault.write('題.md', '---\ntitle: "</title><script>x"\n---\n\na\n')
    expect((await exportHtml(ctx, '題.md')).html).toContain('<title>&lt;/title&gt;&lt;script&gt;x</title>')
  })

  it('callout は題と中身に分け、畳んであっても開いて出す', async () => {
    expect(await bodyOf('> [!warning]- 注意 **大事**\n> 中身\n>\n> 続き\n')).toBe(
      '<div class="callout callout-warning"><div class="callout-title">注意 <strong>大事</strong></div><p>中身</p><p>続き</p></div>')
    expect(await bodyOf('> [!note]\n> 中身\n')).toBe('<div class="callout callout-note"><div class="callout-title">メモ</div><p>中身</p></div>')
    expect(await bodyOf('> ただの引用\n')).toBe('<blockquote><p>ただの引用</p></blockquote>')
  })

  it('画像は中に入れる。幅の指定も残す', async () => {
    const data = `data:image/png;base64,${PNG.toString('base64')}`
    expect(await bodyOf('![[図.png|120]]\n\n![絵](assets/図.png)\n')).toBe(
      `<p><img src="${data}" alt="図.png" width="120"></p>\n<p><img src="${data}" alt="絵"></p>`)
  })

  it('コードに色を付け、数式を組み、要るときだけ部品を入れる', async () => {
    expect(await bodyOf('```js\nconst a = 1\n```\n')).toContain('<span class="tok-keyword">const</span>')
    expect((await exportHtml(ctx, '試し.md')).html.length).toBeLessThan(20_000)
    expect(await bodyOf('$x^2$\n\n$$\n\\frac{1}{2}\n$$\n')).toMatch(/<p><span class="katex">[\s\S]*<div class="math"><span class="katex-display">/)
    expect((await exportHtml(ctx, '試し.md')).html).toContain('@font-face')
    expect(await bodyOf('$\\こわれ{$\n')).toContain('class="lost"')
    expect(await bodyOf('```mermaid\ngraph TD; A-->B\n```\n')).toBe('<div class="diagram">graph TD; A--&gt;B</div>')
    expect((await exportHtml(ctx, '試し.md')).html.includes(EXPORT_ASSETS.mermaidJs)).toBe(true)
  })

  it('埋め込みは切り詰めずに出し、一周したら止める', async () => {
    await ctx.vault.write('長い.md', `# 長い\n\n${'あ'.repeat(3000)}\n\n## 節\n\n節の中\n`)
    expect(await bodyOf('![[長い]]\n')).toContain('あ'.repeat(3000))
    const part = await bodyOf('![[長い#節]]\n')
    expect(part).toContain('長い › 節')
    expect(part).toContain('<p>節の中</p>')
    expect(part).not.toContain('あああ')
    expect(await bodyOf('![[試し]]\n')).toContain('一周しています')
  })

  it('クエリは結果を出す', async () => {
    await ctx.vault.write('本/甲.md', '---\nrating: 5\n---\n\n- [ ] 読む [[乙]]\n  - [x] 買う\n')
    expect(await bodyOf('```dataview\nTABLE rating FROM "本"\n```\n')).toContain('<td><span class="note-link">甲</span></td><td>5</td>')
    const tasks = await bodyOf('```dataview\nTASK FROM "本"\n```\n')
    expect(tasks.match(/買う/g)).toHaveLength(1)
    expect(tasks).toContain('<span class="note-link">乙</span>')
    expect(await bodyOf('```dataview\nHOGE\n```\n')).toContain('クエリを読めません')
  })

  it('ほかのノートへのリンクは文字に、外と自分の中へのリンクは生きたまま', async () => {
    expect(await bodyOf('[[どこか|名前]] [外](https://example.com/?a=1&b=2) [[試し#題 1]]\n')).toBe(
      `<p><span class="note-link">名前</span> <a href="https://example.com/?a=1&amp;b=2">外</a> <a href="#${encodeURIComponent('h-題 1')}">試し#題 1</a></p>`)
  })

  it('脚注は最後にまとめる', async () => {
    expect(await bodyOf('本文[^1]\n\n[^1]: 注\n\n続き\n')).toBe('<p>本文<sup>1</sup></p>\n<p>続き</p>\n<div class="footnotes"><div><sup>1</sup> <p>注</p></div></div>')
  })

  it('PDF に使うものは、外の画像を取りに行かない', async () => {
    const source = '![絵](http://192.168.0.1/a.png)\n'
    expect(await bodyOf(source)).toContain('<img src="http://192.168.0.1/a.png"')
    expect(await bodyOf(source, { offline: true })).toBe('<p><a href="http://192.168.0.1/a.png">絵</a></p>')
    expect((await exportHtml(ctx, '試し.md', { offline: true })).html).toContain('img-src data:;')
  })
})

describe('REST', () => {
  it('HTML は添付として返し、ノートは変えない', async () => {
    await ctx.vault.write('箱/メモ.md', '# メモ\n')
    const before = await ctx.vault.read('箱/メモ.md')
    const res = await get(`?path=${encodeURIComponent('箱/メモ.md')}&format=html`)
    expect(res.headers.get('content-disposition')).toBe(`attachment; filename*=UTF-8''${encodeURIComponent('メモ.html')}`)
    expect(await res.text()).toMatch(/^<!DOCTYPE html>/)
    expect(await ctx.vault.read('箱/メモ.md')).toBe(before)
  })

  it('抜けるものを先に調べられる', async () => {
    await ctx.vault.write('a.md', '![[無い.png]] ![[無いノート#節]] ![x](https://example.com/a.png)\n')
    expect(await (await get('/check?path=a.md')).json()).toMatchObject({ missing: ['無い.png', '無いノート#節'], remote: ['https://example.com/a.png'] })
  })

  it.each([['', 400], ['?path=assets/a.png', 400], ['?path=none.md', 404], ['?path=../x.md', 400], ['?path=a.md&format=docx', 400]])('断る: %s', async (query, status) => {
    await ctx.vault.write('a.md', 'a\n')
    expect((await get(query)).status).toBe(status)
  })

  it('見せない場所のノートは、エージェントには埋め込みの中身も抜けたものも教えない', async () => {
    await ctx.vault.write('秘/計画.md', '![[裏の図.png]]\n')
    await ctx.vault.write('表.md', '![[計画]]\n')
    expect(await ctx.tools.invoke('check_export', { path: '表.md' }, ['read'])).toMatchObject({ missing: ['裏の図.png'] })
    await ctx.vault.writeBytes('.loamium/agent-privacy.json', Buffer.from(JSON.stringify({ deny: ['秘'] }))).catch(async () => {
      await writeFile(join(root, '.loamium/agent-privacy.json'), JSON.stringify({ deny: ['秘'] }))
    })
    expect(await ctx.tools.invoke('check_export', { path: '表.md' }, ['read'])).toMatchObject({ missing: ['計画'] })
  })
})

describe('PDF', () => {
  it('ブラウザが無ければ、代わりのやり方を伝える', async () => {
    vi.stubEnv('LOAMIUM_CHROME', '')
    await ctx.vault.write('a.md', 'a\n')
    expect(await (await get('/check?path=a.md')).json()).toMatchObject({ pdf: false })
    const res = await get('?path=a.md&format=pdf')
    expect([res.status, await res.json()]).toMatchObject([400, { error: 'pdf_unavailable', message: expect.stringContaining('印刷') as string }])
  })

  it('失敗したら理由を返し、途中のファイルを残さない', async () => {
    const fake = join(root, 'fake-chrome')
    await writeFile(fake, '#!/bin/sh\necho "起きられません" >&2\nexit 1\n')
    await chmod(fake, 0o755)
    vi.stubEnv('LOAMIUM_CHROME', fake)
    vi.stubEnv('TMPDIR', root)
    await ctx.vault.write('a.md', 'a\n')
    const res = await get('?path=a.md&format=pdf')
    expect([res.status, await res.json()]).toMatchObject([400, { error: 'pdf_failed', message: expect.stringContaining('起きられません') as string }])
    expect((await readdir(root)).filter((name) => name.startsWith('loamium-export-'))).toEqual([])
  })

  it.skipIf(findChrome() === null)('入っている Chrome で PDF にする', { timeout: 60_000 }, async () => {
    await ctx.vault.write('a.md', '# 題\n\n本文\n\n```mermaid\ngraph TD; A-->B\n```\n')
    const res = await get('?path=a.md&format=pdf')
    expect(res.headers.get('content-type')).toBe('application/pdf')
    expect(Buffer.from(await res.arrayBuffer()).subarray(0, 5).toString()).toBe('%PDF-')
  })
})

it('同梱の部品は、外のファイルを指さず、script の中で切れない', async () => {
  expect(/url\((?!data:)/.test(EXPORT_ASSETS.katexCss)).toBe(false)
  expect(/<\/script/i.test(EXPORT_ASSETS.mermaidJs)).toBe(false)
  expect(await readFile(join(import.meta.dirname, '../theme.ts'), 'utf8')).not.toContain('url(')
})

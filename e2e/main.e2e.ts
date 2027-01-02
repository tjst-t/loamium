import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FakeLlm } from '../packages/features/src/agent/__tests__/fake-llm'
import type { Page } from '@playwright/test'
import { expect, test } from './harness'

/**
 * 主要な操作が、本物のブラウザと本物のサーバーで最後まで通ること (task #68)。
 * 細かい場合分けは vitest に置く。ここは、つながっていないと分からないことだけを確かめる。
 */

test.describe('編集と保存', () => {
  test.use({ notes: { 'メモ.md': '# 見出し\n\nはじめの段落\n' } })

  test('打った文が自動で保存され、読み直しても残る', async ({ page, vault, openNote }) => {
    const body = await openNote('メモ.md')
    await body.getByText('はじめの段落').click()
    await page.keyboard.press('End')
    await page.keyboard.type('に続き')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await page.keyboard.type('次の段落')

    await expect.poll(() => vault.read('メモ.md')).toBe('# 見出し\n\nはじめの段落に続き\n\n次の段落\n')
    await expect(page.getByRole('button', { name: '保存済み' })).toBeVisible()

    await page.reload()
    await expect(page.locator('.ProseMirror')).toContainText('次の段落')
  })

  test('打った URL と記号に、余計な `\\` が付かない', async ({ page, vault, openNote }) => {
    const body = await openNote('メモ.md')
    await body.getByText('はじめの段落').click()
    await page.keyboard.press('End')
    await page.keyboard.type(' R&D http://localhost:5290/?path=a_b.md ')
    await expect.poll(() => vault.read('メモ.md')).toContain('はじめの段落 R&D <http://localhost:5290/?path=a_b.md>')
  })

  test('記号で終わる太字・斜体・取り消し線に文字を続けても、ファイルでそのまま読める', async ({ page, vault, openNote }) => {
    const body = await openNote('メモ.md')
    await body.getByText('はじめの段落').click()
    await page.keyboard.press('End')
    await page.keyboard.type('は**「大事」**です。次は*斜体*で、~~「古い」~~も')
    await expect.poll(() => vault.read('メモ.md')).toContain('はじめの段落は**「大事」**です。次は*斜体*で、~~「古い」~~も')
    await page.reload()
    await expect(page.locator('.editor-body .ProseMirror strong')).toHaveText('「大事」')
    await expect(page.locator('.editor-body .ProseMirror em')).toHaveText('斜体')
    await expect(page.locator('.editor-body .ProseMirror del')).toHaveText('「古い」')
  })

  test('右パネルを閉じても、開き直すボタンが画面の中に残る', async ({ page, openNote }) => {
    await openNote('メモ.md')
    await page.getByRole('button', { name: '情報パネルを閉じる' }).click()
    await expect(page.getByRole('button', { name: '情報パネルを開く' })).toBeInViewport({ ratio: 1 })
    await page.getByRole('button', { name: '情報パネルを開く' }).click()
    await expect(page.getByRole('button', { name: '情報パネルを閉じる' })).toBeInViewport({ ratio: 1 })
  })

  test('開いた直後に選んだノートを、遅れて届いた今日のジャーナルが押しのけない', async ({ page }) => {
    let arrive = (): void => undefined
    const held = new Promise<void>((resolve) => { arrive = resolve })
    await page.route('**/api/journal**', async (route) => { await held; await route.continue() })
    await page.goto('/')
    await page.getByRole('button', { name: 'メモ', exact: true }).first().click()
    await expect(page.locator('.ProseMirror')).toContainText('はじめの段落')
    const answered = page.waitForResponse('**/api/journal**')
    arrive()
    await answered
    // 遅れて移っていないことは、少し待たないと分からない
    await page.waitForTimeout(300)
    await expect(page.locator('.ProseMirror')).toContainText('はじめの段落')
    expect(new URL(page.url()).searchParams.get('path')).toBe('メモ.md')
  })

  test('保存が済んでもカーソルは動かず、続けて打てる', async ({ page, vault, openNote }) => {
    const body = await openNote('メモ.md')
    await body.getByText('はじめの段落').click()
    await page.keyboard.press('Home')
    await page.keyboard.type('A')
    await expect.poll(() => vault.read('メモ.md')).toContain('Aはじめの段落')
    await expect(page.getByRole('button', { name: '保存済み' })).toBeVisible()

    await page.keyboard.type('B')
    await expect.poll(() => vault.read('メモ.md')).toBe('# 見出し\n\nABはじめの段落\n')
  })

  test('Enter 1 回で改行、2 回で段落。改行のあとの行頭でもリストになり、読み直しても同じに見える', async ({ page, vault, openNote }) => {
    const body = await openNote('メモ.md')
    await body.getByText('はじめの段落').click()
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    // 押しただけで、カーソルは次の行に見える
    const lines = await body.getByText('はじめの段落').evaluate((p) => p.getBoundingClientRect().height / parseFloat(getComputedStyle(p).lineHeight))
    expect(Math.round(lines)).toBe(2)
    await expect.poll(() => vault.read('メモ.md')).toBe('# 見出し\n\nはじめの段落\n')
    await page.keyboard.type('次の行')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await page.keyboard.type('次の段落')
    await page.keyboard.press('Enter')
    await page.keyboard.type('- 項目')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await page.keyboard.type('おわりx')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Backspace')
    const saved = '# 見出し\n\nはじめの段落\n次の行\n\n次の段落\n\n- 項目\n\nおわり\n'
    await expect.poll(() => vault.read('メモ.md')).toBe(saved)
    const shown = await body.innerText()

    await page.getByRole('button', { name: '.md' }).click()
    await expect(page.locator('.source-view')).toHaveValue(saved)
    await page.getByRole('button', { name: '編集' }).click()
    await page.reload()
    await expect(body).toContainText('おわり')
    expect(await body.innerText()).toBe(shown)
    expect(await vault.read('メモ.md')).toBe(saved)
  })

  test('変換を確定する Enter では改行しない', async ({ page, vault, openNote }) => {
    const body = await openNote('メモ.md')
    await body.getByText('はじめの段落').click()
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Input.imeSetComposition', { text: 'にほん', selectionStart: 3, selectionEnd: 3 })
    await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 229 })
    await cdp.send('Input.insertText', { text: '日本' })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
    await page.keyboard.type('!')
    await expect.poll(() => vault.read('メモ.md')).toBe('# 見出し\n\nはじめの段落\n日本!\n')
  })

  test('段落の間は 1 行空いて見えない', async ({ page, openNote }) => {
    const body = await openNote('メモ.md')
    await body.getByText('はじめの段落').click()
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await page.keyboard.type('次の段落')
    const first = await body.getByText('はじめの段落').boundingBox()
    const second = await body.getByText('次の段落').boundingBox()
    if (first === null || second === null) throw new Error('段落が見えていません')
    const gap = second.y - (first.y + first.height)
    expect(gap).toBeGreaterThan(0)
    expect(gap).toBeLessThan(first.height / 2)
  })
})

test.describe('callout の折りたたみ', () => {
  test.use({ notes: { '畳む.md': '> [!question]- 答えは？\n> 続きの行\n>\n> 次の段落\n\nおわり\n', '空.md': 'はじめ\n', '題なし.md': '> [!question]-\n> 中身\n' } })

  test('畳んで出て、つまみで開け閉めできる。ファイルは変わらない', async ({ page, vault, openNote }) => {
    const before = await vault.read('畳む.md')
    const body = await openNote('畳む.md')
    await expect(body.getByText('答えは？')).toBeVisible()
    await expect(body.getByText('続きの行')).toBeHidden()
    await expect(body.getByText('次の段落')).toBeHidden()
    await body.getByRole('button', { name: '注記を開く' }).click()
    await expect(body.getByText('続きの行')).toBeVisible()
    await expect(body.getByText('次の段落')).toBeVisible()

    // 中にいるまま畳んで打っても、見えない所には入らない
    await body.getByText('次の段落').click()
    await page.keyboard.press('Control+.')
    await expect(body.getByText('次の段落')).toBeHidden()
    expect(await vault.read('畳む.md')).toBe(before)
    await page.keyboard.type('!')
    await expect.poll(() => vault.read('畳む.md')).toBe(before.replace('答えは？', '答えは？!'))
  })

  test('題が無ければ、畳んでいても種別の名前が見える', async ({ openNote }) => {
    const body = await openNote('題なし.md')
    const label = await body.locator('.callout > p').evaluate((p) => {
      const before = getComputedStyle(p, '::before')
      return [before.content, before.display]
    })
    expect(label).toEqual(['"Question"', 'block'])
    await expect(body.getByText('中身')).toBeHidden()
  })

  test('打って作れて、題で Enter を押すと中が開く', async ({ page, vault, openNote }) => {
    const body = await openNote('空.md')
    await body.getByText('はじめ').click()
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await page.keyboard.type('> [!note]- 題')
    await page.keyboard.press('Enter')
    await page.keyboard.type('中身')
    await expect(body.getByText('中身')).toBeVisible()
    await expect.poll(() => vault.read('空.md')).toBe('はじめ\n\n> [!note]- 題\n> 中身\n')
  })
})

test.describe('編集中の外からの変更', () => {
  test.use({ notes: { 'メモ.md': 'はじめ\n\nまんなか\n\nおわり\n' } })

  test('離れた所は合わさり、改行したばかりの行でも続けて打てる。同じ所は選んで決める', async ({ page, vault, openNote }) => {
    const body = await openNote('メモ.md')
    await body.getByText('まんなか').click()
    await page.keyboard.press('End')
    await page.keyboard.type('を直した')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await vault.write('メモ.md', '前に足した\n\nはじめ\n\nまんなか\n\nおわりも変えた\n')
    await expect(body).toContainText('前に足した')
    await page.keyboard.type('次の行')
    await expect.poll(() => vault.read('メモ.md')).toBe('前に足した\n\nはじめ\n\nまんなかを直した\n\n次の行\n\nおわりも変えた\n')
    await expect(page.getByRole('button', { name: '保存済み' })).toBeVisible()

    await page.keyboard.type('は私')
    await vault.write('メモ.md', '前に足した\n\nはじめ\n\nまんなかを直した\n\n次の行は別の人\n\nおわりも変えた\n')
    await page.getByRole('button', { name: '違いを見て選ぶ' }).click()
    const dialog = page.getByRole('dialog', { name: 'どちらを残しますか' })
    await dialog.getByRole('button', { name: '両方残す' }).click()
    await dialog.getByRole('button', { name: 'この内容で保存' }).click()
    await expect.poll(() => vault.read('メモ.md')).toContain('次の行は私\n\n次の行は別の人\n\nおわり')
    await expect(body).toContainText('次の行は別の人')
    await expect(page.getByRole('button', { name: '保存済み' })).toBeVisible()
  })

  test('段落の中で改行したばかりのときも、外の変更でその行が消えない', async ({ page, vault, openNote }) => {
    const body = await openNote('メモ.md')
    await body.getByText('まんなか').click()
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await vault.write('メモ.md', '前に足した\n\nはじめ\n\nまんなか\n\nおわりも変えた\n')
    await expect(body).toContainText('前に足した')
    await expect(body).toContainText('おわりも変えた')
    await page.keyboard.type('次の行')
    await expect.poll(() => vault.read('メモ.md')).toBe('前に足した\n\nはじめ\n\nまんなか\n次の行\n\nおわりも変えた\n')
  })

  test('.md の表示でも、外の変更でカーソルが飛ばない', async ({ page, vault, openNote }) => {
    await openNote('メモ.md')
    await page.getByRole('button', { name: '.md' }).click()
    const area = page.locator('.source-view')
    await area.click()
    await area.evaluate((element: HTMLTextAreaElement) => { element.setSelectionRange(9, 9) })
    await page.keyboard.type('A')
    await vault.write('メモ.md', '前に足した\n\nはじめ\n\nまんなか\n\nおわり2\n')
    await expect(area).toHaveValue(/前に足した/)
    await page.keyboard.type('B')
    await expect.poll(() => vault.read('メモ.md')).toBe('前に足した\n\nはじめ\n\nまんなかAB\n\nおわり2\n')
  })
})

test.describe('ノートの切り替え', () => {
  test.use({ notes: { 'いち.md': 'いちの本文\n', 'に.md': 'にの本文\n' } })

  test('打った直後に別のノートへ移っても、元のノートにだけ保存される', async ({ page, vault, openNote }) => {
    const body = await openNote('いち.md')
    await body.getByText('いちの本文').click()
    await page.keyboard.press('End')
    await page.keyboard.type('を直した')
    // 自動保存を待たずに移る
    await page.locator('.tree-label[title="に.md"]').click()
    await expect(body).toHaveText('にの本文')

    await expect.poll(() => vault.read('いち.md')).toBe('いちの本文を直した\n')
    expect(await vault.read('に.md')).toBe('にの本文\n')

    await page.getByRole('button', { name: '戻る' }).click()
    await expect(body).toHaveText('いちの本文を直した')
  })
})

test.describe('リンク', () => {
  test.use({ notes: { '元.md': '[[先]] を見る\n\nここに足す\n', '先.md': '先の本文\n' } })

  test('押すとリンク先のノートが開く', async ({ page, openNote }) => {
    const body = await openNote('元.md')
    await body.locator('.wikilink').click()
    await expect(body).toHaveText('先の本文')
    await expect(page.getByRole('navigation', { name: 'いまいる場所' })).toContainText('先')
  })

  test('[[ の候補をキーボードだけで選んで入れられる', async ({ page, vault, openNote }) => {
    const body = await openNote('元.md')
    await body.getByText('ここに足す').click()
    await page.keyboard.press('End')
    await page.keyboard.type(' [[先')
    await expect(page.getByRole('option', { name: '先' }).first()).toBeVisible()
    await page.keyboard.press('Enter')
    await expect.poll(() => vault.read('元.md')).toBe('[[先]] を見る\n\nここに足す [[先]]\n')
  })
})

test.describe('検索', () => {
  test.use({ notes: { '今日.md': '今日の本文\n', '資料/果物.md': '# 果物\n\n青いりんごの話\n' } })

  test('Ctrl+K で本文の語から探し、Enter で開く', async ({ page, openNote }) => {
    const body = await openNote('今日.md')
    await page.keyboard.press('Control+k')
    await page.keyboard.type('りんご')
    await expect(page.locator('.palette-item', { hasText: '果物' })).toBeVisible()
    await page.keyboard.press('Enter')
    await expect(body).toContainText('青いりんごの話')
  })

  test.describe('同じ語が何度も出るノート', () => {
    const filler = (name: string): string => Array.from({ length: 30 }, (_, i) => `${name}の${String(i)}\n\n`).join('')
    const code = Array.from({ length: 120 }, (_, i) => (i === 90 ? 'りんご in code' : `line ${String(i)}`)).join('\n')
    const note = `---\ntags: [果物]\n---\nりんご\n\n${filler('あ')}- りんご\n\n${filler('い')}りんご\n\n${filler('う')}\`\`\`\n${code}\n\`\`\`\n`
    test.use({ notes: { '今日.md': '今日の本文\n', '果物.md': note } })

    /** 塗られている文字の位置が、見えている範囲の中ほどにあるか */
    const marked = (page: Page): Promise<{ text: string; near: string; middle: boolean } | null> => page.evaluate(() => {
      const [range] = [...CSS.highlights.get('found-text') ?? []] as Range[]
      if (range === undefined) return null
      const { top } = range.getBoundingClientRect()
      const block = range.startContainer.parentElement?.closest('p, pre')
      const before = block?.closest('ul')?.previousElementSibling ?? block?.previousElementSibling
      return { text: range.toString(), near: before?.textContent ?? '', middle: top > innerHeight * 0.25 && top < innerHeight * 0.75 }
    })

    test('押した行へ行く (プレビュー・開いたノート・長いコードの中)', async ({ page, openNote }) => {
      await openNote('今日.md')
      await page.keyboard.press('Control+Shift+F')
      await page.getByLabel('キーワード').fill('りんご')
      const lines = page.locator('.search-line')
      await expect(lines).toHaveCount(4)
      await lines.nth(2).click()
      await expect.poll(() => marked(page)).toEqual({ text: 'りんご', near: 'いの29', middle: true })
      await lines.nth(1).click()
      await expect.poll(() => marked(page)).toEqual({ text: 'りんご', near: 'あの29', middle: true })
      await lines.nth(3).click()
      await expect.poll(() => marked(page)).toEqual({ text: 'りんご', near: 'うの29', middle: true })

      await lines.nth(2).dblclick()
      await expect(page.locator('.editor-body .ProseMirror')).toBeVisible()
      await expect.poll(() => marked(page)).toEqual({ text: 'りんご', near: 'いの29', middle: true })
    })

    test('パレットからは、開いているノートの .md 表示の中でもその行へ行く', async ({ page, openNote }) => {
      await openNote('果物.md')
      const pick = async (index: number): Promise<void> => {
        await page.keyboard.press('Control+k')
        await page.keyboard.type('りんご')
        await page.locator('.palette-item', { hasText: 'りんご' }).nth(index).click()
      }
      await pick(3)
      await expect.poll(() => marked(page)).toEqual({ text: 'りんご', near: 'うの29', middle: true })
      await page.getByRole('button', { name: '.md', exact: true }).click()
      await pick(1)
      const area = page.locator('.source-view')
      await expect.poll(() => area.evaluate((el: HTMLTextAreaElement) => el.value.slice(el.selectionStart - 6, el.selectionEnd))).toBe('あの29\n\n- りんご')
      await expect.poll(() => area.evaluate((el: HTMLTextAreaElement) => {
        const row = el.value.slice(0, el.selectionStart).split('\n').length - 1
        const top = el.getBoundingClientRect().top + row * parseFloat(getComputedStyle(el).lineHeight)
        return top > innerHeight * 0.25 && top < innerHeight * 0.75
      })).toBe(true)
    })
  })

  test.describe('詳細検索', () => {
    test.use({
      notes: {
        '今日.md': '今日の本文\n',
        'あ.md': '#果物 #赤\n\nりんごの話。[[い]] も見る\n\n![[う]]\n',
        'い.md': `#果物\n\n${'長い文\n\n'.repeat(60)}最後にりんご\n`,
        'う.md': '埋め込まれた文\n',
      },
    })

    test('タグを重ねて絞り、一覧を残したまま続けて読み、条件は読み直しても戻る', async ({ page, openNote }) => {
      await openNote('今日.md')
      await page.keyboard.press('Control+Shift+F')
      const results = page.locator('.search-results > li')
      const preview = page.getByRole('complementary', { name: 'プレビュー' })
      await page.getByLabel('タグで絞り込む').selectOption('果物')
      await expect(results).toHaveCount(2)
      await page.getByLabel('タグで絞り込む').selectOption('赤')
      await expect(results).toHaveCount(1)
      await page.getByRole('button', { name: 'タグ 赤 を外す' }).click()
      await page.getByLabel('キーワード').fill('りんご')
      await page.getByLabel('並び順').selectOption('name')
      await expect(results.locator('.search-result-title')).toHaveText(['あ', 'い'])

      await results.nth(0).locator('.search-result').click()
      await expect(preview).toContainText('りんごの話')
      await expect(preview.locator('.embed-card')).toContainText('埋め込まれた文')
      await results.nth(1).locator('.search-line').click()
      await expect(preview.getByText('最後にりんご')).toBeInViewport()
      await expect(results).toHaveCount(2)

      await page.reload()
      await expect(results.locator('.search-result-title')).toHaveText(['あ', 'い'])
      await expect(page.getByLabel('並び順')).toHaveValue('name')
      await page.getByLabel('キーワード').fill('')
      await page.getByRole('button', { name: 'りんご #果物', exact: true }).click()
      await expect(page.getByLabel('キーワード')).toHaveValue('りんご')

      await results.nth(0).locator('.search-result').click()
      await preview.getByText('い', { exact: true }).click()
      await expect(page.locator('.editor-body .ProseMirror')).toContainText('長い文')
      await page.goBack()
      await expect(results).toHaveCount(2)
    })

    test.describe('スマホ', () => {
      test.use({ viewport: { width: 390, height: 780 }, hasTouch: true })

      test('結果を押すとノートが開き、戻ると一覧に戻る', async ({ page }) => {
        await page.goto('/?q=りんご&tag=果物')
        await page.locator('.search-result', { hasText: 'い.md' }).tap()
        await expect(page.locator('.editor-body .ProseMirror')).toContainText('最後にりんご')
        await page.goBack()
        await expect(page.locator('.search-results > li')).toHaveCount(2)
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
      })
    })
  })
})

test.describe('リネーム', () => {
  test.use({ notes: { '旧.md': '旧の本文\n', '参照.md': '[[旧]] を指す\n' } })

  test('名前を変えると、ファイルと、ほかのノートのリンクも変わる', async ({ page, vault, openNote }) => {
    const body = await openNote('旧.md')
    await page.locator('.tree-label[title="旧.md"]').hover()
    await page.getByRole('button', { name: '旧 の操作', exact: true }).click()
    await page.getByRole('menuitem', { name: '名前の変更…' }).click()
    await page.getByRole('textbox', { name: '名前の変更' }).fill('新')
    await page.keyboard.press('Enter')

    await expect.poll(() => vault.has('新.md')).toBe(true)
    expect(vault.has('旧.md')).toBe(false)
    await expect.poll(() => vault.read('参照.md')).toBe('[[新]] を指す\n')
    await expect(page.getByRole('navigation', { name: 'いまいる場所' })).toContainText('新')
    await expect(body).toHaveText('旧の本文')
  })
})

test.describe('スマートフォルダ', () => {
  test.use({
    notes: {
      '入口.md': '入口の本文\n', '案件/計画.md': '計画の本文\n', '買い物.md': '- [ ] 牛乳\n',
      'system/smart-folders/all.yaml': 'title: 全部\nquery: LIST\norder: 1\n',
    },
  })

  test('ツリーからピン留めし、ドラッグで並べ替え、クエリを書かずに作れる', async ({ page, vault, openNote }) => {
    const body = await openNote('入口.md')
    const rows = page.locator('.tree-list > li > .tree-row .tree-name')
    await page.locator('.tree-label[title="案件/計画.md"]').click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'スマートにピン留め' }).click()
    await expect.poll(() => vault.has('system/smart-folders/計画.yaml')).toBe(true)
    expect(await vault.read('system/smart-folders/計画.yaml')).toBe('pin: 案件/計画.md\n')

    await page.getByRole('tab', { name: 'スマート' }).click()
    await expect(rows).toHaveText(['全部', '計画'])
    await rows.nth(1).dragTo(rows.nth(0), { targetPosition: { x: 20, y: 1 } })
    await expect(rows).toHaveText(['計画', '全部'])
    await expect.poll(() => vault.read('system/smart-folders/計画.yaml')).toContain('order: 1')

    await page.getByRole('button', { name: 'スマートフォルダを作る' }).click()
    await page.getByLabel('集め方').selectOption({ label: '未完了のタスクがあるノート' })
    await page.getByRole('button', { name: '保存', exact: true }).click()
    await expect(rows).toHaveText(['計画', '全部', '未完了のタスク'])
    await rows.nth(2).click()
    await expect(page.locator('.tree-children .tree-name')).toHaveText(['買い物'])

    await rows.nth(0).click()
    await expect(body).toHaveText('計画の本文')
  })
})

test.describe('スマホの幅', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    notes: { 'いち.md': 'いちの本文\n', 'に.md': 'にの本文\n' },
  })

  test('左の引き出しからノートを開くと、引き出しが閉じて本文が見える', async ({ page, openNote }) => {
    const body = await openNote('いち.md')
    await page.getByRole('button', { name: 'ノートを開く' }).tap()
    await page.locator('.tree-label[title="に.md"]').tap()
    await expect(body).toHaveText('にの本文')
    await expect(page.locator('.tree-label[title="に.md"]')).not.toBeInViewport()
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(overflow).toBeLessThanOrEqual(0)
  })

  test('書いて保存し、虫めがねから探し、エージェントを開ける', async ({ page, vault, openNote }) => {
    const body = await openNote('いち.md')
    await body.getByText('いちの本文').tap()
    await page.keyboard.press('End')
    await page.keyboard.type('に足す')
    await expect.poll(() => vault.read('いち.md')).toBe('いちの本文に足す\n')

    await page.getByRole('button', { name: '検索' }).tap()
    await page.keyboard.type('にの本文')
    await page.locator('.palette-item', { hasText: 'に' }).first().tap()
    await expect(body).toHaveText('にの本文')

    await page.getByRole('button', { name: '情報パネルを開く' }).tap()
    await page.locator('.panel-title', { hasText: 'Agent' }).tap()
    await expect(page.getByRole('textbox', { name: 'エージェントへの発言' })).toBeInViewport()
  })
})

test.describe('設定の画面', () => {
  test.use({ notes: { 'いち.md': 'いちの本文\n' } })

  test('検索の途中からでも開け、保存した接続先と権限が読み直しても残る', async ({ page, vault, openNote }) => {
    await openNote('いち.md')
    await page.keyboard.press('Control+Shift+F')
    await expect(page.locator('.search-page')).toBeVisible()
    await page.getByRole('button', { name: '設定', exact: true }).click()
    const pages = page.getByRole('navigation', { name: '設定の項目' })
    await pages.getByRole('button', { name: 'エージェント' }).click()
    await page.getByLabel('URL', { exact: true }).fill('http://localhost:11434/v1')
    await page.getByLabel('モデル').fill('qwen')
    await page.locator('form', { has: page.getByLabel('モデル') }).getByRole('button', { name: '保存', exact: true }).click()
    await expect(page.getByText('保存しました')).toBeVisible()
    await page.getByRole('button', { name: 'ノートの読み書き' }).click()
    await expect.poll(() => vault.read('.loamium/agent.json')).toContain('note_edit')
    expect(await vault.read('.loamium/agent.json')).toContain('qwen')

    await page.reload()
    await page.keyboard.press('Control+,')
    await pages.getByRole('button', { name: 'エージェント' }).click()
    await expect(page.getByLabel('モデル')).toHaveValue('qwen')
    await expect(page.getByRole('button', { name: 'ノートの読み書き' })).toHaveAttribute('aria-pressed', 'true')
    await page.getByRole('button', { name: '設定を閉じる' }).click()
    await expect(page.locator('.settings-page')).toBeHidden()
  })

  test('定期実行を足して今すぐ動かし、書いたノートと会話が残る', async ({ page, vault, openNote }) => {
    const llm = new FakeLlm()
    try {
      await vault.write('.loamium/agent.json', JSON.stringify({ api: 'openai', baseUrl: `${await llm.start()}/v1`, model: 'm', permissions: ['read'] }))
      llm.script = [{ tool: { name: 'note_create', args: { path: 'まとめ.md', content: '# まとめ\n' } } }, { text: 'まとめを書きました' }]
      await openNote('いち.md')
      await page.keyboard.press('Control+,')
      await page.getByRole('navigation', { name: '設定の項目' }).getByRole('button', { name: '定期実行' }).click()
      await page.getByRole('button', { name: '定期実行を足す' }).click()
      const form = page.getByRole('dialog', { name: '定期実行を足す' })
      await form.getByLabel('名前').fill('朝のまとめ')
      await form.getByText('毎週', { exact: true }).click()
      await form.getByLabel('時刻').fill('06:30')
      await form.getByLabel('頼むこと').fill('まとめを書いて')
      await form.getByText('させてよいこと').click()
      await form.getByRole('checkbox', { name: /^ノートを作る/ }).check()
      await form.getByRole('button', { name: '保存' }).click()
      await expect(page.getByText('毎週月 6:30')).toBeVisible()

      await page.getByRole('button', { name: '朝のまとめ を今すぐ動かす' }).click()
      await expect(page.getByText('に終わりました')).toBeVisible()
      expect(await vault.read('まとめ.md')).toBe('# まとめ\n')
      await page.getByRole('button', { name: '朝のまとめ の会話を開く' }).click()
      await expect(page.getByRole('log', { name: '会話' })).toContainText('まとめを書きました')
    } finally {
      await llm.stop()
    }
  })

  test.describe('全体', () => {
    test.use({ colorScheme: 'light', notes: {
      'いち.md': '# いち\n\n```mermaid\ngraph TD\n  A --> B\n```\n\nおわり\n',
      '箱/に.md': '本文\n',
      'system/settings.yaml': '# 手で書いた\nproperties:\n  genre:\n    type: select\n',
    } })

    test('テーマは端末の設定に関係なく変わり、読み直しても残る。図の色も替わる', async ({ page, vault, openNote }) => {
      await openNote('いち.md')
      const node = page.locator('.diagram .node rect').first()
      await expect(node).toHaveCSS('fill', 'rgb(250, 250, 251)')
      await page.keyboard.press('Control+,')
      await page.getByRole('navigation', { name: '設定の項目' }).getByRole('button', { name: '全体' }).click()
      await page.getByRole('radio', { name: '暗い' }).click()
      await expect(page.getByText('保存しました')).toBeVisible()
      await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(26, 27, 33)')
      expect(await vault.read('system/settings.yaml')).toBe('# 手で書いた\nproperties:\n  genre:\n    type: select\ntheme: dark\n')
      await page.getByRole('button', { name: '設定を閉じる' }).click()
      await expect(node).toHaveCSS('fill', 'rgb(31, 32, 40)')

      // 届く前から暗い (明るい画面が一瞬出ない)
      await page.route('**/api/settings/general', (route) => route.abort())
      await page.reload()
      await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(26, 27, 33)')
      await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark')
      await page.unroute('**/api/settings/general')

      // 設定のファイルを外で直しても付いてくる
      await vault.write('system/settings.yaml', 'theme: system\n')
      await page.reload()
      await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(244, 244, 246)')
      await page.emulateMedia({ colorScheme: 'dark' })
      await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(26, 27, 33)')
    })

    test('新しいノートの置き場所を決めると、新規ノートがそのフォルダから始まる', async ({ page, vault, openNote }) => {
      await openNote('いち.md')
      await page.keyboard.press('Control+,')
      await page.getByRole('navigation', { name: '設定の項目' }).getByRole('button', { name: '全体' }).click()
      await page.getByLabel('新しいノートの置き場所').selectOption('箱')
      await expect(page.getByText('保存しました')).toBeVisible()
      await page.getByRole('button', { name: '設定を閉じる' }).click()
      await page.getByRole('button', { name: '新規ノート' }).click()
      await page.getByRole('menuitem', { name: '空のノート' }).click()
      await expect(page.getByPlaceholder('ノート名')).toHaveValue('箱/')
      await page.keyboard.type('さん')
      await page.keyboard.press('Enter')
      await expect.poll(() => vault.has('箱/さん.md')).toBe(true)
    })
  })

  test.describe('タスクの選択肢', () => {
    test.use({ notes: {
      'いち.md': '- [ ] 仕事 [status:: todo]\n',
      'system/settings.yaml': '# 手で書いた\nproperties:\n  genre:\n    type: select\n',
    } })
    test('足した状態を、読み直さずに本文のピルで選べる。ほかの設定は残る', async ({ page, vault, openNote }) => {
      await openNote('いち.md')
      await expect(page.locator('.task-field')).toHaveText('未着手')
      await page.keyboard.press('Control+,')
      await page.getByRole('navigation', { name: '設定の項目' }).getByRole('button', { name: 'タスク' }).click()
      await page.getByLabel('状態 1 の名前').fill('これから')
      await page.getByRole('button', { name: '状態を足す' }).click()
      await page.keyboard.type('確認済み')
      await page.getByLabel('状態 5 のファイルに書く値').fill('checked')
      await page.getByLabel('確認済み を完了とみなす').check()
      await page.getByRole('button', { name: '保存', exact: true }).click()
      await expect(page.getByText('保存しました')).toBeVisible()
      const settings = await vault.read('system/settings.yaml')
      expect(settings).toContain('# 手で書いた\nproperties:\n  genre:\n    type: select\n')
      expect(settings).toContain('- key: checked\n      label: 確認済み\n      done: true')
      expect(settings).not.toContain('priority')

      await page.getByRole('button', { name: '設定を閉じる' }).click()
      await expect(page.locator('.task-field')).toHaveText('これから')
      await page.locator('.task-field').click()
      await page.getByRole('option', { name: '確認済み' }).click()
      await expect.poll(() => vault.read('いち.md')).toBe('- [x] 仕事 [status:: checked]\n')
      await expect(page.locator('.task-menu')).toHaveCount(0)
    })
  })

  test.describe('プロパティの種類と選択肢', () => {
    test.use({ notes: {
      'いち.md': '---\n段階: 下書き\n点: 3\n---\n本文\n',
      'に.md': '---\n段階: 公開\n---\n本文\n',
      'system/settings.yaml': '# 手で書いた\ntasks:\n  priority:\n    - key: high\n',
    } })
    test('種類を変えると設定に入り、開いているノートの見え方も変わる。値は書き直さない', async ({ page, vault, openNote }) => {
      await openNote('いち.md')
      const before = await vault.read('いち.md')
      await expect(page.locator('.property-summary')).toContainText('下書き')
      await expect(page.locator('.property-summary .property-pill')).toHaveCount(0)
      await page.keyboard.press('Control+,')
      await page.getByRole('navigation', { name: '設定の項目' }).getByRole('button', { name: 'プロパティ' }).click()
      await page.getByLabel('点 の種類').selectOption('star')
      await page.getByLabel('段階 の種類').selectOption('select')
      await page.getByRole('button', { name: '段階 の選択肢を編集' }).click()
      await expect(page.getByLabel('選択肢 2')).toHaveValue(/下書き|公開/)
      await page.getByLabel('下書き の色').selectOption('gray')
      await page.getByRole('dialog').getByRole('button', { name: '保存', exact: true }).click()
      await expect(page.locator('.def-options .property-pill.is-gray')).toHaveText('下書き')
      const settings = await vault.read('system/settings.yaml')
      expect(settings).toContain('# 手で書いた\ntasks:\n  priority:\n    - key: high\n')
      expect(settings).toContain('点:\n    type: star')
      expect(settings).toContain('value: 下書き')

      await page.getByRole('button', { name: '設定を閉じる' }).click()
      await expect(page.locator('.property-summary .property-pill.is-gray')).toHaveText('下書き')
      await expect(page.locator('.property-summary').getByRole('img', { name: '3 / 5' })).toBeVisible()
      expect(await vault.read('いち.md')).toBe(before)
    })
  })

  test.describe('テンプレート・スマートコマンド・スマートフォルダ', () => {
    test.use({ notes: {
      'いち.md': 'いちの本文\n',
      'system/templates/議事録.md': '---\nloamium-template:\n  description: 会議の記録\n---\n# 議事録\n',
      'system/commands/log.yaml': '# 手で書いた\nname: 記録する\nsteps:\n  - { kind: journal-append, content: a }\n',
      'system/smart-folders/a.yaml': 'title: 全部\nquery: LIST\norder: 1\n',
      'system/smart-folders/b.yaml': 'title: 仕事\nquery: "LIST FROM #仕事"\norder: 2\n',
    } })

    test('テンプレートを作るとノートとして開き、消すとファイルも消える', async ({ page, vault, openNote }) => {
      await openNote('いち.md')
      await page.keyboard.press('Control+,')
      const pages = page.getByRole('navigation', { name: '設定の項目' })
      await pages.getByRole('button', { name: 'テンプレート' }).click()
      await expect(page.getByText('会議の記録')).toBeVisible()
      await page.getByRole('button', { name: 'テンプレートを作る', exact: true }).click()
      await page.keyboard.type('日報')
      await page.keyboard.press('Enter')
      await expect(page.locator('.ProseMirror')).toContainText('{{タイトル}}')
      await page.getByRole('button', { name: 'プロパティを開く' }).click()
      await expect(page.locator('.note-header .property-nested')).toContainText('"name":"タイトル"')
      expect(await vault.read('system/templates/日報.md')).toContain('- { name: タイトル, type: text, required: true }')

      await page.keyboard.press('Control+,')
      await pages.getByRole('button', { name: 'テンプレート' }).click()
      await page.getByRole('button', { name: '日報 を削除' }).click()
      await page.getByRole('button', { name: '削除する' }).click()
      await expect(page.getByRole('button', { name: '日報 を編集' })).toHaveCount(0)
      expect(vault.has('system/templates/日報.md')).toBe(false)
      expect(vault.has('system/templates/議事録.md')).toBe(true)
    })

    test('スマートコマンドを直せる。読めない定義は理由を出して保存しない', async ({ page, vault, openNote }) => {
      await openNote('いち.md')
      await page.keyboard.press('Control+,')
      await page.getByRole('navigation', { name: '設定の項目' }).getByRole('button', { name: 'スマートコマンド' }).click()
      await page.getByRole('button', { name: '記録する を編集' }).click()
      const source = page.getByLabel('定義 (YAML)')
      const before = await vault.read('system/commands/log.yaml')
      await expect(source).toContainText('name: 記録する')
      await source.fill('name: 壊れた\n')
      await expect(page.getByRole('alert')).toContainText('steps')
      await expect(page.getByRole('button', { name: '保存', exact: true })).toBeDisabled()
      await page.keyboard.press('Control+Enter')
      expect(await vault.read('system/commands/log.yaml')).toBe(before)
      await source.fill(before.replace('記録する', '書き残す'))
      await page.getByRole('button', { name: '保存', exact: true }).click()
      await expect(page.getByRole('button', { name: '書き残す を編集' })).toBeVisible()
      expect(await vault.read('system/commands/log.yaml')).toBe(before.replace('記録する', '書き残す'))

      await page.getByRole('button', { name: 'スマートコマンドを作る', exact: true }).click()
      await page.getByLabel('ファイル名').fill('add-memo')
      await page.getByRole('button', { name: '保存', exact: true }).click()
      await expect(page.getByRole('button', { name: 'メモを残す を編集' })).toBeVisible()
      await page.getByRole('button', { name: '書き残す を削除' }).click()
      await page.getByRole('button', { name: '削除する' }).click()
      await expect(page.getByRole('button', { name: '書き残す を編集' })).toHaveCount(0)
      expect(vault.has('system/commands/log.yaml')).toBe(false)
      expect(vault.has('system/commands/add-memo.yaml')).toBe(true)
    })

    test('スマートコマンドを補完だけで書いて、保存してそのまま実行できる', async ({ page, vault, openNote }) => {
      await openNote('いち.md')
      await page.keyboard.press('Control+,')
      await page.getByRole('navigation', { name: '設定の項目' }).getByRole('button', { name: 'スマートコマンド' }).click()
      await page.getByRole('button', { name: 'スマートコマンドを作る', exact: true }).click()
      await page.getByLabel('ファイル名').fill('add')
      await page.getByLabel('定義 (YAML)').fill('')
      const options = page.getByRole('option')
      const choose = async (text: string, label: string): Promise<void> => {
        await page.keyboard.type(text)
        await expect(options.first()).toContainText(label)
        // 出た直後の Enter は、打っている途中のものとして候補に使われない
        await page.waitForTimeout(150)
        await page.keyboard.press('Enter')
      }
      await page.keyboard.type('name: 足す\n')
      await choose('st', 'steps')
      await choose('note-a', 'note-append')
      await choose('い', 'いち')
      // Escape は候補だけを閉じ、編集の画面は閉じない
      await page.keyboard.press('Control+Space')
      await page.keyboard.press('Escape')
      await expect(page.getByRole('dialog')).toBeVisible()
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('End')
      await page.keyboard.press('ArrowLeft')
      await page.keyboard.type('足した行')
      await expect(page.getByRole('region', { name: '読まれ方' })).toContainText('足した行')
      await page.getByRole('button', { name: '保存して実行' }).click()
      await expect(page.getByText('足す: 終わりました')).toBeVisible()
      expect(await vault.read('いち.md')).toBe('いちの本文\n\n足した行\n')
      expect(await vault.read('system/commands/add.yaml')).toBe('name: 足す\nsteps:\n  - kind: note-append\n    target: "いち"\n    content: "足した行"')
    })

    test('スマートフォルダを並べ替えて消しても、設定の画面に残る', async ({ page, vault, openNote }) => {
      await openNote('いち.md')
      await page.keyboard.press('Control+,')
      await page.getByRole('navigation', { name: '設定の項目' }).getByRole('button', { name: 'スマートフォルダ' }).click()
      await page.getByRole('button', { name: '仕事 を上へ移動' }).click()
      await expect(page.getByRole('list', { name: 'スマートフォルダ' }).getByRole('listitem').first()).toContainText('仕事')
      await expect.poll(() => vault.read('system/smart-folders/b.yaml')).toContain('order: 1')
      await page.getByRole('button', { name: '仕事 を編集' }).click()
      await page.getByRole('dialog').getByLabel('名前').fill('お仕事')
      await page.getByRole('dialog').getByRole('button', { name: '保存' }).click()
      await expect.poll(() => vault.read('system/smart-folders/b.yaml')).toContain('title: お仕事')
      await page.getByRole('button', { name: 'お仕事 を削除' }).click()
      await page.getByRole('button', { name: '削除する' }).click()
      await expect.poll(() => vault.has('system/smart-folders/b.yaml')).toBe(false)
      await expect(page.getByRole('heading', { name: 'スマートフォルダ' })).toBeVisible()
      await expect(page.getByRole('button', { name: '全部 を編集' })).toBeVisible()
    })
  })

  test.describe('スマホ', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })
    test('一覧から項目に入って、一覧へ戻れる', async ({ page, openNote }) => {
      await openNote('いち.md')
      await page.getByRole('button', { name: 'ノートを開く' }).tap()
      await page.getByRole('button', { name: '設定', exact: true }).tap()
      await page.getByRole('button', { name: '見せない場所' }).tap()
      await page.getByRole('button', { name: '開いているノートを足す' }).tap()
      await expect(page.getByText('いまのノート 1 件が隠れます')).toBeVisible()
      await page.getByRole('button', { name: '設定の一覧へ' }).tap()
      await expect(page.getByRole('button', { name: '同期', exact: true })).toBeInViewport()
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
    })
  })
})

test.describe('タブレット', () => {
  test.use({
    viewport: { width: 820, height: 1180 }, hasTouch: true, isMobile: true,
    notes: { 'いち.md': '# 見出し\n\n本文\n', '資料/果物.md': 'りんご\n' },
  })

  test('横に広くても、ボタンは指で押せる大きさで、行のメニューが見えている', async ({ page, openNote }) => {
    await openNote('いち.md')
    await expect(page.getByRole('button', { name: 'いち の操作' })).toHaveCSS('opacity', '1')
    const low = await page.locator('.icon-button:visible, .tree-label:visible').evaluateAll((all) =>
      all.filter((el) => el.getBoundingClientRect().height < 44).map((el) => el.getAttribute('aria-label') ?? el.textContent))
    expect(low).toEqual([])
    // 隣のボタンと重ならない
    const date = await page.locator('.journal-date').evaluate((el) => el.scrollWidth - el.clientWidth)
    expect(date).toBeLessThanOrEqual(0)
    await page.getByRole('button', { name: 'いち の操作' }).tap()
    await expect(page.getByRole('menuitem', { name: /移動/ })).toBeVisible()
  })

  test('タスクの選択肢の行が、狭い欄でも端で切れない', async ({ page, openNote }) => {
    await openNote('いち.md')
    await page.getByRole('button', { name: '設定', exact: true }).tap()
    await page.getByRole('button', { name: 'タスク', exact: true }).tap()
    await expect(page.getByRole('button', { name: '未着手 を消す' })).toBeInViewport({ ratio: 1 })
    expect(await page.locator('.settings-page').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
  })
})

test.describe('アプリとして入れる', () => {
  test.use({ notes: { 'いち.md': 'いちの本文\n' } })

  test('入れられる条件を満たし、つながらないときは専用の画面が出て、戻れば開ける', async ({ page, context, openNote }) => {
    const body = await openNote('いち.md')
    const cdp = await context.newCDPSession(page)
    const { errors } = await cdp.send('Page.getAppManifest')
    expect(errors).toEqual([])
    // シークレットの窓では入れられない、だけは Playwright の都合で必ず出る
    const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors')
    expect(installabilityErrors.map((error) => error.errorId).filter((id) => id !== 'in-incognito')).toEqual([])

    await page.evaluate(() => navigator.serviceWorker.ready)
    // ノートも画面のコードも控えない
    const kept = await page.evaluate(async () => {
      const names = await caches.keys()
      const urls = await Promise.all(names.map(async (name) => (await (await caches.open(name)).keys()).map((request) => new URL(request.url).pathname)))
      return urls.flat()
    })
    expect(kept).toEqual(['/offline.html'])

    await context.setOffline(true)
    await page.reload()
    await expect(page.getByRole('heading', { name: 'サーバーにつながりません' })).toBeVisible()
    await context.setOffline(false)
    // 数秒おきに見ているので、押さなくても戻る
    await expect(body).toHaveText('いちの本文', { timeout: 15_000 })
  })
})

test.describe('プロパティ', () => {
  test.use({ notes: {
    'メモ.md': '---\nstatus: 未着手\ntags:\n  - 家\n---\n\n本文\n',
    'ほか.md': '---\nstatus: 完了\n---\n\n#仕事 の話\n',
    '企画.md': '# 企画の中身\n',
  } })

  test('選択肢・タグの候補・ノートリンクを選ぶと、普通の YAML で保存される', async ({ page, vault, openNote }) => {
    await openNote('メモ.md')
    await page.getByRole('button', { name: 'プロパティを開く' }).click()

    await page.getByRole('button', { name: 'status の値: 未着手' }).click()
    // 開いてすぐの Enter は、今の値のまま
    await expect(page.getByRole('option', { name: '未着手' })).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('Enter')
    await page.getByRole('button', { name: 'status の値: 未着手' }).click()
    await page.getByRole('option', { name: '完了' }).click()
    await expect.poll(() => vault.read('メモ.md')).toContain('status: 完了\n')

    await page.getByRole('combobox', { name: 'tags に追加' }).fill('仕')
    await page.getByRole('option', { name: '#仕事' }).click()
    await expect.poll(() => vault.read('メモ.md')).toContain('tags:\n  - 家\n  - 仕事\n')

    await page.getByRole('button', { name: 'プロパティを追加' }).click()
    await page.getByRole('textbox', { name: '追加するプロパティの名前' }).or(page.getByRole('combobox', { name: '追加するプロパティの名前' })).fill('親')
    await page.keyboard.press('Enter')
    await page.getByRole('combobox', { name: '親 の種類' }).selectOption('note-link')
    await page.getByRole('button', { name: '親 の値: 空' }).click()
    await page.getByRole('combobox', { name: '親 の値' }).fill('企')
    await page.keyboard.press('Enter')
    await expect.poll(() => vault.read('メモ.md')).toContain('親: "[[企画]]"\n')
    expect(await vault.read('system/settings.yaml')).toContain('親:\n    type: note-link')

    await page.locator('.property-row').getByRole('button', { name: '企画', exact: true }).click()
    await expect(page.locator('.ProseMirror')).toContainText('企画の中身')
  })
})

test.describe('同期', () => {
  test.use({ notes: { 'a.md': '# 買い物\n\n牛乳を買う\n\nおわり\n' } })

  test('git を使っていない vault を、ノートのある同期先につなぐ', async ({ page, openNote, vault }) => {
    const as = ['-c', 'user.name=t', '-c', 'user.email=t@example.com']
    const git = (...args: string[]): string => execFileSync('git', [...as, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    const away = await mkdtemp(join(tmpdir(), 'loamium-e2e-remote-'))
    try {
      const [remote, other] = [join(away, 'v.git'), join(away, 'other')]
      git('init', '-q', '--bare', '-b', 'main', remote)
      git('init', '-q', '-b', 'main', other)
      await writeFile(join(other, 'a.md'), '# 買い物\n\n豆乳を買う\n\nおわり\n')
      await writeFile(join(other, '会社のノート.md'), '# 会社\n')
      git('-C', other, 'add', '-A')
      git('-C', other, 'commit', '-qm', 'other')
      git('-C', other, 'push', '-q', remote, 'HEAD:main')

      const editor = await openNote('a.md')
      const sync = page.getByRole('dialog')
      await page.getByRole('button', { name: /^同期/ }).first().click()
      await sync.getByRole('button', { name: '同期先を決める' }).click()
      await sync.getByLabel('同期先の URL').fill(remote)
      await sync.getByRole('button', { name: 'つないで同期する' }).click()
      await sync.getByRole('button', { name: '違いを見て選ぶ' }).click()
      await sync.getByRole('button', { name: '両方残す' }).click()
      await sync.getByRole('button', { name: 'これに決める' }).click()
      await expect(sync.getByText(/ファイルを受け取り、手元の変更を送りました/)).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(editor).toContainText('豆乳を買う')
      await expect(editor).toContainText('牛乳を買う')
      expect(await vault.read('会社のノート.md')).toBe('# 会社\n')
      expect(git('-C', remote, 'show', 'main:a.md')).toBe(await vault.read('a.md'))
    } finally {
      await rm(away, { recursive: true, force: true })
    }
  })

  test('ほかの端末とぶつかったノートを、選んで直して送る', async ({ page, openNote, vault, vaultRoot }) => {
    const as = ['-c', 'user.name=t', '-c', 'user.email=t@example.com']
    const git = (...args: string[]): string => execFileSync('git', [...as, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    const away = await mkdtemp(join(tmpdir(), 'loamium-e2e-remote-'))
    try {
      const [remote, other] = [join(away, 'v.git'), join(away, 'other')]
      git('init', '-q', '--bare', '-b', 'main', remote)
      git('init', '-q', '-b', 'main', vaultRoot)
      git('-C', vaultRoot, 'remote', 'add', 'origin', remote)
      const editor = await openNote('a.md')
      const sync = page.getByRole('dialog')
      await page.getByRole('button', { name: /^同期/ }).first().click()
      await sync.getByRole('button', { name: '今すぐ同期' }).click()
      await expect(sync.getByText('変更を送りました')).toBeVisible()

      git('clone', '-q', remote, other)
      await writeFile(join(other, 'a.md'), '# 買い物\n\n牛乳を 2 本買う\n\nおわり\n')
      git('-C', other, 'commit', '-qam', 'other')
      git('-C', other, 'push', '-q', 'origin', 'HEAD:main')
      await vault.write('a.md', '# 買い物\n\n豆乳を買う\n\nおわり\n')
      await expect(editor).toContainText('豆乳')

      await sync.getByRole('button', { name: '今すぐ同期' }).click()
      await sync.getByRole('button', { name: '違いを見て選ぶ' }).click()
      // 選ぶ欄の中に絞る。まだ開いていない間は、後ろの「同期先を変える」も同じ名前で始まる
      await sync.getByRole('group', { name: '1 か所目' }).getByRole('button', { name: /^同期先/ }).click()
      await sync.getByRole('button', { name: 'これに決める' }).click()
      await expect(sync.getByRole('button', { name: '違いを見て選ぶ' })).toBeHidden()
      await expect(sync.getByText(/受け取りました|送りました/)).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(editor).toContainText('牛乳を 2 本買う')
      expect(await vault.read('a.md')).toBe('# 買い物\n\n牛乳を 2 本買う\n\nおわり\n')
      expect(git('-C', remote, 'show', 'main:a.md')).toContain('2 本')
    } finally {
      await rm(away, { recursive: true, force: true })
    }
  })
})

test('まっさらな vault に機能ガイドを入れて開き、消したものだけを戻す', async ({ page, vault, vaultRoot }) => {
  await vault.write('system/templates/journal.md', '# 自分の雛形 {{date}}\n')
  await page.goto('/')
  const first = page.getByRole('button', { name: '機能ガイドを入れて開く' })
  await first.click()
  await expect(page.locator('.ProseMirror')).toContainText('Loamium 機能サンプル集')
  await expect(first).toBeHidden()
  expect(vault.has('samples/機能ガイド/タスク.md')).toBe(true)
  expect(vault.has('system/commands/todo-add.yaml')).toBe(true)
  expect(await vault.read('system/templates/journal.md')).toBe('# 自分の雛形 {{date}}\n')

  // 消したものだけが、設定の画面から戻る
  await rm(join(vaultRoot, 'samples/機能ガイド/タスク.md'))
  await page.getByRole('button', { name: '設定', exact: true }).click()
  await page.locator('.settings-nav').getByRole('button', { name: '機能ガイド' }).click()
  await page.getByRole('button', { name: '足りない 1 個を入れる' }).click()
  await expect(page.getByText('1 個を入れました')).toBeVisible()
  expect(vault.has('samples/機能ガイド/タスク.md')).toBe(true)
  await page.keyboard.press('Control+k')
  await page.keyboard.type('>機能ガイド')
  await expect(page.locator('.palette-item', { hasText: '機能ガイドを開く' })).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(page.locator('.ProseMirror')).toContainText('Loamium 機能サンプル集')
})

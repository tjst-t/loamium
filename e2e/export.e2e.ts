import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { expect, test } from './harness'

/** ノートの書き出し (task #36)。作るのは本物のサーバーと、入っている Chrome */
test.use({
  notes: {
    '資料/計画.md': '# 計画\n\n本文 ==大事== $x^2$\n\n```mermaid\ngraph TD; はじめ-->おわり\n```\n\n![[無い図.png]]\n',
  },
})

test('ツリーのメニューから PDF に書き出す。打ったばかりの文も入る', async ({ page, openNote, vault }) => {
  const body = await openNote('資料/計画.md')
  await body.getByText('本文').click()
  await page.keyboard.press('End')
  await page.keyboard.type('いま足した')
  await page.getByRole('button', { name: '計画 の操作' }).click()
  await page.getByRole('menuitem', { name: '書き出す…' }).click()

  const dialog = page.getByRole('dialog', { name: 'ノートを書き出す' })
  await expect(dialog.getByText('無い図.png')).toBeVisible()
  const saved = page.waitForEvent('download')
  await dialog.getByRole('button', { name: '書き出す' }).click()
  const file = await saved
  expect(file.suggestedFilename()).toBe('計画.pdf')
  expect((await readFile(await file.path())).subarray(0, 5).toString()).toBe('%PDF-')
  await expect(dialog).toBeHidden()
  expect(await vault.read('資料/計画.md')).toContain('いま足した')
})

test('HTML は、それだけで図と数式まで出る', async ({ page, openNote, context }) => {
  await openNote('資料/計画.md')
  await page.keyboard.press('Control+k')
  await page.getByPlaceholder(/検索|ノート/).last().fill('>書き出す')
  await expect(page.locator('.palette-item', { hasText: 'ノートを書き出す' })).toBeVisible()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'ノートを書き出す' })
  await dialog.getByRole('radio', { name: 'HTML' }).click()
  const saved = page.waitForEvent('download')
  await dialog.getByRole('button', { name: '書き出す' }).click()
  const target = test.info().outputPath('note.html')
  await (await saved).saveAs(target)

  const reader = await context.newPage()
  const asked: string[] = []
  const wrong: string[] = []
  reader.on('request', (request) => { if (!/^(file|data):/.test(request.url())) asked.push(request.url()) })
  reader.on('console', (message) => { if (message.type() === 'error') wrong.push(message.text()) })
  await reader.goto(pathToFileURL(target).href)
  await expect(reader.locator('.diagram svg')).toContainText('おわり')
  await expect(reader.locator('mark')).toHaveText('大事')
  expect(await reader.evaluate(() => document.fonts.check('16px KaTeX_Math'))).toBe(true)
  await expect(reader.getByText('見つかりません: 無い図.png')).toBeVisible()
  expect([asked, wrong]).toEqual([[], []])
})

test('PDF を作れないサーバーでは、ブラウザの印刷へ渡す', async ({ page, openNote }) => {
  await page.route('**/api/export/check*', (route) => route.fulfill({ json: { pdf: false, missing: [], remote: [] } }))
  // 枠の中の印刷も、ここを通る。図まで描けてから呼ばれること
  await page.addInitScript(() => {
    window.print = () => { window.top?.postMessage({ printed: document.querySelector('.diagram svg')?.textContent ?? '' }, '*') }
    window.addEventListener('message', (event) => {
      const said = (event.data as { printed?: string } | null)?.printed
      if (said !== undefined) document.title = `印刷: ${said}`
    })
  })
  await openNote('資料/計画.md')
  await page.getByRole('button', { name: '計画 の操作' }).click()
  await page.getByRole('menuitem', { name: '書き出す…' }).click()
  await page.getByRole('button', { name: '印刷の画面を開く' }).click()
  await expect(page).toHaveTitle(/印刷: .*おわり/)
})

import { expect, test } from './harness'

/** ファイルの一覧 (task #21) */
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="teal"/></svg>'
test.use({
  notes: {
    'はじめ.md': '# はじめ\n\n本文\n',
    '資料/計画.md': '# 計画\n\n計画の本文 [[はじめ]]\n',
    '資料/表/売上.csv': '月,額\n1月,100\n',
  },
})

test('フォルダを辿り、ノートと添付の中身を隣で見て、開く', async ({ page, openNote }) => {
  await openNote('はじめ.md')
  await page.getByRole('button', { name: '一覧で見る' }).click()
  const table = page.getByRole('table', { name: 'ファイルの一覧' })
  await table.getByRole('button', { name: '資料', exact: true }).click()
  await table.getByRole('button', { name: '計画', exact: true }).click()
  const preview = page.getByRole('complementary', { name: 'プレビュー' })
  await expect(preview).toContainText('計画の本文')

  await table.getByRole('button', { name: '表', exact: true }).click()
  await expect(preview).toBeHidden()
  await table.getByRole('button', { name: '売上.csv', exact: true }).click()
  await expect(preview.getByRole('cell', { name: '100' })).toBeVisible()
  await expect(preview).toContainText('資料/表/売上.csv')

  // 階層から戻り、行のダブルクリックで開く
  await page.getByRole('navigation', { name: 'フォルダの階層' }).getByRole('button', { name: '資料' }).click()
  await table.getByRole('button', { name: '計画', exact: true }).dblclick()
  await expect(page.locator('.ProseMirror[contenteditable="true"]')).toContainText('計画の本文')
})

test('絞り込みと並べ替え。外で増えたものと、消したものがすぐ映る', async ({ page, openNote, vault }) => {
  await openNote('はじめ.md')
  await page.getByRole('button', { name: '資料 の操作' }).click()
  await page.getByRole('menuitem', { name: '一覧で見る' }).click()
  const table = page.getByRole('table', { name: 'ファイルの一覧' })
  await page.getByRole('searchbox', { name: '名前で絞り込む' }).fill('.csv')
  await expect(page.getByRole('status').filter({ hasText: '件 ·' })).toContainText('1 件')

  await vault.write('資料/大きい.csv', `a,b\n${'1,2\n'.repeat(2000)}`)
  await expect(table.getByRole('button', { name: '大きい.csv', exact: true })).toBeVisible()
  await table.getByRole('button', { name: 'サイズ' }).click()
  await expect(table.locator('tbody tr').first()).toContainText('大きい.csv')
  await table.getByRole('button', { name: 'サイズ' }).click()
  await expect(table.locator('tbody tr').first()).toContainText('売上.csv')

  await table.getByRole('button', { name: '大きい.csv の操作' }).click()
  await page.getByRole('menuitem', { name: '削除…' }).click()
  await page.getByRole('button', { name: '削除する' }).click()
  await expect(table.getByRole('button', { name: '大きい.csv', exact: true })).toHaveCount(0)
  expect(vault.has('資料/大きい.csv')).toBe(false)
})

test.describe('スマホ', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })
  test('添付は一覧の代わりに出て、閉じると戻る。ノートはそのまま開く', async ({ page, openNote, vault }) => {
    await vault.write('図.svg', SVG)
    await openNote('はじめ.md')
    await page.getByRole('button', { name: 'ノートを開く' }).click()
    await page.getByRole('button', { name: '一覧で見る' }).click()
    const table = page.getByRole('table', { name: 'ファイルの一覧' })
    await table.getByRole('button', { name: '図.svg', exact: true }).click()
    await expect(page.getByRole('img', { name: '図.svg' })).toBeVisible()
    await expect(table).toBeHidden()
    await page.getByRole('button', { name: 'プレビューを閉じる' }).click()
    await expect(table).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
    await table.getByRole('button', { name: '資料', exact: true }).click()
    await table.getByRole('button', { name: '計画', exact: true }).click()
    await expect(page.locator('.ProseMirror[contenteditable="true"]')).toContainText('計画の本文')
  })
})

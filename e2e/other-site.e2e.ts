import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, test } from './harness'

test.use({ notes: { 'index.md': '# 入口\n' } })

test('ほかのサイトの画面からは、手元のノートを書けない', async ({ page, vault, baseURL }) => {
  const target = baseURL ?? ''
  expect(target).not.toBe('')
  const site = createServer((_req, res) => {
    res.setHeader('content-type', 'text/html')
    res.end(`<form method="post" enctype="text/plain" action="${target}/api/notes/form.md"><input name="a" value="b"></form>`)
  })
  await new Promise<void>((resolve) => { site.listen(0, '127.0.0.1', resolve) })
  try {
    // localhost と 127.0.0.1 は、ブラウザから見れば別のサイト
    const host = new URL(target).hostname === 'localhost' ? '127.0.0.1' : 'localhost'
    await page.goto(`http://${host}:${(site.address() as AddressInfo).port}/`)
    await page.evaluate(async (url) => {
      await fetch(`${url}/api/notes/fetch.md`, { method: 'POST', mode: 'no-cors', body: 'x' }).catch(() => null)
    }, target)
    const answer = page.waitForResponse((res) => res.url().endsWith('/api/notes/form.md'))
    await page.evaluate(() => { document.querySelector('form')?.submit() })
    expect((await answer).status()).toBe(403)
    expect(vault.has('fetch.md')).toBe(false)
    expect(vault.has('form.md')).toBe(false)
  } finally {
    site.closeAllConnections()
    site.close()
  }
})

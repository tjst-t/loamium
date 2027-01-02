import { defineConfig } from '@playwright/test'

/**
 * 本物のブラウザで主要な操作を確かめる (task #68)。`make e2e` で動かす。
 *
 * ブラウザは入っている Chrome を使う (CI の ubuntu-latest にも入っている)。
 * 別のものを使うときは E2E_CHANNEL に渡す (例: chromium / msedge)。
 */
export default defineConfig({
  testDir: 'e2e',
  testMatch: '*.e2e.ts',
  globalSetup: './e2e/build-ui.ts',
  outputDir: 'reports/e2e',
  // サーバーも 1 件ごとに起こすので、並べすぎるとメモリが足りなくなる
  workers: 2,
  fullyParallel: true,
  // やり直して通ったことにしない。揺れるなら、待ち方か本体を直す
  retries: 0,
  forbidOnly: process.env['CI'] !== undefined,
  timeout: 30_000,
  // CI では、落ちたテストと理由を実行の画面にも出す (ログはログインしないと読めない)
  reporter: process.env['CI'] === undefined ? 'list' : [['list'], ['github']],
  use: {
    channel: process.env['E2E_CHANNEL'] ?? 'chrome',
    viewport: { width: 1280, height: 800 },
    locale: 'ja-JP',
    timezoneId: 'Asia/Tokyo',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
})

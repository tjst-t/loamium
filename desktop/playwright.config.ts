import { defineConfig } from '@playwright/test'

/** 詰めたアプリを本当に起こして確かめる (task #47)。`make desktop-e2e` */
export default defineConfig({
  testDir: 'e2e',
  testMatch: '*.e2e.ts',
  outputDir: '../reports/desktop',
  workers: 1,
  retries: 0,
  timeout: 90_000,
  reporter: process.env['CI'] === undefined ? 'list' : [['list'], ['github']],
})

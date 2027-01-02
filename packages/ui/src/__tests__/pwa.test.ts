import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ui = join(process.cwd(), 'packages/ui')
const read = (path: string): string => readFileSync(join(ui, path), 'utf8')

interface Icon { src: string; sizes: string; type: string; purpose: string }

describe('アプリとして入れるためのファイル', () => {
  const manifest = JSON.parse(read('public/manifest.webmanifest')) as { icons: Icon[] }

  it('PNG のアイコンは、書いてある大きさのファイルがある', () => {
    const png = manifest.icons.filter((icon) => icon.type === 'image/png')
    expect(png.map((icon) => icon.purpose)).toContain('maskable')
    for (const icon of png) {
      const bytes = readFileSync(join(ui, 'public', icon.src))
      expect(`${String(bytes.readUInt32BE(16))}x${String(bytes.readUInt32BE(20))}`, icon.src).toBe(icon.sizes)
    }
  })

  it('端末の上のバーの色は、画面の上端の色とそろっている', () => {
    const panels = [...read('src/styles.css').matchAll(/--panel: (#\w+);/g)].map((match) => match[1])
    const bars = [...read('index.html').matchAll(/name="theme-color" content="(#\w+)"/g)].map((match) => match[1])
    expect(bars).toEqual(panels)
  })

  it('つながらないときの画面は、ほかのファイルを読まない', () => {
    expect(read('public/offline.html')).not.toMatch(/\b(?:src|href)=|url\(|@import/)
  })
})

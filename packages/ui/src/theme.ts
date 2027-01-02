/**
 * 画面の明るさ (task #87)。**どちらの色で描くかはここで 1 つに決めて** `<html data-theme>` に書き、
 * CSS はそれだけを見る。選んだものはこの端末にも憶え、次に開いたときは描き始める前に使う (`index.html`)。
 */
export type ThemeChoice = 'system' | 'light' | 'dark'

/** ⚠️ `index.html` と `offline.html` も同じ名前で読む */
export const THEME_KEY = 'loamium.theme'

let choice: ThemeChoice = 'system'
const listeners = new Set<() => void>()
const prefersDark = (): MediaQueryList => window.matchMedia('(prefers-color-scheme: dark)')

function paint(): void {
  const next = choice === 'system' ? (prefersDark().matches ? 'dark' : 'light') : choice
  // 端末の上のバーの色。明るい用と暗い用の 2 つがあり、選んだほうだけを効かせる
  for (const scheme of ['light', 'dark']) {
    document.querySelector(`meta[name="theme-color"][data-scheme="${scheme}"]`)
      ?.setAttribute('media', choice === 'system' ? `(prefers-color-scheme: ${scheme})` : scheme === choice ? 'all' : 'not all')
  }
  if (document.documentElement.dataset['theme'] === next) return
  document.documentElement.dataset['theme'] = next
  for (const listener of listeners) listener()
}

/** 憶えているもので始めて、端末の設定が変わったら付いていく */
export function startTheme(): void {
  const stored = window.localStorage.getItem(THEME_KEY)
  choice = stored === 'light' || stored === 'dark' ? stored : 'system'
  prefersDark().addEventListener('change', paint)
  paint()
}

export function setTheme(next: ThemeChoice): void {
  choice = next
  if (next === 'system') window.localStorage.removeItem(THEME_KEY)
  else window.localStorage.setItem(THEME_KEY, next)
  paint()
}

/** いま描いている色 */
export const shownTheme = (): string => document.documentElement.dataset['theme'] ?? 'light'

/** 色が替わったら呼ぶ。CSS の変数を使わずに色を焼き込むもの (Mermaid の図) のため */
export function onThemeChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

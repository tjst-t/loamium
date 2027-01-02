import { fileURLToPath } from 'node:url'
import { build } from 'vite'

export const uiRoot = fileURLToPath(new URL('../packages/ui', import.meta.url))
/** 配っている packages/ui/dist は触らない */
export const uiDist = fileURLToPath(new URL('../dist/ui-e2e', import.meta.url))

/** 配るものと同じ作り方をした画面で確かめる。始めに 1 回だけ作る */
export default async function buildUi(): Promise<void> {
  await build({
    root: uiRoot,
    configFile: `${uiRoot}/vite.config.ts`,
    logLevel: 'error',
    build: { outDir: uiDist, emptyOutDir: true, chunkSizeWarningLimit: 10_000 },
  })
}

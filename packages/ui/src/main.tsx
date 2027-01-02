import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import '@milkdown/kit/prose/view/style/prosemirror.css'
import '@milkdown/kit/prose/tables/style/tables.css'
import './styles.css'
import { startTheme } from './theme'
import { startWindowFrame } from './window-frame'

startTheme()
startWindowFrame()

const el = document.getElementById('root')
if (!el) throw new Error('#root not found')
createRoot(el).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

// つながらないときの画面のため。開発サーバーでは入れない。入らなくても (http で開いたときなど) ふつうに使える
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch((error: unknown) => { console.warn('Service Worker を登録できません', error) })
}

import { contextBridge, ipcRenderer } from 'electron'

/**
 * 枠なしの窓 (task #92) のために、画面へ渡す 2 つだけ。画面の側は packages/ui/src/window-frame.ts。
 * ノートやサーバーに触る口はここに足さない
 */
contextBridge.exposeInMainWorld('loamiumWindow', {
  showMenu: (x: number, y: number) => { ipcRenderer.send('window:menu', x, y) },
  setColors: (symbol: string, background: string) => { ipcRenderer.send('window:colors', symbol, background) },
})

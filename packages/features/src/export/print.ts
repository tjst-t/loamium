/** 図を描き終わるのを待つ上限。描けない図があっても印刷には進む */
const WAIT_MS = 20_000

/** 書き出した HTML を、見えない枠で開いてブラウザの印刷へ渡す (PDF を作れないサーバーのとき) */
export async function printHtml(html: string): Promise<void> {
  document.querySelector('.export-frame')?.remove()
  const frame = document.createElement('iframe')
  frame.className = 'export-frame'
  frame.title = '印刷するノート'
  const loaded = new Promise<void>((resolve) => { frame.addEventListener('load', () => { resolve() }, { once: true }) })
  frame.srcdoc = html
  document.body.append(frame)
  await loaded
  const inner = frame.contentWindow
  if (inner === null) throw new Error('印刷の画面を開けませんでした')
  const until = Date.now() + WAIT_MS
  while (inner.document.documentElement.dataset['drawing'] !== undefined && Date.now() < until) {
    await new Promise((resolve) => { setTimeout(resolve, 50) })
  }
  // 印刷の画面が閉じるまで枠を残す (先に消すと白紙になる)
  inner.addEventListener('afterprint', () => { frame.remove() })
  inner.focus()
  inner.print()
}

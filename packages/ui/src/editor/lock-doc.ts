import { $prose } from '@milkdown/kit/utils'
import { Plugin } from '@milkdown/kit/prose/state'

/** ファイルの中身に合わせる変更に付ける印。これだけは通す */
export const ALLOW_LOCKED = 'loamium/allow-locked'

/**
 * 本文を変えられなくする (サーバーが書き込みを許していないとき)。
 * `editable` だけだと、チェックボックスや部品の中のボタンからの変更が通ってしまうので、変更そのものを断る。
 * 見出しの `id` のように、プラグインが付ける属性は通す (ファイルの中身は変わらない)。
 */
export const lockDoc = [$prose(() => new Plugin({
  view: ({ dom }) => {
    // チェックボックスは、変更を断ってもブラウザが見た目だけ切り替えてしまう
    const keep = (event: MouseEvent): void => {
      if (!(event.target instanceof HTMLInputElement) || event.target.type !== 'checkbox') return
      event.preventDefault()
      event.stopPropagation()
    }
    dom.addEventListener('click', keep, { capture: true })
    return { destroy: () => { dom.removeEventListener('click', keep, { capture: true }) } }
  },
  props: { editable: () => false },
  filterTransaction: (tr) => !tr.docChanged || tr.getMeta(ALLOW_LOCKED) === true || tr.getMeta('addToHistory') === false,
}))].flat()

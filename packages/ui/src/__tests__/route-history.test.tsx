// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useRoute, type Route } from '../route'

let root: Root
let route: Route

function Probe(): null {
  route = useRoute()
  return null
}

const mount = async (): Promise<void> => {
  root = createRoot(document.createElement('div'))
  await act(async () => { root.render(<Probe />) })
}
const go = async (move: () => void): Promise<void> => {
  await act(async () => {
    const settled = new Promise((resolve) => { window.addEventListener('popstate', resolve, { once: true }) })
    move()
    await settled
  })
}

describe('戻る/進むが効くか', () => {
  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    window.sessionStorage.clear()
    window.history.replaceState(null, '', '/')
  })
  afterEach(async () => { await act(async () => { root.unmount() }) })

  it('開いた直後はどちらも効かない。前に開いていた「先」を引きずらない', async () => {
    window.sessionStorage.setItem('loamium.history-last', '5')
    await mount()
    expect([route.canBack, route.canForward]).toEqual([false, false])
  })

  it('開くと戻れ、戻ると進め、途中から開くと先は消える', async () => {
    await mount()
    await act(async () => { route.navigate('a.md') })
    await act(async () => { route.navigate('b.md') })
    expect([route.canBack, route.canForward]).toEqual([true, false])
    await go(() => { window.history.back() })
    expect([route.path, route.canBack, route.canForward]).toEqual(['a.md', true, true])
    await act(async () => { route.navigate('c.md') })
    expect(route.canForward).toBe(false)
  })

  it('再読み込みしても「先」を憶えている', async () => {
    await mount()
    await act(async () => { route.navigate('a.md') })
    await go(() => { window.history.back() })
    await act(async () => { root.unmount() })
    await mount()
    expect(route.canForward).toBe(true)
  })
})

/** 行のメニューの出し方: 右クリックと長押し */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { ContextMenu, useMenuTrigger, type MenuPoint } from '../components/ContextMenu'

let host: HTMLDivElement
let root: Root
let opened: MenuPoint[]
let clicks: number
let closed: number

function Row(): React.JSX.Element {
  const trigger = useMenuTrigger((at) => { opened.push(at) })
  return <div className="row" {...trigger}><button type="button" onClick={() => { clicks += 1 }}>行</button></div>
}
const button = (): HTMLButtonElement => {
  const found = host.querySelector('button')
  if (found === null) throw new Error('行が無い')
  return found
}
const fire = (type: string, init: Record<string, unknown> = {}, on: Element = button()): void => {
  act(() => { on.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 30, clientY: 40, ...init }), { pointerType: init['pointerType'] ?? 'touch' })) })
}
const wait = (ms: number): void => { act(() => { vi.advanceTimersByTime(ms) }) }

beforeEach(() => {
  vi.useFakeTimers()
  opened = []
  clicks = 0
  closed = 0
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  act(() => { root.render(<Row />) })
})
afterEach(() => {
  act(() => { root.unmount() })
  host.remove()
  vi.useRealTimers()
})

describe('useMenuTrigger', () => {
  it('長押しでその場に開き、離したときのクリックは行に効かない。次のクリックは効く', () => {
    fire('pointerdown')
    wait(500)
    expect(opened).toEqual([{ x: 30, y: 40 }])
    fire('pointerup')
    fire('click')
    expect(clicks).toBe(0)
    wait(60)
    fire('click')
    expect(clicks).toBe(1)
  })

  it('短いタップ・指が動いたとき・スクロールに取られたとき・マウスの長押しでは開かない', () => {
    fire('pointerdown')
    wait(200)
    fire('pointerup')
    fire('click')
    wait(500)
    expect(clicks).toBe(1)
    fire('pointerdown')
    fire('pointermove', { clientY: 60 })
    wait(600)
    fire('pointerdown')
    fire('pointercancel')
    wait(600)
    fire('pointerdown', { pointerType: 'mouse' })
    wait(600)
    expect(opened).toEqual([])
  })

  it('長押しのあとに contextmenu も来る端末で、二重に開かない (どちらが先でも)', () => {
    fire('pointerdown')
    wait(500)
    fire('contextmenu')
    fire('pointerup')
    expect(opened).toHaveLength(1)
    fire('pointerdown')
    wait(400)
    fire('contextmenu')
    wait(400)
    expect(opened).toHaveLength(2)
  })
})

describe('ContextMenu の背景', () => {
  it('指の contextmenu では閉じず、右クリックでは閉じる', () => {
    act(() => { root.render(<ContextMenu at={{ x: 0, y: 0 }} label="操作" items={[]} onClose={() => { closed += 1 }} />) })
    const backdrop = document.querySelector('.menu-backdrop')
    if (backdrop === null) throw new Error('背景が無い')
    fire('contextmenu', {}, backdrop)
    expect(closed).toBe(0)
    fire('contextmenu', { pointerType: 'mouse' }, backdrop)
    expect(closed).toBe(1)
  })
})

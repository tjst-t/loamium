/** @vitest-environment node */
import { describe, it, expect } from 'vitest'
import { PathLock } from '../path-lock'

const tick = (): Promise<void> => new Promise((r) => { setTimeout(r, 5) })

/** 走った順を記録する */
async function trace(jobs: string[][]): Promise<string[]> {
  const lock = new PathLock()
  const log: string[] = []
  await Promise.all(jobs.map((paths) => lock.run(paths, async () => {
    log.push(`+${paths.join()}`)
    await tick()
    log.push(`-${paths.join()}`)
  })))
  return log
}

describe('PathLock', () => {
  it('同じパスは順番に、別のパスは並べて走る', async () => {
    expect(await trace([['a'], ['a']])).toEqual(['+a', '-a', '+a', '-a'])
    expect((await trace([['a'], ['ab']])).slice(0, 2)).toEqual(['+a', '+ab'])
  })

  it('フォルダと中身はぶつかる', async () => {
    expect(await trace([['d/x.md'], ['d'], ['d/y.md']]))
      .toEqual(['+d/x.md', '-d/x.md', '+d', '-d', '+d/y.md', '-d/y.md'])
  })

  it('空のパス (vault 全体) は、どれともぶつかる', async () => {
    expect(await trace([['a.md'], [''], ['d/b.md']])).toEqual(['+a.md', '-a.md', '+', '-', '+d/b.md', '-d/b.md'])
  })

  it('逆向きの移動が同時に来ても固まらない', async () => {
    expect(await trace([['a', 'b'], ['b', 'a']])).toHaveLength(4)
  })

  it('失敗しても後ろは続く', async () => {
    const lock = new PathLock()
    const failed = lock.run(['a'], () => Promise.reject(new Error('x')))
    const next = lock.run(['a'], () => Promise.resolve(1))
    await expect(failed).rejects.toThrow('x')
    expect(await next).toBe(1)
  })
})

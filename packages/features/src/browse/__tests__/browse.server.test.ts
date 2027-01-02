import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from 'cordis'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '@loamium/server/src/app'
import { browseApi, type BrowseResult } from '../contract'

let root: string
let ctx: Context
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'loamium-browse-test-'))
  ctx = await createApp({ vaultRoot: root, port: 0, hostname: '127.0.0.1', logLevel: 0 })
  await ctx.vault.write('a.md', '# a\n')
  await ctx.vault.write('案件/計画.md', 'x\n')
  await ctx.vault.write('案件/A/表.csv', 'x,y')
  await ctx.vault.createFolder('空')
})
afterEach(async () => {
  await ctx.fiber.dispose()
  await rm(root, { recursive: true, force: true })
})

const get = (folder?: string, deep?: boolean): Promise<Response> =>
  Promise.resolve(ctx.http.fetch(new Request(`http://x${browseApi.list(folder, deep)}`)))
const read = async (folder?: string, deep?: boolean): Promise<BrowseResult> => (await get(folder, deep)).json() as Promise<BrowseResult>

describe('GET /api/browse', () => {
  it('直下のノートと添付を、大きさと更新日時つきで返す。空のフォルダも出る', async () => {
    const top = await read()
    expect(top.folders).toEqual([{ path: '案件', files: 2 }, { path: '空', files: 0 }])
    expect(top.files).toEqual([{ path: 'a.md', type: 'note', size: 4, mtime: expect.stringMatching(/^\d{4}-.*Z$/) as string }])
    const inside = await read('案件')
    expect([inside.folder, inside.folders, inside.files.map(({ path }) => path)]).toEqual(['案件', [{ path: '案件/A', files: 1 }], ['案件/計画.md']])
  })

  it('deep なら下の階層まで', async () => {
    const all = await read('案件', true)
    expect(all.files.map(({ path, type }) => `${type}:${path}`).sort()).toEqual(['file:案件/A/表.csv', 'note:案件/計画.md'].sort())
    expect((await read('', true)).folders.map(({ path }) => path).sort()).toEqual(['案件', '案件/A', '空'].sort())
  })

  it('無いフォルダとノートは 404、`.loamium` も無いものとして扱う。vault の外は断る', async () => {
    expect((await get('無い')).status).toBe(404)
    expect((await get('a.md')).status).toBe(404)
    expect((await get('../外')).status).toBe(400)
    expect((await get('.loamium')).status).toBe(404)
  })
})

import { COMMAND_DIR, parseCommand, CommandError, type Capability, type Command, type CommandAction } from '@loamium/shared'
import { agentGrants, openingSetting } from '@loamium/server/src/agent-scope'
import { CapabilityError, InputError, VaultNotFoundError } from '@loamium/server/src/errors'
import type { Context } from 'cordis'
import type { CommandSummary } from './contract'
import { filesOf, list } from './run'

/** スマートコマンドの定義を書く・消す。REST・エージェントツール・CLI はすべてここを通る */

/** その手順を自分でするなら要る権限。`agent-run` は人だけが書ける */
function needsOf(action: CommandAction): readonly Capability[] | null {
  switch (action.kind) {
    case 'journal-append': return ['journal_append']
    case 'note-append': return action.create ? ['note_edit', 'note_create'] : ['note_edit']
    case 'note-create': return ['note_create']
    case 'template-instantiate': return ['template_write']
    case 'prop-set':
    case 'note-patch': return ['note_edit']
    case 'agent-run': return null
  }
}

/**
 * エージェントには、**自分に付いている権限でできることしか書かせない**。
 * 書けると、自分で実行するか人に実行してもらうことで、付けられていない権限を使えてしまう
 */
async function assertWithinGrants(ctx: Context, command: Command, path: string): Promise<void> {
  const granted = agentGrants()
  if (granted === undefined) return
  for (const { action } of command.steps) {
    const needs = needsOf(action)
    const missing = needs?.filter((id) => !granted.includes(id)) ?? []
    if (needs !== null && missing.length === 0) continue
    await ctx.vault.refuse('save_command', path, new CapabilityError(needs === null
      ? 'AI に任せる手順 (agent-run) は、エージェントからは書けません。定義の案を見せて、人に書いてもらってください'
      : `${action.kind} の手順を書くには ${missing.join('、')} の権限も要ります`))
  }
}

/** 読めない定義は書かない。今あるものは `overwrite` のときだけ書き換える */
export async function save(ctx: Context, given: string, source: string, overwrite: boolean): Promise<CommandSummary> {
  const id = given.trim().normalize('NFC').replace(/\.ya?ml$/i, '')
  if (id === '') throw new InputError('id_required', 'スマートコマンドの id を指定してください')
  const current = (await filesOf(ctx)).find((file) => file.id === id)?.path
  // .yml で書かれているものは、そのファイルを書き換える (2 つにしない)
  const path = current ?? `${COMMAND_DIR}/${id}.yaml`
  let command: Command
  try {
    command = parseCommand(id, source)
  } catch (error: unknown) {
    if (error instanceof CommandError) throw new InputError('invalid_command', error.message)
    throw error
  }
  await assertWithinGrants(ctx, command, path)
  await openingSetting(`${COMMAND_DIR}/`, async () => {
    if (overwrite) await ctx.vault.write(path, source)
    else await ctx.vault.create(path, source)
  })
  const saved = (await list(ctx)).find((item) => item.path === path)
  return saved ?? { id, name: command.name, path, params: command.params }
}

export async function remove(ctx: Context, id: string): Promise<{ id: string; removed: true }> {
  const wanted = id.normalize('NFC')
  const found = (await ctx.vault.listFiles()).map((file) => file.path)
    .filter((path) => path.startsWith(`${COMMAND_DIR}/`) && /\.ya?ml$/i.test(path))
    .filter((path) => path.slice(COMMAND_DIR.length + 1).replace(/\.ya?ml$/i, '').normalize('NFC') === wanted)
  if (found.length === 0) throw new VaultNotFoundError(`スマートコマンドが見つかりません: ${id}`)
  // .yaml と .yml の両方があれば両方。片方だけだと、隠れていたほうが出てくる
  await openingSetting(`${COMMAND_DIR}/`, async () => { for (const path of found) await ctx.vault.remove(path) })
  return { id, removed: true }
}

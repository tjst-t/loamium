import {
  fillTemplate, missingVars, parseTemplate, templateProblem, templateScope, TEMPLATE_DIR, type Template, type TemplateInput,
} from '@loamium/shared'
import { InputError, VaultNotFoundError } from '@loamium/server/src/errors'
import { checkOptions, optionsOf } from '@loamium/server/src/field-options'
import type { Context } from 'cordis'
import type { OptionsResponse, TemplateSummary } from './contract'

/**
 * テンプレートからのノート作成 (task #23)。
 * 中身の解決は shared の `template.ts` にあり、ここは vault との橋渡しだけをする。
 * REST・エージェントツール・CLI・スマートコマンドはすべてここを通る。
 */

function pathOf(ctx: Context, name: string): string {
  const wanted = `${TEMPLATE_DIR}/${name}.md`.normalize('NFC')
  // 索引から選ぶ。名前に `..` を書いて、ほかのノートを読ませない
  const path = ctx.noteIndex.paths().find((item) => item.normalize('NFC') === wanted)
  if (path === undefined) throw new VaultNotFoundError(`テンプレートが見つかりません: ${name}`)
  return path
}

async function load(ctx: Context, name: string): Promise<{ template: Template; content: string }> {
  const content = await ctx.vault.read(pathOf(ctx, name))
  return { template: parseTemplate(name, content), content }
}

export async function list(ctx: Context): Promise<TemplateSummary[]> {
  const names = ctx.noteIndex.paths()
    .filter((path) => path.startsWith(`${TEMPLATE_DIR}/`))
    .map((path) => path.slice(TEMPLATE_DIR.length + 1).replace(/\.md$/, ''))
    .sort((a, b) => a.localeCompare(b, 'ja'))
  const templates = await Promise.all(names.map((name) => load(ctx, name).then(({ template, content }): TemplateSummary => {
    const problem = templateProblem(content)
    return problem === undefined ? template : { ...template, problem }
  }, () => null)))
  // ジャーナル用は、その日を開いたときに自動で使われる。選んで作るものではない
  return templates.filter((item) => item !== null).filter((item) => item.name !== 'journal' || item.target !== null)
}

export async function options(ctx: Context, name: string, varName: string, input: TemplateInput): Promise<OptionsResponse> {
  const { template } = await load(ctx, name)
  return optionsOf(ctx, template.vars, varName, templateScope(template, input, new Date()))
}

export async function instantiate(ctx: Context, name: string, input: TemplateInput): Promise<{ path: string }> {
  const { template, content } = await load(ctx, name)
  const scope = templateScope(template, input, new Date())
  const missing = missingVars(template, scope.vars)
  if (missing.length > 0) {
    throw new InputError('missing_vars', `値が要る変数があります: ${missing.join('、')}`, missing)
  }
  await checkOptions(ctx, template.vars, scope)
  const filled = fillTemplate(template, content, scope)
  return { path: await ctx.vault.createNumbered(filled.path, filled.content) }
}

/** テンプレートそのものを書く。**設定が読めないものは書かない。** 今あるものは `overwrite` のときだけ書き換える */
export async function save(ctx: Context, given: string, content: string, overwrite: boolean): Promise<Template & { path: string }> {
  const name = given.trim().replace(/\.md$/i, '')
  if (name === '') throw new InputError('name_required', 'テンプレートの名前を指定してください')
  const problem = templateProblem(content)
  if (problem !== undefined) throw new InputError('invalid_template', problem)
  const path = `${TEMPLATE_DIR}/${name}.md`
  if (overwrite) await ctx.vault.write(path, content)
  else await ctx.vault.create(path, content)
  return { path, ...parseTemplate(name, content) }
}

export const remove = (ctx: Context, name: string): Promise<string> => ctx.vault.remove(pathOf(ctx, name))

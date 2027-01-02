import type { Template, TemplateInput } from '@loamium/shared'

/** テンプレート機能の REST 契約。**両側が import する**ので React も Node も含めない */
export type { Template }

/** `problem` = 設定が書いてあるのに読めない理由 (ただの雛形としては使える) */
export interface TemplateSummary extends Template { problem?: string }
export interface TemplateListResponse { templates: TemplateSummary[] }

export type CreateRequest = TemplateInput & { name: string }
export interface CreateResponse { path: string }

/** `vars` には、手前の変数の値を入れる (クエリに差し込む) */
export type OptionsRequest = TemplateInput & { name: string; var: string }
export interface OptionsResponse {
  options: string[]
  /** 多すぎて途中までしか入っていない */
  truncated: boolean
}

export const templatesApi = {
  list: (): string => '/api/templates',
  create: (): string => '/api/templates/instantiate',
  options: (): string => '/api/templates/options',
}

/**
 * 実行の前に聞く値 1 つ分。テンプレートの変数とスマートコマンドのパラメータで共通。
 * YAML から読む道具もここに置く (外へは型だけを出す)。
 */
export interface FieldSpec {
  name: string
  required: boolean
  label?: string
  default?: string
  options?: string[]
  /** 選択肢を集める `LIST` のクエリ (ADR-0031)。select なら候補だけ、それ以外は自由入力も可 */
  optionsQuery?: string
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** YAML が数や真偽に読んだものも文字に戻す。それ以外は無いものとして扱う */
export const textOf = (value: unknown): string | undefined =>
  (typeof value === 'string' ? value
    : typeof value === 'number' || typeof value === 'boolean' ? String(value) : undefined)

/** 名前が無ければ null。`type` は呼ぶ側が読む */
export function readField(raw: unknown): FieldSpec | null {
  if (!isRecord(raw)) return null
  const name = textOf(raw['name'])?.trim() ?? ''
  if (name === '') return null
  const found: FieldSpec = { name, required: raw['required'] === true }
  const label = textOf(raw['label'])
  if (label !== undefined) found.label = label
  const initial = textOf(raw['default'])
  if (initial !== undefined) found.default = initial
  const options = Array.isArray(raw['options']) ? raw['options'].map(textOf).filter((item) => item !== undefined) : []
  if (options.length > 0) found.options = options
  const query = textOf(raw['optionsQuery'])?.trim() ?? ''
  if (query !== '') found.optionsQuery = query
  return found
}

/** 必須なのに空の欄 */
export const missingFields = (fields: readonly FieldSpec[], values: Readonly<Record<string, string>>): string[] =>
  fields.filter((item) => item.required && (values[item.name] ?? '').trim() === '').map((item) => item.name)

import type { Property, PropertyDef } from '@loamium/shared'

/** properties 機能の REST 契約。**両側が import する**ので React も Node も含めない */
export type { PropertyKeyCount } from '@loamium/shared'

/** 種類と選択肢の定義を置く場所 (`properties:` の下)。タスクの語彙と同じファイル */
export const DEFS_PATH = 'system/settings.yaml'
/** 旧版の置き場所。`DEFS_PATH` に `properties:` が無い間だけ読む */
export const OLD_DEFS_PATH = '.loamium/property-types.json'

export interface PropertyTypes {
  types: Record<string, PropertyDef>
}

/** 1 キーの定義の書き換え。`type: null` で定義を消す (値の形から当てるのに戻る)。`options` を省くと今のまま */
export interface PropertyTypeChange {
  key: string
  type: PropertyDef['type'] | null
  options?: NonNullable<PropertyDef['options']>
}

export interface NoteProperties {
  path: string
  properties: Property[]
}

export const propertiesApi = {
  /** vault で使われているキー (補完に使う) */
  keys: (): string => '/api/properties/keys',
  /** そのノートのプロパティ */
  ofNote: (path: string): string => `/api/properties?path=${encodeURIComponent(path)}`,
  /** 1 つ書き換える (PUT) */
  edit: (): string => '/api/properties',
  /** キーごとの種類と選択肢。GET で全部、PUT で 1 キーだけ書き換える */
  types: (): string => '/api/property-types',
}

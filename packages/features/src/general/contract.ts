/** general 機能の REST 契約。**両側が import する**ので React も Node も含めない */

export const THEMES = ['system', 'light', 'dark'] as const

export interface GeneralSettings {
  /** 画面の明るさ。`system` は端末の設定に合わせる */
  theme: (typeof THEMES)[number]
  /** 「新規ノート」で最初に入るフォルダ。空文字は一番上、null は決めていない (最後に触ったフォルダ) */
  newNoteFolder: string | null
}

/** 変える (PUT)。渡したものだけが変わる */
export type GeneralChange = Partial<GeneralSettings>

export const generalApi = {
  settings: (): string => '/api/settings/general',
}

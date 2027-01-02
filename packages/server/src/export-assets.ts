import { packExportAssets } from './export-pack' with { type: 'macro' }

/** 書き出した HTML に埋め込む、数式の見た目と図を描くもの */
export const EXPORT_ASSETS = packExportAssets()

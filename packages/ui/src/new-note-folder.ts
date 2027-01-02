/**
 * 「新規ノート」で最初に入るフォルダ (task #87)。空文字は一番上、null は決めていない。
 * 決めるのは設定の機能、使うのはツリーで、互いを知らないのでここで受け渡す。
 */
let folder: string | null = null

export const newNoteFolder = (): string | null => folder
export const setNewNoteFolder = (next: string | null): void => { folder = next }

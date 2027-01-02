/**
 * エージェントに許す操作 (ADR-0015)。**独立に付け外しできる**単位で、ツールは必ずどれか 1 つに属する。
 * サーバー (強制) と UI (設定) が同じ一覧を見る。
 */
export const CAPABILITIES = [
  { id: 'read', label: '読み取り', hint: 'ノート・タグ・検索・クエリの結果を読む' },
  { id: 'journal_append', label: 'ジャーナルに追記', hint: '既存の行には触らない' },
  { id: 'note_create', label: 'ノートを作る', hint: 'ノートとフォルダ。上書きはしない' },
  { id: 'note_edit', label: 'ノートを直す', hint: '本文・プロパティ・タスクの変更と、移動・リネーム' },
  { id: 'note_delete', label: 'ノートを消す', hint: 'フォルダは中身ごと消える。元に戻せない' },
  { id: 'template_write', label: 'テンプレートから作る', hint: 'テンプレートを使って新しいノートを作る' },
  { id: 'template_edit', label: 'テンプレートを変える', hint: 'テンプレートそのものの作成・書き換え・削除' },
  { id: 'file_write', label: '添付ファイルを変える', hint: 'テキストの添付の作成と、添付の移動・削除' },
  { id: 'smartfolder_write', label: 'スマートフォルダを変える', hint: '定義の作成・更新・削除' },
  { id: 'command_run', label: 'スマートコマンドを実行', hint: 'コマンドに書かれた手順どおりに書き込む' },
  { id: 'command_write', label: 'スマートコマンドを変える', hint: '定義の作成・書き換え・削除。手順に書けるのは、付いている権限の範囲だけ' },
  { id: 'sync', label: '同期する', hint: '変更を同期先に送り、届いた変更を取り込む。同期先は変えられない' },
  { id: 'vault_format', label: 'vault 全体を整形', hint: '全部のノートの書き方を揃える' },
  { id: 'web', label: 'Web を調べる', hint: '検索して、公開されているページを読む' },
] as const

export type Capability = (typeof CAPABILITIES)[number]['id']

/** まとめて選ぶための組 */
export const PRESETS = [
  { id: 'read-only', label: '読み取りのみ', grants: ['read'] },
  { id: 'notes-rw', label: 'ノートの読み書き', grants: ['read', 'journal_append', 'note_create', 'note_edit'] },
  // Web は外へ送る口になるので、まとめては付かない。**1 つだけ選んで付けたときだけ** (ADR-0017)
  { id: 'full', label: 'Web 以外のすべて', grants: CAPABILITIES.map((item) => item.id).filter((id) => id !== 'web') },
] as const satisfies readonly { id: string; label: string; grants: readonly Capability[] }[]

/** 何も決めていないとき。**安全側** */
export const DEFAULT_GRANTS: readonly Capability[] = ['read']

/** Web を付けたときに見せる注意 (ADR-0017)。画面と CLI で同じ文を出す */
export const WEB_WARNING = 'ノートや Web ページに紛れ込んだ指示にエージェントが従うと、読んだノートの中身が外へ送られることがあります。'
  + '見せたくない場所は「見せない場所」に入れ、要るときだけ付けてください。'

/** 決まった順に並べ、重複を除く */
export function sortGrants(grants: Iterable<string>): Capability[] {
  const wanted = new Set(grants)
  return CAPABILITIES.map((item) => item.id).filter((id) => wanted.has(id))
}

/**
 * 設定や要求に書かれた権限を読む。プリセットの名前か、権限の名前の配列。
 *
 * - 書かれていなければ読み取りのみ
 * - 配列の中の知らない名前は捨てる (旧版の設定には、まだ無い機能の名前が入っている)。**増える側には倒れない**
 * - それ以外の形は null (呼ぶ側がエラーにする)
 */
export function parseGrants(raw: unknown): Capability[] | null {
  if (raw === undefined) return [...DEFAULT_GRANTS]
  if (typeof raw === 'string') {
    const preset = PRESETS.find((item) => item.id === raw)
    return preset === undefined ? null : [...preset.grants]
  }
  if (!Array.isArray(raw) || !raw.every((item): item is string => typeof item === 'string')) return null
  return sortGrants(raw)
}

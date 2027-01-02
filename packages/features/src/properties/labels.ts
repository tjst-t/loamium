import {
  Calendar, CheckSquare, CircleDot, FileText, Gauge, Hash, Link, List, ListChecks, Star, Tags, Type, type LucideIcon,
} from 'lucide-react'
import type { PropertyType } from '@loamium/shared'

export const TYPE_LABEL: Record<PropertyType, string> = {
  text: 'テキスト', number: '数値', date: '日付', boolean: '真偽', list: 'リスト', tags: 'タグ',
  select: '選択肢 (1 つ)', 'multi-select': '選択肢 (複数)', star: '星', progress: '進捗', url: 'URL', 'note-link': 'ノートリンク',
}
export const TYPE_ICON: Record<PropertyType, LucideIcon> = {
  text: Type, number: Hash, date: Calendar, boolean: CheckSquare, list: List, tags: Tags,
  select: CircleDot, 'multi-select': ListChecks, star: Star, progress: Gauge, url: Link, 'note-link': FileText,
}
/** 種類の欄で「決めた種類をやめる」を表す値 */
export const AUTO = 'auto'

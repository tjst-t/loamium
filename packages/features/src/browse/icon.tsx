import type { JSX } from 'react'
import { File, FileImage, FileMusic, FileText, FileVideo, Sheet, SquareChartGantt } from 'lucide-react'
import { attachmentKind } from '@loamium/shared'
import type { BrowseFile } from './contract'

/** 種別のアイコン。色は旧版と同じく、画像 = 緑 / PDF = 赤 / データ = 琥珀 */
export function KindIcon({ file }: { file: Pick<BrowseFile, 'path' | 'type'> }): JSX.Element {
  if (file.type === 'note') return <FileText size={15} />
  const kind = attachmentKind(file.path)
  if (kind === 'image') return <FileImage size={15} className="is-image" />
  if (kind === 'pdf') return <SquareChartGantt size={15} className="is-pdf" />
  if (kind === 'audio') return <FileMusic size={15} />
  if (kind === 'video') return <FileVideo size={15} />
  if (kind === 'csv' || kind === 'code' || kind === 'text') return <Sheet size={15} className="is-data" />
  return <File size={15} />
}

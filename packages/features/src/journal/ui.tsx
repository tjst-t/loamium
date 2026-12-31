import { useState, type JSX } from 'react'
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react'
import { defineUiFeature, useShell } from '@loamium/ui/src/feature'

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'] as const

const iso = (date: Date): string =>
  `${String(date.getFullYear())}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`

const parse = (date: string): Date => {
  const [y = 0, m = 1, d = 1] = date.split('-').map(Number)
  return new Date(y, m - 1, d)
}

const shift = (date: string, days: number): string => {
  const next = parse(date)
  next.setDate(next.getDate() + days)
  return iso(next)
}

/**
 * サイドバーのジャーナル入口。日付を押すと今日、‹ › で前後の日、カレンダーで好きな日へ。
 * 本文の上に別のバーを出すと、ノートとジャーナルで上端の高さが変わるのでここに置く。
 */
function JournalCard({ date, active, onGo }: {
  /** カードが指している日付 (YYYY-MM-DD) */
  date: string
  /** 今その日のジャーナルを開いているか */
  active: boolean
  /** 日付式 (YYYY-MM-DD / today) を渡して移動する */
  onGo: (date: string) => void
}): JSX.Element {
  const [picking, setPicking] = useState(false)
  const go = (next: string): void => { setPicking(false); onGo(next) }

  return (
    <section className="journal-card" aria-label="デイリージャーナル">
      <div className="journal-label">Daily Journal</div>
      <div className="journal-row">
        <button type="button" className="icon-button" aria-label="前の日" title="前の日" onClick={() => { go(shift(date, -1)) }}>
          <ChevronLeft size={16} />
        </button>
        <button type="button" className="journal-date" aria-current={active} title="今日のジャーナルを開く" onClick={() => { go('today') }}>
          {date}<span className="journal-weekday">{WEEKDAYS[parse(date).getDay()]}</span>
        </button>
        <button type="button" className="icon-button" aria-label="次の日" title="次の日" onClick={() => { go(shift(date, 1)) }}>
          <ChevronRight size={16} />
        </button>
        <button
          type="button"
          className="icon-button"
          aria-label="カレンダーから選ぶ"
          title="カレンダーから選ぶ"
          aria-expanded={picking}
          onClick={() => { setPicking((value) => !value) }}
        >
          <CalendarDays size={15} />
        </button>
      </div>
      {picking && <MonthGrid date={date} onPick={go} onClose={() => { setPicking(false) }} />}
    </section>
  )
}

/** 1 か月ぶんの日付。今日を塗り、開いている日を囲む */
function MonthGrid({ date, onPick, onClose }: {
  date: string
  onPick: (date: string) => void
  onClose: () => void
}): JSX.Element {
  const [month, setMonth] = useState(() => { const at = parse(date); return new Date(at.getFullYear(), at.getMonth(), 1) })
  const move = (by: number): void => { setMonth(new Date(month.getFullYear(), month.getMonth() + by, 1)) }
  const days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate()
  const today = iso(new Date())

  return (
    <div
      className="calendar"
      role="group"
      aria-label="日付を選ぶ"
      onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); onClose() } }}
    >
      <div className="calendar-head">
        <button type="button" className="icon-button" aria-label="前の月" onClick={() => { move(-1) }}><ChevronLeft size={14} /></button>
        <span>{iso(month).slice(0, 7)}</span>
        <button type="button" className="icon-button" aria-label="次の月" onClick={() => { move(1) }}><ChevronRight size={14} /></button>
      </div>
      <div className="calendar-grid">
        {WEEKDAYS.map((day) => <span key={day} className="calendar-weekday">{day}</span>)}
        {Array.from({ length: days }, (_, index) => {
          const day = iso(new Date(month.getFullYear(), month.getMonth(), index + 1))
          return (
            <button
              key={day}
              type="button"
              className={`calendar-day${day === today ? ' is-today' : ''}${day === date ? ' is-open' : ''}`}
              aria-label={day}
              style={index === 0 ? { gridColumnStart: month.getDay() + 1 } : undefined}
              onClick={() => { onPick(day) }}
            >
              {index + 1}
            </button>
          )
        })}
      </div>
    </div>
  )
}

/** `journals/YYYY-MM-DD.md` から日付を取り出す。ジャーナル以外なら null */
const journalDateOf = (path: string | null): string | null =>
  (path === null ? null : /^journals\/(\d{4}-\d{2}-\d{2})\.md$/.exec(path)?.[1] ?? null)

/** デイリージャーナル (task #3)。VISION のジャーナル中心のワークフローの入口 */
function JournalEntry(): JSX.Element {
  const { currentPath, openJournal } = useShell()
  const date = journalDateOf(currentPath)
  return <JournalCard date={date ?? iso(new Date())} active={date !== null} onGo={openJournal} />
}

export default defineUiFeature({
  name: 'journal',
  requires: 'journal',
  sidebarItem: () => <JournalEntry />,
  // 起動時の着地とは別に、いつでも今日へ戻れるようにする
  commands: (shell) => [
    { id: 'journal.today', title: '今日のジャーナルを開く', welcome: true, keys: 'Mod+Shift+d', run: () => { shell.openJournal() } },
  ],
})

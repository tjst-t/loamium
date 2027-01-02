/**
 * 予定の書き方 (cron の 5 欄: 分 時 日 月 曜日)。時刻は動かしている機械の時刻帯で読む。
 *
 * 使えるのは `*`・数・`a-b`・`a,b`・`/n`。曜日は 0〜7 (0 と 7 が日曜)。
 * 日と曜日の両方を絞ったら、ふつうの cron と同じく**どちらかに当たれば**動く。
 */
export interface Cron {
  minutes: readonly number[]
  hours: readonly number[]
  days: readonly number[]
  months: readonly number[]
  weekdays: readonly number[]
  /** 日と曜日の両方が絞られている */
  either: boolean
}

const FIELDS = [
  { name: '分', min: 0, max: 59 }, { name: '時', min: 0, max: 23 }, { name: '日', min: 1, max: 31 },
  { name: '月', min: 1, max: 12 }, { name: '曜日', min: 0, max: 7 },
] as const

function valuesOf(text: string, { name, min, max }: (typeof FIELDS)[number]): number[] {
  const found = new Set<number>()
  for (const part of text.split(',')) {
    const match = /^(?:\*|(\d{1,2})(?:-(\d{1,2}))?)(?:\/(\d{1,2}))?$/.exec(part)
    if (match === null) throw new Error(`${name}の「${text}」を読めません`)
    const step = match[3] === undefined ? 1 : Number(match[3])
    const from = match[1] === undefined ? min : Number(match[1])
    // `5/10` は「5 から 10 おきに最後まで」
    const to = match[2] !== undefined ? Number(match[2]) : match[1] === undefined || match[3] !== undefined ? max : from
    if (from < min || to > max || from > to || step === 0) throw new Error(`${name}は ${String(min)}〜${String(max)} で書いてください (「${text}」)`)
    for (let value = from; value <= to; value += step) found.add(value)
  }
  return [...found].sort((a, b) => a - b)
}

/** 読めなければ、どこが違うかを添えて投げる */
export function parseCron(text: string): Cron {
  const parts = text.trim().split(/\s+/)
  const [minute, hour, day, month, weekday] = parts
  if (parts.length !== 5 || minute === undefined || hour === undefined || day === undefined || month === undefined || weekday === undefined) {
    throw new Error('予定は「分 時 日 月 曜日」の 5 つを空白で区切って書いてください')
  }
  return {
    minutes: valuesOf(minute, FIELDS[0]), hours: valuesOf(hour, FIELDS[1]), days: valuesOf(day, FIELDS[2]), months: valuesOf(month, FIELDS[3]),
    weekdays: [...new Set(valuesOf(weekday, FIELDS[4]).map((value) => value % 7))],
    either: !day.startsWith('*') && !weekday.startsWith('*'),
  }
}

/** うるう年の 2/29 は、最大で 8 年あく */
const MAX_DAYS = 366 * 8 + 2

/** `from` より後で最初に動く時刻。来ない予定 (2/30 など) なら null */
export function nextRun(cron: Cron, from: Date): Date | null {
  for (let offset = 0; offset < MAX_DAYS; offset += 1) {
    const day = new Date(from.getFullYear(), from.getMonth(), from.getDate() + offset)
    if (!cron.months.includes(day.getMonth() + 1)) continue
    const byDay = cron.days.includes(day.getDate())
    const byWeekday = cron.weekdays.includes(day.getDay())
    if (cron.either ? !byDay && !byWeekday : !byDay || !byWeekday) continue
    for (const hour of cron.hours) {
      for (const minute of cron.minutes) {
        const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute)
        if (at > from) return at
      }
    }
  }
  return null
}

const WEEKDAYS = '日月火水木金土'
const NUMBER = /^\d{1,2}$/

/** 画面で選べる形の予定。ほかの書き方は `custom` */
export type Schedule =
  | { kind: 'hourly'; minute: number }
  | { kind: 'daily'; hour: number; minute: number }
  | { kind: 'weekly'; weekdays: number[]; hour: number; minute: number }
  | { kind: 'monthly'; day: number; hour: number; minute: number }
  | { kind: 'custom'; text: string }

export function scheduleOf(text: string): Schedule {
  const custom: Schedule = { kind: 'custom', text }
  const [m = '', h = '', day = '', month = '', weekday = ''] = text.trim().split(/\s+/)
  let cron: Cron
  try { cron = parseCron(text) } catch { return custom }
  if (!NUMBER.test(m) || month !== '*') return custom
  const minute = Number(m)
  if (h === '*' && day === '*' && weekday === '*') return { kind: 'hourly', minute }
  if (!NUMBER.test(h)) return custom
  const at = { hour: Number(h), minute }
  if (day === '*' && weekday === '*') return { kind: 'daily', ...at }
  if (day === '*') return { kind: 'weekly', weekdays: [...cron.weekdays].sort((a, b) => a - b), ...at }
  return NUMBER.test(day) && weekday === '*' ? { kind: 'monthly', day: Number(day), ...at } : custom
}

export function cronOf(schedule: Schedule): string {
  switch (schedule.kind) {
    case 'hourly': return `${String(schedule.minute)} * * * *`
    case 'daily': return `${String(schedule.minute)} ${String(schedule.hour)} * * *`
    case 'weekly': return `${String(schedule.minute)} ${String(schedule.hour)} * * ${schedule.weekdays.join(',')}`
    case 'monthly': return `${String(schedule.minute)} ${String(schedule.hour)} ${String(schedule.day)} * *`
    case 'custom': return schedule.text.trim()
  }
}

/** 人に見せる形 (「毎週月・水 7:00」)。言い表せないものは書いたまま */
export function describeCron(text: string): string {
  const schedule = scheduleOf(text)
  if (schedule.kind === 'custom') return schedule.text
  const minute = String(schedule.minute).padStart(2, '0')
  if (schedule.kind === 'hourly') return `毎時 ${minute} 分`
  const at = `${String(schedule.hour)}:${minute}`
  if (schedule.kind === 'daily') return `毎日 ${at}`
  if (schedule.kind === 'weekly') return `毎週${schedule.weekdays.map((day) => WEEKDAYS[day]).join('・')} ${at}`
  return `毎月 ${String(schedule.day)} 日 ${at}`
}

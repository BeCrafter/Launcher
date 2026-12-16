// 日历的纯逻辑:月网格、日期归属、按天聚合。
//
// 日期来源只有两种(文件名优先):
//   · note id 的文件名是 `YYYY-MM-DD`(任意目录);
//   · frontmatter 顶层 `date: YYYY-MM-DD`(只读,见 main/domains/frontmatter)。
// 日记只是「id 恰好等于 dailyNoteId(dir, date)」的那一篇,在列表里排第一。

import { baseNameOf, type NoteMeta } from '@shared/notes'
import { dateOfNoteId, normalizeNoteDate } from '@shared/note-date'
import { countTasks, excerptOf } from '@shared/note-text'
import { dailyNoteId } from './note-template'

export interface CalendarEntry {
  id: string
  title: string
  excerpt: string
  tasks: { done: number; total: number }
  date: string
  /** 设置里配置的日记目录下、文件名就是这一天的那篇 */
  isDaily: boolean
}

export interface CalendarDayStats {
  notes: number
  done: number
  total: number
}

/** 只取日历需要的草稿字段;NoteDraft 结构上兼容 */
export interface CalendarDraft {
  id: string
  title: string
  body: string
}

const EMPTY_TASKS = { done: 0, total: 0 }

/** 一周从周几开始:中文周一,英文周日 */
export function weekStartOf(language: string): 0 | 1 {
  return language.startsWith('zh') ? 1 : 0
}

export function weekdayLabels(language: string): string[] {
  return language.startsWith('zh')
    ? ['一', '二', '三', '四', '五', '六', '日']
    : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

export function todayDate(now: Date): string {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`
}

/** `2026-11-24` → `2026-11` */
export function monthOf(date: string): string {
  return date.slice(0, 7)
}

function parseMonth(month: string): { year: number; month0: number } {
  const [y, m] = month.split('-')
  return { year: Number(y), month0: Number(m) - 1 }
}

export function shiftMonth(month: string, delta: number): string {
  const { year, month0 } = parseMonth(month)
  const at = new Date(year, month0 + delta, 1)
  return `${at.getFullYear()}-${pad2(at.getMonth() + 1)}`
}

/** 当月网格:月初按周对齐,末尾补到整周;空位是 null(不画下个月的日期) */
export function buildMonthGrid(month: string, weekStart: 0 | 1): Array<string | null> {
  const { year, month0 } = parseMonth(month)
  const firstWeekday = new Date(year, month0, 1).getDay()
  const days = new Date(year, month0 + 1, 0).getDate()
  const lead = (firstWeekday - weekStart + 7) % 7
  const cells: Array<string | null> = []
  for (let i = 0; i < lead; i += 1) cells.push(null)
  for (let d = 1; d <= days; d += 1) cells.push(`${year}-${pad2(month0 + 1)}-${pad2(d)}`)
  while (cells.length % 7 !== 0) cells.push(null)
  return cells
}

function toDateString(at: Date): string {
  return `${at.getFullYear()}-${pad2(at.getMonth() + 1)}-${pad2(at.getDate())}`
}

/** 日期加减天数(按本地日历日,跨月/跨年/闰日都成立) */
export function addDays(date: string, delta: number): string {
  const [y, m, d] = date.split('-').map(Number)
  return toDateString(new Date(y!, (m ?? 1) - 1, (d ?? 1) + delta))
}

export function firstDateOfMonth(month: string): string {
  return `${month}-01`
}

export function lastDateOfMonth(month: string): string {
  const { year, month0 } = parseMonth(month)
  return `${month}-${pad2(new Date(year, month0 + 1, 0).getDate())}`
}

/** 网格第一格(周一/周日开头时的首格)的日期;空位用它画邻月的灰色日期 */
export function gridStartOf(month: string, weekStart: 0 | 1): string {
  const { year, month0 } = parseMonth(month)
  const lead = (new Date(year, month0, 1).getDay() - weekStart + 7) % 7
  return toDateString(new Date(year, month0, 1 - lead))
}

export function monthLabel(month: string, language: string): string {
  const { year, month0 } = parseMonth(month)
  try {
    return new Intl.DateTimeFormat(language, { year: 'numeric', month: 'long' }).format(
      new Date(year, month0, 1)
    )
  } catch {
    return month
  }
}

/** 详情面板的「11月24日星期一」;日期本身另一个元素已经显示 */
export function dayLabel(date: string, language: string): string {
  const [y, m, d] = date.split('-').map(Number)
  const at = new Date(y!, (m ?? 1) - 1, d ?? 1)
  try {
    return new Intl.DateTimeFormat(language, {
      month: 'long',
      day: 'numeric',
      weekday: 'long'
    }).format(at)
  } catch {
    return date
  }
}

/** 日记在设置里的落点;目录为空时就是根层 */
export function isDailyNoteId(id: string, date: string, dailyDir: string): boolean {
  return id === dailyNoteId(dailyDir, date)
}

/** 笔记归属的日期:文件名优先,其次 frontmatter 的 `date:`。今日页与日历共用这一条 */
export function noteDate(note: NoteMeta): string | null {
  return dateOfNoteId(note.id) ?? normalizeNoteDate(note.date)
}

function compareEntries(a: CalendarEntry, b: CalendarEntry, updatedOf: (id: string) => string): number {
  if (a.isDaily !== b.isDaily) return a.isDaily ? -1 : 1
  const av = updatedOf(a.id)
  const bv = updatedOf(b.id)
  if (av !== bv) {
    if (av === '') return 1
    if (bv === '') return -1
    return av < bv ? 1 : -1
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/**
 * 按日期聚合:`Map<'YYYY-MM-DD', CalendarEntry[]>`。
 * 传入草稿时用它覆盖同 id 条目的标题 / 摘要 / 任务数 —— 边打字边变,不等保存。
 */
export function collectCalendar(
  notes: NoteMeta[],
  dailyDir: string,
  draft?: CalendarDraft | null
): Map<string, CalendarEntry[]> {
  const byDate = new Map<string, CalendarEntry[]>()
  const updatedById = new Map<string, string>()
  const dateById = new Map<string, string>()
  for (const note of notes) {
    const date = noteDate(note)
    if (date === null) continue
    updatedById.set(note.id, note.updated)
    dateById.set(note.id, date)
    const entry: CalendarEntry = {
      id: note.id,
      title: note.title === '' ? baseNameOf(note.id) : note.title,
      excerpt: note.excerpt,
      tasks: note.tasks ?? EMPTY_TASKS,
      date,
      isDaily: isDailyNoteId(note.id, date, dailyDir)
    }
    const bucket = byDate.get(date)
    if (bucket === undefined) byDate.set(date, [entry])
    else bucket.push(entry)
  }

  if (draft !== null && draft !== undefined) {
    const date = dateOfNoteId(draft.id) ?? normalizeNoteDate(dateById.get(draft.id))
    if (date !== null) {
      const live: CalendarEntry = {
        id: draft.id,
        title: draft.title === '' ? baseNameOf(draft.id) : draft.title,
        excerpt: excerptOf(draft.body),
        tasks: countTasks(draft.body),
        date,
        isDaily: isDailyNoteId(draft.id, date, dailyDir)
      }
      const bucket = byDate.get(date) ?? []
      const index = bucket.findIndex((entry) => entry.id === draft.id)
      if (index >= 0) bucket[index] = live
      else bucket.push(live)
      if (!byDate.has(date)) byDate.set(date, bucket)
      if (!updatedById.has(draft.id)) updatedById.set(draft.id, '')
    }
  }

  for (const bucket of byDate.values()) {
    bucket.sort((a, b) => compareEntries(a, b, (id) => updatedById.get(id) ?? ''))
  }
  return byDate
}

export function dayStats(entries: CalendarEntry[]): CalendarDayStats {
  let done = 0
  let total = 0
  for (const entry of entries) {
    done += entry.tasks.done
    total += entry.tasks.total
  }
  return { notes: entries.length, done, total }
}

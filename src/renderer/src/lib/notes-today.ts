// 今日页的聚合逻辑:今天 / 逾期 / 接下来 7 天 / 最近编辑。
//
// 日期归属复用日历的 noteDate(文件名优先,其次 date 属性),不在今日页另写一套。
// 「逾期」只看带日期且任务没做完的笔记:没有任务的笔记谈不上逾期;已完成的任务
// 再多也不算欠账。

import type { NoteMeta } from '@shared/notes'
import { addDays, noteDate } from './notes-calendar'

export interface TodayModel {
  today: string
  /** 文件名 / date 属性 = 今天 */
  todayNotes: NoteMeta[]
  /** 日期早于今天，且还有未完成任务 */
  overdue: NoteMeta[]
  /** 今天之后 7 天内（含第 7 天） */
  upcoming: NoteMeta[]
  /** 最近更新（去掉已出现在上面几组的），最多 6 篇 */
  recent: NoteMeta[]
}

export const UPCOMING_DAYS = 7
export const RECENT_LIMIT = 6

function updatedOf(note: NoteMeta): string {
  return note.updated
}

function dateOf(note: NoteMeta): string | null {
  return noteDate(note)
}

function tasksUnfinished(note: NoteMeta): boolean {
  const tasks = note.tasks
  if (tasks === undefined) return false
  return tasks.total > 0 && tasks.done < tasks.total
}

function byUpdatedDesc(a: NoteMeta, b: NoteMeta): number {
  const av = updatedOf(a)
  const bv = updatedOf(b)
  if (av !== bv) return av < bv ? 1 : -1
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

export function collectToday(notes: NoteMeta[], today: string): TodayModel {
  const horizon = addDays(today, UPCOMING_DAYS)
  const todayNotes: NoteMeta[] = []
  const overdue: Array<{ note: NoteMeta; date: string }> = []
  const upcoming: Array<{ note: NoteMeta; date: string }> = []

  for (const note of notes) {
    const date = dateOf(note)
    if (date === null) continue
    if (date === today) {
      todayNotes.push(note)
      continue
    }
    if (date < today) {
      if (tasksUnfinished(note)) overdue.push({ note, date })
      continue
    }
    if (date <= horizon) upcoming.push({ note, date })
  }

  todayNotes.sort(byUpdatedDesc)
  overdue.sort((a, b) => (a.date !== b.date ? (a.date < b.date ? -1 : 1) : byUpdatedDesc(a.note, b.note)))
  upcoming.sort((a, b) => (a.date !== b.date ? (a.date < b.date ? -1 : 1) : byUpdatedDesc(a.note, b.note)))

  const used = new Set<string>([
    ...todayNotes.map((n) => n.id),
    ...overdue.map((x) => x.note.id),
    ...upcoming.map((x) => x.note.id)
  ])
  const recent = [...notes]
    .filter((note) => !used.has(note.id))
    .sort(byUpdatedDesc)
    .slice(0, RECENT_LIMIT)

  return {
    today,
    todayNotes,
    overdue: overdue.map((x) => x.note),
    upcoming: upcoming.map((x) => x.note),
    recent
  }
}

/** 任务完成度:没有任务时返回 null,UI 不显示 0/0 */
export function taskProgressOf(note: NoteMeta): { done: number; total: number } | null {
  const tasks = note.tasks
  if (tasks === undefined || tasks.total === 0) return null
  return tasks
}

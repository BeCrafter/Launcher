// 日记模板占位符:刻意只做这三个,不引入模板语言 —— 模板本身就是一篇普通 .md,
// 用 {{...}} 替换比让用户学一套语法便宜得多。

import { dateOfNoteId } from '@shared/note-date'

export interface NoteTemplateVars {
  title: string
  /** 本地日期 YYYY-MM-DD */
  date: string
  /** 本地时间 HH:mm */
  time: string
}

const PLACEHOLDER_RE = /\{\{(title|date|time)\}\}/g

export function renderNoteTemplate(text: string, vars: NoteTemplateVars): string {
  return text.replace(PLACEHOLDER_RE, (_match, key: string) => {
    if (key === 'title') return vars.title
    if (key === 'date') return vars.date
    return vars.time
  })
}

export interface DailyNotePlan {
  /** 笔记 id:目录 + 日期;`dir` 为空时落在笔记根层 */
  id: string
  /** 本地日期 YYYY-MM-DD,同时用作笔记标题 */
  date: string
  /** 本地时间 HH:mm */
  time: string
  vars: NoteTemplateVars
}

const pad2 = (n: number): string => (n < 10 ? `0${n}` : String(n))

/**
 * 日记目录的统一写法:去空白、去尾斜杠;空串 = 笔记根层。
 * 目录行(左栏)与笔记 id 必须用同一份规格比较,否则设置里多一个 `/` 就对不上。
 */
export function resolveDailyDir(dir: string | undefined | null): string {
  return (dir ?? '日记').trim().replace(/\/+$/, '')
}

/** 某一天日记的笔记 id:目录为空 = 笔记根层 */
export function dailyNoteId(dir: string, date: string): string {
  const trimmed = resolveDailyDir(dir)
  return trimmed === '' ? date : `${trimmed}/${date}`
}

/** 这篇笔记是不是指定目录下的「某一天的日记」(文件名是合法日期,且落在日记目录里) */
export function isDailyNote(id: string, dir: string): boolean {
  const date = dateOfNoteId(id)
  return date !== null && id === dailyNoteId(dir, date)
}

/**
 * 指定日期（日历上点的那一天）的日记计划。
 * 只读的 date 与标题都用这一天，`{{time}}` 用当前本地时间。
 */
export function dailyNoteForDate(dir: string, date: string, now: Date): DailyNotePlan {
  const time = `${pad2(now.getHours())}:${pad2(now.getMinutes())}`
  return {
    id: dailyNoteId(dir, date),
    date,
    time,
    vars: { title: date, date, time }
  }
}

/**
 * 今天的日记落在哪:目录由设置决定(空串 = 笔记根层),文件名固定 `YYYY-MM-DD`。
 * 同时把模板占位符要用的值算好,免得调用方各拼一份日期格式。
 */
export function dailyNotePlan(dir: string, now: Date): DailyNotePlan {
  const date = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`
  return dailyNoteForDate(dir, date, now)
}

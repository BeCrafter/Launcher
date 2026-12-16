// Mermaid 甘特图的窄解析器。
//
// 为什么不用 mermaid 自己的 ganttDb:mermaid 把「任务数据」存在一个没有公开
// AST 的解析产物里,行号、原始写法、依赖引用都要再想办法反推。而这里的交互
// 只做一件事 —— 改一个任务的起止日期,**其余字节一个都不动**,所以自己按行
// 解析反而更可靠:认不出的语法一律只读并说明,绝不猜测写回。
//
// 日期计算全部用 UTC 日历日(day number),避免夏令时把条形宽度挪一天。
// 排他语义与 mermaid 一致:显式结束日期默认不含当天,`inclusiveEndDates`
// 才把结束日算进去。

export type GanttTag = 'done' | 'active' | 'crit' | 'milestone' | 'vert'

export type GanttStartKind = 'date' | 'after' | 'previous' | 'unknown'
export type GanttEndKind = 'duration' | 'date' | 'until' | 'unknown'

export interface GanttTask {
  /** 在 code 行数组里的下标（0 起） */
  line: number
  /** 稳定 key：有 id 用 id，否则用行号 */
  key: string
  id: string
  title: string
  section: string | null
  tags: GanttTag[]
  /** 计算后的开始日 YYYY-MM-DD */
  start: string
  /** 计算后的排他结束日 YYYY-MM-DD（宽度 = end - start） */
  end: string
  startText: string
  endText: string
  startKind: GanttStartKind
  endKind: GanttEndKind
  /** after / until 引用的任务 id（按出现顺序） */
  dependencies: string[]
  milestone: boolean
  writable: boolean
  readOnlyReason?: string
}

export interface GanttSection {
  name: string | null
  tasks: GanttTask[]
}

export interface GanttModel {
  title: string | null
  dateFormat: string
  axisFormat: string | null
  inclusiveEndDates: boolean
  excludesWeekends: boolean
  /** 周末是哪几天（0 = 周日 … 6 = 周六），默认六日 */
  weekendDays: number[]
  tasks: GanttTask[]
  sections: GanttSection[]
  range: { start: string; end: string }
  readOnly: boolean
  warnings: string[]
}

const TAG_SET = new Set<string>(['done', 'active', 'crit', 'milestone', 'vert'])
const SUPPORTED_FORMATS = ['YYYY-MM-DD', 'YYYY/MM/DD', 'MM-DD-YYYY', 'DD-MM-YYYY'] as const
const DURATION_RE = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d|w|M|y)$/

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

/** `YYYY-MM-DD` → UTC 天数（1970-01-01 = 0）。非法返回 null。 */
export function dayOf(date: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  if (m === null) return null
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null
  const at = new Date(Date.UTC(y, mo - 1, d))
  if (at.getUTCFullYear() !== y || at.getUTCMonth() !== mo - 1 || at.getUTCDate() !== d) {
    return null
  }
  return Math.round(at.getTime() / 86_400_000)
}

/** UTC 天数 → `YYYY-MM-DD` */
export function dateOfDay(day: number): string {
  const at = new Date(day * 86_400_000)
  return `${at.getUTCFullYear()}-${pad2(at.getUTCMonth() + 1)}-${pad2(at.getUTCDate())}`
}

export function addISODays(date: string, delta: number): string {
  const day = dayOf(date)
  return day === null ? date : dateOfDay(day + delta)
}

/** b - a，按天；任一非法返回 0 */
export function diffISODays(a: string, b: string): number {
  const da = dayOf(a)
  const db = dayOf(b)
  return da === null || db === null ? 0 : db - da
}

/** 这一天是周几（0 周日 … 6 周六） */
function weekdayOfDay(day: number): number {
  // 1970-01-01 是周四（4）
  return ((day + 4) % 7 + 7) % 7
}

function addMonths(date: string, months: number): string {
  const day = dayOf(date)
  if (day === null) return date
  const at = new Date(day * 86_400_000)
  const y = at.getUTCFullYear()
  const m = at.getUTCMonth()
  const d = at.getUTCDate()
  const target = new Date(Date.UTC(y, m + months, 1))
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0))
  target.setUTCDate(Math.min(d, last.getUTCDate()))
  return dateOfDay(Math.round(target.getTime() / 86_400_000))
}

function addYears(date: string, years: number): string {
  return addMonths(date, years * 12)
}

interface Duration {
  value: number
  unit: string
}

function parseDuration(text: string): Duration | null {
  const m = DURATION_RE.exec(text.trim())
  return m === null ? null : { value: Number(m[1]), unit: m[2]! }
}

/** 时长折算成「日历天数」;h/s/ms 向上取整到天（并给出提示） */
function durationToDays(duration: Duration): { days: number; rounded: boolean } {
  switch (duration.unit) {
    case 'd':
      return { days: duration.value, rounded: false }
    case 'w':
      return { days: duration.value * 7, rounded: false }
    case 'M':
      return { days: duration.value * 30, rounded: false }
    case 'y':
      return { days: duration.value * 365, rounded: false }
    case 'h':
      return { days: Math.max(1, Math.ceil(duration.value / 24)), rounded: true }
    case 'm':
      return { days: Math.max(1, Math.ceil(duration.value / 1440)), rounded: true }
    case 's':
      return { days: Math.max(1, Math.ceil(duration.value / 86_400)), rounded: true }
    case 'ms':
      return { days: Math.max(1, Math.ceil(duration.value / 86_400_000)), rounded: true }
    default:
      return { days: duration.value, rounded: true }
  }
}

function parseWithFormat(text: string, format: string): string | null {
  const t = text.trim()
  if (t === '') return null
  switch (format) {
    case 'YYYY-MM-DD':
    case 'YYYY/MM/DD': {
      const m = /^(\d{4})[-/](\d{2})[-/](\d{2})$/.exec(t)
      if (m === null) return null
      const iso = `${m[1]}-${m[2]}-${m[3]}`
      return dayOf(iso) === null ? null : iso
    }
    case 'MM-DD-YYYY': {
      const m = /^(\d{2})-(\d{2})-(\d{4})$/.exec(t)
      if (m === null) return null
      const iso = `${m[3]}-${m[1]}-${m[2]}`
      return dayOf(iso) === null ? null : iso
    }
    case 'DD-MM-YYYY': {
      const m = /^(\d{2})-(\d{2})-(\d{4})$/.exec(t)
      if (m === null) return null
      const iso = `${m[3]}-${m[2]}-${m[1]}`
      return dayOf(iso) === null ? null : iso
    }
    default:
      return null
  }
}

function formatWithFormat(iso: string, format: string): string {
  const [y, m, d] = iso.split('-')
  switch (format) {
    case 'YYYY/MM/DD':
      return `${y}/${m}/${d}`
    case 'MM-DD-YYYY':
      return `${m}-${d}-${y}`
    case 'DD-MM-YYYY':
      return `${d}-${m}-${y}`
    default:
      return `${y}-${m}-${d}`
  }
}

function isStartToken(text: string): boolean {
  return /^(after|until|prev|previous)\b/.test(text.trim())
}

function dependencyIds(text: string): string[] {
  return text
    .trim()
    .replace(/^(after|until|prev|previous)\b/, '')
    .split(/\s+/)
    .map((s) => s.trim())
    .filter((s) => s !== '')
}

/** 加「工作日」：跳过 weekendDays；时长不足一天按一天算 */
function addWorkingDays(start: string, days: number, weekendDays: number[]): string {
  if (days <= 0) return start
  const weekend = new Set(weekendDays)
  const startDay = dayOf(start)
  if (startDay === null) return start
  let cursor = startDay
  let consumed = 0
  // 从开始日的次日数起：开始那一天本身不计入时长（排他结束）
  while (consumed < days) {
    cursor += 1
    if (weekend.has(weekdayOfDay(cursor))) continue
    consumed += 1
  }
  return dateOfDay(cursor)
}

interface ParseContext {
  dateFormat: string
  inclusiveEndDates: boolean
  excludesWeekends: boolean
  weekendDays: number[]
  warnings: string[]
  readOnly: boolean
}

function warn(ctx: ParseContext, message: string, fatal = false): void {
  ctx.warnings.push(message)
  if (fatal) ctx.readOnly = true
}

export function isMermaidGantt(code: string): boolean {
  for (const line of code.split('\n')) {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('%%')) continue
    return /^gantt\b/.test(trimmed)
  }
  return false
}

export function parseMermaidGantt(code: string): GanttModel {
  const lines = code.split('\n')
  const ctx: ParseContext = {
    dateFormat: 'YYYY-MM-DD',
    inclusiveEndDates: false,
    excludesWeekends: false,
    weekendDays: [0, 6],
    warnings: [],
    readOnly: false
  }

  let title: string | null = null
  let axisFormat: string | null = null
  let currentSection: string | null = null
  const groups: GanttSection[] = []
  let currentGroup: GanttSection | null = null
  const tasks: GanttTask[] = []
  const byId = new Map<string, GanttTask>()
  let previous: GanttTask | null = null

  for (let line = 0; line < lines.length; line += 1) {
    const raw = lines[line]!
    const trimmed = raw.trim()
    if (trimmed === '' || trimmed.startsWith('%%')) continue
    if (/^gantt\b/.test(trimmed)) continue

    const head = trimmed.match(/^([A-Za-z]+)\b\s*(.*)$/)
    const keyword = head?.[1] ?? ''
    const rest = (head?.[2] ?? '').trim()

    if (keyword === 'title') {
      title = rest
      continue
    }
    if (keyword === 'dateFormat') {
      if ((SUPPORTED_FORMATS as readonly string[]).includes(rest)) {
        ctx.dateFormat = rest
      } else {
        warn(ctx, `unsupported dateFormat: ${rest}`, true)
      }
      continue
    }
    if (keyword === 'axisFormat') {
      axisFormat = rest
      continue
    }
    if (keyword === 'inclusiveEndDates') {
      ctx.inclusiveEndDates = true
      continue
    }
    if (keyword === 'excludes') {
      const value = rest.toLowerCase().replace(/\s+/g, ' ')
      if (value === 'weekends') {
        ctx.excludesWeekends = true
      } else if (value.startsWith('weekends ')) {
        // mermaid 1x 支持 `excludes weekends friday,saturday` 之类的写法；不猜
        warn(ctx, `unsupported excludes: ${rest}`, true)
      } else {
        warn(ctx, `unsupported excludes: ${rest}`, true)
      }
      continue
    }
    if (keyword === 'weekend') {
      // mermaid 只认 friday / saturday：表示「从这天起连休两天」
      const value = rest.toLowerCase().trim()
      if (value === 'friday') ctx.weekendDays = [5, 6]
      else if (value === 'saturday') ctx.weekendDays = [6, 0]
      else warn(ctx, `unsupported weekend: ${rest}`, true)
      continue
    }
    if (keyword === 'weekday' || keyword === 'includes' || keyword === 'tickInterval') {
      // 这些指令会影响任务日期的算法；窄解析器不猜，整图只读
      warn(ctx, `unsupported directive: ${keyword}`, true)
      continue
    }
    if (keyword === 'section') {
      currentSection = rest
      currentGroup = { name: currentSection, tasks: [] }
      groups.push(currentGroup)
      continue
    }
    // 其余指令（click / todayMarker / accTitle / accDescr …）原样保留
    if (!trimmed.includes(':')) continue

    const colon = raw.indexOf(':')
    if (colon < 0) continue
    const taskTitle = raw.slice(0, colon).trim()
    const segments = raw
      .slice(colon + 1)
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s !== '')
    const tags: GanttTag[] = []
    while (segments.length > 0 && TAG_SET.has(segments[0]!)) {
      tags.push(segments.shift() as GanttTag)
    }

    let id = ''
    if (segments.length >= 3) {
      id = segments.shift()!
    } else if (
      segments.length === 2 &&
      !isStartToken(segments[0]!) &&
      parseDuration(segments[0]!) === null &&
      parseWithFormat(segments[0]!, ctx.dateFormat) === null
    ) {
      id = segments.shift()!
    }

    // 只有一段数据时它是「时长」，不是开始日
    const startText = segments.length === 1 ? '' : (segments[0] ?? '')
    const endText = segments.length === 1 ? segments[0]! : (segments[1] ?? '')
    const milestone = tags.includes('milestone')

    const fail = (reason: string): void => {
      warn(ctx, `line ${line + 1}: ${reason}`, true)
      const task: GanttTask = {
        line,
        key: id === '' ? `line:${line}` : id,
        id,
        title: taskTitle,
        section: currentSection,
        tags,
        start: '',
        end: '',
        startText,
        endText,
        startKind: 'unknown',
        endKind: 'unknown',
        dependencies: [],
        milestone,
        writable: false,
        readOnlyReason: reason
      }
      tasks.push(task)
      if (id !== '') {
        if (byId.has(id)) warn(ctx, `duplicate task id: ${id}`, true)
        byId.set(id, task)
      }
      previous = task
    }

    if (segments.length === 0) {
      fail('missing task dates')
      attachTask(groups, currentGroup, currentSection, tasks[tasks.length - 1]!)
      continue
    }
    if (segments.length > 2) {
      fail('task has more than 3 data fields')
      attachTask(groups, currentGroup, currentSection, tasks[tasks.length - 1]!)
      continue
    }

    let startKind: GanttStartKind = 'unknown'
    let start = ''
    let dependencies: string[] = []
    if (startText !== '') {
      if (/^after\b/.test(startText)) {
        startKind = 'after'
        dependencies = dependencyIds(startText)
        const dep = dependencies.map((d) => byId.get(d)).find((t) => t !== undefined)
        if (
          dependencies.length === 0 ||
          dependencies.some((d) => byId.get(d) === undefined) ||
          dep === undefined
        ) {
          fail(`unknown dependency: ${startText}`)
          attachTask(groups, currentGroup, currentSection, tasks[tasks.length - 1]!)
          continue
        }
        start = dep.end
      } else if (/^(prev|previous)\b/.test(startText)) {
        startKind = 'previous'
        if (previous === null || previous.end === '') {
          fail('previous task is missing')
          attachTask(groups, currentGroup, currentSection, tasks[tasks.length - 1]!)
          continue
        }
        start = previous.end
      } else {
        const parsed = parseWithFormat(startText, ctx.dateFormat)
        if (parsed === null) {
          fail(`unsupported start: ${startText}`)
          attachTask(groups, currentGroup, currentSection, tasks[tasks.length - 1]!)
          continue
        }
        startKind = 'date'
        start = parsed
      }
    } else if (segments.length === 1) {
      // 只有一段数据 = 时长；从上一任务结束开始（mermaid 的默认）
      if (parseDuration(endText) === null) {
        fail(`unsupported task data: ${endText}`)
        attachTask(groups, currentGroup, currentSection, tasks[tasks.length - 1]!)
        continue
      }
      startKind = 'previous'
      if (previous === null || previous.end === '') {
        fail('duration task has no previous task')
        attachTask(groups, currentGroup, currentSection, tasks[tasks.length - 1]!)
        continue
      }
      start = previous.end
    } else {
      fail('missing task start')
      attachTask(groups, currentGroup, currentSection, tasks[tasks.length - 1]!)
      continue
    }

    let endKind: GanttEndKind = 'unknown'
    let end = ''
    const duration = parseDuration(endText)
    if (duration !== null) {
      endKind = 'duration'
      const { days, rounded } = durationToDays(duration)
      if (rounded) warn(ctx, `line ${line + 1}: sub-day duration rounded up`)
      end = ctx.excludesWeekends
        ? addWorkingDays(start, days, ctx.weekendDays)
        : addISODays(start, days)
    } else if (/^until\b/.test(endText)) {
      endKind = 'until'
      const untilDeps = dependencyIds(endText)
      dependencies = [...dependencies, ...untilDeps]
      const dep = untilDeps.map((d) => byId.get(d)).find((t) => t !== undefined)
      if (
        untilDeps.length === 0 ||
        untilDeps.some((d) => byId.get(d) === undefined) ||
        dep === undefined
      ) {
        fail(`unknown until dependency: ${endText}`)
        attachTask(groups, currentGroup, currentSection, tasks[tasks.length - 1]!)
        continue
      }
      end = dep.start
    } else {
      const parsed = parseWithFormat(endText, ctx.dateFormat)
      if (parsed === null) {
        fail(`unsupported end: ${endText}`)
        attachTask(groups, currentGroup, currentSection, tasks[tasks.length - 1]!)
        continue
      }
      endKind = 'date'
      end = ctx.inclusiveEndDates ? addISODays(parsed, 1) : parsed
    }

    if (diffISODays(start, end) < 0) {
      fail('task ends before it starts')
      attachTask(groups, currentGroup, currentSection, tasks[tasks.length - 1]!)
      continue
    }

    const readOnlyReason =
      endKind === 'until'
        ? 'until'
        : undefined
    const task: GanttTask = {
      line,
      key: id === '' ? `line:${line}` : id,
      id,
      title: taskTitle,
      section: currentSection,
      tags,
      start,
      end,
      startText,
      endText,
      startKind,
      endKind,
      dependencies,
      milestone,
      writable: readOnlyReason === undefined && !ctx.readOnly,
      readOnlyReason
    }
    if (id !== '') {
      if (byId.has(id)) {
        warn(ctx, `duplicate task id: ${id}`, true)
        task.writable = false
        task.readOnlyReason = 'duplicate id'
      }
      byId.set(id, task)
    }
    tasks.push(task)
    attachTask(groups, currentGroup, currentSection, task)
    previous = task
  }

  // 全局只读条件可能是在任务解析之后才发现的，这里统一补一遍
  if (ctx.readOnly) {
    for (const task of tasks) {
      if (task.readOnlyReason === 'until') continue
      task.writable = false
      task.readOnlyReason ??= 'unsupported syntax'
    }
  }

  const valid = tasks.filter((t) => t.start !== '' && t.end !== '')
  let rangeStart = ''
  let rangeEnd = ''
  for (const task of valid) {
    if (rangeStart === '' || task.start < rangeStart) rangeStart = task.start
    if (task.end > rangeEnd) rangeEnd = task.end
  }

  return {
    title,
    dateFormat: ctx.dateFormat,
    axisFormat,
    inclusiveEndDates: ctx.inclusiveEndDates,
    excludesWeekends: ctx.excludesWeekends,
    weekendDays: ctx.weekendDays,
    tasks,
    sections: groups.length > 0 ? groups : [{ name: null, tasks }],
    range: { start: rangeStart, end: rangeEnd },
    readOnly: ctx.readOnly,
    warnings: ctx.warnings
  }
}

function attachTask(
  groups: GanttSection[],
  currentGroup: GanttSection | null,
  currentSection: string | null,
  task: GanttTask
): void {
  if (currentGroup !== null) {
    currentGroup.tasks.push(task)
    return
  }
  let defaultGroup = groups.find((g) => g.name === null)
  if (defaultGroup === undefined) {
    defaultGroup = { name: null, tasks: [] }
    groups.unshift(defaultGroup)
  }
  task.section = currentSection
  defaultGroup.tasks.push(task)
}

/**
 * 只改目标那一行。认不出的任务、until、以及整体只读的图一律原样返回。
 * 任务原本没有 id 时补一个 `taskN`（N 不撞已有 id），这样拖动后仍可稳定引用。
 */
export function updateGanttTask(
  code: string,
  line: number,
  patch: { start: string; end: string }
): string {
  const model = parseMermaidGantt(code)
  const task = model.tasks.find((t) => t.line === line)
  if (task === undefined || !task.writable) return code
  if (dayOf(patch.start) === null || dayOf(patch.end) === null) return code
  if (diffISODays(patch.start, patch.end) < 0) return code

  const lines = code.split('\n')
  const raw = lines[line]
  if (raw === undefined) return code
  const colon = raw.indexOf(':')
  if (colon < 0) return code

  const head = raw.slice(0, colon)
  const right = raw.slice(colon + 1)
  const segments = right
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '')
  const tags: string[] = []
  while (segments.length > 0 && TAG_SET.has(segments[0]!)) tags.push(segments.shift()!)

  let id = ''
  if (segments.length >= 3) {
    id = segments.shift()!
  } else if (
    segments.length === 2 &&
    !isStartToken(segments[0]!) &&
    parseDuration(segments[0]!) === null &&
    parseWithFormat(segments[0]!, model.dateFormat) === null
  ) {
    id = segments.shift()!
  }
  if (id === '') {
    const used = new Set(model.tasks.map((t) => t.id).filter((v) => v !== ''))
    let n = 1
    while (used.has(`task${n}`)) n += 1
    id = `task${n}`
  }

  const startText = formatWithFormat(patch.start, model.dateFormat)
  let endText: string
  if (task.milestone) {
    endText = '0d'
  } else {
    // 模型里的 end 是排他的；inclusiveEndDates 时源码存的结束日要少一天
    const writtenEnd = model.inclusiveEndDates
      ? addISODays(patch.end, -1)
      : patch.end
    endText = formatWithFormat(
      diffISODays(patch.start, writtenEnd) >= 0 ? writtenEnd : patch.start,
      model.dateFormat
    )
  }

  const nextRight = [...tags, id, startText, endText].join(', ')
  // 冒号后的空格属于原行格式，保留
  const spacing = /^\s*/.exec(raw.slice(colon + 1))?.[0] ?? ' '
  lines[line] = `${head}:${spacing}${nextRight}`
  return lines.join('\n')
}

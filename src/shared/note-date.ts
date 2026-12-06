// 笔记的「日期」:文件名里的 YYYY-MM-DD,或 frontmatter 顶层的 date:。
//
// 日历按它聚合。这里只认真实存在的日历日 —— 2026-02-30、2026-13-01 这类不合法值
// 当作「没有日期」,不能让它们凭空出现在某个月格子里。
// 文件名优先于 date 属性(见 lib/notes-calendar)。

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T\s])/

/** 合法值 → `YYYY-MM-DD`;ISO 日期时间只取日期前缀;其余返回 null */
export function normalizeNoteDate(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const m = DATE_RE.exec(v.trim())
  if (m === null) return null
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  if (year < 1000) return null
  // 用本地日期回验:2026-02-30 会被 Date 滚到 3 月,回读不一致就拒绝
  const at = new Date(year, month - 1, day)
  if (at.getFullYear() !== year || at.getMonth() !== month - 1 || at.getDate() !== day) return null
  return `${m[1]}-${m[2]}-${m[3]}`
}

/** 笔记 id 的文件名部分是日期时返回它:`日记/2026-11-24` → `2026-11-24` */
export function dateOfNoteId(id: string): string | null {
  const base = id.slice(id.lastIndexOf('/') + 1)
  return normalizeNoteDate(base)
}

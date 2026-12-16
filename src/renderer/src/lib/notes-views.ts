// 聚合视图(表格 / 看板)的纯数据逻辑:属性面、筛选、排序、看板分组。
//
// 全部是纯函数,不碰 store / DOM —— 组件只负责渲染与交互。
// 数据来源只有 `NoteMeta.properties`(main 侧索引的 frontmatter 顶层标量),
// 这里不再解析 Markdown。

import { parentOf, type NoteMeta } from '@shared/notes'
import { normalizeTag, noteHasTag, noteTagsOf } from './note-tags'

// ── 属性面 ──

export interface PropertyFacetValue {
  value: string
  /** 含该值的笔记数 */
  count: number
}

export interface PropertyFacet {
  key: string
  /** 含该键的笔记数 */
  count: number
  values: PropertyFacetValue[]
}

/** 已知状态序;未知值排在已知值之后,「未设置」永远最后(只有看板分组用) */
const STATUS_RANK: Record<string, number> = {
  未开始: 0,
  待办: 0,
  todo: 0,
  backlog: 0,
  进行中: 1,
  doing: 1,
  'in progress': 1,
  阻塞: 2,
  blocked: 2,
  已完成: 3,
  完成: 3,
  done: 3,
  已取消: 4,
  cancelled: 4,
  canceled: 4
}

function statusRank(value: string): number {
  return STATUS_RANK[value.trim().normalize('NFC').toLowerCase()] ?? Number.MAX_SAFE_INTEGER
}

/** 笔记在某属性上的值;没有或空串 = null */
export function propertyValueOf(note: NoteMeta, key: string): string | null {
  const value = note.properties?.[key]
  if (value === undefined) return null
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

/**
 * 全库属性面:键按「出现篇数降序、键名升序」;值按「出现次数降序、
 * 已知状态序、值名」排序。表格的列与筛选下拉都从这里来。
 */
export function propertyFacets(notes: NoteMeta[]): PropertyFacet[] {
  const keys = new Map<string, { count: number; values: Map<string, number> }>()
  for (const note of notes) {
    if (note.properties === undefined) continue
    for (const [key, raw] of Object.entries(note.properties)) {
      const value = raw.trim()
      if (value === '') continue
      let facet = keys.get(key)
      if (facet === undefined) {
        facet = { count: 0, values: new Map() }
        keys.set(key, facet)
      }
      facet.count++
      facet.values.set(value, (facet.values.get(value) ?? 0) + 1)
    }
  }

  return [...keys.entries()]
    .map(([key, facet]) => ({
      key,
      count: facet.count,
      values: [...facet.values.entries()]
        .map(([value, count]) => ({ value, count }))
        .sort(
          (a, b) =>
            b.count - a.count ||
            statusRank(a.value) - statusRank(b.value) ||
            a.value.localeCompare(b.value, 'zh')
        )
    }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key, 'zh'))
}

// ── 筛选 ──

export interface ViewFilter {
  /** 标题 / 目录 / 标签 / 属性值 的模糊搜索 */
  query: string
  /** null = 全部;'' = 仅根层;其余 = 该目录及其子目录 */
  folder: string | null
  /** 规范化标签 key(normalizeTag 之后) */
  tag: string | null
  prop: { key: string; value: string } | null
}

export const EMPTY_FILTER: ViewFilter = { query: '', folder: null, tag: null, prop: null }

function inFolder(note: NoteMeta, folder: string): boolean {
  if (folder === '') return parentOf(note.id) === ''
  return note.id === folder || note.id.startsWith(`${folder}/`)
}

export function filterViewNotes(notes: NoteMeta[], filter: ViewFilter): NoteMeta[] {
  const query = filter.query.trim().toLowerCase()
  const tagKey = filter.tag === null ? null : normalizeTag(filter.tag)
  return notes.filter((note) => {
    if (filter.folder !== null && !inFolder(note, filter.folder)) return false
    if (tagKey !== null && !noteHasTag(note, tagKey)) return false
    if (filter.prop !== null && propertyValueOf(note, filter.prop.key) !== filter.prop.value) {
      return false
    }
    if (query === '') return true
    const haystack = [
      note.title,
      note.id,
      parentOf(note.id),
      ...noteTagsOf(note),
      ...(note.properties === undefined ? [] : Object.values(note.properties))
    ]
      .join('\n')
      .toLowerCase()
    return haystack.includes(query)
  })
}

// ── 排序 ──

export type ViewSortKey =
  | 'title'
  | 'folder'
  | 'updated'
  | 'created'
  | 'tasks'
  | 'date'
  | `prop:${string}`

export interface ViewSort {
  key: ViewSortKey
  dir: 'asc' | 'desc'
}

export const DEFAULT_VIEW_SORT: ViewSort = { key: 'updated', dir: 'desc' }

/** 时间戳按 Date.parse 比较;解析不了就按字符串兜底 */
function timeOf(value: string | undefined): number | null {
  if (value === undefined || value === '') return null
  const t = Date.parse(value)
  return Number.isNaN(t) ? null : t
}

/** 比较用的可排序值;null = 缺失(永远排最后) */
function sortValue(note: NoteMeta, key: ViewSortKey): string | number | null {
  if (key.startsWith('prop:')) return propertyValueOf(note, key.slice('prop:'.length))
  switch (key) {
    case 'title':
      return note.title
    case 'folder':
      return parentOf(note.id)
    case 'updated':
      return timeOf(note.updated) ?? note.updated
    case 'created':
      return timeOf(note.created) ?? note.created
    case 'date':
      return note.date ?? null
    case 'tasks': {
      if (note.tasks === undefined || note.tasks.total <= 0) return null
      return note.tasks.done / note.tasks.total
    }
    default:
      return null
  }
}

/**
 * 表格排序。与侧栏 `sortNotes` 不同:**不置顶优先** —— 表格是数据视图,
 * 按用户点的列排;缺失值无论升降序都在最后;并列用 id 决胜,保证顺序稳定。
 */
export function sortViewNotes(notes: NoteMeta[], sort: ViewSort): NoteMeta[] {
  const dir = sort.dir === 'asc' ? 1 : -1
  return [...notes].sort((a, b) => {
    const av = sortValue(a, sort.key)
    const bv = sortValue(b, sort.key)
    if (av === null && bv !== null) return 1
    if (av !== null && bv === null) return -1
    let primary = 0
    if (av !== null && bv !== null) {
      if (typeof av === 'number' && typeof bv === 'number') primary = av - bv
      else primary = String(av).localeCompare(String(bv), 'zh')
    }
    if (primary !== 0) return primary * dir
    return a.id.localeCompare(b.id, 'zh')
  })
}

// ── 看板分组 ──

export interface KanbanColumn {
  /** null = 未设置(属性缺失 / 空值) */
  value: string | null
  notes: NoteMeta[]
}

export interface KanbanGroupOptions {
  /** 没有任何「未设置」卡片时也补一个空列,给「删除属性」留落点 */
  includeUnsorted?: boolean
}

/**
 * 按属性分组为看板列。已知状态按固定业务顺序(未开始 → 进行中 →
 * 阻塞 → 已完成 → 已取消),未知值按名称,`null` 永远最后。
 * 列内按标题排序,保证拖动前后的位置可预期。
 */
export function groupNotesForKanban(
  notes: NoteMeta[],
  key: string,
  options: KanbanGroupOptions = {}
): KanbanColumn[] {
  const groups = new Map<string | null, NoteMeta[]>()
  for (const note of notes) {
    const value = propertyValueOf(note, key)
    const bucket = groups.get(value)
    if (bucket === undefined) groups.set(value, [note])
    else bucket.push(note)
  }
  const columns = [...groups.entries()].map(([value, list]) => ({
    value,
    notes: [...list].sort((a, b) => a.title.localeCompare(b.title, 'zh'))
  }))
  columns.sort((a, b) => {
    if (a.value === null) return 1
    if (b.value === null) return -1
    const rankDiff = statusRank(a.value) - statusRank(b.value)
    if (rankDiff !== 0) return rankDiff
    return a.value.localeCompare(b.value, 'zh')
  })
  if (options.includeUnsorted === true && !groups.has(null)) {
    columns.push({ value: null, notes: [] })
  }
  return columns
}

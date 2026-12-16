// 命令面板的检索与排序。纯函数,不碰 React / store。
//
// 数据源就是左栏已经在用的两份列表(笔记 / 文件)加上端口服务;这里不再建索引,
// 只把每条记录摊平成「标题 + 可搜索字段」。正文命中的补充由组件去调 notes.search。

import type { PortService } from '@shared/models'
import { baseNameOf, parentOf, type NoteFileMeta, type NoteMeta } from '@shared/notes'
import { cardKey } from './svc-override'

export type CommandKind = 'note' | 'file' | 'service' | 'action'
export type CommandGroupKey = 'notes' | 'resources' | 'actions'

export interface CommandItem {
  /** 全局唯一:`note:<id>` / `file:<path>` / `service:<cardKey>` / `action:<id>` */
  id: string
  kind: CommandKind
  group: CommandGroupKey
  title: string
  subtitle: string
  /** 打开目标:笔记 id / 文件路径 / 服务 cardKey / 动作 id */
  ref: string
  /** 标题之外参与搜索的字段 */
  haystack: string[]
  /** 最近更新(笔记 / 文件);排序用 */
  updated: string
  pinned: boolean
  running: boolean
}

export interface CommandActionSeed {
  id: string
  label: string
  keywords?: string[]
}

export interface CommandSources {
  notes: NoteMeta[]
  files: NoteFileMeta[]
  services: PortService[]
  actions: CommandActionSeed[]
}

export interface CommandGroup {
  key: CommandGroupKey
  items: CommandItem[]
}

function noteItem(note: NoteMeta): CommandItem {
  const properties = note.properties ?? {}
  return {
    id: `note:${note.id}`,
    kind: 'note',
    group: 'notes',
    title: note.title === '' ? baseNameOf(note.id) : note.title,
    subtitle: parentOf(note.id),
    ref: note.id,
    haystack: [
      note.id,
      ...note.tags,
      ...Object.entries(properties).flatMap(([key, value]) => [`${key}:${value}`, value]),
      note.excerpt
    ],
    updated: note.updated,
    pinned: note.pinned,
    running: false
  }
}

function fileItem(file: NoteFileMeta): CommandItem {
  return {
    id: `file:${file.path}`,
    kind: 'file',
    group: 'resources',
    title: file.name,
    subtitle: parentOf(file.path),
    ref: file.path,
    haystack: [file.path, file.ext],
    updated: new Date(file.mtimeMs).toISOString(),
    pinned: false,
    running: false
  }
}

function serviceItem(svc: PortService): CommandItem {
  const key = cardKey(svc)
  return {
    id: `service:${key}`,
    kind: 'service',
    group: 'resources',
    title: svc.name === '' ? svc.command : svc.name,
    subtitle: `:${svc.port} · ${svc.addr}`,
    ref: key,
    haystack: [svc.command, svc.cmd, svc.addr, String(svc.port), svc.name],
    updated: '',
    pinned: false,
    running: svc.status === 'running'
  }
}

function actionItem(action: CommandActionSeed): CommandItem {
  return {
    id: `action:${action.id}`,
    kind: 'action',
    group: 'actions',
    title: action.label,
    subtitle: '',
    ref: action.id,
    haystack: [action.id, ...(action.keywords ?? [])],
    updated: '',
    pinned: false,
    running: false
  }
}

export function buildCommandItems(sources: CommandSources): CommandItem[] {
  return [
    ...sources.actions.map(actionItem),
    ...sources.notes.map(noteItem),
    ...sources.files.map(fileItem),
    ...sources.services.map(serviceItem)
  ]
}

function byUpdatedDesc(a: CommandItem, b: CommandItem): number {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
  if (a.updated !== b.updated) return a.updated < b.updated ? 1 : -1
  return a.title.localeCompare(b.title, 'zh')
}

/**
 * 命中分数;0 = 不匹配。
 * 标题精确 > 标题前缀 > 标题子串 > 其他字段;置顶 / 运行中的服务只做小幅加权。
 */
export function scoreCommand(item: CommandItem, query: string): number {
  const q = query.trim().toLowerCase()
  if (q === '') return 0
  const title = item.title.toLowerCase()
  let score = 0
  if (title === q) score = 1000
  else if (title.startsWith(q)) score = 900
  else {
    const at = title.indexOf(q)
    if (at >= 0) score = 800 - Math.min(at, 100)
  }
  for (const field of item.haystack) {
    const hay = field.toLowerCase()
    if (hay === '') continue
    if (hay === q) score = Math.max(score, 700)
    else if (hay.startsWith(q)) score = Math.max(score, 650)
    else {
      const at = hay.indexOf(q)
      if (at >= 0) score = Math.max(score, 600 - Math.min(at, 100))
    }
  }
  if (score > 0) {
    if (item.pinned) score += 25
    if (item.running) score += 10
  }
  return score
}

export interface SearchOptions {
  limit?: number
  /** 正文命中的 id(由 notes.search 补进来);命中后标题仍按普通规则排序 */
  extraNoteIds?: ReadonlySet<string>
}

export function searchCommandItems(
  items: CommandItem[],
  query: string,
  options: SearchOptions = {}
): CommandItem[] {
  const limit = options.limit ?? 20
  const q = query.trim()
  if (q === '') return initialCommandItems(items, limit)

  const scored: Array<{ item: CommandItem; score: number }> = []
  for (const item of items) {
    let score = scoreCommand(item, q)
    if (score === 0 && item.kind === 'note' && options.extraNoteIds?.has(item.id.slice(5))) {
      score = 1
    }
    if (score > 0) scored.push({ item, score })
  }
  scored.sort((a, b) => {
    if (a.score !== b.score) return b.score - a.score
    return byUpdatedDesc(a.item, b.item)
  })
  return scored.slice(0, limit).map((entry) => entry.item)
}

/** 空查询:动作 + 运行中的服务 + 最近的笔记(不把全部文件铺出来) */
export function initialCommandItems(items: CommandItem[], limit = 20): CommandItem[] {
  const actions = items.filter((item) => item.kind === 'action')
  const services = items
    .filter((item) => item.kind === 'service' && item.running)
    .sort(byUpdatedDesc)
    .slice(0, 4)
  const notes = items
    .filter((item) => item.kind === 'note')
    .sort(byUpdatedDesc)
    .slice(0, 6)
  return [...actions, ...services, ...notes].slice(0, limit)
}

/** 按分组切片,保持传入顺序;空组不返回 */
export function groupCommandItems(
  items: CommandItem[],
  options: { actionsFirst?: boolean } = {}
): CommandGroup[] {
  const order: CommandGroupKey[] = options.actionsFirst
    ? ['actions', 'notes', 'resources']
    : ['notes', 'resources', 'actions']
  const groups: CommandGroup[] = []
  for (const key of order) {
    const bucket = items.filter((item) => item.group === key)
    if (bucket.length > 0) groups.push({ key, items: bucket })
  }
  return groups
}

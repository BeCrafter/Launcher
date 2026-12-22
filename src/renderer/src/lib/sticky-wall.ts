// 便签目录在主区的排序。纯函数:按保存的顺序排，新建的插到最前。
// 这一页的顺序只记在本机，不写进笔记文件，也不复用左栏那份 note.pinned。

/** 一条保存顺序。旧数据是 { pinned, rest }，读的时候把原来的置顶接在前面 */
export type StickyWallOrder = string[]

export const EMPTY_STICKY_ORDER: StickyWallOrder = []

function idList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const id of value) {
    if (typeof id !== 'string' || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

/** 新格式是 id 数组。旧的 { pinned, rest } 把 pinned 接在 rest 前面，已经排过的卡片不跳位 */
export function readStickyWallOrder(value: unknown): StickyWallOrder {
  if (Array.isArray(value)) return idList(value)
  if (typeof value !== 'object' || value === null) return []
  const row = value as { pinned?: unknown; rest?: unknown }
  const pinned = idList(row.pinned)
  const seen = new Set(pinned)
  return [...pinned, ...idList(row.rest).filter((id) => !seen.has(id))]
}

/** 按保存顺序。没记过的 id 按列表顺序补到最前（新建的便签就落在这里）。已删掉的 id 丢弃 */
export function orderStickyIds(ids: readonly string[], saved: StickyWallOrder): string[] {
  const have = new Set(ids)
  const known = saved.filter((id) => have.has(id))
  const knownSet = new Set(known)
  const fresh = ids.filter((id) => !knownSet.has(id))
  return [...fresh, ...known]
}

/**
 * 正在桌面上的排到最前，各自仍按传入顺序。
 * 不在这一列里的 id 丢掉。不改保存的置顶顺序。
 */
export function desktopFirst(ordered: readonly string[], openIds: readonly string[]): string[] {
  const open = new Set(openIds)
  return [...ordered.filter((id) => open.has(id)), ...ordered.filter((id) => !open.has(id))]
}

/** 列最窄这么宽，再窄就改成一列 */
export const STICKY_COLUMN_MIN = 240
/** 卡片之间的间隙。横向、纵向都用它 */
export const STICKY_COLUMN_GAP = 14

export interface StickySlot {
  column: number
  left: number
  top: number
}

export interface StickyPack {
  columns: number
  cardWidth: number
  height: number
  slots: StickySlot[]
}

/**
 * 按顺序一张张放，每张都进当前最矮的那一列；一样矮时放最左边。
 * 上下两张之间只留间隙。宽度不够两列时全部竖着堆。
 */
export function packStickyColumns(width: number, heights: readonly number[]): StickyPack {
  const gap = STICKY_COLUMN_GAP
  const min = STICKY_COLUMN_MIN
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 0
  const columns = Math.max(1, Math.floor((safeWidth + gap) / (min + gap)))
  const cardWidth = columns === 1 ? safeWidth : (safeWidth - gap * (columns - 1)) / columns
  const tops = Array.from({ length: columns }, () => 0)
  const slots: StickySlot[] = []
  for (const raw of heights) {
    const height = raw > 0 ? raw : 0
    let column = 0
    for (let index = 1; index < columns; index += 1) {
      if (tops[index] < tops[column]) column = index
    }
    const top = tops[column]
    slots.push({ column, left: column * (cardWidth + gap), top })
    tops[column] = top + height + gap
  }
  const height = slots.reduce((max, slot, index) => {
    const card = heights[index] > 0 ? heights[index] : 0
    return Math.max(max, slot.top + card)
  }, 0)
  return { columns, cardWidth, height, slots }
}

/**
 * 滚动容器真正能看见的高度。
 * 容器一度会跟着内容长到和整面墙一样高，那时 clientHeight 不是视口。
 * 比父级还高就用父级，比窗口还高就用窗口。
 */
export function clampStickyViewport(own: number, parent: number, limit: number): number {
  const cap = Number.isFinite(limit) && limit > 0 ? limit : 800
  let view = Number.isFinite(own) && own > 0 ? own : 0
  if (Number.isFinite(parent) && parent > 0 && (view === 0 || view > parent)) view = parent
  if (!(view > 0)) view = cap
  if (view > cap) view = cap
  return view
}

/**
 * 这一帧该挂上的下标。顶边进入视口底边再加一屏就挂上。
 * 还没量过高度的只挂已经进视口的：占位偏矮，预取会把还没量的也一次挂上。
 */
export function stickySlotsInView(
  tops: readonly number[],
  measured: readonly boolean[],
  scrollTop: number,
  view: number
): number[] {
  if (!(view > 0)) return []
  const origin = Number.isFinite(scrollTop) && scrollTop > 0 ? scrollTop : 0
  const visibleEdge = origin + view
  const prefetchEdge = visibleEdge + view
  const indexes: number[] = []
  tops.forEach((top, index) => {
    const edge = measured[index] === true ? prefetchEdge : visibleEdge
    if (top <= edge) indexes.push(index)
  })
  return indexes
}

/**
 * 还没往下滚时，挂上的就是这一帧该看见的那些，多出来的卸掉。
 * 往下滚过之后只增不减，滚回来也不拆。
 */
export function retainStickyMounted(
  current: readonly string[],
  fresh: readonly string[],
  pinned: boolean
): string[] {
  if (!pinned) return fresh.slice()
  const have = new Set(current)
  const next = current.slice()
  for (const id of fresh) {
    if (!have.has(id)) next.push(id)
  }
  return next
}

/**
 * 排序。from 拿走，to 是拿走之前那一列里的下标，等于长度表示末尾。
 * 落回原位时不动。
 */
export function moveSticky(
  ids: readonly string[],
  saved: StickyWallOrder,
  fromId: string,
  toIndex: number
): StickyWallOrder {
  const order = orderStickyIds(ids, saved)
  const from = order.indexOf(fromId)
  if (from < 0) return order
  if (toIndex < 0 || toIndex > order.length || toIndex === from || toIndex === from + 1) return order
  const next = order.slice()
  const [moved] = next.splice(from, 1)
  const insertAt = toIndex > from ? toIndex - 1 : toIndex
  next.splice(insertAt, 0, moved)
  return next
}

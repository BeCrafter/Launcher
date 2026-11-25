// 便签窗的内容尺寸。不依赖 Electron:主进程按这里的结果去 setContentSize,
// 单测直接断言折叠与拖边的数字。

export const QUICK_NOTE_MIN_WIDTH = 380
export const QUICK_NOTE_MIN_HEIGHT = 148
/** 收起后是一条小条,和展开尺寸无关:宽度固定 300,高度压到 26 */
export const QUICK_NOTE_COLLAPSED_WIDTH = 300
export const QUICK_NOTE_COLLAPSED_HEIGHT = 26

export const QUICK_NOTE_EDGES = [
  'left',
  'right',
  'top',
  'bottom',
  'top-left',
  'top-right',
  'bottom-left',
  'bottom-right'
] as const

export type QuickNoteEdge = (typeof QUICK_NOTE_EDGES)[number]

export interface QuickNoteSize {
  width: number
  height: number
}

export interface QuickNoteFrame {
  /** 当前内容尺寸。静默跑的窗外框是 1×1,这个才是用例要量的数 */
  size: QuickNoteSize
  collapsed: boolean
}

export function isQuickNoteEdge(value: unknown): value is QuickNoteEdge {
  return typeof value === 'string' && (QUICK_NOTE_EDGES as readonly string[]).includes(value)
}

/** 折叠或展开后的内容尺寸。收起固定成 300×26,展开恢复收起前的宽高 */
export function nextCollapsedSize(
  current: QuickNoteSize,
  restore: QuickNoteSize | null,
  collapsed: boolean
): { size: QuickNoteSize; restore: QuickNoteSize | null } {
  if (collapsed) {
    return {
      size: { width: QUICK_NOTE_COLLAPSED_WIDTH, height: QUICK_NOTE_COLLAPSED_HEIGHT },
      restore: { width: current.width, height: current.height }
    }
  }
  const back = restore ?? current
  return {
    size: {
      width: Math.max(QUICK_NOTE_MIN_WIDTH, back.width),
      height: Math.max(QUICK_NOTE_MIN_HEIGHT, back.height)
    },
    restore: null
  }
}

function clampWidth(width: number): number {
  return Math.max(QUICK_NOTE_MIN_WIDTH, Math.round(width))
}

function clampHeight(height: number): number {
  return Math.max(QUICK_NOTE_MIN_HEIGHT, Math.round(height))
}

/**
 * 从某一条边或一个角拖一段。dx 向右为正,dy 向下为正。
 * 收起后是一颗不能改尺寸的条,任何边都不再改宽高。
 */
export function resizeQuickNote(
  current: QuickNoteSize,
  edge: QuickNoteEdge,
  dx: number,
  dy: number,
  collapsed: boolean
): QuickNoteSize {
  if (collapsed) return { ...current }
  let { width, height } = current
  if (edge === 'right' || edge === 'top-right' || edge === 'bottom-right') width += dx
  if (edge === 'left' || edge === 'top-left' || edge === 'bottom-left') width -= dx
  if (edge === 'bottom' || edge === 'bottom-left' || edge === 'bottom-right') height += dy
  if (edge === 'top' || edge === 'top-left' || edge === 'top-right') height -= dy
  return { width: clampWidth(width), height: clampHeight(height) }
}

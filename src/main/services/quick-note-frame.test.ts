import { describe, expect, it } from 'vitest'
import {
  QUICK_NOTE_COLLAPSED_HEIGHT,
  QUICK_NOTE_COLLAPSED_WIDTH,
  QUICK_NOTE_MIN_HEIGHT,
  QUICK_NOTE_MIN_WIDTH,
  isQuickNoteEdge,
  nextCollapsedSize,
  resizeQuickNote
} from './quick-note-frame'

describe('便签窗尺寸', () => {
  it('收起固定成 300×26,并记下收起前的尺寸', () => {
    const next = nextCollapsedSize({ width: 460, height: 280 }, null, true)
    expect(next.size).toEqual({ width: QUICK_NOTE_COLLAPSED_WIDTH, height: QUICK_NOTE_COLLAPSED_HEIGHT })
    expect(next.restore).toEqual({ width: 460, height: 280 })
    // 默认展开的 380 宽收起后也是 300,不再跟展开宽度绑定
    expect(nextCollapsedSize({ width: 380, height: 148 }, null, true).size).toEqual({
      width: QUICK_NOTE_COLLAPSED_WIDTH,
      height: QUICK_NOTE_COLLAPSED_HEIGHT
    })
  })

  it('展开恢复收起前的宽高,不是创建时的默认值', () => {
    const next = nextCollapsedSize(
      { width: QUICK_NOTE_COLLAPSED_WIDTH, height: QUICK_NOTE_COLLAPSED_HEIGHT },
      { width: 460, height: 280 },
      false
    )
    expect(next.size).toEqual({ width: 460, height: 280 })
    expect(next.restore).toBeNull()
  })

  it('往右拖加宽,往回拖到最小宽度就停住', () => {
    const grown = resizeQuickNote({ width: 380, height: 232 }, 'right', 40, 0, false)
    expect(grown).toEqual({ width: 420, height: 232 })
    const shrunk = resizeQuickNote(grown, 'right', -200, 0, false)
    expect(shrunk.width).toBe(QUICK_NOTE_MIN_WIDTH)
  })

  it('右下角同时改宽和高,高度不得低于最小高度', () => {
    const grown = resizeQuickNote({ width: 380, height: 232 }, 'bottom-right', 20, 30, false)
    expect(grown).toEqual({ width: 400, height: 262 })
    const shrunk = resizeQuickNote(grown, 'bottom-right', 0, -400, false)
    expect(shrunk.height).toBe(QUICK_NOTE_MIN_HEIGHT)
  })

  it('收起后是压扁的条,拖任何边都不改宽高', () => {
    const current = { width: QUICK_NOTE_COLLAPSED_WIDTH, height: QUICK_NOTE_COLLAPSED_HEIGHT }
    for (const edge of ['left', 'right', 'top', 'bottom', 'top-left', 'bottom-right'] as const) {
      expect(resizeQuickNote(current, edge, 40, 40, true)).toEqual(current)
      expect(resizeQuickNote(current, edge, -40, -40, true)).toEqual(current)
    }
  })

  it('只认八种边缘', () => {
    expect(isQuickNoteEdge('bottom-left')).toBe(true)
    expect(isQuickNoteEdge('middle')).toBe(false)
    expect(isQuickNoteEdge(1)).toBe(false)
  })
})

import { describe, expect, it } from 'vitest'
import { QUICK_NOTE_MOTION_MS, quickNoteMotionEase } from './quick-note-motion'

describe('便签收起 / 展开动效', () => {
  it('两端落在 0 和 1,并夹住越界输入', () => {
    expect(quickNoteMotionEase(0)).toBe(0)
    expect(quickNoteMotionEase(1)).toBe(1)
    expect(quickNoteMotionEase(-1)).toBe(0)
    expect(quickNoteMotionEase(2)).toBe(1)
  })

  it('ease-out:单调递增,前半程走得更快', () => {
    let previous = 0
    for (let step = 1; step <= 20; step += 1) {
      const value = quickNoteMotionEase(step / 20)
      expect(value).toBeGreaterThan(previous)
      previous = value
    }
    expect(quickNoteMotionEase(0.5)).toBeGreaterThan(0.5)
  })

  it('时长是一个可用的正向数', () => {
    expect(QUICK_NOTE_MOTION_MS).toBeGreaterThan(0)
    expect(QUICK_NOTE_MOTION_MS).toBeLessThan(500)
  })
})

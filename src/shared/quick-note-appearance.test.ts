import { describe, expect, it } from 'vitest'
import { QUICK_NOTE_COLLAPSED_OPACITY_RATIO, quickNoteEffectiveOpacity } from './quick-note-appearance'

describe('便签收起静置的不透明度', () => {
  it('收起且没悬停时按设置值 × 0.4', () => {
    expect(quickNoteEffectiveOpacity(1, true, false)).toBe(QUICK_NOTE_COLLAPSED_OPACITY_RATIO)
    expect(quickNoteEffectiveOpacity(0.8, true, false)).toBe(0.32)
    expect(quickNoteEffectiveOpacity(0.45, true, false)).toBe(0.18)
  })

  it('悬停或展开都回到设置值', () => {
    expect(quickNoteEffectiveOpacity(0.8, true, true)).toBe(0.8)
    expect(quickNoteEffectiveOpacity(0.8, false, false)).toBe(0.8)
  })

  it('结果留两位小数', () => {
    expect(quickNoteEffectiveOpacity(0.93, true, false)).toBe(0.37)
  })
})

import { describe, expect, it } from 'vitest'
import { accentTokens } from './accent-theme'
import {
  QUICK_NOTE_COLLAPSED_OPACITY_RATIO,
  normalizeQuickNoteTheme,
  quickNoteEffectiveOpacity,
  quickNotePalette
} from './quick-note-appearance'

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

describe('便签主题色联动', () => {
  it('theme 色板跟随应用主强调色，切换主色自动同步 accent / accentRgb', () => {
    const skyLight = quickNotePalette('theme', 'light', 'sky')
    expect(skyLight.accent).toBe(accentTokens('sky', 'light').accent)
    expect(skyLight.accentRgb).toBe(accentTokens('sky', 'light').accentRgb)

    const tealDark = quickNotePalette('theme', 'dark', 'teal')
    expect(tealDark.accent).toBe(accentTokens('teal', 'dark').accent)
    expect(tealDark.accent2).toBe(accentTokens('teal', 'dark').accent2)
    expect(tealDark.accent).not.toBe(skyLight.accent)

    // 独立材质色板（paper）不随应用主强调色变化
    expect(quickNotePalette('paper', 'light', 'sky').accent).toBe(
      quickNotePalette('paper', 'light', 'violet').accent
    )
  })

  it('旧配置的 violet 自动迁移为 theme（跟随主色）', () => {
    expect(normalizeQuickNoteTheme('violet')).toBe('theme')
    expect(normalizeQuickNoteTheme('paper')).toBe('paper')
    expect(normalizeQuickNoteTheme('unknown')).toBe('theme')
  })
})

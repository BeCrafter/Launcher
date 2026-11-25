// 便签小窗的外观。主进程和渲染层各引一份,不要两边各写一套色。
//
// 这不是应用主题:settings.theme 仍然只管主窗口的深浅。
// 便签有一套共用默认(设置里的三个键),单张便签可以用 frontmatter 的
// stickyTheme / stickyShade 覆盖色板和深浅。透明度只有共用这一档。

export const QUICK_NOTE_THEMES = ['violet', 'paper', 'sea', 'ink'] as const
export type QuickNoteThemeId = (typeof QUICK_NOTE_THEMES)[number]

export const QUICK_NOTE_SHADES = ['system', 'light', 'dark'] as const
export type QuickNoteShade = (typeof QUICK_NOTE_SHADES)[number]

export type QuickNoteResolvedShade = 'light' | 'dark'

export const QUICK_NOTE_OPACITY_MIN = 0.45
export const QUICK_NOTE_OPACITY_MAX = 1
export const QUICK_NOTE_OPACITY_DEFAULT = 1
/** 滑块步进。与 clampQuickNoteOpacity 的两位小数对齐:0.01 是设置能表达的最小粒度 */
export const QUICK_NOTE_OPACITY_STEP = 0.01
/** 收起条静置时只留设置透明度的一部分:能看出版式,又不压桌面 */
export const QUICK_NOTE_COLLAPSED_OPACITY_RATIO = 0.4

/**
 * 便签窗实际该用的透明度。展开或悬停时就是设置值;
 * 收起且没悬停时按比例变淡。主进程拿它去 setOpacity(静默验收不调,但仍按这个数报)。 */
export function quickNoteEffectiveOpacity(configured: number, collapsed: boolean, hovered: boolean): number {
  if (!collapsed || hovered) return configured
  return Math.round(configured * QUICK_NOTE_COLLAPSED_OPACITY_RATIO * 100) / 100
}

/** 便签实际用到的令牌。窗口是透明的,圆角由 CSS 画,不再需要窗口底色 */
export interface QuickNotePalette {
  bg: string
  surface: string
  surface3: string
  border: string
  border2: string
  text: string
  muted: string
  dim: string
  accent: string
  accent2: string
  hover: string
  panel: string
  red: string
}

const VIOLET_DARK: QuickNotePalette = {
  bg: '#0e0e17',
  surface: '#151522',
  surface3: '#252538',
  border: 'rgba(255, 255, 255, 0.06)',
  border2: 'rgba(255, 255, 255, 0.10)',
  text: '#e7e7f1',
  muted: '#8e8ea8',
  dim: '#4f4f6e',
  accent: '#7c6af4',
  accent2: '#a78bfa',
  hover: 'rgba(255, 255, 255, 0.06)',
  panel: '#1c1c2c',
  red: '#ef8080',
}

const VIOLET_LIGHT: QuickNotePalette = {
  bg: '#f6f7fb',
  surface: '#ffffff',
  surface3: '#f1f3f9',
  border: 'rgba(30, 38, 68, 0.08)',
  border2: 'rgba(30, 38, 68, 0.14)',
  text: '#2a2f45',
  muted: '#6d7489',
  dim: '#a0a7bb',
  accent: '#6a58e0',
  accent2: '#5a48c8',
  hover: 'rgba(30, 38, 68, 0.05)',
  panel: '#eef0f6',
  red: '#d75a5a',
}

const PAPER_DARK: QuickNotePalette = {
  bg: '#1c1610',
  surface: '#261e16',
  surface3: '#34281c',
  border: 'rgba(255, 214, 160, 0.08)',
  border2: 'rgba(255, 214, 160, 0.16)',
  text: '#f3e6d0',
  muted: '#b7a48a',
  dim: '#7d6b55',
  accent: '#e0a15a',
  accent2: '#f0c48a',
  hover: 'rgba(255, 214, 160, 0.07)',
  panel: '#32261c',
  red: '#e88878',
}

const PAPER_LIGHT: QuickNotePalette = {
  bg: '#f7f1e4',
  surface: '#fffaf1',
  surface3: '#f3ead8',
  border: 'rgba(92, 64, 28, 0.10)',
  border2: 'rgba(92, 64, 28, 0.18)',
  text: '#3d2e1c',
  muted: '#7d6a52',
  dim: '#b3a088',
  accent: '#b5742a',
  accent2: '#8d5a1c',
  hover: 'rgba(92, 64, 28, 0.06)',
  panel: '#f0e6d2',
  red: '#c45a48',
}

const SEA_DARK: QuickNotePalette = {
  bg: '#0d1718',
  surface: '#122224',
  surface3: '#1c3234',
  border: 'rgba(140, 220, 210, 0.08)',
  border2: 'rgba(140, 220, 210, 0.16)',
  text: '#d8efec',
  muted: '#86aaa6',
  dim: '#4e7470',
  accent: '#3cb8a8',
  accent2: '#7ed8cc',
  hover: 'rgba(140, 220, 210, 0.07)',
  panel: '#183032',
  red: '#ef8888',
}

const SEA_LIGHT: QuickNotePalette = {
  bg: '#eef6f5',
  surface: '#f7fbfb',
  surface3: '#e3f0ee',
  border: 'rgba(18, 64, 60, 0.10)',
  border2: 'rgba(18, 64, 60, 0.16)',
  text: '#163430',
  muted: '#567874',
  dim: '#93b0ac',
  accent: '#0f8f82',
  accent2: '#0c7268',
  hover: 'rgba(18, 64, 60, 0.06)',
  panel: '#e3f0ee',
  red: '#c45a5a',
}

const INK_DARK: QuickNotePalette = {
  bg: '#121214',
  surface: '#1a1a1e',
  surface3: '#2a2a30',
  border: 'rgba(255, 255, 255, 0.07)',
  border2: 'rgba(255, 255, 255, 0.13)',
  text: '#ececef',
  muted: '#9a9aa3',
  dim: '#5c5c66',
  accent: '#d0d0d6',
  accent2: '#f2f2f4',
  hover: 'rgba(255, 255, 255, 0.06)',
  panel: '#222228',
  red: '#e88888',
}

const INK_LIGHT: QuickNotePalette = {
  bg: '#f3f3f4',
  surface: '#fbfbfc',
  surface3: '#ececee',
  border: 'rgba(24, 24, 28, 0.08)',
  border2: 'rgba(24, 24, 28, 0.14)',
  text: '#1c1c20',
  muted: '#6a6a74',
  dim: '#a2a2aa',
  accent: '#3a3a42',
  accent2: '#222228',
  hover: 'rgba(24, 24, 28, 0.05)',
  panel: '#ececee',
  red: '#c45454',
}

const PALETTES: Record<QuickNoteThemeId, Record<QuickNoteResolvedShade, QuickNotePalette>> = {
  violet: { dark: VIOLET_DARK, light: VIOLET_LIGHT },
  paper: { dark: PAPER_DARK, light: PAPER_LIGHT },
  sea: { dark: SEA_DARK, light: SEA_LIGHT },
  ink: { dark: INK_DARK, light: INK_LIGHT }
}

export function quickNotePalette(theme: QuickNoteThemeId, shade: QuickNoteResolvedShade): QuickNotePalette {
  return PALETTES[theme][shade]
}

/** system 跟随调用方给的系统深浅,不跟主应用的 settings.theme */
export function resolveQuickNoteShade(shade: QuickNoteShade, systemDark: boolean): QuickNoteResolvedShade {
  if (shade === 'light') return 'light'
  if (shade === 'dark') return 'dark'
  return systemDark ? 'dark' : 'light'
}

export function isQuickNoteTheme(value: string): value is QuickNoteThemeId {
  return (QUICK_NOTE_THEMES as readonly string[]).includes(value)
}

export function isQuickNoteShade(value: string): value is QuickNoteShade {
  return (QUICK_NOTE_SHADES as readonly string[]).includes(value)
}

/** 非数字回默认;0 和超出范围钳到 0.45–1 */
export function clampQuickNoteOpacity(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return QUICK_NOTE_OPACITY_DEFAULT
  const clamped = Math.min(QUICK_NOTE_OPACITY_MAX, Math.max(QUICK_NOTE_OPACITY_MIN, value))
  return Math.round(clamped * 100) / 100
}

/** 缺键、空值、非法值 = 没有单张覆盖,跟着共用默认 */
export function readStickyOverride(value: unknown, allowed: readonly string[]): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return allowed.includes(trimmed) ? trimmed : undefined
}

// 应用主题与主强调色的单一事实来源（main / renderer / 快速便签 / 测试共用）。
//
// 每套主题（sky / azure / mist / teal / slate / violet）都是一份**完整的浅色 + 深色配色规格**：
// 不仅定义主强调色，还成套校准中性画布（bg / surface / border）、文字层级（text / muted / dim）、
// 控件前景色（accentFg）与语义状态色（green / yellow / red / blue / cyan / orange / brew）。
// 切换 `settings.theme`（深浅）或 `settings.accentColor`（色系）时，主窗口、原生窗口底色、
// 设置预览微缩卡、Toast 与「跟随主色」的快速便签浮层全部由本模块统一派生并同步更新。

export const APP_ACCENT_COLORS = ['sky', 'azure', 'mist', 'teal', 'slate', 'violet'] as const
export type AppAccentColor = (typeof APP_ACCENT_COLORS)[number]
export type ResolvedShade = 'light' | 'dark'

export const DEFAULT_ACCENT_COLOR: AppAccentColor = 'sky'

/** 单套主题在某一明暗（light / dark）下的完整配色规格。 */
export interface ThemePalette {
  // ── 中性画布与层级表面 ──
  bg: string
  surface: string
  surface2: string
  surface3: string
  surface4: string
  editorBg: string
  panelWeak: string
  codeBg: string
  codeBar: string
  menuBg: string
  toastBg: string
  statusbarBg: string
  hover: string
  panel: string
  // ── 边框、轨道与阴影 ──
  border: string
  border2: string
  toggleOffTrack: string
  toggleOffBorder: string
  statusbarBorder: string
  statusbarShadow: string
  toastBorder: string
  toastShadow: string
  // ── 字体层级（拒绝纯黑 #000000，按主题色相轻柔着色） ──
  text: string
  muted: string
  dim: string
  // ── 主强调色与衍生 ──
  accent: string
  accent2: string
  /** 落在实心 --accent 背景上的文字 / 勾选勾颜色，保证足够对比度 */
  accentFg: string
  accentRgb: string
  washAccent: string
  accentWashGrad: string
  brandGrad: string
  synCodeFg: string
  synCodeBg: string
  cardAccentSolid: string
  cardAccentTint: string
  cardBlueSolid: string
  cardBlueTint: string
  // ── 与本主题协调的语义状态色 ──
  green: string
  yellow: string
  red: string
  blue: string
  cyan: string
  orange: string
  brew: string
  washGreen: string
  washYellow: string
  washRed: string
  washBlue: string
  washCyan: string
  washBrew: string
}

/** 保持向后兼容的强调色视图类型别名。 */
export type AccentTokenSet = ThemePalette

interface ThemeSpecInput {
  bg: string
  surface: string
  surface2: string
  surface3: string
  surface4: string
  editorBg: string
  panelWeak: string
  text: string
  muted: string
  dim: string
  inkRgb: string
  accent: string
  accent2: string
  accentFg: string
  gradEnd: string
  washAlpha: number
  toastAlpha: number
  green: string
  yellow: string
  red: string
  blue: string
  cyan: string
  orange: string
  brew: string
}

function hexToRgbTuple(hex: string): [number, number, number] {
  const clean = hex.replace('#', '')
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16)
  ]
}

function hexRgb(hex: string): string {
  const [r, g, b] = hexToRgbTuple(hex)
  return `${r}, ${g}, ${b}`
}

function rgbaOf(hex: string, alpha: number): string {
  return `rgba(${hexRgb(hex)}, ${alpha})`
}

function buildPalette(spec: ThemeSpecInput, shade: ResolvedShade): ThemePalette {
  const isLight = shade === 'light'
  const accRgb = hexRgb(spec.accent)
  const endRgb = hexRgb(spec.gradEnd)
  const [sr, sg, sb] = hexToRgbTuple(spec.surface)
  const [s2r, s2g, s2b] = hexToRgbTuple(spec.surface2)
  const [br, bgG, bb] = hexToRgbTuple(spec.bg)

  return {
    bg: spec.bg,
    surface: spec.surface,
    surface2: spec.surface2,
    surface3: spec.surface3,
    surface4: spec.surface4,
    editorBg: spec.editorBg,
    panelWeak: spec.panelWeak,
    codeBg: isLight ? `rgba(${s2r}, ${s2g}, ${s2b}, 0.92)` : `rgba(${Math.max(0, br - 4)}, ${Math.max(0, bgG - 4)}, ${Math.max(0, bb - 4)}, 0.84)`,
    codeBar: isLight ? `rgba(${spec.inkRgb}, 0.055)` : 'rgba(0, 0, 0, 0.20)',
    menuBg: isLight ? 'rgba(255, 255, 255, 0.99)' : `rgba(${s2r}, ${s2g}, ${s2b}, 0.99)`,
    toastBg: isLight ? 'rgba(255, 255, 255, 0.97)' : `rgba(${s2r + 4}, ${s2g + 5}, ${s2b + 7}, 0.97)`,
    statusbarBg: isLight ? 'rgba(255, 255, 255, 0.88)' : `rgba(${sr}, ${sg}, ${sb}, 0.84)`,
    hover: isLight ? `rgba(${spec.inkRgb}, 0.048)` : `rgba(${spec.inkRgb}, 0.065)`,
    panel: isLight ? 'rgba(255, 255, 255, 0.72)' : `rgba(${spec.inkRgb}, 0.03)`,

    border: isLight ? `rgba(${spec.inkRgb}, 0.08)` : `rgba(${spec.inkRgb}, 0.075)`,
    border2: isLight ? `rgba(${spec.inkRgb}, 0.14)` : `rgba(${spec.inkRgb}, 0.13)`,
    toggleOffTrack: isLight ? `rgba(${spec.inkRgb}, 0.11)` : `rgba(${spec.inkRgb}, 0.16)`,
    toggleOffBorder: isLight ? `rgba(${spec.inkRgb}, 0.18)` : `rgba(${spec.inkRgb}, 0.14)`,
    statusbarBorder: `rgba(${accRgb}, ${isLight ? 0.13 : 0.15})`,
    statusbarShadow: isLight ? `0 -5px 18px rgba(${spec.inkRgb}, 0.08)` : '0 -5px 18px rgba(0, 0, 0, 0.18)',
    toastBorder: `rgba(${accRgb}, ${spec.toastAlpha})`,
    toastShadow: isLight ? `0 8px 28px rgba(${spec.inkRgb}, 0.13)` : '0 8px 32px rgba(0, 0, 0, 0.48)',

    text: spec.text,
    muted: spec.muted,
    dim: spec.dim,

    accent: spec.accent,
    accent2: spec.accent2,
    accentFg: spec.accentFg,
    accentRgb: accRgb,
    washAccent: `rgba(${accRgb}, ${spec.washAlpha})`,
    accentWashGrad: `linear-gradient(135deg, rgba(${accRgb}, ${isLight ? 0.10 : 0.16}), rgba(${endRgb}, ${isLight ? 0.045 : 0.07}))`,
    brandGrad: `linear-gradient(135deg, ${spec.accent}, ${spec.gradEnd})`,
    synCodeFg: spec.accent2,
    synCodeBg: `rgba(${accRgb}, ${isLight ? 0.085 : 0.13})`,
    cardAccentSolid: spec.accent,
    cardAccentTint: `rgba(${accRgb}, 0.56)`,
    cardBlueSolid: spec.gradEnd,
    cardBlueTint: `rgba(${endRgb}, 0.36)`,

    green: spec.green,
    yellow: spec.yellow,
    red: spec.red,
    blue: spec.blue,
    cyan: spec.cyan,
    orange: spec.orange,
    brew: spec.brew,
    washGreen: rgbaOf(spec.green, isLight ? 0.11 : 0.13),
    washYellow: rgbaOf(spec.yellow, isLight ? 0.13 : 0.14),
    washRed: rgbaOf(spec.red, isLight ? 0.11 : 0.13),
    washBlue: rgbaOf(spec.blue, isLight ? 0.10 : 0.14),
    washCyan: rgbaOf(spec.cyan, isLight ? 0.10 : 0.13),
    washBrew: rgbaOf(spec.brew, isLight ? 0.11 : 0.14)
  }
}

const SPECS: Record<AppAccentColor, Record<ResolvedShade, ThemeSpecInput>> = {
  // 1. 晴空冰蓝（默认）：清爽克制的晴空灰蓝底板 + 柔和天蓝主色，浅色用轻盈灰蓝墨色避免发黑发重
  sky: {
    light: {
      bg: '#f5f7fa',
      surface: '#ffffff',
      surface2: '#f8fafc',
      surface3: '#edf2f7',
      surface4: '#e2e9f2',
      editorBg: '#e7eef6',
      panelWeak: '#edf2f7',
      text: '#3f5570',
      muted: '#61768f',
      dim: '#92a3b7',
      inkRgb: '48, 70, 98',
      accent: '#2676cc',
      accent2: '#1d62b0',
      accentFg: '#ffffff',
      gradEnd: '#5aa5e8',
      washAlpha: 0.095,
      toastAlpha: 0.22,
      green: '#228b64',
      yellow: '#b07d22',
      red: '#c85050',
      blue: '#346eb3',
      cyan: '#1e8598',
      orange: '#c47430',
      brew: '#be6d2a'
    },
    dark: {
      bg: '#0f141c',
      surface: '#151c26',
      surface2: '#1c2533',
      surface3: '#243042',
      surface4: '#2d3b50',
      editorBg: '#111721',
      panelWeak: '#141a24',
      text: '#d8e1ee',
      muted: '#899bb1',
      dim: '#55657b',
      inkRgb: '190, 215, 250',
      accent: '#4a98e6',
      accent2: '#7cb7ef',
      accentFg: '#0c1623',
      gradEnd: '#7cb7ef',
      washAlpha: 0.14,
      toastAlpha: 0.30,
      green: '#45be88',
      yellow: '#deb652',
      red: '#e07b7b',
      blue: '#679fd9',
      cyan: '#49b6c4',
      orange: '#df9254',
      brew: '#db8442'
    }
  },

  // 2. 苹果宝蓝：中性石墨灰白底板 + 稳重 macOS Pro 系统蓝
  azure: {
    light: {
      bg: '#f5f6f9',
      surface: '#ffffff',
      surface2: '#f8f9fc',
      surface3: '#eef0f6',
      surface4: '#e3e7f0',
      editorBg: '#e8ecf5',
      panelWeak: '#eef1f7',
      text: '#435473',
      muted: '#63738f',
      dim: '#94a1b7',
      inkRgb: '52, 68, 98',
      accent: '#1a68c7',
      accent2: '#1354a6',
      accentFg: '#ffffff',
      gradEnd: '#4c96eb',
      washAlpha: 0.095,
      toastAlpha: 0.22,
      green: '#218b64',
      yellow: '#b07c20',
      red: '#c94f52',
      blue: '#2d68b8',
      cyan: '#1e849a',
      orange: '#c47330',
      brew: '#be6c2a'
    },
    dark: {
      bg: '#0f1117',
      surface: '#161922',
      surface2: '#1e222e',
      surface3: '#262c3b',
      surface4: '#30374a',
      editorBg: '#12151d',
      panelWeak: '#151821',
      text: '#dadfe9',
      muted: '#8b95ab',
      dim: '#576075',
      inkRgb: '198, 210, 240',
      accent: '#428ee3',
      accent2: '#75aff0',
      accentFg: '#0a1526',
      gradEnd: '#75aff0',
      washAlpha: 0.145,
      toastAlpha: 0.30,
      green: '#44be88',
      yellow: '#deb652',
      red: '#e0797b',
      blue: '#669ce0',
      cyan: '#48b5c6',
      orange: '#df9254',
      brew: '#db8442'
    }
  },

  // 3. 冰川雾蓝：低饱和编辑感柔雾蓝，长时间阅读舒适不刺眼
  mist: {
    light: {
      bg: '#f4f6fa',
      surface: '#ffffff',
      surface2: '#f7f9fc',
      surface3: '#edf1f7',
      surface4: '#e2e8f2',
      editorBg: '#e7edf6',
      panelWeak: '#edf1f7',
      text: '#42556e',
      muted: '#63768f',
      dim: '#96a5b9',
      inkRgb: '54, 72, 98',
      accent: '#4175bc',
      accent2: '#315e9e',
      accentFg: '#ffffff',
      gradEnd: '#7aa5dc',
      washAlpha: 0.10,
      toastAlpha: 0.22,
      green: '#2b8a6b',
      yellow: '#ac7e2b',
      red: '#c2575b',
      blue: '#4373b3',
      cyan: '#2b8496',
      orange: '#be7639',
      brew: '#b87032'
    },
    dark: {
      bg: '#10131a',
      surface: '#171c26',
      surface2: '#1f2634',
      surface3: '#273042',
      surface4: '#313c52',
      editorBg: '#121720',
      panelWeak: '#151a24',
      text: '#d8e0ec',
      muted: '#8c9ab0',
      dim: '#58667d',
      inkRgb: '196, 212, 240',
      accent: '#6899d4',
      accent2: '#92b8e6',
      accentFg: '#0e1724',
      gradEnd: '#92b8e6',
      washAlpha: 0.145,
      toastAlpha: 0.28,
      green: '#4cb98c',
      yellow: '#d8b45a',
      red: '#db8082',
      blue: '#719fd6',
      cyan: '#54b2c2',
      orange: '#da945b',
      brew: '#d5894a'
    }
  },

  // 4. 海盐冰青：海雾青中性底板 + 沉静海盐青，拒绝刺眼亮青
  teal: {
    light: {
      bg: '#f3f8f8',
      surface: '#ffffff',
      surface2: '#f6fafa',
      surface3: '#eaf3f3',
      surface4: '#deeaea',
      editorBg: '#e4efef',
      panelWeak: '#eaf3f3',
      text: '#35595f',
      muted: '#577a80',
      dim: '#8da7ac',
      inkRgb: '42, 78, 84',
      accent: '#178291',
      accent2: '#116a78',
      accentFg: '#ffffff',
      gradEnd: '#4bb0bd',
      washAlpha: 0.10,
      toastAlpha: 0.22,
      green: '#208a66',
      yellow: '#ae7e24',
      red: '#c65353',
      blue: '#3172a8',
      cyan: '#178291',
      orange: '#c27534',
      brew: '#bc6e2d'
    },
    dark: {
      bg: '#0c1416',
      surface: '#121e21',
      surface2: '#18282c',
      surface3: '#203439',
      surface4: '#294248',
      editorBg: '#0f181b',
      panelWeak: '#111b1e',
      text: '#d5e5e8',
      muted: '#83a1a6',
      dim: '#4f6d72',
      inkRgb: '180, 224, 230',
      accent: '#48b3c2',
      accent2: '#75ccd8',
      accentFg: '#09181b',
      gradEnd: '#75ccd8',
      washAlpha: 0.145,
      toastAlpha: 0.30,
      green: '#45be8c',
      yellow: '#dcb654',
      red: '#df7d7d',
      blue: '#65a0d4',
      cyan: '#4cc0cf',
      orange: '#de9355',
      brew: '#d98744'
    }
  },

  // 5. 北欧石板：极简冷灰石板底 + 去饱和石板蓝，写作与代码最零打扰
  slate: {
    light: {
      bg: '#f5f6f8',
      surface: '#ffffff',
      surface2: '#f8f9fb',
      surface3: '#eef0f4',
      surface4: '#e3e6ec',
      editorBg: '#e8ebf0',
      panelWeak: '#eef0f4',
      text: '#465466',
      muted: '#687586',
      dim: '#98a2af',
      inkRgb: '58, 70, 86',
      accent: '#4a7096',
      accent2: '#395a7c',
      accentFg: '#ffffff',
      gradEnd: '#7a9ec2',
      washAlpha: 0.10,
      toastAlpha: 0.22,
      green: '#2d8566',
      yellow: '#a87d2c',
      red: '#be585a',
      blue: '#46709e',
      cyan: '#2e8090',
      orange: '#b9763c',
      brew: '#b37035'
    },
    dark: {
      bg: '#101317',
      surface: '#171b21',
      surface2: '#1f242c',
      surface3: '#272e38',
      surface4: '#313946',
      editorBg: '#13161c',
      panelWeak: '#161a20',
      text: '#d9dfe7',
      muted: '#8c96a4',
      dim: '#58626f',
      inkRgb: '200, 210, 224',
      accent: '#7196bc',
      accent2: '#9ab7d4',
      accentFg: '#0e151d',
      gradEnd: '#9ab7d4',
      washAlpha: 0.15,
      toastAlpha: 0.28,
      green: '#50b48a',
      yellow: '#d4b25e',
      red: '#d68183',
      blue: '#739bc4',
      cyan: '#59adb9',
      orange: '#d4945e',
      brew: '#cf894d'
    }
  },

  // 6. 星际紫：保留经典 Launcher 紫调中性灰与品牌紫，完整成套
  violet: {
    light: {
      bg: '#f6f7fb',
      surface: '#ffffff',
      surface2: '#fafbfe',
      surface3: '#f1f3f9',
      surface4: '#e9ecf4',
      editorBg: '#e6eaf4',
      panelWeak: '#eef0f5',
      text: '#4a5173',
      muted: '#6b7291',
      dim: '#9ca2bb',
      inkRgb: '58, 66, 98',
      accent: '#6a58e0',
      accent2: '#5544c4',
      accentFg: '#ffffff',
      gradEnd: '#60a5fa',
      washAlpha: 0.105,
      toastAlpha: 0.22,
      green: '#1f9d6b',
      yellow: '#b58324',
      red: '#d05656',
      blue: '#3d7fd6',
      cyan: '#1f9bb3',
      orange: '#cf7b34',
      brew: '#c9722d'
    },
    dark: {
      bg: '#0e0e17',
      surface: '#151522',
      surface2: '#1d1d2e',
      surface3: '#252538',
      surface4: '#2e2e44',
      editorBg: '#0f0f1a',
      panelWeak: '#141420',
      text: '#dedef0',
      muted: '#8e8ea8',
      dim: '#535372',
      inkRgb: '215, 215, 245',
      accent: '#8779e8',
      accent2: '#afa4f5',
      accentFg: '#0e0d1a',
      gradEnd: '#6aa7f0',
      washAlpha: 0.15,
      toastAlpha: 0.32,
      green: '#3ecf8e',
      yellow: '#eec04d',
      red: '#ef8080',
      blue: '#6aa7f0',
      cyan: '#45cbe0',
      orange: '#f09a55',
      brew: '#ef8840'
    }
  }
}

const CACHE: Record<AppAccentColor, Record<ResolvedShade, ThemePalette>> = Object.fromEntries(
  APP_ACCENT_COLORS.map((id) => [
    id,
    {
      light: buildPalette(SPECS[id].light, 'light'),
      dark: buildPalette(SPECS[id].dark, 'dark')
    }
  ])
) as Record<AppAccentColor, Record<ResolvedShade, ThemePalette>>

export function isAppAccentColor(value: unknown): value is AppAccentColor {
  return typeof value === 'string' && (APP_ACCENT_COLORS as readonly string[]).includes(value)
}

/** 取指定主题色系 + 明暗档的完整配色规格。 */
export function themePalette(id: AppAccentColor, shade: ResolvedShade): ThemePalette {
  return CACHE[id][shade]
}

/** 保持向后兼容的别名。 */
export function accentTokens(id: AppAccentColor, shade: ResolvedShade): ThemePalette {
  return themePalette(id, shade)
}

/** 转为写入 `:root` / `body` 内联样式的完整 CSS 变量映射表。 */
export function themeCssVars(id: AppAccentColor, shade: ResolvedShade): Record<string, string> {
  const t = themePalette(id, shade)
  return {
    '--bg': t.bg,
    '--surface': t.surface,
    '--surface2': t.surface2,
    '--surface3': t.surface3,
    '--surface4': t.surface4,
    '--editor-bg': t.editorBg,
    '--panel-weak': t.panelWeak,
    '--code-bg': t.codeBg,
    '--code-bar': t.codeBar,
    '--menu-bg': t.menuBg,
    '--toast-bg': t.toastBg,
    '--statusbar-bg': t.statusbarBg,
    '--hover': t.hover,
    '--panel': t.panel,
    '--border': t.border,
    '--border2': t.border2,
    '--toggle-off-track': t.toggleOffTrack,
    '--toggle-off-border': t.toggleOffBorder,
    '--statusbar-border': t.statusbarBorder,
    '--statusbar-shadow': t.statusbarShadow,
    '--toast-border': t.toastBorder,
    '--toast-shadow': t.toastShadow,
    '--text': t.text,
    '--muted': t.muted,
    '--dim': t.dim,
    '--accent': t.accent,
    '--accent2': t.accent2,
    '--accent-fg': t.accentFg,
    '--accent-rgb': t.accentRgb,
    '--wash-accent': t.washAccent,
    '--accent-wash-grad': t.accentWashGrad,
    '--brand-grad': t.brandGrad,
    '--syn-code-fg': t.synCodeFg,
    '--syn-code-bg': t.synCodeBg,
    '--card-accent-solid': t.cardAccentSolid,
    '--card-accent-tint': t.cardAccentTint,
    '--card-blue-solid': t.cardBlueSolid,
    '--card-blue-tint': t.cardBlueTint,
    '--green': t.green,
    '--yellow': t.yellow,
    '--red': t.red,
    '--blue': t.blue,
    '--cyan': t.cyan,
    '--orange': t.orange,
    '--brew': t.brew,
    '--wash-green': t.washGreen,
    '--wash-yellow': t.washYellow,
    '--wash-red': t.washRed,
    '--wash-blue': t.washBlue,
    '--wash-cyan': t.washCyan,
    '--wash-brew': t.washBrew
  }
}

/** 保持向后兼容的别名。 */
export function accentCssVars(id: AppAccentColor, shade: ResolvedShade): Record<string, string> {
  return themeCssVars(id, shade)
}

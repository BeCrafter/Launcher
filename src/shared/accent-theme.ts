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
  /** 语义色用在文字和图标上时的可读色。鲜艳色本身留给色块、描边和状态点。 */
  greenInk: string
  yellowInk: string
  redInk: string
  blueInk: string
  cyanInk: string
  orangeInk: string
  brewInk: string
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

function mixHex(from: string, toward: string, amount: number): string {
  const a = hexToRgbTuple(from)
  const b = hexToRgbTuple(toward)
  return (
    '#' +
    a
      .map((v, i) => Math.round(v * (1 - amount) + b[i] * amount).toString(16).padStart(2, '0'))
      .join('')
  )
}

function relLuminance(hex: string): number {
  const [r, g, b] = hexToRgbTuple(hex).map((v) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrastRatio(a: string, b: string): number {
  const la = relLuminance(a)
  const lb = relLuminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

function washOver(fg: string, bg: string, alpha: number): string {
  return mixHex(bg, fg, alpha)
}

/** 鲜艳语义色如果直接当小字，在浅底或色块上会不够清楚，就向墨色或亮色收一档。 */
function inkOn(color: string, backgrounds: string[], shade: ResolvedShade): string {
  if (backgrounds.every((bg) => contrastRatio(color, bg) >= 4.6)) return color
  const toward = shade === 'light' ? '#14202c' : '#f7fbff'
  for (let amount = 0.08; amount <= 0.72; amount += 0.04) {
    const mixed = mixHex(color, toward, amount)
    if (backgrounds.every((bg) => contrastRatio(mixed, bg) >= 4.6)) return mixed
  }
  return toward
}

function semanticWashAlpha(
  key: 'green' | 'yellow' | 'red' | 'blue' | 'cyan' | 'brew',
  light: boolean,
  vivid: boolean
): number {
  if (!vivid) {
    if (key === 'yellow') return light ? 0.13 : 0.14
    if (key === 'blue' || key === 'cyan') return light ? 0.1 : key === 'blue' ? 0.14 : 0.13
    return light ? 0.11 : 0.13
  }
  if (key === 'yellow') return 0.24
  if (key === 'green' || key === 'cyan') return light ? 0.2 : 0.22
  return light ? 0.18 : 0.22
}

function buildPalette(spec: ThemeSpecInput, shade: ResolvedShade, vivid: boolean): ThemePalette {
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
    washGreen: rgbaOf(spec.green, semanticWashAlpha('green', isLight, vivid)),
    washYellow: rgbaOf(spec.yellow, semanticWashAlpha('yellow', isLight, vivid)),
    washRed: rgbaOf(spec.red, semanticWashAlpha('red', isLight, vivid)),
    washBlue: rgbaOf(spec.blue, semanticWashAlpha('blue', isLight, vivid)),
    washCyan: rgbaOf(spec.cyan, semanticWashAlpha('cyan', isLight, vivid)),
    washBrew: rgbaOf(spec.brew, semanticWashAlpha('brew', isLight, vivid)),
    greenInk: vivid ? inkOn(spec.green, [spec.surface, washOver(spec.green, spec.surface, semanticWashAlpha('green', isLight, vivid))], shade) : spec.green,
    yellowInk: vivid ? inkOn(spec.yellow, [spec.surface, washOver(spec.yellow, spec.surface, semanticWashAlpha('yellow', isLight, vivid))], shade) : spec.yellow,
    redInk: vivid ? inkOn(spec.red, [spec.surface, washOver(spec.red, spec.surface, semanticWashAlpha('red', isLight, vivid))], shade) : spec.red,
    blueInk: vivid ? inkOn(spec.blue, [spec.surface, washOver(spec.blue, spec.surface, semanticWashAlpha('blue', isLight, vivid))], shade) : spec.blue,
    cyanInk: vivid ? inkOn(spec.cyan, [spec.surface, washOver(spec.cyan, spec.surface, semanticWashAlpha('cyan', isLight, vivid))], shade) : spec.cyan,
    orangeInk: vivid ? inkOn(spec.orange, [spec.surface], shade) : spec.orange,
    brewInk: vivid ? inkOn(spec.brew, [spec.surface, washOver(spec.brew, spec.surface, semanticWashAlpha('brew', isLight, vivid))], shade) : spec.brew
  }
}

const SPECS: Record<AppAccentColor, Record<ResolvedShade, ThemeSpecInput>> = {
  // 晴空蓝：明亮底板 + 饱和晴空蓝
  sky: {
    light: {
      bg: '#f3f8fe',
      surface: '#ffffff',
      surface2: '#f5f9fd',
      surface3: '#e8f2fb',
      surface4: '#d7e8f8',
      editorBg: '#f4f9fe',
      panelWeak: '#eef5fc',
      text: '#3c5470',
      muted: '#5c738c',
      dim: '#8ea0b4',
      inkRgb: '48, 70, 98',
      accent: '#1274de',
      accent2: '#0f62c4',
      accentFg: '#ffffff',
      gradEnd: '#3d9ef5',
      washAlpha: 0.18,
      toastAlpha: 0.28,
      green: '#12b35a',
      yellow: '#e0a106',
      red: '#ef3b30',
      blue: '#1a7aef',
      cyan: '#06a8bc',
      orange: '#f08a12',
      brew: '#ef6a1a',
    },
    dark: {
      bg: '#14181f',
      surface: '#1b2028',
      surface2: '#232933',
      surface3: '#2c333e',
      surface4: '#363e4a',
      editorBg: '#171c24',
      panelWeak: '#191e26',
      text: '#e2eaf4',
      muted: '#9aadc2',
      dim: '#6a7d94',
      inkRgb: '190, 215, 250',
      accent: '#72b0f3',
      accent2: '#a3ccf8',
      accentFg: '#0c1623',
      gradEnd: '#8ec4f8',
      washAlpha: 0.22,
      toastAlpha: 0.34,
      green: '#3ee08f',
      yellow: '#f0c43a',
      red: '#ff8d86',
      blue: '#6aafff',
      cyan: '#3ad4e6',
      orange: '#f0a24a',
      brew: '#f08a4a',
    },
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
      light: buildPalette(SPECS[id].light, 'light', id === DEFAULT_ACCENT_COLOR),
      dark: buildPalette(SPECS[id].dark, 'dark', id === DEFAULT_ACCENT_COLOR)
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
    '--wash-brew': t.washBrew,
    '--green-ink': t.greenInk,
    '--yellow-ink': t.yellowInk,
    '--red-ink': t.redInk,
    '--blue-ink': t.blueInk,
    '--cyan-ink': t.cyanInk,
    '--orange-ink': t.orangeInk,
    '--brew-ink': t.brewInk
  }
}

/** 保持向后兼容的别名。 */
export function accentCssVars(id: AppAccentColor, shade: ResolvedShade): Record<string, string> {
  return themeCssVars(id, shade)
}

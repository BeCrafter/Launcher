import { describe, expect, it } from 'vitest'
import {
  APP_ACCENT_COLORS,
  DEFAULT_ACCENT_COLOR,
  accentCssVars,
  accentTokens,
  isAppAccentColor,
  themeCssVars,
  themePalette
} from './accent-theme'

function hexToRgb(hex: string): [number, number, number] {
  const c = hex.replace('#', '')
  return [
    Number.parseInt(c.slice(0, 2), 16),
    Number.parseInt(c.slice(2, 4), 16),
    Number.parseInt(c.slice(4, 6), 16)
  ]
}

function relLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrastRatio(a: string, b: string): number {
  const la = relLuminance(a)
  const lb = relLuminance(b)
  const hi = Math.max(la, lb)
  const lo = Math.min(la, lb)
  return (hi + 0.05) / (lo + 0.05)
}

function hslOf(hex: string): { h: number; s: number; l: number } {
  const [r, g, b] = hexToRgb(hex).map((v) => v / 255)
  const mx = Math.max(r, g, b)
  const mn = Math.min(r, g, b)
  const d = mx - mn
  const l = (mx + mn) / 2
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1))
  let h = 0
  if (d > 0) {
    if (mx === r) h = 60 * (((g - b) / d) % 6)
    else if (mx === g) h = 60 * ((b - r) / d + 2)
    else h = 60 * ((r - g) / d + 4)
  }
  return { h: (h + 360) % 360, s, l }
}

describe('应用多套主题配色规格（深浅双档完整校准）', () => {
  it('6 套主题深浅两档均产出完整 CSS 变量，且拒绝纯黑文字与刺眼高饱和荧光色', () => {
    expect(DEFAULT_ACCENT_COLOR).toBe('sky')
    expect(isAppAccentColor('neon')).toBe(false)
    expect(isAppAccentColor(123)).toBe(false)

    for (const id of APP_ACCENT_COLORS) {
      expect(isAppAccentColor(id)).toBe(true)
      for (const shade of ['light', 'dark'] as const) {
        const p = themePalette(id, shade)
        expect(accentTokens(id, shade)).toBe(p)
        // 每套主题都有自己独立的背景、表面、文字、强调色与语义色
        for (const key of ['bg', 'surface', 'surface2', 'text', 'muted', 'dim', 'accent', 'accent2', 'accentFg'] as const) {
          expect(p[key], `${id}/${shade}.${key}`).toMatch(/^#[0-9a-f]{6}$/i)
        }
        expect(p.accentRgb).toMatch(/^\d+,\s*\d+,\s*\d+$/)

        // 1. 浅色下拒绝死黑 / 过重炭黑：文字必须具备明显的柔和主题灰调亮度
        expect(p.text.toLowerCase()).not.toBe('#000000')
        if (shade === 'light') {
          expect(relLuminance(p.text), `${id}/light text 应柔和透亮、不发黑发重`).toBeGreaterThan(0.06)
          expect(contrastRatio(p.text, p.surface), `${id}/light text 不应过重逼近纯黑`).toBeLessThanOrEqual(9.5)
        }

        // 2. WCAG 可读性硬约束：正文达到 AAA（>=7），次要文字/强调文字/按钮前景达到 AA（>=4.5）
        expect(contrastRatio(p.text, p.surface), `${id}/${shade} text/surface`).toBeGreaterThanOrEqual(7)
        expect(contrastRatio(p.text, p.bg), `${id}/${shade} text/bg`).toBeGreaterThanOrEqual(7)
        expect(contrastRatio(p.muted, p.surface), `${id}/${shade} muted/surface`).toBeGreaterThanOrEqual(4.5)
        expect(contrastRatio(p.accent2, p.surface), `${id}/${shade} accent2/surface`).toBeGreaterThanOrEqual(4.5)
        expect(contrastRatio(p.accentFg, p.accent), `${id}/${shade} accentFg/accent`).toBeGreaterThanOrEqual(4.5)

        // 3. 克制饱和度护栏：避免刺眼霓虹蓝/电紫
        const accHsl = hslOf(p.accent)
        expect(accHsl.s, `${id}/${shade} accent 饱和度不刺眼`).toBeLessThanOrEqual(0.86)
        if (shade === 'light') {
          expect(accHsl.l, `${id}/light accent 亮度沉稳`).toBeLessThanOrEqual(0.62)
          expect(accHsl.l, `${id}/light accent 不发黑`).toBeGreaterThanOrEqual(0.32)
        } else {
          expect(accHsl.l, `${id}/dark accent 亮度柔和`).toBeLessThanOrEqual(0.72)
          expect(accHsl.l, `${id}/dark accent 不发暗`).toBeGreaterThanOrEqual(0.50)
        }

        // 4. CSS 变量全量映射与主题对象逐一对齐
        const vars = themeCssVars(id, shade)
        expect(accentCssVars(id, shade)).toEqual(vars)
        expect(vars['--bg']).toBe(p.bg)
        expect(vars['--surface']).toBe(p.surface)
        expect(vars['--text']).toBe(p.text)
        expect(vars['--muted']).toBe(p.muted)
        expect(vars['--accent']).toBe(p.accent)
        expect(vars['--accent2']).toBe(p.accent2)
        expect(vars['--accent-fg']).toBe(p.accentFg)
        expect(vars['--accent-rgb']).toBe(p.accentRgb)
        expect(vars['--wash-accent']).toBe(p.washAccent)
        if (id === DEFAULT_ACCENT_COLOR) {
          for (const key of ['greenInk', 'yellowInk', 'redInk', 'blueInk', 'cyanInk', 'orangeInk', 'brewInk'] as const) {
            expect(contrastRatio(p[key], p.surface), `${id}/${shade} ${key}/surface`).toBeGreaterThanOrEqual(4.5)
          }
        } else {
          expect(p.greenInk).toBe(p.green)
          expect(p.yellowInk).toBe(p.yellow)
          expect(p.washGreen.endsWith(shade === 'light' ? '0.11)' : '0.13)')).toBe(true)
        }
        expect(vars['--green-ink']).toBe(p.greenInk)
      }
    }
  })

  it('不同色系拥有各自独立的中性画布与文字色，不再共用旧紫底色', () => {
    const skyDark = themePalette('sky', 'dark')
    const tealDark = themePalette('teal', 'dark')
    const violetDark = themePalette('violet', 'dark')
    expect(skyDark.bg).not.toBe(violetDark.bg)
    expect(tealDark.bg).not.toBe(skyDark.bg)
    expect(tealDark.surface).not.toBe(violetDark.surface)
    expect(skyDark.muted).not.toBe(violetDark.muted)

    const skyLight = themePalette('sky', 'light')
    const tealLight = themePalette('teal', 'light')
    const violetLight = themePalette('violet', 'light')
    expect(skyLight.text).not.toBe(violetLight.text)
    expect(tealLight.text).not.toBe(skyLight.text)
    expect(tealLight.bg).not.toBe(violetLight.bg)
  })
})

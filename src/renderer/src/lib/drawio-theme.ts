// 把应用当前主题的 CSS 变量交给 draw.io 的 configure.customCss。
//
// ⚠ 必须读 **body** 而不是 documentElement:`light-theme` 类挂在 body 上,
// 浅色那套变量因此只覆盖到 body 及其后代 —— 从 `<html>` 读会拿到深色 `:root` 的值
// (和 lib/mermaid-render.ts 的坑一样)。读取器可注入,单测不必依赖 jsdom 的 CSS 变量支持。

import { drawioThemeCss, type DrawioThemeColors } from '@shared/drawio-theme'

export type CssVarReader = (name: string, fallback: string) => string

export function readFromBody(name: string, fallback: string): string {
  const value = getComputedStyle(document.body).getPropertyValue(name).trim()
  return value === '' ? fallback : value
}

/** 组装 draw.io 的 configure 配置;值取应用当前生效主题。 */
export function drawioThemeConfig(
  dark: boolean,
  read: CssVarReader = readFromBody
): { customCss: string } {
  const colors: DrawioThemeColors = {
    surface: read('--surface', dark ? '#1b2028' : '#ffffff'),
    surface2: read('--surface2', dark ? '#232933' : '#f5f9fd'),
    surface3: read('--surface3', dark ? '#2c333e' : '#e8f2fb'),
    surface4: read('--surface4', dark ? '#363e4a' : '#d7e8f8'),
    border2: read('--border2', dark ? 'rgba(190, 215, 250, 0.13)' : 'rgba(48, 70, 98, 0.14)'),
    text: read('--text', dark ? '#e2eaf4' : '#3c5470'),
    muted: read('--muted', dark ? '#9aadc2' : '#5c738c'),
    dim: read('--dim', dark ? '#6a7d94' : '#8ea0b4'),
    accent: read('--accent', dark ? '#72b0f3' : '#1274de'),
    accent2: read('--accent2', dark ? '#a3ccf8' : '#0f62c4'),
    editorBg: read('--editor-bg', dark ? '#171c24' : '#f4f9fe'),
    washAccent: read('--wash-accent', dark ? 'rgba(114, 176, 243, 0.22)' : 'rgba(18, 116, 222, 0.18)'),
    hover: read('--hover', dark ? 'rgba(190, 215, 250, 0.065)' : 'rgba(48, 70, 98, 0.048)')
  }
  return { customCss: drawioThemeCss(colors, dark) }
}

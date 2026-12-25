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
    surface: read('--surface', dark ? '#151c26' : '#ffffff'),
    surface2: read('--surface2', dark ? '#1c2533' : '#f8fafc'),
    surface3: read('--surface3', dark ? '#243042' : '#edf2f7'),
    surface4: read('--surface4', dark ? '#2d3b50' : '#e2e9f2'),
    border2: read('--border2', dark ? 'rgba(190, 215, 250, 0.13)' : 'rgba(48, 70, 98, 0.14)'),
    text: read('--text', dark ? '#d8e1ee' : '#3f5570'),
    muted: read('--muted', dark ? '#899bb1' : '#61768f'),
    dim: read('--dim', dark ? '#55657b' : '#92a3b7'),
    accent: read('--accent', dark ? '#4a98e6' : '#2676cc'),
    accent2: read('--accent2', dark ? '#7cb7ef' : '#1d62b0'),
    editorBg: read('--editor-bg', dark ? '#111721' : '#e7eef6'),
    washAccent: read('--wash-accent', dark ? 'rgba(74, 152, 230, 0.14)' : 'rgba(38, 118, 204, 0.095)'),
    hover: read('--hover', dark ? 'rgba(190, 215, 250, 0.065)' : 'rgba(48, 70, 98, 0.048)')
  }
  return { customCss: drawioThemeCss(colors, dark) }
}

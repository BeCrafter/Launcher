// 点在便签代码块预览上的位置,映到围栏正文里的一个字符。
// 空白和内边距钳到最近的一行,使得选区落在替换范围内部,预览才会让开。

export interface CodeHit {
  /** 围栏正文的行,从 0 起 */
  line: number
  /** 该行内的字符下标 */
  column: number
}

/**
 * localX / localY 是点击相对预览块左上角的位置。
 * pad 与 lineHeight 用像素自己的值,这里只做钳制。
 */
export function codeHitAt(
  lines: readonly string[],
  localX: number,
  localY: number,
  padX: number,
  padY: number,
  lineHeight: number
): CodeHit {
  const count = Math.max(1, lines.length)
  const height = lineHeight > 0 ? lineHeight : 1
  const raw = Math.floor((localY - padY) / height)
  const line = Math.min(count - 1, Math.max(0, raw))
  const text = lines[line] ?? ''
  const column = Math.min(text.length, Math.max(0, Math.round(localX - padX)))
  return { line, column }
}

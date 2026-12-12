// 列表标记的两种规范化，和源码档 Tab 缩进的规则同源（`md-list-syntax`）：
//
//   · 解析前：`a.` / `i.` 这类有序层级写成 `1.`，否则 GFM 解析器只当正文
//     （源码档认它们，预览也按 a. / i. 排版）；
//   · 写出后：无序标记按上一级循环 `-` → `*` → `+`，有序层级按有序上级的个数
//     循环 十进制 → 字母 → 罗马，序号沿用序列化出来的数字。
//
// 只处理列表项自己的标记行；围栏代码块原样跳过，任务项不动。

import {
  THEMATIC_BREAK_RE,
  parseListLine,
  formatOrderedToken,
  listSyntaxAt,
  QUOTE_PREFIX_RE,
  type ListLineSyntax,
  type OrderedStyle
} from './md-list-syntax'

/** 上一级无序标记 → 本级（与源码档同源，业内常见的 `- * +` 循环）。 */
export const CHILD_BULLET: Readonly<Record<string, string>> = { '-': '*', '*': '+', '+': '-' }

const BULLET_STYLE: Readonly<Record<string, 'disc' | 'circle' | 'square'>> = {
  '-': 'disc',
  '*': 'circle',
  '+': 'square'
}

/** 这一级无序标记在预览里画成什么形状。 */
export function bulletShape(marker: string): 'disc' | 'circle' | 'square' {
  return BULLET_STYLE[marker] ?? 'disc'
}

interface Fence {
  char: string
  length: number
}

/** 这一行是不是围栏开关；是的话返回新的围栏状态（闭合时 null）。 */
export function fenceStep(line: string, open: Fence | null): { fence: Fence | null; inside: boolean } {
  const quote = QUOTE_PREFIX_RE.exec(line)?.[1] ?? ''
  const body = line.slice(quote.length)
  if (open !== null) {
    const close = new RegExp(`^\\s*\\${open.char}{${open.length},}\\s*$`)
    return { fence: close.test(body) ? null : open, inside: true }
  }
  const match = /^\s*(`{3,}|~{3,})(.*)$/.exec(body)
  if (match === null) return { fence: null, inside: false }
  const marker = match[1]
  return { fence: { char: marker[0], length: marker.length }, inside: true }
}

/**
 * 源码里列表项的语法，按出现顺序排开。
 * 实时档按这个顺序给文档里的 list_item 上标记 —— 顺序和 remark 的
 * 深度优先遍历一致，所以任意手写的无序符号 / 有序写法都能画成预览那个样子。
 * 围栏里的行不算；顶格 `a. 注意` 这种句子也不算（和解析同一条口径）。
 * 档位 / 序号由 `listSyntaxAt` 定：`i.` 在罗马档里就是 1 而不是字母第 9 项。
 */
export function sourceListSyntaxes(markdown: string): ListLineSyntax[] {
  const lines = markdown.split('\n')
  const out: ListLineSyntax[] = []
  let fence: Fence | null = null
  for (let i = 0; i < lines.length; i += 1) {
    const step = fenceStep(lines[i], fence)
    fence = step.fence
    if (step.inside) continue
    const syntax = listSyntaxAt(lines, i)
    if (syntax === null) continue
    if (THEMATIC_BREAK_RE.test(lines[i].slice(syntax.quote.length))) continue
    out.push(syntax)
  }
  return out
}

/** 只要标记字符（`-` / `+` / `*` / `1.` …）时用这个。 */
export function sourceListMarkers(markdown: string): string[] {
  return sourceListSyntaxes(markdown).map((syntax) => syntax.marker)
}

/**
 * 把无序列表标记统一成 `-`，只为解析。
 *
 * 预览把「同一缩进、中间最多一个空行」的无序项并成一个列表，不管符号是
 * `-` / `+` / `*`；GFM（remark）见到换符号就另起一个列表。解析前抹平符号，
 * 两边分组才一致；每个圆点画成什么样仍看源码（见 `sourceListMarkers`），
 * 不受这里影响。只改列表项自己的标记行，围栏里的行和分隔线不动。
 */
export function normalizeBulletMarkers(markdown: string): string {
  const lines = markdown.split('\n')
  const out = lines.slice()
  let fence: Fence | null = null
  for (let i = 0; i < lines.length; i += 1) {
    const step = fenceStep(lines[i], fence)
    fence = step.fence
    if (step.inside) continue
    const syntax = listSyntaxAt(lines, i)
    if (syntax === null || syntax.ordered) continue
    if (THEMATIC_BREAK_RE.test(lines[i].slice(syntax.quote.length))) continue
    const at = syntax.quote.length + syntax.indent.length
    out[i] = lines[i].slice(0, at) + '-' + lines[i].slice(at + syntax.marker.length)
  }
  return out.join('\n')
}

/**
 * 解析前把字母 / 罗马有序标记换成十进制。
 * 只换 `listSyntaxAt` 认得的那几行 —— 顶格 `a. 注意` 是句子，不能动。
 */
export function decimalizeListMarkers(markdown: string): string {
  const lines = markdown.split('\n')
  const out = lines.slice()
  let fence: Fence | null = null
  for (let i = 0; i < lines.length; i += 1) {
    const step = fenceStep(lines[i], fence)
    fence = step.fence
    if (step.inside) continue
    const syntax = listSyntaxAt(lines, i)
    if (syntax === null || !syntax.ordered || syntax.task) continue
    if (syntax.style === null || syntax.style === 0 || syntax.number === null) continue
    const at = syntax.quote.length + syntax.indent.length
    out[i] =
      lines[i].slice(0, at) +
      `${syntax.number}${syntax.delimiter ?? '.'}` +
      lines[i].slice(at + syntax.marker.length)
  }
  return out.join('\n')
}

interface Frame {
  indent: number
  ordered: boolean
  marker: string
}

/**
 * 写出后按源码档的约定重排标记。无序标记跟着上一级循环，有序层级按
 * 有序上级个数循环；任务项和分隔线不动。
 */
export function formatListMarkers(markdown: string): string {
  const lines = markdown.split('\n')
  const out = lines.slice()
  const stacks = new Map<string, Frame[]>()
  let fence: Fence | null = null
  for (let i = 0; i < lines.length; i += 1) {
    const step = fenceStep(lines[i], fence)
    fence = step.fence
    if (step.inside) continue
    const line = lines[i]
    const syntax = parseListLine(line)
    if (syntax === null || syntax.task) continue
    const body = line.slice(syntax.quote.length)
    // 分隔线和列表长得像（`- - -`），但它不是列表，换标记会把线拆坏。
    if (THEMATIC_BREAK_RE.test(body)) continue

    const stack = stacks.get(syntax.quote) ?? []
    while (stack.length > 0 && stack[stack.length - 1].indent >= syntax.indent.length) stack.pop()
    const parent = stack[stack.length - 1]
    const at = syntax.quote.length + syntax.indent.length

    if (syntax.ordered) {
      if (syntax.number !== null) {
        const tier = (stack.filter((frame) => frame.ordered).length % 3) as OrderedStyle
        const token = formatOrderedToken(syntax.number, tier)
        const delimiter = syntax.delimiter ?? '.'
        out[i] = line.slice(0, at) + token + delimiter + line.slice(at + syntax.marker.length)
      }
      stack.push({ indent: syntax.indent.length, ordered: true, marker: syntax.marker })
    } else {
      const marker = parent === undefined || parent.ordered ? '-' : (CHILD_BULLET[parent.marker] ?? '-')
      out[i] = line.slice(0, at) + marker + line.slice(at + syntax.marker.length)
      stack.push({ indent: syntax.indent.length, ordered: false, marker })
    }
    stacks.set(syntax.quote, stack)
  }
  return out.join('\n')
}

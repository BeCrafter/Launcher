// 段落对齐的读写(纯函数)。
//
// Markdown **没有**段落对齐的标准语法。实践中可移植的只有 HTML 的 align 属性 ——
// GitHub 认、Obsidian 也认,拿到别处不会变成一堵字面文本。
//
// 这是本项目第二处、也是最后一处「认一小段 HTML」:和表格单元格里的 `<br>` 一样,
// 它是**字面量匹配 + 产 React 节点**,不是解析 HTML —— 块里的其它任何标签照样按纯文本转义。
//
// 包出来的形态:
//
//   <div align="center">
//
//   这一段会居中
//
//   </div>

export type TextAlign = 'left' | 'center' | 'right'

import { linePrefix, type EmbedRange } from './note-media-size'

/**
 * 改对齐包裹里正文，返回新的整篇正文；区间对不上返回 null。
 *
 * 只换标签之间的行（开 / 闭标签原样保留，方向也不动 —— 换方向走底栏的对齐按钮）。
 * 每一行都带上原包裹行的前缀（引用里的 `> `），否则正文会跑到引用外面去。
 */
export function setAlignBody(body: string, range: EmbedRange, inner: string): string | null {
  const lines = body.split('\n')
  const { from, to } = range
  if (from < 0 || to >= lines.length || to <= from) return null
  const prefix = linePrefix(lines[from]!)
  const open = alignOpenOf(lines[from]!.slice(prefix.length))
  if (open === null) return null
  const closePrefix = linePrefix(lines[to]!)
  if (!isAlignClose(lines[to]!.slice(closePrefix.length), open.tag)) return null
  const innerLines = inner.split('\n').map((line) => prefix + line)
  lines.splice(from + 1, to - from - 1, ...innerLines)
  return lines.join('\n')
}

/**
 * 在**当前**正文里重新定位对齐块。
 *
 * 实时档第一次画块时 store 里的正文可能还落后一步，按那次算出的行区间去改
 * 会改到别处（甚至第 0 行）。点铅笔时拿最新正文再找一遍：先信提示区间，
 * 对不上就按「标签之间的正文」匹配；有多个同文的块时取离提示最近的那个。
 * 找不到返回 null，调用方退回原区间。
 */
export function findAlignRange(body: string, hint: EmbedRange, inner: string): EmbedRange | null {
  const lines = body.split('\n')
  const closedAt = (from: number): number => {
    const prefix = linePrefix(lines[from]!)
    const open = alignOpenOf(lines[from]!.slice(prefix.length))
    if (open === null) return -1
    for (let j = from + 1; j < lines.length; j += 1) {
      const p = linePrefix(lines[j]!)
      if (isAlignClose(lines[j]!.slice(p.length), open.tag)) return j
    }
    return -1
  }
  if (hint.from >= 0 && hint.to < lines.length && hint.to > hint.from) {
    const to = closedAt(hint.from)
    if (to === hint.to) return hint
  }
  const want = inner.trim()
  const hits: EmbedRange[] = []
  for (let from = 0; from < lines.length; from += 1) {
    if (alignOpenOf(lines[from]!.slice(linePrefix(lines[from]!).length)) === null) continue
    const to = closedAt(from)
    if (to < 0) continue
    const text = lines
      .slice(from + 1, to)
      .map((line) => line.slice(linePrefix(line).length))
      .join('\n')
      .trim()
    if (text === want) hits.push({ from, to })
  }
  if (hits.length === 1) return hits[0]!
  if (hits.length > 1) {
    return hits.reduce((a, b) =>
      Math.abs(a.from - hint.from) <= Math.abs(b.from - hint.from) ? a : b
    )
  }
  return null
}

/**
 * 只认「独占一行、带 align=left/center/right 的 HTML 开标签」。
 *
 * **标签名不写死**:`div` / `p` / `span` / 自定义标签都行 —— 判据是「标签 + align 属性」
 * 本身,而不是「必须是 div」。闭合行则按**同一个标签名**配对(见 `isAlignClose`)。
 */
const OPEN_RE = /^\s*<([a-z][a-z0-9-]*)\s+align=["']?(left|center|right)["']?\s*>\s*$/i

export interface AlignOpen {
  /** 开标签名(小写)。闭合行必须与它同名 */
  tag: string
  dir: TextAlign
}

/** 读出对齐包裹的开启行(标签名 + 方向);不是返回 null */
export function alignOpenOf(line: string): AlignOpen | null {
  const m = OPEN_RE.exec(line)
  return m === null ? null : { tag: m[1].toLowerCase(), dir: m[2].toLowerCase() as TextAlign }
}

/** 这一行是不是对齐包裹的开启行 */
export function isAlignOpen(line: string): boolean {
  return alignOpenOf(line) !== null
}

/**
 * 这一行是不是闭合行。
 * 传了 `tag` 就只认**同名**闭合标签(`<span align>` 必须 `</span>`);
 * 不传则任意标签的闭合行都算(仅用于不关心配对的场景)。
 */
export function isAlignClose(line: string, tag?: string): boolean {
  if (tag !== undefined) {
    return new RegExp(`^\\s*</${tag}\\s*>\\s*$`, 'i').test(line)
  }
  return /^\s*<\/[a-z][a-z0-9-]*\s*>\s*$/i.test(line)
}

/** 读出某一行的对齐方向;不是开启行返回 null */
export function alignOf(line: string): TextAlign | null {
  return alignOpenOf(line)?.dir ?? null
}

export function openLine(dir: TextAlign): string {
  return `<div align="${dir}">`
}

export const CLOSE_LINE = '</div>'

/**
 * 把 `[from, to]` 这段行设成 `dir` 对齐,返回**新的整篇正文**;区间非法返回 null。
 *
 * 几个刻意的行为:
 *   · 这段**已经被包着**时,先把旧的包裹行摘掉再重新包 —— 所以反复点不同对齐
 *     不会套娃成三层 div;
 *   · `dir === 'left'` 等于**只摘不包**(左对齐就是 Markdown 的默认);
 *   · 前后各留一个空行,否则 HTML 块会和相邻段落粘在一起(GFM 要求 HTML 块前后空行)。
 */
export function setBlockAlign(body: string, from: number, to: number, dir: TextAlign): string | null {
  const lines = body.split('\n')
  if (from < 0 || to >= lines.length || to < from) return null

  // 引用里的对齐块和普通段落混在同一篇里：比较标签、找空行都得先摘掉 `> ` 前缀，
  // 否则 `> <div align=…>` 认不出来，反复点会套娃；新加的空白分隔行也要带 `>`，
  // 不然引用在这里就被截断了。
  const quotePrefix = (line: string): string => /^(?:\s*>\s?)*/.exec(line)?.[0] ?? ''
  const withoutQuote = (line: string): string => line.slice(quotePrefix(line).length)
  const isBlankLine = (line: string): boolean => withoutQuote(line).trim() === ''

  // 往外**跳过空行**去找包裹行 —— 我们自己就会在包裹行与内容之间插空行,
  // 只看紧邻的那一行会找不到,于是反复点对齐就套娃了。
  let s0 = from
  let e0 = to
  /** 找到的包裹标签名;闭合行只认与它同名的标签 */
  let openTag: string | null = null
  let up = s0 - 1
  while (up >= 0 && isBlankLine(lines[up])) up--
  if (up >= 0) {
    const open = alignOpenOf(withoutQuote(lines[up]))
    if (open !== null) {
      s0 = up
      openTag = open.tag
    }
  }
  // 只有确实找到开启行时才去找闭合行;否则一段普通文字后面孤零零的 </div>
  // 会被误当成包裹的一部分
  if (openTag !== null) {
    let down = e0 + 1
    while (down < lines.length && isBlankLine(lines[down])) down++
    if (down < lines.length && isAlignClose(withoutQuote(lines[down]), openTag)) e0 = down
  }

  const before = lines.slice(0, s0)
  const after = lines.slice(e0 + 1)
  // 去掉旧包裹行与首尾空行 —— 于是「同一段同一方向连做两次」结果完全相同
  const inner = lines.slice(s0, e0 + 1).filter((l, i, arr) => {
    const isEdge = i === 0 || i === arr.length - 1
    if (!isEdge) return true
    return !(alignOpenOf(withoutQuote(l)) !== null || isAlignClose(withoutQuote(l), openTag ?? undefined))
  })
  while (inner.length > 0 && isBlankLine(inner[0])) inner.shift()
  while (inner.length > 0 && isBlankLine(inner[inner.length - 1])) inner.pop()
  if (inner.length === 0) return null

  // 包裹行的引用前缀跟着正文走：`> 文字` 包成 `> <div>` / `>` / `> </div>`。
  const wrapQuote = quotePrefix(inner[0] ?? lines[from] ?? '')
  const blank = wrapQuote.trimEnd()
  // 'left' 就是 Markdown 的默认,只摘不包
  const out =
    dir === 'left'
      ? [...before, ...inner, ...after]
      : [
          ...before,
          `${wrapQuote}${openLine(dir)}`,
          blank,
          ...inner,
          blank,
          `${wrapQuote}${CLOSE_LINE}`,
          ...after
        ]
  return out.join('\n')
}

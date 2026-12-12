// 块级公式的写回(纯函数)。
//
// 实时档 / 预览里画出来的公式由预览接管,源码仍是唯一的真相。编辑保存时
// 按围栏的行区间整段重写:
//   · ```math / ```latex 围栏 → 仍是同样标记的围栏(语言统一写成 math);
//   · `$$…$$`(单行或多行) → 仍是 `$$` 包起来的块。
// 引用 / 提示块里的前缀(> )原样带着,否则公式会被搬到容器外面。

import { linePrefix, type EmbedRange } from './note-media-size'

/**
 * 从第 `i` 行起读一段公式:`$$…$$`(单行或多行)或 ```math / ```latex 围栏。
 * 返回行区间与 TeX 源码;不是公式返回 null。
 */
function mathAt(lines: string[], i: number): { from: number; to: number; tex: string } | null {
  const line = lines[i] ?? ''
  const prefix = linePrefix(line)
  const open = line.slice(prefix.length)

  const fence = /^\s*(`{3,}|~{3,})\s*(?:math|latex)\b/i.exec(open)
  if (fence !== null) {
    const marker = fence[1]!
    const closeRe = new RegExp('^\\s*' + marker[0] + '{' + marker.length + ',}\\s*$')
    const body: string[] = []
    let j = i + 1
    while (j < lines.length) {
      const inner = lines[j]!.slice(linePrefix(lines[j]!).length)
      if (closeRe.test(inner)) break
      body.push(inner)
      j += 1
    }
    if (j >= lines.length) return null
    return { from: i, to: j, tex: body.join('\n') }
  }

  const single = /^\s*\$\$(.*)\$\$\s*$/.exec(open)
  if (single !== null) return { from: i, to: i, tex: single[1]! }

  if (open.trim() !== '$$') return null
  const body: string[] = []
  let j = i + 1
  while (j < lines.length) {
    const inner = lines[j]!.slice(linePrefix(lines[j]!).length)
    if (inner.trim() === '$$') break
    body.push(inner)
    j += 1
  }
  if (j >= lines.length) return null
  return { from: i, to: j, tex: body.join('\n') }
}

/**
 * 编辑那一刻用**当前正文**重新对准公式的行区间。
 *
 * 与 `findEmbedRange` 同一个理由:刚插入时渲染那一帧拿到的正文可能还没跟上，
 * 按行号算出来的区间会退化。提示区间对得上就用它，否则按 TeX 原文找唯一一段。
 */
export function findMathRange(body: string, hint: EmbedRange, tex: string): EmbedRange | null {
  const lines = body.split('\n')
  const hinted = mathAt(lines, hint.from)
  if (hinted !== null && hinted.to === hint.to && hinted.tex.trim() === tex.trim()) {
    return { from: hinted.from, to: hinted.to }
  }
  const hits: EmbedRange[] = []
  for (let i = 0; i < lines.length; i += 1) {
    const block = mathAt(lines, i)
    if (block === null) continue
    if (block.tex.trim() === tex.trim()) hits.push({ from: block.from, to: block.to })
    i = block.to
  }
  return hits.length === 1 ? hits[0]! : null
}

/**
 * 把 `[from, to]` 这段公式改成 `tex`,返回新的整篇正文;区间对不上返回 null。
 *
 * `to` 是闭合围栏 / 闭合 `$$` 那一行(含)。单行 `$$ tex $$` 时 `from === to`。
 */
export function setMathInBody(body: string, range: EmbedRange, tex: string): string | null {
  const lines = body.split('\n')
  const { from, to } = range
  if (from < 0 || to >= lines.length || to < from) return null
  const prefix = linePrefix(lines[from]!)
  const open = lines[from]!.slice(prefix.length)

  const fence = /^\s*(`{3,}|~{3,})\s*(?:math|latex)\b/i.exec(open)
  if (fence !== null) {
    const marker = fence[1]!
    const inner = tex.split('\n').map((line) => prefix + line)
    lines.splice(from, to - from + 1, `${prefix}${marker}math`, ...inner, `${prefix}${marker}`)
    return lines.join('\n')
  }

  const single = /^\s*\$\$(.*)\$\$\s*$/.exec(open)
  if (single !== null) {
    if (from !== to) return null
    lines[from] = `${prefix}$$${tex}$$`
    return lines.join('\n')
  }

  if (open.trim() !== '$$') return null
  const inner = tex.split('\n').map((line) => prefix + line)
  lines.splice(from, to - from + 1, `${prefix}$$`, ...inner, `${prefix}$$`)
  return lines.join('\n')
}

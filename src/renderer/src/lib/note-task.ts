// 任务清单勾选 → 源文件回写(纯函数)。
//
// 预览里的复选框不是装饰:勾一下要真的把 `- [ ]` 改成 `- [x]`。但预览渲染与源文件之间
// 只靠**行号**关联,而用户可能刚改过那一行 —— 所以这里先校验该行仍是任务项,不是就返回 null
// 让调用方放弃(而不是把别的内容改坏)。
//
// 识别口径统一在 `md-list-syntax.ts`:引用前缀、缩进、无序/有序标记、宽松的 `[]` 都在那一处。
// 已经是标准写法的行,只把 `[ ]` / `[x]` 那一段换掉,其余字节不动。
// 宽松写法在勾选时一起收成标准前缀,避免源码里留下 `-[]`。

import { fenceStep } from './list-markers'
import { canonicalTaskPrefix, taskLineNormalize } from './md-list-continuation'
import { parseListLine } from './md-list-syntax'

/**
 * 翻转第 `line` 行的勾选状态,返回新的正文;无法安全改写时返回 null。
 * `line` 是**正文里的行号**(frontmatter 已剥离),与渲染器给出的下标同一坐标系。
 */
export function toggleTaskLine(body: string, line: number, next: boolean): string | null {
  if (!Number.isInteger(line) || line < 0) return null
  const lines = body.split('\n')
  if (line >= lines.length) return null

  const text = lines[line]
  const syntax = parseListLine(text)
  if (syntax === null || !syntax.task) return null // 那一行已经不是任务项了(用户改过)→ 放弃,不猜

  if (syntax.checked === next) return null // 已经是目标状态:不改,省掉一次无意义的写盘与 updated 前移

  // 标准行只翻括号。宽松行顺手收成 `标记 [ ] ` / `标记 [x] `,正文、缩进、引用前缀留着。
  const flipped = syntax.canonical
    ? `${text.slice(0, syntax.taskFrom)}${next ? '[x]' : '[ ]'}${text.slice(syntax.taskTo)}`
    : `${canonicalTaskPrefix({ ...syntax, checked: next })}${text.slice(syntax.contentStart)}`
  if (flipped === text) return null
  lines[line] = flipped
  return lines.join('\n')
}

/**
 * 把围栏以外的宽松任务行收成标准前缀。
 * 已经标准的行、链接、普通文字、围栏里的字面量都逐字节不动。
 * 列表标记（`-` / `*` / `+` / `1.`）保留,不整篇重排。
 */
export function canonicalizeLooseTasks(text: string): string {
  const lines = text.split('\n')
  let fence: Parameters<typeof fenceStep>[1] = null
  let changed = false
  for (let index = 0; index < lines.length; index += 1) {
    const step = fenceStep(lines[index], fence)
    fence = step.fence
    if (step.inside) continue
    const norm = taskLineNormalize(lines[index])
    if (norm === null) continue
    lines[index] = norm.insert + lines[index].slice(norm.to)
    changed = true
  }
  return changed ? lines.join('\n') : text
}


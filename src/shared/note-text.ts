// 正文的两个廉价派生量:摘要与任务计数。
//
// 它们同时被 main 的扫库(列表 payload)和渲染层(编辑草稿的即时覆盖)使用,
// 所以放在 shared —— 两处各写一份的话,日历里「边打字边变」的摘要会和保存后的摘要对不上。

import { EXCERPT_MAX } from './notes'

/** 第一行有效正文(跳过标题行、图片行、围栏代码),最多 EXCERPT_MAX 字符 */
export function excerptOf(body: string): string {
  let inFence = false
  for (const raw of body.split('\n')) {
    const line = raw.trim()
    if (/^(?:```|~~~)/.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence || line === '' || line.startsWith('#')) continue
    if (line.startsWith('![')) continue // 图片行当摘录没有意义
    const stripped = line.replace(/^(?:>\s*)*(?:[-*+]\s+|\d+[.)]\s+)?/, '')
    return stripped.slice(0, EXCERPT_MAX)
  }
  return ''
}

/** 列表项任务:`- [ ]` / `* [x]` / `1. [X]`,可带引用前缀 */
const TASK_LINE_RE = /^\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[[ \t]*([xX]?)[ \t]*\](?![(\[])/

/**
 * 统计任务清单。围栏代码里的 `- [ ]` 是示例文本,不算;
 * 只认列表项(和预览里会渲染成复选框的范围一致)。
 */
export function countTasks(body: string): { done: number; total: number } {
  let done = 0
  let total = 0
  let fence: { char: string; len: number } | null = null
  for (const line of body.split('\n')) {
    const opened = /^\s{0,3}(`{3,}|~{3,})/.exec(line)
    if (opened !== null) {
      const run = opened[1]!
      if (fence === null) fence = { char: run[0]!, len: run.length }
      else if (run[0] === fence.char && run.length >= fence.len) fence = null
      continue
    }
    if (fence !== null) continue
    const m = TASK_LINE_RE.exec(line)
    if (m === null) continue
    total += 1
    if (m[1] === 'x' || m[1] === 'X') done += 1
  }
  return { done, total }
}

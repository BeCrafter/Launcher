// 源码档里随手把宽松任务收成标准前缀。
//
// 不在每一次开笔记时改文件:程序整篇替换（换笔记、用例重置）没有 input / delete，原样留下。
// 用户写完这一行（括号后已有正文）、光标离开这一行、或行尾回车，才改。
// 光标还停在空记号上时先不动，否则 `- [x]` 接着打 `(` 会变不成链接。
// 改写并进同一笔事务，一次撤销回到这一下之前。

import {
  EditorState,
  Transaction,
  type Extension,
  type TransactionSpec
} from '@codemirror/state'
import { inCodeBlockState } from './editor-code-block'
import { fenceStep } from './list-markers'
import { taskLineNormalize } from './md-list-continuation'

export function looseTaskEditExtension(): Extension {
  return EditorState.transactionFilter.of((tr) => normalizeLooseTaskTransaction(tr))
}

export function normalizeLooseTaskTransaction(
  tr: Transaction
): Transaction | readonly TransactionSpec[] {
  const event = tr.annotation(Transaction.userEvent) ?? ''
  if (event.includes('compose') || event.startsWith('undo') || event.startsWith('redo')) return tr

  if (!tr.docChanged) {
    const leave = leaveChange(tr)
    if (leave !== null) return [tr, { changes: leave, sequential: true }]
    // 光标落进行尾已有正文的宽松任务，也收。行内拖选不算。
    const entered = enteredChange(tr)
    return entered === null ? tr : [tr, { changes: entered, sequential: true }]
  }
  if (!tr.isUserEvent('input') && !tr.isUserEvent('delete')) return tr
  const changes = inputChanges(tr)
  return changes.length === 0 ? tr : [tr, { changes, sequential: true }]
}

function fencedLineNumbers(doc: { lines: number; line: (n: number) => { text: string } }): Set<number> {
  const inside = new Set<number>()
  let fence: Parameters<typeof fenceStep>[1] = null
  for (let number = 1; number <= doc.lines; number += 1) {
    const step = fenceStep(doc.line(number).text, fence)
    fence = step.fence
    if (step.inside) inside.add(number)
  }
  return inside
}

function inputChanges(tr: Transaction): { from: number; to: number; insert: string }[] {
  const doc = tr.newDoc
  const selection = tr.newSelection
  const fenced = fencedLineNumbers(doc)
  const inverted = tr.changes.invert(tr.startState.doc)
  const out: { from: number; to: number; insert: string }[] = []
  const seen = new Set<number>()
  tr.changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
    const start = doc.lineAt(Math.min(fromB, doc.length)).number
    const end = doc.lineAt(Math.min(Math.max(fromB, toB), doc.length)).number
    for (let number = start; number <= end; number += 1) {
      if (seen.has(number)) continue
      seen.add(number)
      const line = doc.line(number)
      if (fenced.has(number)) continue
      const mapped = inverted.mapPos(line.from, 1)
      const oldPos = Math.min(mapped === null ? 0 : mapped, tr.startState.doc.length)
      if (inCodeBlockState(tr.startState, oldPos)) continue
      const norm = taskLineNormalize(line.text)
      if (norm === null) continue
      const onLine = selection.ranges.some((range) => range.head >= line.from && range.head <= line.to)
      if (norm.empty && onLine) continue
      const inMarker = selection.ranges.some(
        (range) => range.head >= line.from && range.head < line.from + norm.to
      )
      if (inMarker) continue
      if (
        selection.ranges.some(
          (range) => !range.empty && range.from < line.to && range.to > line.from
        )
      ) {
        continue
      }
      out.push({ from: line.from + norm.from, to: line.from + norm.to, insert: norm.insert })
    }
  })
  out.sort((a, b) => a.from - b.from)
  return out
}

function enteredChange(tr: Transaction): { from: number; to: number; insert: string } | null {
  const before = tr.startState.selection.main
  if (!before.empty) return null
  const after = tr.newSelection.main
  if (!after.empty) return null
  const doc = tr.startState.doc
  const line = doc.lineAt(Math.min(after.head, doc.length))
  if (doc.lineAt(Math.min(before.head, doc.length)).number === line.number) return null
  if (inCodeBlockState(tr.startState, line.from)) return null
  if (fencedLineNumbers(doc).has(line.number)) return null
  const norm = taskLineNormalize(line.text)
  if (norm === null || norm.empty) return null
  return { from: line.from + norm.from, to: line.from + norm.to, insert: norm.insert }
}

function leaveChange(tr: Transaction): { from: number; to: number; insert: string } | null {
  const next = tr.newSelection.main
  if (!next.empty) return null
  const prevLine = tr.startState.doc.lineAt(tr.startState.selection.main.head)
  const nextLine = tr.newDoc.lineAt(next.head)
  if (prevLine.number === nextLine.number) return null
  if (inCodeBlockState(tr.startState, prevLine.from)) return null
  if (fencedLineNumbers(tr.startState.doc).has(prevLine.number)) return null
  const norm = taskLineNormalize(prevLine.text)
  if (norm === null) return null
  return { from: prevLine.from + norm.from, to: prevLine.from + norm.to, insert: norm.insert }
}

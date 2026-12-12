// 实时档写回的纯规则。编辑面本身是预览里的那一块 DOM，
// 这里只决定：光标在源码的哪、这一块的源码怎么拼回去、回车会把哪一块拆开。

import { indentMarkdownLine, listSyntaxAt, parseListLine } from './md-list-syntax'
import type { LiveBlockSource } from './live-block'

const HEAD_RE = /^(#{1,10})\s+/
const FENCE_RE = /^\s*(`{3,}|~{3,})/

/** 编辑面里可见文字的第 `visible` 个字，在源码里是第几个。记号字符不算 */
export function sourceOffsetFor(text: string, visible: number): number {
  let seen = 0
  let index = 0
  while (index < text.length && seen < visible) {
    if (text[index] === '\\' && index + 1 < text.length) {
      index += 2
      seen += 1
      continue
    }
    const mark = markAt(text, index)
    if (mark !== null && !mark.counts) {
      index += mark.length
      continue
    }
    index += 1
    seen += 1
  }
  return index
}

/** 源码第 `source` 个字符，在编辑面的可见文字里是第几个 */
export function visibleOffsetFor(text: string, source: number): number {
  let seen = 0
  let index = 0
  const end = Math.min(source, text.length)
  while (index < end) {
    if (text[index] === '\\' && index + 1 < text.length) {
      index += 2
      seen += 1
      continue
    }
    const mark = markAt(text, index)
    if (mark !== null && !mark.counts) {
      index += mark.length
      continue
    }
    index += 1
    seen += 1
  }
  return seen
}

const MARKERS = ['**', '~~', '==', '`', '*', '~', '^']

function markAt(text: string, index: number): { length: number; counts: boolean } | null {
  for (const marker of MARKERS) {
    if (!text.startsWith(marker, index)) continue
    const close = text.indexOf(marker, index + marker.length)
    if (close < 0) return { length: marker.length, counts: true }
    return { length: marker.length, counts: false }
  }
  if (text[index] === '[') {
    const end = text.indexOf(']', index + 1)
    if (end > index && text[end + 1] === '(') return { length: 1, counts: false }
  }
  if (text[index] === ']' && text[index + 1] === '(') {
    const end = text.indexOf(')', index + 2)
    if (end > index) return { length: end - index + 1, counts: false }
  }
  return null
}

export interface LiveEdit {
  from: number
  to: number
  text: string
  /** 回车之后光标该落在哪一块。不换块就是 null */
  nextFrom: number | null
  /** 这一次只改了结构（退出列表、退缩进），正文一个字都没动。调用方不要把它当成内容没变而跳过。 */
  structural?: boolean
}

/**
 * 把编辑面里的可见文字写回这一块。
 * 回车在段落、标题、列表项里会拆出下一块；引用块里只是换行。
 */
export function applyLiveEdit(body: string, block: LiveBlockSource, visible: string, caret: number): LiveEdit {
  const lines = visible.split('\n')
  const at = lineOf(visible, caret)
  // 代码围栏里的换行就是代码的换行,不拆段。引用前缀套在内层块自己的记号外面。
  if (block.plain === true) return { from: block.from, to: block.to, text: visible, nextFrom: null }
  // 刚插入的空段落用零宽标记占位。一写字就去掉标记；还没写就留着，好让编辑面还在。
  if (block.text === '' && block.marker === '') {
    const typed = visible.replaceAll('\u200b', '')
    if (typed === '') return { from: block.from, to: block.to, text: '\u200b', nextFrom: null }
    return { from: block.from, to: block.to, text: typed, nextFrom: null }
  }
  const marker = block.marker.startsWith('> ') ? block.marker.slice(2) : block.marker
  const inner = marker === block.marker ? block : { ...block, marker }
  const edit = marker === '' ? plainEdit(inner, lines, at) : HEAD_RE.test(marker) ? headingEdit(inner, lines, at) : listEdit(body, inner, lines, at)
  // 段首退格：缩进的列表先退一级；已经顶格的列表退出成普通段落。正文不动。
  if (at.line === 0 && at.column === 0 && lines.length === 1 && block.marker !== '' && !block.marker.startsWith('> ')) {
    const lifted = liftListItem(body, block)
    if (lifted !== null) return lifted
  }
  if (!block.marker.startsWith('> ')) return edit
  return {
    ...edit,
    text: edit.text
      .split('\n')
      .map((line) => (line === '' ? '>' : `> ${line}`))
      .join('\n')
  }
}

function plainEdit(block: LiveBlockSource, lines: string[], at: { line: number; column: number }): LiveEdit {
  if (lines.length === 1) return { from: block.from, to: block.to, text: lines[0] ?? '', nextFrom: null }
  if (at.line === 0 && at.column === 0 && (lines[0] ?? '') === '') {
    return { from: block.from, to: block.to, text: ['', ...lines.slice(1)].join('\n'), nextFrom: block.from + 1 }
  }
  const cut = Math.min(lines.length - 1, Math.max(1, at.line))
  const head = lines.slice(0, cut).join('\n')
  const tail = lines.slice(cut)
  return {
    from: block.from,
    to: block.to,
    text: [head, '', ...tail].join('\n'),
    nextFrom: block.from + head.split('\n').length + 1
  }
}

function headingEdit(block: LiveBlockSource, lines: string[], at: { line: number; column: number }): LiveEdit {
  const marker = block.marker
  if (lines.length === 1) return { from: block.from, to: block.from, text: marker + (lines[0] ?? ''), nextFrom: null }
  const first = lines[0] ?? ''
  const rest = lines.slice(1)
  if (at.line === 0) {
    return {
      from: block.from,
      to: block.from,
      text: [marker + first, '', ...rest].join('\n'),
      nextFrom: block.from + 2
    }
  }
  return {
    from: block.from,
    to: block.from,
    text: [marker + first, ...rest].join('\n'),
    nextFrom: block.from + 1
  }
}

function listEdit(
  body: string,
  block: LiveBlockSource,
  lines: string[],
  at: { line: number; column: number }
): LiveEdit {
  const marker = block.marker
  if (lines.length === 1 || (lines.length === 2 && lines.every((line) => line === '') && at.column === 0)) {
    const only = lines.find((line) => line !== '') ?? ''
    if (only === '' && at.column === 0) return { from: block.from, to: block.from, text: '', nextFrom: block.from }
    return { from: block.from, to: block.from, text: marker + (lines.length === 1 ? (lines[0] ?? '') : only), nextFrom: null }
  }
  const source = body.split('\n')
  const next = nextListMarker(source, block.from, marker)
  const first = marker + (lines[0] ?? '')
  const rest = lines.slice(1).map((line) => next + line)
  // 列表回车直接续下一项，中间不插空行。空项的退出走上面那条。
  const parts = [first, ...rest]
  return {
    from: block.from,
    to: block.from,
    text: parts.join('\n'),
    nextFrom: block.from + 1
  }
}

/**
 * 段首退格把列表项往外抬一级。
 * 有缩进就退两格（和工具栏的减少缩进同一条规则）；没有缩进就去掉列表记号，变成普通段落。
 * 正文一个字都不动，返回 null 表示这一行不是列表。
 */
function liftListItem(body: string, block: LiveBlockSource): LiveEdit | null {
  const lines = body.split('\n')
  const line = lines[block.from] ?? ''
  const syntax = parseListLine(line)
  if (syntax === null) return null
  const content = line.slice(syntax.contentStart)
  if (syntax.indent !== '') {
    const outdented = indentMarkdownLine(line, 'out')
    if (outdented === line) return null
    return { from: block.from, to: block.from, text: outdented, nextFrom: block.from, structural: true }
  }
  return { from: block.from, to: block.from, text: content, nextFrom: null, structural: true }
}

/** 有序列表续下一号。无序、任务保持原来的记号 */
function nextListMarker(lines: string[], line: number, marker: string): string {
  const syntax = listSyntaxAt(lines, line)
  if (syntax === null || !syntax.ordered || syntax.number === null || syntax.delimiter === null) return marker
  return `${syntax.indent}${syntax.number + 1}${syntax.delimiter}${syntax.gap}`
}

function lineOf(text: string, caret: number): { line: number; column: number } {
  const before = text.slice(0, Math.max(0, Math.min(caret, text.length)))
  const lines = before.split('\n')
  return { line: lines.length - 1, column: lines[lines.length - 1]?.length ?? 0 }
}

/** 点中的这一行是不是围栏、公式或表格。这些不进正文编辑 */
export function liveEditable(body: string, line: number): boolean {
  const lines = body.split('\n')
  const text = lines[line] ?? ''
  if (text.trim() === '') return false
  if (/^\s*\|.*\|\s*$/.test(text) || /^\s*\${2}/.test(text)) return false
  let open = false
  for (let i = 0; i <= line && i < lines.length; i++) {
    if (FENCE_RE.test(lines[i] ?? '')) open = !open
  }
  return !open
}

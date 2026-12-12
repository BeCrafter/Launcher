// 实时档点中一行之后,决定哪一块变成可编辑,以及写回时要带上的源码前缀。
// 前缀(标题的 `#`、列表记号、引用的 `>`、代码围栏)不进编辑面,写回时原样拼回去。
//
// 界限:正文和行内格式直接改这一块排好的字;标题层级、列表样式、缩进、
// 引用样式、插入代码块 / 图片 / 分隔线 / 折叠 / 表格 / 对齐 / 嵌入仍是工具栏的事,不在这里判。

import { listSyntaxAt } from './md-list-syntax'
import { parseCallout } from './markdown'

/** 一块可编辑的正文。光标位置不在这里 —— 它是点击时才知道的 */
export interface LiveBlockSource {
  from: number
  to: number
  text: string
  marker: string
  /** 代码围栏的正文是等宽源码,不套行内格式 */
  plain?: boolean
}

const HEAD_RE = /^(#{1,10})\s+(.*)$/
const QUOTE_RE = /^ {0,3}>\s?/
/** 刚插入、还没写字的段落。零宽，预览里看不见，但能和普通分隔空行区分开。 */
export const LIVE_GAP = '\u200b'

/**
 * 方向键走出当前块时，下一块从哪一行开始。
 * 往下跳过空行、围栏记号、表格和公式，落到下一块能编的正文上；往上同理。
 * 已经没有下一块时返回 null。
 */
export function adjacentLiveLine(body: string, from: number, dir: 'prev' | 'next'): number | null {
  const lines = body.split('\n')
  const step = dir === 'next' ? 1 : -1
  for (let line = from + step; line >= 0 && line < lines.length; line += step) {
    const block = liveBlockAt(body, line)
    if (block !== null && block.from !== from) return block.from
  }
  return null
}

/**
 * 点在两块之间的空白，或正文下面的空白时，新段落该插在哪一行前面。
 * `line` 是点中的那一行。点在文末空白（没有任何行）时传正文的行数，插到最后。
 * 新段落前后都留空行，所以它自己是一块，不会粘进旁边的段落。
 */
export function blankParagraphAt(body: string, line: number): { from: number; text: string } {
  const lines = body.split('\n')
  const at = Math.max(0, Math.min(line, lines.length))
  const own: string[] = []
  if (at > 0 && lines[at - 1].trim() !== '') own.push('')
  own.push(LIVE_GAP)
  if (at < lines.length && lines[at].trim() !== '') own.push('')
  return { from: at, text: own.join('\n') }
}

/**
 * 点在一块文字的上半，新段落插在这一块前面；点在下半，插在后面。
 * 点在文字外面（没有块）时按传入的行号。
 */
export function blankInsertLine(body: string, line: number, above: boolean): number {
  const block = liveBlockAt(body, line)
  if (block === null) return line
  if (!above) return block.to + 1
  const lines = body.split('\n')
  let at = block.from
  while (at > 0 && lines[at - 1].trim() === '') at -= 1
  return at
}

/** 点中的源文行属于哪一块。空行、围栏起止行、表格、公式不在这里编,返回 null */
export function liveBlockAt(body: string, line: number): LiveBlockSource | null {
  const lines = body.split('\n')
  if (line < 0 || line >= lines.length) return null

  const fence = fenceAt(lines, line)
  if (fence !== null) {
    if (fence.bodyFrom === null || line < fence.bodyFrom || line > fence.bodyTo) return null
    return {
      from: fence.bodyFrom,
      to: fence.bodyTo,
      text: lines.slice(fence.bodyFrom, fence.bodyTo + 1).join('\n'),
      marker: '',
      plain: true
    }
  }

  if (isMathLine(lines[line])) return null

  const head = HEAD_RE.exec(lines[line])
  if (head !== null) return { from: line, to: line, text: head[2], marker: `${head[1]} ` }

  const list = listSyntaxAt(lines, line)
  if (list !== null) {
    return { from: line, to: line, text: list.content, marker: lines[line].slice(0, list.contentStart) }
  }

  if (QUOTE_RE.test(lines[line])) return quoteBlockAt(lines, line)

  // 带标记的空行是刚插入、还没写字的段落。普通空行仍是分隔，不进编辑。
  if (lines[line] === LIVE_GAP) return { from: line, to: line, text: '', marker: '' }
  if (lines[line].trim() === '' || isTableRow(lines[line])) return null

  const range = expandWhile(lines, line, (l, i) => l.trim() !== '' && !startsBlock(lines, i))
  return {
    from: range.from,
    to: range.to,
    text: lines.slice(range.from, range.to + 1).join('\n'),
    marker: ''
  }
}

/**
 * 引用里按内层块编,不把整段引用压成一行字。
 * 点在提示块标记上时改的是标题,标记本身留在编辑面外面。
 */
function quoteBlockAt(lines: string[], line: number): LiveBlockSource | null {
  const range = expandWhile(lines, line, (l) => QUOTE_RE.test(l))
  const inner = lines.slice(range.from, range.to + 1).map((l) => l.replace(QUOTE_RE, ''))
  const at = line - range.from
  const callout = parseCallout(inner[0] ?? '')
  if (callout !== null && at === 0) {
    const marker = inner[0].slice(0, inner[0].length - callout.title.length)
    return { from: line, to: line, text: callout.title, marker: `> ${marker}` }
  }
  const body = callout === null ? inner : inner.slice(1)
  const origin = range.from + (callout === null ? 0 : 1)
  const local = line - origin
  if (local < 0 || local >= body.length) return null
  const block = liveBlockAt(body.join('\n'), local)
  if (block === null) return null
  return {
    from: origin + block.from,
    to: origin + block.to,
    text: block.text,
    marker: `> ${block.marker}`,
    plain: block.plain
  }
}

interface FenceSpan {
  /** 围栏正文的第一行。只有起止两行、没有正文时是 null */
  bodyFrom: number | null
  bodyTo: number
}

/** 行号落在哪一道围栏里。不在围栏里返回 null。未闭合的围栏收到文末 */
function fenceAt(lines: string[], line: number): FenceSpan | null {
  let open = -1
  for (let i = 0; i < lines.length; i++) {
    const mark = fenceMark(lines[i])
    if (mark === null) continue
    if (open < 0) {
      open = i
      if (i === line) return { bodyFrom: null, bodyTo: i }
      continue
    }
    const opener = fenceMark(lines[open])
    const closes =
      opener !== null && mark.char === opener.char && mark.length >= opener.length && mark.info === ''
    if (!closes) continue
    if (line >= open && line <= i) {
      if (line === open || line === i) return { bodyFrom: null, bodyTo: open }
      return { bodyFrom: open + 1, bodyTo: i - 1 }
    }
    open = -1
  }
  if (open < 0 || line < open) return null
  if (line === open) return { bodyFrom: null, bodyTo: open }
  return { bodyFrom: open + 1, bodyTo: lines.length - 1 }
}

/** 一行是不是围栏。`info` 是语言名那一段，闭合行没有它 */
function fenceMark(line: string): { char: string; length: number; info: string } | null {
  const match = /^\s*(`{3,}|~{3,})(.*)$/.exec(line)
  if (match === null) return null
  return { char: match[1][0], length: match[1].length, info: match[2].trim() }
}

function expandWhile(lines: string[], line: number, keep: (line: string, index: number) => boolean): { from: number; to: number } {
  let from = line
  let to = line
  while (from > 0 && keep(lines[from - 1], from - 1)) from--
  while (to + 1 < lines.length && keep(lines[to + 1], to + 1)) to++
  return { from, to }
}

function startsBlock(lines: string[], index: number): boolean {
  const line = lines[index]
  return (
    HEAD_RE.test(line) ||
    QUOTE_RE.test(line) ||
    listSyntaxAt(lines, index) !== null ||
    /^\s*(`{3,}|~{3,})/.test(line) ||
    /^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line) ||
    isTableRow(line)
  )
}

function isTableRow(line: string): boolean {
  return /^\s*\|.*\|\s*$/.test(line)
}

function isMathLine(line: string): boolean {
  return /^\s*\${2}/.test(line)
}

/** 行号落在未闭合也算在内的围栏里。围栏自己的那一行也算 */
function insideFence(lines: string[], line: number): boolean {
  let open = false
  for (let i = 0; i <= line; i++) {
    if (/^\s*(`{3,}|~{3,})/.test(lines[i])) open = !open
  }
  return open
}

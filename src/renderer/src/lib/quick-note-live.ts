// 便签小窗的行内渲染计划。纯函数:给一行源码,决定哪些记号藏起来、行用什么样式。
// 光标在这一行、或整行属于代码块 / 表格 / 公式块时,不装饰,源码原样可编。
// 不做图片、脚注、表格排版、数学和图表。围栏不上语法高亮,折叠块点开后正文按源码显示。

import { parseListLine, THEMATIC_BREAK_RE, QUOTE_PREFIX_RE } from './md-list-syntax'
import { parseWikilink } from '@shared/wikilinks'

export type LiveSpanKind =
  | 'hide'
  | 'strong'
  | 'em'
  | 'strike'
  | 'code'
  | 'link'
  | 'wiki'
  | 'sub'
  | 'sup'
  | 'rule'
  | 'bullet'
  | 'number'
  | 'task'

export interface LiveSpan {
  from: number
  to: number
  kind: LiveSpanKind
  /** 替换记号时显示的文字。藏起来的记号没有 */
  label?: string
  checked?: boolean
}

export interface LiveLinePlan {
  lineClass: string | null
  spans: LiveSpan[]
}

const EMPTY: LiveLinePlan = { lineClass: null, spans: [] }

const HEADING_RE = /^( {0,3})(#{1,6})([ \t]+)(.*)$/

export function planLiveLine(line: string, opts: { active: boolean; raw: boolean }): LiveLinePlan {
  if (opts.active || opts.raw || line.trim() === '') return EMPTY
  if (THEMATIC_BREAK_RE.test(line)) return { lineClass: null, spans: [{ from: 0, to: line.length, kind: 'rule' }] }

  const heading = HEADING_RE.exec(line)
  if (heading !== null) {
    const prefix = heading[1].length + heading[2].length + heading[3].length
    const spans: LiveSpan[] = [{ from: 0, to: prefix, kind: 'hide' }]
    scanInline(line, prefix, spans)
    return { lineClass: `qn-h${heading[2].length}`, spans }
  }

  const list = parseListLine(line)
  // 顶格的 a. / i. 是句子,不当列表。十进制和任务才收。
  if (list !== null && !(list.ordered && list.style !== 0 && !list.task)) {
    const markerFrom = list.quote.length + list.indent.length
    const spans: LiveSpan[] = []
    if (list.quote !== '') spans.push({ from: 0, to: list.quote.length, kind: 'hide' })
    if (list.task) {
      spans.push({
        from: markerFrom,
        to: list.contentStart,
        kind: 'task',
        checked: list.checked,
        label: list.checked ? '☑ ' : '☐ '
      })
    } else if (list.ordered) {
      spans.push({ from: markerFrom, to: list.contentStart, kind: 'number', label: `${list.marker} ` })
    } else {
      spans.push({ from: markerFrom, to: list.contentStart, kind: 'bullet', label: '• ' })
    }
    scanInline(line, list.contentStart, spans)
    return { lineClass: list.quote === '' ? null : 'qn-quote', spans }
  }

  const quote = QUOTE_PREFIX_RE.exec(line)?.[1]
  if (quote !== undefined) {
    const spans: LiveSpan[] = [{ from: 0, to: quote.length, kind: 'hide' }]
    scanInline(line, quote.length, spans)
    return { lineClass: 'qn-quote', spans }
  }

  const spans: LiveSpan[] = []
  scanInline(line, 0, spans)
  return spans.length === 0 ? EMPTY : { lineClass: null, spans }
}

const TITLE_MARKER = new Set<LiveSpanKind>(['hide', 'rule', 'bullet', 'number', 'task'])

/** 标题栏用的名字。记号去掉,文字留下;文件里的第一行不动 */
export function quickNoteDisplayTitle(line: string): string {
  const plan = planLiveLine(line, { active: false, raw: false })
  const spans = [...plan.spans].sort((a, b) => a.from - b.from)
  let out = ''
  let i = 0
  for (const span of spans) {
    if (span.from < i) continue
    if (span.from > i) out += line.slice(i, span.from)
    if (span.kind === 'wiki') out += span.label ?? ''
    else if (!TITLE_MARKER.has(span.kind)) out += line.slice(span.from, span.to)
    i = span.to
  }
  if (i < line.length) out += line.slice(i)
  return out.replace(/[ \t]+/g, ' ').trim()
}

export interface LiveFence {
  /** 含围栏行,1-based 行号 */
  fromLine: number
  toLine: number
  /** 围栏之间的正文,不含围栏行 */
  text: string
  /** 开头围栏行里的语言标记,没有就是空串 */
  lang: string
}

/** 已闭合的围栏。光标不在里面时整块换成等宽块,围栏行不显示 */
export function closedFences(lines: readonly string[]): LiveFence[] {
  const fences: LiveFence[] = []
  let open: { line: number; char: string; lang: string } | null = null
  for (let i = 0; i < lines.length; i += 1) {
    const opened = /^( {0,3})(`{3,}|~{3,})([^\s`]*)/.exec(lines[i])
    if (open === null && opened !== null) {
      open = { line: i + 1, char: opened[2][0], lang: opened[3].trim() }
      continue
    }
    if (open !== null && new RegExp(`^ {0,3}${open.char}{3,}\\s*$`).test(lines[i])) {
      fences.push({
        fromLine: open.line,
        toLine: i + 1,
        text: lines.slice(open.line, i).join('\n'),
        lang: open.lang
      })
      open = null
    }
  }
  return fences
}

export interface LiveDetails {
  fromLine: number
  toLine: number
  summary: string
  open: boolean
}

const DETAILS_OPEN_RE = /^\s*<details(\s+open)?\s*>\s*$/i
const DETAILS_ONE_LINE_RE = /^\s*<details(\s+open)?\s*>\s*<summary>([\s\S]*?)<\/summary>\s*>?\s*$/i
const SUMMARY_RE = /^\s*<summary>([\s\S]*?)<\/summary>\s*$/i
const DETAILS_CLOSE_RE = /^\s*<\/details>\s*$/i

/** 折叠块自己的源码行也留源码,不要再被行内规则拆成标题或列表 */
export function detailsSourceLines(lines: readonly string[]): boolean[] {
  const raw = Array.from({ length: lines.length }, () => false)
  for (const block of detailsBlocks(lines)) {
    for (let n = block.fromLine; n <= block.toLine; n += 1) raw[n - 1] = true
  }
  return raw
}

/** 与主预览同一套行首匹配。光标在块内时不折叠 */
export function detailsBlocks(lines: readonly string[]): LiveDetails[] {
  const blocks: LiveDetails[] = []
  for (let i = 0; i < lines.length; i += 1) {
    const one = DETAILS_ONE_LINE_RE.exec(lines[i])
    if (one !== null) {
      blocks.push({ fromLine: i + 1, toLine: i + 1, summary: one[2], open: one[1] !== undefined })
      continue
    }
    const opened = DETAILS_OPEN_RE.exec(lines[i])
    if (opened === null) continue
    let summary = ''
    let close = -1
    for (let j = i + 1; j < lines.length; j += 1) {
      if (DETAILS_CLOSE_RE.test(lines[j])) {
        close = j
        break
      }
      const label = SUMMARY_RE.exec(lines[j])
      if (label !== null && summary === '') summary = label[1]
    }
    if (close === -1) continue
    blocks.push({ fromLine: i + 1, toLine: close + 1, summary, open: opened[1] !== undefined })
  }
  return blocks
}

/** 代码围栏、整行 $$ 、以 | 开头的表格行。这些行整行留源码 */
export function rawMarkdownLines(lines: readonly string[]): boolean[] {
  const raw = Array.from({ length: lines.length }, () => false)
  let fence: string | null = null
  let math = false
  for (let i = 0; i < lines.length; i += 1) {
    const text = lines[i]
    const opened = /^( {0,3})(`{3,}|~{3,})/.exec(text)
    if (fence === null && opened !== null) {
      raw[i] = true
      fence = opened[2][0]
      continue
    }
    if (fence !== null) {
      raw[i] = true
      if (new RegExp(`^ {0,3}${fence}{3,}\\s*$`).test(text)) fence = null
      continue
    }
    if (text.trim() === '$$') {
      raw[i] = true
      math = !math
      continue
    }
    if (math || /^\s*\|/.test(text)) raw[i] = true
  }
  return raw
}

function scanInline(line: string, start: number, spans: LiveSpan[]): void {
  let i = start
  while (i < line.length) {
    if (line[i] === '\\' && i + 1 < line.length) {
      i += 2
      continue
    }
    if (line[i] === '`' && line[i + 1] !== '`') {
      const close = line.indexOf('`', i + 1)
      if (close > i + 1) {
        spans.push({ from: i, to: i + 1, kind: 'hide' })
        spans.push({ from: i + 1, to: close, kind: 'code' })
        spans.push({ from: close, to: close + 1, kind: 'hide' })
        i = close + 1
        continue
      }
    }
    if (line.startsWith('~~', i)) {
      const close = line.indexOf('~~', i + 2)
      if (close > i + 2) {
        spans.push({ from: i, to: i + 2, kind: 'hide' })
        spans.push({ from: i + 2, to: close, kind: 'strike' })
        spans.push({ from: close, to: close + 2, kind: 'hide' })
        i = close + 2
        continue
      }
    }
    if (line.startsWith('**', i) || line.startsWith('__', i)) {
      const token = line.slice(i, i + 2)
      const close = line.indexOf(token, i + 2)
      if (close > i + 2) {
        spans.push({ from: i, to: i + 2, kind: 'hide' })
        spans.push({ from: i + 2, to: close, kind: 'strong' })
        spans.push({ from: close, to: close + 2, kind: 'hide' })
        i = close + 2
        continue
      }
    }
    if ((line[i] === '*' || line[i] === '_') && line[i + 1] !== line[i]) {
      const close = findSingle(line, i + 1, line[i])
      if (close > i + 1) {
        spans.push({ from: i, to: i + 1, kind: 'hide' })
        spans.push({ from: i + 1, to: close, kind: 'em' })
        spans.push({ from: close, to: close + 1, kind: 'hide' })
        i = close + 1
        continue
      }
    }
    if (line.startsWith('[[', i) && line[i - 1] !== '!') {
      const close = line.indexOf(']]', i + 2)
      if (close > i + 2) {
        const link = parseWikilink(line.slice(i + 2, close), false)
        if (link !== null) {
          spans.push({ from: i, to: close + 2, kind: 'wiki', label: link.alias ?? link.target })
          i = close + 2
          continue
        }
      }
    }
    if (line[i] === '~' && line[i + 1] !== '~' && line[i + 1] !== ' ' && line[i + 1] !== '\t') {
      const close = findSingle(line, i + 1, '~')
      if (close > i + 1 && line[close - 1] !== ' ' && line[close - 1] !== '\t') {
        spans.push({ from: i, to: i + 1, kind: 'hide' })
        spans.push({ from: i + 1, to: close, kind: 'sub' })
        spans.push({ from: close, to: close + 1, kind: 'hide' })
        i = close + 1
        continue
      }
    }
    if (line[i] === '^' && line[i + 1] !== ' ' && line[i + 1] !== '\t') {
      const close = findSingle(line, i + 1, '^')
      if (close > i + 1 && line[close - 1] !== ' ' && line[close - 1] !== '\t') {
        spans.push({ from: i, to: i + 1, kind: 'hide' })
        spans.push({ from: i + 1, to: close, kind: 'sup' })
        spans.push({ from: close, to: close + 1, kind: 'hide' })
        i = close + 1
        continue
      }
    }
    if (line[i] === '[' && line[i - 1] !== '!') {
      const matched = /^\[([^\]\n]+)\]\(([^)\s]+)\)/.exec(line.slice(i))
      if (matched !== null) {
        const textFrom = i + 1
        const textTo = textFrom + matched[1].length
        spans.push({ from: i, to: textFrom, kind: 'hide' })
        spans.push({ from: textFrom, to: textTo, kind: 'link' })
        spans.push({ from: textTo, to: i + matched[0].length, kind: 'hide' })
        i += matched[0].length
        continue
      }
    }
    i += 1
  }
}

function findSingle(line: string, from: number, ch: string): number {
  for (let j = from; j < line.length; j += 1) {
    if (line[j] === '\\') {
      j += 1
      continue
    }
    if (line[j] === ch && line[j + 1] !== ch) return j
  }
  return -1
}

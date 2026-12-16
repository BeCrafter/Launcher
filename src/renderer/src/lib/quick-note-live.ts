// 便签小窗的行内渲染计划。纯函数:给一行源码,决定哪些记号藏起来、行用什么样式。
// 光标在这一行、或整行属于代码块 / 表格 / 公式块时,不装饰,源码原样可编。
// 表格、图片、公式、图表、引用 / 提示块、网页嵌入由 lib/live-blocks.tsx 整块渲染;
// 这里只负责行内记号(含粗斜体、高亮、行内公式、行内图片、角括号链接、转义)。

import { noteAssetKindOfUrl } from '@shared/notes'
import { parseListLine, THEMATIC_BREAK_RE, QUOTE_PREFIX_RE } from './md-list-syntax'
import { parseWikilink } from '@shared/wikilinks'

export type LiveSpanKind =
  | 'hide'
  | 'strong'
  | 'em'
  | 'bi'
  | 'strike'
  | 'code'
  | 'link'
  | 'wiki'
  | 'sub'
  | 'sup'
  | 'highlight'
  | 'image'
  | 'math'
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
  /**
   * 任务项里 `[ ]` / `[x]` 本体的位置(不含列表记号与后面的空白)。
   * 实时模式把它换成复选框,点击时只改这一段,行尾空格和正文原样保留。
   */
  markFrom?: number
  markTo?: number
  /** 图片 / 媒体的原始地址与 alt(alt 里可能带 Obsidian 的 `|300x200`) */
  src?: string
  alt?: string
  /** 行内公式的 TeX 与是否 display(行内 `$$…$$`) */
  tex?: string
  display?: boolean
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
        label: list.checked ? '☑ ' : '☐ ',
        markFrom: list.taskFrom,
        markTo: list.taskTo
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

const TITLE_MARKER = new Set<LiveSpanKind>(['hide', 'rule', 'bullet', 'number', 'task', 'image', 'math'])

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
    else if (span.kind === 'image') out += span.alt ?? ''
    else if (span.kind === 'math') out += span.tex ?? ''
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
  /** 正文行(1-based,含首尾)。空折叠块两个都是 0 */
  bodyFromLine: number
  bodyToLine: number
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
      blocks.push({
        fromLine: i + 1,
        toLine: i + 1,
        summary: one[2],
        open: one[1] !== undefined,
        bodyFromLine: 0,
        bodyToLine: 0
      })
      continue
    }
    const opened = DETAILS_OPEN_RE.exec(lines[i])
    if (opened === null) continue
    let summary = ''
    let summaryLine = -1
    let close = -1
    for (let j = i + 1; j < lines.length; j += 1) {
      if (DETAILS_CLOSE_RE.test(lines[j])) {
        close = j
        break
      }
      const label = SUMMARY_RE.exec(lines[j])
      if (label !== null && summary === '' && summaryLine === -1) {
        summary = label[1]
        summaryLine = j
      }
    }
    if (close === -1) continue
    // 正文从 `<details>`(以及紧跟的 `<summary>`)之后开始,到闭合行之前结束
    const bodyStart = summaryLine === i + 1 ? i + 2 : i + 1
    blocks.push({
      fromLine: i + 1,
      toLine: close + 1,
      summary,
      open: opened[1] !== undefined,
      bodyFromLine: bodyStart < close ? bodyStart + 1 : 0,
      bodyToLine: bodyStart < close ? close : 0
    })
  }
  return blocks
}

export interface LiveRange {
  /** 1-based,含首尾 */
  fromLine: number
  toLine: number
}

/**
 * 整行 `$$ … $$`,或单独一行 `$$` 开、单独一行 `$$` 闭的公式块。
 * 没闭合就按普通段落处理 —— 不能把后半篇静默吃掉(与预览一致)。
 */
export function mathBlocks(lines: readonly string[]): (LiveRange & { tex: string })[] {
  const out: (LiveRange & { tex: string })[] = []
  for (let i = 0; i < lines.length; i += 1) {
    const single = /^\s*\$\$(.*\S)\$\$\s*$/.exec(lines[i])
    if (single !== null) {
      out.push({ fromLine: i + 1, toLine: i + 1, tex: single[1].trim() })
      continue
    }
    if (!/^\s*\$\$\s*$/.test(lines[i])) continue
    let close = -1
    for (let j = i + 1; j < lines.length; j += 1) {
      if (/^\s*\$\$\s*$/.test(lines[j])) {
        close = j
        break
      }
    }
    if (close === -1) continue
    out.push({
      fromLine: i + 1,
      toLine: close + 1,
      tex: lines.slice(i + 1, close).join('\n')
    })
    i = close
  }
  return out
}

/** 连续的引用行(含提示块)。块内可以有列表、表格、嵌套引用 —— 交给预览渲染 */
export function quoteBlocks(lines: readonly string[]): LiveRange[] {
  const out: LiveRange[] = []
  for (let i = 0; i < lines.length; i += 1) {
    if (!/^\s*>/.test(lines[i])) continue
    let end = i
    while (end + 1 < lines.length && /^\s*>/.test(lines[end + 1])) end += 1
    out.push({ fromLine: i + 1, toLine: end + 1 })
    i = end
  }
  return out
}

/** 会被整块替换成预览的围栏语言;其余围栏仍用源码高亮块。`table` 不在这里:旧的 ```table 就是代码围栏。 */
export function isRichFence(lang: string): boolean {
  return lang === 'mermaid' || lang === 'math' || lang === 'embed' || lang === 'service'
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

/**
 * 行内解析。与预览(lib/markdown.tsx 的扩展模式)对齐,但产出的是「藏哪一段、标哪一段」
 * 的 span,交给 CodeMirror 做 Decoration。
 *
 * 强调可以嵌套(`**粗 *斜* **`),所以开闭记号之间递归再扫一遍 —— 只认外层的话,
 * 里层的星号会原样留在排版后的正文里。深度上限与预览相同,病态输入不至于打穿栈。
 */
function scanInline(
  line: string,
  start: number,
  spans: LiveSpan[],
  end = line.length,
  depth = 0
): void {
  if (depth > 8) return
  let i = start
  while (i < end) {
    // 反斜杠转义:藏掉反斜杠本身,后面的字符照常显示
    if (line[i] === '\\' && i + 1 < end) {
      spans.push({ from: i, to: i + 1, kind: 'hide' })
      i += 2
      continue
    }
    if (line[i] === '`' && line[i + 1] !== '`') {
      const close = line.indexOf('`', i + 1)
      if (close > i + 1 && close < end) {
        spans.push({ from: i, to: i + 1, kind: 'hide' })
        spans.push({ from: i + 1, to: close, kind: 'code' })
        spans.push({ from: close, to: close + 1, kind: 'hide' })
        i = close + 1
        continue
      }
    }
    // 行内公式 `$$…$$`(display)与 `$…$`。`$5 and $10` 是货币,不是公式。
    if (line[i] === '$') {
      const rest = line.slice(i, end)
      const display = /^\$\$(?!\$)(?=\S)((?:\\.|[^$\n])*?\S)\$\$/.exec(rest)
      if (display !== null) {
        spans.push({ from: i, to: i + display[0].length, kind: 'math', tex: display[1], display: true })
        i += display[0].length
        continue
      }
      const inline = /^\$(?!\$)(?=\S)((?:\\.|[^$\n])*?\S)\$(?!\$|\d)/.exec(rest)
      if (inline !== null) {
        spans.push({ from: i, to: i + inline[0].length, kind: 'math', tex: inline[1], display: false })
        i += inline[0].length
        continue
      }
    }
    // `![[附件]]`:只有图片 / 视频 / 音频 / PDF 才嵌入;笔记嵌入在实时里不展开
    if (line.startsWith('![[', i)) {
      const close = line.indexOf(']]', i + 3)
      if (close > i + 3 && close + 2 <= end) {
        const link = parseWikilink(line.slice(i + 3, close), true)
        if (link !== null) {
          const kind = noteAssetKindOfUrl(link.target)
          if (kind === 'image' || kind === 'video' || kind === 'audio' || kind === 'pdf') {
            const alias = link.alias ?? ''
            const isSize = /^(?:\d+(?:x\d+)?|x\d+)$/.test(alias)
            const src = /^[a-z][a-z0-9+.-]*:/i.test(link.target)
              ? link.target
              : link.target.includes('/')
                ? link.target
                : `assets/${link.target}`
            spans.push({
              from: i,
              to: close + 2,
              kind: 'image',
              src,
              alt: isSize ? `|${alias}` : alias === '' ? link.target : alias
            })
            i = close + 2
            continue
          }
          // 笔记嵌入(以及别的非媒体附件)在实时里不展开:与预览一致,整段留字面量,
          // 不要退化成「! + 双链」——那会把 `!` 单独露在正文前面。
          i = close + 2
          continue
        }
      }
    }
    // 图片 / 媒体:地址允许带空格(本应用粘贴图片写的就是带空格的名字)
    if (line.startsWith('![', i)) {
      const image = /^!\[([^\]\n]*)\]\(([^)\n]+?)\)/.exec(line.slice(i, end))
      if (image !== null) {
        spans.push({
          from: i,
          to: i + image[0].length,
          kind: 'image',
          src: image[2].trim(),
          alt: image[1]
        })
        i += image[0].length
        continue
      }
    }
    if (line.startsWith('~~', i)) {
      const close = findClose(line, i + 2, '~~', end)
      if (close !== -1) {
        spans.push({ from: i, to: i + 2, kind: 'hide' })
        spans.push({ from: i + 2, to: close, kind: 'strike' })
        scanInline(line, i + 2, spans, close, depth + 1)
        spans.push({ from: close, to: close + 2, kind: 'hide' })
        i = close + 2
        continue
      }
    }
    // 粗斜体 `***…***` / `___…___`
    if ((line.startsWith('***', i) || line.startsWith('___', i)) && openOk(line, i, 3, end)) {
      const token = line.slice(i, i + 3)
      const close = findClose(line, i + 3, token, end)
      if (close !== -1) {
        spans.push({ from: i, to: i + 3, kind: 'hide' })
        spans.push({ from: i + 3, to: close, kind: 'bi' })
        scanInline(line, i + 3, spans, close, depth + 1)
        spans.push({ from: close, to: close + 3, kind: 'hide' })
        i = close + 3
        continue
      }
    }
    if ((line.startsWith('**', i) || line.startsWith('__', i)) && openOk(line, i, 2, end)) {
      const token = line.slice(i, i + 2)
      const close = findClose(line, i + 2, token, end)
      if (close !== -1) {
        spans.push({ from: i, to: i + 2, kind: 'hide' })
        spans.push({ from: i + 2, to: close, kind: 'strong' })
        scanInline(line, i + 2, spans, close, depth + 1)
        spans.push({ from: close, to: close + 2, kind: 'hide' })
        i = close + 2
        continue
      }
    }
    if ((line[i] === '*' || line[i] === '_') && line[i + 1] !== line[i] && openOk(line, i, 1, end)) {
      if (line[i] === '_' && i > start && /[\p{L}\p{N}]/u.test(line[i - 1])) {
        i += 1
        continue
      }
      const close = findClose(line, i + 1, line[i], end)
      if (close !== -1 && emCloseOk(line, close, line[i], end)) {
        spans.push({ from: i, to: i + 1, kind: 'hide' })
        spans.push({ from: i + 1, to: close, kind: 'em' })
        scanInline(line, i + 1, spans, close, depth + 1)
        spans.push({ from: close, to: close + 1, kind: 'hide' })
        i = close + 1
        continue
      }
    }
    // 高亮 `==…==`
    if (line.startsWith('==', i) && openOk(line, i, 2, end)) {
      const close = findClose(line, i + 2, '==', end)
      if (close !== -1) {
        spans.push({ from: i, to: i + 2, kind: 'hide' })
        spans.push({ from: i + 2, to: close, kind: 'highlight' })
        scanInline(line, i + 2, spans, close, depth + 1)
        spans.push({ from: close, to: close + 2, kind: 'hide' })
        i = close + 2
        continue
      }
    }
    if (line.startsWith('[[', i)) {
      const close = line.indexOf(']]', i + 2)
      if (close > i + 2 && close + 2 <= end) {
        const link = parseWikilink(line.slice(i + 2, close), false)
        if (link !== null) {
          spans.push({ from: i, to: close + 2, kind: 'wiki', label: link.alias ?? link.target })
          i = close + 2
          continue
        }
      }
    }
    if (line[i] === '~' && line[i + 1] !== '~' && line[i + 1] !== ' ' && line[i + 1] !== '\t') {
      const close = findSingle(line, i + 1, '~', end)
      if (close > i + 1 && line[close - 1] !== ' ' && line[close - 1] !== '\t') {
        spans.push({ from: i, to: i + 1, kind: 'hide' })
        spans.push({ from: i + 1, to: close, kind: 'sub' })
        spans.push({ from: close, to: close + 1, kind: 'hide' })
        i = close + 1
        continue
      }
    }
    if (line[i] === '^' && line[i + 1] !== ' ' && line[i + 1] !== '\t') {
      const close = findSingle(line, i + 1, '^', end)
      if (close > i + 1 && line[close - 1] !== ' ' && line[close - 1] !== '\t') {
        spans.push({ from: i, to: i + 1, kind: 'hide' })
        spans.push({ from: i + 1, to: close, kind: 'sup' })
        spans.push({ from: close, to: close + 1, kind: 'hide' })
        i = close + 1
        continue
      }
    }
    if (line[i] === '[' && line[i - 1] !== '!' && line[i - 1] !== '[') {
      const matched = /^\[([^\]\n]+)\]\(([^)\s]+)\)/.exec(line.slice(i, end))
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
    // 角括号 autolink `<https://…>`:括号藏起来,中间是链接
    if (line[i] === '<') {
      const auto = /^<(https?:\/\/[^>\s]+)>/.exec(line.slice(i, end))
      if (auto !== null) {
        spans.push({ from: i, to: i + 1, kind: 'hide' })
        spans.push({ from: i + 1, to: i + 1 + auto[1].length, kind: 'link' })
        spans.push({ from: i + 1 + auto[1].length, to: i + auto[0].length, kind: 'hide' })
        i += auto[0].length
        continue
      }
    }
    i += 1
  }
}

/** 开界符后面必须紧跟非空白 */
function openOk(line: string, i: number, len: number, end: number): boolean {
  const next = i + len
  return next < end && line[next] !== ' ' && line[next] !== '\t'
}

/** 单字符 `_` 的闭界符后面不能还是字母 / 数字(`foo_bar_baz` 不该断成斜体) */
function emCloseOk(line: string, close: number, ch: string, end: number): boolean {
  if (ch !== '_') return true
  const next = line[close + 1]
  return next === undefined || close + 1 >= end || !/[\p{L}\p{N}]/u.test(next)
}

/** 找闭界符:内容非空,且闭界符前不是空白 */
function findClose(line: string, from: number, token: string, end: number): number {
  let at = from
  while (at < end) {
    const idx = line.indexOf(token, at)
    if (idx === -1 || idx + token.length > end) return -1
    if (idx > from && line[idx - 1] !== ' ' && line[idx - 1] !== '\t') return idx
    at = idx + 1
  }
  return -1
}

function findSingle(line: string, from: number, ch: string, end: number): number {
  for (let j = from; j < end; j += 1) {
    if (line[j] === '\\') {
      j += 1
      continue
    }
    if (line[j] === ch && line[j + 1] !== ch) return j
  }
  return -1
}

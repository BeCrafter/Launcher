// 源码档认、标准 Markdown 不认的几样记法。
// 解析前先收成占位，写出后再换回原来的记号，避免被转义或改写成别的语法。
// 高亮、上下标、提示块走这里。七到十级标题由 source-schema 的 remark 插件转成真标题；
// 折叠块和段落对齐本来就能进出。
//
// 围栏代码块和 `$$` 公式块整段跳过：里面的 `==` / `~` / `^` 是代码或公式，
// 不能当成行内记号收走。多行 `$$` 里两边都有 `^` 时（`a^2 + b^2`）尤其会被
// 误配成上标，公式正文就乱了。

import {
  SOURCE_SENTINEL,
  decodeSourceCell,
  encodeSourceCell,
  repairSourceSentinels
} from '@shared/source-sentinel'
import { fenceStep } from '../../../lib/list-markers'
import { isTableRow, isTableSep } from '../../../lib/note-table-edit'

const MARK = SOURCE_SENTINEL

const HIGHLIGHT_INNER = /==(?!\s)([\s\S]+?)(?<!\s)==/
const SUB_INNER = /(?<!~)~(?!\s)([^~\n]+?)(?<!\s)~(?!~)/
const SUP_INNER = /\^(?!\s)([^\^\n]+?)(?<!\s)\^/
const CALLOUT_RE = /^( {0,3}>[ \t]*)\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](.*)$/i
/** 一行里的代码段。里面的 `==`、`~` 不算记号（预览也不认）。 */
const CODE_SPAN_RE = /(`+)([\s\S]*?)\1/g
/**
 * 行内公式也整段跳过：`$a^2 + b^2 = c^2$` 里的 `^` 不是上标记号。
 * 口径和预览的 parseInlineExt 一致（开界符后、闭界符前非空白；闭界符后不是数字，
 * 于是 `$5 and $10` 仍是货币）。
 */
const INLINE_MATH_RE = /(?<!\$)\$(?!\$)(?=\S)(?:\\.|[^$\n])+?(?<=\S)\$(?!\$|\d)/g
/** 代码段、`$$…$$` 与行内公式一起切开，只改外面的字。 */
const DISPLAY_MATH_RE = /\$\$(?:\\.|[^$\n])+?\$\$/g
const PROTECTED_RE = new RegExp(
  `(?:${CODE_SPAN_RE.source})|(?:${DISPLAY_MATH_RE.source})|(?:${INLINE_MATH_RE.source})`,
  'g'
)

export interface SourceHold {
  kind: 'highlight' | 'sub' | 'sup' | 'callout' | 'cell'
  raw: string
}

/**
 * 把源码里编辑器认不出的记号换成占位，占位表留给写出时还原。
 *
 * GFM 表格里用 `<br>` 分隔的格子也要整格收走：格子在 remark 眼里是**行内**内容，
 * ` ```bash<br>…<br>``` ` 会被当成一段行内代码，写回就变成 `` `bash…` `` ——
 * 块级代码、图表于是被压成一个代码胶囊。整格换成安全占位，写回时原样放回来。
 */
export function holdSourceMarks(markdown: string): { text: string; held: SourceHold[] } {
  const held: SourceHold[] = []
  // 旧版本可能把占位写进了磁盘（提示块标题曾整行连标题收成一个占位）。
  // 进编辑器之前先自愈，坏文件打开就是干净内容。
  const raw = repairSourceSentinels(markdown).split('\n')
  const plain: boolean[] = []
  let fence: ReturnType<typeof fenceStep>['fence'] = null
  let mathBlock = false
  for (const line of raw) {
    const step = fenceStep(line, fence)
    fence = step.fence
    if (step.inside) {
      plain.push(false)
      continue
    }
    // `$$` 单独一行开关一个公式块，里面的 `^` / `~` 都是公式。
    if (MATH_BLOCK_LINE.test(line)) {
      mathBlock = !mathBlock
      plain.push(false)
      continue
    }
    plain.push(!mathBlock)
  }
  const inTable = tableRowsOf(raw, plain)
  const lines = raw.map((line, i) => {
    if (!plain[i]) return line
    return inTable[i] ? holdRow(line, held) : holdLine(line, held)
  })
  return { text: lines.join('\n'), held }
}

/** 标出 GFM 表格的每一行（表头、分隔行、数据行）。只认围栏 / 公式块外面的行。 */
function tableRowsOf(lines: readonly string[], plain: readonly boolean[]): boolean[] {
  const out = new Array<boolean>(lines.length).fill(false)
  for (let i = 0; i + 1 < lines.length; i += 1) {
    if (!plain[i] || !plain[i + 1] || out[i]) continue
    if (!isTableRow(lines[i]) || !isTableSep(lines[i + 1])) continue
    out[i] = true
    out[i + 1] = true
    let j = i + 2
    while (j < lines.length && plain[j] && isTableRow(lines[j]) && !isTableSep(lines[j])) {
      out[j] = true
      j += 1
    }
    i = j - 1
  }
  return out
}

/** 表格一行：带 `<br>` 的格子整格收走，其余格子和以前一样只收行内记号。 */
function holdRow(line: string, held: SourceHold[]): string {
  return line
    .split(/(?<!\\)\|/)
    .map((part) => (/<br\s*\/?>/i.test(part) ? holdCell(part, held) : holdLine(part, held)))
    .join('|')
}

/** 保留格子两侧的空白，只收中间那段原文。 */
function holdCell(segment: string, held: SourceHold[]): string {
  const lead = /^\s*/.exec(segment)?.[0] ?? ''
  const trail = /\s*$/.exec(segment)?.[0] ?? ''
  const body = segment.slice(lead.length, segment.length - trail.length)
  if (body === '') return segment
  return `${lead}${slotCell(body, held)}${trail}`
}

const MATH_BLOCK_LINE = /^\s*\$\$\s*$/

const SLOT_RE = new RegExp(MARK + '(m|b|p|c|t)(\\d+)' + MARK + '([\\s\\S]*?)' + MARK, 'g')

/** 写出之后把占位换回原来的记号。表里没有时，用占位后面带着的那段。 */
export function releaseSourceMarks(markdown: string, held: readonly SourceHold[]): string {
  const released = markdown.replace(SLOT_RE, (all, kind: string, index: string, inline: string) => {
    const item = held[Number(index)]
    const kinds = { m: 'highlight', b: 'sub', p: 'sup', c: 'callout', t: 'cell' } as const
    const expect = kinds[kind as keyof typeof kinds]
    if (expect === 'cell') {
      const decoded = decodeSourceCell(inline)
      if (decoded !== null) return decoded
      if (item !== undefined && item.kind === 'cell' && item.raw !== '') return item.raw
      return inline
    }
    if (item !== undefined && item.kind === expect && item.raw !== '') return restore(item)
    if (expect !== undefined && inline !== '')
      return restore({ kind: expect, raw: inline.replace(/\\([\\[\]!#~^=])/g, '$1') })
    return all
  })
  // 占位是编辑器内部的东西，绝不允许写进磁盘；残余的哨兵在这里统一修复 / 清除。
  return repairSourceSentinels(released)
}

function restore(item: SourceHold): string {
  if (item.kind === 'highlight') return `==${item.raw}==`
  if (item.kind === 'sub') return `~${item.raw}~`
  if (item.kind === 'sup') return `^${item.raw}^`
  return item.raw
}

function holdLine(line: string, held: SourceHold[]): string {
  const callout = CALLOUT_RE.exec(line)
  if (callout !== null) {
    // 只把 `[!TYPE]` 和标题前的空白收进 `c` 占位，标题本身按普通行内内容处理。
    // 这样标题里的 ==…== / ~…~ / ^…^ 是和 `c` 平级的占位，不会被吞进 raw 里。
    const rest = callout[3]
    const gap = /^[ \t]*/.exec(rest)?.[0] ?? ''
    const title = rest.slice(gap.length)
    return (
      `${callout[1]}${slot('callout', `[!${callout[2].toUpperCase()}]${gap}`, held)}` +
      replaceOutsideCode(title, (segment) => holdInline(segment, held))
    )
  }
  return replaceOutsideCode(line, (segment) => holdInline(segment, held))
}

function holdInline(segment: string, held: SourceHold[]): string {
  // 一遍扫完三种记号。分成三次替换的话，先插进去的占位会再被下一次扫到。
  return segment.replace(
    new RegExp(
      `${HIGHLIGHT_INNER.source}|${SUB_INNER.source}|${SUP_INNER.source}`,
      'g'
    ),
    (all, highlight: string | undefined, sub: string | undefined, sup: string | undefined) => {
      if (highlight !== undefined) return slot('highlight', highlight, held)
      if (sub !== undefined) return slot('sub', sub, held)
      if (sup !== undefined) return slot('sup', sup, held)
      return all
    }
  )
}

/** 按代码段、行内公式切开，只改外面的字。 */
function replaceOutsideCode(line: string, fn: (segment: string) => string): string {
  let out = ''
  let last = 0
  for (const match of line.matchAll(PROTECTED_RE)) {
    const index = match.index ?? 0
    if (index > last) out += fn(line.slice(last, index))
    out += match[0]
    last = index + match[0].length
  }
  if (last < line.length) out += fn(line.slice(last))
  return out
}

function slot(kind: SourceHold['kind'], raw: string, held: SourceHold[]): string {
  const index = held.length
  held.push({ kind, raw })
  const letter = { highlight: 'm', sub: 'b', sup: 'p', callout: 'c', cell: 't' }[kind]
  // 记号跟在编号后面。编辑器不保存这张表，写出时从这里读回。
  return `${MARK}${letter}${index}${MARK}${raw}${MARK}`
}

/**
 * 格子占位。格子里的原文带反引号、`<br>`、`\|`，直接跟在占位后面会被 remark
 * 当成行内代码再写坏一遍，所以先编码成只含安全字符的串；写出时再解码。
 */
function slotCell(raw: string, held: SourceHold[]): string {
  const index = held.length
  held.push({ kind: 'cell', raw })
  const payload = encodeSourceCell(raw)
  // 编码失败（理论上不会）就留空占位：同一次会话里有 held 表可以还原；
  // 跨会话的 serializer 占位就没有原文了，但文字本身仍然在编辑器里。
  return `${MARK}t${index}${MARK}${payload ?? ''}${MARK}`
}

/** 占位在编辑器里是普通文字。这里只给样式认它是哪一种。 */
export const SOURCE_MARK = MARK

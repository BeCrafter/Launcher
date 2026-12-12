// 表格的解析 / 序列化 / 增删改(纯函数)。
//
// 预览里的表格之前只能看 —— 用户想改一个错字得跑到左边源码里数竖线。
// 这里给出「按行列坐标改一格」的能力,写回时**整块重排**。
//
// 为什么重排整块而不是只改那一行:表格的价值一半在列对齐,只改一行会让它错位;
// 而且列增删本来就必须动所有行。重排只动空白,不动任何单元格内容。

import {
  clampTableWidth,
  formatTableStyleCommentLines,
  isHtmlCommentClose,
  isTableStyleCommentOpen,
  parseTableOptions,
  tableStyleCommentBlockPayload,
  type TableOptions
} from '@shared/note-table-style'
import { linePrefix } from './note-media-size'

export type TableAlign = 'left' | 'center' | 'right' | null

/**
 * 块菜单里的行列快捷操作。
 * 坐标口径与下面的纯函数一致:`row` 0 = 表头,1..n = 正文行。
 */
export type TableEdit = 'row-above' | 'row-below' | 'row-delete' | 'col-append' | 'col-delete-last'

export interface TableBlock {
  /** 表格在正文里的行区间(含首尾,0 起) */
  from: number
  to: number
  /** 表头单元格(已去转义) */
  header: string[]
  aligns: TableAlign[]
  /** 正文行;每行单元格数可能少于表头(源文允许) */
  rows: string[][]
}

/**
 * 一行是不是表格行。GFM 允许省略首尾竖线（`甲 | 乙` 与 `| 甲 | 乙 |` 等价），
 * 只要求行里有一个没转义的竖线作分隔符。`\|` 是格子里的字面竖线，不算。
 */
export function isTableRow(line: string): boolean {
  return /(^|[^\\])\|/.test(line)
}

/**
 * 一行是不是分隔行：`|---|:--:|`，首尾竖线同样可省（`--- | ---`）。
 * 不能只写破折号 —— 那是 Setext 标题的下划线。
 */
export function isTableSep(line: string): boolean {
  return /^[\s:|-]+$/.test(line.trim()) && line.includes('-') && line.includes('|')
}

/**
 * 拆一行成单元格。单元格里的字面竖线写作 `\|`(如 `curl … \| bash`),
 * 不能当分隔符,否则该行从那里裂开、后面所有列错位。
 */
export function splitRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, '|'))
}

/** 单元格 → 源文形态(把裸竖线重新转义,否则写回去会把这一行拆坏) */
function escapeCell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim()
}

function alignsOf(sep: string): TableAlign[] {
  return splitRow(sep).map((cell) => {
    const left = cell.startsWith(':')
    const right = cell.endsWith(':')
    if (left && right) return 'center'
    if (right) return 'right'
    if (left) return 'left'
    return null
  })
}

/**
 * 从 `startLine` 开始读一张表。不是表格(缺分隔行)返回 null。
 * 表头行 + 分隔行是必需的 —— 没有分隔行的 `| a | b |` 只是一段普通文本。
 */
export function parseTableBlock(lines: string[], startLine: number): TableBlock | null {
  if (startLine < 0 || startLine + 1 >= lines.length) return null
  if (!isTableRow(lines[startLine]) || !isTableSep(lines[startLine + 1])) return null

  const header = splitRow(lines[startLine])
  const aligns = alignsOf(lines[startLine + 1])
  const rows: string[][] = []
  let i = startLine + 2
  while (i < lines.length && isTableRow(lines[i])) rows.push(splitRow(lines[i++]))
  return { from: startLine, to: i - 1, header, aligns, rows }
}

/** 列数:表头说了算(正文行缺的列在渲染/写回时补齐) */
export function colCount(t: TableBlock): number {
  return t.header.length
}

/** 序列化。补齐每行的列数,并按列宽对齐(只动空白,不动内容) */
export function renderTableBlock(t: TableBlock): string {
  const cols = colCount(t)
  const pad = (r: string[]): string[] => Array.from({ length: cols }, (_, i) => r[i] ?? '')

  const head = pad(t.header).map(escapeCell)
  const body = t.rows.map((r) => pad(r).map(escapeCell))
  // 下限 4 而不是 3:带对齐标记的分隔格是  这种「冒号 + 破折号」,
  // 宽度 3 时只剩 2 个破折号,而多数解析器要求至少 3 个
  const widths = head.map((h, c) => Math.max(h.length, ...body.map((r) => r[c].length), 4))

  const sep = (c: number): string => {
    const w = widths[c]
    const a = t.aligns[c]
    if (a === 'center') return `:${'-'.repeat(w - 2)}:`
    if (a === 'right') return `${'-'.repeat(w - 1)}:`
    if (a === 'left') return `:${'-'.repeat(w - 1)}`
    return '-'.repeat(w)
  }

  const row = (cells: string[]): string =>
    `| ${cells.map((cell, c) => cell.padEnd(widths[c], ' ')).join(' | ')} |`

  return [row(head), row(Array.from({ length: cols }, (_, c) => sep(c))), ...body.map(row)].join('\n')
}

/** 把改好的模型写回正文 */
/** 一次命中:表格的绝对行区间 + 这一层的**前缀**(引用里是 `> `) */
interface TableHit {
  lines: string[]
  t: TableBlock
  prefix: string
}

/**
 * 定位到某张表;`line` 是它**起始行**的行号。
 *
 * **引用与提示块里的表格走的是同一条路** —— 那一层每一行都带前缀(`> ` / `> > `),
 * 所以先把前缀剥掉再按普通表格解析,写回时再贴回去。
 * 不这么做的话,`> | a | b |` 连「这是不是表格行」都判不出来(行首是 `>` 不是 `|`),
 * 双击改格子、加行加列在引用里就全都做不了。
 */
function at(body: string, line: number): TableHit | null {
  const lines = body.split('\n')
  if (line < 0 || line >= lines.length) return null
  const prefix = linePrefix(lines[line]!)
  // 同一前缀、且剥掉前缀后仍是表格行的连续若干行 —— 就是这张表的范围
  let end = line
  while (
    end < lines.length &&
    lines[end]!.startsWith(prefix) &&
    isTableRow(lines[end]!.slice(prefix.length))
  ) {
    end++
  }
  if (end === line) return null
  const t = parseTableBlock(
    lines.slice(line, end).map((l) => l.slice(prefix.length)),
    0
  )
  if (t === null) return null
  return { lines, t: { ...t, from: line + t.from, to: line + t.to }, prefix }
}

/** 把改好的模型写回正文。**每一行都要带上前缀** —— 否则会把表写到引用外面去 */
function splice(hit: TableHit): string {
  const { lines, t, prefix } = hit
  lines.splice(
    t.from,
    t.to - t.from + 1,
    ...renderTableBlock(t)
      .split('\n')
      .map((l) => prefix + l)
  )
  return lines.join('\n')
}

const clone = (t: TableBlock): TableBlock => ({
  ...t,
  header: [...t.header],
  aligns: [...t.aligns],
  rows: t.rows.map((r) => [...r])
})

/** 块菜单需要的表格元信息 —— 从**表头行或它上面的样式注释行**读 */
export interface TableMeta {
  /**
   * 菜单写回时用的锚点。首次给普通表加样式会在表头上方插一行注释,表格整体下移;
   * 同一个锚点前后都能读到这张表,菜单连续调多个选项时不会因为行号漂移而写错地方。
   */
  anchor: number
  /** 表头那一行(0 起) */
  line: number
  /** 最后一行表格行(含) */
  to: number
  /** 表头上方是否有样式声明注释 */
  styled: boolean
  options: TableOptions
  aligns: TableAlign[]
  cols: number
  rows: number
}

/** 表头上方的一段样式注释（可能是一行，也可能是 `<!-- table:` … `-->` 多行） */
export interface TableStyleCommentBlock {
  /** 注释第一行（含） */
  from: number
  /** 注释最后一行 —— 也就是 `-->` 那行（含） */
  to: number
  payload: string
  /** 用户原本就写成多行（写回时保持多行，不压回一行） */
  multiline: boolean
}

/**
 * 表格上方允许隔空行：实时档写回时 remark 会在段落与表格这两个块之间补一个空行，
 * 注释因此被推得离表头一行远。语义没变（仍是 HTML 注释 + 表格），继续认。
 */
export function isBlankGapLine(line: string | undefined, prefix: string): boolean {
  if (line === undefined) return false
  const own = linePrefix(line)
  const sameDepth = (line.match(/>/g) ?? []).length === (prefix.match(/>/g) ?? []).length
  return sameDepth && line.slice(own.length).trim() === ''
}

/**
 * 表头上方紧贴的一段样式注释（必须与前缀相同；中间可以隔空行）。
 *
 * 返回注释的行区间与选项；没有注释返回 null。空注释(`<!-- table: -->`)
 * 也算「有」—— 它和没写一样不覆盖任何项，但写回时还要接着改这一段。
 *
 * 多行注释只认「`<!-- table:` 开头、`-->` 收尾、中间没有空行」——
 * 中间有空行时宁可当作普通 HTML 注释，不去猜它的范围。
 */
export function tableStyleCommentAbove(
  lines: string[],
  headerLine: number,
  prefix: string
): TableStyleCommentBlock | null {
  let to = headerLine - 1
  while (to >= 0 && isBlankGapLine(lines[to], prefix)) to -= 1
  if (to < 0) return null
  const endRaw = lines[to]
  if (endRaw === undefined || !endRaw.startsWith(prefix)) return null
  if (!isHtmlCommentClose(endRaw.slice(prefix.length))) return null

  let from = to
  for (; from >= 0; from -= 1) {
    const raw = lines[from]
    if (raw === undefined || !raw.startsWith(prefix)) return null
    const bare = raw.slice(prefix.length)
    if (bare.trim() === '') return null
    if (isTableStyleCommentOpen(bare)) break
    // 往上撞到另一个 HTML 注释的开头 —— 不是同一段
    if (/^\s*<!--/.test(bare)) return null
  }
  if (from < 0) return null

  const blockLines = lines.slice(from, to + 1).map((raw) => raw.slice(prefix.length))
  const payload = tableStyleCommentBlockPayload(blockLines, 0, blockLines.length - 1)
  if (payload === null) return null
  return { from, to, payload, multiline: to > from }
}

/**
 * 某一行落在哪一段样式注释里（点注释上任意一行都能反查到表）。
 *
 * 注释内容行可能有自己的缩进 / 引用前缀，所以**先向上找到开头那一行**，
 * 再用开头行的前缀切后面的行 —— 不能拿内容行自己的 `linePrefix` 当容器前缀。
 */
function styleCommentAround(lines: string[], line: number): TableStyleCommentBlock | null {
  let from = line
  for (; from >= 0; from -= 1) {
    const raw = lines[from]
    if (raw === undefined || raw.trim() === '') return null
    const prefix = linePrefix(raw)
    const rest = raw.slice(prefix.length).trim()
    if (isTableStyleCommentOpen(rest)) break
    if (rest.startsWith('<!--')) return null
  }
  if (from < 0) return null
  const prefix = linePrefix(lines[from]!)

  for (let to = from; to < lines.length; to += 1) {
    const raw = lines[to]
    if (raw === undefined || !raw.startsWith(prefix)) return null
    if (to > from && raw.trim() === '') return null
    if (!isHtmlCommentClose(raw.slice(prefix.length))) continue
    if (to < line) return null
    const blockLines = lines.slice(from, to + 1).map((row) => row.slice(prefix.length))
    const payload = tableStyleCommentBlockPayload(blockLines, 0, blockLines.length - 1)
    return payload === null ? null : { from, to, payload, multiline: to > from }
  }
  return null
}

/**
 * 读一张表在源码里的样子。
 *
 * `anchor` 可以是表头行，也可以是紧贴表头的样式注释（单行或多行的任意一行）——
 * 菜单连续操作时第一次插注释会让行号整体下移，同一个锚点必须两种都认。
 *
 * 独立表格直接用 `block.from`；引用 / 提示块里的表格用 findTableMetaAtLine 反查。
 */
export function readTableMeta(body: string, anchor: number): TableMeta | null {
  const lines = body.split('\n')
  const raw = lines[anchor]
  if (raw === undefined) return null
  // 锚点落在注释里 → 表头在注释块结束的下一行；落在表头就原样用
  const block = styleCommentAround(lines, anchor)
  const line = block !== null ? block.to + 1 : anchor
  const hit = at(body, line)
  if (hit === null) return null
  // 前缀取**表头那一行**：锚点若在注释内容行上，它自己的缩进不是容器前缀
  const style = tableStyleCommentAbove(lines, line, linePrefix(lines[line] ?? ''))
  return {
    anchor: line,
    line,
    to: hit.t.to,
    styled: style !== null,
    options: parseTableOptions(style?.payload ?? ''),
    aligns: [...hit.t.aligns],
    cols: colCount(hit.t),
    rows: hit.t.rows.length
  }
}

/**
 * 从**正文某一行**反查它属于哪张表。
 *
 * 块级定位(`block.from`)对独立表格够用，但引用 / 提示块里的表格是外层块的一部分 ——
 * 用户点在表行上时，块的起始行并不是表格的起始行。这里按「连续表格行」向上找表头，
 * 再看表头上方是不是样式注释，得到一个可写回的锚点。
 *
 * 只有**落在表行、分隔行或样式注释**上才算；点在表格下面的空行不应误开表格设置。
 */
export function findTableMetaAtLine(body: string, line: number): TableMeta | null {
  const lines = body.split('\n')
  if (line < 0 || line >= lines.length) return null
  const prefix = linePrefix(lines[line]!)
  // 同一个容器层里的行前缀必须一致;对不上就说明已经出了这张表
  const bareOf = (i: number): string | null => {
    const raw = lines[i]
    return raw !== undefined && raw.startsWith(prefix) ? raw.slice(prefix.length) : null
  }

  const cur = bareOf(line)
  if (cur === null) return null
  // 点在样式注释里(单行或多行的任意一行):表格就在这一段的下方(可能隔空行)
  const comment = styleCommentAround(lines, line)
  if (comment !== null) {
    const container = linePrefix(lines[comment.from] ?? '')
    let tableLine = comment.to + 1
    while (tableLine < lines.length && isBlankGapLine(lines[tableLine], container)) tableLine += 1
    const next = lines[tableLine]
    if (next === undefined || !next.startsWith(container)) return null
    return isTableRow(next.slice(container.length)) ? readTableMeta(body, tableLine) : null
  }
  if (!isTableRow(cur)) return null

  let start = line
  while (start > 0) {
    const prev = bareOf(start - 1)
    if (prev === null || !isTableRow(prev)) break
    start -= 1
  }
  const header = bareOf(start)
  const sep = bareOf(start + 1)
  if (header === null || !isTableRow(header) || sep === null || !isTableSep(sep)) return null

  return readTableMeta(body, start)
}

/** 整表列对齐(菜单只给「整表」一档;按列的编辑见下面的 setTableColumnAlignInBody) */
export function setTableAlignInBody(body: string, line: number, align: TableAlign): string | null {
  const hit = at(body, line)
  if (hit === null) return null
  const t = clone(hit.t)
  t.aligns = t.aligns.map(() => align)
  return splice({ ...hit, t })
}

/**
 * 只改一列的对齐。GFM 的对齐本来就写在分隔行里(`:---` / `:---:` / `---:`),
 * 所以按列改就是把那一格换掉、整块重排 —— 和整表对齐同一个口径。
 */
export function setTableColumnAlignInBody(
  body: string,
  line: number,
  col: number,
  align: TableAlign
): string | null {
  const hit = at(body, line)
  if (hit === null) return null
  if (col < 0 || col >= colCount(hit.t)) return null
  const t = clone(hit.t)
  t.aligns[col] = align
  return splice({ ...hit, t })
}

/**
 * 改一格。`row` 0 = 表头,1..n = 正文行;`col` 从 0 起。
 * 越界返回 null(调用方不提示也行 —— 那是它自己算出来的坐标)。
 */
export function setTableCell(
  body: string,
  line: number,
  row: number,
  col: number,
  value: string
): string | null {
  const hit = at(body, line)
  if (hit === null) return null
  const t = clone(hit.t)
  if (col < 0 || col >= colCount(t)) return null
  if (row === 0) t.header[col] = value
  else {
    const r = t.rows[row - 1]
    if (r === undefined) return null
    while (r.length < colCount(t)) r.push('')
    r[col] = value
  }
  return splice({ ...hit, t })
}

const CELL_BR_RE = /<br\s*\/?>/gi

/**
 * 删掉表格格子里由 `<br>` 分隔的一段（或连续几段）。
 *
 * 表格格子里的模块不是 ProseMirror 节点，删除只能回写正文；但直接剪原行会把
 * `|` 列结构写坏。这里走和双击改格子同一条路：先解析成表格模型，改这一格的值，
 * 再整块重排写回 —— 行列数、`\|` 转义、引用前缀都由现有逻辑保证。
 *
 * `segFrom / segTo` 是格子值按 `<br>` 切开的段号（含首尾）。
 * 删除时顺带吃掉相邻的一个分隔符，避免留下 `a<br><br>b`。
 */
export function deleteTableCellRange(
  body: string,
  tableLine: number,
  row: number,
  col: number,
  segFrom: number,
  segTo: number
): string | null {
  const hit = at(body, tableLine)
  if (hit === null) return null
  const t = clone(hit.t)
  const cols = colCount(t)
  if (col < 0 || col >= cols || segFrom < 0 || segTo < segFrom) return null
  const cells = row === 0 ? t.header : t.rows[row - 1]
  if (cells === undefined) return null
  const raw = cells[col] ?? ''

  const seps: { from: number; to: number }[] = []
  CELL_BR_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = CELL_BR_RE.exec(raw)) !== null) {
    seps.push({ from: m.index, to: m.index + m[0].length })
  }
  const segments = seps.length + 1
  if (segTo >= segments) return null

  // 段 i 的范围：前一个分隔符结束 → 后一个分隔符开始
  const segStart = (i: number): number => (i === 0 ? 0 : seps[i - 1]!.to)
  const segEnd = (i: number): number => (i === seps.length ? raw.length : seps[i]!.from)
  let from = segStart(segFrom)
  let to = segEnd(segTo)
  if (segFrom > 0) from = seps[segFrom - 1]!.from
  else if (segTo < seps.length) to = seps[segTo]!.to
  const value = raw.slice(0, from) + raw.slice(to)
  return setTableCell(body, tableLine, row, col, value)
}

/** 在第 `row` 行**之后**插一行(0 = 表头之后、正文第一行之前) */
export function addTableRow(body: string, line: number, row: number): string | null {
  const hit = at(body, line)
  if (hit === null) return null
  const t = clone(hit.t)
  const at2 = Math.min(Math.max(row, 0), t.rows.length)
  t.rows.splice(at2, 0, Array.from({ length: colCount(t) }, () => ''))
  return splice({ ...hit, t })
}

/** 删掉第 `row` 行(1..n;表头删不得 —— 删了这张表就不成立了) */
export function removeTableRow(body: string, line: number, row: number): string | null {
  const hit = at(body, line)
  if (hit === null || row < 1 || row > hit.t.rows.length) return null
  const t = clone(hit.t)
  t.rows.splice(row - 1, 1)
  return splice({ ...hit, t })
}

/** 在第 `col` 列**之后**插一列 */
export function addTableColumn(body: string, line: number, col: number): string | null {
  const hit = at(body, line)
  if (hit === null) return null
  const t = clone(hit.t)
  const at2 = Math.min(Math.max(col + 1, 0), colCount(t))
  t.header.splice(at2, 0, '')
  t.aligns.splice(at2, 0, null)
  for (const r of t.rows) {
    while (r.length < colCount(t) - 1) r.push('')
    r.splice(at2, 0, '')
  }
  return splice({ ...hit, t })
}

/** 删掉第 `col` 列。只剩一列时拒绝 —— 一张没有列的表没有意义 */
export function removeTableColumn(body: string, line: number, col: number): string | null {
  const hit = at(body, line)
  if (hit === null) return null
  const t = clone(hit.t)
  if (colCount(t) <= 1 || col < 0 || col >= colCount(t)) return null
  t.header.splice(col, 1)
  t.aligns.splice(col, 1)
  for (const r of t.rows) r.splice(col, 1)
  return splice({ ...hit, t })
}

/**
 * 拖拽用的列表移动:把 `from` 项移到「插入到 `before` 之前」。
 *
 * `before` 是**移动前**数组里的下标(0..length),所以 `from < before` 时要先减一 ——
 * 这正是「松手落在第几行/列之前」的坐标口径。
 */
export function moveEntry<T>(list: readonly T[], from: number, before: number): T[] {
  if (from < 0 || from >= list.length || before < 0 || before > list.length) return list.slice()
  const next = list.slice()
  const [item] = next.splice(from, 1)
  next.splice(from < before ? before - 1 : before, 0, item)
  return next
}

/**
 * 移动正文行。**表头不参与** —— GFM 的首行必须是表头,换掉它就变成语义变更。
 * `from` / `before` 都是正文行下标(0 起);`before = rows.length` 表示移到末尾。
 */
export function moveTableRow(body: string, line: number, from: number, before: number): string | null {
  const hit = at(body, line)
  if (hit === null) return null
  if (from < 0 || from >= hit.t.rows.length || before < 0 || before > hit.t.rows.length) return null
  // 落到自己身上 / 自己下方那条边界 = 没动,不值得重排一次
  if (from === before || from === before - 1) return null
  const t = clone(hit.t)
  t.rows = moveEntry(t.rows, from, before)
  return splice({ ...hit, t })
}

/**
 * 移动整列:表头、列对齐、每一行的单元格一起走。
 * 参差行先补齐到列数再移动 —— 写回时本来也会补齐,不能因为缺格把后面的内容错位。
 */
export function moveTableColumn(body: string, line: number, from: number, before: number): string | null {
  const hit = at(body, line)
  if (hit === null) return null
  const cols = colCount(hit.t)
  if (from < 0 || from >= cols || before < 0 || before > cols) return null
  if (from === before || from === before - 1) return null
  const t = clone(hit.t)
  t.header = moveEntry(t.header, from, before)
  // 分隔行可能比表头短(手写时),先按列数补 null 再移动,免得对齐标记和列错位
  t.aligns = moveEntry(
    Array.from({ length: cols }, (_, i) => t.aligns[i] ?? null),
    from,
    before
  )
  t.rows = t.rows.map((row) =>
    moveEntry(
      Array.from({ length: cols }, (_, i) => row[i] ?? ''),
      from,
      before
    )
  )
  return splice({ ...hit, t })
}

/**
 * 单元格里的换行。
 *
 * GFM 的表格**一行就是一行** —— 单元格里放真正的换行会把这张表拆散。
 * 通行做法(Obsidian / GitHub 都认)是写 `<br>`。所以:
 *   · 编辑时用户按回车 → 写回时转成 `<br>`;
 *   · 再次双击编辑时 → 转回换行,用户在文本框里看到的还是多行。
 *
 * 这是我们**唯一**认的一小段「HTML」,而且是字面量匹配 + 产 React `<br/>`,
 * 不是解析 HTML —— markdown.tsx「绝不注入」那条保证没有被破。
 */
const BR_RE = /<br\s*\/?>/gi

/** 源文里的单元格 → 编辑框里的文本 */
export function cellToEditText(raw: string): string {
  return raw.replace(BR_RE, '\n')
}

/** 编辑框里的文本 → 源文里的单元格。逐行去空白:表格单元格里的缩进没有意义 */
export function cellFromEditText(text: string): string {
  return text
    .split('\n')
    .map((l) => l.trim())
    .join('<br>')
    .trim()
}


/** 表格的宽度上限/下限由 shared/note-table-style 定义,这里只是转发,免得两处各写一份 */
export { TABLE_WIDTH_MAX, TABLE_WIDTH_MIN, clampTableWidth } from '@shared/note-table-style'

/**
 * 改表格的样式选项(宽度 / 列宽 / 行高 / 边框…),返回新的正文。
 *
 * 这些尺寸**只能存在表格上方的样式注释里**(GFM 表格语法没有属性位),所以:
 *   · 上面已有注释 → 改/加那一个键,**其它键原样保留**(改列宽不该把 border=none 抹掉);
 *   · 没有注释 → **在表头上方插一段注释**。这会改动用户文件的结构,但那是「拖动改尺寸」
 *     的唯一落点 —— 不插的话拖完一刷新就没了,比不做还糟。插入的只是 HTML 注释,
 *     表格本身仍是标准 GFM。
 *
 * 注释短时一行写完;选项多到一行太长(或原来就写成多行)时改成多行形态,
 * 每项一行,免得源码里拖出一条看不见头的长行。
 *
 * `value` 为 null = 删掉这个键;所有键都删掉时整段注释一并移除。
 */
export function setTableOptionsInBody(
  body: string,
  table: { line: number; to: number },
  opts: ReadonlyArray<readonly [string, string | null]>
): string | null {
  const lines = body.split('\n')
  const { line, to } = table
  if (line < 0 || to >= lines.length || to < line) return null

  const wanted = opts
    .filter(([, v]) => v !== null)
    // layout 是唯一一个**裸词**开关,不能写成 layout=true
    .map(([k, v]) => (k.toLowerCase() === 'layout' ? 'layout' : `${k}=${v}`))
  const keys = new Set(opts.map(([k]) => k.toLowerCase()))
  // 前缀取自**表格那一行**:注释与表格行在同一个引用层里,前缀必然相同
  const prefix = linePrefix(lines[line]!)

  const style = tableStyleCommentAbove(lines, line, prefix)
  if (style !== null) {
    const kept = style.payload
      .split(/\s+/)
      .filter((t) => t !== '' && !keys.has((t.split('=')[0] ?? '').toLowerCase()))
    const all = kept.concat(wanted)
    const count = style.to - style.from + 1
    if (all.length === 0) {
      lines.splice(style.from, count)
    } else {
      const formatted = formatTableStyleCommentLines(all, { multiline: style.multiline })
      lines.splice(style.from, count, ...formatted.map((row) => prefix + row))
    }
    return lines.join('\n')
  }

  if (wanted.length === 0) return null // 没注释又没值 —— 没什么可改的
  const formatted = formatTableStyleCommentLines(wanted)
  lines.splice(line, 0, ...formatted.map((row) => prefix + row))
  return lines.join('\n')
}

/**
 * 改**一个**选项(最常用的一档)。
 * 多个一起改(列宽 + 整表宽度)必须走 setTableOptionsInBody:没注释时第一次调用会插一行,
 * 行号就变了,第二次再按老行号去改会写错地方。
 */
export function setTableOptionInBody(
  body: string,
  table: { line: number; to: number },
  key: string,
  value: string | null
): string | null {
  return setTableOptionsInBody(body, table, [[key, value]])
}

/** 改整表宽度(最常用的一档,单独留个名字) */
export function setTableWidthInBody(
  body: string,
  table: { line: number; to: number },
  width: number | null
): string | null {
  return setTableOptionInBody(body, table, 'width', width === null ? null : String(clampTableWidth(width)))
}

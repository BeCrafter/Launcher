// 预览 / 实时档的渲染层查找。
//
// 计数与替换仍然走源文（lib/note-find.ts，偏移是正文的 UTF-16）。
// 这里只负责把「排好版之后能看见的字」对到同一行的源文命中，
// 给它们铺上 CSS Custom Highlight。只读 DOM，不改 React / ProseMirror 树。
//
// 对不上的命中（Markdown 记号、链接目的地、HTML 标签）不铺底色，
// 但仍然计入源文计数，并且可以按源行号滚到所在块。

import { findMatches, type FindMatch, type FindOptions } from './note-find'

/** 走文本时整棵跳过的类名。隐藏源码、界面控件、零字形占位都在这里。 */
const SKIP_CLASS =
  '.md-src-hidden, .md-live-fence-src, .md-live-html-src, .md-live-media-src, .md-live-table-src,' +
  ' .cm-measure, .md-h-fold-btn, .md-slot-caret, .md-callout-label,' +
  ' .md-code-bar, .md-code-copy, .md-resize-handle'

/** 跨过这些元素时插一个合成换行，避免两行文字粘成一行。 */
const BREAK_TAG = new Set(['BR', 'P', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'PRE', 'TR', 'DIV', 'BLOCKQUOTE'])

const BLOCK_TAG = new Set(['P', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'PRE', 'TD', 'TH', 'BLOCKQUOTE'])

/** 一段拼出来的文字对回真实文本节点。合成换行的 node 为 null。 */
interface Segment {
  node: Text | null
  start: number
  length: number
}

export interface RenderedGroup {
  element: HTMLElement
  /** 源文行号（0 起）。没有行锚也没有调用方给出的行号时是 null。 */
  line: number | null
  text: string
  segments: Segment[]
}

export interface RenderedMatch {
  text: string
  line: number | null
  range: Range
}

export interface HighlightRegistry {
  set(name: string, highlight: { size: number }): void
  delete(name: string): void
}

export interface HighlightCtor {
  new (...ranges: Range[]): { size: number }
}

/** 源文偏移所在的行号（0 起，与 data-line 同口径）。 */
export function lineOfOffset(body: string, offset: number): number {
  let line = 0
  const end = Math.min(Math.max(offset, 0), body.length)
  for (let i = 0; i < end; i += 1) if (body.charCodeAt(i) === 10) line += 1
  return line
}

/** 这一处源文命中渲染时不会画出字形：链接 / 图片目的地，或 HTML 标签。 */
export function isSyntaxOnlyMatch(body: string, from: number, to: number): boolean {
  return insideDestination(body, from, to) || insideTag(body, from, to)
}

/** `](…)` / `][…]` 里的那一段。目的地未闭合时不算。 */
function insideDestination(body: string, from: number, to: number): boolean {
  const open = Math.max(body.lastIndexOf('](', from), body.lastIndexOf('][', from))
  if (open === -1 || open + 2 > from) return false
  const close = body.indexOf(body[open + 1] === '(' ? ')' : ']', open + 2)
  return close !== -1 && to <= close
}

/** `<…>` 里的那一段。标签未闭合、或中间跨过了另一个 `<` 时不算。 */
function insideTag(body: string, from: number, to: number): boolean {
  const open = body.lastIndexOf('<', from - 1)
  if (open === -1) return false
  const close = body.indexOf('>', open + 1)
  if (close === -1 || to > close) return false
  return body.indexOf('<', open + 1) === -1 || body.indexOf('<', open + 1) > close
}

const SKIP_TAG_SELECTOR = 'button, input, textarea, select, script, style, noscript'

/** 夹在块级元素之间的纯空白是排版缩进，不参与查找。 */
function isBlockGap(node: Text): boolean {
  if (node.data.trim() !== '') return false
  const parent = node.parentElement
  if (parent === null) return true
  for (const child of parent.children) {
    if (child.tagName !== 'BR' && BREAK_TAG.has(child.tagName)) return true
  }
  return false
}

/** 这个元素整棵都不参与：隐藏源码、界面控件、显式隐藏。 */
function skippedElement(element: Element): boolean {
  return (
    element.matches(SKIP_CLASS) ||
    element.matches(SKIP_TAG_SELECTOR) ||
    element.matches('[hidden], [aria-hidden="true"]')
  )
}

/** 一个文本节点归到哪一组：表格格子各算各的，否则最近的 data-line，再否则最近的文章块。 */
function groupElement(node: Text, root: HTMLElement): HTMLElement {
  // 整张表只有表头那一个 data-line。格子若跟着它走，同一行的字会粘成一段，后面那几行也对不上源文。
  const cell = node.parentElement?.closest('td, th')
  if (cell instanceof HTMLElement && root.contains(cell)) return cell
  const anchored = node.parentElement?.closest('[data-line]')
  if (anchored instanceof HTMLElement && root.contains(anchored)) return anchored
  let current: HTMLElement | null = node.parentElement
  while (current !== null && current !== root) {
    if (BLOCK_TAG.has(current.tagName)) return current
    current = current.parentElement
  }
  let child: Node | null = node
  while (child !== null && child.parentNode !== root) child = child.parentNode
  return child instanceof HTMLElement ? child : root
}

function attrLine(element: HTMLElement): number | null {
  const raw = element.getAttribute('data-line')
  if (raw === null || raw === '') return null
  const parsed = Number(raw)
  return Number.isInteger(parsed) ? parsed : null
}

/** 表头行的源文行号。预览把它标在表格块上；格子自己有 data-line 时不走这里。 */
function tableAnchorLine(cell: HTMLElement): number | null {
  const table = cell.closest('table')
  if (table === null) return null
  const onTable = attrLine(table)
  if (onTable !== null) return onTable
  const block = table.closest('.md-table-block')
  return block instanceof HTMLElement ? attrLine(block) : null
}

/**
 * 格子所在行的源文行号。
 * 表头是基准行，分隔行不进 DOM，第一行正文就是基准行 + 2。
 */
function rowSourceLine(cell: HTMLElement, base: number): number {
  const row = cell.parentElement
  const table = cell.closest('table')
  if (row === null || table === null || row.tagName !== 'TR') return base
  const index = [...table.rows].indexOf(row as HTMLTableRowElement)
  if (index <= 0) return base
  return base + index + 1
}

function readLine(element: HTMLElement, lineOfNode: ((node: Node) => number | null) | undefined): number | null {
  const own = attrLine(element)
  if (element.tagName === 'TD' || element.tagName === 'TH') {
    if (own !== null) return own
    const base = tableAnchorLine(element) ?? lineOfNode?.(element) ?? null
    if (base === null) return null
    return rowSourceLine(element, base)
  }
  if (own !== null) return own
  return lineOfNode?.(element) ?? null
}

/**
 * 把正文根里的可见文字按源行分组。
 *
 * 同一个文本节点只进一组。跨过块级元素或 `<br>` 时插合成换行，
 * 这一位在段映射里没有文本节点。
 */
export function collectGroups(
  root: HTMLElement,
  lineOfNode?: (node: Node) => number | null
): RenderedGroup[] {
  const groups: RenderedGroup[] = []
  const byElement = new Map<HTMLElement, RenderedGroup>()
  let pendingBreak = false

  const ensure = (element: HTMLElement): RenderedGroup => {
    const found = byElement.get(element)
    if (found !== undefined) return found
    const created: RenderedGroup = {
      element,
      line: readLine(element, lineOfNode),
      text: '',
      segments: []
    }
    byElement.set(element, created)
    groups.push(created)
    return created
  }

  // 按文档顺序走。跳过的子树整棵不进，但它后面的兄弟仍会走到，
  // 所以跳过一个按钮不会把下一段的换行一起丢掉。
  const visit = (node: Node): void => {
    if (node instanceof Element) {
      if (skippedElement(node)) return
      if (BREAK_TAG.has(node.tagName)) pendingBreak = true
      for (const child of node.childNodes) visit(child)
      return
    }
    // 块与块之间的缩进空白不是正文。行内的单个空格（父元素没有块级子节点）要留着。
    if (!(node instanceof Text) || node.data === '' || isBlockGap(node)) return
    const element = groupElement(node, root)
    const group = ensure(element)
    if (pendingBreak && group.text !== '' && !group.text.endsWith('\n')) {
      group.text += '\n'
      group.segments.push({ node: null, start: group.text.length - 1, length: 1 })
    }
    pendingBreak = false
    group.segments.push({ node, start: group.text.length, length: node.data.length })
    group.text += node.data
  }

  for (const child of root.childNodes) visit(child)
  return groups.filter((group) => group.text !== '')
}

/** 组内偏移翻成 Range。起止落在合成换行上时贴到相邻的真实文本节点。 */
export function rangeForOffsets(group: RenderedGroup, from: number, to: number): Range | null {
  const start = locate(group.segments, from, 'start')
  const end = locate(group.segments, to, 'end')
  if (start === null || end === null) return null
  const range = group.element.ownerDocument.createRange()
  range.setStart(start.node, start.offset)
  range.setEnd(end.node, end.offset)
  return range
}

function locate(
  segments: readonly Segment[],
  offset: number,
  edge: 'start' | 'end'
): { node: Text; offset: number } | null {
  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i]
    const end = segment.start + segment.length
    const hit = edge === 'start' ? offset >= segment.start && offset < end : offset > segment.start && offset <= end
    if (!hit) continue
    if (segment.node !== null) return { node: segment.node, offset: offset - segment.start }
    // 合成换行：起点贴到后一个真文本的开头，止点贴到前一个真文本的末尾。
    if (edge === 'start') {
      for (let j = i + 1; j < segments.length; j += 1) {
        const next = segments[j]
        if (next.node !== null) return { node: next.node, offset: 0 }
      }
    } else {
      for (let j = i - 1; j >= 0; j -= 1) {
        const prev = segments[j]
        if (prev.node !== null) return { node: prev.node, offset: prev.length }
      }
    }
    return null
  }
  return null
}

/** 每个组用现有的 findMatches 跑一遍，组内偏移翻成 Range。 */
export function renderedMatches(
  groups: readonly RenderedGroup[],
  query: string,
  options: FindOptions
): RenderedMatch[] {
  const found: RenderedMatch[] = []
  for (const group of groups) {
    for (const match of findMatches(group.text, query, options).matches) {
      const range = rangeForOffsets(group, match.from, match.to)
      if (range === null) continue
      found.push({ text: group.text.slice(match.from, match.to), line: group.line, range })
    }
  }
  return found
}

/**
 * 源文命中对到同一行的渲染命中。返回值与源文命中一一对应，对不上的是 null。
 *
 * 先把语法命中（链接目的地、HTML 标签）标成不参与，再按文本与先后顺序配对。
 * 这样 `[x](https://alpha.com) alpha` 搜 `alpha` 时，可见的那一处不会被链接占掉。
 */
export function alignByLine(
  body: string,
  source: readonly FindMatch[],
  rendered: readonly RenderedMatch[]
): (RenderedMatch | null)[] {
  const used = new Set<number>()
  return source.map((match) => {
    if (isSyntaxOnlyMatch(body, match.from, match.to)) return null
    const text = body.slice(match.from, match.to)
    const line = lineOfOffset(body, match.from)
    const index = rendered.findIndex(
      (item, at) => !used.has(at) && item.line === line && item.text === text
    )
    if (index === -1) return null
    used.add(index)
    return rendered[index]
  })
}

const MATCH_NAME = 'notes-find-match'
const ACTIVE_NAME = 'notes-find-active'

/** 只给配对上、还挂在文档里的 Range 注册高亮。活动项后注册，画在上层。 */
export function paintHighlights(
  paired: readonly (RenderedMatch | null)[],
  active: number,
  registry: HighlightRegistry | null,
  ctor: HighlightCtor | null
): void {
  if (registry === null || ctor === null) return
  const ranges = paired
    .map((item) => item?.range ?? null)
    .filter((range): range is Range => range !== null && range.startContainer.isConnected)
  const activeRange = paired[active]?.range
  const liveActive =
    activeRange !== undefined && activeRange.startContainer.isConnected ? activeRange : null
  if (ranges.length === 0) registry.delete(MATCH_NAME)
  else registry.set(MATCH_NAME, new ctor(...ranges))
  if (liveActive === null) registry.delete(ACTIVE_NAME)
  else registry.set(ACTIVE_NAME, new ctor(liveActive))
}

export function clearHighlights(registry: HighlightRegistry | null): void {
  registry?.delete(MATCH_NAME)
  registry?.delete(ACTIVE_NAME)
}

/** 滚到源行：最后一个行号不大于目标、且有布局的 `[data-line]`。没有布局时退回全部。 */
export function revealSourceLine(root: HTMLElement, line: number): void {
  const all = [...root.querySelectorAll('[data-line]')].filter(
    (node): node is HTMLElement => node instanceof HTMLElement
  )
  const laidOut = all.filter((node) => node.getClientRects().length > 0)
  const pool = laidOut.length > 0 ? laidOut : all
  let target: HTMLElement | null = null
  for (const node of pool) {
    const value = Number(node.getAttribute('data-line'))
    if (Number.isInteger(value) && value <= line) target = node
  }
  ;(target ?? pool[0])?.scrollIntoView({ block: 'center', inline: 'nearest' })
}

/** 活动项的 Range 能直接滚时滚它；在折叠区或已卸载时返回 false，让调用方改按源行滚。 */
export function revealRange(range: Range | null): boolean {
  if (range === null || !range.startContainer.isConnected) return false
  const host = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement
  if (host === null || host.closest('.md-fold-hidden') !== null) return false
  const element = host instanceof HTMLElement ? host : host.parentElement
  element?.scrollIntoView({ block: 'center', inline: 'nearest' })
  return element !== null
}

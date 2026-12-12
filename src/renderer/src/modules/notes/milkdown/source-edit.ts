// 实时档底栏按源码档的结果改字。
// 先把整篇收成源码，选区对到同样的几行，套源码档那套纯函数，再整篇解析回去。
// 编辑器自己的节点命令（包列表、切标记）结果不一样，这里不用。

import { editorViewCtx, parserCtx, serializerCtx, type Editor } from '@milkdown/kit/core'
import { Plugin, PluginKey, Selection, TextSelection } from '@milkdown/prose/state'
import type { EditorState } from '@milkdown/prose/state'
import { Fragment, type Node as ProseNode } from '@milkdown/prose/model'
import { QUOTE_PREFIX_RE, indentMarkdownLines, listMarkerOf, parseListLine } from '../../../lib/md-list-syntax'
import { encodeNoteAssetPath } from '../../../lib/note-asset'
import { setBlockAlign, type TextAlign } from '../../../lib/note-align'
import { planClearMarks, planWrap } from '../../../lib/note-marks'
import type { CalloutKind } from '../../../lib/markdown'
import type { HeadingLevel, ListMarker } from '../NoteEditor'
import { SOURCE_MARK, holdSourceMarks, releaseSourceMarks, type SourceHold } from './source-marks'
import {
  SLOT_DELIMITERS,
  docSlotsOf,
  shownText,
  slotAround,
  slotKindOfDelimiter
} from './source-slots'
import { selectionInReadonly } from './live-selection-owner'

/** 插入的块自成一块:落到哪一行,光标放到块里的哪里。 */
export type BlockPlace =
  /** 块节点里放光标(空代码块落在围栏中间的空行上)。 */
  | { kind: 'child-start' }
  /** 块节点之后放光标(分隔线、嵌入块、表格)。 */
  | { kind: 'after' }

export type SourceEdit =
  | {
      kind: 'wrap'
      before: string
      after?: string
      /** 没有选区时先放一段占位文字并选中它,接着输入就是覆盖。 */
      emptyText?: string
    }
  | { kind: 'heading'; level: HeadingLevel }
  | { kind: 'list'; marker: ListMarker }
  | { kind: 'indent'; dir: 'in' | 'out' }
  | { kind: 'quote'; callout: CalloutKind | null }
  /** 单独成块的插入。前后补空行,不粘进相邻段落。 */
  | { kind: 'block'; text: string; place: BlockPlace }
  | { kind: 'align'; dir: TextAlign }
  /** 去掉选区两端的行内记号（与源码档浮条那颗橡皮同一套规则）。 */
  | { kind: 'clear' }

const HEADING_LINE_RE = /^( {0,3})#{1,10}(?:[ \t]+|$)/

const liveSelection = new PluginKey<Selection | null>('live-selection')

function isSelection(value: unknown): value is Selection {
  return value !== null && typeof value === 'object' && 'from' in value && 'to' in value
}

/** 底栏按下时记下选区。点按钮会让页面选区塌掉，命令仍按按下时的范围改。 */
export function liveSelectionPlugin(): Plugin<Selection | null> {
  return new Plugin<Selection | null>({
    key: liveSelection,
    state: {
      init: (): Selection | null => null,
      apply(tr, value): Selection | null {
        const set = tr.getMeta(liveSelection)
        if (isSelection(set)) return set
        if (tr.docChanged || tr.selectionSet) return null
        return value
      }
    }
  })
}

export function keepLiveSelection(editor: Editor): void {
  editor.action((ctx) => {
    const view = ctx.get(editorViewCtx)
    // 选区在只读渲染区 / 控件里时，正文的 state.selection 只是上一次的旧选区。
    // 不能把它记下来：底栏的命令会照着旧范围去改正文。
    if (selectionInReadonly(view.dom.ownerDocument, view.dom)) return
    // 点底栏之前页面选区还在。用鼠标拖出来的选区，编辑器自己的
    // state.selection 仍可能是光标，按页面选区对回文档位置再记。
    const selection = selectionFromDom(view) ?? view.state.selection
    if (selection.empty) return
    if (!selection.eq(view.state.selection)) {
      view.dispatch(view.state.tr.setSelection(selection))
    }
    view.dispatch(view.state.tr.setMeta(liveSelection, view.state.selection))
  })
}

/** 页面上的选区落在编辑器正文里时，换成文档选区。对不上就返回 null。 */
function selectionFromDom(view: {
  dom: HTMLElement
  posAtDOM: (node: Node, offset: number) => number
  state: EditorState
}): Selection | null {
  const doc = view.dom.ownerDocument
  const dom = doc.getSelection()
  if (dom === null || dom.rangeCount === 0 || dom.isCollapsed) return null
  if (selectionInReadonly(doc, view.dom)) return null
  if (dom.anchorNode === null || dom.focusNode === null) return null
  if (!view.dom.contains(dom.anchorNode) || !view.dom.contains(dom.focusNode)) return null
  try {
    // 保留拖选方向：从右往左框选时 anchor 在右边。
    const anchor = view.posAtDOM(dom.anchorNode, dom.anchorOffset)
    const head = view.posAtDOM(dom.focusNode, dom.focusOffset)
    if (anchor === head) return null
    return TextSelection.create(view.state.doc, anchor, head)
  } catch {
    return null
  }
}

/** 在当前选区上做一次和源码档相同的改写。编辑器还没建好时返回 false。 */
export function applySourceEdit(editor: Editor | null, edit: SourceEdit): boolean {
  if (editor === null) return false
  return editor.action((ctx) => {
    const view = ctx.get(editorViewCtx)
    // 选区在只读渲染区：底栏命令不该落到旧的正文选区上。
    if (selectionInReadonly(view.dom.ownerDocument, view.dom)) return false
    return applySourceEditIn(view, ctx.get(parserCtx), ctx.get(serializerCtx), edit)
  })
}

/**
 * 在实时档文档里插一张图片。
 *
 * 图片是行内节点，源码里那行 `![](…)` 在「块内第几个字」的映射里是不存在的，
 * 所以不走源码偏移，直接改文档。
 *
 * 普通段落里插进来的图片单独成段：预览只把「整段只有一张图」的图片包成媒体盒子，
 * 悬停时的缩放角柄也只长在那上面。段落中间粘一张图如果留在文字里，就既没有角柄、
 * 也改不了尺寸。表格 / 列表 / 标题里的图片按预览的口径仍是行内，原样插入。
 *
 * `range` 给粘贴 / 拖放用（事件发生时的落点）；不给就用底栏按下时记住的选区。
 * 有选区时把选中的文字当别名。
 */
export function insertImageAt(
  view: { state: EditorState; dispatch: Function; focus: () => void },
  src: string,
  range?: { from: number; to: number }
): boolean {
  const type = view.state.schema.nodes.image
  if (type === undefined) return false
  const active = range ?? liveSelection.getState(view.state) ?? view.state.selection
  const size = view.state.doc.content.size
  const at = Math.min(Math.max(active.from, 0), size)
  let end = Math.min(Math.max(active.to, at), size)
  try {
    const parent = view.state.doc.resolve(at).parent
    // 行内图片只能放进普通文字块（段落 / 标题 / 格子）。选中的是整块节点、
    // 或者光标在代码块里（里面的 CodeMirror 自己管粘贴）时放弃。
    if (!parent.inlineContent || parent.type.spec.code === true) return false
    if (view.state.doc.resolve(end).parent !== parent) end = at
  } catch {
    end = at
  }
  const alt = imageAlt(view.state.doc, at, end)
  // 地址里的空格要编码成 %20（CommonMark 的链接地址不允许裸空格）；
  // http(s) 这类带 scheme 的外部地址原样写。
  const url = /^(?:[a-z][a-z0-9+.-]*:|\/|~)/i.test(src) ? src : encodeNoteAssetPath(src)
  const node = type.create({ src: url, alt })
  if (canStandAlone(view.state, at)) return insertImageBlock(view, at, end, node)
  let tr = view.state.tr.replaceRangeWith(at, end, node)
  // 光标落在图片右侧：接着输入就是图后面的文字，不会跑到图片前面。
  tr = tr.setSelection(TextSelection.create(tr.doc, Math.min(at + node.nodeSize, tr.doc.content.size)))
  view.dispatch(tr.scrollIntoView())
  view.focus()
  return true
}

/** 预览会把这些盒子里的图片按行内排，不给媒体盒子 / 缩放角柄。 */
const INLINE_IMAGE_CONTAINERS = new Set([
  'table',
  'table_header_row',
  'table_row',
  'table_cell',
  'bullet_list',
  'ordered_list',
  'list_item',
  'heading'
])

/** 光标所在的段落能不能拆出独立的图片段。 */
function canStandAlone(state: EditorState, at: number): boolean {
  const $at = state.doc.resolve(at)
  if ($at.parent.type.name !== 'paragraph') return false
  for (let depth = $at.depth - 1; depth > 0; depth -= 1) {
    if (INLINE_IMAGE_CONTAINERS.has($at.node(depth).type.name)) return false
  }
  return true
}

/**
 * 把一个段落拆成「图前文字 / 图片段 / 图后文字」，光标放到图后那一段。
 * 图后那一段即使为空也留着：光标有了落点，接着输入的字也不会和图片挤在同一段
 * —— 那会让图片重新变回行内，图片上的缩放角柄就没了。
 */
function insertImageBlock(
  view: { state: EditorState; dispatch: Function; focus: () => void },
  at: number,
  end: number,
  image: ProseNode
): boolean {
  const { state } = view
  const paragraphType = state.schema.nodes.paragraph
  if (paragraphType === undefined) return false
  const $at = state.doc.resolve(at)
  const depth = $at.depth
  const blockStart = $at.before(depth)
  const blockEnd = $at.after(depth)
  const before = state.doc.slice($at.start(depth), at)
  const after = state.doc.slice(end, $at.end(depth))
  const blocks: ProseNode[] = []
  if (before.content.size > 0) blocks.push(paragraphType.create(null, before.content))
  blocks.push(paragraphType.create(null, image))
  const tail = paragraphType.create(null, after.content)
  blocks.push(tail)
  let tr = state.tr.replaceWith(blockStart, blockEnd, blocks)
  let tailStart = blockStart
  for (const block of blocks.slice(0, -1)) tailStart += block.nodeSize
  tr = tr.setSelection(
    TextSelection.create(tr.doc, Math.min(tailStart + 1 + tail.content.size, tr.doc.content.size))
  )
  view.dispatch(tr.scrollIntoView())
  view.focus()
  return true
}

/** 底栏用：按记住的选区插入图片。编辑器还没建好时返回 false。 */
export function insertImage(editor: Editor | null, src: string): boolean {
  if (editor === null) return false
  return editor.action((ctx) => {
    const view = ctx.get(editorViewCtx)
    if (selectionInReadonly(view.dom.ownerDocument, view.dom)) return false
    return insertImageAt(view, src)
  })
}

/** 选中的文字当图片别名。高亮 / 上下标在文档里是带私有区记号的占位，只留原文。 */
function imageAlt(doc: ProseNode, from: number, to: number): string {
  if (from >= to) return ''
  return shownText(doc.textBetween(from, to, '\n')).replace(/\s*\n\s*/g, ' ')
}

/**
 * 直接在给定的视图上改。列表的 Tab / Backspace 走键盘表，那时已经在一次
 * 命令调用里，不能再套一层 `editor.action`。
 */
export function applySourceEditIn(
  view: {
    state: EditorState
    dispatch: Function
    focus: () => void
    dom: HTMLElement
    posAtDOM: (node: Node, offset: number) => number
  },
  parser: (markdown: string) => ProseNode,
  serializer: (doc: ProseNode) => string,
  edit: SourceEdit
): boolean {
  // 点底栏时浏览器会先清掉页面选区。按下时留在 state 上的那一份才是用户框的。
  const saved = liveSelection.getState(view.state)
  const selection = saved ?? view.state.selection
  const { from, to } = selection

  // 空段落写回是一条零宽空行、空标题是一行 `#`，按文字对行根本找不到它（lineMap
  // 会落到上一条块上，折叠块里就落到 `<details>` 那一行）。行级改写（列表 / 标题 /
  // 引用）先给空块塞一个探针再序列化，拿到它真正该在的那一行，改完再把探针去掉。
  const emptyBlock =
    from === to &&
    view.state.doc.resolve(from).parent.isTextblock &&
    view.state.doc.resolve(from).parent.content.size === 0
  if (emptyBlock && isLineEdit(edit)) {
    return applyEmptyBlockEdit(view, parser, serializer, edit, from)
  }

  const markdown = releaseSourceMarks(serializer(view.state.doc), heldOf(view.state.doc))
  const lines = markdown.split('\n')
  const range = lineRange(
    view.state.doc,
    lines,
    from,
    to,
    edit.kind === 'clear' || edit.kind === 'wrap'
  )
  // 提示块标题行（`> [!TIP] …`）撑着整张卡片。列表 / 标题 / 引用 / 对齐会在
  // 行首写记号，缩进会把空格插在 `[!` 前面；都会把 `[!TIP]` 挤出标题位置，
  // 提示块就退化成普通引用或字面文字。这几种改写落到标题行上时不动它；
  // 要加列表先回车另起一行。
  if (
    (isLineEdit(edit) || edit.kind === 'indent') &&
    lines.slice(range.startLine, range.endLine + 1).some(isCalloutHeadLine)
  ) {
    return false
  }
  const selected = selectedText(view.state.doc, from, to)

  let next = markdown
  let plan: CaretPlan
  if (edit.kind === 'clear') {
    // 源码占位（高亮 / 上下标）要连两侧记号一起清；只清内层文字会留下半个 `^`。
    const slot = slotAround(docSlotsOf(view.state.doc), from, to)
    let start = range.startOffset
    let end = range.endOffset
    if (slot !== null && slot.kind !== 'c') {
      const span = lineRange(view.state.doc, lines, slot.docInnerFrom, slot.docInnerTo, true)
      start = slotOpenAt(markdown, span.startOffset, SLOT_DELIMITERS[slot.kind])
      end = span.endOffset
    }
    const planned = planClearMarks(markdown, start, end)
    if (planned === null) return false
    next = markdown.slice(0, planned.from) + planned.insert + markdown.slice(planned.to)
    plan = { kind: 'offset', at: planned.from, to: planned.from + planned.insert.length }
  } else if (edit.kind === 'wrap') {
    const slotKind = slotKindOfDelimiter(edit.before)
    const slot = slotKind === null ? null : slotAround(docSlotsOf(view.state.doc), from, to)
    if (slot !== null && slotKind !== null && slot.kind !== 'c') {
      // 选中的字正包在另一种源码记号里：高亮 / 上下标互斥，直接把原来那一对
      // 记号换成新的（或点同一种时去掉）。再套一层会写出 `^~文字~^`，
      // 预览与实时档都只会看到字面的 `~`。
      const span = lineRange(view.state.doc, lines, slot.docInnerFrom, slot.docInnerTo, true)
      // span 的起点刚过开记号；替换 / 清除要把它一起算进来。块首占位例外：
      // 起点本来就停在开记号上，这里两种都认。
      const open = slotOpenAt(markdown, span.startOffset, SLOT_DELIMITERS[slot.kind])
      if (slot.kind === slotKind) {
        const planned = planClearMarks(markdown, open, span.endOffset)
        if (planned === null) return false
        next = markdown.slice(0, planned.from) + planned.insert + markdown.slice(planned.to)
        plan = { kind: 'offset', at: planned.from, to: planned.from + planned.insert.length }
      } else {
        const inner = view.state.doc.textBetween(slot.docInnerFrom, slot.docInnerTo, '\n')
        const tail = edit.after ?? SLOT_DELIMITERS[slotKind]
        next =
          markdown.slice(0, open) + edit.before + inner + tail + markdown.slice(span.endOffset)
        plan = {
          kind: 'offset',
          at: open,
          to: open + edit.before.length + inner.length + tail.length
        }
      }
    } else {
      const at = range.startOffset
      const empty = selected === ''
      const fill = empty && edit.emptyText !== undefined ? edit.emptyText : selected
      const planned = planWrap(fill, at, edit.before, edit.after)
      next = markdown.slice(0, at) + planned.insert + markdown.slice(range.endOffset)
      // 记号不占文字:同一块的纯文字位置在改写前后不变,按块和块内第几个字对回去,
      // 比按源码列硬算准(行内还有 `**` 之类的记号时列会越算越偏)。
      const refs = blockRefs(view.state.doc, true)
      const startRef = refPos(refs, from)
      // 高亮 / 上下标记在文档里是占位文字，比原文多出三个字符；用旧偏移去套
      // 新文档会落到记号上。同一行里能按原文找回时（图片的 alt 不会留在文字里，
      // 跳过），用原文定位选区；跨行仍按块偏移。
      const findable = fill !== '' && !fill.includes('\n') && edit.before !== '!['
      plan = findable
        ? { kind: 'needle', ref: startRef, text: fill }
        : { kind: 'ref', from: startRef, to: refPos(refs, to) }
    }
  } else if (edit.kind === 'block') {
    const at = range.startOffset
    const end = range.endOffset
    const before = markdown.slice(0, at)
    const after = markdown.slice(end)
    // 引用里的块（围栏、表格、分隔线）：每一行都要带 `>`，空行写成只有 `>` 的行。
    // 否则第一个空行就把引用截断，新块落到引用外面，光标也跟着出去。
    const quote = QUOTE_PREFIX_RE.exec(lines[range.startLine] ?? '')?.[1] ?? ''
    if (quote !== '' && range.startLine === range.endLine) {
      const bare = quote.trimEnd()
      const lineStart = offsetOf(lines, range.startLine, 0)
      const lineEnd = lineStart + (lines[range.startLine]?.length ?? 0)
      // 光标后面这一行剩下的文字还留在引用里，跟块前文字一起把段落劈成两半。
      const tail = markdown.slice(at, lineEnd)
      next = `${before}\n${bare}\n${quoteBlockText(edit.text, quote)}`
      if (tail !== '') next += `\n${bare}\n${quote}${tail}`
      next += markdown.slice(lineEnd)
      plan = {
        kind: 'block',
        index: parser(`${before}\n${bare}\n`).childCount,
        where: edit.place,
        ref: refPos(blockRefs(view.state.doc), from),
        type: insertedKindOf(edit.text)
      }
    } else {
      // 与源码档 insertRuleAtPos / insertFence 同一条口径:块前没有空行就补一个,
      // 块后同理。补完新块才不会和相邻段落粘成一段。
      const lead = before === '' ? '' : before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n'
      const trail = after === '' ? '\n' : after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n'
      next = before + lead + edit.text + trail + after
      // 新块的落点：顶层的旧口径按「前缀里有几块」算；嵌套在折叠块 / 引用里时
      // 那个序号是顶层序号，会把光标甩到容器外面。另记下插入点前的那一块，
      // 解析后按块类型在它附近认出新块，光标就留在同一个容器里。
      plan = {
        kind: 'block',
        index: parser(before + lead).childCount,
        where: edit.place,
        ref: refPos(blockRefs(view.state.doc), from),
        type: insertedKindOf(edit.text)
      }
    }
  } else {
    const first = range.startLine
    const last = range.endLine
    if (edit.kind === 'indent') {
      // 缩进要看整篇的上下文:只把选中的几行切出去,上一级的缩进和标记就丢了。
      // 有序列表尤其明显(2 空格不够它的一级,写了等于没写)。
      const targets: number[] = []
      for (let i = first; i <= last; i += 1) targets.push(i)
      const changed = indentMarkdownLines(lines, targets, edit.dir, 2)
      if (changed === null) return false
      const copy = lines.slice()
      for (const [index, text] of changed) copy[index] = text
      next = copy.join('\n')
      // 缩进只动行首,块里的文字没变:按「第几块 + 块内第几个字」对选区最稳。
      // 末尾的空段落是编辑器补的占位,新解析的文档里没有,终点要退回上一块。
      plan = refPlan(view.state.doc, from, to)
    } else if (edit.kind === 'align') {
      // 对齐要在**整篇**上扫:实时档里选中对齐块时,选中的往往是标签之间那几行,
      // 只看切片就看不到外面的 `<div align>` / `</div>`,反复点对齐会套娃。
      // setBlockAlign 自己会跳过空行往外找旧包裹,再摘掉重包。
      const aligned = setBlockAlign(markdown, first, last, edit.dir)
      if (aligned === null || aligned === markdown) return false
      next = aligned
      // 包裹行插在选中块前面,块序号会变;按原文行重新对位,光标留在原段落里。
      const startCol = range.startOffset - offsetOf(lines, first, 0)
      const endCol = range.endOffset - offsetOf(lines, last, 0)
      plan =
        shiftedLinePlan(lines, aligned.split('\n'), first, last, startCol, endCol) ??
        refPlan(view.state.doc, from, to)
    } else {
      const chosen = lines.slice(first, last + 1)
      const rewritten = rewrite(chosen, edit)
      if (rewritten === null) return false
      next = [...lines.slice(0, first), ...rewritten.split('\n'), ...lines.slice(last + 1)].join('\n')
      // 其它改写只改行首记号:同一行里的列整体平移。选区跟着平移,不能塌成光标。
      const nextLines = next.split('\n')
      const shift = (offset: number): number => {
        const { line, col } = lineOfOffset(lines, offset)
        if (line < first) return offset
        if (line > last) return offset + (next.length - markdown.length)
        return offsetOf(nextLines, line, col + (nextLines[line].length - lines[line].length))
      }
      plan = { kind: 'offset', at: shift(range.startOffset), to: shift(range.endOffset) }
    }
  }

  const parked = holdSourceMarks(next)
  writeBack(view, parser, parked.text, plan, parked.held)
  return true
}

type LineEdit = Extract<SourceEdit, { kind: 'heading' | 'list' | 'quote' | 'align' }>

/** 这几种改写只动行首记号，空块也能直接落到「它本该占的那一行」上。 */
function isLineEdit(edit: SourceEdit): edit is LineEdit {
  return edit.kind === 'heading' || edit.kind === 'list' || edit.kind === 'quote' || edit.kind === 'align'
}

/** 只在序列化时用的探针：私有区字符，正常正文里不会出现。 */
const EMPTY_PROBE = 'LIVEEMPTY'

/**
 * 空段落上的列表 / 标题 / 引用 / 对齐。
 *
 * 空段落写回是一条零宽空行（折叠块里的空正文甚至整段都不写出来），空标题是一行
 * `#`；没有文字可以拿去对行，`lineMap` 会把它算到上一条块上。这里先把探针放进空块，
 * 序列化后按探针找到那一行，套源码档同样的改写，再把探针从结果里去掉。
 */
function applyEmptyBlockEdit(
  view: {
    state: EditorState
    dispatch: Function
    focus: () => void
  },
  parser: (markdown: string) => ProseNode,
  serializer: (doc: ProseNode) => string,
  edit: LineEdit,
  from: number
): boolean {
  let probeDoc: ProseNode
  try {
    probeDoc = view.state.tr.insertText(EMPTY_PROBE, from).doc
  } catch {
    return false
  }
  const marked = releaseSourceMarks(serializer(probeDoc), heldOf(probeDoc))
  const lines = marked.split('\n')
  const line = lines.findIndex((text) => text.includes(EMPTY_PROBE))
  if (line < 0) return false
  const target = lines[line] ?? ''
  const head = lines.slice(0, line)
  const tail = lines.slice(line + 1)
  let next: string | null
  switch (edit.kind) {
    case 'heading':
      next = [...head, headingLine(target, edit.level), ...tail].join('\n')
      break
    case 'list':
      // `listLines` 返回整段字符串，不是按行拆好的数组。这里只改这一行，
      // 所以要的是整段结果，而不是它的第一个字符（取 `[0]` 会把 `1. ` 变成 `1`）。
      next = [...head, listLines([target], edit.marker), ...tail].join('\n')
      break
    case 'quote':
      next = [...head, ...quoteLines([target], edit.callout), ...tail].join('\n')
      break
    case 'align':
      next = setBlockAlign(marked, line, line, edit.dir)
      break
  }
  if (next === null || next === marked) return false
  // 探针只是定位用的，不能留在源码里。去掉之后 `- ` / `## ` / `> ` 仍是合法的
  // 空列表项 / 空标题 / 空引用，解析回来有一个能放光标的空块。
  const clean = next.split(EMPTY_PROBE).join('')
  // 对齐会在这行前面插包裹行，块序号后移；按带探针的那一行重新找光标落点。
  const probeCol = Math.max(0, target.indexOf(EMPTY_PROBE))
  const relocated =
    edit.kind === 'align' ? shiftedLinePlan(lines, next.split('\n'), line, line, probeCol, probeCol) : null
  const parked = holdSourceMarks(clean)
  writeBack(view, parser, parked.text, relocated ?? refPlan(view.state.doc, from, from), parked.held)
  return true
}

function rewrite(lines: string[], edit: SourceEdit): string | null {
  switch (edit.kind) {
    case 'wrap':
      return wrapLines(lines, edit.before, edit.after ?? edit.before)
    case 'heading':
      return lines.map((line) => headingLine(line, edit.level)).join('\n')
    case 'list':
      return listLines(lines, edit.marker)
    case 'quote':
      return quoteLines(lines, edit.callout)
    case 'block':
      return edit.text
    case 'align':
      return setBlockAlign(lines.join('\n'), 0, Math.max(0, lines.length - 1), edit.dir)
    default:
      // indent 在调用处按整篇行号处理(见 applySourceEditIn),不走这里。
      return null
  }
}

interface LineRange {
  startLine: number
  endLine: number
  /** 选区两端在源码里的绝对偏移(含行首标记、换行写法)。 */
  startOffset: number
  endOffset: number
}

/** 文档位置换成源码行与偏移。按块的文字对行，对不上就按顺序顶上。 */
function lineRange(doc: ProseNode, lines: string[], from: number, to: number, textEdges = false): LineRange {
  const map = lineMap(doc, lines)
  const start = locate(map, from)
  const end = locate(map, to)
  return {
    startLine: start.line,
    endLine: end.line,
    // 清除格式要落在**文字**的两端：源码里行内还有 `**` 之类的记号时，
    // 起点不能拿行首（那会清到记号本身）。其它改写仍按行首算。
    startOffset: textEdges ? sourceTextOffset(start, lines, from, 'start') : sourceOffsetOf(start, lines, from),
    endOffset: textEdges ? sourceTextOffset(end, lines, to, 'end') : sourceOffsetOf(end, lines, to)
  }
}

export interface MappedLine {
  line: number
  from: number
  to: number
  text: string
}

/**
 * 文档里的文字块按顺序对到正文源码的行。
 *
 * 块手柄要按「鼠标下这一块在源码里从哪一行起」去开源码档的块菜单，
 * 所以把这份映射暴露出去 —— 与底栏改字用的是同一份口径，不会一边对得上一头对不上。
 */
export function sourceLineMap(doc: ProseNode, lines: readonly string[]): MappedLine[] {
  return lineMap(doc, lines)
}

/** 文档位置 → 正文源码行（不含前言）。 */
export function sourceLineAt(doc: ProseNode, lines: readonly string[], pos: number): number {
  return locate(lineMap(doc, lines), pos).line
}

/**
 * 每个文字块开头对到源码的行。
 *
 * 顶层的列表 / 引用里还有一行行的段落,必须逐段对:整块算一个的话,
 * 光标落在第二项里会算成第一项那一行。表格不再往里拆 —— 它的格子在源码里
 * 都挤在几行里,按顺序找会串行。
 */
function lineMap(doc: ProseNode, lines: readonly string[]): MappedLine[] {
  const map: MappedLine[] = []
  let cursor = 0
  const last = Math.max(0, lines.length - 1)
  for (const block of blockRefs(doc)) {
    const text = block.node.textContent
    let at = Math.min(cursor, last)
    if (text !== '') {
      const probe = firstTextOf(block.node)
      const found = probe === '' ? -1 : findLine(lines, cursor, probe)
      if (found !== -1) {
        at = found
      } else {
        // 源码里找不到原样文字(写了一半的记号、空行占位):跳到下一个非空行。
        at = cursor
        while (at < lines.length && lines[at].trim() === '') at += 1
        if (at >= lines.length) at = last
      }
    }
    map.push({ line: at, from: block.pos, to: block.pos + block.node.nodeSize, text })
    // 一个文字块至少吃掉一行;多行(代码块正文)按自己的行数往下走。
    // 源代码块前后还有围栏行,少算的几行交给下一块从前往后找。
    cursor = at + Math.max(1, text.split('\n').length)
  }
  if (map.length === 0) map.push({ line: 0, from: 0, to: doc.content.size, text: '' })
  return map
}

interface BlockRef {
  node: ProseNode
  pos: number
}

/** 按文档顺序收文字块。列表 / 引用拆到每一项,表格默认整块算。
 * `descendTables` 给「按文字位置对光标」用 —— 那时要进到表格格子里。 */
function blockRefs(doc: ProseNode, descendTables = false): BlockRef[] {
  const refs: BlockRef[] = []
  doc.descendants((node, pos) => {
    if (node.type.name === 'table') {
      if (!descendTables) refs.push({ node, pos })
      return descendTables
    }
    if (node.isTextblock) {
      refs.push({ node, pos })
      return false
    }
    if (node.isLeaf && (node.type.name === 'hr' || node.type.name === 'html')) {
      refs.push({ node, pos })
      return false
    }
    return true
  })
  return refs
}

/** 文档位置 → 「第几块 + 块内第几个字」。落在块与块之间时归到下一块开头。 */
function refPos(refs: readonly BlockRef[], pos: number): RefPos {
  for (let i = 0; i < refs.length; i += 1) {
    const ref = refs[i]
    if (pos < ref.pos + ref.node.nodeSize) {
      return { ref: i, offset: Math.max(0, pos - (ref.pos + 1)) }
    }
  }
  const last = Math.max(0, refs.length - 1)
  return { ref: last, offset: refs[last]?.node.content.size ?? 0 }
}

/**
 * 块里的文字不变时,按块序号 + 块内偏移保住选区。
 *
 * 文档末尾的空段落是编辑器补出来的占位,解析新源码时不会有它。
 * 光标 / 选区落在它上面时退回上一块的末尾,否则会收缩到上一块的开头。
 */
function refPlan(doc: ProseNode, from: number, to: number): { kind: 'ref'; from: RefPos; to: RefPos } {
  const refs = blockRefs(doc, true)
  const start = refPos(refs, from)
  let end = refPos(refs, to)
  const tail = refs[end.ref]
  if (
    tail !== undefined &&
    end.ref === refs.length - 1 &&
    end.offset === 0 &&
    tail.node.textContent === '' &&
    end.ref > 0
  ) {
    const prev = refs[end.ref - 1]
    end = { ref: end.ref - 1, offset: prev.node.content.size }
  }
  return { kind: 'ref', from: start, to: end }
}

/** 「第几块 + 块内第几个字」→ 新文档位置。 */
function refPosAt(refs: readonly BlockRef[], place: RefPos): number {
  const ref = refs[Math.min(Math.max(place.ref, 0), Math.max(0, refs.length - 1))]
  if (ref === undefined) return 1
  const max = Math.max(0, ref.node.nodeSize - 2)
  return ref.pos + 1 + Math.min(Math.max(place.offset, 0), max)
}

/**
 * 在新块的文字里找占位词并选中它。
 *
 * 同一个词出现几次时，取原光标位置之后、离得最近的那一处：新插进去的原文
 * 一定在原选区起点之后（高亮 / 上下标还会被占位记号推后几个字），而这段
 * 文字本来的旧位置就在前面，选前面的会把选区落到无关的字上。
 * 后面一处都没有时（理论上不会）再退回最近的一处。
 */
function needleSelection(
  doc: ProseNode,
  place: RefPos,
  needle: string
): { from: number; to: number } | null {
  const refs = blockRefs(doc, true)
  const ref = refs[Math.min(Math.max(place.ref, 0), Math.max(0, refs.length - 1))]
  if (ref === undefined || needle === '') return null
  const segments: { pos: number; text: string }[] = []
  // descendants 给的是相对这个块的位置,换回整篇的绝对位置。
  const base = ref.pos + 1
  ref.node.descendants((node, pos) => {
    if (node.isText && node.text !== undefined) segments.push({ pos: base + pos, text: node.text })
    return undefined
  })
  const joined = segments.map((segment) => segment.text).join('')
  if (joined === '') return null
  const hint = ref.pos + 1 + place.offset
  let after: { from: number; to: number } | null = null
  let near: { from: number; to: number } | null = null
  let index = joined.indexOf(needle)
  while (index !== -1) {
    const from = textPosAt(segments, index)
    const to = textPosAt(segments, index + needle.length)
    if (from !== null && to !== null) {
      if (from >= hint && (after === null || from < after.from)) after = { from, to }
      if (near === null || Math.abs(from - hint) < Math.abs(near.from - hint)) near = { from, to }
    }
    index = joined.indexOf(needle, index + 1)
  }
  return after ?? near
}

/** 拼接后的第几个字 → 文档位置。 */
function textPosAt(segments: readonly { pos: number; text: string }[], offset: number): number | null {
  let seen = 0
  for (const segment of segments) {
    const end = seen + segment.text.length
    if (offset <= end) return segment.pos + (offset - seen)
    seen = end
  }
  return null
}

/** 块里第一段非空文字的第一行,用来在源码里找这个块。占位只留原文,私有区字符去掉。 */
function firstTextOf(node: ProseNode): string {
  let out: string | null = null
  node.descendants((child) => {
    if (out !== null) return false
    if (child.isText && child.text !== undefined) {
      const text = stripMarks(child.text.split('\n')[0])
      if (text !== '') {
        out = text
        return false
      }
    }
    return undefined
  })
  return out ?? ''
}

function findLine(lines: readonly string[], from: number, probe: string): number {
  for (let i = Math.max(0, from); i < lines.length; i += 1) {
    if (lines[i].includes(probe)) return i
  }
  return -1
}

function locate(map: readonly MappedLine[], pos: number): MappedLine {
  return map.find((entry) => pos < entry.to) ?? map[map.length - 1]
}

const SLOT_TEXT_RE = new RegExp(`${SOURCE_MARK}([mbpc])(\\d+)${SOURCE_MARK}([\\s\\S]*?)${SOURCE_MARK}`, 'g')

/**
 * 块内偏移 → 源码的绝对偏移。
 *
 * 块的文字里软换行是 `\n`,源码里对应 `\\\n` / 两空格加换行 / 引用前缀,
 * 不能拿「行号 + 列」硬套。这里先按块文字里的换行找到源码里的那一行,
 * 再把行内已经出现的 `==…==` / `~…~` / `^…^` 占位还原成源码写法,
 * 用「还原出来的前缀」在这一行里定位,列才对得上。
 */
function sourceOffsetOf(entry: MappedLine, lines: readonly string[], pos: number): number {
  const inside = Math.max(0, pos - (entry.from + 1))
  const rows = entry.text.split('\n')
  let row = 0
  let base = 0
  while (row < rows.length - 1 && inside > base + rows[row].length) {
    base += rows[row].length + 1
    row += 1
  }
  const local = Math.max(0, Math.min(inside - base, rows[row].length))
  const line = Math.min(entry.line + row, Math.max(0, lines.length - 1))
  const source = lines[line] ?? ''
  const prefix = sourcePrefixOf(rows[row], local)
  // 前缀为空时不能拿 indexOf('') —— 那会落回行首（列表标记之前）。
  // 用这一行正文的起点（标记 / 缩进之后）当零位。
  const rowText = rows[row] ?? ''
  const rowStart = rowText === '' ? 0 : source.indexOf(rowText)
  let at = prefix === '' ? (rowStart === -1 ? 0 : rowStart) : source.indexOf(prefix)
  if (at === -1) {
    // 还原不出原样(行内还有 `**`、反斜杠转义等):退回只要纯文字。
    // 纯文字也可能被记号隔开(`**第二**行` 里的「第二行」不是连续子串),
    // 按顺序逐字找,落在最后一个字之后 —— 否则光标在段尾也会退回行首,
    // 新块就插到了这一段前面。
    const plain = stripMarks(rows[row].slice(0, local))
    const hit = plain === '' ? null : matchSourcePrefix(source, plain)
    at = hit === null ? rowStart : hit.end
    if (at === -1) at = QUOTE_PREFIX_RE.exec(source)?.[1].length ?? 0
  } else {
    at += prefix.length
  }
  return offsetOf(lines, line, at)
}

/**
 * 选区端点落在源码里的哪一列：把块文字的前缀按顺序对进这一行，
 * 行内记号（`**`、链接地址等不属于正文的字符）自然被跳过。
 *
 * 只给「清除格式」用。别的改写按行首 / 行内偏移算就够了；清格式时
 * 端点必须正落在文字上，否则 `**第一**` 会从开头的 `*` 起算，剥不到记号。
 */
/**
 * 源码占位那一对开关记号里，开记号的起点。
 *
 * `sourceTextOffset` 的起点在块文字开头时会停在第一个字的落点上 —— 第一个字
 * 包在占位里时，这个落点就是开记号本身；其余情况落点刚过开记号。两种都认，
 * 否则块首的 `^上标^` 切换会把位置算到记号前面去，吃掉上一段的换行。
 */
function slotOpenAt(markdown: string, startOffset: number, delim: string): number {
  return markdown.startsWith(delim, startOffset) ? startOffset : startOffset - delim.length
}

function sourceTextOffset(
  entry: MappedLine,
  lines: readonly string[],
  pos: number,
  edge: 'start' | 'end'
): number {
  const inside = Math.max(0, pos - (entry.from + 1))
  const rows = entry.text.split('\n')
  let row = 0
  let base = 0
  while (row < rows.length - 1 && inside > base + rows[row].length) {
    base += rows[row].length + 1
    row += 1
  }
  const rowText = rows[row] ?? ''
  const local = Math.max(0, Math.min(inside - base, rowText.length))
  const line = Math.min(entry.line + row, Math.max(0, lines.length - 1))
  const source = lines[line] ?? ''
  // 起点在块文字开头时取第一个字的落点（记号包着文字时就是记号的开头）；
  // 其余端点取前缀末尾。
  const prefix =
    edge === 'start' && local === 0
      ? rowText === ''
        ? ''
        : sourcePrefixOf(rowText, 1)
      : sourcePrefixOf(rowText, local)
  if (prefix !== '') {
    const match = matchSourcePrefix(source, prefix)
    if (match !== null) {
      if (edge === 'start') {
        if (local === 0) return offsetOf(lines, line, match.start)
        // 前缀的末尾还可能是紧贴选区的闭合记号（`**第一**|段`）或源码占位的
        // 开始记号（`^|上标^`）。从选区的第一个字开始，跳过这段记号，落在
        // 真正的第一个字上。
        const next = rowText[local] ?? ''
        const at = next === '' ? match.end : source.indexOf(next, match.end)
        return offsetOf(lines, line, at === -1 ? match.end : at)
      }
      return offsetOf(lines, line, match.end)
    }
  }
  // 对不上（空块、行内全是不认识的写法）时退回原来的算法。
  return sourceOffsetOf(entry, lines, pos)
}

/** 让 `prefix` 的每个字符按顺序出现在 `source` 里，返回首尾位置；中间的记号被跳过。 */
function matchSourcePrefix(source: string, prefix: string): { start: number; end: number } | null {
  let at = 0
  let start = -1
  for (const ch of prefix) {
    const found = source.indexOf(ch, at)
    if (found === -1) return null
    if (start === -1) start = found
    at = found + ch.length
  }
  return start === -1 ? null : { start, end: at }
}

/** 块文字前 `local` 个字符在源码里长什么样:占位换成原记号,私有区字符去掉。 */
function sourcePrefixOf(text: string, local: number): string {
  let out = ''
  let last = 0
  for (const match of text.matchAll(SLOT_TEXT_RE)) {
    const start = match.index ?? 0
    if (start >= local) break
    out += stripMarks(text.slice(last, start))
    const kind = match[1]
    const raw = match[3] ?? ''
    const mark = kind === 'm' ? '==' : kind === 'b' ? '~' : kind === 'p' ? '^' : ''
    const end = start + match[0].length
    const innerStart = end - raw.length - 1
    if (local <= innerStart) out += mark
    else if (local >= end - 1) out += `${mark}${raw}${mark}`
    else out += mark + raw.slice(0, Math.max(0, local - innerStart))
    last = end
  }
  out += stripMarks(text.slice(last, Math.min(local, text.length)))
  return out
}

function stripMarks(text: string): string {
  return text.split(SOURCE_MARK).join('')
}

/** 选区里的纯文字。套记号只包这段，不把整行都包进去。 */
function selectedText(doc: ProseNode, from: number, to: number): string {
  if (from === to) return ''
  return shownText(doc.textBetween(Math.min(from, to), Math.max(from, to), '\n'))
}

function offsetOf(lines: readonly string[], line: number, col: number): number {
  const index = Math.min(Math.max(line, 0), Math.max(0, lines.length - 1))
  let offset = 0
  for (let i = 0; i < index; i += 1) offset += lines[i].length + 1
  return offset + Math.min(Math.max(col, 0), lines[index]?.length ?? 0)
}

/** 占位自带记号，不需要编辑器另存一张表。 */
function heldOf(_doc: ProseNode): SourceHold[] {
  return []
}

type CaretPlan =
  /** 源码偏移,按行对到块。 */
  | { kind: 'offset'; at: number; to?: number }
  /** 单独成块的插入:按块序号放到块里。 */
  | { kind: 'block'; index: number; where: BlockPlace; ref?: RefPos; type?: string }
  /** 只加行内记号:正文块没变,按「第几块 + 块内第几个字」对回去。 */
  | { kind: 'ref'; from: RefPos; to: RefPos }
  /** 没有选区时插入的占位文字:在新块里找到它并选中。 */
  | { kind: 'needle'; ref: RefPos; text: string }

interface RefPos {
  ref: number
  offset: number
}

function writeBack(
  view: {
    state: EditorState
    dispatch: Function
    focus: () => void
  },
  parser: (markdown: string) => ProseNode,
  markdown: string,
  plan: CaretPlan,
  _held: readonly SourceHold[]
): void {
  const parsed = parser(markdown)
  let tr = view.state.tr.replaceWith(0, view.state.doc.content.size, parsed.content)
  const doc = tr.doc
  let from: number
  let to: number
  if (plan.kind === 'block') {
    const target =
      plan.ref === undefined
        ? placeSelection(doc, plan.index, plan.where)
        : placeAfterInsert(tr, doc, plan.ref, plan.type, plan.where)
    from = target.from
    to = target.to
  } else if (plan.kind === 'ref') {
    const refs = blockRefs(doc, true)
    from = refPosAt(refs, plan.from)
    to = refPosAt(refs, plan.to)
  } else if (plan.kind === 'needle') {
    const hit = needleSelection(doc, plan.ref, plan.text)
    from = hit === null ? refPosAt(blockRefs(doc, true), plan.ref) : hit.from
    to = hit === null ? from : hit.to
  } else {
    const lines = markdown.split('\n')
    from = prosePos(doc, lines, plan.at)
    to = plan.to === undefined ? from : prosePos(doc, lines, plan.to)
  }
  // 落点可能在 placeAfterInsert 里刚补过空段落，按新文档量。
  const liveDoc = tr.doc
  const max = Math.max(1, liveDoc.content.size)
  const start = snapText(liveDoc, Math.min(from, max), 1)
  const end = to === from ? start : snapText(liveDoc, Math.min(Math.max(to, from), max), -1)
  const nextFrom = Math.min(start, end)
  const nextTo = Math.max(start, end)
  tr = tr.setSelection(TextSelection.create(liveDoc, nextFrom, nextTo))
  // 光标没动就不必滚动：对齐换方向时光标留在原处，`scrollIntoView` 还会让
  // ProseMirror 去量一个刚被替换掉的 DOM 节点（jsdom 里直接抛异常）。
  const moved = view.state.selection.from !== nextFrom || view.state.selection.to !== nextTo
  view.dispatch(moved ? tr.scrollIntoView() : tr)
  // 表格在实时档是预览画的只读块,落光标要等在 dispatch 之后:
  // 追加的尾段是插件在这一次 dispatch 里补上的,那时才知道下一段在哪。
  if (plan.kind === 'block' && plan.ref === undefined && plan.where.kind === 'after') {
    const live = view.state
    const target = afterBlockPos(live.doc, plan.index)
    const snapped = snapText(live.doc, target, 1)
    if (snapped !== live.selection.from || !live.selection.empty) {
      view.dispatch(live.tr.setSelection(TextSelection.create(live.doc, snapped)))
    }
  }
  view.focus()
}

/** 插入的块解析后是什么节点。用来在插入点附近认出它，不靠顶层序号。 */
function insertedKindOf(text: string): string | undefined {
  const t = text.trimStart()
  if (t.startsWith('```') || t.startsWith('~~~')) return 'code_block'
  if (t.startsWith('|')) return 'table'
  if (t.trim() === '---') return 'hr'
  return undefined
}

/**
 * 块插入后的光标。`ref` 是插入点所在的块，`type` 是插入的块类型。
 *
 * 折叠块 / 引用 / 列表里插块时，顶层序号会把光标甩出容器。这里在新文档里按
 * 类型在旧块附近认出刚插进来的那一块：
 *   · `child-start` 进块里（代码块）；
 *   · `after` 在块后补一个空段落再落进去 —— 这一段序列化后不占源码，但用户
 *     接着输入的字会落在容器里面、插入的块之后，和源码档的空白行一致。
 */
function placeAfterInsert(
  tr: { insert: (pos: number, content: ProseNode) => unknown },
  doc: ProseNode,
  ref: RefPos,
  type: string | undefined,
  where: BlockPlace
): { from: number; to: number } {
  const refs = blockRefs(doc)
  const base = Math.min(Math.max(ref.ref, 0), Math.max(0, refs.length - 1))
  let found = -1
  if (type !== undefined) {
    // 插入点可能在原块前（行首）或后（行尾），两种都认。
    for (const index of [base, base + 1, base + 2, base - 1]) {
      const candidate = refs[index]
      if (candidate !== undefined && candidate.node.type.name === type) {
        found = index
        break
      }
    }
  }
  if (found < 0) found = Math.min(base + 1, Math.max(0, refs.length - 1))
  const target = refs[found]
  if (target === undefined) return { from: 1, to: 1 }

  if (where.kind === 'child-start') {
    if (target.node.isTextblock) return { from: target.pos + 1, to: target.pos + 1 }
    const inside = firstTextAt(doc, target.pos + 1)
    const at = inside ?? target.pos + 1
    return { from: at, to: at }
  }

  const end = target.pos + target.node.nodeSize
  const $end = doc.resolve(end)
  // 后面本来就有一段正文时直接进去，不再补空段 —— 补了会在中间多出一段。
  const nextChild = $end.parent.childCount > $end.index() ? $end.parent.child($end.index()) : null
  if (nextChild !== null && nextChild.isTextblock) {
    return { from: end + 1, to: end + 1 }
  }
  const paragraph = doc.type.schema.nodes.paragraph
  if (paragraph !== undefined) {
    if ($end.parent.canReplace($end.index(), $end.index(), Fragment.from(paragraph.create()))) {
      tr.insert(end, paragraph.create())
      return { from: end + 1, to: end + 1 }
    }
  }
  const forward = firstTextAt(doc, end)
  const backward = lastTextBefore(doc, end)
  const at = forward ?? backward ?? Math.max(1, doc.content.size - 1)
  return { from: at, to: at }
}

/** 块之后能放光标的位置。后面没有可写的段落时退到前面一段末尾。 */
function afterBlockPos(doc: ProseNode, index: number): number {
  const count = doc.childCount
  if (count === 0) return 1
  const n = Math.min(Math.max(index, 0), count - 1)
  let start = 0
  for (let i = 0; i < n; i += 1) start += doc.child(i).nodeSize
  let end = start + doc.child(n).nodeSize
  const next = n + 1
  if (next < count) {
    const child = doc.child(next)
    if (child.isTextblock) return childStart(doc, next) + 1
  }
  const forward = firstTextAt(doc, end)
  if (forward !== null) return forward
  const backward = lastTextBefore(doc, start)
  return backward ?? Math.max(1, doc.content.size - 1)
}

function childStart(doc: ProseNode, index: number): number {
  let start = 0
  for (let i = 0; i < index; i += 1) start += doc.child(i).nodeSize
  return start
}

function firstTextAt(doc: ProseNode, from: number): number | null {
  let found: number | null = null
  doc.descendants((node, pos) => {
    if (found !== null) return false
    if (pos < from) return undefined
    if (node.isText && node.text !== undefined) {
      found = pos
      return false
    }
    return undefined
  })
  return found
}

function lastTextBefore(doc: ProseNode, before: number): number | null {
  let found: number | null = null
  doc.descendants((node, pos) => {
    if (!node.isText || node.text === undefined) return undefined
    if (pos < before) found = pos + node.text.length
    return undefined
  })
  return found
}

/** 块与块之间没有文字,光标必须落到前后最近的一段正文里。 */
function snapText(doc: ProseNode, pos: number, dir: 1 | -1): number {
  const at = Math.min(Math.max(pos, 0), doc.content.size)
  if (doc.resolve(at).parent.inlineContent) return at
  const found = Selection.findFrom(doc.resolve(at), dir) ?? Selection.findFrom(doc.resolve(at), dir === 1 ? -1 : 1)
  return found === null ? Math.max(1, doc.content.size - 1) : found.from
}

/** 新文档里第 index 块的位置。块没解析出来时退到文末。 */
function placeSelection(doc: ProseNode, index: number, where: BlockPlace): { from: number; to: number } {
  const count = doc.childCount
  const n = Math.min(Math.max(index, 0), count - 1)
  if (count === 0) return { from: 1, to: 1 }
  let start = 0
  for (let i = 0; i < n; i += 1) start += doc.child(i).nodeSize
  const node = doc.child(n)
  if (where.kind === 'after') {
    const at = Math.min(start + node.nodeSize, Math.max(1, doc.content.size))
    return { from: at, to: at }
  }
  return { from: start + 1, to: start + 1 }
}

/** 源码偏移换成新文档里能放下光标的位置。
 * 先按行对到对应的块,再算块里第几个字 —— 不能拿整篇的纯文字长度去对,
 * 源码里的 `#`、`**`、空行都不算文字,越往后差得越多。 */
function prosePos(doc: ProseNode, lines: string[], offset: number): number {
  const map = lineMap(doc, lines)
  const { line, col } = lineOfOffset(lines, offset)
  const exact = map.find((entry) => entry.line === line)
  const entry = exact ?? map.find((item) => item.line > line) ?? map[map.length - 1]
  if (entry === undefined) return Math.max(1, doc.content.size - 1)
  const inside = exact === undefined ? 0 : insideOf(entry, lines, line, col)
  const max = Math.max(0, entry.to - entry.from - 2)
  return entry.from + 1 + Math.min(Math.max(inside, 0), max)
}

function lineOfOffset(lines: readonly string[], offset: number): { line: number; col: number } {
  let rest = Math.max(0, Math.trunc(offset))
  for (let i = 0; i < lines.length; i += 1) {
    if (rest <= lines[i].length) return { line: i, col: rest }
    rest -= lines[i].length + 1
  }
  const last = Math.max(0, lines.length - 1)
  return { line: last, col: lines[last]?.length ?? 0 }
}

/**
 * 对齐会在选中块**前面**插包裹行，块序号整体后移，`refPlan` 按旧序号对会落到
 * 包裹行（甚至 HTML 行内节点）上。这里按行文本重新找一遍：选中的原文逐字没动，
 * 在改动后的行里找与原来位置最近的那一处，再换算成源码偏移。
 */
function shiftedLinePlan(
  before: readonly string[],
  after: readonly string[],
  first: number,
  last: number,
  startCol: number,
  endCol: number
): CaretPlan | null {
  const needle = before.slice(first, last + 1)
  if (needle.length === 0) return null
  let found = -1
  let distance = Number.POSITIVE_INFINITY
  for (let i = 0; i + needle.length <= after.length; i += 1) {
    let hit = true
    for (let k = 0; k < needle.length; k += 1) {
      if (after[i + k] !== needle[k]) {
        hit = false
        break
      }
    }
    if (!hit) continue
    const gap = Math.abs(i - first)
    if (gap < distance) {
      distance = gap
      found = i
    }
  }
  if (found < 0) return null
  const newLast = found + (last - first)
  return {
    kind: 'offset',
    at: offsetOf(after, found, startCol),
    to: offsetOf(after, newLast, endCol)
  }
}

/** 块内第几个字。行首的标记(`# `、`- `、`**`)不算。 */
function insideOf(entry: MappedLine, lines: readonly string[], line: number, col: number): number {
  const rows = entry.text.split('\n')
  const delta = Math.max(0, line - entry.line)
  let base = 0
  for (let i = 0; i < Math.min(delta, rows.length - 1); i += 1) base += rows[i].length + 1
  if (delta === 0) {
    const row = lines[entry.line] ?? ''
    const prefix = entry.text === '' ? 0 : Math.max(0, row.indexOf(entry.text))
    return col - prefix
  }
  return base + col
}

/** 提示块标题行：任意层引用前缀后面紧跟 `[!TYPE]`。 */
const CALLOUT_HEAD_LINE_RE = /^(?:\s*>\s*)+\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/i

function isCalloutHeadLine(line: string): boolean {
  return CALLOUT_HEAD_LINE_RE.test(line)
}

function headingLine(text: string, level: HeadingLevel): string {
  // 引用里的标题要写成 `> ## 文字`：`##` 在 `>` 后面，不然整行变成引用外的标题，
  // 引用前缀反被当成标题文字。折叠块正文没有前缀，走的还是下面同一条。
  const quote = QUOTE_PREFIX_RE.exec(text)?.[1] ?? ''
  const body = text.slice(quote.length)
  const match = HEADING_LINE_RE.exec(body)
  const indent = match?.[1] ?? ''
  const content = match === null ? body : body.slice(match[0].length)
  return `${quote}${indent}${'#'.repeat(level)} ${content}`
}

/** 和源码档 setListStyle 同一条规则：全是这种就取消，否则统一换成这种。空行不动。 */
function listLines(lines: string[], marker: ListMarker): string {
  const targets = lines.map((text, index) => ({ text, index })).filter((line) => line.text.trim() !== '')
  if (targets.length === 0) return lines.join('\n')
  const toggleOff = targets.every((line) => listMarkerOf(line.text) === marker)
  const copy = lines.slice()
  for (const line of targets) {
    const syntax = parseListLine(line.text)
    if (syntax === null) {
      // 普通段落（也可能在引用里）：引用前缀留在最前面，列表记号插在它后面，
      // `> 文字` 才会变成 `> - 文字` 而不是 `- > 文字`。
      const quote = QUOTE_PREFIX_RE.exec(line.text)?.[1] ?? ''
      const body = line.text.slice(quote.length)
      const indent = /^[ \t]*/.exec(body)?.[0] ?? ''
      const content = body.slice(indent.length)
      copy[line.index] = toggleOff ? line.text : `${quote}${indent}${marker}${content}`
      continue
    }
    const head = `${syntax.quote}${syntax.indent}`
    const content = line.text.slice(syntax.contentStart)
    copy[line.index] = toggleOff ? `${head}${content}` : `${head}${marker}${content}`
  }
  return copy.join('\n')
}

/** 普通引用切换 `> `。提示块只加不取消，标记独占一行，原文下移。 */
function quoteLines(lines: string[], kind: CalloutKind | null): string {
  if (kind === null) {
    return lines.map((line) => (line.startsWith('> ') ? line.slice(2) : `> ${line}`)).join('\n')
  }
  const quoted = lines.map((line) => (line.startsWith('> ') ? line : `> ${line}`))
  const tag = `> [!${kind.toUpperCase()}]`
  const first = quoted[0] ?? '> '
  const match = /^(\s*)>\s?(.*)$/.exec(first)
  if (match === null) return [tag, ...quoted].join('\n')
  const indent = match[1]
  const callout = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i.exec(match[2])
  const rest = callout !== null ? callout[2] : match[2]
  const head = `${indent}${tag}`
  if (callout !== null) {
    quoted[0] = rest === '' ? head : `${head} ${rest}`
    return quoted.join('\n')
  }
  if (rest.trim() === '') {
    quoted[0] = head
    return quoted.join('\n')
  }
  return [`${head}`, `${indent}> ${rest}`, ...quoted.slice(1)].join('\n')
}

function wrapLines(lines: string[], before: string, after: string): string {
  if (lines.length <= 1) return planWrap(lines[0] ?? '', 0, before, after).insert
  const copy = lines.slice()
  copy[0] = before + copy[0]
  copy[copy.length - 1] = copy[copy.length - 1] + after
  return copy.join('\n')
}

/** 往引用里插块：每一行都挂上引用前缀，空行写成只有 `>` 的行。 */
function quoteBlockText(text: string, quote: string): string {
  const bare = quote.trimEnd()
  return text
    .split('\n')
    .map((line) => (line.trim() === '' ? bare : `${quote}${line}`))
    .join('\n')
}

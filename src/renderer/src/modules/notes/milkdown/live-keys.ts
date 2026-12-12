// 实时档里和列表打交道的几个按键。
//
// 列表的 Tab / Shift+Tab 必须走源码档的缩进(缩进 2 空格、换标记),
// 不能落成编辑器自己的 sink/lift —— 那会插字面制表符,源码里还多出 `&#x20;`。
//
// 列表项开头的 Backspace / Delete 也不能全交给 ProseMirror 默认键位:
// 默认的 joinBackward 会把引用下面的列表整段并进引用里,或者把两个列表项
// 变成一个「项里两段」的松散列表。这里按常见编辑器的直觉处理:
//   - 空项:整项删掉;列表只剩这一项时换成空段落。
//   - 第一项开头(顶格):拆出列表(去掉列表符号);嵌套里的第一项则是减一级。
//   - 后面的项开头:和上一项的文字接起来。
//   - 删除键在项尾:和后一项的文字接起来。
//   - 空项上回车:退出列表,在当前位置留一个普通段落。
//
// 键盘表按优先级 100 排在预设前面(预设默认 50);条件不满足时返回 false,
// 让后面的默认键位接着处理。

import { parserCtx, serializerCtx, editorViewCtx } from '@milkdown/kit/core'
import type { Ctx } from '@milkdown/kit/ctx'
import type { Command, EditorState, Transaction } from '@milkdown/prose/state'
import { Selection, TextSelection } from '@milkdown/prose/state'
import { Fragment, type ResolvedPos } from '@milkdown/prose/model'
import type { Node as ProseNode } from '@milkdown/prose/model'
import { liftListItem, splitListItem } from '@milkdown/kit/prose/schema-list'
import { joinBackward, joinForward, lift, splitBlock } from '@milkdown/kit/prose/commands'
import { $shortcut } from '@milkdown/kit/utils'
import { SOURCE_MARK } from './source-marks'
import { docPosIn, slotCrossesGap, textMapOf, textSlotsOf } from './source-slots'
import { DETAILS_BLOCK } from './live-details'
import { applySourceEditIn } from './source-edit'

/**
 * 高亮 / 上下标在文档里是一段带私有区记号的普通文字：
 * `记号 类型 序号 记号 原文 记号`。装饰把记号藏起来，但回车、退格这些
 * 结构操作仍会碰到它们。劈开或删掉记号，写回时就只剩乱码。
 */
interface SlotSpan {
  /** 占位种类：高亮 / 下标 / 上标 / 提示块。提示块的记号是整张卡片的锚，不能按字删。 */
  kind: 'm' | 'b' | 'p' | 'c'
  /** 开口记号前。 */
  from: number
  /** 原文第一个字前。 */
  innerFrom: number
  /** 原文最后一个字后（闭合记号前）。 */
  innerTo: number
  /** 闭合记号后。 */
  to: number
}

/** 光标所在文字块里的所有占位区间（文档位置）。 */
function slotsInBlock(state: EditorState, pos: number): SlotSpan[] {
  const $pos = state.doc.resolve(pos)
  if (!$pos.parent.isTextblock) return []
  const map = textMapOf($pos.parent, $pos.start())
  const out: SlotSpan[] = []
  for (const slot of textSlotsOf(map.text)) {
    if (slotCrossesGap(map, slot)) continue
    out.push({
      kind: slot.kind,
      from: docPosIn(map, slot.from, 'start'),
      innerFrom: docPosIn(map, slot.innerFrom, 'start'),
      innerTo: docPosIn(map, slot.innerTo, 'end'),
      to: docPosIn(map, slot.to, 'end')
    })
  }
  return out
}

/** 光标在占位里时，换到占位旁边的安全位置。 */
function outsideSlot(state: EditorState, pos: number): number {
  const slot = slotsInBlock(state, pos).find((entry) => pos > entry.from && pos < entry.to)
  if (slot === undefined) return pos
  // 在开口记号里：退到记号前；在原文里：退到闭合记号后。
  return pos <= slot.innerFrom ? slot.from : slot.to
}

/**
 * 退格原本要删的那个字落在记号的哪一侧：
 * `open` 开口记号、`close` 闭合记号、`none` 普通文字。
 */
function markerBefore(state: EditorState, pos: number): { slot: SlotSpan; side: 'open' | 'close' } | null {
  if (pos <= 0) return null
  const deleted = pos - 1
  for (const slot of slotsInBlock(state, pos)) {
    if (deleted >= slot.from && deleted < slot.innerFrom) return { slot, side: 'open' }
    if (deleted === slot.to - 1) return { slot, side: 'close' }
  }
  return null
}

/** 删除键原本要删的那个字落在记号的哪一侧。 */
function markerAfter(state: EditorState, pos: number): { slot: SlotSpan; side: 'open' | 'close' } | null {
  for (const slot of slotsInBlock(state, pos)) {
    if (pos >= slot.from && pos < slot.innerFrom) return { slot, side: 'open' }
    if (pos === slot.to - 1) return { slot, side: 'close' }
  }
  return null
}

/**
 * 退格 / 删除的目标。`null` 表示与记号无关，交给默认键位；`'noop'` 表示
 * 吃下这个键但什么也不做；`join` 表示把光标挪到块边界后按默认行为合并块。
 */
type MarkTarget =
  | { kind: 'delete'; from: number; to: number }
  | { kind: 'join'; at: number }
  | 'noop'
  | null

function backspaceTarget(state: EditorState): MarkTarget {
  if (!state.selection.empty) return null
  let deleted = state.selection.from - 1
  let redirected = false
  for (let guard = 0; guard < 8; guard += 1) {
    if (deleted < 0) return redirected ? 'noop' : null
    const hit = markerBefore(state, deleted + 1)
    if (hit === null) {
      if (!redirected) return null
      const blockStart = state.doc.resolve(Math.min(deleted + 1, state.doc.content.size)).start()
      if (deleted < blockStart) return 'noop'
      return { kind: 'delete', from: deleted, to: deleted + 1 }
    }
    redirected = true
    if (hit.side === 'close') {
      // 提示块的闭合记号是占位的一部分，删掉它整张卡片就散了；这里吃下退格。
      if (hit.slot.kind === 'c') return 'noop'
      // 光标在闭合记号后面：删原文最后一个字；原文为空就整段记号一起删掉。
      if (hit.slot.innerTo > hit.slot.innerFrom) {
        return { kind: 'delete', from: hit.slot.innerTo - 1, to: hit.slot.innerTo }
      }
      return { kind: 'delete', from: hit.slot.from, to: hit.slot.to }
    }
    // 光标在开口记号里：改为删开口记号前面那个可见的字。
    const blockStart = state.doc.resolve(hit.slot.from).start()
    if (hit.slot.from <= blockStart) {
      // 记号就在行首：按默认退格合并上一块，但别碰记号。
      return { kind: 'join', at: hit.slot.from }
    }
    deleted = hit.slot.from - 1
  }
  return 'noop'
}

/** 删除键的目标。口径与退格对称。 */
function deleteTarget(state: EditorState): MarkTarget {
  if (!state.selection.empty) return null
  let deleted = state.selection.from
  let redirected = false
  for (let guard = 0; guard < 8; guard += 1) {
    if (deleted >= state.doc.content.size) return 'noop'
    const hit = markerAfter(state, deleted)
    if (hit === null) {
      if (!redirected) return null
      const $deleted = state.doc.resolve(deleted)
      if (!$deleted.parent.isTextblock || deleted >= $deleted.end()) return 'noop'
      return { kind: 'delete', from: deleted, to: deleted + 1 }
    }
    redirected = true
    if (hit.side === 'open') {
      // 提示块开口记号同理：删掉 `[` 或 `!` 会把卡片打散。
      if (hit.slot.kind === 'c') return 'noop'
      // 光标在开口记号前 / 里：删原文第一个字；原文为空就整段记号一起删掉。
      if (hit.slot.innerTo > hit.slot.innerFrom) {
        return { kind: 'delete', from: hit.slot.innerFrom, to: hit.slot.innerFrom + 1 }
      }
      return { kind: 'delete', from: hit.slot.from, to: hit.slot.to }
    }
    // 光标在闭合记号前：跳过记号，删它后面的字；后面没有字就合并下一块。
    const after = hit.slot.to
    const $after = state.doc.resolve(after)
    if (!$after.parent.isTextblock || after >= $after.end()) {
      return { kind: 'join', at: after }
    }
    deleted = after
  }
  return 'noop'
}

/** 光标所在的列表项(最近一层)。 */
function listItemAround($pos: ResolvedPos): number {
  let depth = $pos.depth
  while (depth > 0 && $pos.node(depth).type.name !== 'list_item') depth -= 1
  return depth > 0 && $pos.node(depth).type.name === 'list_item' ? depth : -1
}

function inList(state: EditorState): boolean {
  return listItemAround(state.selection.$from) > 0 || listItemAround(state.selection.$to) > 0
}

/** 光标所在的文字块在引用 / 提示块的正文里。代码块和表格单元格不算。 */
function proseInQuote(state: EditorState): boolean {
  const $from = state.selection.$from
  if (!$from.parent.isTextblock || $from.parent.type.spec.code === true) return false
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const name = $from.node(depth).type.name
    if (name === 'table_cell' || name === 'table_header') return false
    if (name === 'blockquote') return true
  }
  return false
}

/** 列表的 Tab / Shift+Tab:整段选区按源码档增减一级缩进。 */
function indentCommand(ctx: Ctx, dir: 'in' | 'out'): Command {
  return (state, _dispatch, _view) => {
    // 列表里的行,以及引用 / 提示块里的正文,都按源码档缩进。后者让空列表项
    // 后面的段落能缩进到这一项下面;不接管的话,Crepe 的缩进插件会在正文里
    // 塞四个空格,写回源码时变成 `&#x20;` 这类看不见的字符,段落结构也会被
    // 带偏。代码块(Tab 就是空格)和表格(跳到下一格)仍交给默认键位。
    if (!inList(state) && !proseInQuote(state)) return false
    const view = ctx.get(editorViewCtx)
    // 即使在列表里缩不动(第一项顶格),也把这个键吃掉 ——
    // 不能让编辑器再落一次默认的 sink/lift。
    applySourceEditIn(view, ctx.get(parserCtx), ctx.get(serializerCtx), { kind: 'indent', dir })
    return true
  }
}

interface ItemHit {
  list: ProseNode
  listPos: number
  itemNode: ProseNode
  itemPos: number
  itemIndex: number
}

/**
 * 光标在列表项第一个文字块的开头时返回这一项。
 * `atEnd` 改成要求光标在这一项最后一个文字块的末尾。
 */
function itemHit(state: EditorState, atEnd: boolean): ItemHit | null {
  const { empty, $from } = state.selection
  if (!empty || !$from.parent.isTextblock) return null
  const offset = atEnd ? $from.parent.content.size : 0
  if ($from.parentOffset !== offset) return null
  const itemDepth = listItemAround($from)
  if (itemDepth < 1) return null
  const itemNode = $from.node(itemDepth)
  const blockIndex = $from.index(itemDepth)
  // 项里的第二段不算「项的开头 / 结尾」,交给默认键位合并段落。
  if (atEnd ? blockIndex !== itemNode.childCount - 1 : blockIndex !== 0) return null
  const listDepth = itemDepth - 1
  const list = $from.node(listDepth)
  if (list.type.name !== 'bullet_list' && list.type.name !== 'ordered_list') return null
  const itemIndex = $from.index(listDepth)
  return {
    list,
    listPos: $from.before(listDepth),
    itemNode,
    itemPos: $from.before(itemDepth),
    itemIndex
  }
}

function itemStartHit(state: EditorState): ItemHit | null {
  return itemHit(state, false)
}

function itemEndHit(state: EditorState): ItemHit | null {
  return itemHit(state, true)
}

function isEmptyItem(hit: ItemHit): boolean {
  return hit.itemNode.textContent.trim() === ''
}

/** 项里从第 from 个块起的其余内容。 */
function tailOf(node: ProseNode, from: number): Fragment {
  const children: ProseNode[] = []
  for (let i = from; i < node.childCount; i += 1) children.push(node.child(i))
  return Fragment.fromArray(children)
}

/** 把一项从列表里拆出来。还有别的项时,列表本身留着。 */
function liftItem(state: EditorState, dispatch: (tr: Transaction) => void): boolean {
  const item = state.schema.nodes.list_item
  if (item === undefined) return false
  return liftListItem(item)(state, dispatch)
}

/** 空项:删掉这一项;列表只剩它时用空段落替掉整个列表。 */
function dropItem(state: EditorState, dispatch: (tr: Transaction) => void, hit: ItemHit): boolean {
  if (hit.list.childCount <= 1) {
    const paragraph = state.schema.nodes.paragraph?.createAndFill()
    if (paragraph === undefined || paragraph === null) return false
    let tr = state.tr.replaceWith(hit.listPos, hit.listPos + hit.list.nodeSize, paragraph)
    tr = tr.setSelection(TextSelection.create(tr.doc, hit.listPos + 1))
    dispatch(tr.scrollIntoView())
    return true
  }
  let tr = state.tr.delete(hit.itemPos, hit.itemPos + hit.itemNode.nodeSize)
  const deletingLast = hit.itemIndex === hit.list.childCount - 1
  // 删的是最后一项:光标退到上一项末尾;否则落到下一项第一个字前面。
  const target = deletingLast ? hit.itemPos - 1 : hit.itemPos + 2
  const at = snapText(tr.doc, target, deletingLast ? -1 : 1)
  tr = tr.setSelection(TextSelection.create(tr.doc, at))
  dispatch(tr.scrollIntoView())
  return true
}

/**
 * 把这一项的文字接到上一项末尾。
 * 两项都只剩一个文字块时最干净;后面的块(嵌套列表等)原样挪到上一项里。
 */
function mergeWithPrevious(
  state: EditorState,
  dispatch: (tr: Transaction) => void,
  hit: ItemHit
): boolean {
  const prev = hit.list.child(hit.itemIndex - 1)
  const curr = hit.itemNode
  const currFirst = curr.firstChild
  const prevLast = prev.lastChild
  if (currFirst === null || !currFirst.isTextblock || prevLast === null || !prevLast.isTextblock) {
    return false
  }
  const prevPos = hit.itemPos - prev.nodeSize
  const lastStart = prevPos + 1 + prev.content.size - prevLast.nodeSize
  const joined = prevLast.copy(prevLast.content.append(currFirst.content))
  let tr = state.tr.replaceWith(lastStart, lastStart + prevLast.nodeSize, joined)
  const joinAt = lastStart + 1 + prevLast.content.size
  if (curr.childCount > 1) {
    tr = tr.insert(lastStart + joined.nodeSize, tailOf(curr, 1))
  }
  const itemPos = tr.mapping.map(hit.itemPos)
  tr = tr.delete(itemPos, itemPos + curr.nodeSize)
  tr = tr.setSelection(TextSelection.create(tr.doc, snapText(tr.doc, joinAt, -1)))
  dispatch(tr.scrollIntoView())
  return true
}

/** 把下一项的文字接到这一项末尾。 */
function mergeWithNext(
  state: EditorState,
  dispatch: (tr: Transaction) => void,
  hit: ItemHit
): boolean {
  const next = hit.list.child(hit.itemIndex + 1)
  const curr = hit.itemNode
  const currLast = curr.lastChild
  const nextFirst = next.firstChild
  if (currLast === null || !currLast.isTextblock || nextFirst === null || !nextFirst.isTextblock) {
    return false
  }
  const lastStart = hit.itemPos + 1 + curr.content.size - currLast.nodeSize
  const joined = currLast.copy(currLast.content.append(nextFirst.content))
  let tr = state.tr.replaceWith(lastStart, lastStart + currLast.nodeSize, joined)
  const joinAt = lastStart + 1 + currLast.content.size
  if (next.childCount > 1) {
    tr = tr.insert(lastStart + joined.nodeSize, tailOf(next, 1))
  }
  const nextPos = tr.mapping.map(hit.itemPos + curr.nodeSize)
  tr = tr.delete(nextPos, nextPos + next.nodeSize)
  tr = tr.setSelection(TextSelection.create(tr.doc, snapText(tr.doc, joinAt, -1)))
  dispatch(tr.scrollIntoView())
  return true
}

/**
 * 最后一项末尾 Delete:下一块是同层的普通段落时,把段落的字接到这一项里。
 * 默认的 joinForward 会把段落变成一个新的列表项 —— 用户的直觉是两行并成一行。
 */
function mergeFollowingParagraph(
  state: EditorState,
  dispatch: (tr: Transaction) => void,
  hit: ItemHit
): boolean {
  const afterList = hit.listPos + hit.list.nodeSize
  const $after = state.doc.resolve(afterList)
  const node = $after.nodeAfter
  if (node === null || !node.isTextblock) return false
  // 只在同一个容器里接:引用里的列表后面还有引用里的段落,不能跨出引用。
  if ($after.parent !== state.doc.resolve(hit.listPos).parent) return false
  const curr = hit.itemNode
  const currLast = curr.lastChild
  if (currLast === null || !currLast.isTextblock) return false
  const lastStart = hit.itemPos + 1 + curr.content.size - currLast.nodeSize
  const joined = currLast.copy(currLast.content.append(node.content))
  let tr = state.tr.replaceWith(lastStart, lastStart + currLast.nodeSize, joined)
  const joinAt = lastStart + 1 + currLast.content.size
  const paraPos = tr.mapping.map(afterList)
  tr = tr.delete(paraPos, paraPos + node.nodeSize)
  tr = tr.setSelection(TextSelection.create(tr.doc, snapText(tr.doc, joinAt, -1)))
  dispatch(tr.scrollIntoView())
  return true
}

/**
 * 任务项回车:新起的一项默认未勾选。
 * splitListItem 会把原项的 checked 一起复制过去,勾着的一项回车接着
 * 写出来的新任务不该也是勾上的。
 */
function splitTaskItem(state: EditorState, dispatch: (tr: Transaction) => void): boolean {
  const itemType = state.schema.nodes.list_item
  if (itemType === undefined) return false
  return splitListItem(itemType)(state, (tr) => {
    const $from = tr.selection.$from
    const depth = listItemAround($from)
    if (depth > 0) {
      tr.setNodeMarkup($from.before(depth), undefined, { ...$from.node(depth).attrs, checked: false })
    }
    dispatch(tr)
  })
}

/** Backspace:列表项开头。空的删项,第一项拆出列表,后面的项与上一项接字。 */
function backspaceCommand(): Command {
  return (state, dispatch) => {
    // 高亮 / 上下标的记号在文档里是藏起来的普通文字,退格不能悄悄删掉它们。
    const markTarget = backspaceTarget(state)
    if (markTarget !== null) {
      if (dispatch === undefined) return true
      if (markTarget === 'noop') return true
      if (markTarget.kind === 'delete') {
        dispatch(state.tr.delete(markTarget.from, markTarget.to).scrollIntoView())
      } else {
        const moved = state.apply(
          state.tr.setSelection(TextSelection.create(state.doc, markTarget.at))
        )
        joinBackward(moved, dispatch)
      }
      return true
    }
    const hit = itemStartHit(state)
    if (hit === null) return false
    if (dispatch === undefined) return true
    if (isEmptyItem(hit)) return dropItem(state, dispatch, hit)
    if (hit.itemIndex === 0) {
      // 顶格第一项:去掉列表符号;嵌套第一项:减一级。
      if (liftItem(state, dispatch)) return true
      return true
    }
    if (mergeWithPrevious(state, dispatch, hit)) return true
    // 上一项以嵌套列表结尾时不硬接,至少别让默认的 joinBackward 拆坏结构。
    if (liftItem(state, dispatch)) return true
    return true
  }
}

/** Delete:列表项开头删一个字;项尾与下一项接字。 */
function forwardDeleteCommand(): Command {
  return (state, dispatch) => {
    const markTarget = deleteTarget(state)
    if (markTarget !== null) {
      if (dispatch === undefined) return true
      if (markTarget === 'noop') return true
      if (markTarget.kind === 'delete') {
        dispatch(state.tr.delete(markTarget.from, markTarget.to).scrollIntoView())
      } else {
        const moved = state.apply(
          state.tr.setSelection(TextSelection.create(state.doc, markTarget.at))
        )
        joinForward(moved, dispatch)
      }
      return true
    }
    const start = itemStartHit(state)
    if (start !== null) {
      if (dispatch === undefined) return true
      if (isEmptyItem(start)) return dropItem(state, dispatch, start)
      const end = state.selection.$from.end()
      if (state.selection.from >= end) return true
      // 默认键位在项首会 joinBackward(合并到上一块 / 上一项),
      // 这里只删掉光标后的一个字。
      dispatch(state.tr.delete(state.selection.from, state.selection.from + 1).scrollIntoView())
      return true
    }
    const end = itemEndHit(state)
    if (end === null) return false
    if (dispatch === undefined) return true
    if (isEmptyItem(end)) return dropItem(state, dispatch, end)
    if (end.itemIndex < end.list.childCount - 1 && mergeWithNext(state, dispatch, end)) return true
    if (end.itemIndex === end.list.childCount - 1 && mergeFollowingParagraph(state, dispatch, end)) {
      return true
    }
    return false
  }
}

/**
 * Shift+Enter 永远是一个软换行。
 *
 * 预设的实现有个特例:段尾已经有一个软换行时,再按一次会把那个换行换成
 * 新段落。连按两次 Shift+Enter 应该得到两个换行,而不是悄悄换了段落语义。
 */
function hardbreakCommand(): Command {
  return (state, dispatch) => {
    if (!(state.selection instanceof TextSelection) || !state.selection.empty) return false
    const hardbreak = state.schema.nodes.hardbreak
    if (hardbreak === undefined) return false
    if (dispatch === undefined) return true
    // 光标在占位里时先跳出来,否则软换行会把高亮 / 上下标的记号劈成两半。
    const at = outsideSlot(state, state.selection.from)
    const tr = state.tr.replaceWith(at, at, hardbreak.create())
    tr.setSelection(TextSelection.create(tr.doc, at + 1))
    dispatch(tr.scrollIntoView())
    return true
  }
}

/**
 * 空项上回车:退出列表,留一个普通段落。任务项回车:新项默认未勾选。
 * 其它情况交给默认的分项。
 */
function enterCore(state: EditorState, dispatch?: (tr: Transaction) => void): boolean {
  if (!(state.selection instanceof TextSelection) || !state.selection.empty) return false
  const $from = state.selection.$from
  if (!$from.parent.isTextblock) return false
  const itemDepth = listItemAround($from)
  if (itemDepth < 1) return false
  const item = $from.node(itemDepth)
  // 空项(不论有没有勾选框)回车先退出列表。
  if (item.textContent.trim() === '') {
    const hit = itemStartHit(state)
    if (hit === null) return false
    if (dispatch === undefined) return true
    if (liftItem(state, dispatch)) return true
    return dropItem(state, dispatch, hit)
  }
  // 任务项:默认分项会连 checked 一起复制,这里把新项改回未勾选。
  if (item.attrs.checked == null) return false
  if (dispatch === undefined) return true
  return splitTaskItem(state, dispatch)
}

/**
 * 回车先把光标从高亮 / 上下标的占位里挪出来。
 * 否则在原文和闭合记号之间分块,记号会被劈成两段,写回就是乱码。
 */
/**
 * 选区碰到高亮 / 上下标的占位时，返回连同记号一起删掉的范围。
 * 只处理同一个文字块里的选区；跨块交给默认键位。
 */
function selectedSlotRange(state: EditorState): { from: number; to: number } | null {
  if (!(state.selection instanceof TextSelection)) return null
  const { from, to, $from, $to } = state.selection
  if (from === to || $from.parent !== $to.parent || !$from.parent.isTextblock) return null
  let start = from
  let end = to
  let hit = false
  for (const slot of slotsInBlock(state, from)) {
    if (slot.from < to && slot.to > from) {
      hit = true
      start = Math.min(start, slot.from)
      end = Math.max(end, slot.to)
    }
  }
  return hit ? { from: start, to: end } : null
}

function enterCommand(): Command {
  return (state, dispatch, view) => {
    if (!(state.selection instanceof TextSelection)) return false
    if (!state.selection.empty) {
      // 选区里有记号：回车就是「删掉选中的内容再分段」，记号要一起删，
      // 不能只删中间的字、把两半记号留在两段里。
      const range = selectedSlotRange(state)
      if (range === null) return false
      if (dispatch === undefined) return true
      const tr = state.tr.delete(range.from, range.to)
      const moved = state.apply(tr)
      if (view !== undefined) view.dispatch(tr)
      return splitAsEnter(moved, dispatch)
    }
    const at = state.selection.from
    const safe = outsideSlot(state, at)
    if (safe === at) {
      // 折叠块正文 / 提示块里的回车自己分块。默认回车链里 `liftEmptyBlock`
      // 排在 `splitBlock` 前面，空段落会被先抬到块外面：连按两次就像出了
      // 折叠块、又冒出新块。用户要的是块里的空行，所以这里跳过默认链。
      // 提示块（带 `[!TYPE]` 标题的引用）和普通引用不同：普通引用空行回车
      // 是要离开引用，提示块里则要继续留在卡片内。
      if (caretInDetailsBody(state)) return splitAsEnter(state, dispatch)
      if (caretInCallout(state)) return splitAsEnter(state, dispatch)
      const handled = enterCore(state, dispatch)
      if (handled) return true
      // 空引用行上回车：默认要连按两次（先把引用劈成两段、再抬出空段），
      // 源码档是第二次就把最内层 `>` 去掉。这里一次 `lift` 做完，行为对齐。
      if (emptyQuoteParagraph(state)) return lift(state, dispatch)
      return false
    }
    if (dispatch === undefined) return true
    // 先把光标挪出占位，再自己完成分块。不能 dispatch 之后返回 false：
    // Milkdown 的快捷键是同一张 keymap，后面的默认回车仍拿搬家前的 state。
    const tr = state.tr.setSelection(TextSelection.create(state.doc, safe))
    const moved = state.apply(tr)
    if (view !== undefined) view.dispatch(tr)
    return splitAsEnter(moved, dispatch)
  }
}

/** 光标在折叠块正文的普通文字块里。代码块（回车是换行）和表格单元格
 * 仍交给默认键位，不在这里抢。
 */
function caretInDetailsBody(state: EditorState): boolean {
  const $from = state.selection.$from
  if (!$from.parent.isTextblock || $from.parent.type.spec.code === true) return false
  let inDetails = false
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const name = $from.node(depth).type.name
    if (name === 'table_cell' || name === 'table_header') return false
    if (name === DETAILS_BLOCK) inDetails = true
  }
  return inDetails
}

/** 空段落还在引用里：回车应当离开引用，而不是再劈出一层引用。 */
function emptyQuoteParagraph(state: EditorState): boolean {
  const $from = state.selection.$from
  if (!$from.parent.isTextblock || $from.parent.content.size !== 0) return false
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    if ($from.node(depth).type.name === 'blockquote') return true
  }
  return false
}

/**
 * 提示块标题行：`> [!TIP] …`，实时档里是 `SOURCE_MARK c<序号> SOURCE_MARK [!TIP]`。
 * 只认引用里第一段的第一行，避免把正文里恰好写到的 `[!TIP]` 当成提示块。
 */
const CALLOUT_HEAD_RE = new RegExp(`^${SOURCE_MARK}c\\d+${SOURCE_MARK}\\[!`)

/** 光标在提示块里。提示块要留住空行，不能像普通引用那样一按回车就抬出去。
 * 代码块（回车是换行）和表格单元格仍交给默认键位，和折叠块同一条口径。
 */
function caretInCallout(state: EditorState): boolean {
  const $from = state.selection.$from
  if (!$from.parent.isTextblock || $from.parent.type.spec.code === true) return false
  let inCallout = false
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const node = $from.node(depth)
    const name = node.type.name
    if (name === 'table_cell' || name === 'table_header') return false
    if (name !== 'blockquote') continue
    const first = node.firstChild
    if (first !== null && CALLOUT_HEAD_RE.test(first.textContent)) inCallout = true
  }
  return inCallout
}

/** 回车在光标处的默认语义：列表项接着分项，其它块按默认分块。 */
function splitAsEnter(state: EditorState, dispatch?: (tr: Transaction) => void): boolean {
  if (enterCore(state, dispatch)) return true
  const itemType = state.schema.nodes.list_item
  if (itemType !== undefined && listItemAround(state.selection.$from) > 0) {
    if (splitListItem(itemType)(state, dispatch)) return true
  }
  return splitBlock(state, dispatch)
}

/** 块与块之间没有文字,光标必须落到前后最近的一段正文里。 */
function snapText(doc: ProseNode, pos: number, dir: 1 | -1): number {
  const at = Math.min(Math.max(pos, 0), doc.content.size)
  if (doc.resolve(at).parent.inlineContent) return at
  const found =
    Selection.findFrom(doc.resolve(at), dir) ??
    Selection.findFrom(doc.resolve(at), dir === 1 ? -1 : 1)
  return found === null ? Math.max(1, doc.content.size - 1) : found.from
}

/** 挂到 Crepe 上。必须在 create 之前 use。 */
export function liveListKeys(): ReturnType<typeof $shortcut> {
  return $shortcut((ctx) => ({
    Tab: { key: 'Tab', priority: 100, onRun: () => indentCommand(ctx, 'in') },
    'Shift-Tab': { key: 'Shift-Tab', priority: 100, onRun: () => indentCommand(ctx, 'out') },
    Backspace: { key: 'Backspace', priority: 100, onRun: () => backspaceCommand() },
    Delete: { key: 'Delete', priority: 100, onRun: () => forwardDeleteCommand() },
    Enter: { key: 'Enter', priority: 100, onRun: () => enterCommand() },
    'Shift-Enter': { key: 'Shift-Enter', priority: 100, onRun: () => hardbreakCommand() }
  }))
}

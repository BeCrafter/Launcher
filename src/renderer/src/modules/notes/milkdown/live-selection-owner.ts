// 页面上当前选区归谁：正文、只读渲染区（表格 / 对齐 / 错误源码 / 嵌入地址）、
// 独立控件，还是跨区 / 编辑器外。
//
// 只读区用 `contenteditable` + `[data-live-selectable]` 让浏览器原生框选，
// 但那时的 DOM 选区不会同步进 ProseMirror。复制、格式命令、键盘快捷键
// 必须先分清归属，否则会落到正文里**上一次**的旧选区上。

export type SelectionOwner = 'pm' | 'selectable' | 'control' | 'outside' | 'mixed'

export function nodeRegion(node: Node | null | undefined, root: Element): SelectionOwner {
  if (!(node instanceof Node)) return 'outside'
  const el = node instanceof Element ? node : node.parentElement
  if (el === null || !root.contains(el)) return 'outside'
  if (el.closest('input, textarea, select, .cm-editor') !== null) return 'control'
  if (el.closest('[data-live-selectable]') !== null) return 'selectable'
  return 'pm'
}

export interface SelectionRegion {
  owner: SelectionOwner
  range: Range | null
}

/** 按锚点、焦点和完整 Range 的共同祖先一起判定，避免只看 anchorNode。 */
export function domSelectionRegion(doc: Document, root: Element): SelectionRegion {
  const selection = doc.getSelection()
  if (selection === null || selection.rangeCount === 0) return { owner: 'pm', range: null }
  const range = selection.getRangeAt(0)
  const anchor = nodeRegion(selection.anchorNode, root)
  const focus = nodeRegion(selection.focusNode, root)
  let owner: SelectionOwner
  if (anchor === 'outside' || focus === 'outside') owner = 'outside'
  else if (anchor === focus) owner = anchor
  else owner = 'mixed'
  if (owner === 'pm' && nodeRegion(range.commonAncestorContainer, root) !== 'pm') {
    owner = 'mixed'
  }
  return { owner, range }
}

/** 选区属于只读渲染区（含从正文拖进只读区的跨区选区）。 */
export function selectionInReadonly(doc: Document, root: Element): boolean {
  const { owner } = domSelectionRegion(doc, root)
  return owner === 'selectable' || owner === 'mixed'
}

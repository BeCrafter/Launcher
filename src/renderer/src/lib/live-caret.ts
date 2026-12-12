// 实时档点在一块排好版的文字上时,光标该落在第几个字。
// 按点击位置在文字节点里量,不靠浏览器自己放:点下去之后这一块会换成编辑面,
// 原来的选区已经不在了。

/** 点击落点之前有多少个字。点在文字外面时，靠落点在这一块的左右位置决定放开头还是末尾 */
export function caretOffsetAt(root: Element, x: number, y: number): number | null {
  const doc = root.ownerDocument
  const pos = caretPositionFromPoint(doc, x, y)
  const hit = pos !== null && root.contains(pos.node)
  const length = root.textContent?.length ?? 0
  if (!hit) {
    const box = root.getBoundingClientRect()
    if (box.width === 0) return null
    return x > box.left + box.width / 2 ? length : 0
  }
  const range = doc.createRange()
  range.selectNodeContents(root)
  range.setEnd(pos.node, pos.offset)
  const offset = range.toString().length
  return offset
}

/**
 * 屏幕坐标落在 textarea 的第几个字。
 *
 * 格子点开之后会换成 textarea（值里保留 markdown 记号），直接问浏览器「这个点落在
 * 输入框的哪个字符边界」最准；点不在它上面（格子留白、别的节点）时返回 null，
 * 由调用方退回末尾 —— 和没有落点时的旧行为一致。
 */
export function textareaCaretOffsetAt(el: HTMLTextAreaElement, x: number, y: number): number | null {
  const pos = caretPositionFromPoint(el.ownerDocument, x, y)
  if (pos === null || pos.node !== el) return null
  return Math.max(0, Math.min(el.value.length, pos.offset))
}

interface CaretPosition {
  node: Node
  offset: number
}

function caretPositionFromPoint(doc: Document, x: number, y: number): CaretPosition | null {
  const modern = doc.caretPositionFromPoint?.(x, y)
  if (modern !== null && modern !== undefined) return { node: modern.offsetNode, offset: modern.offset }
  const legacy = doc.caretRangeFromPoint?.(x, y)
  if (legacy === null || legacy === undefined) return null
  return { node: legacy.startContainer, offset: legacy.startOffset }
}

/** 把光标放到一块纯文本的第 `offset` 个字符。超出就放到末尾 */
export function placeCaret(root: HTMLElement, offset: number): void {
  const doc = root.ownerDocument
  const sel = doc.defaultView?.getSelection()
  if (sel === null || sel === undefined) return
  const spot = pointAt(root, offset)
  const range = doc.createRange()
  range.setStart(spot.node, spot.offset)
  range.collapse(true)
  sel.removeAllRanges()
  sel.addRange(range)
}

function pointAt(root: Node, offset: number): { node: Node; offset: number } {
  const doc = root.ownerDocument
  const filter: NodeFilter | null =
    doc === null
      ? null
      : {
          acceptNode(node: Node): number {
            // 链接后面那个外链小图标是装饰，不算正文的字
            if (node.parentElement?.closest('.md-link-icon') !== null) return NodeFilter.FILTER_REJECT
            return NodeFilter.FILTER_ACCEPT
          }
        }
  const walker = doc?.createTreeWalker(root, NodeFilter.SHOW_TEXT, filter)
  if (walker === undefined) return { node: root, offset: 0 }
  let left = offset
  let node = walker.nextNode()
  let last: Node | null = null
  while (node !== null) {
    // 零宽字符是换行占位，选区的 toString 不计它，这里也不能把它算成一个字。
    const text = (node.textContent ?? '').replace(/​/g, '')
    if (left <= text.length) return { node, offset: visiblePoint(node.textContent ?? '', left) }
    left -= text.length
    last = node
    node = walker.nextNode()
  }
  return last === null ? { node: root, offset: 0 } : { node: last, offset: last.textContent?.length ?? 0 }
}

/** 可见文字的第 `offset` 个字，在含零宽字符的节点里是第几个。 */
function visiblePoint(text: string, offset: number): number {
  let seen = 0
  for (let index = 0; index < text.length; index++) {
    if (seen === offset) return index
    if (text[index] !== '​') seen += 1
  }
  return text.length
}

// 实时档的行内格式。套在正在编的那一份排好版的 DOM 上，
// 不去改藏起来的源码选区。写回仍然靠 serializeLiveBlock 把 strong / em 变成 `**` / `*`。

export interface LiveMark {
  tag: string
  /** 链接才用。空字符串表示这次先插一个占位地址 */
  href?: string
}

const TAGS: Record<string, string> = {
  '**': 'strong',
  '*': 'em',
  '~~': 'del',
  '==': 'mark',
  '`': 'code',
  '~': 'sub',
  '^': 'sup'
}

/** 工具栏的记号对应哪种标签。认不出来就不是行内格式 */
export function liveMarkFor(before: string, after?: string): LiveMark | null {
  if (before === '[' && after !== undefined && after.startsWith('](')) {
    const href = after.slice(2, after.endsWith(')') ? -1 : undefined)
    return { tag: 'a', href }
  }
  const tag = TAGS[before]
  if (tag === undefined || after !== undefined) return null
  return { tag }
}

/** 选区是否整段都已经是这种格式。是的话再套一次就是取消 */
export function selectionHasMark(range: Range, mark: LiveMark): boolean {
  const root = range.commonAncestorContainer
  const el = root instanceof Element ? root : root.parentElement
  if (el === null) return false
  const selector = mark.tag === 'mark' ? '.md-hl' : mark.tag
  const closest = el.closest(selector)
  if (closest === null || !closest.contains(range.startContainer) || !closest.contains(range.endContainer)) {
    return false
  }
  return rangeIntersects(closest, range) && !rangeEscapes(closest, range)
}

/**
 * 点工具栏之前编辑面上的选区。点下去时浏览器会先把选区清掉，
 * 这里在 pointerdown 时留下一份，格式按钮才能套到原来选中的字上。
 */
let savedRange: Range | null = null

export function rememberLiveSelection(): void {
  const sel = document.getSelection()
  if (sel === null || sel.rangeCount === 0 || sel.isCollapsed) return
  const range = sel.getRangeAt(0)
  if (liveRootOf(range) === null) return
  savedRange = range.cloneRange()
}

/** 在编辑面里另点了一处。旧选区不能再拿来套格式。 */
export function forgetLiveSelection(): void {
  savedRange = null
}

function liveRange(): Range | null {
  const sel = document.getSelection()
  if (sel !== null && sel.rangeCount > 0 && !sel.isCollapsed) {
    const current = sel.getRangeAt(0)
    if (liveRootOf(current) !== null) {
      const text = current.toString().replace(/​/g, '')
      // 点一下把光标收成选区时，浏览器会选出整块。这种不是用户框的，用按下时记住的那一段。
      const whole = (liveRootOf(current)?.textContent ?? '').replace(/​/g, '')
      if (text !== '' && text !== whole) return current
    }
  }
  if (savedRange === null || liveRootOf(savedRange) === null) return null
  const sel2 = document.getSelection()
  sel2?.removeAllRanges()
  sel2?.addRange(savedRange)
  return savedRange
}

/**
 * 给当前选区加上或取消一种格式。
 * 选区不在编辑面里、或没有选中文字时什么都不做，返回 false。
 */
export function toggleLiveMark(mark: LiveMark): boolean {
  const range = liveRange()
  const sel = document.getSelection()
  if (range === null || sel === null) return false
  const live = liveRootOf(range)
  if (live === null) return false
  if (selectionHasMark(range, mark)) {
    unwrapMark(range, mark.tag)
  } else {
    // 高亮的标签名就是 mark。用 span，避免和 HTML 的 <mark> 撞名，序列化仍认 .md-hl。
    const el = document.createElement(mark.tag === 'mark' ? 'span' : mark.tag)
    if (mark.tag === 'mark') el.className = 'md-hl'
    if (mark.tag === 'del') el.className = 'md-del'
    if (mark.tag === 'code') el.className = 'md-code-inline'
    if (mark.tag === 'a') {
      el.className = 'md-link'
      el.setAttribute('href', mark.href ?? '')
    }
    const contents = range.extractContents()
    el.append(contents)
    range.insertNode(el)
    sel.removeAllRanges()
    const next = document.createRange()
    next.selectNodeContents(el)
    sel.addRange(next)
    // 链接套上之后立刻让人改地址。源码模式把光标夹在 `](` 和 `)` 之间，这里是同一个入口。
    if (mark.tag === 'a') openLinkEditor(el)
  }
  live.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'formatBold' }))
  return true
}

/**
 * 在链接后面放一个地址框。它不是链接文字，写回时只进 `](…)`。
 * 选中占位地址，打字就替换掉 `https://`。
 */
function openLinkEditor(link: HTMLElement): void {
  const live = link.closest('.md-live')
  if (!(live instanceof HTMLElement)) return
  const existing = live.querySelector('.md-live-href')
  existing?.remove()
  const field = document.createElement('span')
  field.className = 'md-live-href'
  field.contentEditable = 'true'
  field.textContent = link.getAttribute('href') ?? ''
  field.spellcheck = false
  const commit = (): void => {
    link.setAttribute('href', field.textContent ?? '')
    live.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }))
  }
  field.addEventListener('input', commit)
  field.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    commit()
    field.remove()
    const sel = document.getSelection()
    const range = document.createRange()
    range.selectNodeContents(link)
    range.collapse(false)
    sel?.removeAllRanges()
    sel?.addRange(range)
  })
  field.addEventListener('blur', () => {
    commit()
    field.remove()
  })
  link.insertAdjacentElement('afterend', field)
  const sel = document.getSelection()
  const range = document.createRange()
  range.selectNodeContents(field)
  sel?.removeAllRanges()
  sel?.addRange(range)
  live.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }))
}

function liveRootOf(range: Range): HTMLElement | null {
  const node = range.commonAncestorContainer
  const el = node instanceof Element ? node : node.parentElement
  const live = el?.closest('.md-live')
  return live instanceof HTMLElement ? live : null
}

function unwrapMark(range: Range, tag: string): void {
  const root = range.commonAncestorContainer
  const el = root instanceof Element ? root : root.parentElement
  const mark = el?.closest(tag)
  if (!(mark instanceof HTMLElement)) return
  const parent = mark.parentNode
  if (parent === null) return
  while (mark.firstChild !== null) parent.insertBefore(mark.firstChild, mark)
  parent.removeChild(mark)
}

function rangeIntersects(el: Element, range: Range): boolean {
  try {
    return range.intersectsNode(el)
  } catch {
    return false
  }
}

/** 选区有任何一端落在这个标签外面，就说明它没有整段被这种格式包住 */
function rangeEscapes(el: Element, range: Range): boolean {
  const start = range.startContainer
  const end = range.endContainer
  return !el.contains(start) || !el.contains(end)
}

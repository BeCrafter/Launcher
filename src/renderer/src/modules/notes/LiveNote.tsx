// 实时档正在编的那一块。它就是预览里的标题、段落或列表项，
// 只是这一块变成可输入。源码仍是唯一事实，写回走隐藏着的 CodeMirror。
//
// 这一块的字只由 React 画第一次。之后的击键改的是这份 DOM，不再整篇重画，
// 也不另铺一份。源码从外面变了（撤销）时，才按排好的格式重画这一块。

import { createContext, useContext, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import { adjacentLiveLine } from '../../lib/live-block'
import { applyLiveEdit } from '../../lib/live-edit'
import { indentMarkdownLine } from '../../lib/md-list-syntax'
import { caretOffsetAt, placeCaret } from '../../lib/live-caret'
import { forgetLiveSelection, toggleLiveMark } from '../../lib/live-format'
import { serializeLiveBlock } from '../../lib/live-inline'
import { fillLiveElement } from '../../lib/markdown'
import type { NoteEditorHandle } from './NoteEditor'

export interface LiveBlock {
  from: number
  to: number
  text: string
  marker: string
  /** 代码围栏的正文是等宽源码，不套行内格式 */
  plain?: boolean
  /** 点下去的位置，按可见字数计。不给就放到末尾 */
  caret: number | null
  /** 点击的视口坐标。文字画出来之后按它再放一次光标 */
  point: { x: number; y: number } | null
}

/** 预览里点中的源文行号。点在没有行锚的地方（空白、反向链接）返回 null */
export function liveLineAt(target: EventTarget | null): number | null {
  const el = target instanceof Element ? target : null
  const host = el?.closest('[data-line]')
  if (host === null || host === undefined) return null
  const n = Number(host.getAttribute('data-line'))
  return Number.isInteger(n) ? n : null
}

interface LiveScopeValue {
  block: LiveBlock | null
  body: string
  handleRef: RefObject<NoteEditorHandle | null>
  onSplit: (line: number, edge: 'start' | 'end') => void
}

const LiveScopeContext = createContext<LiveScopeValue | null>(null)

export function LiveScopeProvider({ value, children }: { value: LiveScopeValue; children: ReactNode }): ReactNode {
  return <LiveScopeContext.Provider value={value}>{children}</LiveScopeContext.Provider>
}

/** 预览正在编的那一行换成编辑面。其余行仍是排好的预览 */
export function LiveMount({ line }: { line: number }): ReactNode {
  const scope = useContext(LiveScopeContext)
  if (scope === null || scope.block === null || scope.block.from !== line) return null
  return (
    <LiveSurface
      block={scope.block}
      body={scope.body}
      handleRef={scope.handleRef}
      onSplit={scope.onSplit}
    />
  )
}

/** 交给 markdown 渲染的稳定回调。身份不变，整篇预览不会因为它重新解析 */
export function renderLiveSlot(line: number): ReactNode {
  return <LiveMount line={line} />
}

interface LiveSurfaceProps {
  block: LiveBlock
  body: string
  handleRef: RefObject<NoteEditorHandle | null>
  onSplit: (line: number, edge: 'start' | 'end') => void
}

export function LiveSurface({ block, body, handleRef, onSplit }: LiveSurfaceProps): ReactNode {
  const ref = useRef<HTMLSpanElement | null>(null)
  const blockRef = useRef(block)
  blockRef.current = block
  const bodyRef = useRef(body)
  bodyRef.current = body
  const onSplitRef = useRef(onSplit)
  onSplitRef.current = onSplit
  const written = useRef<string | null>(null)
  const joined = useRef(false)
  const joining = useRef(false)
  const breaking = useRef(false)
  const placed = useRef(false)
  const entered = useRef<number | null>(null)

  useLayoutEffect(() => {
    const el = ref.current
    if (el === null) return
    const entering = entered.current !== block.from
    if (!entering && block.text === written.current) return
    entered.current = block.from
    written.current = block.text
    joined.current = false
    placed.current = false
    // 直接造 DOM，不作为 React 子节点。输入法改这些节点时，React 不会再去卸它们。
    if (block.plain === true) fillPlain(el, block.text)
    else fillLiveElement(el, block.text)
    const offset = !entering || block.caret === null ? (el.textContent?.length ?? 0) : block.caret
    // 点击坐标只在进入这一块时用一次。它每次渲染都是新对象，挂进依赖会让打字重画这一块、光标跳回点下去的位置。
    const point = entering ? block.point : null
    const place = (): void => {
      if (ref.current !== el || (el.textContent ?? '') === '') return
      const sel = el.ownerDocument.getSelection()
      // 这一帧里用户已经自己框了字，或已经把光标移开。再放一次会盖掉他刚做的事。
      if (sel !== null && sel.anchorNode !== null && el.contains(sel.anchorNode)) {
        if (!sel.isCollapsed) return
        if (placed.current) return
      }
      const at = point === null ? offset : caretOffsetAt(el, point.x, point.y)
      placeCaret(el, at ?? offset)
      placed.current = true
    }
    el.addEventListener('focus', () => place(), { once: true })
    el.focus()
    place()
    // 点在列表记号上时，松开鼠标发生在这一块画出来之前，焦点最后落在 body 上。
    // 等这次点击结束再要一次。已经放过光标就不再放。
    requestAnimationFrame(() => {
      if (ref.current !== el) return
      const active = document.activeElement
      if (active === el || (active !== null && el.contains(active))) return
      const sel = document.getSelection()
      if (sel !== null && sel.anchorNode !== null && el.contains(sel.anchorNode)) return
      el.focus()
    })
  }, [block.from, block.text, block.caret])

  const writeBack = (el: HTMLElement | null, caret?: number | null): void => {
    if (el === null) return
    // 回车已经在 keydown 里拆过这一块。浏览器随后的 input 不要再拆一次。
    if (breaking.current && caret === undefined) return
    const current = blockRef.current
    const visible = blockRef.current.plain === true ? plainText(el) : serializeLiveBlock(el, { marker: '' })
    const edit = applyLiveEdit(bodyRef.current, current, visible, caret ?? caretIn(el))
    // 段首退格合段：上一段和这一段之间那一行空行一起去掉。
    if (joining.current && edit.nextFrom === null && edit.from > 0) {
      const doc = bodyRef.current.split('\n')
      if ((doc[edit.from - 1] ?? '').trim() === '') edit.from -= 1
      joining.current = false
    }
    const bare = current.marker === '' ? edit.text : stripMarker(edit.text, current.marker)
    const kept = bare.split('\n\n')[0] ?? bare
    // 退出列表时正文一个字没变，但源码变了。不能因为文字相同就跳过这次写回。
    if (kept === written.current && edit.nextFrom === null && edit.structural !== true) return
    written.current = kept
    const history = joined.current ? 'join' : undefined
    joined.current = true
    handleRef.current?.replaceLines(edit.from, edit.to, edit.text, { focus: false, history })
    if (edit.nextFrom !== null) onSplitRef.current(edit.nextFrom, 'start')
  }

  /** 方向键已经到了这一块的边上时，换到相邻块。块中间返回 false，交给浏览器。 */
  const stepOut = (key: string, root: HTMLElement | null): boolean => {
    if (root === null) return false
    if (edgeOf(root, key) === null) return false
    const dir = key === 'ArrowLeft' || key === 'ArrowUp' ? 'prev' : 'next'
    const line = adjacentLiveLine(bodyRef.current, blockRef.current.from, dir)
    if (line === null) return false
    onSplitRef.current(line, dir === 'prev' ? 'end' : 'start')
    return true
  }

  /** 列表按 Tab 整行缩进。普通段落在光标处加两格，和源码档一致。 */
  const indentHere = (dir: 'in' | 'out'): void => {
    const root = ref.current
    const current = blockRef.current
    if (root === null || current.plain === true) return
    if (current.marker !== '' && !current.marker.startsWith('> ')) {
      const line = bodyRef.current.split('\n')[current.from] ?? ''
      const next = indentMarkdownLine(line, dir)
      if (next === line) return
      handleRef.current?.replaceLines(current.from, current.from, next, { focus: false })
      return
    }
    if (dir === 'in') insertText(root, '  ')
    else deleteSpacesBefore(root)
    writeBack(root)
  }

  return (
    <span
      ref={ref}
      className="md-live"
      contentEditable
      tabIndex={0}
      suppressContentEditableWarning
      role="textbox"
      spellCheck={false}
      onKeyDown={(e) => {
        // 左右在块的两头继续走到相邻的块。上下在块的首行、末行也一样。
        // 块中间仍交给浏览器，在这一块里移动光标。
        if (!e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && stepOut(e.key, ref.current)) {
          e.preventDefault()
          return
        }
        // Tab 和源码档一样：列表项整行缩进，普通段落在光标处加两格。
        if (e.key === 'Tab' && !e.metaKey && !e.ctrlKey && !e.altKey) {
          e.preventDefault()
          indentHere(e.shiftKey ? 'out' : 'in')
          return
        }
        // Home / End 在这块内容里会停在行的另一头。自己收到这一块的开头或末尾。
        if ((e.key === 'Home' || e.key === 'End') && !e.metaKey && !e.ctrlKey && !e.altKey) {
          e.preventDefault()
          placeEdge(ref.current, e.key === 'Home', e.shiftKey)
          return
        }
        if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.altKey) {
          e.preventDefault()
          // 先记下光标再换行。换行会把焦点短暂让出去，写回时按记下的位置拆段。
          // 这次回车只拆一次。keydown 和随后的 input 都到了，也不能拆成两段。
          if (breaking.current) return
          breaking.current = true
          const at = ref.current === null ? null : caretIn(ref.current)
          insertBreak(ref.current)
          writeBack(ref.current, at)
          breaking.current = false
          return
        }
        // 段首退格：列表先往外抬一级，再考虑和上一段合成一段。
        if (e.key === 'Backspace' && !e.metaKey && !e.ctrlKey && !e.altKey && atBlockStart(ref.current)) {
          const current = blockRef.current
          if (current.plain !== true && current.marker !== '' && !current.marker.startsWith('> ')) {
            e.preventDefault()
            writeBack(ref.current)
            return
          }
          const above = ref.current === null ? null : textAbove(ref.current)
          if (above !== null && current.plain !== true) {
            e.preventDefault()
            joining.current = true
            prependText(ref.current, above)
            writeBack(ref.current)
            return
          }
        }
        const key = e.key.toLowerCase()
        if ((e.metaKey || e.ctrlKey) && !e.altKey && (key === 'b' || key === 'i' || key === 'k')) {
          if (blockRef.current.plain === true) return
          const mark = key === 'b' ? '**' : key === 'i' ? '*' : null
          e.preventDefault()
          if (mark !== null) toggleLiveMark({ tag: mark === '**' ? 'strong' : 'em' })
          else toggleLiveMark({ tag: 'a', href: 'https://' })
          return
        }
        if (!(e.metaKey || e.ctrlKey) || key !== 'z') return
        e.preventDefault()
        const handle = handleRef.current
        if (handle === null) return
        if (e.shiftKey) handle.redo()
        else handle.undo()
      }}
      onPointerDown={() => {
        // 点在编辑面里会另起一处光标，之前记住的选区不再有效。
        forgetLiveSelection()
      }}
      onBeforeInput={(e) => {
        // 回车已经在 keydown 里拆段。浏览器随后还会再插一次换行，不拦就会拆成两段。
        if (e.nativeEvent.inputType === 'insertParagraph' || e.nativeEvent.inputType === 'insertLineBreak') {
          e.preventDefault()
        }
      }}
      onClick={(e) => {
        if ((e.target as Element | null)?.closest?.('a') !== null) e.preventDefault()
      }}
      onInput={() => writeBack(ref.current)}
    />
  )
}

/** 代码围栏里没有格式。换行用 br，写回时按源码原样拼，不转义。 */
function fillPlain(el: HTMLElement, text: string): void {
  const doc = el.ownerDocument
  const frag = doc.createDocumentFragment()
  text.split('\n').forEach((line, index) => {
    if (index > 0) frag.append(doc.createElement('br'))
    if (line !== '') frag.append(doc.createTextNode(line))
  })
  el.replaceChildren(frag)
}

function plainText(root: HTMLElement): string {
  let out = ''
  for (const child of root.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) out += (child.textContent ?? '').replace(/​/g, '')
    else if (child instanceof HTMLElement && child.tagName === 'BR') out += '\n'
    else if (child instanceof HTMLElement) out += plainText(child)
  }
  return out
}

function stripMarker(text: string, marker: string): string {
  return text
    .split('\n')
    .map((line) => (line.startsWith(marker) ? line.slice(marker.length) : line))
    .join('\n')
}

function caretIn(root: HTMLElement): number {
  const sel = root.ownerDocument.getSelection()
  const node = sel?.focusNode ?? sel?.anchorNode ?? null
  const offset = sel?.focusNode !== null && sel?.focusNode !== undefined ? sel.focusOffset : (sel?.anchorOffset ?? 0)
  const anchor = node instanceof Element ? node : node?.parentElement ?? null
  if (sel === null || node === null || sel.rangeCount === 0 || !root.contains(node) || anchor?.closest('.md-live-href') !== null) {
    return plainLength(root)
  }
  const range = sel.getRangeAt(0).cloneRange()
  range.selectNodeContents(root)
  range.setEnd(node, offset)
  return range.toString().replace(/​/g, '').length
}

/** 地址框里的字是链接地址，不是这一块的正文，量光标时不算它 */
function plainLength(root: HTMLElement): number {
  let out = 0
  for (const child of root.childNodes) {
    if (child instanceof Element && child.classList.contains('md-live-href')) continue
    out += child.textContent?.length ?? 0
  }
  return out
}

/** 光标是不是在这一块的第一个字前面。有选区时退格删的是选区，不算段首。 */
function atBlockStart(root: HTMLElement | null): boolean {
  if (root === null) return false
  const sel = root.ownerDocument.getSelection()
  if (sel === null || !sel.isCollapsed || sel.rangeCount === 0 || !root.contains(sel.anchorNode)) return false
  const range = sel.getRangeAt(0).cloneRange()
  range.selectNodeContents(root)
  range.setEnd(sel.anchorNode ?? root, sel.anchorOffset)
  return range.toString().replace(/​/g, '') === ''
}

/** 紧挨着的上一块可见文字。中间隔着标题、列表、代码块就不是同一段，不合并。 */
function textAbove(root: HTMLElement): string | null {
  const host = root.parentElement
  const prev = host?.previousElementSibling
  if (!(prev instanceof HTMLElement)) return null
  if (prev.classList.contains('md-h') || prev.tagName === 'LI' || prev.classList.contains('md-code')) return null
  const text = (prev.textContent ?? '').replace(/​/g, '')
  if (text.trim() === '') return null
  return text
}

/** 把上一段接到这一块开头，光标留在接合处。 */
function prependText(root: HTMLElement | null, text: string): void {
  if (root === null) return
  const node = root.ownerDocument.createTextNode(text)
  root.prepend(node)
  const range = root.ownerDocument.createRange()
  range.setStart(node, text.length)
  range.collapse(true)
  const sel = root.ownerDocument.getSelection()
  sel?.removeAllRanges()
  sel?.addRange(range)
}

/**
 * 方向键是不是已经顶到这一块的边上。
 * 左右看光标在不在整块的开头或末尾。
 * 上下只看行：单行块的上、下直接走出这一块，多行块停在第一行或最后一行才走。
 * 有选区时不算到边，方向键先收起选区。
 */
function edgeOf(root: HTMLElement, key: string): 'start' | 'end' | null {
  const sel = root.ownerDocument.getSelection()
  if (sel === null || !sel.isCollapsed || sel.rangeCount === 0 || !root.contains(sel.anchorNode)) return null
  if (key === 'ArrowLeft') return textBeforeCaret(root, sel) === '' ? 'start' : null
  if (key === 'ArrowRight') return textAfterCaret(root, sel) === '' ? 'end' : null
  if (key === 'ArrowUp') return onFirstLine(root, sel) ? 'start' : null
  if (key === 'ArrowDown') return onLastLine(root, sel) ? 'end' : null
  return null
}

function textBeforeCaret(root: HTMLElement, sel: Selection): string {
  const range = sel.getRangeAt(0).cloneRange()
  range.selectNodeContents(root)
  range.setEnd(sel.anchorNode ?? root, sel.anchorOffset)
  return range.toString().replace(/​/g, '')
}

function textAfterCaret(root: HTMLElement, sel: Selection): string {
  const range = sel.getRangeAt(0).cloneRange()
  range.selectNodeContents(root)
  range.setStart(sel.anchorNode ?? root, sel.anchorOffset)
  return range.toString().replace(/​/g, '')
}

/** 光标所在的那一行前面还有没有换行。没有就是这一块的第一行。 */
function onFirstLine(root: HTMLElement, sel: Selection): boolean {
  return !textBeforeCaret(root, sel).includes('\n')
}

function onLastLine(root: HTMLElement, sel: Selection): boolean {
  return !textAfterCaret(root, sel).includes('\n')
}

/** 在光标处插入几个字。缩进用它，不走浏览器默认的 Tab。 */
function insertText(root: HTMLElement, text: string): void {
  const sel = root.ownerDocument.getSelection()
  if (sel === null || sel.rangeCount === 0 || !root.contains(sel.anchorNode)) return
  const range = sel.getRangeAt(0)
  range.deleteContents()
  const node = root.ownerDocument.createTextNode(text)
  range.insertNode(node)
  range.setStartAfter(node)
  range.collapse(true)
  sel.removeAllRanges()
  sel.addRange(range)
}

/** 删掉光标前最多两格空格。没有空格就不动。 */
function deleteSpacesBefore(root: HTMLElement): void {
  const sel = root.ownerDocument.getSelection()
  const node = sel?.anchorNode ?? null
  if (sel === null || node === null || !sel.isCollapsed || node.nodeType !== Node.TEXT_NODE || !root.contains(node)) return
  const text = node.textContent ?? ''
  const at = sel.anchorOffset
  const before = text.slice(0, at)
  const match = /(?:\t| {1,2})$/.exec(before)
  if (match === null) return
  const from = at - match[0].length
  node.textContent = text.slice(0, from) + text.slice(at)
  const range = root.ownerDocument.createRange()
  range.setStart(node, from)
  range.collapse(true)
  sel.removeAllRanges()
  sel.addRange(range)
}

/** Home 收到这一块开头，End 收到末尾。按着 Shift 时从原处拉出选区。 */
function placeEdge(root: HTMLElement | null, start: boolean, extend: boolean): void {
  if (root === null) return
  const doc = root.ownerDocument
  const sel = doc.getSelection()
  if (sel === null) return
  const edge = doc.createRange()
  edge.selectNodeContents(root)
  edge.collapse(start)
  if (!extend || sel.rangeCount === 0 || !root.contains(sel.anchorNode)) {
    sel.removeAllRanges()
    sel.addRange(edge)
    return
  }
  const anchor = edge.cloneRange()
  anchor.setStart(sel.anchorNode ?? root, sel.anchorOffset)
  anchor.collapse(true)
  const next = doc.createRange()
  if (anchor.compareBoundaryPoints(Range.START_TO_START, edge) <= 0) {
    next.setStart(anchor.startContainer, anchor.startOffset)
    next.setEnd(edge.startContainer, edge.startOffset)
  } else {
    next.setStart(edge.startContainer, edge.startOffset)
    next.setEnd(anchor.startContainer, anchor.startOffset)
  }
  sel.removeAllRanges()
  sel.addRange(next)
}

/** 在光标处换行。浏览器默认会插一个 div，写回时这一行就丢了 */
function insertBreak(root: HTMLElement | null): void {
  if (root === null) return
  const sel = root.ownerDocument.getSelection()
  if (sel === null || sel.rangeCount === 0 || !root.contains(sel.anchorNode)) return
  const range = sel.getRangeAt(0)
  range.deleteContents()
  const br = root.ownerDocument.createElement('br')
  range.insertNode(br)
  if (br.nextSibling === null) root.append(root.ownerDocument.createTextNode('​'))
  range.setStartAfter(br)
  range.collapse(true)
  sel.removeAllRanges()
  sel.addRange(range)
  root.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertLineBreak' }))
}

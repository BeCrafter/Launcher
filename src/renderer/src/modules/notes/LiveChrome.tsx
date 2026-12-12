// 实时档的块手柄和选区浮条。样式与源码区是同一套,只是挂在预览上。
// 手柄跟着鼠标下的那一块走;有选区时让位给浮条。
// 点按钮不抢焦点:抢了选区就没了,格式也套不上去。

import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { blockIcon, dragIcon, headingText } from '../../lib/block-icons'
import { iconNode } from '../../lib/icon-dom'
import type { IconName } from '../../lib/icon-paths'
import { locatorOf } from '../../lib/block-move'
import { narrowestBlockAtLine, parseMarkdownBlocks, type MarkdownBlock } from '../../lib/markdown-blocks'
import { getCurrentLang, makeT } from '../../i18n'
import { sourceOffsetFor } from '../../lib/live-edit'
import { liveDragAnchors, liveDropAt, liveDropLineY, liveMoveTarget } from '../../lib/live-drag'
import { liveMarkFor, rememberLiveSelection, toggleLiveMark } from '../../lib/live-format'
import { liveLineAt } from './LiveNote'
import type { NoteEditorHandle } from './NoteEditor'

const ACTIONS: { id: string; icon: IconName; labelKey: string; before: string; after?: string }[] = [
  { id: 'bold', icon: 'bold', labelKey: 'notes.fmt.bold', before: '**' },
  { id: 'italic', icon: 'italic', labelKey: 'notes.fmt.italic', before: '*' },
  { id: 'strike', icon: 'strikethrough', labelKey: 'notes.fmt.strike', before: '~~' },
  { id: 'highlight', icon: 'highlighter', labelKey: 'notes.fmt.highlight', before: '==' },
  { id: 'code', icon: 'code', labelKey: 'notes.fmt.code', before: '`' },
  { id: 'link', icon: 'link', labelKey: 'notes.fmt.link', before: '[', after: '](https://)' }
]

interface LiveChromeProps {
  body: string
  previewRef: RefObject<HTMLDivElement | null>
  handleRef: RefObject<NoteEditorHandle | null>
  onOpenBlock: (block: MarkdownBlock, anchor: DOMRect, line: number) => void
}

export function LiveChrome({ body, previewRef, handleRef, onOpenBlock }: LiveChromeProps): ReactNode {
  const [hover, setHover] = useState<{ block: MarkdownBlock; top: number } | null>(null)
  const [bubble, setBubble] = useState<{ top: number; left: number } | null>(null)
  const [drag, setDrag] = useState<{
    source: MarkdownBlock
    lineY: number | null
    left: number
    width: number
  } | null>(null)
  // pointerdown 会吃掉 click。点按在松手时开菜单；拖过阈值后这次松手不再当成点击。
  const gestureHandled = useRef(false)
  const t = makeT(getCurrentLang())

  useEffect(() => {
    const host = previewRef.current
    if (host === null) return
    const onMove = (e: PointerEvent): void => {
      const target = e.target as Element | null
      if (target?.closest('.cm-block-handle, .cm-selection-bubble') !== null) return
      const line = liveLineAt(target)
      if (line === null) {
        setHover(null)
        return
      }
      const block = narrowestBlockAtLine(parseMarkdownBlocks(body), line)
      const el = target?.closest('[data-line]')
      if (block === null || !(el instanceof HTMLElement)) {
        setHover(null)
        return
      }
      const row = el.getBoundingClientRect()
      setHover({ block, top: relTop(host, row.top + (row.height - 26) / 2) })
    }
    const onLeave = (): void => setHover(null)
    const onSelect = (): void => {
      const sel = document.getSelection()
      const node = sel?.anchorNode ?? null
      const anchor = node instanceof Element ? node : node?.parentElement ?? null
      // 选区不在正在编的那一块上时不弹浮条。源码区藏着，它的选区会盖住正文的。
      if (sel === null || sel.isCollapsed || sel.rangeCount === 0 || anchor?.closest('.md-live') === null) {
        setBubble(null)
        return
      }
      const rect = sel.getRangeAt(0).getBoundingClientRect()
      const pane = host.getBoundingClientRect()
      // 浮条高约 32px。选区上方被预览栏裁掉时放到下面，否则按钮会画进标题栏，点下去点到的是窗口而不是格式。
      const above = relTop(host, rect.top) - 34
      const below = relTop(host, rect.bottom) + 6
      setBubble({
        top: above < host.scrollTop + 4 ? below : above,
        left: Math.max(8, rect.left - pane.left)
      })
    }
    host.addEventListener('pointermove', onMove)
    host.addEventListener('pointerleave', onLeave)
    document.addEventListener('selectionchange', onSelect)
    return () => {
      host.removeEventListener('pointermove', onMove)
      host.removeEventListener('pointerleave', onLeave)
      document.removeEventListener('selectionchange', onSelect)
    }
  }, [body, previewRef])

  const keepSelection = (e: React.SyntheticEvent): void => {
    rememberLiveSelection()
    e.preventDefault()
  }

  /** 按住手柄拖过另一块的中线，松手后按源码档同一条命令移动。点一下不拖仍是打开菜单。 */
  const onGripDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0 || hover === null) return
    // 按下不移动焦点，也不让这次手势再冒出一次 click。没拖开就在松手时开菜单。
    e.preventDefault()
    gestureHandled.current = false
    const source = hover.block
    const host = previewRef.current
    if (host === null) return
    const lines = body.split('\n')
    const blocks = parseMarkdownBlocks(body)
    const contentOrigin = host.getBoundingClientRect().top - host.scrollTop
    const anchors = liveDragAnchors(blocks, lines, source, (from) => blockBox(host, from))
    const startX = e.clientX
    const startY = e.clientY
    let moved = false
    let slot = liveDropAt(anchors, e.clientY, contentOrigin)
    // 提示线是 fixed，要视口坐标。锚点是内容坐标。
    const box = host.getBoundingClientRect()
    const paint = (next: typeof slot): void => {
      if (next === null) {
        setDrag({ source, lineY: null, left: box.left, width: box.width })
        return
      }
      const contentY = liveDropLineY(anchors, next)
      const viewportY = contentY === null ? null : contentY - host.scrollTop + host.getBoundingClientRect().top
      setDrag({ source, lineY: viewportY, left: box.left, width: box.width })
    }
    const onMove = (ev: PointerEvent): void => {
      if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 4) return
      moved = true
      document.body.classList.add('cm-block-dragging')
      slot = liveDropAt(anchors, ev.clientY, contentOrigin)
      paint(slot)
    }
    const finish = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      document.body.classList.remove('cm-block-dragging')
      setDrag(null)
      gestureHandled.current = true
      if (!moved) {
        const pill = host.querySelector('.cm-block-pill')
        if (pill instanceof HTMLElement) onOpenBlock(source, pill.getBoundingClientRect(), source.from)
        return
      }
      if (slot === null) return
      const target = liveMoveTarget(anchors, slot)
      if (target === null) return
      handleRef.current?.moveBlock(locatorOf(source), target)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
  }

  return (
    <div className="notes-live-chrome">
      {hover !== null && bubble === null && drag === null && (
        <div
          className="cm-block-handle"
          style={{ transform: `translateY(${hover.top}px)` }}
          onPointerDown={keepSelection}
        >
          <div
            className="cm-block-pill"
            onPointerDown={onGripDown}
            onClick={(e) => {
              if (gestureHandled.current) return
              const rect = e.currentTarget.getBoundingClientRect()
              onOpenBlock(hover.block, rect, hover.block.from)
            }}
          >
            <span className="cm-block-type">
              {hover.block.kind === 'heading' ? (
                headingText(hover.block.level)
              ) : (
                <IconSlot node={blockIcon(hover.block)} />
              )}
            </span>
            <span className="cm-block-grip">
              <IconSlot node={dragIcon()} />
            </span>
          </div>
        </div>
      )}
      {drag !== null && drag.lineY !== null && (
        <div className="cm-block-drop-line" style={{ top: drag.lineY, left: drag.left, width: drag.width }} />
      )}
      {bubble !== null && (
        <div
          className="cm-selection-bubble"
          style={{ transform: `translate(${bubble.left}px, ${bubble.top}px)` }}
          onPointerDown={keepSelection}
        >
          {ACTIONS.map((action) => (
            <button
              key={action.id}
              type="button"
              className="cm-bubble-btn"
              title={t(action.labelKey)}
              aria-label={t(action.labelKey)}
              onMouseDown={keepSelection}
              onClick={() => {
                const mark = liveMarkFor(action.before, action.after)
                if (mark !== null && toggleLiveMark(mark)) return
                // 实时档没有选区时不退回源码命令。那条命令会对准整块，把记号套到整段上。
                if (document.querySelector('.md-live') !== null) return
                const picked = liveSelection()
                if (picked === null) return
                const from = sourceOffsetFor(picked.text, picked.from)
                const to = sourceOffsetFor(picked.text, picked.to)
                handleRef.current?.selectSpan(picked.line, from, to, { focus: false })
                handleRef.current?.wrapSelection(action.before, action.after)
              }}
            >
              <IconSlot node={iconNode(action.icon, 15)} />
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/** 预览里某一源码行那一块的上下边，换成预览内容坐标。没有带行号的节点就跳过。 */
function blockBox(host: HTMLElement, from: number): { top: number; bottom: number } | null {
  const el = host.querySelector(`[data-line="${from}"]`)
  if (!(el instanceof HTMLElement)) return null
  const box = el.getBoundingClientRect()
  if (box.height === 0) return null
  return { top: relTop(host, box.top), bottom: relTop(host, box.bottom) }
}

/** 视口 y 换成滚动容器内容的 y。浮条挂在预览里，不挂在窗口上。 */
function relTop(host: HTMLElement, viewportY: number): number {
  return viewportY - host.getBoundingClientRect().top + host.scrollTop
}

/** 实时档里框中的那一段。行号和文字都取自正在编的那一块，不取藏起来的源码选区 */
function liveSelection(): { line: number; text: string; from: number; to: number } | null {
  const sel = document.getSelection()
  if (sel === null || sel.isCollapsed || sel.rangeCount === 0) return null
  const node = sel.anchorNode
  const el = node instanceof Element ? node : node?.parentElement ?? null
  const live = el?.closest('.md-live')
  const host = live?.closest('[data-line]')
  if (!(live instanceof HTMLElement) || host === null) return null
  const line = liveLineAt(host ?? null)
  if (line === null) return null
  const before = (container: Node, offset: number): number => {
    const range = document.createRange()
    range.selectNodeContents(live)
    range.setEnd(container, offset)
    return range.toString().length
  }
  const from = before(sel.anchorNode ?? live, sel.anchorOffset)
  const to = before(sel.focusNode ?? live, sel.focusOffset)
  return { line, text: live.textContent ?? '', from: Math.min(from, to), to: Math.max(from, to) }
}

/** 图标是现成的 SVG 节点。渲染时挂进去,不让 React 重新创建 */
function IconSlot({ node }: { node: SVGSVGElement }): ReactNode {
  return <span ref={(el) => el?.replaceChildren(node)} />
}


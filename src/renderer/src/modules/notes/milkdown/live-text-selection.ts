// 实时档的文字选择补丁。
//
// 高亮 / 上下标在文档里是带私有区记号的普通文字，两侧记号被零字号装饰藏起来。
// 这带来两处选择问题：
//
//   1. 光标落在零字号记号里时，Chrome 按 0 号字画，高度 0，肉眼看不见；
//   2. 窄字（单字上标只有约 5px 宽）内部拖动时，ProseMirror 的 MouseDown
//      虽然已经在 mousemove 里建立了选区，但位移不超过 8px 时 mouseup 仍按
//      单击处理，把选区收回到按下点。
//
// 第 1 条由 live-marks 的零宽光标锚点解决，这里只把落进隐藏记号内部的端点
// 归到可见边界；第 2 条在 mouseup 收尾后把刚建立的文字选区放回去。
// 普通单击、双击、Shift 扩选和节点拖动都保持原行为。

import {
  Plugin,
  PluginKey,
  TextSelection,
  type EditorState,
  type Selection
} from '@milkdown/prose/state'
import type { EditorView } from '@milkdown/prose/view'
import { docSlotsOf, type DocSlot } from './source-slots'
import { domSelectionRegion, nodeRegion } from './live-selection-owner'

const liveTextSlots = new PluginKey<readonly DocSlot[]>('live-text-slots')

interface DragPress {
  x: number
  y: number
  shift: boolean
  moved: boolean
}

/** 按下起点必须落在正文文字上；控件 / 只读区 / 表格手柄自己管拖拽。 */
function onProseText(view: EditorView, target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  if (!view.dom.contains(target)) return false
  if (nodeRegion(target, view.dom) !== 'pm') return false
  if (
    target.closest(
      'button, input, textarea, select, .cm-editor, [data-live-selectable], .md-resize-handle'
    ) !== null
  ) {
    return false
  }
  return target.closest('p, h1, h2, h3, h4, h5, h6, li, blockquote, td, th') !== null
}

/**
 * 把落在隐藏记号内部的端点挪到最近的可见边界。
 *
 * 记号两侧的边界都是合法插入点，不能一律夹进原文 —— 那会改变「接着输入的
 * 字在记号里还是外」。只有真正落在不可见字符之间的端点才需要纠正。
 */
function normalizeEndpoint(
  slots: readonly DocSlot[],
  pos: number,
  other: number,
  current: Selection
): number {
  for (const slot of slots) {
    if (pos > slot.docFrom && pos < slot.docInnerFrom) {
      if (other !== pos) return other >= slot.docInnerFrom ? slot.docInnerFrom : slot.docFrom
      if (!current.empty) return slot.docInnerFrom
      if (current.head < pos) return slot.docInnerFrom
      if (current.head > pos) return slot.docFrom
      return pos - slot.docFrom <= slot.docInnerFrom - pos ? slot.docFrom : slot.docInnerFrom
    }
    if (pos > slot.docInnerTo && pos < slot.docTo) {
      if (other !== pos) return other <= slot.docInnerTo ? slot.docInnerTo : slot.docTo
      if (!current.empty) return slot.docInnerTo
      if (current.head < pos) return slot.docTo
      if (current.head > pos) return slot.docInnerTo
      return pos - slot.docInnerTo <= slot.docTo - pos ? slot.docInnerTo : slot.docTo
    }
  }
  return pos
}

function adjustedSelection(
  view: EditorView,
  slots: readonly DocSlot[],
  anchor: number,
  head: number
): Selection | null {
  const current = view.state.selection
  const nextAnchor = normalizeEndpoint(slots, anchor, head, current)
  const nextHead = normalizeEndpoint(slots, head, anchor, current)
  if (nextAnchor === anchor && nextHead === head) return null
  const doc = view.state.doc
  if (nextAnchor === nextHead) return TextSelection.create(doc, nextAnchor)
  return TextSelection.between(doc.resolve(nextAnchor), doc.resolve(nextHead))
}

export function liveTextSelectionPlugin(): Plugin {
  let press: DragPress | null = null
  return new Plugin({
    key: liveTextSlots,
    state: {
      init: (_config, state: EditorState): readonly DocSlot[] => docSlotsOf(state.doc),
      apply(tr, prev): readonly DocSlot[] {
        return tr.docChanged ? docSlotsOf(tr.doc) : prev
      }
    },
    props: {
      // 鼠标点选、拖选，以及浏览器建好 DOM 选区后 ProseMirror 读回时都会经过这里。
      createSelectionBetween(view, $anchor, $head) {
        const slots = liveTextSlots.getState(view.state)
        if (slots === undefined || slots.length === 0) return null
        return adjustedSelection(view, slots, $anchor.pos, $head.pos)
      },
      handleDOMEvents: {
        mousedown(view: EditorView, event: MouseEvent) {
          press =
            event.button === 0 && onProseText(view, event.target)
              ? { x: event.clientX, y: event.clientY, shift: event.shiftKey, moved: false }
              : null
          return false
        },
        mousemove(view: EditorView, event: MouseEvent) {
          if (press === null) return false
          if (event.buttons === 0) {
            press = null
            return false
          }
          if (
            !press.moved &&
            (Math.abs(event.clientX - press.x) > 1 || Math.abs(event.clientY - press.y) > 1)
          ) {
            press.moved = true
          }
          return false
        },
        mouseup(view: EditorView, _event: MouseEvent) {
          const state = press
          press = null
          if (state === null || !state.moved || state.shift) return false
          const selection = view.state.selection
          if (!(selection instanceof TextSelection) || selection.empty) return false
          const doc = view.dom.ownerDocument
          if (domSelectionRegion(doc, view.dom).owner !== 'pm') return false
          const dom = doc.getSelection()
          if (dom === null || dom.isCollapsed) return false
          // ProseMirror 的 MouseDown 在位移 ≤8px 时会把松手当单击，重新选中按下点。
          // 不能拦 mouseup：那会留下它的移动监听，下一次在只读区拖选会被
          // preventDefault 掉。让它自己收尾，再在下一轮任务里把选区放回去。
          const kept = selection
          const at = view.state.doc
          setTimeout(() => {
            if (view.isDestroyed || view.state.doc !== at) return
            if (view.state.selection.eq(kept)) return
            view.dispatch(view.state.tr.setSelection(kept))
          }, 0)
          return false
        }
      }
    }
  })
}

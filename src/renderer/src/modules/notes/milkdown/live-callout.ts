// 提示块（callout）在实时档里的两条入口。
//
// 1. 字面语法：引用里第一段段首出现 `[!note]`（`[` 后可带空格，`［！note］`
//    这类输入法全角写法也认），就把记号收成 kind=c 的源码占位，标题留在占位后。
//    • 键入走 live-inputs 的 InputRule（含输入法 compositionend 重跑）；
//    • 粘贴 / 程序化一次提交走 appendTransaction 兜底。
//    转换后段落以 SOURCE_MARK 开头，天然不会二次命中。
// 2. 联动菜单：在引用第一段打 `[`，光标旁弹出五种提示块，和源码档的
//    `calloutCompletion`（editor-marks.ts）同一个触发条件、同一套标签和图标。
//    菜单挂在编辑区外层的浮层上，坐标用 view.coordsAtPos 现算。

import { Plugin } from '@milkdown/prose/state'
import { TextSelection, type EditorState } from '@milkdown/prose/state'
import type { EditorView } from '@milkdown/prose/view'
import { CALLOUT_ICON, CALLOUT_KINDS, type CalloutKind } from '../../../lib/markdown'
import { SOURCE_MARK } from './source-marks'
import { textSlotsOf } from './source-slots'

/** 段首提示块字面：允许 `[ !note]` 的空格和输入法全角括号/感叹号。 */
export const CALLOUT_LITERAL_RE =
  /^[ \t]*[\[［【][ \t]*[!！][ \t]*(NOTE|TIP|IMPORTANT|WARNING|CAUTION)[ \t]*[\]］】](.*)$/i

export interface ParsedCallout {
  kind: CalloutKind
  /** 段首到 `]` 的长度（含前导空白 / 全角括号），写回时用 ASCII 记号替换这一段。 */
  markerLength: number
  /** `]` 后面的标题文字（可能为空，保留原样）。 */
  rest: string
}

/** 解析段首提示块字面；不是提示块返回 null。 */
export function parseCalloutLiteral(text: string): ParsedCallout | null {
  const match = CALLOUT_LITERAL_RE.exec(text)
  if (match === null) return null
  const kind = (match[1] ?? '').toLowerCase() as CalloutKind
  const rest = match[2] ?? ''
  return { kind, markerLength: match[0].length - rest.length, rest }
}

/** 提示块的源码占位；与 source-marks / source-slots 的 c 类同一套格式。 */
export function calloutSlotText(kind: CalloutKind): string {
  return `${SOURCE_MARK}c0${SOURCE_MARK}[!${kind.toUpperCase()}]${SOURCE_MARK}`
}

/**
 * 粘贴的兜底：粘贴事务不经过 InputRule，这里把「引用第一段、段首是字面提示块」
 * 收成占位，光标仍跟着原位置走。
 */
const FALLBACK_META = 'liveCalloutFallback'

export function liveCalloutFallback(): Plugin {
  return new Plugin({
    appendTransaction(transactions, _oldState, state) {
      if (!transactions.some((tr) => tr.docChanged)) return null
      if (transactions.some((tr) => tr.getMeta(FALLBACK_META) !== undefined)) return null
      // 只接粘贴：键入（含输入法、一次提交多个字符）由 InputRule 处理；
      // 不把「文档里原本就有的字面」在别的编辑事务里顺手改掉。
      if (!transactions.some((tr) => tr.getMeta('paste') === true)) return null

      const { selection } = state
      if (!selection.empty) return null
      const $from = selection.$from
      if ($from.parent.type.name !== 'paragraph') return null
      if ($from.depth < 2) return null
      if ($from.node($from.depth - 1).type.name !== 'blockquote') return null
      if ($from.index($from.depth - 1) !== 0) return null
      // 行内代码里的 [ !note] 是字面，不收。
      const firstNode = state.doc.resolve($from.start()).nodeAfter
      if (firstNode?.marks.some((mark) => mark.type.spec.code) === true) return null

      const parsed = parseCalloutLiteral($from.parent.textContent)
      if (parsed === null) return null

      const from = $from.start()
      const markerEnd = from + parsed.markerLength
      const slot = calloutSlotText(parsed.kind)
      const tr = state.tr.insertText(slot, from, markerEnd)
      tr.removeMark(from, from + slot.length)
      // 光标跟着原位置走；万一落在被替换的记号里，就放到占位之后。
      const mapped = tr.mapping.map($from.pos, 1)
      tr.setSelection(TextSelection.create(tr.doc, Math.max(mapped, from + slot.length)))
      tr.setMeta(FALLBACK_META, true)
      return tr
    }
  })
}

export interface LiveCalloutMenuOptions {
  /** 正文那层（.notes-milk），浮层挂在这里。 */
  root: HTMLElement
  /** 五种提示块的本地化标签；不传就用 kind 首字母大写。 */
  label?: (kind: CalloutKind) => string
}

/** 菜单触发条件：引用第一段段首的 `[` / `[!` / `[!no`（与源码档同一口径）。 */
export function calloutMenuQuery(state: EditorState): { from: number; query: string } | null {
  const { selection } = state
  if (!selection.empty) return null
  const $from = selection.$from
  if ($from.parent.type.name !== 'paragraph') return null
  if ($from.depth < 2) return null
  if ($from.node($from.depth - 1).type.name !== 'blockquote') return null
  if ($from.index($from.depth - 1) !== 0) return null
  const before = $from.parent.textBetween(0, $from.parentOffset, null, '￼')
  const match = /^[ \t]*[\[［【][!！]?([A-Za-z]*)$/.exec(before)
  if (match === null) return null
  return { from: $from.start(), query: (match[1] ?? '').toLowerCase() }
}

function fallbackLabel(kind: CalloutKind): string {
  return kind.charAt(0).toUpperCase() + kind.slice(1)
}

/**
 * 提示块标题行里「能写字的那一段」的起点。
 *
 * 两种来源的卡片不一样：
 * - 源码里写的 `> [!NOTE] 标题`：整行（记号 + 标题）都收在占位 raw 里，标题在
 *   占位**内部**、紧跟隐藏的 `[!NOTE] ` 之后；
 * - 在实时档新敲的卡片：占位 raw 只有 `[!NOTE]`，标题是占位后面接着写的。
 *
 * 点图标 / 标签 / 隐藏记号时，把光标收到标题起点；点在标题文字里或之后的空白处，
 * 就照正常文字处理，别把光标硬拽到行尾（否则源码解析出来的卡片一点标题就跳到
 * 末尾的隐藏占位里，光标高度是 0，看不见）。
 */
function calloutTitleStart(state: EditorState, pos: number): number | null {
  const $pos = state.doc.resolve(pos)
  if ($pos.parent.type.name !== 'paragraph') return null
  if ($pos.depth < 2) return null
  if ($pos.node($pos.depth - 1).type.name !== 'blockquote') return null
  if ($pos.index($pos.depth - 1) !== 0) return null
  const slot = textSlotsOf($pos.parent.textContent).find(
    (entry) => entry.kind === 'c' && entry.from === 0
  )
  if (slot === undefined) return null
  const rawTitle = slot.raw.replace(/^\[![^\]]+\][ \t]*/, '')
  const titleFrom = rawTitle !== '' ? slot.innerTo - rawTitle.length : slot.to
  return $pos.start() + titleFrom
}

class CalloutMenuView {
  private readonly layer: HTMLDivElement
  private readonly menu: HTMLDivElement
  private readonly label: (kind: CalloutKind) => string
  private buttons: HTMLButtonElement[] = []
  private kinds: CalloutKind[] = []
  private active = 0
  private open = false
  private from = 0
  private query = ''

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (!this.open) return
    if (event.isComposing || event.keyCode === 229) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      event.stopPropagation()
      this.move(event.key === 'ArrowDown' ? 1 : -1)
      return
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault()
      event.stopPropagation()
      const kind = this.kinds[this.active]
      if (kind !== undefined) this.accept(kind)
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      this.hide()
    }
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (!this.open) return
    const target = event.target
    if (target instanceof Node && this.menu.contains(target)) return
    if (target instanceof Node && this.view.dom.contains(target)) return
    this.hide()
  }

  private readonly onScroll = (): void => {
    if (this.open) this.place()
  }

  constructor(
    private readonly view: EditorView,
    private readonly options: LiveCalloutMenuOptions
  ) {
    this.label = options.label ?? fallbackLabel
    this.layer = document.createElement('div')
    this.layer.className = 'live-callout-layer'
    this.menu = document.createElement('div')
    this.menu.className = 'live-callout-menu'
    this.menu.hidden = true
    this.layer.append(this.menu)
    options.root.append(this.layer)

    document.addEventListener('keydown', this.onKeyDown, true)
    document.addEventListener('pointerdown', this.onPointerDown, true)
    window.addEventListener('scroll', this.onScroll, true)
    window.addEventListener('resize', this.onScroll)
    this.refresh()
  }

  update(): void {
    this.refresh()
  }

  destroy(): void {
    document.removeEventListener('keydown', this.onKeyDown, true)
    document.removeEventListener('pointerdown', this.onPointerDown, true)
    window.removeEventListener('scroll', this.onScroll, true)
    window.removeEventListener('resize', this.onScroll)
    this.layer.remove()
  }

  private refresh(): void {
    if (this.view.composing) {
      this.hide()
      return
    }
    const hit = calloutMenuQuery(this.view.state)
    if (hit === null) {
      this.hide()
      return
    }
    const kinds = CALLOUT_KINDS.filter((kind) => {
      const q = hit.query
      return (
        q === '' ||
        kind.startsWith(q) ||
        this.label(kind).toLowerCase().includes(q)
      )
    })
    if (kinds.length === 0) {
      this.hide()
      return
    }
    if (
      !this.open ||
      this.query !== hit.query ||
      kinds.length !== this.kinds.length ||
      kinds.some((kind, index) => kind !== this.kinds[index])
    ) {
      this.query = hit.query
      this.from = hit.from
      this.kinds = kinds
      this.active = 0
      this.render()
    } else {
      this.from = hit.from
    }
    this.show()
  }

  private render(): void {
    this.buttons = this.kinds.map((kind, index) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'live-callout-item'
      button.dataset.kind = kind

      const icon = document.createElement('i')
      icon.className = `fa-solid ${CALLOUT_ICON[kind]}`
      const label = document.createElement('span')
      label.className = 'live-callout-item-label'
      label.textContent = this.label(kind)
      const key = document.createElement('span')
      key.className = 'live-callout-item-key'
      key.textContent = `[!${kind.toUpperCase()}]`
      button.append(icon, label, key)

      button.addEventListener('mousedown', (event) => event.preventDefault())
      button.addEventListener('click', () => this.accept(kind))
      button.addEventListener('pointerenter', () => {
        this.active = index
        this.paint()
      })
      return button
    })
    this.menu.replaceChildren(...this.buttons)
    this.paint()
  }

  private paint(): void {
    this.buttons.forEach((button, index) => {
      button.dataset.active = index === this.active ? 'true' : 'false'
    })
  }

  private move(delta: number): void {
    if (this.kinds.length === 0) return
    this.active = (this.active + delta + this.kinds.length) % this.kinds.length
    this.paint()
  }

  private show(): void {
    this.menu.hidden = false
    this.open = true
    this.place()
  }

  private hide(): void {
    this.open = false
    this.menu.hidden = true
    this.kinds = []
    this.buttons = []
    this.query = ''
    this.active = 0
  }

  private place(): void {
    if (this.menu.hidden) return
    let coords: { left: number; top: number; bottom: number } = { left: 0, top: 0, bottom: 0 }
    try {
      const rect = this.view.coordsAtPos(this.view.state.selection.from)
      coords = { left: rect.left, top: rect.top, bottom: rect.bottom }
    } catch {
      // jsdom / 无布局环境下拿不到矩形，菜单仍然可以显示（单测只测状态与 DOM）。
    }
    const root = this.options.root.getBoundingClientRect()
    const width = this.menu.offsetWidth
    const height = this.menu.offsetHeight
    const maxLeft = Math.max(8, this.options.root.clientWidth - width - 8)
    const left = Math.min(Math.max(8, coords.left - root.left), maxLeft)
    // 光标在屏幕下半截时放到上面，别让菜单被窗口底边切掉。
    const below = coords.bottom - root.top + 4
    const above = coords.top - root.top - height - 4
    const top = coords.bottom + height + 8 > window.innerHeight ? Math.max(4, above) : below
    this.menu.style.left = `${Math.round(left)}px`
    this.menu.style.top = `${Math.round(top)}px`
  }

  private accept(kind: CalloutKind): void {
    const state = this.view.state
    const { selection } = state
    if (!selection.empty) {
      this.hide()
      return
    }
    const hit = calloutMenuQuery(state)
    if (hit === null || hit.from !== this.from) {
      this.hide()
      return
    }
    const slot = calloutSlotText(kind)
    const tr = state.tr.insertText(slot, hit.from, selection.from)
    // 输入时若带着粗体 / 斜体，占位不该继承这些记号，否则源码写出 `**[!NOTE]**`。
    tr.removeMark(hit.from, hit.from + slot.length)
    tr.setSelection(TextSelection.create(tr.doc, hit.from + slot.length))
    this.view.dispatch(tr)
    this.view.focus()
    this.hide()
  }
}

/** 实时档 `[` 联动菜单；同时守住卡片标题行的光标，别落进隐藏的占位里。 */
export function liveCalloutPlugin(options: LiveCalloutMenuOptions): Plugin {
  return new Plugin({
    view: (view) => new CalloutMenuView(view, options),
    props: {
      handleDOMEvents: {
        mousedown(view: EditorView, event: MouseEvent) {
          if (event.button !== 0) return false
          const target = event.target
          if (!(target instanceof Element)) return false
          const header = target.closest('.md-callout-hd')
          if (header === null || !view.dom.contains(header)) return false
          // 图标 / 标签是 contenteditable=false 的装饰，隐藏记号也不是可读的文字；
          // 点这些地方时手动把光标收到标题起点再聚焦，用户才看得到光标。点在标题
          // 文字里（或标题之后的空白）就完全交给 ProseMirror，和普通文字一样落点。
          const at = view.posAtCoords({ left: event.clientX, top: event.clientY })
          let titleStart = at === null ? null : calloutTitleStart(view.state, at.pos)
          if (titleStart === null) {
            try {
              titleStart = calloutTitleStart(view.state, view.posAtDOM(header, 0))
            } catch {
              titleStart = null
            }
          }
          if (titleStart === null) return false
          const onDecoration = target.closest('.md-callout-label') !== null || target.tagName === 'I'
          if (at !== null && at.pos >= titleStart && !onDecoration) return false
          event.preventDefault()
          view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, titleStart)))
          view.focus()
          return true
        }
      }
    },
    appendTransaction(_transactions, _oldState, state) {
      if (!state.selection.empty) return null
      const titleStart = calloutTitleStart(state, state.selection.from)
      if (titleStart === null || state.selection.from >= titleStart) return null
      // 点在卡片空白处 / Home / 方向键把光标算到了隐藏记号里：收到标题起点。
      return state.tr.setSelection(TextSelection.create(state.doc, titleStart))
    }
  })
}

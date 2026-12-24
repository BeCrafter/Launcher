// 实时档的块手柄、选中浮条和链接编辑。
//
// 三个都挂在编辑器外层的一块浮层上（`.notes-live-chrome`），位置用内容坐标写进
// `transform`，与源码档的 `.cm-block-handle` / `.cm-selection-bubble` 同一套视觉。
// 块菜单仍复用源码档那一个：实时档的块手柄只负责「这是哪一块」，菜单里的动作
// 照旧走隐藏的源码编辑器，两档的结果因此是同一份改写。
//
// 手柄的停留 / 滑动与 Milkdown 的 BlockService 一致：指针离开正文或落到空处时
// 不收起，停在最后一块上；换块时由 CSS 过渡滑过去。折叠入口只在标题首行的
// 胶囊右侧出（预览档标题前那枚 H 层级标不会再叠加到实时档）。
//
// 链接是唯一不经过源码档的：Milkdown 的 link 是真正的 ProseMirror 记号，
// 选中文字后的「链接」按钮和悬停链接时的浮层直接改这一份记号（写回时序列化成
// `[文字](地址)`），和 Milkdown 自带的 LinkTooltip 一样：输入框回车确认、Esc 取消、
// 点外面收起；悬停浮层里可以改地址、移除链接、点地址复制。

import type { EditorView } from '@milkdown/prose/view'
import type { Mark, Node as ProseNode } from '@milkdown/prose/model'
import { Plugin, PluginKey } from '@milkdown/prose/state'
import { sanitizeLinkHref } from '@milkdown/kit/preset/commonmark'
import { getCurrentLang, makeT } from '../../../i18n'
import { iconNode } from '../../../lib/icon-dom'
import type { IconName } from '../../../lib/icon-paths'
import { blockIcon, caretIcon, dragIcon, headingText } from '../../../lib/block-icons'
import {
  narrowestBlockAtLine,
  parseMarkdownBlocks,
  type MarkdownBlock
} from '../../../lib/markdown-blocks'
import { liveDragAnchors, liveDropAt, liveDropLineY, liveMoveTarget } from '../../../lib/live-drag'
import { locatorOf, type BlockLocator, type BlockMoveTarget } from '../../../lib/block-move'
import { showToast, openExternal } from '../../../lib/utils'
import type { MilkAction } from './commands'
import { sourceLineMap, sourceLineAt, type MappedLine } from './source-edit'
import { docSlotsOf, slotAround, type DocSlot } from './source-slots'
import { domSelectionRegion } from './live-selection-owner'

export interface LiveChromeOptions {
  /** 正文那层（`.notes-milk`）。浮层挂在这里，位置用它的内容坐标。 */
  root: HTMLElement
  /** 正文源码，不含前言。 */
  body(): string
  /** 前言行数。正文第 0 行在整篇里是第 prefix 行。 */
  prefixLines(): number
  /** 打开源码档那一个块菜单。`line` 是整篇源码行。 */
  openBlockMenu(block: MarkdownBlock, anchor: DOMRect, line: number): void
  /** 走源码档同一条块移动命令。 */
  moveBlock(source: BlockLocator, target: BlockMoveTarget): void
  /** 选中浮条的行内格式，仍走底栏同一套命令。 */
  runAction(action: MilkAction): boolean
  /**
   * 悬停的块能折叠时，在胶囊右侧画一个折叠按钮。
   * 返回 null 就不画（实时档目前只有标题能折，见 live-fold.ts）。
   */
  fold?(block: MarkdownBlock): { folded: boolean; toggle(): void } | null
}

/** 选中浮条上的一排按钮，与源码档那一条完全同序（加粗 / 斜体 / 删除线 / 高亮 / 代码 / 链接 / 上下标 / 清除）。 */
const BUBBLE_ACTIONS: { id: string; icon: IconName; labelKey: string; action?: MilkAction }[] = [
  { id: 'bold', icon: 'bold', labelKey: 'notes.fmt.bold', action: { kind: 'mark', name: 'bold' } },
  { id: 'italic', icon: 'italic', labelKey: 'notes.fmt.italic', action: { kind: 'mark', name: 'italic' } },
  { id: 'strike', icon: 'strikethrough', labelKey: 'notes.fmt.strike', action: { kind: 'mark', name: 'strike' } },
  { id: 'highlight', icon: 'highlighter', labelKey: 'notes.fmt.highlight', action: { kind: 'wrap', before: '==' } },
  { id: 'code', icon: 'code', labelKey: 'notes.fmt.code', action: { kind: 'mark', name: 'code' } },
  { id: 'link', icon: 'link', labelKey: 'notes.fmt.link' },
  { id: 'sub', icon: 'subscript', labelKey: 'notes.fmt.sub', action: { kind: 'wrap', before: '~' } },
  { id: 'sup', icon: 'superscript', labelKey: 'notes.fmt.sup', action: { kind: 'wrap', before: '^' } },
  { id: 'clear', icon: 'eraser', labelKey: 'notes.fmt.clear', action: { kind: 'clear' } }
]

const PILL_HEIGHT = 26
/**
 * 手柄左缘到正文的距离，读 `--notes-handle-gutter`（14px 左缘 + 78px 槽 = 正文仍在 92px）。
 * 胶囊加宽、和折叠三角拉开之后，字不右移。宽度见 notes.css 的 `.cm-block-*`。
 */
function pillLeft(root: HTMLElement): number {
  const value = Number.parseFloat(getComputedStyle(root).getPropertyValue('--notes-handle-gutter'))
  return Number.isFinite(value) ? -value : -78
}
/**
 * 悬停底和字之间的留白。正文节点没有内边距，联合矩形会贴着字。
 *
 * 右侧没有控件，各块都留 12px。上下不能照标题那么多：列表项之间只有 3px，
 * 段落之间、段落到引用卡片都是 6px，再扩 8px 会涂到下一行字上。行高已经在字的
 * 上下留了半行距，贴边的是左右，所以非标题上下只留 2px。
 *
 * 标题左侧只留 4px。折叠三角在正文左缘外，再往左铺就会把三角泡进底色。
 * 列表项左侧不写死：勾选框、圆点、序号和文字的空隙不一样，左缘放在标记右缘和
 * 文字左缘的正中间。量不到标记时才退回 6px。
 * 段落左侧没有标记，胶囊右缘在正文外 18px，留 8px。
 */
const WASH_PAD_RIGHT = 12
const HEADING_WASH_PAD_LEFT = 4
const HEADING_WASH_PAD_Y = 8
const LIST_WASH_PAD_LEFT = 6
const BLOCK_WASH_PAD_LEFT = 8
const BLOCK_WASH_PAD_Y = 2

/** 自己已经是一张卡片的块。悬停底再铺一层，会落到卡片外面那条空行上。 */
const NO_WASH_KIND = new Set<MarkdownBlock['kind']>([
  'quote',
  'callout',
  'fence',
  'diagram',
  'embed',
  'math',
  'table',
  'media',
  'details',
  'align'
])

function washOutset(kind: MarkdownBlock['kind']): { left: number; right: number; y: number } {
  if (kind === 'heading') return { left: HEADING_WASH_PAD_LEFT, right: WASH_PAD_RIGHT, y: HEADING_WASH_PAD_Y }
  if (kind === 'listItem') return { left: LIST_WASH_PAD_LEFT, right: WASH_PAD_RIGHT, y: BLOCK_WASH_PAD_Y }
  return { left: BLOCK_WASH_PAD_LEFT, right: WASH_PAD_RIGHT, y: BLOCK_WASH_PAD_Y }
}

interface ChromeData {
  doc: ProseNode
  body: string
  lines: string[]
  /** 整篇（含前言）的行：块菜单 / 拖动落点按整篇坐标算。 */
  fullLines: string[]
  blocks: MarkdownBlock[]
  map: MappedLine[]
}

interface ShownBox {
  el: HTMLElement
  rect: DOMRect
  /** 是预览画出来的只读块（表格 / 围栏 / 媒体）—— 不给它铺悬停底色。 */
  widget: boolean
}

/**
 * 一个链接编辑框的状态。`from/to` 是文档里的链接文字范围；`mark` 为空表示新加。
 */
interface LinkTarget {
  from: number
  to: number
  mark: Mark | null
}

const chromeKey = new PluginKey('live-chrome')

export function liveChromePlugin(options: LiveChromeOptions): Plugin {
  return new Plugin({
    key: chromeKey,
    view: (view) => new LiveChrome(view, options)
  })
}

class LiveChrome {
  private readonly view: EditorView
  private readonly options: LiveChromeOptions
  private readonly chrome: HTMLDivElement
  /** 悬停底色层：独立于 z-index:1000 的浮条层，画在正文和语言菜单等控件下方。 */
  private readonly washLayer: HTMLDivElement
  private readonly handle: HTMLDivElement
  private pill!: HTMLDivElement
  private badge!: HTMLSpanElement
  private caretSlot!: HTMLSpanElement
  private readonly wash: HTMLElement[] = []
  private readonly bubble: HTMLDivElement
  private readonly bubbleButtons = new Map<string, HTMLButtonElement>()
  private readonly dropLine: HTMLDivElement
  private readonly linkTip: HTMLDivElement
  private readonly linkEdit: HTMLDivElement
  private readonly linkInput: HTMLInputElement
  private readonly removeButton: HTMLButtonElement
  private readonly t: (key: string) => string

  private dataCache: ChromeData | null = null
  private hover: { block: MarkdownBlock; line: number } | null = null
  private lastPoint: { x: number; y: number } | null = null
  private pressCleanup: (() => void) | null = null
  private dragging = false
  private linkTarget: LinkTarget | null = null
  private editOutside: ((event: PointerEvent) => void) | null = null
  private tipTimer: ReturnType<typeof setTimeout> | null = null
  private tipHideTimer: ReturnType<typeof setTimeout> | null = null
  private tipAnchor: HTMLAnchorElement | null = null
  /** 主键是否按在正文里（拖选中）：拖的过程中浮条先不出现。 */
  private pointerDown = false
  private readonly unlisten: (() => void)[] = []
  private destroyed = false

  constructor(view: EditorView, options: LiveChromeOptions) {
    this.view = view
    this.options = options
    this.t = makeT(getCurrentLang())

    this.washLayer = document.createElement('div')
    this.washLayer.className = 'notes-live-wash'
    options.root.prepend(this.washLayer)

    this.chrome = document.createElement('div')
    this.chrome.className = 'notes-live-chrome'
    options.root.append(this.chrome)

    this.handle = this.buildHandle()
    this.bubble = this.buildBubble()
    this.dropLine = document.createElement('div')
    this.dropLine.className = 'cm-block-drop-line'
    this.dropLine.hidden = true
    this.linkTip = this.buildLinkTip()
    this.linkEdit = document.createElement('div')
    this.linkEdit.className = 'live-link-edit'
    this.linkEdit.hidden = true
    this.linkInput = document.createElement('input')
    this.linkInput.className = 'live-link-input'
    this.linkInput.type = 'text'
    this.linkInput.spellcheck = false
    this.linkInput.placeholder = this.t('notes.link.placeholder')
    this.linkInput.setAttribute('aria-label', this.t('notes.link.placeholder'))
    this.removeButton = this.button('fa-link-slash', this.t('notes.link.remove'))
    this.removeButton.classList.add('live-link-remove')
    const confirm = this.button('fa-check', this.t('notes.link.edit'))
    confirm.classList.add('live-link-confirm')
    this.linkEdit.append(this.linkInput, confirm, this.removeButton)
    this.chrome.append(this.handle, this.bubble, this.dropLine, this.linkTip, this.linkEdit)

    this.bindInput()
    this.bindEditor()
    this.updateBubble()
  }

  // ── DOM ────────────────────────────────────────────────────────────────

  private buildHandle(): HTMLDivElement {
    const handle = document.createElement('div')
    handle.className = 'cm-block-handle cm-block-handle-hidden'
    const pill = document.createElement('div')
    pill.className = 'cm-block-pill'
    const badge = document.createElement('span')
    badge.className = 'cm-block-type'
    const grip = document.createElement('span')
    grip.className = 'cm-block-grip'
    grip.append(dragIcon())
    pill.append(badge, grip)
    // 折叠按钮的槽位对所有块都保留 —— 胶囊的 x 因此恒定（与源码档同一做法）。
    const caretSlot = document.createElement('span')
    caretSlot.className = 'cm-block-caret-slot'
    handle.append(pill, caretSlot)
    this.pill = pill
    this.badge = badge
    this.caretSlot = caretSlot

    pill.addEventListener('pointerdown', (event) => this.beginPress(event))
    // 点按在松手时开菜单；拖过 4px 之后这次松手算移动，不再开菜单。
    pill.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
    })
    return handle
  }

  private buildBubble(): HTMLDivElement {
    const bubble = document.createElement('div')
    bubble.className = 'cm-selection-bubble'
    bubble.hidden = true
    for (const item of BUBBLE_ACTIONS) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'cm-bubble-btn'
      button.dataset.action = item.id
      button.title = this.t(item.labelKey)
      button.setAttribute('aria-label', button.title)
      button.setAttribute('aria-pressed', 'false')
      button.append(iconNode(item.icon, 15))
      this.bubbleButtons.set(item.id, button)
      // 按下不抢焦点，选区才不会在命令执行前塌掉。
      button.addEventListener('pointerdown', keepEvent)
      button.addEventListener('mousedown', keepEvent)
      button.addEventListener('click', (event) => {
        event.preventDefault()
        event.stopPropagation()
        if (item.action !== undefined) {
          this.options.runAction(item.action)
        } else {
          this.toggleLink()
        }
      })
      bubble.append(button)
    }
    bubble.addEventListener('pointerdown', keepEvent)
    return bubble
  }

  private buildLinkTip(): HTMLDivElement {
    const tip = document.createElement('div')
    tip.className = 'live-link-tip'
    tip.hidden = true
    tip.addEventListener('pointerenter', () => this.cancelTipHide())
    tip.addEventListener('pointerleave', () => this.scheduleTipHide())
    return tip
  }

  private button(icon: string, title: string): HTMLButtonElement {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'cm-bubble-btn'
    button.title = title
    button.setAttribute('aria-label', title)
    const i = document.createElement('i')
    i.className = `fa-solid ${icon}`
    i.setAttribute('aria-hidden', 'true')
    button.append(i)
    return button
  }

  // ── 事件 ───────────────────────────────────────────────────────────────

  private bindEditor(): void {
    const onMove = (event: PointerEvent): void => {
      if (this.destroyed || this.dragging) return
      const target = event.target as Element | null
      if (
        target?.closest(
          '.cm-block-handle, .cm-selection-bubble, .live-link-tip, .live-link-edit, .language-picker, .live-callout-menu'
        ) !== null
      ) {
        return
      }
      this.lastPoint = { x: event.clientX, y: event.clientY }
      this.pointerMove(event)
    }
    const onLeave = (): void => {
      // 与 Milkdown 的 BlockService 一致：指针离开正文只忘掉位置，手柄留在最后一处。
      // 下次移到别的块时，已有的 transform 过渡会把它从那儿滑过去。
      this.lastPoint = null
      this.scheduleTipHide()
    }
    const onScroll = (): void => {
      // 手柄 / 浮条用的是内容坐标；滚动后按当前几何重新落位，而不是收起来。
      this.relocate()
      this.hideLinkTip()
      this.updateBubble()
    }
    /**
     * 实时档里点链接默认是落光标（要能接着改链接文字）。想直接打开时按住
     * ⌘ / Ctrl 点，和编辑器里「打开链接」的惯例一致；悬停浮层里也有一枚
     * 「在浏览器打开」按钮，鼠标用户不用记快捷键。
     */
    const onLinkClick = (event: MouseEvent): void => {
      if (!event.metaKey && !event.ctrlKey) return
      const anchor = (event.target as Element | null)?.closest('a')
      if (!(anchor instanceof HTMLAnchorElement)) return
      const href = sanitizeLinkHref(anchor.getAttribute('href') ?? '')
      if (href === '') return
      event.preventDefault()
      event.stopPropagation()
      openExternal(href)
    }
    this.view.dom.addEventListener('pointermove', onMove)
    this.view.dom.addEventListener('pointerleave', onLeave)
    this.view.dom.addEventListener('click', onLinkClick, true)
    const scroller = this.view.dom.closest('.notes-preview')
    scroller?.addEventListener('scroll', onScroll, { passive: true })
    const focus = (): void => this.updateBubble()
    // 拖选时浮条不跟手出现：它可能正好落在指针下方（正文顶到栏顶时浮条
    // 会改画到选区下面），松手就落在按钮上，编辑器收不到这次 release。
    // 等到松手之后（选区已经落定）再按最终选区摆出来。
    const onPointerDown = (event: PointerEvent): void => {
      if (event.button !== 0) return
      const target = event.target as Element | null
      if (
        target?.closest('.cm-selection-bubble, .cm-block-handle, .live-link-tip, .live-link-edit') !==
        null
      ) {
        return
      }
      this.pointerDown = true
      this.updateBubble()
    }
    const onPointerUp = (): void => {
      if (!this.pointerDown) return
      this.pointerDown = false
      this.updateBubble()
    }
    const onBlur = (): void => {
      this.pointerDown = false
      this.updateBubble()
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('pointerup', onPointerUp, true)
    document.addEventListener('pointercancel', onPointerUp, true)
    window.addEventListener('blur', onBlur)
    document.addEventListener('selectionchange', focus)
    document.addEventListener('focusin', focus)
    document.addEventListener('focusout', focus)
    this.unlisten.push(() => {
      this.view.dom.removeEventListener('pointermove', onMove)
      this.view.dom.removeEventListener('pointerleave', onLeave)
      this.view.dom.removeEventListener('click', onLinkClick, true)
      scroller?.removeEventListener('scroll', onScroll)
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('pointerup', onPointerUp, true)
      document.removeEventListener('pointercancel', onPointerUp, true)
      window.removeEventListener('blur', onBlur)
      document.removeEventListener('selectionchange', focus)
      document.removeEventListener('focusin', focus)
      document.removeEventListener('focusout', focus)
    })
  }

  private pointerMove(event: PointerEvent): void {
    // 有选区时手柄让位给浮条（与源码档同一条规则）。
    if (!this.view.state.selection.empty) {
      this.hideHandle()
      this.trackLink(event)
      return
    }
    // 没命中块时不收手柄：让它停在最后一块上，等指针移到下一块再滑过去。
    this.hoverAt(event.clientX, event.clientY)
    this.trackLink(event)
  }

  /** 指针下是哪一块就把手柄挪过去；不在任何块上就保持原样。 */
  private hoverAt(x: number, y: number): void {
    // 图片段落没有文字，行映射会把它算到前面那条空行上。空行只属于外层标题，
    // 手柄和底色就跟着整节走。指针其实在组件盒上时，底色只能盖住这个盒。
    const frame = mediaFrameAt(this.view.dom, x, y)
    const hit = this.view.posAtCoords({ left: x, top: y })
    if (hit === null) {
      this.hideLinkTip()
      if (frame !== null) this.paintFrameWash(frame)
      return
    }
    const data = this.data()
    const line = sourceLineAt(this.view.state.doc, data.lines, hit.pos) + this.options.prefixLines()
    const block = narrowestBlockAtLine(data.blocks, line)
    if (block === null || block.kind === 'frontmatter') {
      this.hideLinkTip()
      if (frame !== null) this.paintFrameWash(frame)
      return
    }
    this.showHandle(block, line, frame)
  }

  /**
   * 按最新几何重新摆手柄。指针还在正文里时按指针位置找块（滚动后指针下可能
   * 已经换成另一块）；指针已经离开时，把最后那一块粘在原处，滚动也跟着走。
   */
  private relocate(): void {
    if (this.hover === null) return
    if (this.lastPoint !== null) {
      this.hoverAt(this.lastPoint.x, this.lastPoint.y)
      return
    }
    // 指针已经离开：按记住的那一行在当前文档里重新认一次块（块可能已被挪动）。
    const data = this.data()
    const block = narrowestBlockAtLine(data.blocks, this.hover.line)
    if (block !== null && block.kind !== 'frontmatter') this.showHandle(block, this.hover.line)
  }

  // ── 数据 / 位置 ────────────────────────────────────────────────────────

  private data(): ChromeData {
    const cached = this.dataCache
    // 文档没变就不再去读一遍源码：pointermove 每帧都会走到这里。
    if (cached !== null && cached.doc === this.view.state.doc) return cached
    const body = this.options.body()
    const lines = body.split('\n')
    const prefix = Math.max(0, this.options.prefixLines())
    const fullLines = [...Array.from({ length: prefix }, () => ''), ...lines]
    const next: ChromeData = {
      doc: this.view.state.doc,
      body,
      lines,
      fullLines,
      blocks: parseMarkdownBlocks(fullLines.join('\n')),
      map: sourceLineMap(this.view.state.doc, lines)
    }
    this.dataCache = next
    return next
  }

  /** 块的第一行在文档里对到的元素；预览画的只读块退回它前面那张 widget。 */
  private boxOf(fullLine: number, data = this.data()): ShownBox | null {
    const bodyLine = fullLine - this.options.prefixLines()
    let entry = data.map.find((item) => item.line === bodyLine)
    if (entry === undefined) entry = data.map.find((item) => item.line >= bodyLine)
    if (entry === undefined) entry = data.map[data.map.length - 1]
    if (entry === undefined) return null
    const node = this.view.nodeDOM(entry.from)
    if (!(node instanceof HTMLElement)) return null
    if (node.getBoundingClientRect().height > 0) return { el: node, rect: node.getBoundingClientRect(), widget: false }
    for (const sibling of [node.previousElementSibling, node.nextElementSibling]) {
      if (sibling instanceof HTMLElement && isLiveWidget(sibling)) {
        return { el: sibling, rect: sibling.getBoundingClientRect(), widget: true }
      }
    }
    let parent = node.parentElement
    while (parent !== null && parent !== this.view.dom) {
      if (isLiveWidget(parent)) return { el: parent, rect: parent.getBoundingClientRect(), widget: true }
      parent = parent.parentElement
    }
    return null
  }

  private showHandle(block: MarkdownBlock, line: number, frame: HTMLElement | null = null): void {
    const shown = this.boxOf(block.from)
    if (shown === null) return
    this.hover = { block, line }
    this.badge.replaceChildren(
      block.kind === 'heading' ? document.createTextNode(headingText(block.level)) : blockIcon(block)
    )
    this.pill.title = this.t('notes.editor.dragBlock')
    this.paintCaret(block, line, shown.el)
    const direct = getComputedStyle(shown.el).lineHeight
    const lineHeight = Number.parseFloat(direct)
    const row = Number.isFinite(lineHeight) && lineHeight > 0 ? Math.min(lineHeight, shown.rect.height) : 22
    const top = shown.widget
      ? shown.rect.top - this.rootRect().top + 2
      : shown.rect.top - this.rootRect().top + (row - PILL_HEIGHT) / 2
    this.handle.style.transform = `translate(${pillLeft(this.options.root)}px, ${top.toFixed(1)}px)`
    this.handle.classList.remove('cm-block-handle-hidden')
    // 媒体自己的块不铺底（卡片已经有描边）。指针在图片 / 视频 / PDF 上、
    // 行号却落到外层标题或列表项时，不能把整节涂掉，只留组件盒这一圈。
    if (frame !== null && block.kind !== 'media') this.paintFrameWash(frame)
    else this.paintWash(block)
  }

  /**
   * 折叠按钮只画在块的首行（与源码档一致）。实时档只有标题能折，
   * `fold` 回调返回 null 时槽位留空 —— 胶囊的 x 坐标不因此跳动。
   *
   * 还要确认这一行真的落在标题自己的节点上：引用 / 提示块里的标题在文档里是
   * 嵌套的，块行号会先对到外层引用，折叠装饰却只认顶层标题 —— 那种情况不画按钮。
   */
  private paintCaret(block: MarkdownBlock, line: number, el: HTMLElement): void {
    this.caretSlot.replaceChildren()
    if (line !== block.from || !el.classList.contains('md-h')) return
    const fold = this.options.fold?.(block) ?? null
    if (fold === null) return
    const caret = document.createElement('button')
    caret.type = 'button'
    caret.className = 'cm-block-caret'
    caret.title = this.t(fold.folded ? 'notes.editor.expand' : 'notes.editor.collapse')
    caret.setAttribute('aria-label', caret.title)
    caret.setAttribute('aria-expanded', String(!fold.folded))
    caret.append(caretIcon(fold.folded))
    const stop = (event: Event): void => {
      event.preventDefault()
      event.stopPropagation()
    }
    // 按下不抢焦点 / 不塌选区；折叠状态变了会由 React 那边重新算装饰、
    // 再走 update() -> relocate() 把这个按钮的图标翻过来。
    caret.addEventListener('pointerdown', stop)
    caret.addEventListener('mousedown', stop)
    caret.addEventListener('click', (event) => {
      stop(event)
      fold.toggle()
    })
    this.caretSlot.append(caret)
  }

  private hideHandle(): void {
    this.hover = null
    this.handle.classList.add('cm-block-handle-hidden')
    this.paintWash(null)
  }

  /** 源码档会给整块铺一层极淡底色；这里在浮层里画同样的一整块。
   *
   * 一个块可能跨很多源码行（标题带着整节、列表项带着子项）。源码档是给每一条
   * `.cm-line` 铺底色，行与行首尾相接，看着是**一整片**；这里如果按每个映射行
   * 画一个圆角小方块，就会变成一叠分开的胶囊。所以只画一个矩形：横向取这些
   * 行节点的最左 / 最右（普通段落 / 标题就是正文宽度），纵向取最上 / 最下，
   * 中间的段间距也被这一片盖住，与源码档的观感一致。再按块种类向外留一圈
   * （`washOutset`）：标题左窄，给折叠三角让位；列表项左缘放在标记和文字的正中间
   * （`listMarkerPadLeft`）；上下只留落在段间距里的那一点，再多会涂到下一块。圆角写在
   * `.md-block-wash` 上。
   *
   * 引用、提示块、代码块、表格、图表、公式、嵌入、媒体、折叠、对齐这些自己已经是
   * 一张卡片，按块种类直接不画。不能只看「第一个有高度的映射节点」：公式、图表、
   * 嵌入、被替换的表格会把源码行藏起来（高度 0），行映射于是把卡片后面那条空行算进
   * 这块的范围，灰条就画到卡片下面。引用里的段落在块模型里仍是 paragraph，DOM 落在
   * 卡片里时同样不画。空行本身也不参与铺底，免得藏起来的源码只剩一条空行可画。
   *
   * ⚠ 不要给 ProseMirror 的节点加 class —— 属性变化会被它的 DOMObserver
   * 当成一次文档改动，派发事务；`update()` 又去重画这层底色，于是
   * 事务 → 改 class → 事务，循环到主线程 100%。浮层是编辑器外面的节点，
   * 怎么改都不会被观察。 */
  private paintWash(block: MarkdownBlock | null): void {
    for (const el of this.wash) el.remove()
    this.wash.length = 0
    if (block === null || NO_WASH_KIND.has(block.kind)) return
    const data = this.data()
    const rootRect = this.rootRect()
    const prefix = this.options.prefixLines()
    const from = block.from - prefix
    const to = block.contentTo - prefix
    let left = Number.POSITIVE_INFINITY
    let right = Number.NEGATIVE_INFINITY
    let top = Number.POSITIVE_INFINITY
    let bottom = Number.NEGATIVE_INFINITY
    let first: HTMLElement | null = null
    for (const entry of data.map) {
      if (entry.line < from || entry.line >= to) continue
      const node = this.view.nodeDOM(entry.from)
      if (!(node instanceof HTMLElement)) continue
      const rect = node.getBoundingClientRect()
      if (rect.height === 0 || isBlankWashNode(node)) continue
      first ??= node
      left = Math.min(left, rect.left)
      right = Math.max(right, rect.right)
      top = Math.min(top, rect.top)
      bottom = Math.max(bottom, rect.bottom)
    }
    if (first !== null && sitsOnOwnCard(first, this.view.dom)) return
    if (!(right > left) || !(bottom > top)) return
    const pad = washOutset(block.kind)
    const padLeft =
      block.kind === 'listItem' && first !== null ? listMarkerPadLeft(first, left, pad.left) : pad.left
    const padRight = pad.right
    const padY = pad.y
    const wash = document.createElement('div')
    wash.className = 'md-block-wash'
    wash.style.left = `${left - rootRect.left - padLeft}px`
    wash.style.top = `${top - rootRect.top - padY}px`
    wash.style.width = `${right - left + padLeft + padRight}px`
    wash.style.height = `${bottom - top + padY * 2}px`
    this.washLayer.append(wash)
    this.wash.push(wash)
  }

  /** 图片 / 视频 / 音频 / PDF 的悬停底：只盖组件盒，不跟着外层标题或列表项铺开。 */
  private paintFrameWash(frame: HTMLElement): void {
    for (const el of this.wash) el.remove()
    this.wash.length = 0
    const rect = frame.getBoundingClientRect()
    if (!(rect.width > 0) || !(rect.height > 0)) return
    const rootRect = this.rootRect()
    const pad = 4
    const wash = document.createElement('div')
    wash.className = 'md-block-wash'
    wash.style.left = `${rect.left - rootRect.left - pad}px`
    wash.style.top = `${rect.top - rootRect.top - pad}px`
    wash.style.width = `${rect.width + pad * 2}px`
    wash.style.height = `${rect.height + pad * 2}px`
    this.washLayer.append(wash)
    this.wash.push(wash)
  }

  private rootRect(): DOMRect {
    return this.options.root.getBoundingClientRect()
  }

  // ── 块手柄：点一下开菜单，拖一下移动整块 ───────────────────────────────

  private beginPress(event: PointerEvent): void {
    if (event.button !== 0 || this.hover === null || this.dragging) return
    // 上一次手势没收干净（比如 pointerup 丢在窗口外）时先收掉。
    this.cleanupPress()
    // 按下不移动焦点，也不让这次手势再冒出一次 click。
    event.preventDefault()
    event.stopPropagation()
    const hover = this.hover
    const source = hover.block
    const startX = event.clientX
    const startY = event.clientY
    const root = this.options.root
    const rootRect = root.getBoundingClientRect()
    const data = this.data()
    const lines = data.fullLines
    let moved = false
    let slot: ReturnType<typeof liveDropAt> = null

    const anchors = liveDragAnchors(data.blocks, lines, source, (from) => {
      const shown = this.boxOf(from, data)
      if (shown === null) return null
      // 拖拽期间页面不滚动，直接用视口坐标：落点判定拿指针的 clientY 比，
      // 提示线本身也是 position:fixed。
      return { top: shown.rect.top, bottom: shown.rect.bottom }
    })

    const paint = (next: typeof slot): void => {
      if (next === null) {
        this.dropLine.hidden = true
        return
      }
      const lineY = liveDropLineY(anchors, next)
      if (lineY === null) {
        this.dropLine.hidden = true
        return
      }
      this.dropLine.hidden = false
      this.dropLine.style.left = `${rootRect.left}px`
      this.dropLine.style.width = `${rootRect.width}px`
      this.dropLine.style.top = `${lineY}px`
    }

    const onMove = (ev: PointerEvent): void => {
      if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 4) return
      if (!moved) {
        moved = true
        this.dragging = true
        this.handle.classList.add('cm-block-handle-hidden')
        document.body.classList.add('cm-block-dragging')
      }
      slot = liveDropAt(anchors, ev.clientY, 0)
      paint(slot)
    }
    const finish = (): void => {
      this.cleanupPress()
      this.dropLine.hidden = true
      this.handle.classList.remove('cm-block-handle-hidden')
      document.body.classList.remove('cm-block-dragging')
      this.dragging = false
      if (!moved) {
        const rect = this.pill.getBoundingClientRect()
        // 菜单按块的首行定位（表格样式注释、标题级别都从首行取），不是指针所在的那一行。
        this.options.openBlockMenu(source, rect, source.from)
        this.hideHandle()
        return
      }
      if (slot === null) return
      const target = liveMoveTarget(anchors, slot)
      if (target === null) return
      this.options.moveBlock(locatorOf(source), target)
      // 移动走的是藏起来的源码编辑器，它会把焦点抢过去。等正文回推过来再把焦点
      // 交还给实时档，否则接下来的按键都落空。
      this.refocus()
    }
    const onCancel = (): void => {
      this.cleanupPress()
      this.dropLine.hidden = true
      this.handle.classList.remove('cm-block-handle-hidden')
      document.body.classList.remove('cm-block-dragging')
      this.dragging = false
    }
    const cleanup = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', onCancel)
    }
    this.pressCleanup = cleanup
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', onCancel)
  }

  private cleanupPress(): void {
    this.pressCleanup?.()
    this.pressCleanup = null
  }

  private refocus(): void {
    const focus = (): void => {
      if (this.destroyed) return
      if (this.view.dom.isConnected) this.view.focus()
    }
    requestAnimationFrame(focus)
    setTimeout(focus, 80)
    setTimeout(focus, 200)
  }

  // ── 选中浮条 ───────────────────────────────────────────────────────────

  /** 选区当前已经带着哪些记号：按钮亮起来，点一下就是关掉它。 */
  private syncBubbleActive(): void {
    const active = this.activeActions()
    for (const [id, button] of this.bubbleButtons) {
      const on = active.has(id)
      button.classList.toggle('is-active', on)
      button.setAttribute('aria-pressed', on ? 'true' : 'false')
    }
  }

  private activeActions(): Set<string> {
    const out = new Set<string>()
    const selection = this.view.state.selection
    const { from, to } = selection
    if (from >= to) return out
    const markNames: [string, string][] = [
      ['bold', 'strong'],
      ['italic', 'emphasis'],
      ['strike', 'strike_through'],
      ['code', 'inlineCode']
    ]
    for (const [id, name] of markNames) {
      if (this.markedThroughout(from, to, name)) out.add(id)
    }
    if (this.linkMarkAt(from, to) !== null) out.add('link')
    const slot = slotAround(docSlotsOf(this.view.state.doc), from, to)
    if (slot !== null) {
      if (slot.kind === 'm') out.add('highlight')
      else if (slot.kind === 'b') out.add('sub')
      else if (slot.kind === 'p') out.add('sup')
    }
    return out
  }

  /** 选区里的文字是否**整段**带着这个记号（只选中一部分时不亮）。 */
  private markedThroughout(from: number, to: number, name: string): boolean {
    const type = this.view.state.schema.marks[name]
    if (type === undefined) return false
    let saw = false
    let all = true
    this.view.state.doc.nodesBetween(from, to, (node) => {
      if (!node.isText) return
      saw = true
      if (!node.marks.some((mark) => mark.type === type)) all = false
    })
    return saw && all
  }

  private updateBubble(): void {
    if (this.destroyed) return
    this.syncBubbleActive()
    const selection = this.view.state.selection
    // 页面选区在只读渲染区里时，state.selection 还是旧的正文选区：浮条让位。
    const owned = domSelectionRegion(this.view.dom.ownerDocument, this.view.dom).owner === 'pm'
    const visible =
      owned &&
      !selection.empty &&
      !this.pointerDown &&
      !this.view.dom.classList.contains('ProseMirror-hideselection') &&
      document.activeElement !== null &&
      (document.activeElement === this.view.dom || this.view.dom.contains(document.activeElement)) &&
      this.linkTarget === null
    if (!visible || this.dragging) {
      this.bubble.hidden = true
      return
    }
    const from = this.view.coordsAtPos(selection.from)
    const to = this.view.coordsAtPos(selection.to)
    const rect = this.rootRect()
    const selectionTop = Math.min(from.top, to.top) - rect.top
    const bottom = Math.max(from.bottom, to.bottom) - rect.top
    const left = Math.max(4, from.left - rect.left)
    this.bubble.hidden = false
    const top = selectionTop >= 34 ? selectionTop - 34 : bottom + 6
    this.bubble.style.transform = `translate(${left}px, ${top}px)`
    // 量到宽度后夹进正文宽度里，避免贴右边时浮条跑出编辑区。
    const width = this.bubble.offsetWidth
    const limit = Math.max(4, rect.width - width - 4)
    if (left > limit) this.bubble.style.transform = `translate(${limit}px, ${top}px)`
  }

  // ── 链接 ───────────────────────────────────────────────────────────────

  private linkMarkAt(from: number, to: number): Mark | null {
    const type = this.view.state.schema.marks.link
    if (type === undefined) return null
    let found: Mark | null = null
    this.view.state.doc.nodesBetween(from, to, (node) => {
      if (found !== null) return false
      if (!node.isText) return true
      const mark = node.marks.find((candidate) => candidate.type === type)
      if (mark !== undefined) found = mark
      return true
    })
    return found
  }

  private toggleLink(): void {
    const selection = this.view.state.selection
    if (selection.empty) return
    const mark = this.linkMarkAt(selection.from, selection.to)
    // 与 Milkdown 的 toggleLinkCommand 一致:选中的字已经是链接,再点一次就移除;
    // 要改地址走悬停浮层里的「编辑链接」。
    if (mark !== null) {
      const extent = this.linkExtentAt(selection.from, selection.to)
      this.removeLink(extent ?? { from: selection.from, to: selection.to, mark })
      this.updateBubble()
      return
    }
    const slot = this.slotAtSelection()
    this.openLinkEdit(
      {
        from: slot?.docFrom ?? selection.from,
        to: slot?.docTo ?? selection.to,
        mark: null
      },
      false
    )
  }

  /** 选区落在源码占位（高亮 / 上下标）里时，链接要包住整段占位，写回才是 `[^文字^](url)`。 */
  private slotAtSelection(): DocSlot | null {
    const selection = this.view.state.selection
    return slotAround(docSlotsOf(this.view.state.doc), selection.from, selection.to)
  }

  /** 选区所在的那一整段链接（同一个 href 的相邻文字节点）。 */
  private linkExtentAt(from: number, to: number): LinkTarget | null {
    const type = this.view.state.schema.marks.link
    if (type === undefined) return null
    let start = Number.POSITIVE_INFINITY
    let end = Number.NEGATIVE_INFINITY
    let mark: Mark | null = null
    this.view.state.doc.nodesBetween(from, to, (node, pos) => {
      if (!node.isText || node.text === undefined) return
      const found = node.marks.find((candidate) => candidate.type === type)
      if (found === undefined) return
      if (mark !== null && found.attrs.href !== mark.attrs.href) return
      mark = mark ?? found
      start = Math.min(start, pos)
      end = Math.max(end, pos + node.text.length)
    })
    if (mark === null || start >= end) return null
    return { from: start, to: end, mark }
  }

  private openLinkEdit(target: LinkTarget, onLink: boolean): void {
    this.hideLinkTip()
    this.linkTarget = target
    this.bubble.hidden = true
    this.linkEdit.hidden = false
    this.linkInput.value = target.mark?.attrs.href ?? ''
    this.removeButton.hidden = target.mark === null
    const rect = onLink ? this.linkRect(target) : this.selectionRect(target)
    if (rect === null) {
      this.closeLinkEdit()
      return
    }
    this.placePopover(this.linkEdit, rect, 36)
    const stop = (event: PointerEvent): void => {
      const node = event.target as Node | null
      if (node !== null && this.linkEdit.contains(node)) return
      this.closeLinkEdit()
    }
    this.editOutside = stop
    document.addEventListener('pointerdown', stop, true)
    requestAnimationFrame(() => {
      if (!this.linkEdit.hidden) {
        this.linkInput.focus({ preventScroll: true })
        this.linkInput.select()
      }
    })
  }

  private closeLinkEdit(): void {
    if (this.editOutside !== null) {
      document.removeEventListener('pointerdown', this.editOutside, true)
      this.editOutside = null
    }
    this.linkEdit.hidden = true
    this.linkTarget = null
    this.updateBubble()
  }

  private bindInput(): void {
    this.linkInput.addEventListener('keydown', (event) => {
      event.stopPropagation()
      if (event.key === 'Enter') {
        event.preventDefault()
        this.commitLink()
      } else if (event.key === 'Escape') {
        event.preventDefault()
        this.closeLinkEdit()
        this.refocus()
      }
    })
    const confirm = this.linkEdit.querySelector<HTMLButtonElement>('.live-link-confirm')
    confirm?.addEventListener('click', (event) => {
      event.preventDefault()
      this.commitLink()
    })
    this.removeButton.addEventListener('click', (event) => {
      event.preventDefault()
      const target = this.linkTarget
      if (target === null) return
      this.removeLink(target)
      this.closeLinkEdit()
      this.refocus()
    })
  }

  private commitLink(): void {
    const target = this.linkTarget
    if (target === null) return
    const raw = this.linkInput.value.trim()
    const type = this.view.state.schema.marks.link
    if (type === undefined) {
      this.closeLinkEdit()
      return
    }
    if (raw === '') {
      if (target.mark !== null) this.removeLink(target)
      this.closeLinkEdit()
      this.refocus()
      return
    }
    const href = sanitizeLinkHref(raw)
    if (href === '') {
      this.closeLinkEdit()
      this.refocus()
      return
    }
    const tr = this.view.state.tr
    if (target.mark !== null) tr.removeMark(target.from, target.to, target.mark)
    tr.addMark(target.from, target.to, type.create({ href }))
    this.view.dispatch(tr.scrollIntoView())
    this.closeLinkEdit()
    this.refocus()
  }

  private removeLink(target: LinkTarget): void {
    const type = this.view.state.schema.marks.link
    if (type === undefined) return
    const tr = this.view.state.tr.removeMark(target.from, target.to, type)
    this.view.dispatch(tr)
  }

  private selectionRect(target: LinkTarget): DOMRect | null {
    const rect = this.rootRect()
    const from = this.view.coordsAtPos(target.from)
    const to = this.view.coordsAtPos(target.to)
    return new DOMRect(
      Math.min(from.left, to.left),
      Math.min(from.top, to.top),
      Math.abs(to.right - from.left),
      Math.max(from.bottom, to.bottom) - Math.min(from.top, to.top)
    )
  }

  /** 悬停链接：地址 + 改 / 删 / 复制，和 Milkdown 的 LinkTooltip 一样。 */
  private trackLink(event: PointerEvent): void {
    if (this.linkTarget !== null || this.bubble.hidden === false) {
      this.hideLinkTip()
      return
    }
    const target = event.target as Element | null
    const anchor = target?.closest('a')
    if (!(anchor instanceof HTMLAnchorElement) || !this.view.dom.contains(anchor)) {
      this.scheduleTipHide()
      return
    }
    this.cancelTipHide()
    // 同一个链接（同一元素）还悬着就不重摆；同地址的另一处链接要挪过去。
    if (this.tipAnchor === anchor && !this.linkTip.hidden) return
    if (this.tipTimer !== null) clearTimeout(this.tipTimer)
    this.tipTimer = setTimeout(() => {
      this.tipTimer = null
      this.showLinkTip(anchor)
    }, 120)
  }

  private showLinkTip(anchor: HTMLAnchorElement): void {
    const href = sanitizeLinkHref(anchor.getAttribute('href') ?? '')
    const range = this.rangeOfAnchor(anchor)
    if (href === '' || range === null) {
      this.hideLinkTip()
      return
    }
    const mark = this.linkMarkAt(range.from, range.to)
    if (mark === null) {
      this.hideLinkTip()
      return
    }
    const t = this.t
    const open = this.linkTip.querySelector<HTMLButtonElement>('.live-link-open-btn') ?? this.button('fa-arrow-up-right-from-square', t('notes.link.open'))
    open.className = 'cm-bubble-btn live-link-open-btn'
    const copy = this.linkTip.querySelector<HTMLButtonElement>('.live-link-copy') ?? this.button('fa-copy', t('notes.link.copy'))
    copy.className = 'cm-bubble-btn live-link-copy'
    const url = this.linkTip.querySelector<HTMLButtonElement>('.live-link-url') ?? document.createElement('button')
    url.type = 'button'
    url.className = 'live-link-url'
    url.textContent = href
    url.title = href
    const edit = this.linkTip.querySelector<HTMLButtonElement>('.live-link-edit-btn') ?? this.button('fa-pen', t('notes.link.edit'))
    edit.className = 'cm-bubble-btn live-link-edit-btn'
    const remove = this.linkTip.querySelector<HTMLButtonElement>('.live-link-remove-btn') ?? this.button('fa-link-slash', t('notes.link.remove'))
    remove.className = 'cm-bubble-btn live-link-remove-btn'
    this.linkTip.replaceChildren(open, copy, url, edit, remove)
    this.linkTip.dataset.for = href
    this.tipAnchor = anchor
    this.linkTip.hidden = false

    const onOpen = (): void => {
      openExternal(href)
    }
    open.title = t('notes.link.open')
    open.setAttribute('aria-label', t('notes.link.open'))
    open.onclick = (event) => {
      event.preventDefault()
      event.stopPropagation()
      onOpen()
    }
    const onCopy = (): void => {
      void navigator.clipboard?.writeText(href).then(
        () => showToast(t('notes.link.copied'), '#4ade80', 'fa-link'),
        () => undefined
      )
    }
    copy.onclick = (event) => {
      event.preventDefault()
      event.stopPropagation()
      onCopy()
    }
    url.onclick = (event) => {
      event.preventDefault()
      event.stopPropagation()
      onCopy()
    }
    edit.onclick = (event) => {
      event.preventDefault()
      event.stopPropagation()
      this.openLinkEdit({ from: range.from, to: range.to, mark }, true)
    }
    remove.onclick = (event) => {
      event.preventDefault()
      event.stopPropagation()
      this.removeLink({ from: range.from, to: range.to, mark })
      this.hideLinkTip()
    }

    this.placePopover(this.linkTip, anchor.getBoundingClientRect(), 34)
  }

  private rangeOfAnchor(anchor: HTMLAnchorElement): { from: number; to: number } | null {
    try {
      const from = this.view.posAtDOM(anchor, 0)
      const to = this.view.posAtDOM(anchor, anchor.childNodes.length)
      if (to > from) return { from, to }
    } catch {
      // 落在 DOM 与文档对不上的边界上，按文字长度退一步。
    }
    try {
      const from = this.view.posAtDOM(anchor, 0)
      const length = anchor.textContent?.length ?? 0
      return length > 0 ? { from, to: from + length } : null
    } catch {
      return null
    }
  }

  private linkRect(target: LinkTarget): DOMRect | null {
    try {
      const anchor = this.view.domAtPos(target.from).node
      const el = anchor instanceof Element ? anchor : anchor.parentElement
      const link = el?.closest('a')
      if (link instanceof HTMLElement) return link.getBoundingClientRect()
    } catch {
      // ignore
    }
    return this.selectionRect(target)
  }

  /** 浮层贴着选区 / 链接的上沿；上面放不下就放到下面。 */
  private placePopover(popover: HTMLElement, rect: DOMRect, height: number): void {
    const root = this.rootRect()
    const width = popover.offsetWidth || 260
    let left = rect.left - root.left
    left = Math.max(4, Math.min(left, Math.max(4, root.width - width - 4)))
    let top = rect.top - root.top - height - 6
    if (top < 4) top = rect.bottom - root.top + 6
    popover.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`
  }

  private scheduleTipHide(): void {
    if (this.linkTip.hidden) return
    if (this.tipHideTimer !== null) clearTimeout(this.tipHideTimer)
    this.tipHideTimer = setTimeout(() => {
      this.tipHideTimer = null
      this.hideLinkTip()
    }, 140)
  }

  private cancelTipHide(): void {
    if (this.tipHideTimer === null) return
    clearTimeout(this.tipHideTimer)
    this.tipHideTimer = null
  }

  private hideLinkTip(): void {
    if (this.tipTimer !== null) {
      clearTimeout(this.tipTimer)
      this.tipTimer = null
    }
    this.cancelTipHide()
    if (this.linkTip.hidden) return
    this.linkTip.hidden = true
    this.linkTip.dataset.for = ''
    this.tipAnchor = null
  }

  // ── 生命周期 ───────────────────────────────────────────────────────────

  update(): void {
    if (this.destroyed) return
    this.dataCache = null
    this.updateBubble()
    // 有选区时手柄让位给浮条（与源码档同一条规则），键盘选词也算。
    if (!this.view.state.selection.empty) {
      this.hideHandle()
      return
    }
    // 文档 / 折叠变了：指针还在就按指针找块，指针离开了就把最后那一块重新贴住。
    this.relocate()
  }

  destroy(): void {
    this.destroyed = true
    this.hideLinkTip()
    this.closeLinkEdit()
    this.cleanupPress()
    for (const off of this.unlisten) off()
    this.unlisten.length = 0
    this.washLayer.remove()
    this.chrome.remove()
    document.body.classList.remove('cm-block-dragging')
  }
}

function keepEvent(event: Event): void {
  event.preventDefault()
}

function isLiveWidget(element: HTMLElement): boolean {
  return (
    element.classList.contains('md-live-table') ||
    element.classList.contains('md-live-fence') ||
    element.classList.contains('md-live-html') ||
    element.classList.contains('md-live-media')
  )
}

/** 自己已经有底色或外框的卡片。悬停底色再铺一层，会把卡片下面的空行也涂上。 */
const OWN_CARD =
  '.md-quote, .md-callout, .md-live-details, .md-live-table, .md-live-fence, .md-live-html, .md-live-media, .md-code-block, .milkdown-code-block, .md-table, .md-diagram, .md-math-block, .md-media-box'

/** 列表项悬停底的左留白：标记右缘到文字左缘的一半。标记因此停在底色外面。 */
function listMarkerPadLeft(node: HTMLElement, textLeft: number, fallback: number): number {
  const item = node.closest('li.list-item')
  if (!(item instanceof HTMLElement)) return fallback
  const marker = item.querySelector(
    ':scope > .label-wrapper .md-task-box, :scope > .label-wrapper .md-list-bullet, :scope > .label-wrapper .md-list-num'
  )
  if (!(marker instanceof HTMLElement)) return fallback
  const rect = marker.getBoundingClientRect()
  if (rect.width === 0 || rect.height === 0 || !(rect.right < textLeft)) return fallback
  return (textLeft - rect.right) / 2
}

/** 没有可见内容的映射行。藏起来的源码行高度是 0，跟在卡片后面的空段落不是。 */
function isBlankWashNode(node: HTMLElement): boolean {
  if (node.querySelector('img, video, audio, canvas, svg, table, pre, hr, .katex') !== null) return false
  return (node.textContent ?? '').trim() === ''
}

/** 指针下的图片 / 视频 / 音频 / PDF 组件盒。行号映射不到它时，底色也只认这个盒。 */
function mediaFrameAt(root: HTMLElement, x: number, y: number): HTMLElement | null {
  const hit = document.elementFromPoint(x, y)
  if (!(hit instanceof Element)) return null
  const frame = hit.closest('.md-media-box, .md-img-chip')
  if (!(frame instanceof HTMLElement) || !root.contains(frame)) return null
  return frame
}

function sitsOnOwnCard(node: HTMLElement, root: HTMLElement): boolean {
  let current: HTMLElement | null = node
  while (current !== null && current !== root) {
    if (current.matches(OWN_CARD)) return true
    current = current.parentElement
  }
  return false
}

// 实时档的模块选中层。
//
// 复用预览已有的缩放框：悬停 / 选中时在模块外框上画同款描边，右上角给一个
// 圆形删除角标。图片 / 表格 / 图表 / 嵌入 / 对齐 / 公式 / 代码块 / 折叠块，
// 以及表格格子、对齐块里 React 重画的模块都可以选。单击选中，双击仍进查看器；
// 选中后 Delete / Backspace 删除。夹在模块前后的段落首尾按退格 / Delete 也会
// 删掉紧挨着的那一块。
//
// 所有视觉都画在编辑器外层的 `.live-module-layer` 里。⚠ 不要给 ProseMirror 管
// 的节点加 class / 属性：属性变化会被 DOMObserver 当成文档改动，派发事务，
// 然后 update() 又重画，循环到主线程 100%。根节点 `data-live-modules` 只挂在
// `options.root`（`.notes-milk`）上，不属于 ProseMirror 文档 DOM。

import type { Node as ProseNode } from '@milkdown/prose/model'
import type { EditorView } from '@milkdown/prose/view'
import { Plugin, PluginKey } from '@milkdown/prose/state'
import { getCurrentLang, makeT } from '../../../i18n'
import { iconNode } from '../../../lib/icon-dom'
import {
  adjacentModule,
  deleteModule,
  frameElementOf,
  hoverTargetAt,
  moduleTargets,
  targetAtElement,
  type ModuleSourceWriter,
  type ModuleTarget
} from './live-module-targets'

export interface LiveModuleSelectOptions {
  /** 正文那层（`.notes-milk`）。浮层挂在这里，位置用它的内容坐标。 */
  root: HTMLElement
  /** 与预览插件同一份正文 / 前言行数。 */
  body(): string
  prefixLines(): number
  /** 片段模块（表格格子 / 对齐块里）删除时要回写正文。chrome 档没有。 */
  replaceBody?(next: string): void
}

const moduleKey = new PluginKey('live-module-select')

/** 单击就能选中的 PM / widget 模块。折叠块和普通代码块点正文仍是编辑。 */
const CLICK_KINDS = new Set<ModuleTarget['kind']>([
  'media',
  'table',
  'align',
  'diagram',
  'embed',
  'math',
  'image'
])

export function liveModuleSelectPlugin(options: LiveModuleSelectOptions): Plugin {
  return new Plugin({
    key: moduleKey,
    view: (view) => new LiveModuleSelect(view, options)
  })
}

class LiveModuleSelect {
  private readonly view: EditorView
  private readonly options: LiveModuleSelectOptions
  private readonly t: (key: string) => string
  private readonly layer: HTMLDivElement
  private readonly ring: HTMLDivElement
  private readonly deleteButton: HTMLButtonElement
  private readonly unlisten: (() => void)[] = []
  private tableObserver: MutationObserver | null = null
  private frameObserver: ResizeObserver | null = null
  private observedFrame: Element | null = null

  private targetsCache: ModuleTarget[] = []
  private targetsDoc: ProseNode | null = null
  private targetsBody: string | null = null
  private lastBody: string
  private selected: ModuleTarget | null = null
  private hovered: ModuleTarget | null = null
  private downPoint: { x: number; y: number } | null = null
  private hoverHideTimer: ReturnType<typeof setTimeout> | null = null
  /**
   * 上一次画上的外框目标。收起也不清掉：隔着一段字再进入下一块，仍从这一块现在的矩形滑过去。
   * 比的是写上去的目标，不是滑到一半的可见位置。
   */
  private placed: {
    key: string
    frame: HTMLElement
    left: number
    top: number
    width: number
    height: number
  } | null = null
  private destroyed = false

  constructor(view: EditorView, options: LiveModuleSelectOptions) {
    this.view = view
    this.options = options
    this.t = makeT(getCurrentLang())
    this.lastBody = options.body()
    options.root.dataset.liveModules = ''

    this.layer = document.createElement('div')
    this.layer.className = 'live-module-layer'

    this.ring = document.createElement('div')
    this.ring.className = 'live-module-ring'
    this.ring.hidden = true

    this.deleteButton = document.createElement('button')
    this.deleteButton.type = 'button'
    this.deleteButton.className = 'live-module-delete'
    this.deleteButton.hidden = true
    this.deleteButton.title = this.t('notes.module.delete')
    this.deleteButton.setAttribute('aria-label', this.t('notes.module.delete'))
    this.deleteButton.append(iconNode('trash-2', 12))

    this.layer.append(this.ring, this.deleteButton)
    options.root.append(this.layer)

    // 表格行 / 列选中、悬停手柄、拖动排序都写在 data-active 上；React 改它不会
    // 经过 ProseMirror 的 update，所以单独监听这个属性，让外框和原生表格框
    // 在同一时刻收起、恢复。
    this.tableObserver = new MutationObserver(() => this.position())
    this.tableObserver.observe(options.root, {
      subtree: true,
      attributes: true,
      attributeFilter: ['data-active']
    })

    this.deleteButton.addEventListener('pointerdown', keepEvent)
    this.deleteButton.addEventListener('mousedown', keepEvent)
    this.deleteButton.addEventListener('pointerenter', () => this.cancelHoverHide())
    this.deleteButton.addEventListener('pointerleave', () => this.hideHoverSoon())
    this.deleteButton.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      this.deleteActive()
    })

    this.bind()
  }

  private bind(): void {
    const onMove = (event: PointerEvent): void => {
      // 选中态也继续跟指针：指针落在另一个组件盒时，外框和角标挪到那一个，
      // 选中的块先收起，避免两个块同时高亮。指针离开后外框回到选中的块。
      if (this.destroyed) return
      const element = event.target instanceof Element ? event.target : null
      if (element === null) {
        this.hideHoverSoon()
        return
      }
      // 指针已经落在角标上：保留当前悬停目标，让角标点得到。
      if (element.closest('.live-module-delete') !== null) {
        this.cancelHoverHide()
        return
      }
      // 格子里的输入框 / 勾选框是正文内容，不是表格自己的操作面：外框和角标继续留着，
      // 和预览档「悬停表格 → 原生描边 + 角柄」一致。否则会落到下面的让位分支，
      // 出现「有角柄、没有外框」（在格子里换行 / 删除后移一下鼠标就能复现）。
      const cellControl = element.closest('input, textarea, select')
      if (cellControl !== null) {
        const table = hoverTargetAt(this.targets(), cellControl)
        if (table !== null && table.kind === 'table') {
          this.showHover(table)
          return
        }
      }
      // 行 / 列手柄、新增行 / 列条、选中菜单是表格自己的操作面：外框和角标让位，
      // 和原生表格框、缩放柄的互斥规则保持一致。
      if (
        element.closest(
          'input, textarea, select, .live-module-layer, .md-table-row-handle, .md-table-col-handle, .md-table-add-col, .md-table-add-row, .md-table-selection-menu'
        ) !== null
      ) {
        this.hideHover()
        return
      }
      // 悬停只认组件盒（画框那层）：包裹层的空白、行盒留白不算。
      // 和右下角缩放柄的 CSS :hover 触发区保持一致。
      this.showHover(hoverTargetAt(this.targets(), element))
    }
    const onLeave = (): void => this.hideHoverSoon()
    const onMouseDown = (event: MouseEvent): void => {
      if (this.destroyed || event.button !== 0) return
      const element = event.target instanceof Element ? event.target : null
      if (element === null) return
      if (element.closest('.live-module-layer') !== null) return
      this.downPoint = { x: event.clientX, y: event.clientY }
      // 点正文任何地方都先让位：这样表格 / 对齐块里的字还能正常拖选、复制。
      this.clearSelection()
      // 图片 / 围栏 widget 不可框选。按下就拦下来，ProseMirror 才不会把光标
      // 甩到下一段；单击选中的动作在 click 里做。缩放柄要留给原生拖拽。
      if (this.blockCaret(element) && !controlAt(element)) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    const onClick = (event: MouseEvent): void => {
      if (event.button !== 0) return
      if (event.detail !== 1) return
      if (this.destroyed) return
      const element = event.target instanceof Element ? event.target : null
      if (element === null) return
      if (element.closest('.live-module-layer') !== null) return
      if (controlAt(element)) return
      // 围栏里的只读可选文字属于「框选」，不是「选中模块」：让原生点击落光标。
      // 表格 / 对齐块里的可选区仍按原来的静态片段规则选外层。
      if (element.closest('[data-live-fence] [data-live-selectable]') !== null) return
      if (this.downPoint !== null) {
        const moved = Math.hypot(event.clientX - this.downPoint.x, event.clientY - this.downPoint.y)
        this.downPoint = null
        if (moved > 4) return
      }
      // 拖着选了字（表格 / 对齐块里最常见）：这次点击不算模块选中。
      const selection = window.getSelection()
      if (selection !== null && !selection.isCollapsed) return
      const target = targetAtElement(this.targets(), element)
      if (target === null) return
      /*
       * 实时档的表格格子单击就进编辑（TableView 的 onClick 在 React 那边做）。
       * 这里必须提前让路 —— 捕获阶段的 preventDefault / stopPropagation 会
       * 让那次点击根本到不了格子。
       *
       * 但内层模块例外：target 元素落在格子里（图片 / 图表 / 代码 / 嵌套表）
       * 时继续往下走，选中内层模块。表格边框 / 外侧留白没有 td/th，照旧选整表。
       */
      const cell = editableCellAt(element)
      if (cell !== null && !(target.el !== cell && cell.contains(target.el))) return
      // 静态片段（表格格子 / 对齐块里）一律可点选；PM 里只有预览 widget 类
      // 直接单击选中，折叠块 / 代码块仍让正文保持可编辑。
      if (target.frag === undefined && !CLICK_KINDS.has(target.kind)) return
      // 这一下是「选中模块」，不是图表画布 / 图片的单击动作（比如 mermaid 画布
      // 自带单击全屏）。选中后停在这里，双击（detail === 2）仍会穿过去打开查看器。
      event.preventDefault()
      event.stopPropagation()
      this.select(target)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (this.destroyed) return
      if (event.isComposing || event.keyCode === 229) return
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (this.selected !== null) {
        if (event.key === 'Escape') {
          this.take(event)
          this.clearSelection()
          return
        }
        if (event.key === 'Backspace' || event.key === 'Delete') {
          // 只有真的在输入框里才让位；`[data-live-selectable]` 不再挡删除。
          if (realEditableTarget(event.target)) {
            this.clearSelection()
            return
          }
          this.take(event)
          this.deleteActive()
          return
        }
        // 其它键（方向键、输入字符）取消选中，交回编辑器。
        this.clearSelection()
        return
      }
      if (event.key !== 'Backspace' && event.key !== 'Delete') return
      if (!this.editorHasFocus(event.target) || editableTarget(event.target)) return
      if (!canAdjacent(this.view)) return
      const target = adjacentModule(
        this.view,
        this.targets(),
        event.key === 'Backspace' ? 'back' : 'forward'
      )
      if (target === null) return
      this.take(event)
      this.hideHover()
      deleteModule(this.view, target, this.writer())
    }
    const onScroll = (): void => {
      this.position()
    }
    const onResize = (): void => {
      this.position()
    }

    this.options.root.addEventListener('pointermove', onMove)
    this.options.root.addEventListener('pointerleave', onLeave)
    const doc = this.view.dom.ownerDocument
    doc.addEventListener('mousedown', onMouseDown, true)
    doc.addEventListener('click', onClick, true)
    doc.addEventListener('keydown', onKeyDown, true)
    const scroller = this.view.dom.closest('.notes-preview')
    scroller?.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onResize)
    this.unlisten.push(() => {
      this.options.root.removeEventListener('pointermove', onMove)
      this.options.root.removeEventListener('pointerleave', onLeave)
      doc.removeEventListener('mousedown', onMouseDown, true)
      doc.removeEventListener('click', onClick, true)
      doc.removeEventListener('keydown', onKeyDown, true)
      scroller?.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onResize)
    })
  }

  /** 文档或正文变化后清缓存；选中收起，悬停按同一个组件盒重找。 */
  update(_view: EditorView, prevState: EditorView['state']): void {
    if (this.destroyed) return
    const body = this.options.body()
    if (prevState.doc !== this.view.state.doc || body !== this.lastBody) {
      this.lastBody = body
      this.targetsDoc = null
      this.targetsBody = null
      this.clearSelection()
      // 正文变了：按原来悬停的组件盒在当前正文里重找目标，找得到就继续画。
      // 指针没有动、角柄还亮着；这里若直接收起外框 / 角标，就会留下
      // 「有角柄、没有外框」（提交格子编辑后最容易看到）。
      // 重找拿到的是当前正文里的新范围，不会拿旧 from/to 去删。
      const frame = this.hovered === null ? null : frameElementOf(this.hovered)
      this.hovered = null
      if (frame !== null && frame.isConnected) {
        this.hovered = targetAtElement(this.targets(), frame)
      }
      this.position()
      return
    }
    this.position()
  }

  destroy(): void {
    this.destroyed = true
    this.cancelHoverHide()
    this.tableObserver?.disconnect()
    this.tableObserver = null
    this.frameObserver?.disconnect()
    this.frameObserver = null
    this.observedFrame = null
    for (const off of this.unlisten) off()
    this.unlisten.length = 0
    this.layer.remove()
    delete this.options.root.dataset.liveModules
  }

  private targets(): ModuleTarget[] {
    const doc = this.view.state.doc
    const body = this.options.body()
    if (this.targetsDoc !== doc || this.targetsBody !== body) {
      this.targetsCache = moduleTargets(this.view, {
        body: () => body,
        prefixLines: () => this.options.prefixLines()
      })
      this.targetsDoc = doc
      this.targetsBody = body
    }
    return this.targetsCache
  }

  private writer(): ModuleSourceWriter | undefined {
    const replaceBody = this.options.replaceBody
    if (replaceBody === undefined) return undefined
    return {
      body: () => this.options.body(),
      replaceBody: (next) => replaceBody(next)
    }
  }

  private activeTarget(): ModuleTarget | null {
    // 同一时刻只高亮一个模块：指针落在哪个组件盒上就画哪个；没悬停模块时
    // 再回到单击选中的那个。角标和 Delete / Backspace 都删这里的目标。
    return this.hovered ?? this.selected
  }

  private select(target: ModuleTarget): void {
    this.selected = target
    this.layer.dataset.selected = target.kind
    // 外框 / 角标和右下角缩放柄同一显隐时机：只有指针在组件上才画。
    // 单击本身就落在组件盒上，把悬停目标落到它身上；指针移开后按宽限期收起，
    // 不再因为「选中」而在指针离开后一直挂着一圈框。
    this.showHover(target)
  }

  private clearSelection(): void {
    if (this.selected === null) return
    this.selected = null
    delete this.layer.dataset.selected
    this.position()
  }

  private deleteActive(): void {
    const target = this.activeTarget()
    if (target === null) return
    this.clearSelection()
    this.hideHover()
    deleteModule(this.view, target, this.writer())
  }

  private position(): void {
    if (this.selected !== null && !this.selected.el.isConnected) {
      if (this.selected.frag === undefined) {
        this.clearSelection()
      } else {
        // React 重挂过格子里的 DOM：按片段坐标在当前子树里重新找回来。
        const key = targetKey(this.selected)
        this.targetsDoc = null
        const fresh = this.targets().find(
          (target) => target.frag !== undefined && targetKey(target) === key
        )
        if (fresh === undefined) {
          this.clearSelection()
        } else {
          this.selected = fresh
        }
      }
    }
    if (this.hovered !== null && !this.hovered.el.isConnected) this.hideHover()

    // 画框只认悬停：选中状态本身不画。缩放柄是纯 CSS :hover，指针离开组件盒
    // 就收起；外框和角标跟上同一时机，不会在光标还在格子里时留下一圈框。
    const target = this.hovered
    this.watchFrame(target)
    if (target === null || tableInteractionActive(target)) {
      this.hideFrame()
      return
    }
    const rect = frameElementOf(target).getBoundingClientRect()
    if (!(rect.width > 0) && !(rect.height > 0)) {
      this.hideFrame()
      return
    }
    const root = this.rootRect()
    const left = rect.left - root.left
    const top = rect.top - root.top
    const width = rect.width
    const height = rect.height
    const key = targetKey(target)
    const frame = frameElementOf(target)
    const placed = this.placed
    // 外框正藏着时不能直接返回：再进入同一块还得把它画回来。
    if (
      placed !== null &&
      placed.key === key &&
      !this.ring.hidden &&
      Math.abs(placed.left - left) <= 0.5 &&
      Math.abs(placed.top - top) <= 0.5 &&
      Math.abs(placed.width - width) <= 0.5 &&
      Math.abs(placed.height - height) <= 0.5
    ) {
      return
    }
    // 目标换了一块，并且上一块还在：从它现在的矩形滑过来。外框已经收起也要滑，
    // 隔着一段字、表格加行条都一样。第一次出现、同一块变高、上一块已被删掉，都瞬间落定。
    const from = placed !== null && placed.key !== key ? this.departureOf(placed) : null
    if (placed !== null && from !== null && this.ring.hidden) {
      // 先在上一块现在的位置显出来。display:none 不能从旧坐标过渡，得先定住这一帧。
      this.placeFrame(
        false,
        placed.key,
        from.left,
        from.top,
        from.width,
        from.height,
        this.ring.dataset.kind ?? target.kind
      )
    }
    this.placeFrame(from !== null, key, left, top, width, height, target.kind, frame)
  }

  /**
   * 上一块现在的矩形。还连在文档里就用当前位置（中间滚动过也从这里出发）；
   * 删掉或换了一篇就没有，下一块直接出现，不从一个失效坐标飞过来。
   */
  private departureOf(
    placed: NonNullable<LiveModuleSelect['placed']>
  ): { left: number; top: number; width: number; height: number } | null {
    const frame = placed.frame
    if (!frame.isConnected) {
      this.placed = null
      return null
    }
    const rect = frame.getBoundingClientRect()
    if (!(rect.width > 0) && !(rect.height > 0)) {
      this.placed = null
      return null
    }
    const root = this.rootRect()
    return {
      left: rect.left - root.left,
      top: rect.top - root.top,
      width: rect.width,
      height: rect.height
    }
  }

  /** 收起。不滑向空处，但记住上一块，下一次从它滑过去。 */
  private hideFrame(): void {
    this.ring.classList.add('is-instant')
    this.deleteButton.classList.add('is-instant')
    this.ring.hidden = true
    this.deleteButton.hidden = true
  }

  /**
   * 写外框和角标。滑动时留着过渡；瞬间落定时先关掉过渡，写完强制排一次布局再打开，
   * 否则下一次会从没定住的位置出发。
   */
  private placeFrame(
    slide: boolean,
    key: string,
    left: number,
    top: number,
    width: number,
    height: number,
    kind: string,
    frame: HTMLElement | null = null
  ): void {
    const ring = this.ring
    const badge = this.deleteButton
    if (slide) {
      ring.classList.remove('is-instant')
      badge.classList.remove('is-instant')
    } else {
      ring.classList.add('is-instant')
      badge.classList.add('is-instant')
    }
    ring.style.left = `${left}px`
    ring.style.top = `${top}px`
    ring.style.width = `${width}px`
    ring.style.height = `${height}px`
    ring.dataset.kind = kind
    ring.hidden = false
    // 角标压在框的右上角：与右下角缩放柄同一套视觉语言。
    badge.style.left = `${left + width}px`
    badge.style.top = `${top}px`
    badge.hidden = false
    // 出发那一帧只是把藏起来的外框放回上一块，记忆仍指着上一块。
    if (frame !== null) this.placed = { key, frame, left, top, width, height }
    if (slide) return
    void ring.offsetWidth
    ring.classList.remove('is-instant')
    badge.classList.remove('is-instant')
  }

  /**
   * 悬停目标换人时改看新的画框元素；尺寸一变就重画外框。
   * 格子里敲回车只改 DOM 尺寸、不产生 PM 事务 / 指针事件，没有这一层外框会停在旧高度。
   */
  private watchFrame(target: ModuleTarget | null): void {
    if (typeof ResizeObserver === 'undefined') return
    const frame = target === null ? null : frameElementOf(target)
    if (frame === this.observedFrame) return
    this.frameObserver?.disconnect()
    this.observedFrame = frame
    if (frame === null) return
    this.frameObserver ??= new ResizeObserver(() => {
      if (!this.destroyed) this.position()
    })
    this.frameObserver.observe(frame)
  }

  private showHover(target: ModuleTarget | null): void {
    if (target === null) {
      this.hideHoverSoon()
      return
    }
    this.cancelHoverHide()
    if (this.hovered !== null && sameTarget(this.hovered, target)) {
      this.position()
      return
    }
    this.hovered = target
    this.position()
  }

  private hideHover(): void {
    this.cancelHoverHide()
    if (this.hovered === null) return
    this.hovered = null
    this.position()
  }

  /** 指针从模块移向角标时会先离开模块；留一点时间让点击落到角标上。 */
  private hideHoverSoon(): void {
    this.cancelHoverHide()
    this.hoverHideTimer = setTimeout(() => {
      this.hoverHideTimer = null
      this.hideHover()
    }, 360)
  }

  private cancelHoverHide(): void {
    if (this.hoverHideTimer === null) return
    clearTimeout(this.hoverHideTimer)
    this.hoverHideTimer = null
  }

  private rootRect(): DOMRect {
    return this.options.root.getBoundingClientRect()
  }

  private editorHasFocus(target: EventTarget | null): boolean {
    if (this.view.hasFocus()) return true
    return target instanceof Node && this.view.dom.contains(target)
  }

  /** 按下时是否要阻止 ProseMirror 抢光标。 */
  private blockCaret(element: Element): boolean {
    // 缩放柄的拖拽必须完整传给原生实现；单击（没拖动）在 click 里选外层。
    if (element.closest('.md-resize-handle') !== null) return false
    if (element.closest('[data-live-media], [data-live-fence]') !== null) {
      // 围栏里的错误源码 / 公式原文 / 嵌入地址是只读可选文字，交给原生框选。
      return element.closest('[data-live-selectable]') === null
    }
    // 行内图片：媒体盒子不在预览 widget 里时才由这个节点视图负责。
    // 表格 / 对齐块里的图片仍要让原生拖选工作。
    return (
      element.closest('.md-media-box') !== null &&
      element.closest('[data-live-media], [data-live-table], [data-live-html]') === null
    )
  }

  private take(event: Event): void {
    event.preventDefault()
    event.stopPropagation()
  }
}

function keepEvent(event: Event): void {
  event.preventDefault()
}

/**
 * 表格正在被行 / 列手柄操作（悬停、选中或拖动排序）。
 * 原生表格描边、缩放柄、行列边界线这时都让位，模块外框与删除角标也必须
 * 跟它们同时隐藏；等行 / 列操作结束、表格框恢复时再出现。
 *
 * 格子里媒体 / 图表 / 嵌套表格自己的角柄也由 notes.css「行 / 列交互期间」那段的
 * `.notes-milk[data-live-modules] …` 规则一并收起，否则会出现「有角柄、没有外框」
 * 的半截状态。那条规则只套实时档 —— 预览档没有模块外框，原生描边和角柄继续成对出现。
 * 两处规则要一起改。
 */
function tableInteractionActive(target: ModuleTarget): boolean {
  return frameElementOf(target).closest('.md-table-block[data-active]') !== null
}

function sameTarget(a: ModuleTarget, b: ModuleTarget): boolean {
  return targetKey(a) === targetKey(b)
}

function targetKey(target: ModuleTarget): string {
  if (target.frag !== undefined) {
    const f = target.frag
    return JSON.stringify([
      f.kind,
      f.line,
      f.to ?? null,
      f.cell ?? null,
      f.media ?? null
    ])
  }
  return `pm:${target.from}:${target.to}:${target.kind}`
}

/** 点这些控件不是「选模块」。缩放柄不在此列：单击可以选外层，拖动仍是缩放。 */
function controlAt(element: Element): boolean {
  return (
    element.closest(
      'a, button, input, textarea, select, summary, iframe, video, audio, object'
    ) !== null
  )
}

/**
 * 实时档可编辑的表格格子。点到它里面的普通文字要让给 TableView 的「单击进编辑」，
 * 不再选中整张表；只有内层模块（图片 / 图表 / 嵌套表…）才继续选内层。
 * 预览 / 分栏档没有这个 class，行为不变。
 */
function editableCellAt(element: Element): Element | null {
  const cell = element.closest('td, th')
  return cell !== null && cell.classList.contains('md-cell-host') ? cell : null
}

/** 真正的输入控件：选中的模块按 Delete 时只有这些才让位。 */
function realEditableTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('input, textarea, select, .cm-editor') !== null
}

function editableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  if (realEditableTarget(target)) return true
  const selection = target.ownerDocument.getSelection()
  const anchor = selection?.anchorNode
  const anchorEl = anchor instanceof Element ? anchor : anchor?.parentElement ?? null
  return anchorEl !== null && anchorEl.closest('[data-live-selectable]') !== null
}

/** 在代码块里、表格格子里时不抢退格 / Delete。 */
function canAdjacent(view: EditorView): boolean {
  const { selection } = view.state
  if (!selection.empty) return false
  const $from = selection.$from
  if (!$from.parent.isTextblock) return false
  let depth = $from.depth
  while (depth > 0) {
    const name = $from.node(depth).type.name
    if (name === 'table_cell' || name === 'table_header') return false
    depth -= 1
  }
  return $from.parent.type.spec.code !== true
}

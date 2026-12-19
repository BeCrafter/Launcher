// 「实时」编辑:光标所在行显示 Markdown 源码,其余行藏起记号并排版。
//
// 同一套实现服务两处:快速便签的小窗,以及日记的主编辑器。
// 文件里存的仍是源码;这里只做 Decoration,不改文档。
//
// 视图引用一律用 `EditorView.findFromDOM(el)` 现取,不存模块级单例 ——
// 便签和主编辑器可能同时存在,谁先挂载不该决定点击落到哪个编辑器。

import {
  EditorSelection,
  RangeSetBuilder,
  StateEffect,
  StateField,
  type EditorState,
  type Extension
} from '@codemirror/state'
import {
  Decoration,
  EditorView,
  WidgetType,
  type DecorationSet
} from '@codemirror/view'
import { highlightCode } from '@lezer/highlight'
import { noteAssetKindOfUrl } from '@shared/notes'
import { t } from '../i18n'
import { copyText } from './utils'
import { parserFor } from './code-langs'
import { codeHitAt } from './quick-note-code-hit'
import { TOKEN_STYLE } from './code-tokens'
import { planMarkdownContinuation } from './md-list-continuation'
import { planQuoteExit } from './md-quote-continuation'
import { inCodeBlock } from './editor-code-block'
import { isTableRow, isTableSep, parseTableBlock } from './note-table-edit'
import { mediaStyle, splitMediaSize } from './note-media-size'
import { resolvePreviewSrc } from './note-asset'
import { renderMathHtml } from './math-render'
import { mountLiveMarkdown, unmountLiveMarkdown } from './live-blocks'
import {
  closedFences,
  detailsBlocks,
  detailsSourceLines,
  isRichFence,
  mathBlocks,
  planLiveLine,
  quoteBlocks,
  rawMarkdownLines,
  type LiveSpan
} from './quick-note-live'

const HIDE = Decoration.replace({})
const MARKS: Record<string, Decoration> = {
  strong: Decoration.mark({ class: 'qn-strong' }),
  em: Decoration.mark({ class: 'qn-em' }),
  bi: Decoration.mark({ class: 'qn-bi' }),
  strike: Decoration.mark({ class: 'qn-strike' }),
  code: Decoration.mark({ class: 'qn-code' }),
  link: Decoration.mark({ class: 'qn-link' }),
  highlight: Decoration.mark({ class: 'qn-hl' }),
  sub: Decoration.mark({ class: 'qn-sub' }),
  sup: Decoration.mark({ class: 'qn-sup' })
}

function spanDecoration(span: LiveSpan, lineFrom: number): Decoration | undefined {
  if (span.kind === 'hide') return HIDE
  if (span.kind === 'bullet') {
    return Decoration.replace({ widget: textWidget(span.label ?? '• ', 'qn-bullet') })
  }
  if (span.kind === 'number') {
    return Decoration.replace({ widget: textWidget(span.label ?? '', 'qn-number') })
  }
  if (span.kind === 'task') {
    const markFrom = lineFrom + (span.markFrom ?? span.from)
    const markTo = lineFrom + (span.markTo ?? span.to)
    return Decoration.replace({
      widget: new TaskWidget(markFrom, markTo, span.checked === true)
    })
  }
  if (span.kind === 'wiki') return Decoration.replace({ widget: textWidget(span.label ?? '', 'qn-wiki') })
  if (span.kind === 'rule') return Decoration.replace({ widget: ruleWidget() })
  if (span.kind === 'image') {
    return Decoration.replace({
      widget: new MediaWidget(span.src ?? '', span.alt ?? '', lineFrom + span.from)
    })
  }
  if (span.kind === 'math') {
    return Decoration.replace({
      widget: new InlineMathWidget(span.tex ?? '', span.display === true, lineFrom + span.from)
    })
  }
  return MARKS[span.kind]
}

class TextWidget extends WidgetType {
  constructor(
    readonly text: string,
    readonly cls: string
  ) {
    super()
  }
  toDOM(): HTMLElement {
    const el = document.createElement('span')
    el.className = this.cls
    el.textContent = this.text
    return el
  }
  eq(other: TextWidget): boolean {
    return other.text === this.text && other.cls === this.cls
  }
}

function textWidget(text: string, cls: string): TextWidget {
  return new TextWidget(text, cls)
}

/**
 * 任务项前面的复选框。不是装饰:点一下把源码里的 `[ ]` / `[x]` 原地翻转,
 * 与预览里的 `md-task-box` 是同一个交互(文件里仍是 Markdown 源码)。
 *
 * 只替换 `[ ]` 本体,前面的列表记号与后面的空格都不动 —— 勾选不会把正文挤左。
 * 定点 replace 让撤销栈记得到,Cmd+Z 能还原。
 */
class TaskWidget extends WidgetType {
  constructor(
    /** `[ ]` 在文档里的绝对范围 */
    readonly markFrom: number,
    readonly markTo: number,
    readonly checked: boolean
  ) {
    super()
  }
  toDOM(): HTMLElement {
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.className = 'qn-task-box'
    box.checked = this.checked
    box.tabIndex = -1
    const label = t('notes.live.taskToggle')
    box.title = label
    box.setAttribute('aria-label', label)
    // 别让 CodeMirror 把这次按下当成放置光标:复选框要自己收下事件
    box.addEventListener('mousedown', (event) => event.stopPropagation())
    box.addEventListener('click', (event) => event.stopPropagation())
    box.addEventListener('change', () => {
      const view = EditorView.findFromDOM(box)
      if (view === null) return
      // 期间正文可能已经变了:只有这一段仍是任务框时才改,避免写坏别的字符
      const current = view.state.sliceDoc(this.markFrom, this.markTo)
      if (!/^\[[ xX]\]$/.test(current)) {
        box.checked = this.checked
        return
      }
      view.dispatch({
        changes: {
          from: this.markFrom,
          to: this.markTo,
          insert: box.checked ? '[x]' : '[ ]'
        }
      })
    })
    return box
  }
  eq(other: TaskWidget): boolean {
    return (
      other.markFrom === this.markFrom &&
      other.markTo === this.markTo &&
      other.checked === this.checked
    )
  }
  ignoreEvent(): boolean {
    return true
  }
}

class RuleWidget extends WidgetType {
  toDOM(): HTMLElement {
    const el = document.createElement('span')
    el.className = 'qn-hr'
    return el
  }
  eq(): boolean {
    return true
  }
}

function ruleWidget(): RuleWidget {
  return new RuleWidget()
}

/** 图片 / 视频 / 音频 / PDF 的降级标签(地址解析不出来或图片加载失败时) */
function mediaChip(url: string, alt: string): HTMLElement {
  const chip = document.createElement('span')
  chip.className = 'qn-media-chip'
  chip.textContent = alt.trim() !== '' ? alt : url
  chip.title = url
  return chip
}

/**
 * 行内图片与媒体。语法、类型分流、尺寸(Obsidian 的 `![alt|300x200](…)`)都与预览一致。
 *
 * 点图片本体跳回源码那一行 —— 实时模式的编辑入口永远是源码;视频 / 音频的控件
 * 与链接不抢事件,否则播放键按不动。
 */
class MediaWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly alt: string,
    /** `![` 在文档里的绝对起点 */
    readonly from: number
  ) {
    super()
  }

  toDOM(view: EditorView): HTMLElement {
    const size = splitMediaSize(this.alt)
    const style = mediaStyle({ width: size.width, height: size.height })
    const resolved = resolvePreviewSrc(this.src)
    const kind = noteAssetKindOfUrl(this.src) ?? 'image'
    let el: HTMLElement
    if (resolved === null) {
      el = mediaChip(this.src, size.alt)
    } else if (kind === 'video') {
      const video = document.createElement('video')
      video.src = resolved
      video.controls = true
      video.preload = 'metadata'
      video.playsInline = true
      video.textContent = size.alt
      video.addEventListener('loadedmetadata', () => view.requestMeasure())
      el = video
    } else if (kind === 'audio') {
      const audio = document.createElement('audio')
      audio.src = resolved
      audio.controls = true
      audio.preload = 'metadata'
      audio.addEventListener('loadedmetadata', () => view.requestMeasure())
      el = audio
    } else if (kind === 'pdf') {
      const frame = document.createElement('iframe')
      frame.src = resolved
      frame.title = size.alt !== '' ? size.alt : this.src
      frame.referrerPolicy = 'no-referrer'
      frame.addEventListener('load', () => view.requestMeasure())
      el = frame
    } else {
      const image = document.createElement('img')
      image.src = resolved
      image.alt = size.alt
      image.referrerPolicy = 'no-referrer'
      image.addEventListener('load', () => view.requestMeasure())
      image.addEventListener('error', () => {
        // 盗链 / 404 很常见:碎图标不如一个能点回源码的标签
        image.replaceWith(mediaChip(this.src, size.alt))
        view.requestMeasure()
      })
      el = image
    }
    el.classList.add('qn-media', `qn-media-${kind}`)
    if (style !== undefined) Object.assign(el.style, style)
    el.addEventListener('mousedown', (event) => {
      const target = event.target
      if (target instanceof Element && target.closest('video,audio,iframe,a,button') !== null) return
      event.preventDefault()
      event.stopPropagation()
      const pos = Math.min(this.from, view.state.doc.length)
      view.dispatch({ selection: EditorSelection.cursor(pos) })
      view.focus()
    })
    return el
  }

  eq(other: MediaWidget): boolean {
    return other.src === this.src && other.alt === this.alt && other.from === this.from
  }

  ignoreEvent(): boolean {
    return true
  }
}

/** 行内公式。katex 只给 HTML 字符串,注入前已经过 lib/math-render.ts 的 DOMPurify */
class InlineMathWidget extends WidgetType {
  constructor(
    readonly tex: string,
    readonly display: boolean,
    readonly from: number
  ) {
    super()
  }

  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement('span')
    el.className = 'qn-math' + (this.display ? ' qn-math-display' : '')
    el.textContent = this.display ? `$$${this.tex}$$` : `$${this.tex}$`
    el.title = this.tex
    void renderMathHtml(this.tex, this.display).then((result) => {
      if (!el.isConnected) return
      if (result.html !== null) el.innerHTML = result.html
      else {
        el.classList.add('qn-math-error')
        el.title = result.error ?? ''
      }
      view.requestMeasure()
    })
    el.addEventListener('mousedown', (event) => {
      event.preventDefault()
      event.stopPropagation()
      const pos = Math.min(this.from, view.state.doc.length)
      view.dispatch({ selection: EditorSelection.cursor(pos) })
      view.focus()
    })
    return el
  }

  eq(other: InlineMathWidget): boolean {
    return other.tex === this.tex && other.display === this.display && other.from === this.from
  }

  ignoreEvent(): boolean {
    return true
  }
}

/** 与预览同一套词表。不认识的语言保持纯文本,不猜一个近似语法去染色 */
function paintCode(parent: HTMLElement, code: string, lang: string): void {
  const parser = parserFor(lang)
  if (parser === null || code === '') {
    parent.append(document.createTextNode(code === '' ? ' ' : code))
    return
  }
  const tree = parser.parse(code)
  const spans: { text: string; classes: string }[] = []
  highlightCode(
    code,
    tree,
    TOKEN_STYLE,
    (text, classes) => spans.push({ text, classes }),
    () => spans.push({ text: '\n', classes: '' })
  )
  if (spans.length === 0) {
    parent.append(document.createTextNode(code))
    return
  }
  for (const span of spans) {
    if (span.classes === '') {
      parent.append(document.createTextNode(span.text))
      continue
    }
    const mark = document.createElement('span')
    mark.className = span.classes
    mark.textContent = span.text
    parent.append(mark)
  }
}

const COPY_ICON =
  '<svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M4 16V6a2 2 0 0 1 2-2h10" fill="none" stroke="currentColor" stroke-width="2"/></svg>'
const CHECK_ICON =
  '<svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path d="M5 13l4 4L19 7" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>'

const codeCopyTimers = new WeakMap<HTMLButtonElement, number>()

/** 空闲是复制图标。成功后换成紫色的勾，不写字。 */
function paintCodeCopy(copy: HTMLButtonElement, done: boolean): void {
  const label = t(done ? 'notes.quickNote.copied' : 'notes.quickNote.copyCode')
  copy.classList.toggle('done', done)
  copy.title = label
  copy.setAttribute('aria-label', label)
  copy.innerHTML = done ? CHECK_ICON : COPY_ICON
}

/**
 * 点击源码落点的计算:预览上的 (行, 列) → 文档里的绝对偏移。
 *
 * `codeFrom` 必须是**这一块**围栏正文的绝对起点。以前在整篇里 `indexOf(text)`,
 * 两个内容相同的代码块会永远命中第一个 —— 点第二块却把光标放进第一块。
 */
export function codeCaretOffset(
  lines: readonly string[],
  hit: { line: number; column: number },
  codeFrom: number
): number {
  let offset = codeFrom
  const line = Math.min(hit.line, lines.length - 1)
  for (let n = 0; n < line; n += 1) offset += (lines[n]?.length ?? 0) + 1
  return offset + Math.min(hit.column, lines[line]?.length ?? 0)
}

/** 点在预览上的位置映到围栏正文内部,预览才会让开。复制按钮不走这里 */
function placeCaretInCode(
  view: EditorView,
  el: HTMLElement,
  text: string,
  codeFrom: number,
  clientX: number,
  clientY: number
): void {
  const box = el.getBoundingClientRect()
  const style = getComputedStyle(el)
  const padX = Number.parseFloat(style.paddingLeft) || 0
  const padY = Number.parseFloat(style.paddingTop) || 0
  const lineHeight = Number.parseFloat(style.lineHeight) || 18
  const lines = text === '' ? [''] : text.split('\n')
  const hit = codeHitAt(lines, clientX - box.left, clientY - box.top, padX, padY, lineHeight)
  const max = view.state.doc.length
  const offset = Math.max(0, Math.min(max, codeCaretOffset(lines, hit, codeFrom)))
  view.dispatch({ selection: EditorSelection.cursor(offset) })
  view.focus()
}

const setDetailsOpen = StateEffect.define<{ key: string; open: boolean }>()

/** 点开或收起只记在编辑器里,不写回文件。改了正文就按源码里的 open 重新算 */
const detailsOpenField = StateField.define<ReadonlyMap<string, boolean>>({
  create: () => new Map(),
  update(value, tr) {
    if (tr.docChanged) return new Map()
    let next = value
    for (const effect of tr.effects) {
      if (!effect.is(setDetailsOpen)) continue
      const copy = new Map(next)
      copy.set(effect.value.key, effect.value.open)
      next = copy
    }
    return next
  }
})

/** widget 里的异步内容(图片加载、公式、图表)改变高度后,要让 CodeMirror 重新量 */
const sizeObservers = new WeakMap<HTMLElement, ResizeObserver>()

function measureOnResize(view: EditorView, el: HTMLElement): void {
  if (typeof ResizeObserver === 'undefined') return
  const observer = new ResizeObserver(() => view.requestMeasure())
  observer.observe(el)
  sizeObservers.set(el, observer)
}

function stopMeasuring(el: HTMLElement): void {
  sizeObservers.get(el)?.disconnect()
  sizeObservers.delete(el)
}

/** 这些元素自己处理事件(播放、跳转、折叠、勾选),点它们不该把光标拽回源码 */
const INTERACTIVE = 'a,button,input,textarea,select,label,video,audio,iframe,summary,.md-resize-handle'

/**
 * 点预览块 → 回到源码。`data-line` 是渲染器给出的块内行号,加上这段源码在文档里的
 * 起始行就是绝对行号;没有锚点(比如表格)就落在块首。
 */
function attachSourceClick(view: EditorView, host: HTMLElement, baseLine: number): void {
  host.addEventListener('mousedown', (event) => {
    const target = event.target
    if (!(target instanceof Element)) return
    if (target.closest(INTERACTIVE) !== null) return
    const anchor = target.closest('[data-line]')
    const offset = anchor === null ? 0 : Number(anchor.getAttribute('data-line')) || 0
    const lineNo = Math.min(view.state.doc.lines, Math.max(1, baseLine + offset))
    event.preventDefault()
    event.stopPropagation()
    const line = view.state.doc.line(lineNo)
    // 落在块范围**内部**:光标停在块首边界时,替换 widget 不会让位(边界不算命中),
    // 于是看起来「点了没反应」。往后挪一格,让源码行立刻顶上来。
    view.dispatch({ selection: EditorSelection.cursor(Math.min(line.to, line.from + 1)) })
    view.focus()
  })
}

/**
 * 整块交给预览渲染(表格、引用 / 提示块、公式块、图表、网页嵌入)。
 *
 * 源码原样带进预览:里面嵌套的表格、列表、代码、图片全都由同一套渲染器处理,
 * 不需要实时层再实现一遍。编辑仍是「点回源码」,所以这里不传任何回写回调。
 */
class PreviewBlockWidget extends WidgetType {
  constructor(
    readonly source: string,
    /** 这段源码第一行在文档里的行号(1-based) */
    readonly startLine: number,
    readonly kind: string
  ) {
    super()
  }

  toDOM(view: EditorView): HTMLElement {
    const host = document.createElement('div')
    host.className = `qn-block qn-block-${this.kind}`
    host.dataset.blockFrom = String(this.startLine)
    mountLiveMarkdown(host, this.source, `live-${this.startLine}`)
    measureOnResize(view, host)
    attachSourceClick(view, host, this.startLine)
    return host
  }

  eq(other: PreviewBlockWidget): boolean {
    return (
      other.source === this.source &&
      other.startLine === this.startLine &&
      other.kind === this.kind
    )
  }

  ignoreEvent(): boolean {
    return true
  }

  destroy(dom: HTMLElement): void {
    stopMeasuring(dom)
    unmountLiveMarkdown(dom)
  }
}

class CodeBlockWidget extends WidgetType {
  constructor(
    readonly text: string,
    readonly lang: string,
    readonly codeFrom: number
  ) {
    super()
  }
  toDOM(): HTMLElement {
    const el = document.createElement('pre')
    el.className = 'qn-code-block'
    el.dataset.codeFrom = String(this.codeFrom)
    paintCode(el, this.text, this.lang)
    const bar = document.createElement('div')
    bar.className = 'qn-code-bar'
    if (this.lang !== '') {
      const lang = document.createElement('span')
      lang.className = 'qn-code-lang'
      lang.textContent = this.lang
      bar.append(lang)
    }
    const copy = document.createElement('button')
    copy.type = 'button'
    copy.className = 'qn-code-copy'
    paintCodeCopy(copy, false)
    copy.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      void copyText(this.text).then((ok) => {
        if (!ok) return
        const pending = codeCopyTimers.get(copy)
        if (pending !== undefined) window.clearTimeout(pending)
        paintCodeCopy(copy, true)
        codeCopyTimers.set(
          copy,
          window.setTimeout(() => {
            codeCopyTimers.delete(copy)
            paintCodeCopy(copy, false)
          }, 1600)
        )
      })
    })
    bar.append(copy)
    el.append(bar)
    el.addEventListener('mousedown', (event) => {
      const target = event.target
      if (target instanceof Element && target.closest('.qn-code-copy') !== null) return
      const view = EditorView.findFromDOM(el)
      if (view === null) return
      event.preventDefault()
      event.stopPropagation()
      placeCaretInCode(view, el, this.text, this.codeFrom, event.clientX, event.clientY)
    })
    return el
  }
  eq(other: CodeBlockWidget): boolean {
    return other.text === this.text && other.lang === this.lang && other.codeFrom === this.codeFrom
  }
  ignoreEvent(): boolean {
    // 预览上的点击由自己放光标。交给 CodeMirror 会落在替换范围的边界,边界不算进源码
    return true
  }
}

class DetailsWidget extends WidgetType {
  constructor(
    readonly summary: string,
    readonly body: string,
    /** 正文第一行在文档里的行号(1-based);没有正文是 0 */
    readonly bodyFromLine: number,
    readonly open: boolean,
    readonly key: string
  ) {
    super()
  }
  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement('details')
    el.className = 'qn-details'
    el.open = this.open
    const summary = document.createElement('summary')
    summary.className = 'qn-summary'
    summary.textContent = this.summary === '' ? '…' : this.summary
    const body = document.createElement('div')
    body.className = 'qn-details-body'
    if (this.body !== '') {
      // 正文按预览排版(里面可以有列表、表格、代码、图片),不再是一整块纯文本
      mountLiveMarkdown(body, this.body, `live-details-${this.key}`)
      measureOnResize(view, body)
      attachSourceClick(view, body, this.bodyFromLine)
    }
    el.append(summary, body)
    el.addEventListener('toggle', () => {
      const found = EditorView.findFromDOM(el)
      if (found === null) return
      found.dispatch({ effects: setDetailsOpen.of({ key: this.key, open: el.open }) })
    })
    return el
  }
  eq(other: DetailsWidget): boolean {
    return (
      other.summary === this.summary &&
      other.body === this.body &&
      other.bodyFromLine === this.bodyFromLine &&
      other.open === this.open &&
      other.key === this.key
    )
  }
  ignoreEvent(event: Event): boolean {
    return event.type === 'mousedown' || event.type === 'click'
  }
  destroy(dom: HTMLElement): void {
    const body = dom.querySelector('.qn-details-body')
    if (body instanceof HTMLElement) {
      stopMeasuring(body)
      unmountLiveMarkdown(body)
    }
  }
}

function blockRange(
  state: EditorState,
  fromLine: number,
  toLine: number
): { from: number; to: number } | null {
  if (fromLine < 1 || toLine > state.doc.lines || fromLine > toLine) return null
  const from = state.doc.line(fromLine).from
  const to = toLine === state.doc.lines ? state.doc.line(toLine).to : state.doc.line(toLine + 1).from
  if (from >= to) return null
  return { from, to }
}

function selectionHits(state: EditorState, from: number, to: number): boolean {
  return state.selection.ranges.some((range) => range.from < to && range.to > from)
}

/** 围栏和折叠块整段替换。必须是状态字段:插件里的装饰不能盖住换行 */
const blockWidgets = StateField.define<DecorationSet>({
  create(state) {
    return buildBlockWidgets(state)
  },
  update(value, tr) {
    if (!tr.docChanged && !tr.selection && !tr.effects.some((effect) => effect.is(setDetailsOpen))) {
      return value
    }
    return buildBlockWidgets(tr.state)
  },
  provide: (field) => EditorView.decorations.from(field)
})

/** 一段 1-based 行区间 → 文档范围;这段不能被任何整块替换盖住 */
function maskedRanges(
  lines: readonly string[],
  fences: ReturnType<typeof closedFences>,
  details: ReturnType<typeof detailsBlocks>
): boolean[] {
  const masked = Array.from({ length: lines.length }, () => false)
  const mark = (fromLine: number, toLine: number): void => {
    for (let n = fromLine; n <= toLine && n <= lines.length; n += 1) masked[n - 1] = true
  }
  for (const fence of fences) mark(fence.fromLine, fence.toLine)
  for (const block of details) mark(block.fromLine, block.toLine)
  return masked
}

function buildBlockWidgets(state: EditorState): DecorationSet {
  const lines = state.doc.toString().split('\n')
  const openByKey = state.field(detailsOpenField, false) ?? new Map<string, boolean>()
  const ranges: { from: number; to: number; value: Decoration }[] = []
  const push = (fromLine: number, toLine: number, widget: WidgetType): void => {
    const span = blockRange(state, fromLine, toLine)
    if (span === null || selectionHits(state, span.from, span.to)) return
    ranges.push({
      from: span.from,
      to: span.to,
      value: Decoration.replace({ widget, block: true })
    })
  }
  const fences = closedFences(lines)
  const details = detailsBlocks(lines)
  const masked = maskedRanges(lines, fences, details)
  const source = (fromLine: number, toLine: number): string =>
    lines.slice(fromLine - 1, toLine).join('\n')

  for (const fence of fences) {
    if (isRichFence(fence.lang)) {
      // 图表 / 公式 / 网页嵌入 / 服务卡片:整块交给预览渲染(与预览逐像素同一套)
      push(fence.fromLine, fence.toLine, new PreviewBlockWidget(source(fence.fromLine, fence.toLine), fence.fromLine, 'fence'))
      continue
    }
    // 开围栏行的行尾 + 1 = 正文第一行的绝对起点;空围栏也落在替换范围内,
    // 选区一进去 widget 就让位,光标不会停在不可编辑的地方。
    const span = blockRange(state, fence.fromLine, fence.toLine)
    if (span === null || selectionHits(state, span.from, span.to)) continue
    const codeFrom = state.doc.line(fence.fromLine).to + 1
    ranges.push({
      from: span.from,
      to: span.to,
      value: Decoration.replace({
        widget: new CodeBlockWidget(fence.text, fence.lang, codeFrom),
        block: true
      })
    })
  }

  for (const block of details) {
    const key = `${state.doc.line(block.fromLine).from}:${lines[block.fromLine - 1]}`
    push(
      block.fromLine,
      block.toLine,
      new DetailsWidget(
        block.summary,
        source(block.bodyFromLine, block.bodyToLine),
        block.bodyFromLine,
        openByKey.get(key) ?? block.open,
        key
      )
    )
  }

  // 引用 / 提示块:正文可以有列表、表格、嵌套引用、代码 —— 全部交给预览
  for (const quote of quoteBlocks(lines)) {
    let inside = false
    for (let n = quote.fromLine; n <= quote.toLine; n += 1) {
      if (masked[n - 1] === true) inside = true
    }
    if (inside) continue
    push(quote.fromLine, quote.toLine, new PreviewBlockWidget(source(quote.fromLine, quote.toLine), quote.fromLine, 'quote'))
  }

  for (const math of mathBlocks(lines)) {
    let inside = false
    for (let n = math.fromLine; n <= math.toLine; n += 1) {
      if (masked[n - 1] === true) inside = true
    }
    if (inside) continue
    push(math.fromLine, math.toLine, new PreviewBlockWidget(source(math.fromLine, math.toLine), math.fromLine, 'math'))
  }

  // GFM 表格:表头 + 分隔行 + 连续数据行。围栏 / 折叠块里的不算(它们由外层整块处理)
  for (let i = 0; i < lines.length; i += 1) {
    if (masked[i] === true || !isTableRow(lines[i])) continue
    if (i + 1 >= lines.length || !isTableSep(lines[i + 1])) continue
    const block = parseTableBlock(lines, i)
    if (block === null) continue
    let inside = false
    for (let n = i; n <= block.to; n += 1) {
      if (masked[n] === true) inside = true
    }
    if (inside) continue
    push(i + 1, block.to + 1, new PreviewBlockWidget(source(i + 1, block.to + 1), i + 1, 'table'))
    i = block.to
  }

  // 围栏套进折叠块时两段会重叠,RangeSet 直接抛。留先开始的那一段,另一段仍是源码
  ranges.sort((a, b) => a.from - b.from || b.to - a.to)
  const chosen: { from: number; to: number; value: Decoration }[] = []
  for (const range of ranges) {
    if (chosen.some((have) => have.from < range.to && range.from < have.to)) continue
    chosen.push(range)
  }
  return Decoration.set(chosen, true)
}

const inlinePreview = StateField.define<DecorationSet>({
  create(state) {
    return buildLiveDecorations(state)
  },
  update(value, tr) {
    if (!tr.docChanged && !tr.selection) return value
    return buildLiveDecorations(tr.state)
  },
  provide: (field) => EditorView.decorations.from(field)
})

function buildLiveDecorations(state: EditorState): DecorationSet {
  const lines = state.doc.toString().split('\n')
  const raw = rawMarkdownLines(lines)
  // 引用 / 提示块整块由预览渲染;光标进去时整段显示源码,不再逐行藏 `>`
  for (const quote of quoteBlocks(lines)) {
    for (let n = quote.fromLine; n <= quote.toLine; n += 1) raw[n - 1] = true
  }
  const folded = detailsSourceLines(lines)
  const active = new Set<number>()
  for (const range of state.selection.ranges) {
    const from = state.doc.lineAt(range.from).number
    const to = state.doc.lineAt(range.to).number
    for (let n = from; n <= to; n += 1) active.add(n)
  }
  const builder = new RangeSetBuilder<Decoration>()
  for (let n = 1; n <= state.doc.lines; n += 1) {
    const line = state.doc.line(n)
    const plan = planLiveLine(line.text, {
      active: active.has(n),
      raw: raw[n - 1] === true || folded[n - 1] === true
    })
    if (plan.lineClass !== null) {
      builder.add(line.from, line.from, Decoration.line({ class: plan.lineClass }))
    }
    for (const span of plan.spans) {
      const deco = spanDecoration(span, line.from)
      if (deco === undefined) continue
      builder.add(line.from + span.from, line.from + span.to, deco)
    }
  }
  return builder.finish()
}

/** 实时模式下的一组扩展:行内排版 + 围栏/折叠块整块替换 */
export function createLiveExtensions(): Extension[] {
  return [detailsOpenField, blockWidgets, inlinePreview]
}

export function continueOnEnter(view: EditorView): boolean {
  const head = view.state.selection.main.head
  const line = view.state.doc.lineAt(head)
  if (inCodeBlock(view, head)) return false

  const quoteExit = planQuoteExit(line.text, head - line.from)
  if (quoteExit !== null) {
    view.dispatch({
      changes: { from: line.from + quoteExit.from, to: line.from + quoteExit.to },
      selection: EditorSelection.cursor(line.from + quoteExit.caret),
      userEvent: 'input'
    })
    return true
  }

  const docLines: string[] = []
  for (let n = 1; n <= view.state.doc.lines; n += 1) docLines.push(view.state.doc.line(n).text)
  const plan = planMarkdownContinuation(line.text, head - line.from, docLines, line.number - 1)
  if (plan === null) return false

  const changes: { from: number; to: number; insert: string }[] = []
  if (plan.normalize !== undefined) {
    changes.push({
      from: line.from + plan.normalize.from,
      to: line.from + plan.normalize.to,
      insert: plan.normalize.insert
    })
  }
  if (plan.insert !== '') {
    changes.push({ from: line.from + plan.insertAt, to: line.from + plan.insertAt, insert: plan.insert })
  }
  for (const item of plan.renumber ?? []) {
    const docLine = view.state.doc.line(line.number + item.lineOffset)
    changes.push({ from: docLine.from + item.from, to: docLine.from + item.to, insert: item.insert })
  }
  view.dispatch({
    changes,
    selection: EditorSelection.cursor(line.from + plan.caret),
    userEvent: 'input'
  })
  return true
}

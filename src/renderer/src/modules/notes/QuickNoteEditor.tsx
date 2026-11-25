// 便签小窗的正文。CodeMirror 6,但不是主编辑器那套源码模式:
// 光标所在行显示 Markdown 源码,其余行把记号藏起来并排版。
// 文件仍存源码。不带块手柄、选区浮条、大纲。

import { useEffect, useRef } from 'react'
import {
  EditorSelection,
  EditorState,
  Prec,
  RangeSetBuilder,
  StateEffect,
  StateField
} from '@codemirror/state'
import {
  Decoration,
  EditorView,
  WidgetType,
  keymap,
  placeholder as placeholderExt,
  type DecorationSet
} from '@codemirror/view'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { markdown, insertNewlineContinueMarkup } from '@codemirror/lang-markdown'
import { highlightCode } from '@lezer/highlight'
import { parserFor } from '../../lib/code-langs'
import { TOKEN_STYLE } from '../../lib/code-tokens'
import { t } from '../../i18n'
import { planMarkdownContinuation } from '../../lib/md-list-continuation'
import { planQuoteExit } from '../../lib/md-quote-continuation'
import { inCodeBlock } from '../../lib/editor-code-block'
import { handleTab, installTabFocusGuard } from '../../lib/editor-tab'
import { codeHitAt } from '../../lib/quick-note-code-hit'
import {
  closedFences,
  detailsBlocks,
  detailsSourceLines,
  planLiveLine,
  rawMarkdownLines,
  type LiveSpan
} from '../../lib/quick-note-live'

interface QuickNoteEditorProps {
  value: string
  onChange: (value: string) => void
  placeholder: string
  /** 每次挂载都从末尾开始。外观面板关掉后组件重建,光标回到末尾 */
  focusOnMount: boolean
  /** 收起时整块不可聚焦、不可键入;编辑器不卸载,展开时省一次重建 */
  inert?: boolean
}

const HIDE = Decoration.replace({})
const MARKS: Record<string, Decoration> = {
  strong: Decoration.mark({ class: 'qn-strong' }),
  em: Decoration.mark({ class: 'qn-em' }),
  strike: Decoration.mark({ class: 'qn-strike' }),
  code: Decoration.mark({ class: 'qn-code' }),
  link: Decoration.mark({ class: 'qn-link' }),
  sub: Decoration.mark({ class: 'qn-sub' }),
  sup: Decoration.mark({ class: 'qn-sup' })
}

function spanDecoration(span: LiveSpan): Decoration | undefined {
  if (span.kind === 'hide') return HIDE
  if (span.kind === 'bullet') return Decoration.replace({ widget: textWidget(span.label ?? '• ', 'qn-bullet') })
  if (span.kind === 'number') return Decoration.replace({ widget: textWidget(span.label ?? '', 'qn-number') })
  if (span.kind === 'task') {
    return Decoration.replace({
      widget: textWidget(span.label ?? '☐ ', span.checked === true ? 'qn-task qn-task-on' : 'qn-task')
    })
  }
  if (span.kind === 'wiki') return Decoration.replace({ widget: textWidget(span.label ?? '', 'qn-wiki') })
  if (span.kind === 'rule') return Decoration.replace({ widget: ruleWidget() })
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

class CodeBlockWidget extends WidgetType {
  constructor(
    readonly text: string,
    readonly lang: string
  ) {
    super()
  }
  toDOM(): HTMLElement {
    const el = document.createElement('pre')
    el.className = 'qn-code-block'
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
    copy.title = t('notes.quickNote.copyCode')
    copy.innerHTML = COPY_ICON
    copy.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      void navigator.clipboard.writeText(this.text).then(() => {
        copy.innerHTML = CHECK_ICON
        copy.classList.add('done')
        copy.title = t('notes.quickNote.copied')
        window.setTimeout(() => {
          copy.innerHTML = COPY_ICON
          copy.classList.remove('done')
          copy.title = t('notes.quickNote.copyCode')
        }, 1400)
      })
    })
    bar.append(copy)
    el.append(bar)
    el.addEventListener('mousedown', (event) => {
      const target = event.target
      if (target instanceof Element && target.closest('.qn-code-copy') !== null) return
      const view = viewRef.current
      if (view === null) return
      event.preventDefault()
      event.stopPropagation()
      placeCaretInCode(view, el, this.text, event.clientX, event.clientY)
    })
    return el
  }
  eq(other: CodeBlockWidget): boolean {
    return other.text === this.text && other.lang === this.lang
  }
  ignoreEvent(): boolean {
    // 预览上的点击由自己放光标。交给 CodeMirror 会落在替换范围的边界,边界不算进源码
    return true
  }
}

/** 点在预览上的位置映到围栏正文内部,预览才会让开。复制按钮不走这里 */
function placeCaretInCode(view: EditorView, el: HTMLElement, text: string, clientX: number, clientY: number): void {
  const box = el.getBoundingClientRect()
  const style = getComputedStyle(el)
  const padX = Number.parseFloat(style.paddingLeft) || 0
  const padY = Number.parseFloat(style.paddingTop) || 0
  const lineHeight = Number.parseFloat(style.lineHeight) || 18
  const lines = text === '' ? [''] : text.split('\n')
  const hit = codeHitAt(lines, clientX - box.left, clientY - box.top, padX, padY, lineHeight)
  const doc = view.state.doc.toString()
  let offset: number
  if (text === '') {
    const fence = doc.indexOf('```')
    if (fence < 0) return
    const lineEnd = doc.indexOf('\n', fence)
    offset = lineEnd < 0 ? fence + 3 : lineEnd + 1
  } else {
    const at = doc.indexOf(text)
    if (at < 0) return
    offset = at
    for (let n = 0; n < hit.line; n += 1) offset += (lines[n]?.length ?? 0) + 1
    offset += Math.min(hit.column, lines[hit.line]?.length ?? 0)
  }
  view.dispatch({ selection: EditorSelection.cursor(Math.max(0, Math.min(doc.length, offset))) })
  view.focus()
}

class DetailsWidget extends WidgetType {
  constructor(
    readonly summary: string,
    readonly body: string,
    readonly open: boolean,
    readonly key: string
  ) {
    super()
  }
  toDOM(): HTMLElement {
    const el = document.createElement('details')
    el.className = 'qn-details'
    el.open = this.open
    const summary = document.createElement('summary')
    summary.className = 'qn-summary'
    summary.textContent = this.summary === '' ? '…' : this.summary
    const body = document.createElement('div')
    body.className = 'qn-details-body'
    body.textContent = this.body
    el.append(summary, body)
    el.addEventListener('toggle', () => {
      const view = viewRef.current
      if (view === null) return
      view.dispatch({ effects: setDetailsOpen.of({ key: this.key, open: el.open }) })
    })
    return el
  }
  eq(other: DetailsWidget): boolean {
    return other.summary === this.summary && other.body === this.body && other.open === this.open && other.key === this.key
  }
  ignoreEvent(event: Event): boolean {
    return event.type === 'mousedown' || event.type === 'click'
  }
}

const viewRef = { current: null as EditorView | null }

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

function blockRange(state: EditorState, fromLine: number, toLine: number): { from: number; to: number } | null {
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
    if (!tr.docChanged && !tr.selection && !tr.effects.some((effect) => effect.is(setDetailsOpen))) return value
    return buildBlockWidgets(tr.state)
  },
  provide: (field) => EditorView.decorations.from(field)
})

function buildBlockWidgets(state: EditorState): DecorationSet {
  const lines = state.doc.toString().split('\n')
  const openByKey = state.field(detailsOpenField, false) ?? new Map<string, boolean>()
  const ranges: { from: number; to: number; value: Decoration }[] = []
  for (const fence of closedFences(lines)) {
    const span = blockRange(state, fence.fromLine, fence.toLine)
    if (span === null || selectionHits(state, span.from, span.to)) continue
    ranges.push({
      from: span.from,
      to: span.to,
      value: Decoration.replace({ widget: new CodeBlockWidget(fence.text, fence.lang), block: true })
    })
  }
  for (const block of detailsBlocks(lines)) {
    const span = blockRange(state, block.fromLine, block.toLine)
    if (span === null || selectionHits(state, span.from, span.to)) continue
    const key = `${span.from}:${lines[block.fromLine - 1]}`
    const body = lines
      .slice(block.fromLine, block.toLine - 1)
      .filter((line) => !/^\s*<summary>[\s\S]*<\/summary>\s*$/i.test(line))
      .join('\n')
    ranges.push({
      from: span.from,
      to: span.to,
      value: Decoration.replace({
        widget: new DetailsWidget(block.summary, body, openByKey.get(key) ?? block.open, key),
        block: true
      })
    })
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
      const deco = spanDecoration(span)
      if (deco === undefined) continue
      builder.add(line.from + span.from, line.from + span.to, deco)
    }
  }
  return builder.finish()
}

function continueOnEnter(view: EditorView): boolean {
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

export function QuickNoteEditor({ value, onChange, placeholder, focusOnMount, inert }: QuickNoteEditorProps): React.JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  useEffect(() => {
    const view = viewRef.current
    if (view === null || view.state.doc.toString().replace(/\n+$/, '') === value) return
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: value },
      selection: EditorSelection.cursor(value.length)
    })
  }, [value])

  useEffect(() => {
    const host = hostRef.current
    if (host === null) return
    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: value,
        extensions: [
          history(),
          markdown(),
          detailsOpenField,
          blockWidgets,
          inlinePreview,
          placeholderExt(placeholder),
          EditorView.lineWrapping,
          Prec.highest(
            keymap.of([
              { key: 'Enter', run: (view) => continueOnEnter(view) || insertNewlineContinueMarkup(view) },
              { key: 'Tab', run: (view) => handleTab(view, 'in'), shift: (view) => handleTab(view, 'out') }
            ])
          ),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) onChangeRef.current(update.state.doc.toString().replace(/\n+$/, ''))
          }),
          EditorView.contentAttributes.of({ 'data-quick-note-input': 'true', spellcheck: 'false' })
        ]
      })
    })
    viewRef.current = view
    const removeTabGuard = installTabFocusGuard(view)
    const scroller = view.scrollDOM
    let scrollTimer: ReturnType<typeof setTimeout> | null = null
    const onScroll = (): void => {
      host.classList.add('is-scrolling')
      if (scrollTimer !== null) clearTimeout(scrollTimer)
      scrollTimer = setTimeout(() => host.classList.remove('is-scrolling'), 600)
    }
    scroller.addEventListener('scroll', onScroll)
    // CodeMirror 在行尾按回车会留下结尾换行,便签的标题/正文切分不认这个
    ;(host as HTMLElement & { quickNoteDoc?: () => string }).quickNoteDoc = () =>
      view.state.doc.toString().replace(/\n+$/, '')
    if (focusOnMount) {
      view.focus()
      view.dispatch({ selection: EditorSelection.cursor(view.state.doc.length) })
    }
    return () => {
      scroller.removeEventListener('scroll', onScroll)
      if (scrollTimer !== null) clearTimeout(scrollTimer)
      removeTabGuard()
      view.destroy()
      viewRef.current = null
    }
    // 只在挂载时建一次。外观面板关掉后组件重建,带上当时的正文
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return <div ref={hostRef} className="quick-note-editor" inert={inert === true} />
}

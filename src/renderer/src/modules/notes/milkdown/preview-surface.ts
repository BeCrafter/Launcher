// 实时档里那些预览已经做过的块。
// 图、公式、网页嵌入仍用预览那一套画；普通 GFM 表格也整张交给预览，
// 样式声明是表头上方的一段 HTML 注释(可以一行,也可以多行)。
// 图片留在编辑器里改，写回走同一套源码函数。

import { type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Plugin, PluginKey } from '@milkdown/prose/state'
import { Decoration, DecorationSet, type EditorView } from '@milkdown/prose/view'
import type { Node as ProseNode } from '@milkdown/prose/model'
import { renderMarkdown, type CalloutKind, type DiagramBlock, type EmbedSpec, type ServiceBlock, type TableLabels, type WikiLabels } from '../../../lib/markdown'
import type { FragmentScope } from '../../../lib/live-fragment'
import { fenceStep } from '../../../lib/list-markers'
import { QUOTE_PREFIX_RE } from '../../../lib/md-list-syntax'
import { alignOpenOf, isAlignClose } from '../../../lib/note-align'
import {
  findEmbedRange,
  setEmbedSizeInBody,
  type EmbedRange,
  type MediaSize,
  type MediaTarget
} from '../../../lib/note-media-size'
import { findMathRange } from '../../../lib/note-math'
import { isTableRow, isTableSep, splitRow, tableStyleCommentAbove } from '../../../lib/note-table-edit'
import { tableStyleCommentBlockOf } from '@shared/note-table-style'
import type { WikiLink, WikiResolution } from '@shared/wikilinks'
import { selectionInReadonly } from './live-selection-owner'

/** 算「哪些块交给预览画」只需要这两样；模块选中层和预览层共用同一份。 */
export interface SurfaceSource {
  /** 整篇正文，含前言。 */
  body(): string
  /** 前言占几行。编辑器里的行号要加上它才对得上整篇。 */
  prefixLines(): number
}

export interface PreviewSurfaceHandlers extends SurfaceSource {
  /** 用一段新正文替换当前正文。 */
  replaceBody(next: string): void
  resolveImage(src: string): string | null
  renderDiagram(block: DiagramBlock): ReactNode
  /** 实时服务卡片。不传或返回 null 时,```service 围栏仍按代码块显示。 */
  renderService?(block: ServiceBlock): ReactNode
  renderMath(tex: string, display: boolean): ReactNode
  highlight(code: string, lang: string, key: string): ReactNode
  copyCodeLabel: string
  /** 复制成功后按钮上的文案。不传则按钮自己用英文 Copied */
  copyCodeDoneLabel?: string
  /** 空的提示块显示哪种语言的默认标题。 */
  calloutLabel?: (kind: CalloutKind) => string
  /** 画出来的图片 / 音视频 / PDF 拖完角柄，按源文行号写回尺寸。 */
  onResizeMedia?(target: MediaTarget, size: MediaSize): void
  /** 改网页嵌入的地址 / 高度（围栏行区间 + 解析出来的规格）。 */
  onEditEmbed?(range: EmbedRange, spec: EmbedSpec): void
  /** 嵌入编辑按钮的文案。 */
  embedLabels?: { edit: string }
  /** 改块级公式（围栏 / `$$` 块的行区间 + TeX）。 */
  onEditMath?(range: EmbedRange, tex: string): void
  mathLabels?: { edit: string }
  /** 改对齐包裹里的正文（行区间含首尾标签行 + 中间 Markdown）。 */
  onEditAlign?(range: EmbedRange, inner: string): void
  alignLabels?: { edit: string }
  tableLabels: TableLabels
  resolveWiki(target: string): WikiResolution | null
  onWikiClick(link: WikiLink, resolved: WikiResolution | null): void
  wikiLabels: WikiLabels
}

const PAINTED = new Set(['mermaid', 'math', 'embed', 'service'])

// 预览自己认的一段 HTML：段落对齐包裹。它跨多个段落，不能按单个节点画，
// 这里按源码行把它们整段收起来，盖一层预览排好的结果。
// 折叠块不在这里 —— 它是编辑器里的真节点，标题和正文都能改（见 live-details.ts）。

export interface FenceBlock {
  id: string
  from: number
  line: number
  lang: string
  /** 源码里的整段围栏（含信息串与闭合行）。 */
  source: string
}

/** 预览排好的整段 HTML 块。from/to 是 ProseMirror 里要藏起来的节点范围。 */
export interface HtmlRun {
  id: string
  from: number
  to: number
  /** 正文里的行下标（不含前言）。 */
  line: number
  source: string
}

/** 独占一段的图片 / 音视频 / PDF。交给预览那套媒体盒子，缩放角柄才和预览一样。 */
export interface MediaRun {
  id: string
  from: number
  to: number
  line: number
  source: string
}

/**
 * 普通 GFM 表格。格子里有 `<br>` 时（`- 甲<br>- 乙`、```bash<br>…```
 * 这类「一行源文里的迷你文档」），预览会按块排，编辑器里的表格只当字面文字。
 * 格子里有图片时也一样：预览按 alt 里的 `|80` / `|x140` 定尺寸并按媒体盒子排，
 * 编辑器把 alt 整串当文字、图按原始大小塞进格子。
 * 这两种表整张交给预览画，格子、列宽、加行加列仍是预览那一套。
 */
export interface TableRun {
  id: string
  from: number
  to: number
  line: number
  source: string
  /** 紧贴表头上方的样式注释节点(要一起藏掉);没有注释时是 undefined */
  styleFrom?: number
  styleTo?: number
}

interface Mounted {
  root: Root
  signature: string
}

const surfaceKey = new PluginKey('live-preview-surface')

export interface SurfaceBlocks {
  fences: FenceBlock[]
  html: HtmlRun[]
  media: MediaRun[]
  tables: TableRun[]
}

/**
 * 一次算出要接管的块。折叠 / 对齐这类跨段 HTML 整段都由预览重排，
 * 里面的围栏和图片已经画在那一份里 —— 再在顶层盖一层 widget 会出现两遍。
 */
export function surfaceBlocksOf(doc: ProseNode, handlers: SurfaceSource): SurfaceBlocks {
  const html = htmlRunsOf(doc, handlers)
  const inside = (pos: number): boolean => html.some((run) => pos >= run.from && pos < run.to)
  return {
    fences: fencesOf(doc, handlers).filter((block) => !inside(block.from)),
    html,
    media: mediaRunsOf(doc, handlers).filter((run) => !inside(run.from)),
    tables: tableRunsOf(doc, handlers).filter((run) => !inside(run.from))
  }
}

/** 双击格子弹出的输入框：事件整个交给 textarea，编辑器不要插手。 */
function cellInputEvent(event: Event): boolean {
  return event.target instanceof Element && event.target.closest('.md-cell-input') !== null
}

/** 特殊围栏盖一层预览。语言或正文变了才重画。 */
export function previewSurfacePlugin(handlers: PreviewSurfaceHandlers): Plugin {
  const mounted = new Map<string, Mounted>()
  const paint = (view: EditorView): void => {
    const seen = new Set<string>()
    const blocks = surfaceBlocksOf(view.state.doc, handlers)
    for (const block of blocks.fences) {
      seen.add(block.id)
      // 签名用源码原文：围栏信息串里的 `width=` / `border=` 不在编辑器的节点属性上，
      // 只比语言和正文的话，拖完宽不会重画。
      const current = mounted.get(block.id)
      if (current !== undefined && current.signature === block.source) continue
      const host = view.dom.querySelector(`[data-live-fence="${block.id}"]`)
      if (!(host instanceof HTMLElement)) continue
      const root = current?.root ?? createRoot(host)
      root.render(renderSource(block.source, block.id, handlers, block.line))
      mounted.set(block.id, { root, signature: block.source })
    }
    for (const run of blocks.html) {
      seen.add(run.id)
      const current = mounted.get(run.id)
      if (current !== undefined && current.signature === run.source) continue
      const host = view.dom.querySelector(`[data-live-html="${run.id}"]`)
      if (!(host instanceof HTMLElement)) continue
      const root = current?.root ?? createRoot(host)
      root.render(renderSource(run.source, run.id, handlers, run.line, { mode: 'line' }))
      mounted.set(run.id, { root, signature: run.source })
    }
    for (const run of blocks.media) {
      seen.add(run.id)
      const current = mounted.get(run.id)
      if (current !== undefined && current.signature === run.source) continue
      const host = view.dom.querySelector(`[data-live-media="${run.id}"]`)
      if (!(host instanceof HTMLElement)) continue
      const root = current?.root ?? createRoot(host)
      root.render(renderSource(run.source, run.id, handlers, run.line))
      mounted.set(run.id, { root, signature: run.source })
    }
    for (const run of blocks.tables) {
      seen.add(run.id)
      const current = mounted.get(run.id)
      if (current !== undefined && current.signature === run.source) continue
      const host = view.dom.querySelector(`[data-live-table="${run.id}"]`)
      if (!(host instanceof HTMLElement)) continue
      const root = current?.root ?? createRoot(host)
      root.render(renderSource(run.source, run.id, handlers, run.line))
      mounted.set(run.id, { root, signature: run.source })
    }
    for (const [id, entry] of mounted) {
      if (seen.has(id)) continue
      entry.root.unmount()
      mounted.delete(id)
    }
  }

  return new Plugin({
    key: surfaceKey,
    props: {
      decorations(state) {
        const marks: Decoration[] = []
        const blocks = surfaceBlocksOf(state.doc, handlers)
        for (const block of blocks.fences) {
          const node = state.doc.nodeAt(block.from)
          if (node !== null) {
            // 源码块藏起来，只留上面画好的预览。否则同一段会出现两遍。
            marks.push(Decoration.node(block.from, block.from + node.nodeSize, { class: 'md-live-fence-src' }))
          }
          marks.push(
            Decoration.widget(
              block.from,
              () => {
                const el = document.createElement('div')
                el.className = 'md-live-fence'
                el.dataset.liveFence = block.id
                el.contentEditable = 'false'
                return el
              },
              { side: -1, ignoreSelection: true, key: block.id }
            )
          )
        }
        for (const run of blocks.html) {
          // 整段源码段落藏起来，只留上面画好的那份。
          for (let pos = run.from; pos < run.to; ) {
            const node = state.doc.nodeAt(pos)
            if (node === null) break
            marks.push(Decoration.node(pos, pos + node.nodeSize, { class: 'md-live-html-src' }))
            pos += node.nodeSize
          }
          marks.push(
            Decoration.widget(
              run.from,
              () => {
                const el = document.createElement('div')
                el.className = 'md-live-html'
                el.dataset.liveHtml = run.id
                makeSelectable(el)
                return el
              },
              {
                side: -1,
                ignoreSelection: true,
                key: run.id,
                // 对齐块里也能套表格，格子弹出的输入框要拿到完整的键盘 / 输入法事件。
                stopEvent: cellInputEvent
              }
            )
          )
        }
        for (const run of blocks.media) {
          // 图片节点本身藏起来，换成预览的媒体盒子（带缩放角柄）。
          for (let pos = run.from; pos < run.to; ) {
            const node = state.doc.nodeAt(pos)
            if (node === null) break
            marks.push(Decoration.node(pos, pos + node.nodeSize, { class: 'md-live-media-src' }))
            pos += node.nodeSize
          }
          marks.push(
            Decoration.widget(
              run.from,
              () => {
                const el = document.createElement('div')
                el.className = 'md-live-media'
                el.dataset.liveMedia = run.id
                el.contentEditable = 'false'
                return el
              },
              { side: -1, ignoreSelection: true, key: run.id }
            )
          )
        }
        for (const run of blocks.tables) {
          // 有 <br> 迷你文档或图片的表格整张换成预览排好的那份（编辑器里的格子只认字面 <br>、
          // 也不认 alt 里的图片尺寸）。
          marks.push(Decoration.node(run.from, run.to, { class: 'md-live-table-src' }))
          // 样式声明注释随表格一起收进 widget,编辑器里不再单画一行原文。
          if (run.styleFrom !== undefined && run.styleTo !== undefined) {
            marks.push(
              Decoration.node(run.styleFrom, run.styleTo, { class: 'md-live-table-src' })
            )
          }
          marks.push(
            Decoration.widget(
              run.from,
              () => {
                const el = document.createElement('div')
                el.className = 'md-live-table'
                el.dataset.liveTable = run.id
                makeSelectable(el)
                return el
              },
              {
                side: -1,
                ignoreSelection: true,
                key: run.id,
                // 格子弹出的输入框要拿到完整的键盘 / 输入法事件。让编辑器忽略从它
                // 冒上来的事件——否则回车、退格会被 keymap 当成改正文并
                // preventDefault 掉（表现：能打字，但回车不换行、退格删不掉），
                // 输入法的 composition 事件也会被编辑器当成正文输入处理。
                stopEvent: cellInputEvent
              }
            )
          )
        }
        // 预览把 HTML 注释整段藏起来。没挂到表格上的注释(或表格暂时解析不出来时)
        // 在编辑器里同样不能露出一行原文,否则实时档和预览对不上。
        for (const comment of commentOnlyBlocks(state.doc, blocks.tables)) {
          marks.push(
            Decoration.node(comment.from, comment.to, { class: 'md-live-html-src' })
          )
        }
        return DecorationSet.create(state.doc, marks)
      }
    },
    view(editorView) {
      queueMicrotask(() => paint(editorView))
      const unattach = attachSelectGuard(editorView.dom.ownerDocument, editorView.dom)
      // 围栏里的错误源码是异步画出来的；挂一个观察器，出现时把它标成只读可选区。
      const readable = new MutationObserver(() => markReadableFenceText(editorView.dom))
      readable.observe(editorView.dom, { childList: true, subtree: true })
      markReadableFenceText(editorView.dom)
      // 写回大约晚一拍：插入图片的这次 dispatch 里，正文还是旧的，
      // 预览画不出媒体盒子；等 store 里正文更新、装饰重算时文档本身没变
      // (`doc.eq` 为真) —— 只看文档变化就会漏掉这一次，留下一个空盒子。
      let paintedBody = handlers.body()
      return {
        update(view, prev) {
          const body = handlers.body()
          if (!view.state.doc.eq(prev.doc) || body !== paintedBody) {
            paintedBody = body
            paint(view)
          }
        },
        destroy() {
          unattach()
          readable.disconnect()
          for (const entry of mounted.values()) entry.root.unmount()
          mounted.clear()
        }
      }
    }
  })
}

/**
 * 预览画出来的表格 / 对齐块把 `contenteditable` 打开，让里面的字能像预览档一样框选、复制。
 * 它们仍然**不可改**：捕获阶段拦下所有会改内容的输入，并把 mousedown 从 ProseMirror
 * 手里拿走（否则它会立刻把选区收成光标，看起来就是「双击之后光标没了」）。
 */
function makeSelectable(el: HTMLElement): void {
  el.contentEditable = 'true'
  el.spellcheck = false
  el.dataset.liveSelectable = ''
}

function insideSelectable(event: Event): boolean {
  const target = event.target
  return target instanceof Element && target.closest('[data-live-selectable]') !== null
}

/** 双击格子弹出来的输入框：它就是要给人打字的，不能拦。 */
function insideControl(event: Event): boolean {
  const target = event.target
  return target instanceof Element && target.closest('textarea, input, select') !== null
}

/**
 * 只读区里还能安全交给浏览器的按键：移动光标、复制。
 * 其余按键（输入字符、退格、删除、回车、格式快捷键）都不能落到正文的旧选区上。
 */
const READONLY_SAFE_KEYS = new Set([
  'Shift',
  'Control',
  'Alt',
  'Meta',
  'CapsLock',
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'Escape',
  'Tab',
  'ContextMenu'
])

function readonlySafeKey(event: KeyboardEvent): boolean {
  if (READONLY_SAFE_KEYS.has(event.key)) return true
  if (!event.metaKey && !event.ctrlKey) return false
  return event.key.toLowerCase() === 'c'
}

function attachSelectGuard(doc: Document, root: Element): () => void {
  const onMouseDown = (event: MouseEvent): void => {
    if (insideSelectable(event)) event.stopPropagation()
  }
  const onBeforeInput = (event: Event): void => {
    if (insideControl(event)) return
    if (insideSelectable(event) || selectionInReadonly(doc, root)) event.preventDefault()
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    if (insideControl(event)) return
    if (!insideSelectable(event) && !selectionInReadonly(doc, root)) return
    if (readonlySafeKey(event)) return
    event.preventDefault()
    // 不把按键交给 ProseMirror：它按的还是正文里上一次的选区。
    event.stopPropagation()
  }
  // 复制保留浏览器原生行为（选中的就是只读区里那几个字），只挡 ProseMirror
  // 用自己的旧选区接管 copy。剪切会改文档，只读区里直接取消。
  const onCopy = (event: ClipboardEvent): void => {
    if (!selectionInReadonly(doc, root)) return
    event.stopPropagation()
  }
  const onCut = (event: ClipboardEvent): void => {
    if (!selectionInReadonly(doc, root)) return
    event.preventDefault()
    event.stopPropagation()
  }
  const types = ['beforeinput', 'compositionstart', 'paste', 'drop', 'dragover'] as const
  doc.addEventListener('mousedown', onMouseDown, true)
  doc.addEventListener('keydown', onKeyDown, true)
  doc.addEventListener('copy', onCopy, true)
  doc.addEventListener('cut', onCut, true)
  for (const type of types) doc.addEventListener(type, onBeforeInput, true)
  return () => {
    doc.removeEventListener('mousedown', onMouseDown, true)
    doc.removeEventListener('keydown', onKeyDown, true)
    doc.removeEventListener('copy', onCopy, true)
    doc.removeEventListener('cut', onCut, true)
    for (const type of types) doc.removeEventListener(type, onBeforeInput, true)
  }
}

/**
 * 特殊围栏里的错误源码、公式原文、嵌入地址是**可读文字**。
 * 把它们标成只读可选区：框选 / 复制走浏览器原生，打字仍被上面的守卫拦下。
 * 图表画布、媒体、iframe 不在此列，仍由模块选中层接管。
 */
const READABLE_FENCE_TEXT =
  '[data-live-fence] .md-mermaid-error, [data-live-fence] .md-math-error, [data-live-fence] .md-embed-url'

function markReadableFenceText(root: Element): void {
  for (const el of root.querySelectorAll<HTMLElement>(READABLE_FENCE_TEXT)) {
    if (el.dataset.liveSelectable !== undefined) continue
    el.contentEditable = 'true'
    el.spellcheck = false
    el.dataset.liveSelectable = ''
  }
}

function fencesOf(doc: ProseNode, handlers: SurfaceSource): FenceBlock[] {
  const body = handlers.body()
  const prefix = handlers.prefixLines()
  const lines = body.split('\n')
  const out: FenceBlock[] = []
  let cursor = prefix
  eachBlock(doc, (node, pos) => {
    if (node.type.name !== 'code_block') return
    const attrInfo = String(node.attrs.language ?? '')
    // Crepe 的 LaTeX 把 `$$` 公式块解析成语言为 latex 的代码块，写回时再变回 `$$`。
    // 预览那边 `$$` 是 .md-math-block，这里也交给预览画；找不到对应的 `$$`
    // 源码（用户手写的 ```latex 围栏）就不接管，留给普通代码块。
    const latex = attrInfo.trim().toLowerCase() === 'latex'
    const lang = latex ? 'math' : fenceLanguage(attrInfo)
    if (!PAINTED.has(lang)) return
    const code = node.textContent
    /*
     * 用**源码里那一段**，不要拿节点属性拼。Milkdown 的 code_block 只存语言，
     * 围栏信息串的其余部分（`width=` / `border=` / `color=` …）不在节点上 ——
     * 拼出来的源码会丢掉它们，拖完宽也不会重画。
     * 引用 / 提示块里的围栏行带着 `> `，比较和渲染都先剥掉这一段。
     * 找不到对应源码块（多行空行等导致的错位）就退回属性拼法，至少还能画。
     */
    const found = latex
      ? findMathBlockSource(lines, cursor, code)
      : findFenceSource(lines, cursor, lang, code)
    if (found === null) {
      if (latex) return
      out.push({
        id: `fence-${pos}`,
        from: pos,
        line: cursor - prefix,
        lang,
        source: `\`\`\`${attrInfo}\n${code}\n\`\`\``
      })
      return
    }
    cursor = found.close + 1
    out.push({
      id: `fence-${pos}`,
      from: pos,
      line: found.open - prefix,
      lang,
      source: lines
        .slice(found.open, found.close + 1)
        .map(stripQuote)
        .join('\n')
    })
  })
  return out
}

/** 顶层和引用 / 提示块 / 列表里的块都走一遍，位置按整篇算。 */
function eachBlock(doc: ProseNode, visit: (node: ProseNode, pos: number) => void): void {
  const walk = (node: ProseNode, pos: number): void => {
    node.forEach((child, offset) => {
      const at = pos + 1 + offset
      visit(child, at)
      walk(child, at)
    })
  }
  doc.forEach((child, offset) => {
    visit(child, offset)
    walk(child, offset)
  })
}

/** 与 eachBlock 同一套遍历，额外给出**同一父级**里的前一个兄弟。 */
interface PrevSibling {
  node: ProseNode
  pos: number
}

function eachBlockWithPrev(
  doc: ProseNode,
  visit: (node: ProseNode, pos: number, prev: PrevSibling | null) => void
): void {
  const walk = (node: ProseNode, pos: number): void => {
    let prev: PrevSibling | null = null
    node.forEach((child, offset) => {
      const at = pos + 1 + offset
      visit(child, at, prev)
      walk(child, at)
      prev = { node: child, pos: at }
    })
  }
  let prev: PrevSibling | null = null
  doc.forEach((child, offset) => {
    visit(child, offset, prev)
    walk(child, offset)
    prev = { node: child, pos: offset }
  })
}

/** 引用前缀只影响「这一行在哪个盒子里」，围栏和图片本身按剥掉前缀的源码画。 */
function stripQuote(line: string): string {
  return line.replace(QUOTE_PREFIX_RE, '')
}

const FENCE_OPEN_RE = /^([ \t]{0,3}(?:>[ \t]?)+)?\s*(`{3,}|~{3,})(.*)$/

/** 往后找一段与节点语言、正文都相同的围栏源码；引用里的围栏也认。 */
function findFenceSource(
  lines: string[],
  from: number,
  lang: string,
  code: string
): { open: number; close: number } | null {
  for (let i = Math.max(0, from); i < lines.length; i += 1) {
    const m = FENCE_OPEN_RE.exec(lines[i])
    if (m === null) continue
    if (fenceLanguage(m[3]) !== lang) continue
    const marker = m[2]
    const closeRe = new RegExp('^\\s*' + marker[0] + '{' + marker.length + ',}\\s*$')
    const content: string[] = []
    let j = i + 1
    while (j < lines.length && !closeRe.test(stripQuote(lines[j]))) {
      content.push(stripQuote(lines[j++]))
    }
    if (j >= lines.length) continue
    if (content.join('\n') !== code) continue
    return { open: i, close: j }
  }
  return null
}

function fenceLanguage(info: string): string {
  return info.trim().split(/\s+/)[0]?.toLowerCase() ?? ''
}

/**
 * 往后找一段 `$$ … $$` 公式块，正文与节点一致。围栏里的 `$$` 行不算。
 * 返回的 open / close 是**整段**（含两行 `$$`），交给预览按 `$$` 重新渲染。
 */
function findMathBlockSource(
  lines: string[],
  from: number,
  code: string
): { open: number; close: number } | null {
  let fence: ReturnType<typeof fenceStep>['fence'] = null
  for (let i = Math.max(0, from); i < lines.length; i += 1) {
    const step = fenceStep(lines[i], fence)
    fence = step.fence
    if (step.inside) continue
    if (stripQuote(lines[i]).trim() !== '$$') continue
    const open = i
    const body: string[] = []
    let j = i + 1
    while (j < lines.length && stripQuote(lines[j]).trim() !== '$$') body.push(stripQuote(lines[j++]))
    if (j >= lines.length) return null
    const text = body.join('\n')
    if (text === code || text.trim() === code.trim()) return { open, close: j }
    i = j
  }
  return null
}

interface BlockPos {
  pos: number
  node: ProseNode
}

/** 顶层块和它的文字。软换行当成 `\n`，对齐块的判断按行来。 */
function blockText(node: ProseNode): string {
  return node.textBetween(0, node.content.size, '\n', (leaf) => {
    if (leaf.type.name === 'hard_break') return '\n'
    // 裸 HTML 行在 Milkdown 里是叶子节点，原文在 attrs.value 上，textContent 是空的。
    if (leaf.type.name === 'html') return String((leaf.attrs as Record<string, unknown>).value ?? '')
    return leaf.text ?? ''
  })
}

function findForward(lines: string[], from: number, test: (line: string) => boolean): number {
  for (let i = Math.max(0, from); i < lines.length; i += 1) {
    if (test(lines[i])) return i
  }
  return -1
}

/** 会装块内容的容器：对齐包裹可以出现在这些节点的正文里。 */
const ALIGN_CONTAINERS = new Set(['details_block', 'blockquote', 'list_item'])

/**
 * 找出预览要整段接管的 HTML 块：`<div align=…>` 对齐包裹。
 *
 * 它由多段普通段落组成，只看单个节点拼不出原来的源码 —— 按源码行把整段切回来，
 * 交给预览那套渲染。找不到闭合行就不接管，宁可露出原文也不吞掉后半篇。
 *
 * 折叠块 / 引用 / 列表项里的正文也走一遍（按文档顺序），否则折叠块里套的对齐
 * 包裹会把 `<div align=…>` 那两行当成正文露出来。
 */
function htmlRunsOf(doc: ProseNode, handlers: SurfaceSource): HtmlRun[] {
  const body = handlers.body()
  const prefix = handlers.prefixLines()
  const lines = body.split('\n')
  const runs: HtmlRun[] = []
  let cursor = prefix

  const walk = (parent: ProseNode, basePos: number, top: boolean): void => {
    const blocks: BlockPos[] = []
    parent.forEach((node, offset) => {
      blocks.push({ pos: top ? offset : basePos + 1 + offset, node })
    })
    let i = 0
    while (i < blocks.length) {
      const block = blocks[i]
      const first = blockText(block.node).split('\n')[0].trim()
      const align = alignOpenOf(first)
      if (align === null) {
        walkChildren(block.node, block.pos)
        i += 1
        continue
      }
      const alignTag = align.tag
      const openIdx = findForward(lines, cursor, (line) => alignOpenOf(line)?.tag === alignTag)
      if (openIdx < 0) {
        walkChildren(block.node, block.pos)
        i += 1
        continue
      }
      const closeIdx = findForward(lines, openIdx + 1, (line) => isAlignClose(line, alignTag))
      if (closeIdx < 0) {
        walkChildren(block.node, block.pos)
        i += 1
        continue
      }
      const closeText = lines[closeIdx].trim()
      // 从这一段起往下吃，直到遇到写着闭合行的段落。
      let j = i
      let endPos = -1
      while (j < blocks.length) {
        const nodeLines = blockText(blocks[j].node).split('\n')
        if (nodeLines.some((line) => line.trim() === closeText)) {
          endPos = blocks[j].pos + blocks[j].node.nodeSize
          break
        }
        j += 1
      }
      if (endPos < 0) {
        walkChildren(block.node, block.pos)
        i += 1
        continue
      }
      runs.push({
        id: `html-${block.pos}`,
        from: block.pos,
        to: endPos,
        line: openIdx - prefix,
        source: lines.slice(openIdx, closeIdx + 1).join('\n')
      })
      cursor = closeIdx + 1
      i = j + 1
    }
  }

  const walkChildren = (node: ProseNode, pos: number): void => {
    if (!ALIGN_CONTAINERS.has(node.type.name)) return
    walk(node, pos, false)
  }

  walk(doc, 0, true)
  return runs
}

/**
 * 独占一段的图片写成 `![](…)`。预览会把它包成媒体盒子（悬停出缩放角柄），
 * 实时档的图片节点没有这一层，这里换成预览排出来的那一份。
 *
 * 不接管段落里夹着文字的图片 —— 那种要留在编辑器里随文字一起改。
 */
/**
 * 这些盒子里的图片留在编辑器里按行内排：预览的列表项、标题和表格格子都按行内
 * 解析图片，只有独占一段的图片才会包成媒体盒子。若把这些也接管，
 * 配对用的「往后找第一条 ![…](…)」会先被格子里的图片占掉，后面顶层的图片全部错位。
 */
const INLINE_IMAGE_CONTAINERS = new Set([
  'table',
  'table_header_row',
  'table_row',
  'table_cell',
  'bullet_list',
  'ordered_list',
  'list_item',
  'heading'
])

function mediaRunsOf(doc: ProseNode, handlers: SurfaceSource): MediaRun[] {
  const body = handlers.body()
  const prefix = handlers.prefixLines()
  const lines = body.split('\n')
  const runs: MediaRun[] = []
  let cursor = prefix
  const visit = (node: ProseNode, pos: number, inlineOnly: boolean): void => {
    if (!inlineOnly && node.type.name === 'paragraph' && node.childCount === 1) {
      const only = node.firstChild
      if (only !== null && only.type.name === 'image') {
        const src = String((only.attrs as Record<string, unknown>).src ?? '')
        if (src !== '') {
          const idx = findForward(lines, cursor, (line) => {
            const text = stripQuote(line).trim()
            return text.startsWith('![') && text.includes(src) && /^!\[[\s\S]*\]\([\s\S]*\)\s*$/.test(text)
          })
          if (idx >= 0) {
            cursor = idx + 1
            runs.push({
              id: `media-${pos}`,
              from: pos,
              to: pos + node.nodeSize,
              line: idx - prefix,
              source: stripQuote(lines[idx])
            })
          }
        }
      }
    }
    node.forEach((child, offset) => {
      visit(child, pos + 1 + offset, inlineOnly || INLINE_IMAGE_CONTAINERS.has(child.type.name))
    })
  }
  doc.forEach((child, offset) => {
    visit(child, offset, INLINE_IMAGE_CONTAINERS.has(child.type.name))
  })
  return runs
}

/**
 * 正文里 GFM 表格在源码中的行范围。围栏整段跳过 —— 缩进代码块里出现 `|` 也不当表。
 * 紧贴表头上方的样式声明注释归进这一段(open 提前一行),预览要连着注释一起排。
 */
function sourceTableSpans(lines: string[]): { open: number; close: number; styled: boolean; header: string }[] {
  const spans: { open: number; close: number; styled: boolean; header: string }[] = []
  let i = 0
  while (i < lines.length) {
    const raw = stripQuote(lines[i])
    const fence = raw.match(/^\s*(`{3,}|~{3,})/)
    if (fence !== null) {
      const marker = fence[1]
      const closeRe = new RegExp('^\\s*' + marker[0] + '{' + marker.length + ',}\\s*$')
      i += 1
      while (i < lines.length && !closeRe.test(stripQuote(lines[i]))) i += 1
      i += 1
      continue
    }
    if (/^(?: {4}|\t)/.test(raw)) {
      i += 1
      continue
    }
    if (isTableRow(raw) && i + 1 < lines.length && isTableSep(stripQuote(lines[i + 1]))) {
      // 表头上方的样式注释可以是一行,也可以跨到 `-->` 那一行;整段一起交给预览排。
      const style = i > 0 ? tableStyleCommentAbove(lines, i, quotePrefixOf(lines[i])) : null
      const open = style !== null ? style.from : i
      const header = tableHeadSignature(splitRow(raw))
      i += 2
      while (i < lines.length && isTableRow(stripQuote(lines[i]))) i += 1
      spans.push({ open, close: i - 1, styled: style !== null, header })
      continue
    }
    i += 1
  }
  return spans
}

/** 引用层前缀(`> > ` 这类);顶层是空串。样式注释必须和表格在同一层。 */
function quotePrefixOf(line: string): string {
  return QUOTE_PREFIX_RE.exec(line)?.[0] ?? ''
}

/** 表头签名：只用来把源码里的表格行与 PM 表格节点配对，不做任何展示。 */
function tableHeadSignature(cells: readonly string[]): string {
  return cells
    .map((cell) =>
      cell
        // 表头里也可能有图片 / 链接 / 粗体。预览的 blockText 拿到的是**可见文字**，
        // 源码这边先剥成同样的文字（图片没有文字，留空），否则表头带图 / 加粗
        // 时会和节点签名对不上，最后一张表干脆配不到源码。
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/<[^>]*>/g, ' ')
        .replace(/[*_~`=]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
    )
    .join('|')
}

/** PM 表格的首行单元格文本，口径与源码侧一致。 */
function tableNodeHeadSignature(node: ProseNode): string {
  const row = node.firstChild
  if (row === null) return ''
  const cells: string[] = []
  row.forEach((cell) => {
    cells.push(blockText(cell))
  })
  return tableHeadSignature(cells)
}

/**
 * 正文里的 GFM 表格**一律**交给预览排。
 *
 * 以前只有「格子里带 `<br>` / 图片」的表走这条路：那时编辑器原生的表格和预览
 * 差的只是格子里的排版。普通表的列宽却不一样（ProseMirror 固定等宽 vs 预览按内容
 * 自适应），行 / 列手柄、加行加列、按列对齐这些也只在预览那张表上。既然目标是
 * 「实时档看起来就是预览」，普通表也走同一棵树，样式和交互自然完全一致。
 *
 * 表格节点与源码里的 GFM 表格按出现顺序一一对应;表头上方的样式注释只是
 * 一段源码行,跟着表格一起交给预览排,不额外占一个表格节点。
 */
function tableRunsOf(doc: ProseNode, handlers: SurfaceSource): TableRun[] {
  const prefix = handlers.prefixLines()
  const lines = handlers.body().split('\n')
  const spans = sourceTableSpans(lines)
  const nodes: { node: ProseNode; pos: number; prev: PrevSibling | null }[] = []
  eachBlockWithPrev(doc, (node, pos, prev) => {
    if (node.type.name === 'table') nodes.push({ node, pos, prev })
  })
  const runs: TableRun[] = []
  let spanIndex = 0
  for (const { node, pos, prev } of nodes) {
    // 按序号硬配会在「源码里有一张表被当成缩进代码 / 围栏」时整体错位：
    // 后面的表会拿到前面那张表的源码。按表头签名向后找第一张对得上的；
    // 找不到就不配（这个节点留在编辑器里），也不把错误源码画上去。
    const head = tableNodeHeadSignature(node)
    // 按表头签名向后找第一张对得上的；找不到就按顺序取当前 span。
    // 为什么需要回退：表头格里有图片 / 加粗 / `<br>` 时，Milkdown 会把格子
    // 原文换成 source-marks 的占位串，签名读出来是一团编码，永远匹配不上。
    let matched = spanIndex
    while (matched < spans.length && spans[matched]!.header !== head) matched += 1
    if (matched >= spans.length) {
      if (spanIndex >= spans.length) break
    } else {
      spanIndex = matched
    }
    const span = spans[spanIndex]!
    spanIndex += 1
    const run: TableRun = {
      id: `table-${pos}`,
      from: pos,
      to: pos + node.nodeSize,
      line: span.open - prefix,
      source: lines
        .slice(span.open, span.close + 1)
        .map(stripQuote)
        .join('\n')
    }
    // 样式注释(一行或多行)是 HTML 节点,要和原生表格节点一起藏掉。
    // 找不到对应节点就不藏 —— 宁可多显示一段原文,也不要藏错块。
    if (span.styled && prev !== null && tableStyleCommentBlockOf(blockText(prev.node)) !== null) {
      run.styleFrom = prev.pos
      run.styleTo = prev.pos + prev.node.nodeSize
    }
    runs.push(run)
  }
  return runs
}

/**
 * 正文里「只有一段 HTML 注释」的段落。预览不画它们（`<!-- … -->` 是注释，
 * `<!-- table: … -->` 则是表格样式）；编辑器里也要一起藏掉。
 * 已经归进表格样式注释的那几段跳过，避免同一节点上叠两层装饰。
 */
function commentOnlyBlocks(
  doc: ProseNode,
  tables: readonly TableRun[]
): { from: number; to: number }[] {
  const covered = (pos: number): boolean =>
    tables.some(
      (run) =>
        run.styleFrom !== undefined &&
        run.styleTo !== undefined &&
        pos >= run.styleFrom &&
        pos < run.styleTo
    )
  const out: { from: number; to: number }[] = []
  doc.descendants((node, pos) => {
    if (node.type.name !== 'paragraph' || node.childCount === 0) return true
    // HTML 原文在叶子节点的 attrs.value 上，textContent 是空的 —— 用 blockText 取原文
    if (!/^<!--[\s\S]*-->$/.test(blockText(node).trim())) return true
    if (covered(pos)) return true
    out.push({ from: pos, to: pos + node.nodeSize })
    return true
  })
  return out
}

/** 把一段源码按预览的方式排出来。围栏和跨段 HTML 块共用。 */
function renderSource(
  markdown: string,
  key: string,
  handlers: PreviewSurfaceHandlers,
  line: number,
  fragmentScope?: FragmentScope
): ReactNode {
  // 只排这一段，但行号与回写都按整篇算：baseLine 把 data-line / 表格 / 图表 /
  // 媒体的行号挪到整篇的坐标上，body 让按行回写的控件拿到完整正文。
  // 否则「整段重排后写回」只会写回这一段，把整篇覆盖掉。
  return renderMarkdown(markdown, key, {
    extended: true,
    lineAnchors: true,
    fragmentScope,
    liveModules: true,
    // 实时档单击格子直接进编辑；预览 / 分栏档（NotePreview）不传，仍只双击。
    singleClickTableEdit: true,
    baseLine: handlers.prefixLines() + line,
    body: handlers.body(),
    resolveImage: handlers.resolveImage,
    resolveEmbed: handlers.resolveImage,
    renderDiagram: handlers.renderDiagram,
    renderService: handlers.renderService,
    renderMath: handlers.renderMath,
    highlight: handlers.highlight,
    copyCodeLabel: handlers.copyCodeLabel,
    copyCodeDoneLabel: handlers.copyCodeDoneLabel,
    tableLabels: handlers.tableLabels,
    onEditTable: (next) => handlers.replaceBody(next),
    onResizeMedia: (target, size) => handlers.onResizeMedia?.(target, size),
    onResizeEmbed: (range, size, spec) => {
      // 围栏刚插进折叠块 / 引用时，渲染那一帧的正文可能还没写回 store，
      // 按行号算的区间会退化。按地址在当前正文里重新对准。
      const body = handlers.body()
      const at = findEmbedRange(body, range, spec.url) ?? range
      const next = setEmbedSizeInBody(body, at, size)
      if (next !== null) handlers.replaceBody(next)
    },
    onEditEmbed:
      handlers.onEditEmbed === undefined
        ? undefined
        : (range, spec) => {
            const body = handlers.body()
            handlers.onEditEmbed?.(findEmbedRange(body, range, spec.url) ?? range, spec)
          },
    embedLabels: handlers.embedLabels,
    onEditMath:
      handlers.onEditMath === undefined
        ? undefined
        : (range, tex) => {
            const body = handlers.body()
            handlers.onEditMath?.(findMathRange(body, range, tex) ?? range, tex)
          },
    mathLabels: handlers.mathLabels,
    onEditAlign: handlers.onEditAlign,
    alignLabels: handlers.alignLabels,
    resolveWiki: handlers.resolveWiki,
    onWikiClick: handlers.onWikiClick,
    wikiLabels: handlers.wikiLabels
  })
}

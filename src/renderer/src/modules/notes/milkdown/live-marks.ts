// 实时档里「源码档认、Markdown 不认」的那几样记号，排成预览的样子。
//
// 解析前它们被收成带原字的占位（见 source-marks.ts），于是文档里是普通文字。
// 这里按占位找位置：藏起记号本身，给中间那段加预览同一套 class。
// 提示块把整个引用换成卡片，双链藏掉方括号、只留要显示的那几个字。
// 文字仍是文档里的真文字，所以改动会照常写回源码。

import { Plugin, PluginKey } from '@milkdown/prose/state'
import type { EditorState } from '@milkdown/prose/state'
import type { Node as ProseNode } from '@milkdown/prose/model'
import { Decoration, DecorationSet } from '@milkdown/prose/view'
import { parseWikilink, type WikiLink } from '@shared/wikilinks'
import { CALLOUT_ICON, type CalloutKind } from '../../../lib/markdown'
import { CHILD_BULLET, bulletShape, sourceListMarkers } from '../../../lib/list-markers'
import { textSlotsOf, docPosIn, type TextSlot } from './source-slots'
import { SOURCE_MARK } from './source-marks'
import { splitNote } from './frontmatter'
import type { PreviewSurfaceHandlers } from './preview-surface'

interface Chunk {
  /** 这段文字在文档里的起点。 */
  start: number
  /** 这段文字在整块文字里的起止。 */
  from: number
  to: number
  code: boolean
}

interface BlockText {
  pos: number
  node: ProseNode
  text: string
  chunks: Chunk[]
  slots: TextSlot[]
  /** 所在引用（最近一层）的位置与节点。 */
  quotePos: number | null
  quote: ProseNode | null
}

export interface LiveWikiSpan {
  from: number
  to: number
  link: WikiLink
}

interface WikiSpanInBlock {
  /** 方括号整段在文档里的起止。 */
  from: number
  to: number
  /** 方括号整段在块文字里的起止。 */
  at: number
  end: number
  body: string
  link: WikiLink
}

const liveWiki = new PluginKey<LiveWikiSpan[]>('live-wiki')

const WIKI_RE = /(!?)\[\[([^[\]\n]{1,600})\]\]/g

export function liveMarksPlugin(handlers: Partial<PreviewSurfaceHandlers> = {}): Plugin {
  return new Plugin<LiveWikiSpan[]>({
    key: liveWiki,
    state: {
      init: (_config, state) => wikiSpansOf(state.doc),
      apply(tr, prev) {
        if (!tr.docChanged) return prev
        return wikiSpansOf(tr.doc)
      }
    },
    props: {
      decorations(state) {
        return decorationsOf(state, handlers)
      },
      handleClickOn(view, pos, _node, _nodePos, event) {
        const spans = liveWiki.getState(view.state) ?? []
        const hit = spans.find((span) => pos >= span.from && pos <= span.to)
        if (hit === undefined) return false
        event.preventDefault()
        const resolved = handlers.resolveWiki?.(hit.link.target) ?? null
        handlers.onWikiClick?.(hit.link, resolved)
        return true
      }
    }
  })
}

function decorationsOf(state: EditorState, handlers: Partial<PreviewSurfaceHandlers>): DecorationSet {
  const marks: Decoration[] = []
  for (const block of textBlocksOf(state.doc)) {
    for (const slot of block.slots) {      // 占位两侧的记号在界面上没有字。藏起来，但文档里还在。
      marks.push(hidden(docPos(block, slot.from, 'start'), docPos(block, slot.innerFrom, 'start')))
      marks.push(hidden(docPos(block, slot.innerTo, 'end'), docPos(block, slot.to, 'end')))
      const innerFrom = docPos(block, slot.innerFrom, 'start')
      const innerTo = docPos(block, slot.innerTo, 'end')
      if (innerTo <= innerFrom) continue
      if (slot.kind === 'm') {
        marks.push(Decoration.inline(innerFrom, innerTo, { class: 'md-hl' }))
      } else if (slot.kind === 'b') {
        marks.push(Decoration.inline(innerFrom, innerTo, { class: 'md-sub' }))
      } else if (slot.kind === 'p') {
        marks.push(Decoration.inline(innerFrom, innerTo, { class: 'md-sup' }))
      }
      if (slot.kind !== 'c') addSlotCarets(block, slot, marks)
    }

    // 占位（或被拆坏的残片）里可能漏出哨兵字符：不在合法占位里的直接藏掉，
    // 界面上永远不会出现没有字形的方块。
    hideStrayMarks(block, marks)

    decorateCallout(block, marks, handlers)
    decorateWikilinks(block, marks, handlers)
  }
  // 列表也用预览那套 class，字号、行距、缩进才一致。
  state.doc.descendants((node, pos) => {
    if (node.type.name === 'bullet_list' || node.type.name === 'ordered_list') {
      marks.push(Decoration.node(pos, pos + node.nodeSize, { class: 'md-list' }))
    }
  })
  // 无序标记按源码里的符号换形状（`-` 实心圆 / `*` 空心圆 / `+` 方块），
  // 和预览按行号读出来的 list-style 是同一份。
  decorateBulletShapes(state.doc, marks, bulletMarkersByPos(state.doc, handlers))
  return DecorationSet.create(state.doc, marks)
}

/**
 * 文档里每个 list_item 的源码标记（按位置）。源码里的标记和文档里的列表项
 * 一一对应时才有值；对不上（例如编辑器里刚拆过块、源码还没写回）返回 null，
 * 由调用方退回按层级推算。
 */
function bulletMarkersByPos(
  doc: ProseNode,
  handlers: Partial<PreviewSurfaceHandlers>
): Map<number, string> | null {
  if (handlers.body === undefined) return null
  let body: string
  try {
    body = splitNote(handlers.body()).body
  } catch {
    return null
  }
  const markers = sourceListMarkers(body)
  const positions: { pos: number; bullet: boolean }[] = []
  const visit = (node: ProseNode, pos: number): void => {
    const name = node.type.name
    if (name === 'bullet_list' || name === 'ordered_list') {
      node.forEach((item, offset) => {
        const at = pos + 1 + offset
        positions.push({ pos: at, bullet: name === 'bullet_list' })
        visit(item, at)
      })
      return
    }
    node.forEach((child, offset) => visit(child, pos + 1 + offset))
  }
  doc.forEach((child, offset) => visit(child, offset))
  if (positions.length !== markers.length) return null
  const out = new Map<number, string>()
  positions.forEach((item, index) => {
    const marker = markers[index]
    if (item.bullet && (marker === '-' || marker === '+' || marker === '*')) out.set(item.pos, marker)
  })
  return out
}

/** 每个 list_item 按源码里的无序记号挂一个 class（预览画出来的就是这种形状）。 */
function decorateBulletShapes(
  doc: ProseNode,
  marks: Decoration[],
  byPos: Map<number, string> | null
): void {
  const walk = (node: ProseNode, pos: number, marker: string): void => {
    if (node.type.name === 'bullet_list') {
      node.forEach((item, offset) => {
        const itemPos = pos + 1 + offset
        const own = byPos?.get(itemPos) ?? marker
        marks.push(
          Decoration.node(itemPos, itemPos + item.nodeSize, {
            class: `md-li-${bulletShape(own)}`
          })
        )
        item.forEach((child, childOffset) => {
          const childPos = itemPos + 1 + childOffset
          const childMarker =
            child.type.name === 'bullet_list' ? (CHILD_BULLET[own] ?? '-') : '-'
          walk(child, childPos, childMarker)
        })
      })
      return
    }
    if (node.type.name === 'ordered_list') {
      node.forEach((item, offset) => {
        const itemPos = pos + 1 + offset
        item.forEach((child, childOffset) => walk(child, itemPos + 1 + childOffset, '-'))
      })
      return
    }
    node.forEach((child, offset) => walk(child, pos + 1 + offset, marker))
  }
  doc.forEach((child, offset) => walk(child, offset, '-'))
}

/** 不在任何合法占位范围内的哨兵字符：藏起来，界面只显示文字本身。 */
function hideStrayMarks(block: BlockText, marks: Decoration[]): void {
  if (!block.text.includes(SOURCE_MARK)) return
  for (let i = 0; i < block.text.length; i += 1) {
    if (block.text[i] !== SOURCE_MARK) continue
    if (block.slots.some((slot) => i >= slot.from && i < slot.to)) continue
    marks.push(hidden(docPos(block, i, 'start'), docPos(block, i + 1, 'end')))
  }
}

/**
 * 占位边界上的零宽光标锚点。
 *
 * 记号本身是零字号文字，光标落在记号里按 0 号字画，高度 0，屏幕上看不见。
 * 在这两个边界各挂一个零宽、side<0 的 widget，ProseMirror 写回 DOM 选区时
 * 就映射到段落元素上的位置，光标按正文行高正常画；文档位置不变，接着输入
 * 的字仍落在记号外。
 */
function addSlotCarets(block: BlockText, slot: TextSlot, marks: Decoration[]): void {
  const caret = (): HTMLElement => {
    const el = document.createElement('span')
    el.className = 'md-slot-caret'
    return el
  }
  const open = docPos(block, slot.innerFrom, 'start')
  const close = docPos(block, slot.to, 'end')
  marks.push(
    Decoration.widget(open, caret, { side: -500, ignoreSelection: true, key: `slot-open-${open}` })
  )
  marks.push(
    Decoration.widget(close, caret, { side: -500, ignoreSelection: true, key: `slot-close-${close}` })
  )
}

/** 提示块：引用换成预览那张卡片，第一段做标题行，图标用装饰塞进去。 */
function decorateCallout(
  block: BlockText,
  marks: Decoration[],
  handlers: Partial<PreviewSurfaceHandlers>
): void {
  const { quote, quotePos } = block
  if (quote === null || quotePos === null) return
  // 只认引用里的第一段。`> [!NOTE]` 就在这一段开头。
  if (block.pos !== quotePos + 1) return
  const slot = block.slots.find((entry) => entry.kind === 'c' && entry.from === 0)
  if (slot === undefined) return
  const kind = calloutKindOf(slot.raw)
  if (kind === null) return

  const rawTitle = slot.raw.replace(/^\[![^\]]+\][ \t]*/, '')
  // 键入的标题是在占位**后面**接着写的那段字，不在 raw 里（见 live-inputs 的提示块规则）。
  const typedTitle = block.text.slice(slot.to).replace(/^[ \t]+/, '')
  const titleText = rawTitle !== '' ? rawTitle : typedTitle
  marks.push(
    Decoration.node(quotePos, quotePos + quote.nodeSize, {
      class: `md-callout md-callout-${kind}`
    })
  )
  marks.push(
    Decoration.node(block.pos, block.pos + block.node.nodeSize, { class: 'md-callout-hd' })
  )
  // 藏掉 `[!NOTE]` 和它后面的空白，标题从正文第一个字开始。
  const markerLength = slot.raw.length - rawTitle.length
  if (markerLength > 0) {
    marks.push(
      hidden(
        docPos(block, slot.innerFrom, 'start'),
        docPos(block, slot.innerFrom + markerLength, 'start')
      )
    )
  }

  const icon = (): HTMLElement => {
    const el = document.createElement('i')
    el.className = `fa-solid ${CALLOUT_ICON[kind]}`
    return el
  }
  marks.push(Decoration.widget(block.pos + 1, icon, { side: -400, ignoreSelection: true }))
  if (titleText === '') {
    const label = handlers.calloutLabel?.(kind) ?? defaultCalloutLabel(kind)
    marks.push(
      Decoration.widget(block.pos + 1, () => textSpan('md-callout-label', label), {
        side: -300,
        ignoreSelection: true
      })
    )
  }
  // 标题起点（源码解析出来的卡片在隐藏的 `[!NOTE] ` 之后，新敲的卡片在占位之后）
  // 挂一个零宽、side<0 的 widget。没有它时，把光标放到标题起点，ProseMirror 的
  // 向后映射会落到前一个文字节点 —— 也就是 font-size:0 的隐藏记号里，Chrome 按
  // 0 号字画光标，高度 0，看不见。有了它，映射成段落元素上的位置，光标按标题行
  // 字号正常画；标题为空时这个位置就是行尾，作用不变。
  const titleFrom = rawTitle !== '' ? slot.innerTo - rawTitle.length : slot.to
  marks.push(
    Decoration.widget(
      docPos(block, titleFrom, 'start'),
      () => {
        const el = document.createElement('span')
        el.className = 'md-callout-caret'
        return el
      },
      { side: -500, ignoreSelection: true }
    )
  )
}

/** 双链：方括号不显示，只留「显示名」；点它走预览同一条打开/新建。 */
function decorateWikilinks(
  block: BlockText,
  marks: Decoration[],
  handlers: Partial<PreviewSurfaceHandlers>
): void {
  for (const span of wikilinksOf(block)) {
    const { link } = span
    const open = link.embed ? 3 : 2
    const innerFrom = span.at + open
    const innerTo = span.end - 2
    if (innerTo <= innerFrom) continue

    if (link.embed) {
      if (handlers.resolveImage === undefined) continue
      // 附件嵌入本期只做「能看出是什么」：认得的媒体挂一张只读的图，
      // 认不出的按预览的提示 chip 显示原字。
      marks.push(hidden(docPos(block, span.at, 'start'), docPos(block, span.end, 'end')))
      if (isMedia(link.target)) {
        const src = handlers.resolveImage(normalizedAsset(link.target))
        if (src !== null) {
          marks.push(
            Decoration.widget(docPos(block, span.at, 'start'), () => mediaBox(src, link), {
              side: -400,
              ignoreSelection: true
            })
          )
        }
      }
      continue
    }

    // 和预览一样：有别名显示别名，否则显示笔记名（`#标题` 不进显示名）。
    // 方括号本身不显示。
    marks.push(hidden(docPos(block, span.at, 'start'), docPos(block, innerFrom, 'start')))
    marks.push(hidden(docPos(block, innerTo, 'end'), docPos(block, span.end, 'end')))
    const leading = leadingSpace(span.body)
    const trailing = trailingSpace(span.body)
    let labelFrom = innerFrom + leading
    let labelTo = innerTo - trailing
    if (link.alias !== null) {
      const bar = span.body.indexOf('|')
      if (bar >= 0) {
        const aliasStart = bar + 1 + leadingSpace(span.body.slice(bar + 1))
        marks.push(
          hidden(docPos(block, innerFrom, 'start'), docPos(block, innerFrom + aliasStart, 'start'))
        )
        labelFrom = innerFrom + aliasStart
      }
    } else if (link.heading !== null) {
      const cut = span.body.indexOf('#')
      if (cut >= 0) {
        marks.push(hidden(docPos(block, innerFrom + cut, 'start'), docPos(block, innerTo, 'end')))
        labelTo = innerFrom + cut
      }
    }
    if (labelTo <= labelFrom) continue
    const resolved = handlers.resolveWiki?.(link.target) ?? null
    const attrs: Record<string, string> = {
      class: `md-wikilink${resolved === null ? ' unresolved' : ''}`
    }
    if (resolved !== null) attrs.title = resolved.title
    marks.push(
      Decoration.inline(docPos(block, labelFrom, 'start'), docPos(block, labelTo, 'end'), attrs)
    )
  }
}

function wikilinksOf(block: BlockText): WikiSpanInBlock[] {
  const out: WikiSpanInBlock[] = []
  for (const match of block.text.matchAll(WIKI_RE)) {
    const index = match.index ?? 0
    const end = index + match[0].length
    if (overlapsCode(block, index, end)) continue
    if (index > 0 && block.text[index - 1] === '\\') continue
    const embed = match[1] === '!'
    const body = match[2] ?? ''
    const link = parseWikilink(body, embed)
    if (link === null) continue
    out.push({
      from: docPos(block, index, 'start'),
      to: docPos(block, end, 'end'),
      at: index,
      end,
      body,
      link
    })
  }
  return out
}

function wikiSpansOf(doc: ProseNode): LiveWikiSpan[] {
  const out: LiveWikiSpan[] = []
  for (const block of textBlocksOf(doc)) {
    for (const span of wikilinksOf(block)) {
      out.push({ from: span.from, to: span.to, link: span.link })
    }
  }
  return out
}

/** 文档里所有带文字的块（段落、标题、格子里的段落…），跳过代码块。 */
function textBlocksOf(doc: ProseNode): BlockText[] {
  const out: BlockText[] = []
  const visit = (
    node: ProseNode,
    pos: number,
    quotePos: number | null,
    quote: ProseNode | null
  ): void => {
    const name = node.type.name
    if (name === 'code_block' || name === 'html' || name === 'hr') return
    if (node.isTextblock) {
      out.push(readBlock(node, pos, quotePos, quote))
      return
    }
    const nextQuotePos = name === 'blockquote' ? pos : quotePos
    const nextQuote = name === 'blockquote' ? node : quote
    node.forEach((child, offset) => visit(child, pos + 1 + offset, nextQuotePos, nextQuote))
  }
  doc.forEach((child, offset) => visit(child, offset, null, null))
  return out
}

function readBlock(
  node: ProseNode,
  pos: number,
  quotePos: number | null,
  quote: ProseNode | null
): BlockText {
  const chunks: Chunk[] = []
  let text = ''
  node.descendants((child, offset) => {
    if (!child.isText) return
    const value = child.text ?? ''
    chunks.push({
      start: pos + 1 + offset,
      from: text.length,
      to: text.length + value.length,
      code: child.marks.some((mark) => mark.type.name === 'inlineCode')
    })
    text += value
  })
  return { pos, node, text, chunks, slots: textSlotsOf(text), quotePos, quote }
}

function docPos(block: BlockText, offset: number, bias: 'start' | 'end' = 'end'): number {
  return docPosIn(
    {
      base: block.pos + 1,
      end: block.pos + 1 + block.node.content.size,
      text: block.text,
      chunks: block.chunks
    },
    offset,
    bias
  )
}

function overlapsCode(block: BlockText, from: number, to: number): boolean {
  return block.chunks.some((chunk) => chunk.code && from < chunk.to && to > chunk.from)
}

function hidden(from: number, to: number): Decoration {
  return Decoration.inline(from, to, { class: 'md-src-hidden' })
}

function calloutKindOf(raw: string): CalloutKind | null {
  const match = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/i.exec(raw)
  return match === null ? null : (match[1].toLowerCase() as CalloutKind)
}

function defaultCalloutLabel(kind: CalloutKind): string {
  return kind.charAt(0).toUpperCase() + kind.slice(1)
}

function leadingSpace(text: string): number {
  return /^[ \t]*/.exec(text)?.[0].length ?? 0
}

function trailingSpace(text: string): number {
  return /[ \t]*$/.exec(text)?.[0].length ?? 0
}

function normalizedAsset(target: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.includes('/')) return target
  return `assets/${target}`
}

function isMedia(target: string): boolean {
  return /\.(png|jpe?g|gif|webp|svg|avif|bmp|mp4|webm|mov|m4v|mp3|wav|ogg|m4a|flac|pdf)$/i.test(
    target
  )
}

function mediaBox(src: string, link: WikiLink): HTMLElement {
  const box = document.createElement('span')
  box.className = 'md-media-box'
  box.dataset.kind = 'image'
  const img = document.createElement('img')
  img.className = 'md-img'
  img.src = src
  img.alt = link.alias ?? link.target
  box.append(img)
  return box
}

function textSpan(klass: string, text: string): HTMLElement {
  const el = document.createElement('span')
  el.className = klass
  el.textContent = text
  return el
}

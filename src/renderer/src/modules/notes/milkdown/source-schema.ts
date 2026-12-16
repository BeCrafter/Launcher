// 实时档进出源码时，保住源码档认的那几样记法。
// 单个 `~` 不再当成删除线，留给下标。七到十级标题按那么多个 `#` 写出。
// 高亮、下标、上标、提示块在解析前收成占位，占位自己带着原来的记号。

import type { Ctx, MilkdownPlugin } from '@milkdown/kit/ctx'
import {
  parserCtx,
  remarkPluginsCtx,
  remarkStringifyOptionsCtx,
  serializerCtx
} from '@milkdown/kit/core'
import {
  blockquoteSchema,
  codeBlockSchema,
  hardbreakSchema,
  headingSchema,
  hrSchema,
  imageSchema,
  linkSchema,
  paragraphSchema
} from '@milkdown/kit/preset/commonmark'
import { remarkGFMPlugin } from '@milkdown/kit/preset/gfm'
import { listItemBlockConfig } from '@milkdown/kit/component/list-item-block'
import { Plugin, type EditorState } from '@milkdown/prose/state'
import { $node } from '@milkdown/kit/utils'
import type { Node as ProseNode } from '@milkdown/prose/model'
import { Decoration, DecorationSet, type EditorView } from '@milkdown/prose/view'
import type { Options } from 'remark-stringify'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { releaseSourceMarks, holdSourceMarks, SOURCE_MARK } from './source-marks'
import { DETAILS_MARKDOWN } from './live-details'
import { decimalizeListMarkers, fenceStep, formatListMarkers, normalizeBulletMarkers } from '../../../lib/list-markers'
import { LIVE_GAP } from '../../../lib/live-block'
import { buildPreviewOutline } from '../../../lib/preview-outline'
import { parseListLine, QUOTE_PREFIX_RE, THEMATIC_BREAK_RE } from '../../../lib/md-list-syntax'

/** 挂到 Crepe 上，必须在 create 之前。 */
export function useSourceSchema(
  editor: {
    config: (fn: (ctx: Ctx) => void) => unknown
    use: (plugin: MilkdownPlugin | MilkdownPlugin[]) => unknown
  },
  options: { resolveImage?: (src: string) => string | null } = {}
): void {
  editor.config((ctx) => {
    ctx.set(remarkGFMPlugin.options.key, { singleTilde: false })
    // `####### 标题` 不是标准 Markdown，微标记只认到六级，七级开始会落成段落。
    // 解析后把它改回 heading，层级按 `#` 的个数，写回时仍是那么多个 `#`。
    // 提示块的标题行与正文在同一段里时，按软换行拆开，标题才只包住第一行。
    ctx.update(remarkPluginsCtx, (prev) => [...prev, { plugin: remarkLiveSource, options: {} }])
    ctx.update(remarkStringifyOptionsCtx, (prev) => ({
      ...prev,
      // 源码档的无序列表是 `-`。默认的 `*` 写回去，预览和用例都认不出。
      bullet: '-' as const,
      // 空段落写成一个零宽空行（`LIVE_GAP`），而不是 Milkdown 的 `<br />` 占位。
      // 占位只服务于编辑器自己的往返：按回车新起一段时，源码里会多出一行
      // HTML 换行符，用户看见的就是「换行换不了」。空行要真的留在文件里 ——
      // 预览、源码档和下次打开都按段落排出来，和编辑器里看到的一致。
      handlers: {
        ...prev.handlers,
        heading: headingWithRank,
        paragraph: paragraphLine,
        // 折叠块摊回 `<details>` / `<summary>` 的 HTML 写法。
        detailsBlock: detailsBlockOut
      } as NonNullable<Options['handlers']>
    }))
  })
  editor.config((ctx) => {
    // 列表标记用预览那一套：圆点、数字、真复选框。不用 Crepe 的图标。
    ctx.update(listItemBlockConfig.key, () => ({
      renderLabel: ({ label, listType, checked }) => {
        if (checked == null) {
          if (listType === 'bullet') return '<span class="md-list-bullet"></span>'
          return `<span class="md-list-num">${label}</span>`
        }
        // 勾和框都由样式画（对齐预览的原生复选框），DOM 里不放字符。
        return `<span class="md-task-box${checked ? ' is-checked' : ''}" role="checkbox" aria-checked="${checked ? 'true' : 'false'}"></span>`
      }
    }))
  })
  editor.use(
    headingSchema.extendSchema((prev) => (ctx) => {
      const base = prev(ctx)
      const toDOM = base.toDOM
      return {
        ...base,
        parseDOM: [
          ...(base.parseDOM ?? []),
          ...[7, 8, 9, 10].map((level) => ({
            tag: `h${level}`,
            getAttrs: (dom: HTMLElement) => ({ level, id: dom.id })
          }))
        ],
        toDOM: (node: Parameters<NonNullable<typeof toDOM>>[0]) => {
          const level = Number(node.attrs.level)
          const tag = level >= 1 && level <= 10 ? `h${level}` : 'h1'
          const spec = toDOM?.(node)
          const klass = `md-h md-h${level >= 1 && level <= 10 ? level : 1}`
          if (!Array.isArray(spec)) return [tag, { class: klass }, 0]
          const attrs = spec[1]
          const rest = attrs !== null && typeof attrs === 'object' && !Array.isArray(attrs) ? spec.slice(2) : spec.slice(1)
          const merged =
            attrs !== null && typeof attrs === 'object' && !Array.isArray(attrs)
              ? { ...(attrs as Record<string, unknown>), class: klass }
              : { class: klass }
          return [tag, merged, ...rest]
        }
      }
    })
  )
  editor.use(
    imageSchema.extendSchema((prev) => (ctx) => {
      const base = prev(ctx)
      const toDOM = base.toDOM
      return {
        ...base,
        // 不设 loading="lazy"。高度为 0 的图不会进入交叉观察，于是永远不加载。
        toDOM: (node: Parameters<NonNullable<typeof toDOM>>[0]) => {
          const spec = toDOM?.(node)
          if (!Array.isArray(spec)) return spec ?? ['img', node.attrs]
          const attrs = spec[1]
          const rest =
            attrs !== null && typeof attrs === 'object' && !Array.isArray(attrs)
              ? { ...(attrs as Record<string, unknown>) }
              : {}
          delete rest.loading
          rest.class = 'md-img'
          // 笔记里的相对地址要换成应用自己的资源协议，否则图片根本加载不出来。
          // 只改画出来的属性，节点里的原始地址不动，写回源码还是原来那一行。
          const source = String((node.attrs as Record<string, unknown>).src ?? '')
          const resolved = options.resolveImage?.(source) ?? null
          if (resolved !== null) rest.src = resolved
          rest.referrerPolicy = 'no-referrer'
          return [spec[0], rest, ...spec.slice(2)]
        }
      }
    })
  )
  editor.use(
    paragraphSchema.extendSchema((prev) => (ctx) => withClass(prev(ctx), 'p', 'md-p'))
  )
  // Milkdown 自带的 doc 写回会把末尾的空段落剪掉，把它当成光标占位。
  // 可是在段尾回车新起的一段正好落在这个位置 —— 剪掉就等于「空行存不下来」。
  // 只有确认是编辑器自己补的收尾段落才剪：Milkdown 的 trailing 插件会在表格、
  // 代码、引用这类块后面补一个空段落（标题和段落后面不补）；整篇只有一段空段落
  // 时也按占位处理。段落 / 标题后面再空一段，是用户回车出来的，照常写回。
  // 用同一个 `doc` id 注册，建 schema 时按 id 原位替换掉自带的那个。
  editor.use(
    $node('doc', () => ({
      content: 'block+',
      parseMarkdown: {
        match: ({ type }: { type: string }) => type === 'root',
        runner: (state, node, type) => {
          state.injectRoot(node, type)
        }
      },
      toMarkdown: {
        match: (node) => node.type.name === 'doc',
        runner: (state, node) => {
          state.openNode('root')
          const count = node.childCount
          const last = count > 0 ? node.child(count - 1) : null
          const before = count > 1 ? node.child(count - 2) : null
          const autoTail =
            last !== null &&
            last.type.name === 'paragraph' &&
            last.content.size === 0 &&
            (before === null ||
              (before.type.name !== 'paragraph' && before.type.name !== 'heading'))
          state.next(
            autoTail && last !== null
              ? node.content.cut(0, node.content.size - last.nodeSize)
              : node.content
          )
        }
      }
    }))
  )
  // 预览里的软换行就是换行（`white-space: pre-wrap`）。Crepe 默认把软换行画成一个
  // 带空格的 inline span，视觉上缩成一行；这里统一落成 `<br>`，两边行数与高度才一致。
  // 写回时 hardbreak 仍序列化成正文里的换行，不改源码的软换行写法。
  editor.use(
    hardbreakSchema.extendSchema((prev) => (ctx) => ({
      ...prev(ctx),
      toDOM: () => ['br']
    }))
  )
  editor.use(
    blockquoteSchema.extendSchema((prev) => (ctx) => withClass(prev(ctx), 'blockquote', 'md-quote'))
  )
  editor.use(
    hrSchema.extendSchema((prev) => (ctx) => withClass(prev(ctx), 'hr', 'md-hr'))
  )
  editor.use(
    linkSchema.extendSchema((prev) => (ctx) => {
      const base = prev(ctx)
      const toDOM = base.toDOM
      return {
        ...base,
        toDOM: (mark, inline) => {
          const spec = toDOM?.(mark, inline)
          if (!Array.isArray(spec)) return ['a', { class: 'md-link' }, 0]
          const attrs = spec[1]
          const rest =
            attrs !== null && typeof attrs === 'object' && !Array.isArray(attrs)
              ? { ...(attrs as Record<string, unknown>), class: 'md-link' }
              : { class: 'md-link' }
          return [String(spec[0]), rest]
        }
      }
    })
  )
  editor.use(
    codeBlockSchema.extendSchema((prev) => (ctx) => {
      const base = prev(ctx)
      const toDOM = base.toDOM
      return {
        ...base,
        toDOM: (node: Parameters<NonNullable<typeof toDOM>>[0]) => {
          const spec = toDOM?.(node)
          if (!Array.isArray(spec)) return spec ?? ['pre', ['code', 0]]
          const attrs = spec[1]
          const rest =
            attrs !== null && typeof attrs === 'object' && !Array.isArray(attrs)
              ? { ...(attrs as Record<string, unknown>) }
              : {}
          rest.class = 'md-code'
          return [spec[0], rest, ...spec.slice(2)]
        }
      }
    })
  )
}

/** 在节点自己的 toDOM 上补一个 class，原来的属性和子节点不动。 */
function withClass<T extends { toDOM?: (node: never) => unknown }>(base: T, fallbackTag: string, klass: string): T {
  const toDOM = base.toDOM
  return {
    ...base,
    toDOM: (node: never) => {
      const spec = toDOM?.(node)
      if (!Array.isArray(spec)) return spec ?? [fallbackTag, { class: klass }]
      const tag = typeof spec[0] === 'string' ? spec[0] : fallbackTag
      const attrs = spec[1]
      if (attrs !== null && typeof attrs === 'object' && !Array.isArray(attrs)) {
        return [tag, { ...(attrs as Record<string, unknown>), class: klass }, ...spec.slice(2)]
      }
      return [tag, { class: klass }, ...spec.slice(1)]
    }
  }
}

/**
 * 源码里作为「节」的标题行，和预览目录同一口径（`buildPreviewOutline`）：
 * 围栏里的 `#`、引用 / 表格 / 折叠块里的标题都不算。
 */
export function sourceHeadingLines(source: string): number[] {
  return buildPreviewOutline(source).headings.map((heading) => heading.line)
}

/**
 * 每个标题的源码行。装饰会跟着文档更新，目录按 data-line 找。
 *
 * 文档里的标题顺序和源码里的节一一对应，所以能拿到源码时按序号直接取行号。
 * 不能拿 `serializedLines` 去配：它按节点文字 + 一个空行估算，围栏、HTML 块、
 * 表格一多就会越算越偏，几十行之后目录点哪都跳不动。
 * 拿不到源码（例如单元测试里没有 CodeMirror）时退回旧口径。
 */
export function headingLineMap(readSource?: () => string): Plugin {
  let cachedSource: string | null = null
  let cachedLines: number[] = []
  const readLines = (): number[] | null => {
    if (readSource === undefined) return null
    const source = readSource()
    if (source !== cachedSource) {
      cachedSource = source
      cachedLines = sourceHeadingLines(source)
    }
    return cachedLines
  }
  return new Plugin({
    props: {
      decorations(state) {
        const marks: Decoration[] = []
        for (const heading of headingLinesOf(state, readLines())) {
          marks.push(Decoration.node(heading.from, heading.to, { 'data-line': String(heading.line) }))
        }
        return DecorationSet.create(state.doc, marks)
      }
    },
    view(editorView) {
      const stamp = (): void => stampHeadingLines(editorView, readLines)
      queueMicrotask(stamp)
      return {
        update(view, prev) {
          if (!view.state.doc.eq(prev.doc)) queueMicrotask(() => stampHeadingLines(view, readLines))
        }
      }
    }
  })
}

/**
 * 段落 / 标题开头的 hardbreak 没有意义，写回源码却会变成 `&#xA;`。
 *
 * 源码里的软换行在编辑器的段落里是 hardbreak 节点。在换行处按 Enter 拆段时，
 * 拆出来的新段落会以那个 hardbreak 开头 —— Milkdown 只收尾部的 hardbreak
 * （`serializeText`），开头的就按 HTML 字符引用写出去，源码里于是多一行
 * `&#xA;正文`。这里把开头的 hardbreak 删掉（一次拆段可能带出不止一个）。
 * 整段都是 hardbreak 时不删 —— 删空了会把前后两个块粘在一起。
 */
export function trimLeadingHardbreaks(): Plugin {
  return new Plugin({
    appendTransaction(transactions, _prev, state) {
      if (!transactions.some((tr) => tr.docChanged)) return null
      const ranges: { from: number; to: number }[] = []
      state.doc.descendants((node, pos) => {
        if (node.type.name !== 'paragraph' && node.type.name !== 'heading') return true
        if (node.childCount === 0 || node.firstChild?.type.name !== 'hardbreak') return true
        let end = pos + 1
        let index = 0
        while (index < node.childCount && node.child(index).type.name === 'hardbreak') {
          end += node.child(index).nodeSize
          index += 1
        }
        // 只剩 hardbreak 的段落留着：清空它等于把相邻两块合并
        if (index === node.childCount) return true
        ranges.push({ from: pos + 1, to: end })
        return false
      })
      if (ranges.length === 0) return null
      const tr = state.tr
      // 从后往前删：靠前的 Range 才不会被先删的字节挪位
      for (const range of ranges.sort((a, b) => b.from - a.from)) tr.delete(range.from, range.to)
      return tr
    }
  })
}

/** 只认正文顶层的标题。引用 / 表格 / 折叠块里的标题不是「节」，不参与配行号。 */
function directHeadingElements(dom: HTMLElement): HTMLElement[] {
  return [...dom.children].filter(
    (el): el is HTMLElement => el instanceof HTMLElement && /^H([1-9]|10)$/.test(el.tagName)
  )
}

function stampHeadingLines(view: EditorView, readLines: () => number[] | null): void {
  const headings = directHeadingElements(view.dom)
  headingLinesOf(view.state, readLines()).forEach((heading, index) => {
    const el = headings[index]
    if (el !== undefined) el.dataset.line = String(heading.line)
  })
}

function headingLinesOf(
  state: EditorState,
  outlineLines: readonly number[] | null = null
): { from: number; to: number; line: number }[] {
  const out: { from: number; to: number; line: number }[] = []
  const texts: string[] = []
  state.doc.forEach((node, pos) => {
    if (node.type.name !== 'heading') return
    out.push({ from: pos, to: pos + node.nodeSize, line: 0 })
    texts.push(node.textContent.trim())
  })
  if (outlineLines !== null && outlineLines.length === out.length) {
    out.forEach((heading, index) => {
      heading.line = outlineLines[index]
    })
    return out
  }
  // 行号按源码找。按块数加空行会把表格、围栏算错，目录就跳不到。
  const sourceLines = serializedLines(state)
  let cursor = 0
  out.forEach((heading, index) => {
    const text = texts[index]
    const found = sourceLines.findIndex((line, lineIndex) => {
      if (lineIndex < cursor) return false
      const hashes = /^(#{1,10})\s+(.*)$/.exec(line.trim())
      return hashes !== null && hashes[2].trim() === text
    })
    heading.line = found < 0 ? cursor : found
    cursor = heading.line + 1
  })
  return out
}

function serializedLines(state: EditorState): string[] {
  const lines: string[] = []
  state.doc.forEach((node) => {
    if (node.type.name === 'heading') {
      const level = Number(node.attrs.level) || 1
      lines.push(`${'#'.repeat(level)} ${node.textContent}`)
      lines.push('')
      return
    }
    const text = node.textContent
    if (text === '') {
      lines.push('')
      return
    }
    lines.push(...text.split('\n'))
    lines.push('')
  })
  return lines
}

/**
 * 预览不认引用式链接与脚注定义：`[x]: url` 那一行按普通文字排，
 * `[x]` / `[^1]` 也不会变成链接。解析前把定义行的 `[` 转义掉，
 * remark 就不会把它当定义（引用处也就自然保持原文），两边逐字一致。
 * 围栏代码里的行不动。
 */
const DEFINITION_LINE = /^((?:[ \t]*>[ \t]?)*[ \t]{0,3})\[(\^?[^\]\n]+)\]:[ \t]*\S/

export function escapeReferenceDefinitions(markdown: string): string {
  let fence: ReturnType<typeof fenceStep>['fence'] = null
  return markdown
    .split('\n')
    .map((line) => {
      const step = fenceStep(line, fence)
      fence = step.fence
      if (step.inside) return line
      const match = DEFINITION_LINE.exec(line)
      if (match === null) return line
      const at = match[1].length
      return `${line.slice(0, at)}\\${line.slice(at)}`
    })
    .join('\n')
}

/**
 * 预览不认 Setext 标题（`标题` + 下一行 `===` / `---`）：`===` 只是段落里的
 * 下一行文字，`---` 是分隔线。解析前按预览的口径改写：
 *   · `===` 行转义成 `\===`，remark 就不会按 Setext 解析；
 *   · `---` 行前插一个同层级的空行，先结束段落，再按分隔线解析。
 * 写出后 `\===` 再还原成 `===`（预览的转义表里没有 `=`，留着会露出反斜杠）。
 */
const SETEXT_LINE_RE = /^([ \t]*)(={1,}|-{2,})[ \t]*$/
const BLOCK_START_RE =
  /^(?:[ \t]{0,3}#{1,6}(?:[ \t]|$)|[ \t]{0,3}[-+*][ \t]|[ \t]{0,3}\d{1,9}[.)][ \t]|[ \t]*>|[ \t]*(?:`{3,}|~{3,})|[ \t]*\||[ \t]*<)/

export function neutralizeSetext(markdown: string): string {
  const lines = markdown.split('\n')
  const out: string[] = []
  let fence: ReturnType<typeof fenceStep>['fence'] = null
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    const step = fenceStep(line, fence)
    fence = step.fence
    if (step.inside) {
      out.push(line)
      continue
    }
    const quote = QUOTE_PREFIX_RE.exec(line)?.[1] ?? ''
    const body = line.slice(quote.length)
    const match = SETEXT_LINE_RE.exec(body)
    if (
      match !== null &&
      match[1] === '' &&
      index > 0 &&
      isParagraphLineBefore(lines[index - 1], quote)
    ) {
      if (match[2].startsWith('=')) {
        out.push(`${quote}\\${body}`)
      } else {
        // 同一层的空行：引用里写一个只有前缀的 `>`，段落收住、引用不结束。
        out.push(quote.trimEnd())
        out.push(line)
      }
      continue
    }
    out.push(line)
  }
  return out.join('\n')
}

/** 上一行（同一引用层级）是不是普通段落文字 —— Setext 只在这种行下面成立。 */
function isParagraphLineBefore(line: string, quote: string): boolean {
  const own = QUOTE_PREFIX_RE.exec(line)?.[1] ?? ''
  if (own !== quote) return false
  const body = line.slice(own.length)
  return body.trim() !== '' && !BLOCK_START_RE.test(body)
}

/** 解析前收起记号、把字母 / 罗马层级落成 GFM 认的十进制，写出后再放回去并按源码档重排标记。 */
export function wrapSourceCodec(ctx: Ctx): void {
  const parse = ctx.get(parserCtx)
  const serialize = ctx.get(serializerCtx)
  ctx.set(parserCtx, (text: string) =>
    parse(
      holdSourceMarks(
        normalizeBulletMarkers(
          decimalizeListMarkers(neutralizeSetext(escapeReferenceDefinitions(text)))
        )
      ).text
    )
  )
  ctx.set(serializerCtx, (doc: ProseNode) =>
    restoreSetextEscapes(formatListMarkers(releaseSourceMarks(serialize(doc), [])))
  )
}

/** `\===` 是 remark 为了不按 Setext 解析加的转义；写回源码时还原成原文。 */
function restoreSetextEscapes(markdown: string): string {
  return markdown.replace(/^\\(=+)([ \t]*)$/gm, '$1$2')
}

type HeadingHandler = NonNullable<NonNullable<Options['handlers']>['heading']>
type ParagraphHandler = NonNullable<NonNullable<Options['handlers']>['paragraph']>

/** Milkdown 给空段落补的占位（见 preset-commonmark 的 `EMPTY_LINE_PLACEHOLDER`）。 */
const EMPTY_LINE_PLACEHOLDER_RE = /^<br\s*\/?>\s*$/i

interface MdastLike {
  type?: string
  value?: string
  children?: MdastLike[]
}

interface MdastParentLike extends MdastLike {
  checked?: unknown
}

/** 序列化时的空段落：Milkdown 把它收成一个只有 `<br />` 的子节点。 */
function isEmptyParagraph(node: unknown): boolean {
  const paragraph = node as MdastLike | null
  return (
    paragraph?.type === 'paragraph' &&
    paragraph.children?.length === 1 &&
    paragraph.children[0]?.type === 'html' &&
    typeof paragraph.children[0]?.value === 'string' &&
    EMPTY_LINE_PLACEHOLDER_RE.test(paragraph.children[0].value)
  )
}

/**
 * 这个段落是不是任务项里要补勾选框的那一段（定义之后的第一段）。
 * 与 mdast-util-gfm-task-list-item 的 `taskListItemParagraph` 同一条规则。
 */
function taskItemChecked(node: unknown, parent: unknown): boolean | null {
  const paragraph = node as MdastLike | null
  const item = parent as MdastParentLike | null
  if (item?.type !== 'listItem' || typeof item.checked !== 'boolean') return null
  for (const child of item.children ?? []) {
    if (child.type === 'paragraph') return child === paragraph ? item.checked : null
    if (child.type !== 'definition') return null
  }
  return null
}

function serializeParagraph(node: MdastLike, state: Parameters<ParagraphHandler>[2], info: Parameters<ParagraphHandler>[3]): string {
  const exit = state.enter('paragraph')
  const subexit = state.enter('phrasing')
  const value = state.containerPhrasing(node as Parameters<typeof state.containerPhrasing>[0], info)
  subexit()
  exit()
  return value
}

/**
 * 段落写回。空白段落（Milkdown 给空段落塞的 `<br />` 占位，或解析自
 * `LIVE_GAP`、没有子节点的空段落）写成一个零宽空行 —— 和源码档点空处新起
 * 一段用的是同一条记法。零宽字符在预览里看不见，但这一行是一个真正的段落，
 * 所以空行能存下来；再解析时还原成空段落（见 `remarkLiveSource`）。
 * 正文里夹着的 `<br>` 不动，其余段落照 remark 的默认写法输出。
 *
 * 任务项的 `[x] ` / `[ ] ` 本来由 remark-gfm 的 paragraph 处理器补上。
 * 我们换掉了 paragraph，就得自己接回这段，否则勾选只在编辑器里变、写不回源码。
 */
const paragraphLine: ParagraphHandler = (node, parent, state, info) => {
  const checked = taskItemChecked(node, parent)
  if (checked !== null) {
    const paragraph = node as unknown as MdastLike
    const checkbox = `[${checked ? 'x' : ' '}] `
    // 空任务项只写勾选框。Milkdown 给空段落塞的 `<br />` 占位不能写进去：
    // 源码里成了 `- [ ] <br />`，再解析回来是一段字面 HTML，不是一个空任务项。
    // 解析时 `remarkLiveSource` 会把裸 `- [ ]` / `- [x]` 认回任务项。
    if (isEmptyParagraph(paragraph) || (paragraph.children?.length ?? 0) === 0) return checkbox
    const tracker = state.createTracker(info)
    tracker.move(checkbox)
    return checkbox + serializeParagraph(paragraph, state, { ...info, ...tracker.current() })
  }
  const paragraph = node as unknown as MdastLike
  if (isEmptyParagraph(paragraph) || (paragraph.children?.length ?? 0) === 0) {
    // 列表项里的空段落也写零宽记号. 只写一个空的 `-` 的话, 项里后面的块
    // (比如空段之后再有一段正文) 就被空白行拦在项外, 重新打开时整块散了;
    // 写 `- ​` 这一项里还有内容, 松散项后面的段落照样留在项里.
    return LIVE_GAP
  }
  return serializeParagraph(paragraph, state, info)
}

/** 源码里 `LIVE_GAP` 一行代表空段落；解析后把它还原成没有子节点的段落。 */
function isGapParagraph(node: MdNode): boolean {
  if (node.type !== 'paragraph') return false
  const children = node.children
  return (
    children?.length === 1 &&
    children[0].type === 'text' &&
    children[0].value === LIVE_GAP
  )
}

const headingWithRank: HeadingHandler = (node, _parent, state, info) => {
  const rank = Math.max(1, Math.min(10, Math.trunc(node.depth || 1)))
  const tracker = state.createTracker(info)
  const sequence = '#'.repeat(rank)
  const exit = state.enter('headingAtx')
  let value = tracker.move(`${sequence} `)
  value += tracker.move(
    state.containerPhrasing(node, {
      before: value,
      after: '\n',
      ...tracker.current()
    })
  )
  exit()
  return value
}

interface MdNode {
  type: string
  depth?: number
  value?: string
  children?: MdNode[]
  label?: string | null
  ordered?: boolean | null
  /** remark 的列表松紧；没写、`null` 都按「没有空行」处理。 */
  spread?: boolean | null
  /** 任务项（mdast `listItem` 的勾选状态；普通列表项是 `null` 或没有这个键）。 */
  checked?: boolean | null
  /** 折叠块属性（mdast 节点类型是 `detailsBlock`）。 */
  summary?: string
  open?: boolean
  position?: {
    start: { line: number; offset?: number }
    end: { line: number; offset?: number }
  }
}

/**
 * 折叠块的 HTML 行。和预览的 `DETAILS_OPEN_RE` / `DETAILS_ONE_LINE_RE` 同一口径：
 * `<details>`、`<details open>`，summary 可以和开标签同一行，也可以在下一行。
 */
const DETAILS_OPEN_HTML = /^\s*<details(\s+open)?\s*>(?:\s*<summary>([\s\S]*?)<\/summary>)?\s*$/i
const DETAILS_CLOSE_HTML = /^\s*<\/details\s*>\s*$/i

/**
 * 把 `html` 节点对里的开标签、summary、正文、闭标签收成一个 `detailsBlock`
 * 节点。remark 会把开标签和 summary 并成一个 html 节点，正文则是普通块，
 * 所以这里按兄弟顺序找闭合行。
 */
function mergeDetailsBlocks(children: MdNode[]): void {
  let index = 0
  while (index < children.length) {
    const child = children[index]
    const opened = child.type === 'html' ? detailsOpeningOf(child.value ?? '') : null
    if (opened === null) {
      index += 1
      continue
    }
    let close = -1
    // 嵌套折叠块要按层数找自己的闭标签：内层的 `</details>` 先出现，
    // 直接取第一个会把外层提前收掉，剩下的闭标签就落到外面变成字面文字。
    let depth = 0
    for (let i = index + 1; i < children.length; i += 1) {
      const next = children[i]
      if (next.type !== 'html') continue
      const value = next.value ?? ''
      if (detailsOpeningOf(value) !== null) {
        depth += 1
        continue
      }
      if (!DETAILS_CLOSE_HTML.test(value)) continue
      if (depth === 0) {
        close = i
        break
      }
      depth -= 1
    }
    if (close < 0) {
      index += 1
      continue
    }
    const closeLine = children[close].position?.start.line
    const body = restoreEmptyParagraphs(children.slice(index + 1, close), closeLine).map(
      htmlAsParagraph
    )
    children.splice(index, close - index + 1, {
      type: DETAILS_MARKDOWN,
      summary: releaseSourceMarks(decodeDetailsText(opened.summary), []),
      open: opened.open,
      // 空折叠块也得有一个能放光标的段落。
      children: body.length > 0 ? body : [{ type: 'paragraph', children: [] }]
    })
    index += 1
  }
}

/** Markdown 里两个块之间正常隔一行空行：上一块的结束行 + 2 就是下一块的开始行。 */
const BLOCK_GAP_LINES = 2
/** 防御异常文件：空段落最多补这么多，不跟着空白行数无限长。 */
const MAX_RESTORED_EMPTY_LINES = 50

function emptyParagraphNode(): MdNode {
  return { type: 'paragraph', children: [] }
}

/**
 * 源码 → 节点时把折叠块正文里被 Markdown 折叠掉的空行还原成空段落。
 *
 * 在折叠块里连续回车，ProseMirror 会多出空段落；写回源码就是多出来的空行。
 * 但 remark 解析空白行时不会生成节点，于是每次写回再解析，光标脚下那段就消失，
 * 后面的回车跑到折叠块外面去，看起来像又长出新的折叠块。行距比常规多出来的
 * 部分就是空段落，按位置补回来，光标才有地方待。
 */
function restoreEmptyParagraphs(body: MdNode[], closeLine: number | undefined): MdNode[] {
  if (body.length === 0) return body
  const restored: MdNode[] = []
  let previousEnd: number | undefined
  for (const node of body) {
    const start = node.position?.start.line
    if (previousEnd !== undefined && start !== undefined) {
      pushEmptyParagraphs(restored, start - previousEnd - BLOCK_GAP_LINES)
    }
    restored.push(node)
    previousEnd = node.position?.end.line ?? previousEnd
  }
  if (previousEnd !== undefined && closeLine !== undefined) {
    pushEmptyParagraphs(restored, closeLine - previousEnd - BLOCK_GAP_LINES)
  }
  return restored
}

function pushEmptyParagraphs(into: MdNode[], count: number): void {
  const bounded = Math.min(Math.max(count, 0), MAX_RESTORED_EMPTY_LINES)
  for (let i = 0; i < bounded; i += 1) into.push(emptyParagraphNode())
}

/**
 * 折叠块正文里的裸 HTML 行（对齐包裹 `<div align=…>`、孤立的 `</div>` 等）。
 *
 * Milkdown 的 preset 只把 root / 引用 / 列表项里成块的 html 收成「只含一行 HTML
 * 的段落」，折叠块是自定义容器、不在它的名单里。原样拿去建节点会在
 * `details_block` 上报「Cannot create node」并整块丢掉。这里按同一条规则先收成
 * 段落——段落里的 HTML 是行内节点，写回还是原来那一行。
 */
function htmlAsParagraph(node: MdNode): MdNode {
  if (node.type !== 'html') return node
  return { type: 'paragraph', children: [{ ...node }] }
}

function detailsOpeningOf(value: string): { open: boolean; summary: string } | null {
  const match = DETAILS_OPEN_HTML.exec(value)
  if (match === null) return null
  return { open: match[1] !== undefined, summary: match[2] ?? '' }
}

/** `<summary>` 里的 HTML 实体还原成字；写回时再转义，往返不会叠加。 */
function decodeDetailsText(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, body: string) => {
    const lower = body.toLowerCase()
    if (lower === 'amp') return '&'
    if (lower === 'lt') return '<'
    if (lower === 'gt') return '>'
    if (lower === 'quot') return '"'
    if (lower === 'apos') return "'"
    const code = lower.startsWith('#x')
      ? Number.parseInt(lower.slice(2), 16)
      : lower.startsWith('#')
        ? Number.parseInt(lower.slice(1), 10)
        : Number.NaN
    if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return all
    try {
      return String.fromCodePoint(code)
    } catch {
      return all
    }
  })
}

function escapeDetailsText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** 折叠块写回。`<details>` + summary 一行，正文按块排，闭标签另起一行。 */
const detailsBlockOut = (
  node: MdNode,
  _parent: unknown,
  state: Parameters<ParagraphHandler>[2],
  info: Parameters<ParagraphHandler>[3]
): string => {
  const exit = state.enter('detailsBlock' as Parameters<typeof state.enter>[0])
  const tracker = state.createTracker(info)
  const open = node.open === true ? ' open' : ''
  const summary = escapeDetailsText(
    typeof node.summary === 'string' ? node.summary.replace(/\s*\n\s*/g, ' ') : ''
  )
  let value = tracker.move(`<details${open}>`)
  value += tracker.move(`\n<summary>${summary}</summary>`)
  const body = state.containerFlow(
    node as unknown as Parameters<typeof state.containerFlow>[0],
    tracker.current()
  )
  value += tracker.move(body.trim() === '' ? '\n\n</details>' : `\n\n${body}\n\n</details>`)
  exit()
  return value
}

/**
 * 解析后的源码方言，按预览档的口径补齐：
 *   · 七到十级标题（GFM 只认六级）；
 *   · 提示块的标题行与正文拆开；
 *   · 裸网址自动链接、引用式链接、脚注预览都不认，还原成原文文字。
 *   · 宽松任务项（`-[]` / `- []` / `- [x]文字`）按预览的口径拆成真任务项。
 * Setext 标题与定义行在解析前就已经改写（见 `neutralizeSetext` /
 * `escapeReferenceDefinitions`），走到这里不会再有对应的节点。
 */
export const remarkLiveSource =
  (options?: { source?: string }) => (tree: MdNode, file?: { value?: unknown }) => {
    // 单元测试把源码放在选项里。Milkdown 走 unified，源码在 file 上。
    // 测试的 runSync 会把源码字符串再传一遍，file.value 是空串，不能盖掉选项。
    const fromFile = typeof file?.value === 'string' && file.value !== '' ? file.value : ''
    const source = options?.source || fromFile
    const walk = (node: MdNode): void => {
    const children = node.children
    if (children === undefined) return
    mergeDetailsBlocks(children)
    for (let index = 0; index < children.length; index += 1) {
      const child = children[index]
      if (isGapParagraph(child)) {
        // `LIVE_GAP` 一行是空段落的源码写法。换成没有文字的段落，
        // 零宽字符就不会进文档 —— 光标旁边不会多出一个看不见的字符。
        child.children = []
        continue
      }
      const deep = deepHeadingsOf(child)
      if (deep !== null) {
        // GFM 最多认六级；七到十级那几行会被 remark 并进同一段。
        // 按软换行拆开，每行各自成一个标题。
        children.splice(index, 1, ...deep)
        index += deep.length - 1
        continue
      }
      if (child.type === 'blockquote') splitCallout(child)
      if (child.type === 'list') adoptBareTaskItems(child)
      walk(child)
    }
  }
  walk(tree)
  adoptLooseTasks(tree, source)
  literalizeSourceOf(tree, source)
}

/**
 * 预览只认 `<url>` 自动链接；GFM 的裸网址、引用式链接、脚注都按原文文字排。
 * 定义行已在解析前转义（见 `escapeReferenceDefinitions`），这里兜底把
 * 仍然解析出来的链接节点换回文字。
 */
function literalizeSourceOf(node: MdNode, source: string): void {
  const children = node.children
  if (children === undefined) return
  for (let index = 0; index < children.length; index += 1) {
    const child = children[index]
    const text = literalTextOf(child, source)
    if (text !== null) {
      children.splice(index, 1, { type: 'text', value: text })
      continue
    }
    literalizeSourceOf(child, source)
  }
}

function literalTextOf(node: MdNode, source: string): string | null {
  if (
    node.type === 'footnoteReference' ||
    node.type === 'linkReference' ||
    node.type === 'imageReference'
  ) {
    return sliceOf(node, source)
  }
  if (node.type === 'link') {
    const slice = sliceOf(node, source)
    if (slice === null) {
      // 写回过的裸网址带 `\:`，remark 仍把它认成自动链接，但这个节点没有位置。
      // 显式链接与尖括号链接都有位置，所以没位置的就是这种写回形态：
      // 子节点的文字已经是去掉反斜杠的原文，按文字还原。
      return plainTextOf(node)
    }
    // 显式链接 `[文字](地址)` 与网址尖括号自动链接 `<https://…>` 预览也认；
    // 尖括号邮箱 `<a@b.c>` 预览按原文文字排(它只认 http(s)),这里同样还原成文字。
    // 其余（裸网址 / 邮箱）是 GFM 的自动链接，预览保持文字。
    if (slice.startsWith('[')) return null
    if (slice.startsWith('<')) return /^<https?:\/\//i.test(slice) ? null : slice
    return slice
  }
  return null
}

/** 全是文字节点的链接，取出文字（GFM 自动链接的写法）。 */
function plainTextOf(node: MdNode): string | null {
  const children = node.children ?? []
  if (children.length === 0) return null
  let out = ''
  for (const child of children) {
    if (child.type !== 'text' || typeof child.value !== 'string') return null
    out += child.value
  }
  return out
}

function sliceOf(node: MdNode, source: string): string | null {
  const start = node.position?.start.offset
  const end = node.position?.end.offset
  if (start === undefined || end === undefined) return null
  return source.slice(start, end)
}

const CALLOUT_SLOT_RE = new RegExp(`^${SOURCE_MARK}c\\d+${SOURCE_MARK}\\[!`)

/** 整项只剩勾选框的写法。GFM 的记号化要求 `]` 后面还有字，所以只有它时解析不成任务项。 */
const BARE_TASK_TEXT_RE = /^\[([ xX])\][ \t]*$/

/**
 * 把「只有勾选框、没有正文」的列表项认回任务项。
 *
 * 写回空任务项时源码是 `- [ ] `（写 `<br />` 会被当成字面 HTML）。micromark 的
 * 任务项记号要求 `[ ]` 后面还有内容，所以这条源码解析出来只是一条文字为 `[ ]`
 * 的普通列表项。这里把文字摘掉、补上 `checked`，重新打开笔记时仍是空任务项。
 */
function adoptBareTaskItems(list: MdNode): void {
  for (const item of list.children ?? []) {
    if (item.type !== 'listItem' || typeof item.checked === 'boolean') continue
    const first = item.children?.[0]
    if (first === undefined || first.type !== 'paragraph') continue
    if (first.children?.length !== 1) continue
    const text = first.children[0]
    if (text.type !== 'text' || typeof text.value !== 'string') continue
    const match = BARE_TASK_TEXT_RE.exec(text.value)
    if (match === null) continue
    item.checked = match[1] !== ' '
    first.children = []
  }
}

/**
 * GFM 不认的任务写法，按预览同一份 `parseListLine` 拆成真任务项。
 *
 * remark 把 `-[]` 整行当成普通段落，把 `- [] 文字` / `- [x]文字` 的括号留在
 * 列表项正文里。这里按源码行切开：每一行自己成一项，勾选状态和括号后面的
 * 行内标记都留下。`- [x](url)` 这种链接不是任务，`parseListLine` 已经排除。
 * 只动解析结果，不改源码。
 */
function adoptLooseTasks(node: MdNode, source: string): void {
  const children = node.children
  if (children === undefined) return
  for (let index = 0; index < children.length; index += 1) {
    const child = children[index]
    if (child.type === 'paragraph') {
      const next = children[index + 1]
      const joined = joinGluedTaskRun(child, next, source)
      const lists = looseTaskParagraph(joined ?? child, source)
      if (lists !== null) {
        const remove = joined === null ? 1 : 2
        children.splice(index, remove, ...lists)
        index += lists.length - 1
        continue
      }
    } else if (child.type === 'list') {
      // 插进发生在列表内部，不改父级的兄弟数量。只走一遍：
      // 尾部宽松行一次性剥完，再扫会把刚拆出的项又拆一遍。
      splitLooseTaskItems(child)
    }
    adoptLooseTasks(child, source)
  }
}

/**
 * GFM 把贴着括号的标记当普通文字，紧接着的标准空格写法又开了新列表，
 * 两段之间没有空行。源码里它们是连着的任务行时，拼成一段再统一拆。
 */
function joinGluedTaskRun(paragraph: MdNode, next: MdNode | undefined, source: string): MdNode | null {
  if (next === undefined || next.type !== 'list' || next.children?.length !== 1) return null
  const head = sourceLinesOf(paragraph, source)
  const tailNode = next.children[0].children?.[0] ?? next
  const tail = sourceLinesOf(tailNode, source)
  if (head === null || tail === null) return null
  const rows = source.split('\n')
  const headAt = rows.indexOf(head[0].quote + head[0].text)
  const tailAt = rows.indexOf(tail[0].quote + tail[0].text)
  if (headAt < 0 || tailAt !== headAt + head.length) return null
  const lines = [...head, ...tail]
  if (lines.some((line) => looseTaskOf(line.text, line.quote) === null)) return null
  return {
    type: 'paragraph',
    children: [{ type: 'text', value: lines.map((line) => line.text).join('\n') }]
  }
}

/** 一段全是宽松任务行时，换成一个或多个列表；否则不动。 */
function looseTaskParagraph(paragraph: MdNode, source: string): MdNode[] | null {
  const lines = sourceLinesOf(paragraph, source)
  if (lines === null) return null
  const lists = looseTaskLists(lines)
  if (lists === null) return null
  return lists
}

/**
 * 列表项正文里夹着的宽松任务行拆出去。
 *
 * GFM 会把贴着的下一行吞进同一项，正文是 `[] xxxx\n-[] xsss`，或者标准任务
 * 带着 `标准\n-[] 宽松`。按换行从末尾剥，每一行再用 `parseListLine` 认一次。
 * 原项已经是任务时，头段留在原项，但要把尾部那几行从正文里拿掉，否则下一次
 * 还会看见同一行。行内标记留在原节点上，不按拼出来的纯文字重解析。
 */
function splitLooseTaskItems(list: MdNode): void {
  const items = list.children
  if (items === undefined) return
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]
    if (item.type !== 'listItem') continue
    const first = item.children?.[0]
    if (first === undefined || first.type !== 'paragraph') continue
    const children = first.children ?? []
    const text = nodeText(first)
    if (text === null) continue
    if (!text.includes('\n')) {
      const only = looseTaskText(text) ?? looseTaskText(`-${text}`)
      if (only === null) continue
      const kept = dropTaskMark(children, text.length - only.contentText.length)
      if (kept === null) continue
      if (typeof item.checked !== 'boolean') item.checked = only.checked
      first.children = kept
      continue
    }
    const rows = text.split('\n')
    const tail: LooseTask[] = []
    for (let row = rows.length - 1; row >= 1; row -= 1) {
      const task = looseTaskText(rows[row]) ?? looseTaskText(`-${rows[row]}`)
      if (task === null) break
      tail.unshift(task)
    }
    if (tail.length === 0) continue
    const headText = rows.slice(0, rows.length - tail.length).join('\n')
    const alreadyTask = typeof item.checked === 'boolean'
    const headNodes = dropSuffix(children, text.length - headText.length) ?? taskContentNodes(headText)
    if (alreadyTask) {
      first.children = headNodes
    } else if (!headText.includes('\n')) {
      const head = looseTaskText(headText) ?? looseTaskText(`-${headText}`)
      if (head !== null) {
        const kept = dropTaskMark(headNodes, headText.length - head.contentText.length)
        item.checked = head.checked
        first.children = kept ?? head.content
      } else {
        const cut = headText.lastIndexOf('[')
        const glued = cut > 0 ? looseTaskText(`-${headText.slice(cut)}`) : null
        if (glued === null) {
          first.children = headNodes
        } else {
          first.children = taskContentNodes(headText.slice(0, cut))
          tail.unshift(glued)
        }
      }
    } else {
      first.children = headNodes
    }
    const spread = typeof list.spread === 'boolean' ? list.spread : undefined
    const siblings = tail.map((task) => taskItem(task, spread))
    items.splice(index + 1, 0, ...siblings)
    index += siblings.length
  }
}

interface LooseTask {
  ordered: boolean
  checked: boolean
  content: MdNode[]
  /** 正文的纯文字长度，用来从原节点上切掉任务括号。 */
  contentText: string
}

/**
 * 一段正文是不是宽松任务。
 * 第一段的列表标记已被 GFM 吃掉，正文以 `[]` / `[x]` 开头。给它补一个
 * 不带空格的 `-`，解析结果才是宽松而不是标准写法。
 */
function looseTaskText(text: string): LooseTask | null {
  const syntax = parseListLine(text)
  if (syntax === null || !syntax.task || syntax.canonical) return null
  return {
    ordered: syntax.ordered,
    checked: syntax.checked,
    content: taskContentNodes(syntax.content),
    contentText: syntax.content
  }
}

/**
 * 从段落的子节点里去掉开头 `mark` 个字符（任务括号和它后面的空白）。
 * 切点落在某个节点中间时只对纯文字节点切，切到行内标记上就放弃。
 */
function dropTaskMark(children: MdNode[], mark: number): MdNode[] | null {
  if (mark <= 0) return children
  let rest = mark
  const out: MdNode[] = []
  let started = false
  for (const child of children) {
    if (started) {
      out.push(child)
      continue
    }
    const text = nodeText(child)
    if (text === null) return null
    if (text.length <= rest) {
      rest -= text.length
      if (rest === 0) started = true
      continue
    }
    if (child.type !== 'text' || child.value === undefined) return null
    out.push({ ...child, value: child.value.slice(rest) })
    started = true
  }
  return started || mark === 0 ? out : null
}

/** 去掉节点文字末尾 count 个字符。切到非文字节点中间就放弃。 */
function dropSuffix(children: MdNode[], count: number): MdNode[] | null {
  if (count <= 0) return children
  const out = children.slice()
  let rest = count
  while (out.length > 0 && rest > 0) {
    const last = out[out.length - 1]
    const text = nodeText(last)
    if (text === null) return null
    if (text.length <= rest) {
      rest -= text.length
      out.pop()
      continue
    }
    if (last.type === 'text' && last.value !== undefined) {
      const value = last.value.slice(0, last.value.length - rest)
      if (value === '') out.pop()
      else out[out.length - 1] = { ...last, value }
      return out
    }
    if (last.children !== undefined) {
      const trimmed = dropSuffix(last.children, rest)
      if (trimmed === null) return null
      if (trimmed.length === 0) out.pop()
      else out[out.length - 1] = { ...last, children: trimmed }
      return out
    }
    return null
  }
  return out
}

function taskItem(task: LooseTask, spread: boolean | undefined): MdNode {
  return {
    type: 'listItem',
    checked: task.checked,
    ...(typeof spread === 'boolean' ? { spread } : {}),
    children: [{ type: 'paragraph', children: task.content }]
  }
}

interface SourceLine {
  text: string
  quote: string
}

/**
 * 节点覆盖的源码按换行切开。
 *
 * 编辑器里的 mdast 不带 position，不能按偏移切。段落的文字值和源码行一对一
 * （引用前缀 remark 已经剥掉），所以按文字值找回每一行。对不上就不拆。
 */
function sourceLinesOf(node: MdNode, source: string): SourceLine[] | null {
  const text = nodeText(node)
  if (text === null) return null
  const wanted = text.split('\n')
  const rows = source.split('\n')
  const found: number[] = []
  let from = 0
  for (const value of wanted) {
    let at = rows.indexOf(value, from)
    if (at < 0) {
      // GFM 不认贴着括号的标记，`-[] 甲` 整行落进段落文字。剥掉引用前缀再对一次。
      // 有空格的 `- [] 甲` 则把标记吃掉，段落里只剩 `[] 甲`，补回标记再对。
      at = rows.findIndex((row, index) => {
        if (index < from) return false
        const body = row.replace(QUOTE_PREFIX_RE, '')
        return body === value || body.replace(/^([-*+]|\d{1,9}[.)])\s+/, '') === value
      })
    }
    if (at < 0) return null
    found.push(at)
    from = at + 1
  }
  return found.map((at) => {
    const row = rows[at]
    const quote = QUOTE_PREFIX_RE.exec(row)?.[1] ?? ''
    return { text: row.slice(quote.length), quote }
  })
}

/** 段落的纯文字。夹着行内标记时按子节点拼，拼不出文字就放弃。 */
function nodeText(node: MdNode): string | null {
  if (node.type === 'text') return node.value ?? ''
  if (node.type === 'break') return '\n'
  const children = node.children
  if (children === undefined) return null
  let out = ''
  for (const child of children) {
    const text = nodeText(child)
    if (text === null) return null
    out += text
  }
  return out
}

/** 这些行全是同一层、同一种宽松任务时收成列表；夹着别的行就放弃。 */
function looseTaskLists(lines: readonly SourceLine[]): MdNode[] | null {
  const groups: { ordered: boolean; items: MdNode[] }[] = []
  let current: { ordered: boolean; items: MdNode[] } | null = null
  for (const line of lines) {
    const task = looseTaskOf(line.text, line.quote)
    if (task === null) return null
    if (current === null || current.ordered !== task.ordered) {
      current = { ordered: task.ordered, items: [] }
      groups.push(current)
    }
    current.items.push({
      type: 'listItem',
      spread: false,
      checked: task.checked,
      children: [{ type: 'paragraph', children: task.content }]
    })
  }
  if (groups.length === 0) return null
  return groups.map((group) => ({
    type: 'list',
    ordered: group.ordered,
    spread: false,
    children: group.items
  }))
}

/** 一行是不是预览认的宽松任务。链接、分隔线和普通列表行都不是。 */
function looseTaskOf(
  text: string,
  quote: string
): { ordered: boolean; checked: boolean; content: MdNode[] } | null {
  if (THEMATIC_BREAK_RE.test(text)) return null
  const syntax = parseListLine(`${quote}${text}`)
  if (syntax === null || !syntax.task || syntax.canonical) return null
  if (syntax.quote !== quote) return null
  if (syntax.indent !== '') return null
  return {
    ordered: syntax.ordered,
    checked: syntax.checked,
    content: taskContentNodes(syntax.content)
  }
}

/** 括号后面的正文。行内标记要重新解析，不能整段当文字。 */
function taskContentNodes(content: string): MdNode[] {
  if (content === '') return []
  const tree = unified().use(remarkParse).use(remarkGfm, { singleTilde: false }).parse(content) as unknown as MdNode
  const only = tree.children ?? []
  if (only.length === 1 && only[0].type === 'paragraph') return only[0].children ?? []
  return [{ type: 'text', value: content }]
}

/** 提示块第一段里的软换行拆成独立段落，标题行才只包住第一行。 */
function splitCallout(quote: MdNode): void {
  const first = quote.children?.[0]
  if (first === undefined || first.type !== 'paragraph') return
  const head = first.children?.[0]
  if (head === undefined || head.type !== 'text' || head.value === undefined) return
  if (!CALLOUT_SLOT_RE.test(head.value)) return
  const groups = splitAtBreaks(first.children ?? [])
  if (groups.length <= 1) return
  quote.children?.splice(0, 1, ...groups.map((children) => ({ type: 'paragraph', children })))
}

function splitAtBreaks(children: MdNode[]): MdNode[][] {
  const groups: MdNode[][] = []
  let current: MdNode[] = []
  const cut = (): void => {
    if (current.length > 0) {
      groups.push(current)
      current = []
    }
  }
  for (const child of children) {
    if (child.type === 'break') {
      cut()
      continue
    }
    // 这个插件可能排在 remarkLineBreak 前面，换行此时还在 text 里。
    if (child.type === 'text' && child.value !== undefined && child.value.includes('\n')) {
      child.value.split('\n').forEach((value, index) => {
        if (index > 0) cut()
        if (value !== '') current.push({ type: 'text', value })
      })
      continue
    }
    current.push(child)
  }
  cut()
  return groups
}

/**
 * 一段里可能并着好几行七到十级标题（GFM 不认，remark 把它们当同一段）。
 * 按软换行拆开：认得的行变成标题，其余仍是段落。一段里一行都没有就返回 null。
 */
function deepHeadingsOf(node: MdNode): MdNode[] | null {
  if (node.type !== 'paragraph' || node.children === undefined) return null
  const groups = splitAtBreaks(node.children)
  if (groups.length === 0) return null
  let found = false
  const out: MdNode[] = []
  for (const children of groups) {
    const heading = deepHeadingOf(children)
    if (heading !== null) {
      found = true
      out.push(heading)
    } else {
      out.push({ type: 'paragraph', children })
    }
  }
  return found ? out : null
}

function deepHeadingOf(children: MdNode[]): MdNode | null {
  if (children.length === 0) return null
  const first = children[0]
  if (first.type !== 'text' || first.value === undefined) return null
  const match = /^ {0,3}(#{7,10})[ \t]+(.*)$/.exec(first.value)
  if (match === null) return null
  const rest = match[2]
  const tail = children.slice(1)
  const next: MdNode[] = rest === '' ? tail : [{ type: 'text', value: rest }, ...tail]
  return { type: 'heading', depth: match[1].length, children: next }
}

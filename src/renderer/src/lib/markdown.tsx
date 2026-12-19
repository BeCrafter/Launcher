// 最小安全 Markdown 渲染(真实 LLM 正文普遍带 md,
// 纯文本渲染会把代码块/列表退化成原文)
//
// 安全策略:产 React 节点、**绝不用 dangerouslySetInnerHTML**——React 默认把字符串当文本转义,
// 因此输入里的 HTML 天然 inert;不需要也不允许「先转义再拼 HTML」的那条路。
// 支持面刻意收窄:围栏代码块 / 行内代码 / 粗体 / 标题 #~#### / 无序有序列表 / 引用块 / 链接 / 表格 / 分隔线;
// 其余一律按纯文本段落透出。链接统一走 openExternal(main 侧 https? 白名单),不渲染裸 URL。
//
// `anchors` 选项:开启后标题带 GitHub 风格 id、`#foo` 链接改为应用内滚动 —— 帮助页(内嵌
// 仓库里的 docs/help.md / docs/install.md)需要它;AI 消息渲染不开,保持原行为。
//
// `extended` 选项(笔记预览用):在基础语法之上加 斜体/粗斜体/删除线/任务清单/嵌套列表/
// #####-###### / 角括号 autolink / 表格列对齐 / 反斜杠转义,标题补 role="heading"。
// **基础模式与扩展模式是两份独立实现**:renderMarkdownBasic 一个字都没动,扩展模式走
// renderMarkdownExtended。这样「帮助页与 AI 消息渲染不变」是结构性的,而不是靠测试兜住的
// (markdown.test.tsx 里那条逐字节相等的回归用例是第二道保险)。
//
// 扩展模式仍然不渲染裸 URL、不认 HTML 块。
//
// 两件「本来以为做不到」的事,靠**回调**做成了,而这份文件一点依赖都没多:
//   · 代码高亮:highlightCode() 的回调版给我们 (文本, class) 对,由调用方产 React 节点。
//     常见用法是拿 HTML 字符串,那就必须 dangerouslySetInnerHTML —— 这条路被绕开了。
//   · 图表:```mermaid 交给调用方注入的 renderDiagram。这份文件不知道 mermaid 的存在,
//     而 mermaid 那唯一一处注入被关在 lib/mermaid-render.ts 里。

import { Fragment, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { noteAssetKindOfUrl } from '@shared/notes'
import { parseWikilink, type WikiLink, type WikiResolution } from '@shared/wikilinks'
import {
  clampEmbedHeight,
  clampMediaSize,
  linePrefix,
  setFenceWidthInBody,
  mediaStyle,
  splitMediaSize,
  type EmbedRange,
  type MediaSize,
  type MediaTarget
} from './note-media-size'
import { alignOpenOf, isAlignClose } from './note-align'
import { textareaCaretOffsetAt } from './live-caret'
import { copyText } from './utils'
import {
  cellFragment,
  fragmentSignature,
  lineFragment,
  mediaFragment,
  type FragmentScope,
  type LiveFragmentKind
} from './live-fragment'
import {
  isListLineAt,
  listSyntaxAt,
  skipTransparentBlankLines,
  type OrderedStyle
} from './md-list-syntax'
import { openExternal } from './utils'
import {
  clampTableCol,
  clampTableRow,
  clampTableWidth,
  isHtmlCommentClose,
  isTableStyleCommentOpen,
  joinSizeList,
  parseTableOptions,
  tableCssVars,
  tableStyleCommentBlockPayload,
  type TableOptions
} from '@shared/note-table-style'
import {
  addTableColumn,
  addTableRow,
  cellFromEditText,
  cellToEditText,
  colCount,
  isTableRow,
  isTableSep,
  isBlankGapLine,
  moveEntry,
  moveTableColumn,
  moveTableRow,
  setTableOptionInBody,
  setTableOptionsInBody,
  setTableWidthInBody,
  parseTableBlock,
  removeTableColumn,
  removeTableRow,
  setTableCell,
  setTableColumnAlignInBody,
  type TableAlign,
  type TableBlock
} from './note-table-edit'

/** 行内片段:纯文本 / 行内代码 / 粗体(可嵌套行内代码) / 链接 */
type Inline = string | { code: string } | { bold: Inline[] } | { linkText: string; url: string }

const INLINE_RE = /(\*\*([\s\S]+?)\*\*)|(`([^`]+)`)|(\[([^\]]+)\]\(([^)\s]+)\))/g

/** 行内解析:命中粗体时对其内容递归(允许 **..`code`..** 嵌套);未命中部分原样为文本 */
function parseInline(src: string, noBold = false): Inline[] {
  const out: Inline[] = []
  let last = 0
  for (const m of src.matchAll(INLINE_RE)) {
    if (m.index > last) out.push(src.slice(last, m.index))
    if (!noBold && m[1] !== undefined) out.push({ bold: parseInline(m[2], true) })
    else if (m[3] !== undefined) out.push({ code: m[4] })
    else if (m[5] !== undefined) out.push({ linkText: m[6], url: m[7] })
    else out.push(m[0])
    last = m.index + m[0].length
  }
  if (last < src.length) out.push(src.slice(last))
  return out
}

function renderInline(parts: Inline[], keyBase: string, anchors = false): ReactNode[] {
  return parts.map((p, i) => {
    const key = `${keyBase}-${i}`
    if (typeof p === 'string') return p
    if ('code' in p)
      return (
        <code className="md-code-inline" key={key}>
          {p.code}
        </code>
      )
    if ('bold' in p)
      return (
        <strong key={key}>{renderInline(p.bold, key, anchors)}</strong>
      )
    // 应用内锚点(帮助页正文里的 `§10` 这类交叉引用):滚动到同文档内的标题,不走外链
    if (anchors && p.url.startsWith('#')) {
      return (
        <a
          key={key}
          className="md-link md-anchor"
          href={p.url}
          onClick={(e) => {
            e.preventDefault()
            // ⚠️ 必须 instant:本环境(Electron 44)程序化平滑滚动不工作(见 HelpModal 的说明)。
            // 落点余量由 CSS 的 `scroll-margin-top` 给,不在这里减偏移。
            document
              .getElementById(p.url.slice(1))
              ?.scrollIntoView({ behavior: 'instant', block: 'start' })
          }}
        >
          {p.linkText}
        </a>
      )
    }
    return (
      <a
        key={key}
        className="md-link"
        href={p.url}
        onClick={(e) => {
          e.preventDefault()
          openExternal(p.url)
        }}
      >
        {p.linkText}
        <i className="fa-solid fa-arrow-up-right-from-square md-link-icon" />
      </a>
    )
  })
}

/**
 * 围栏开启行。**必须捕获反引号的个数** —— CommonMark 的规则是「闭合围栏的反引号
 * 不少于开启围栏」,所以 ````markdown 里面可以正常放 ``` 而不被提前截断。
 * 之前固定按三个反引号配对,导致文档里「四反引号包一段带围栏的示例」这种写法全渲染错了。
 *
 * 允许行首缩进与 `~~~`:
 *   · LLM 经常把代码块缩进在列表项下面(如 `  ```bash`),不允许缩进会让整段围栏
 *     退化成普通段落,用户看到的就是三个反引号和代码原文;
 *   · `~~~` 是 CommonMark 的另一种围栏,和反引号一样常见。
 * 第 1 组是缩进(闭合时用于剥掉正文的等量缩进),第 2 组是围栏标记,第 3 组是信息串。
 */
const FENCE_RE = /^([ \t]*)(`{3,}|~{3,})(.*)$/
const HEAD_RE = /^(#{1,4})\s+(.*)$/
const UL_RE = /^[-*]\s+(.*)$/
const OL_RE = /^\d+[.)]\s+(.*)$/
/** 分隔线:三个以上 - / * / _(独占一行,允许前后空白) */
const HR_RE = /^\s*(-{3,}|\*{3,}|_{3,})\s*$/

/**
 * GitHub 风格的标题锚点。
 * 与帮助文档里手写的目录链接(如 `#1-四个页面各管什么`)对齐:小写 → 去标点 → 空格转连字符。
 */
export function slugifyHeading(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .trim()
    .replace(/\s+/g, '-')
}

/** 抽取 `##` 标题(帮助页左栏目录用;不解析标题里的行内标记) */
export function extractHeadings(src: string): { text: string; id: string }[] {
  return src
    .split('\n')
    .filter((l) => /^##\s+/.test(l))
    .map((l) => {
      const text = l.replace(/^##\s+/, '').trim()
      return { text, id: slugifyHeading(text) }
    })
}

export interface MarkdownOptions {
  anchors?: boolean
  extended?: boolean
  /**
   * 图片地址解析:返回 null 表示**不**渲染(降级为 chip)。
   * 放不放行 http(s) 由调用方决定 —— 笔记预览放行(远程图片直接显示),
   * 帮助页 / AI 消息不传这个回调,于是一律降级。
   */
  resolveImage?: (src: string) => string | null
  /** 任务项勾选回调;不传则复选框只读。参数是**该行在 src 里的下标** */
  onToggleTask?: (line: number, next: boolean) => void
  /**
   * 图表的渲染入口(```mermaid)。不传 = 按普通代码块渲染。
   *
   * 为什么是回调而不是在这里直接 import MermaidBlock:markdown.tsx 的定位是
   * 「零依赖、产 React 节点、绝不注入」,而 mermaid 三样都占。让调用方注入渲染器,
   * 这份文件就仍然不知道 mermaid 的存在。
   */
  renderDiagram?: (block: DiagramBlock) => ReactNode
  /**
   * 实时服务卡片(```` ```service ````)的渲染入口。返回 null = 围栏写得不对,
   * 退回普通代码块(与 embed 解析失败同一条兜底)。不传 = 永远按代码块渲染。
   */
  renderService?: (block: ServiceBlock) => ReactNode
  /**
   * 给块级元素标上它在源文里的起始行(`data-line`)。
   * 滚动同步靠它把「预览里的第几块」映射回「编辑器里的第几行」。
   * 只影响扩展模式 —— 基础模式的 DOM 仍与改动前逐字节相同。
   */
  lineAnchors?: boolean
  /**
   * 实时档正在编的源文行。命中的那一块不画预览文字，改画 `renderLive` 给的编辑面。
   * 不传则每块都是普通预览。
   */
  liveLine?: number | null
  renderLive?: (line: number) => ReactNode
  /**
   * 只给实时档用：把静态预览里的模块标成可选中片段。
   * 顶层对齐块传 `{ mode: 'line' }`；帮助页 / AI 消息不传。
   */
  fragmentScope?: FragmentScope
  /**
   * 实时档标记。顶层表格的 widget 没有 line 作用域，但格子里的块要能选中，
   * 所以格子片段单独看这个开关。帮助页 / AI 消息不传，输出与以前一致。
   */
  liveModules?: boolean
  /**
   * 实时档的表格：单击格子就进编辑（预览 / 分栏档仍只双击）。
   * 只有 live widget 会传 true；单击整表选择由 live-module-select 让路。
   */
  singleClickTableEdit?: boolean
  /**
   * 围栏代码块的高亮。不传 = 纯文本。
   *
   * 做成回调是为了让这份文件**不依赖任何语法包** —— 它被帮助页与 AI 消息共用,
   * 不该为了笔记里的代码块把几十个语法一起拖进主包。实现见 lib/code-highlight.tsx。
   */
  highlight?: (code: string, lang: string, key: string) => ReactNode
  /**
   * 提示块(```> [!WARNING]```)没有自定义标题时显示的名字。
   * 不传就用类型名本身(Note / Tip / …)—— 这份文件不引 i18n,调用方给。
   */
  calloutLabel?: (kind: CalloutKind) => string
  /**
   * 网页嵌入(```` ```embed ````)的地址解析:返回 null 表示**不**渲染 iframe(退回代码块)。
   * 与 `resolveImage` 是同一个放行规则(笔记页两处都传 `resolvePreviewSrc`)。
   */
  resolveEmbed?: (url: string) => string | null
  /**
   * 拖拽改完尺寸后回写源文。不传 = 媒体只读、不出角柄(帮助页 / AI 消息就是只读的)。
   * `target` 带着源文行号与原始地址,调用方据此在正文里定位那一张。
   */
  onResizeMedia?: (target: MediaTarget, size: MediaSize) => void
  /** 网页嵌入的高度回写(改围栏里的 height: 行);不传则嵌入不可缩放 */
  onResizeEmbed?: (range: EmbedRange, size: MediaSize, spec: EmbedSpec) => void
  /**
   * 改网页嵌入的地址 / 高度。回调收到围栏的行区间与解析出来的规格,
   * 调用方负责打开编辑框并写回正文。不传 = 嵌入只读。
   */
  onEditEmbed?: (range: EmbedRange, spec: EmbedSpec) => void
  /** 嵌入编辑按钮的文案;不传用英文兜底 */
  embedLabels?: { edit: string }
  /**
   * 改块级公式(```math 围栏 / `$$…$$`)。回调收到整段公式在正文里的行区间
   * (含首尾标记行)与 TeX 源码。不传 = 公式只读。
   */
  onEditMath?: (range: EmbedRange, tex: string) => void
  /** 公式编辑按钮的文案;不传用英文兜底 */
  mathLabels?: { edit: string }
  /**
   * 改对齐包裹里的正文。回调收到包裹块的行区间(含首尾标签行)与里面的 Markdown。
   * 不传 = 对齐块只读。
   */
  onEditAlign?: (range: EmbedRange, inner: string) => void
  alignLabels?: { edit: string }
  /** 代码块复制按钮的提示文案。不传用英文兜底 —— 这份文件不引 i18n */
  copyCodeLabel?: string
  /** 复制成功后按钮上写出来的文案。不传用英文 Copied */
  copyCodeDoneLabel?: string
  /**
   * 预览里改表格:回调收到**整篇新正文**,调用方负责写回 store。
   * 不传 = 表格只读(帮助页 / AI 消息就是只读的)。
   */
  onEditTable?: (body: string) => void
  /** 表格编辑的界面文案;不传用英文兜底 */
  tableLabels?: TableLabels
  /**
   * 正篇的完整正文。传入后，表格编辑等按行回写的东西会在**整篇**里定位，
   * 而不是只在这一段 src 里定位。实时档把正文拆成一段一段重排时用它。
   * 不传 = src 本身就是整篇（预览档的默认行为）。
   */
  body?: string
  /**
   * 这段 src 在整篇正文里的起始行（0 起）。行号、data-line 与回写位置都按整篇算。
   * 不传 = 从 0 开始（预览档的默认行为）。
   */
  baseLine?: number
  /**
   * 数学公式的渲染入口(行内 `$…$`、块级 `$$…$$`、```math 围栏)。
   * 不传 = 按字面量显示 —— 这份文件不依赖任何数学库(同 renderDiagram 的理由)。
   */
  renderMath?: (tex: string, display: boolean) => ReactNode
  /** wikilink 目标解析:返回 null 表示未解析(点击可新建)。由调用方决定策略 */
  resolveWiki?: (target: string) => WikiResolution | null
  /** 点击 wikilink;`resolved` 为 null 表示目标不存在 */
  onWikiClick?: (link: WikiLink, resolved: WikiResolution | null) => void
  /** wikilink 的界面文案。这份文件不引 i18n,由调用方给 */
  wikiLabels?: WikiLabels
}

/** wikilink 的文案(调用方注入,避免这份文件依赖 i18n) */
export interface WikiLabels {
  create: (target: string) => string
  missing: (target: string) => string
  unsupportedEmbed: (target: string) => string
}

/** 表格编辑用到的文案。这份文件不引 i18n,由调用方给 */
export interface TableLabels {
  addRow: string
  addColumn: string
  delRow: string
  delColumn: string
  /** 单元格的悬停提示:告诉用户怎么改 */
  editHint: string
  /** 列边界 / 行边界拖拽手柄的无障碍名 */
  resizeColumn: string
  resizeRow: string
  /** 行 / 列手柄:点击选中,拖动移动 */
  rowHandle: string
  colHandle: string
  /** 表头行固定,不参与拖动和删除 */
  headerLocked: string
  /** 选中行 / 列后的局部插入 */
  insertRowAbove: string
  insertRowBelow: string
  insertColumnLeft: string
  insertColumnRight: string
  /** 列对齐(选中某一列后,菜单里按列改) */
  colAlign: string
  alignDefault: string
  alignLeft: string
  alignCenter: string
  alignRight: string
}

/** 提示块(GitHub / Obsidian callout)的五个类型 */
export type CalloutKind = 'note' | 'tip' | 'important' | 'warning' | 'caution'

export const CALLOUT_KINDS: readonly CalloutKind[] = ['note', 'tip', 'important', 'warning', 'caution']

/** `[!WARNING] 可选的自定义标题` —— 必须是块引用正文的第一行 */
const CALLOUT_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i

/** 从一行文本里认出提示块标记;不是就返回 null */
export function parseCallout(line: string): { kind: CalloutKind; title: string } | null {
  const m = CALLOUT_RE.exec(line.trim())
  if (!m) return null
  const kind = m[1].toLowerCase() as CalloutKind
  return (CALLOUT_KINDS as readonly string[]).includes(kind) ? { kind, title: m[2].trim() } : null
}

/** 一个 ```mermaid 围栏在源文里的位置与内容 */
export interface DiagramBlock {
  lang: string
  code: string
  /** 起始围栏行在 src 里的下标(0 起) */
  from: number
  /** 结束围栏行的下标;未闭合时为最后一行 */
  to: number
  key: string
  /** 显式宽度(px);null = 按图自身大小、不超过栏宽。来自围栏信息串的 `width=` */
  width: number | null
  /**
   * 能不能「重新编辑」。表格单元格里的图**只读** —— 单元格在源文里只是一行,
   * 里面的围栏没有自己的行号,按 from/to 回写会把整条表格行写坏。
   */
  editable: boolean
}

/** 一个 ```` ```service ```` 围栏在源文里的位置与内容 */
export interface ServiceBlock {
  code: string
  /** 起始围栏行在 src 里的下标(0 起) */
  from: number
  /** 结束围栏行的下标;未闭合时为最后一行 */
  to: number
  key: string
}

/**
 * 块级解析入口。`extended` 未开时走 renderMarkdownBasic ——
 * 帮助页与 AI 消息的输出与本次改动之前逐字节相同(两份独立实现,不是同一份里加分支)。
 */
export function renderMarkdown(
  src: string,
  keyPrefix = 'md',
  opts: MarkdownOptions = {}
): ReactNode[] {
  return opts.extended === true
    ? renderMarkdownExtended(src, keyPrefix, opts)
    : renderMarkdownBasic(src, keyPrefix, opts)
}

/** 基础模式:行扫描;未识别的连续行合为一段(段内保留换行,交由 pre-wrap 展示) */
function renderMarkdownBasic(src: string, keyPrefix: string, opts: MarkdownOptions): ReactNode[] {
  const anchors = opts.anchors === true
  const lines = src.split('\n')
  const out: ReactNode[] = []
  let i = 0
  let k = 0
  const key = (): string => `${keyPrefix}-${k++}`

  while (i < lines.length) {
    const line = lines[i]

    // 围栏代码块:未闭合则吃到结尾(不静默丢弃后半段)
    const fence = line.match(FENCE_RE)
    if (fence) {
      // 闭合围栏的标记必须同种、个数**不少于**开启的个数(CommonMark):
      // ``` 里的 ```` 不算闭合;缩进的闭合行同样有效。
      const marker = fence[2][0]
      const closeRe = new RegExp('^[ \\t]*' + marker + '{' + fence[2].length + ',}\\s*$')
      const indent = fence[1].length
      const body: string[] = []
      i++
      while (i < lines.length && !closeRe.test(lines[i])) {
        // 去掉与开启围栏相同的缩进,否则列表里的代码块会整体多出两个空格
        body.push(stripFenceIndent(lines[i], indent))
        i++
      }
      if (i < lines.length) i++ // 跳过闭合行
      out.push(
        <pre className="md-code" key={key()}>
          <code>{body.join('\n')}</code>
        </pre>
      )
      continue
    }

    // 分隔线(必须在表格判断之前:`---` 单独一行是 hr,不是表格分隔行)
    if (HR_RE.test(line)) {
      out.push(<hr className="md-hr" key={key()} />)
      i++
      continue
    }

    const head = line.match(HEAD_RE)
    if (head) {
      const level = head[1].length
      const id = anchors ? slugifyHeading(head[2]) : undefined
      out.push(
        <div className={`md-h md-h${level}`} id={id} key={key()}>
          {renderInline(parseInline(head[2]), key(), anchors)}
        </div>
      )
      i++
      continue
    }

    if (UL_RE.test(line)) {
      const items: string[] = []
      while (i < lines.length) {
        const m = lines[i].match(UL_RE)
        if (!m) break
        items.push(m[1])
        i++
      }
      out.push(
        <ul className="md-list" key={key()}>
          {items.map((it, n) => (
            <li key={n}>{renderInline(parseInline(it), `${keyPrefix}-ul${k}-${n}`, anchors)}</li>
          ))}
        </ul>
      )
      continue
    }

    if (OL_RE.test(line)) {
      const items: string[] = []
      while (i < lines.length) {
        const m = lines[i].match(OL_RE)
        if (!m) break
        items.push(m[1])
        i++
      }
      out.push(
        <ol className="md-list" key={key()}>
          {items.map((it, n) => (
            <li key={n}>{renderInline(parseInline(it), `${keyPrefix}-ol${k}-${n}`, anchors)}</li>
          ))}
        </ol>
      )
      continue
    }

    if (/^>\s?/.test(line)) {
      const body: string[] = []
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        body.push(lines[i].replace(/^>\s?/, ''))
        i++
      }
      // 正文按块再渲染一遍(与扩展模式同一套行为):引用里也能放列表、代码块、嵌套引用。
      // 从前是整段当行内文本 + pre-wrap,那些块级写法会原样露出源码。
      const k0 = key()
      out.push(
        <blockquote className="md-quote" key={k0}>
          {renderMarkdownBasic(body.join('\n'), k0, opts)}
        </blockquote>
      )
      continue
    }

    if (line.trim() === '') {
      i++
      continue
    }

    // 表格(GFM):形如 `| a | b |` + `|---|---|`。只支持带表头的简单表格 ——
    // 模型在「概览/对比」类回答里很自然地用表格,不认它就会退化成一堆竖线
    if (isTableRow(line) && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const header = splitRow(line)
      i += 2
      const rows: string[][] = []
      while (i < lines.length && isTableRow(lines[i])) rows.push(splitRow(lines[i++]))
      out.push(
        <div className="md-table-wrap" key={key()}>
          <table className="md-table">
            <thead>
              <tr>
                {header.map((h, n) => (
                  <th key={n}>{renderInline(parseInline(h), `${keyPrefix}-th${n}`, anchors)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, rn) => (
                <tr key={rn}>
                  {r.map((c, cn) => (
                    <td key={cn}>{renderInline(parseInline(c), `${keyPrefix}-td${rn}-${cn}`, anchors)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
      continue
    }

    // 普通段落:吃到空行或下一个块级结构为止
    const para: string[] = [line]
    i++
    while (i < lines.length && lines[i].trim() !== '' && !isBlockStart(lines[i], lines[i + 1])) para.push(lines[i++])
    out.push(
      <p className="md-p" key={key()}>
        {renderInline(parseInline(para.join('\n')), key(), anchors)}
      </p>
    )
  }
  return out
}

/** 围栏正文去掉与开启围栏相同的缩进(CommonMark:最多去掉开启围栏的缩进量) */
function stripFenceIndent(line: string, n: number): string {
  let i = 0
  while (i < n && i < line.length && (line[i] === ' ' || line[i] === '\t')) i++
  return line.slice(i)
}

function isBlockStart(line: string, next?: string): boolean {
  return (
    FENCE_RE.test(line) ||
    HR_RE.test(line) ||
    HEAD_RE.test(line) ||
    UL_RE.test(line) ||
    OL_RE.test(line) ||
    /^>\s?/.test(line) ||
    // 表格要连着看下一行:单独一行 `| a | b |` 只是普通文本,配上分隔行才是表格
    (isTableRow(line) && next !== undefined && isTableSep(next))
  )
}

function splitRow(line: string): string[] {
  return (
    line
      .trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      // 单元格里的字面竖线写作 `\|`(如 `curl ... \| bash`)—— 不能当分隔符,
      // 否则该行从那里裂开、后面所有列错位(install.md 的表头行就是这种)
      .split(/(?<!\\)\|/)
      .map((c) => c.trim().replace(/\\\|/g, '|'))
  )
}

// ════════════════════════ 扩展模式(笔记预览)════════════════════════
//
// 与基础模式是两份独立实现 —— 基础模式的代码路径一个字都没动。

interface ExtCtx {
  anchors: boolean
  resolveImage?: (src: string) => string | null
  onToggleTask?: (line: number, next: boolean) => void
  renderDiagram?: (block: DiagramBlock) => ReactNode
  renderService?: (block: ServiceBlock) => ReactNode
  highlight?: (code: string, lang: string, key: string) => ReactNode
  calloutLabel?: (kind: CalloutKind) => string
  resolveEmbed?: (url: string) => string | null
  /**
   * 预览里拖拽改完尺寸后回写源文。不传 = 媒体不可拖拽(帮助页/AI 消息就是只读的)。
   * 参数里的 `target` 带着源文行号与原始地址,调用方据此定位。
   */
  onResizeMedia?: (target: MediaTarget, size: MediaSize) => void
  /** 网页嵌入的高度回写(改围栏里的 height: 行);不传则嵌入不可拖拽 */
  onResizeEmbed?: (range: EmbedRange, size: MediaSize, spec: EmbedSpec) => void
  /** 改网页嵌入的地址 / 高度;不传 = 嵌入只读(帮助页 / AI 消息就是只读的) */
  onEditEmbed?: (range: EmbedRange, spec: EmbedSpec) => void
  embedLabels?: { edit: string }
  onEditMath?: (range: EmbedRange, tex: string) => void
  mathLabels?: { edit: string }
  onEditAlign?: (range: EmbedRange, inner: string) => void
  alignLabels?: { edit: string }
  /** 代码块复制按钮的提示文案。不传就用英文兜底(这份文件不引 i18n) */
  copyCodeLabel?: string
  /** 复制成功后写在按钮上的文案。不传用英文 Copied */
  copyCodeDoneLabel?: string
  /** 整篇正文 —— 表格编辑要按行号在**完整正文**里定位 */
  body?: string
  onEditTable?: (body: string) => void
  tableLabels?: TableLabels
  resolveWiki?: (target: string) => WikiResolution | null
  onWikiClick?: (link: WikiLink, resolved: WikiResolution | null) => void
  wikiLabels?: WikiLabels
  renderMath?: (tex: string, display: boolean) => ReactNode
  lineAnchors: boolean
  liveLine?: number | null
  renderLive?: (line: number) => ReactNode
  /**
   * 这些行全都来自**同一行源文**(表格单元格用 `<br>` 分隔出来的那些)。
   * 见 srcLine()。
   */
  flatLine?: number
  /** 静态预览里的模块坐标；见 live-fragment.ts */
  fragmentScope?: FragmentScope
  /**
   * 实时档才为 true。表格格子里的模块坐标靠它打开 —— 顶层表格的 widget
   * 没有 line 作用域，但格子里的块仍然要能选中。帮助页 / AI 消息不传。
   */
  liveModules?: boolean
  /** 实时档单击格子直接编辑；预览 / 分栏档不传，仍只双击 */
  singleClickTableEdit?: boolean
  /** 已经进了几层表格格子：嵌套表自己的格子不再标片段（v1 边界） */
  cellDepth?: number
}

/** 提示块默认标题的兜底(GitHub 的写法:首字母大写) */
function defaultCalloutLabel(kind: CalloutKind): string {
  return kind.charAt(0).toUpperCase() + kind.slice(1)
}

/** 提示块图标 —— 与 CSS 里的配色一一对应(块菜单的样式变体也用它) */
export const CALLOUT_ICON: Record<CalloutKind, string> = {
  note: 'fa-circle-info',
  tip: 'fa-lightbulb',
  important: 'fa-circle-exclamation',
  warning: 'fa-triangle-exclamation',
  caution: 'fa-fire'
}

/**
 * 源文行号。
 *
 * 表格单元格里的块**全都来自同一行**(一行源文用 `<br>` 分隔成几行迷你文档),
 * 所以那里把行号压平:不压的话格子里第二块的行号会落到**下一条表格行**上 ——
 * 联动滚动会跳错地方,任务勾选更会去改别人的行。
 */
function srcLine(ctx: ExtCtx, n: number): number {
  return ctx.flatLine ?? n
}

/** 块级元素的源行锚点。`lineAnchors` 关掉时返回 undefined —— DOM 里就不该出现这个属性 */
function anchor(ctx: ExtCtx, line: number): number | undefined {
  return ctx.lineAnchors ? srcLine(ctx, line) : undefined
}

/** 实时档认的那一块。只在笔记预览开着行锚时标，帮助页和 AI 消息的 DOM 不带这个属性 */
function liveRoot(ctx: ExtCtx): '' | undefined {
  return ctx.lineAnchors ? '' : undefined
}

/** 进入静态容器的内部：cell 模式清掉片段作用域，line 模式保留。 */
function nestedCtx(ctx: ExtCtx): ExtCtx {
  return ctx.fragmentScope?.mode === 'cell' ? { ...ctx, fragmentScope: undefined } : ctx
}

/**
 * 一个块级模块的片段属性。line 模式按绝对行区间，cell 模式按格子里的段号。
 * `from/to` 是正文物理行；`segFrom/segTo` 是 `lines` 里的下标（格子里就是段号）。
 */
function blockFragment(
  ctx: ExtCtx,
  kind: LiveFragmentKind,
  from: number,
  to: number,
  segFrom: number,
  segTo: number,
  sig: string | undefined
): string | undefined {
  return ctx.fragmentScope?.mode === 'cell'
    ? cellFragment(ctx.fragmentScope, kind, segFrom, segTo, sig)
    : lineFragment(ctx.fragmentScope, kind, from, to, sig)
}

/**
 * 点在列表记号或块的留白上时，目标是外层容器，不是里面的编辑面。
 * 容器拿不住焦点，浏览器在这次点击结束后把焦点放到 body 上，Home 和退格就进不来。
 * 点在编辑面、复选框、按钮上时不动。只要回焦点，不动光标。
 */
function reclaimLiveFocus(host: HTMLElement): void {
  const live = host.querySelector('.md-live')
  if (!(live instanceof HTMLElement) || !live.isConnected) return
  if (document.activeElement === live || live.contains(document.activeElement)) return
  live.focus({ preventScroll: true })
}

function focusLiveChild(event: Event): void {
  const host = event.currentTarget
  if (!(host instanceof HTMLElement)) return
  const target = event.target
  if (target instanceof Element && target.closest('input, button, a, .md-live') !== null) return
  reclaimLiveFocus(host)
  // 浏览器在点击结束后还会再放一次焦点。等它放完，再等一帧。
  window.setTimeout(() => {
    reclaimLiveFocus(host)
    window.requestAnimationFrame(() => reclaimLiveFocus(host))
  }, 0)
}

/** 点在正在编辑的块上时，在捕获阶段把焦点送回里面的编辑面。 */
function bindLiveFocusHost(host: HTMLElement | null): void {
  if (host === null || host.dataset.liveFocus === '1') return
  host.dataset.liveFocus = '1'
  host.addEventListener('pointerup', focusLiveChild, true)
}

/** 这一行正在实时编辑时，返回编辑面；否则 null，调用方画原来的预览 */
function liveSlot(ctx: ExtCtx, line: number): ReactNode | null {
  if (!ctx.lineAnchors || ctx.renderLive === undefined || ctx.liveLine === null || ctx.liveLine === undefined) return null
  if (srcLine(ctx, line) !== ctx.liveLine) return null
  return ctx.renderLive(ctx.liveLine)
}

/** 围栏信息串 → 语言名。`{.js}` 这种 Pandoc 写法也认;取不到就是空串 */
function fenceLang(info: string): string {
  const first = info.trim().split(/\s+/)[0] ?? ''
  return first
    .replace(/^\{\.?/, '')
    .replace(/\}$/, '')
    .toLowerCase()
}

/**
 * 围栏信息串里**去掉语言名**之后剩下的部分。
 * ```` ```embed https://x ```` 的 info 是 `embed https://x` —— 直接把 info 交给
 * parseEmbed 会把 `embed` 自己当成地址(第一次就是这么错的)。
 */
function fenceRest(info: string): string {
  const trimmed = info.trim()
  const sp = trimmed.search(/\s/)
  return sp < 0 ? '' : trimmed.slice(sp + 1).trim()
}

/** 网页嵌入的配置 */
export interface EmbedSpec {
  url: string
  /** 像素宽;没写就是 null(默认铺满一栏) */
  width: number | null
  /** 像素高;没写就是 null(由 CSS 给默认值) */
  height: number | null
}

/**
 * 解析 ```` ```embed ```` 的内容。地址可以写在信息串上,也可以写在正文第一行 ——
 * 两种都认,因为「在围栏后面直接跟地址」和「换行写」都有人写。
 *
 * ```
 * ```embed https://example.com
 * ```
 * ```embed
 * https://example.com
 * height: 420
 * ```
 */
export function parseEmbed(info: string, body: string[]): EmbedSpec | null {
  let url = ''
  let width: number | null = null
  let height: number | null = null
  for (const raw of [info, ...body]) {
    const line = raw.trim()
    if (line === '') continue
    const h = /^height\s*:\s*(\d+)\s*$/i.exec(line)
    if (h) {
      height = clampEmbedHeight(Number(h[1]))
      continue
    }
    const w = /^width\s*:\s*(\d+)\s*$/i.exec(line)
    if (w) {
      width = clampMediaSize(Number(w[1]))
      continue
    }
    if (url === '') url = line
  }
  return url === '' ? null : { url, width, height }
}

type InlineExt =
  | string
  | { code: string }
  | { bold: InlineExt[] }
  | { boldItalic: InlineExt[] }
  | { italic: InlineExt[] }
  | { strike: InlineExt[] }
  | { sub: InlineExt[] }
  | { sup: InlineExt[] }
  | { highlight: InlineExt[] }
  | { linkText: string; url: string }
  /** `line` = 它在源文里的行号,拖拽改尺寸时按它定位 */
  | { alt: string; url: string; line: number }
  /** `[[笔记]]` / `![[附件]]` */
  | { wiki: WikiLink; line: number }
  /** 数学公式。`display` = 块级 `$$…$$`(行内的是 false) */
  | { math: string; display: boolean }
  /** 硬换行(行尾两个空格,或反斜杠 + 换行)。软换行仍是字符串里的 `\n`。 */
  | { br: true }

/**
 * 行内正则(带 u 标志,`\p{L}` 才生效)。顺序即优先级:
 * 转义 → 粗斜体 → 粗体 → 斜体 → 删除线 → 上下标 → 高亮 → 行内代码 → 图片 → 链接 → 角括号 autolink。
 *
 * 两处边界是刻意的,不是随手加的:
 *   · `*斜体*` 开界符后不能是空白、闭界符前不能是空白 —— 否则 `2 * 3 * 4` 会被吃掉;
 *   · `_斜体_` 两侧不能是字母/数字 —— 否则 `foo_bar_baz` 会断成三截。
 *
 * 图片与链接的地址用 `[^)\n]+?` 而不是 `[^)\s]+?`:后者**不允许空格**,
 * 而本应用自己粘贴图片时写的名字就是 `assets/Pasted image 20261009150211.png` ——
 * 于是每一张粘进去的图都匹配不上,整行退化成字面文本。空格在 CommonMark 里确实要写成
 * `%20` 或 `<>`,但 Obsidian 认这种写法,而我们要读的是**用户已有的文件**。
 * 见 markdown-extended.test.tsx 的「地址带空格的图片」。
 */
const INLINE_EXT_RE =
  // 数学在转义之后、强调之前:否则 `$a*b$` 里的 * 会被吃成斜体。
  // 行内 `$` 要求开界符后、闭界符前都是非空白,且闭界符后不是数字 —— `$5 and $10` 是货币,不是公式。
  // CommonMark 的转义是「反斜杠 + 任意 ASCII 标点」,不止强调/链接那几个字符。
  // 实时档写回时 remark 会给 `https\://`、`\=x`、`user\@example.com` 这类文本加转义,
  // 预览必须按同一套规则把反斜杠吃掉,否则编辑一次就多出一个可见的 `\`。
  /(?<esc>\\(?<escChar>[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]))|(?<dmath>\$\$(?<dmathTex>(?:\\.|[^$\n])+?)\$\$)|(?<math>(?<!\$)\$(?!\$)(?=\S)(?<mathTex>(?:\\.|[^$\n])+?)(?<=\S)\$(?!\$|\d))|(?<bi>\*\*\*(?!\s)(?<biText>[\s\S]+?)(?<!\s)\*\*\*)|(?<b>\*\*(?!\s)(?<bText>[\s\S]+?)(?<!\s)\*\*)|(?<i>\*(?!\s)(?<iText>[^*\n]+?)(?<!\s)\*)|(?<bi2>___(?!\s)(?<bi2Text>[\s\S]+?)(?<!\s)___)|(?<b2>__(?!\s)(?<b2Text>[\s\S]+?)(?<!\s)__)|(?<i2>(?<![\p{L}\p{N}])_(?!\s)(?<i2Text>[^_\n]+?)(?<!\s)_(?![\p{L}\p{N}]))|(?<s>~~(?!\s)(?<sText>[\s\S]+?)(?<!\s)~~)|(?<sub>~(?!\s)(?<subText>[^~\n]+?)(?<!\s)~)|(?<sup>\^(?!\s)(?<supText>[^^\n]+?)(?<!\s)\^)|(?<hl>==(?!\s)(?<hlText>[\s\S]+?)(?<!\s)==)|(?<c>`(?<cText>[^`]+)`)|(?<wiki>!?\[\[(?<wikiBody>[^\[\]\n]{1,600})\]{2})|(?<img>!\[(?<imgAlt>[^\]]*)\]\((?<imgUrl>[^)\n]+?)(?:[ \t]+(?<imgTitle>"[^"\n]*"|'[^'\n]*'))?\))|(?<l>\[(?<lText>[^\]]+)\]\((?<lUrl>[^)\n]+?)(?:[ \t]+(?<lTitle>"[^"\n]*"|'[^'\n]*'))?\))|(?<auto><(?<autoUrl>https?:\/\/[^>\s]+)>)/gu

/** 嵌套深度上限:病态输入(几千个 `*`)不该把渲染栈打穿 */
const MAX_INLINE_DEPTH = 8

/**
 * HTML 字符引用。CommonMark 的正文里 `&amp;` / `&copy;` / `&#169;` 要按实体解,
 * 实时档(remark / GFM)是这么做的,预览不认的话同一条源码两边字不一样。
 * 命名实体只收常用的一批(整张 HTML5 表两千多条,没人会写那么偏的);
 * 数字实体(十进制 / 十六进制)全认。行内代码里的实体不解码 —— 代码是字面量。
 */
const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  copy: '©',
  reg: '®',
  trade: '™',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  laquo: '«',
  raquo: '»',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  times: '×',
  divide: '÷',
  deg: '°',
  plusmn: '±',
  micro: 'µ',
  para: '¶',
  sect: '§',
  middot: '·',
  bull: '•',
  dagger: '†',
  Dagger: '‡',
  permil: '‰',
  euro: '€',
  pound: '£',
  yen: '¥',
  cent: '¢',
  larr: '←',
  rarr: '→',
  uarr: '↑',
  darr: '↓',
  harr: '↔',
  le: '≤',
  ge: '≥',
  ne: '≠',
  asymp: '≈',
  infin: '∞',
  sum: '∑',
  prod: '∏',
  radic: '√',
  int: '∫',
  minus: '−',
  ensp: ' ',
  emsp: ' ',
  thinsp: ' ',
  zwnj: '‌',
  zwj: '‍',
  shy: '­'
}

const ENTITY_RE = /&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z][a-zA-Z0-9]{1,31}));/g

function codePointText(value: number): string {
  return value > 0 && value <= 0x10ffff ? String.fromCodePoint(value) : '�'
}

function decodeEntities(text: string): string {
  if (!text.includes('&')) return text
  return text.replace(ENTITY_RE, (whole, dec?: string, hex?: string, name?: string) => {
    if (dec !== undefined) return codePointText(Number.parseInt(dec, 10))
    if (hex !== undefined) return codePointText(Number.parseInt(hex, 16))
    if (name !== undefined) return NAMED_ENTITIES[name] ?? whole
    return whole
  })
}

/**
 * CommonMark 的硬换行:行尾两个及以上空格,或一个反斜杠,紧跟着换行。
 * 空白在行尾(反斜杠那种前面可以留空格)会被吞掉,所以整段匹配一起换掉。
 * 被转义的反斜杠(`\\`)在上面的转义分支就已经吃掉了,不会走到这里。
 */
const HARD_BREAK_RE = /(?: {2,}|\\)\n/g

/**
 * 文本片段按硬换行拆开。行内标记(粗体等)里递归解析的内容也走这里,
 * 所以换行在强调里同样成行 —— 和 GFM 的口径一致。
 */
function pushInlineText(out: InlineExt[], text: string): void {
  if (text === '') return
  if (!text.includes('\n')) {
    out.push(decodeEntities(text))
    return
  }
  let last = 0
  for (const m of text.matchAll(HARD_BREAK_RE)) {
    const at = m.index ?? 0
    if (at > last) out.push(decodeEntities(text.slice(last, at)))
    out.push({ br: true })
    last = at + m[0].length
  }
  if (last < text.length) out.push(decodeEntities(text.slice(last)))
}

/** `src.slice(0, at)` 里有几个换行 —— 用来把行内节点的字符偏移换算成行号 */
function newlinesBefore(src: string, at: number): number {
  let n = 0
  const end = Math.min(at, src.length)
  for (let i = 0; i < end; i++) if (src.charCodeAt(i) === 10) n++
  return n
}

/**
 * 行内解析。
 *
 * `lineBase` 是这个字符串**第一行**在原文档里的行号 —— 图片要带上自己的行号,
 * 预览里拖拽改尺寸时才能精确定位到源文里的那一张(同一地址出现多次时不至于改错)。
 * 嵌套(粗体里的图片)会把行号往下推:内容起点之前有几个换行就算几行。
 */
function parseInlineExt(src: string, depth = 0, lineBase = 0): InlineExt[] {
  if (depth > MAX_INLINE_DEPTH) return [src]
  const out: InlineExt[] = []
  let last = 0
  /** 病态输入保护:单串里最多识别这么多 wikilink,超出按字面量 */
  let wikiCount = 0
  /** 某个分组的内容起点相对本串的行号偏移 */
  const innerBase = (m: RegExpExecArray, skip: number): number => lineBase + newlinesBefore(src, m.index + skip)
  for (const m of src.matchAll(INLINE_EXT_RE)) {
    if (m.index === undefined) continue
    if (m.index > last) pushInlineText(out, src.slice(last, m.index))
    const g = m.groups ?? {}
    if (g.esc !== undefined) pushInlineText(out, g.escChar ?? '')
    else if (g.dmath !== undefined) out.push({ math: (g.dmathTex ?? '').replace(/\\(.)/g, '$1'), display: true })
    else if (g.math !== undefined) out.push({ math: (g.mathTex ?? '').replace(/\\(.)/g, '$1'), display: false })
    else if (g.bi !== undefined) out.push({ boldItalic: parseInlineExt(g.biText ?? '', depth + 1, innerBase(m, 3)) })
    else if (g.b !== undefined) out.push({ bold: parseInlineExt(g.bText ?? '', depth + 1, innerBase(m, 2)) })
    else if (g.i !== undefined) out.push({ italic: parseInlineExt(g.iText ?? '', depth + 1, innerBase(m, 1)) })
    else if (g.bi2 !== undefined) out.push({ boldItalic: parseInlineExt(g.bi2Text ?? '', depth + 1, innerBase(m, 3)) })
    else if (g.b2 !== undefined) out.push({ bold: parseInlineExt(g.b2Text ?? '', depth + 1, innerBase(m, 2)) })
    else if (g.i2 !== undefined) out.push({ italic: parseInlineExt(g.i2Text ?? '', depth + 1, innerBase(m, 1)) })
    else if (g.s !== undefined) out.push({ strike: parseInlineExt(g.sText ?? '', depth + 1, innerBase(m, 2)) })
    else if (g.sub !== undefined) out.push({ sub: parseInlineExt(g.subText ?? '', depth + 1, innerBase(m, 1)) })
    else if (g.sup !== undefined) out.push({ sup: parseInlineExt(g.supText ?? '', depth + 1, innerBase(m, 1)) })
    else if (g.hl !== undefined) out.push({ highlight: parseInlineExt(g.hlText ?? '', depth + 1, innerBase(m, 2)) })
    else if (g.c !== undefined) out.push({ code: g.cText ?? '' })
    else if (g.wiki !== undefined) {
      const link = parseWikilink(g.wikiBody ?? '', g.wiki.startsWith('!'))
      if (link === null || wikiCount >= 256) pushInlineText(out, m[0])
      else {
        wikiCount++
        out.push({ wiki: link, line: lineBase + newlinesBefore(src, m.index) })
      }
    }
    else if (g.img !== undefined)
      out.push({ alt: g.imgAlt ?? '', url: (g.imgUrl ?? '').trim(), line: lineBase + newlinesBefore(src, m.index) })
    else if (g.l !== undefined) out.push({ linkText: g.lText ?? '', url: (g.lUrl ?? '').trim() })
    else if (g.auto !== undefined) out.push({ linkText: g.autoUrl ?? '', url: g.autoUrl ?? '' })
    else pushInlineText(out, m[0])
    last = m.index + m[0].length
  }
  if (last < src.length) pushInlineText(out, src.slice(last))
  return out
}

/**
 * `![](…)` 的地址后缀决定它到底是什么。
 *
 * 为什么不给视频/音频另发明一套语法:Obsidian、Typora 都是这么写的,
 * 用户从别处搬过来的笔记直接就能用。图片是默认,其余按后缀分流。
 *
 * 类型表本身在 `@shared/notes`(协议白名单与渲染分流**必须是同一张表**,
 * 否则会出现「协议放行了但渲染层当成图片」这种打不开的黑框)。
 */
function mediaKindOf(url: string): 'video' | 'audio' | 'pdf' | null {
  const kind = noteAssetKindOfUrl(url)
  return kind === 'video' || kind === 'audio' || kind === 'pdf' ? kind : null
}

/** 降级形态:一个可点的标签。外链给「在浏览器打开」,本地路径不给 */
function imgChip(url: string, alt: string, key: string | undefined, withTitle: boolean): ReactNode {
  const external = /^https?:\/\//i.test(url)
  const label = alt.trim() !== '' ? alt : url
  const inner = (
    <>
      <i className="fa-regular fa-image" />
      <span className="md-img-chip-alt">{label}</span>
      {external && <i className="fa-solid fa-arrow-up-right-from-square md-link-icon" />}
    </>
  )
  return external ? (
    <a
      className="md-img-chip md-link"
      key={key}
      href={url}
      title={withTitle ? url : undefined}
      onClick={(e) => {
        e.preventDefault()
        openExternal(url)
      }}
    >
      {inner}
    </a>
  ) : (
    <span className="md-img-chip" key={key}>
      {inner}
    </span>
  )
}

/**
 * 图片元素。
 *
 * 两个细节值得说明:
 *   · `referrerPolicy="no-referrer"` —— 远程图会真的发请求(放不放行由调用方决定),
 *     但至少不把「你从哪篇笔记点过来的」一起送出去。
 *   · **加载失败时降级成 chip**。盗链防护(B 站、知乎、微博的图床都拦)与 404 都很常见,
 *     留一个浏览器默认的碎图标,不如留一个点开就能看的标签。
 */
function MdImage({ src, alt, url, style }: { src: string; alt: string; url: string; style?: CSSProperties }): ReactNode {
  const [broken, setBroken] = useState(false)
  if (broken) return imgChip(url, alt, undefined, true)
  return (
    <img
      className="md-img"
      src={src}
      alt={alt}
      style={style}
      // ⚠ 这里**不能**加 loading="lazy":在本应用里它会让图片永远不加载
      //   (懒加载的交叉观察对「尚未加载、因而高度为 0」的图片不触发,
      //   于是高度保持 0 —— 自己把自己锁死)。实测连直接挂在 document.body 上的
      //   懒加载图都不加载,loading="auto" 就正常。详见 CLAUDE.md。
      referrerPolicy="no-referrer"
      onError={() => setBroken(true)}
    />
  )
}

/** 拖拽手柄拖出来的尺寸。`null` = 没在拖,用源文里写着的那个 */
interface DragState {
  width: number | null
  height: number | null
}

/**
 * 可选中、可拖拽缩放的媒体盒子。
 *
 * 交互分两步:先点一下选中(出描边与角柄),再拖角柄改尺寸;松手才写回源文。
 * 不做「悬停即出角柄」—— 预览是给人读的,鼠标扫过去就冒出一堆控件很吵。
 *
 * 拖拽中只改本地尺寸(实时预览),**不动源文**:每一帧都去改文档会把撤销栈冲垮,
 * 也会让自动保存疯狂触发。松手时一次写入。
 *
 * `onResize` 只收尺寸、不收目标 —— 目标(哪张图 / 哪段围栏)由调用方闭包带上,
 * 因为图片与网页嵌入的「写回」走的是两条完全不同的路(行内语法 vs 围栏配置)。
 */
function MediaBox({
  kind,
  size,
  onResize,
  frag,
  children
}: {
  kind: 'image' | 'video' | 'audio' | 'pdf' | 'embed'
  size: MediaSize
  onResize?: (size: MediaSize) => void
  /** 静态容器里的模块坐标（见 live-fragment.ts）；顶层模块不传 */
  frag?: string
  children: (style: CSSProperties | undefined) => ReactNode
}): ReactNode {
  const [drag, setDrag] = useState<DragState | null>(null)
  const boxRef = useRef<HTMLSpanElement | null>(null)
  /**
   * 拖拽期间挂在 window 上的监听器的拆除函数。
   *
   * ⚠ 必须在卸载时拆掉。不拆的话:一次没正常结束的拖拽(指针在窗口外松开、
   * 或者拖到一半切走笔记导致这个盒子被卸载)会把监听留在 window 上,
   * 之后**任意一次** pointermove + pointerup 都会触发 onUp,
   * 把当时量到的尺寸写进**当前打开的那篇笔记**里 —— 一篇没碰过的笔记凭空多出尺寸。
   */
  const dragCleanup = useRef<(() => void) | null>(null)
  /**
   * 拖拽中的尺寸,放在 ref 里与 state 并行。
   *
   * ⚠ 不能只在 onUp 里用 `setDrag((d) => { …onResize… })` 取那个值 ——
   * **updater 必须是纯函数**:React(StrictMode 下尤其)会重复调用它,
   * 副作用跟着执行两次,于是一次拖拽提交两遍(实测写回了**两行** `width:`)。
   */
  const dragValue = useRef<DragState | null>(null)
  const effective = drag ?? size
  const resizable = onResize !== undefined
  /**
   * **五种媒体统一用悬停**,没有「点一下选中」这个状态了。
   *
   * 为什么去掉:一是两套交互不一致(图片要点、PDF 要悬停);二是「点一下」本来就
   * 对 iframe 类无效(点击落进 iframe 自己的文档,传不到盒子上),对音频也不可靠
   * (点击落在原生播放器控件上)—— 于是那两个的角柄从来没露过面。
   *
   * 悬停之所以能成立:角柄虽然画在盒子边框之外,但它仍是盒子的**后代**,
   * 指针移到它上面时盒子依然算 `:hover` —— 不会「一离开就消失、抓不到」。
   */
  const resizableKind = resizable

  useEffect(
    () => () => {
      dragCleanup.current?.()
      dragCleanup.current = null
    },
    []
  )

  const startDrag = (e: React.PointerEvent): void => {
    e.preventDefault()
    e.stopPropagation()
    const box = boxRef.current?.getBoundingClientRect()
    if (box === undefined) return
    const startX = e.clientX
    const startY = e.clientY
    const startW = box.width
    const startH = box.height

    const onMove = (ev: PointerEvent): void => {
      const dx = ev.clientX - startX
      const dy = ev.clientY - startY
      // 死区:斜着拖的时候手总会带出几像素的横向位移,不设死区会把宽度也改成
      // 一个用户没想要的数(还会让「只想改高」变成两个轴都写进源文)
      const moved = (d: number): boolean => Math.abs(d) > 3

      let next: DragState
      if (kind === 'pdf' || kind === 'embed') {
        // PDF 与网页嵌入:**两个轴都能拖**。它们是「盒子」,没有固有宽高比,
        // 想多宽多高都是用户的事。某一轴没动就保持源文里的原值(没写就还是没写),
        // 于是竖着拖只改高、横着拖只改宽、斜着拖两个一起改。
        next = {
          width: moved(dx) ? clampMediaSize(startW + dx) : size.width,
          height: moved(dy) ? clampMediaSize(startH + dy) : size.height
        }
      } else {
        // 图片/视频/音频有固有宽高比:只拖宽度,高度按比例跟
        const w = clampMediaSize(startW + dx)
        // 源文里本来就写死了高,就一起等比缩放,免得拖完变形成另一个样子
        const keepH = size.height !== null && startW > 0 ? clampMediaSize((startH * w) / startW) : null
        next = { width: w, height: keepH }
      }
      dragValue.current = next
      setDrag(next)
    }

    const cleanup = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      dragCleanup.current = null
    }
    const onUp = (): void => {
      cleanup()
      const d = dragValue.current
      dragValue.current = null
      setDrag(null)
      // 尺寸没变就不回写:点一下角柄(按下即松开)不该往正文里塞一个 `|435`
      if (d !== null && (d.width !== size.width || d.height !== size.height)) onResize?.(d)
    }

    dragCleanup.current = cleanup
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  return (
    <span
      // `sized` = 用户显式定过宽 → 盒子也跟着解除 max-width,否则盒子仍被栏宽卡住,
      // 角柄会停在栏宽处而不是图片的右下角
      className={
        'md-media-box' +
        (resizableKind ? ' resizable' : '') +
        (drag !== null ? ' dragging' : '') +
        (effective.width !== null ? ' sized' : '')
      }
      ref={boxRef}
      data-kind={kind}
      data-live-frag={frag}
    >
      {children(mediaStyle(effective))}
      {resizableKind && (
        <span className="md-resize-handle" role="slider" aria-label="调整大小" onPointerDown={startDrag} />
      )}
    </span>
  )
}

/**
 * 图片与媒体:**只有 resolveImage 给出地址才渲染**,否则降级成 chip。
 *
 * 「给不给地址」是调用方的策略,这份文件不预设:笔记预览放行 http(s)(远程图片直接显示,
 * 见 lib/note-asset.ts),而帮助页 / AI 消息不传 resolveImage,于是一律降级 ——
 * 同一份渲染器,两种策略。
 */
function renderImageExt(p: { alt: string; url: string; line: number }, key: string, ctx: ExtCtx): ReactNode {
  const resolved = ctx.resolveImage ? ctx.resolveImage(p.url) : null
  if (resolved === null) return imgChip(p.url, p.alt, key, false)

  // `![封面|300](a.png)` —— 尺寸写在 alt 里(Obsidian 的写法)
  const parsed = splitMediaSize(p.alt)
  const size: MediaSize = { width: parsed.width, height: parsed.height }
  const target: MediaTarget = { line: p.line, src: p.url }
  const media = mediaKindOf(p.url)
  // 静态容器（表格格子 / 对齐块）里的图没有 PM 节点，用坐标让它可选中 / 删除。
  const frag = mediaFragment(ctx.fragmentScope, media === null ? 'image' : 'media', p.line, p.url)
  // 目标由这里闭包带上 —— MediaBox 只负责量尺寸,「写回哪一张」是调用方的事
  const resize =
    ctx.onResizeMedia === undefined ? undefined : (s: MediaSize): void => ctx.onResizeMedia?.(target, s)

  // mediaKindOf 只认视频/音频/PDF;返回 null 就是图片(或后缀不认识,一律按图片处理)
  if (media === null) {
    return (
      <MediaBox kind="image" size={size} onResize={resize} frag={frag} key={key}>
        {(style) => <MdImage src={resolved} alt={parsed.alt} url={p.url} style={style} />}
      </MediaBox>
    )
  }

  if (media === 'video') {
    return (
      <MediaBox kind="video" size={size} onResize={resize} frag={frag} key={key}>
        {(style) => (
          <video className="md-media" src={resolved} style={style} controls preload="metadata" playsInline>
            {parsed.alt}
          </video>
        )}
      </MediaBox>
    )
  }

  if (media === 'audio') {
    return (
      <MediaBox kind="audio" size={size} onResize={resize} frag={frag} key={key}>
        {(style) => (
          <audio className="md-media md-media-audio" src={resolved} style={style} controls preload="metadata" />
        )}
      </MediaBox>
    )
  }

  // PDF 走 Chromium 自带的阅读器(需要在 webPreferences 里开 plugins)。
  // 用 iframe 而不是 embed:它同样触发阅读器,但能拿到滚动与自适应宽度。
  return (
    <MediaBox kind="pdf" size={size} onResize={resize} frag={frag} key={key}>
      {(style) => (
        <iframe
          className="md-media md-media-pdf"
          src={resolved}
          style={style}
          title={parsed.alt !== '' ? parsed.alt : p.url}
          referrerPolicy="no-referrer"
          loading="lazy"
        />
      )}
    </MediaBox>
  )
}

/** `[[笔记]]` / `[[笔记#标题]]`:解析成功才变链接;未解析的样式不同,点击由调用方决定(笔记页=新建) */
function renderWikiExt(p: { wiki: WikiLink; line: number }, key: string, ctx: ExtCtx): ReactNode {
  if (p.wiki.embed) return renderWikiEmbed(p, key, ctx)
  const resolved = ctx.resolveWiki ? ctx.resolveWiki(p.wiki.target) : null
  const label = p.wiki.alias ?? p.wiki.target
  const title =
    resolved !== null
      ? resolved.title
      : ctx.onWikiClick === undefined
        ? (ctx.wikiLabels?.missing(p.wiki.target) ?? p.wiki.target)
        : (ctx.wikiLabels?.create(p.wiki.target) ?? p.wiki.target)
  if (ctx.onWikiClick === undefined) {
    return (
      <span
        key={key}
        className={`md-wikilink inert${resolved === null ? ' unresolved' : ''}`}
        title={title}
      >
        {label}
      </span>
    )
  }
  return (
    <a
      key={key}
      className={`md-wikilink${resolved === null ? ' unresolved' : ''}`}
      href="#"
      title={title}
      onClick={(e) => {
        e.preventDefault()
        ctx.onWikiClick?.(p.wiki, resolved)
      }}
    >
      {label}
    </a>
  )
}

/**
 * `![[附件]]` 的媒体嵌入。
 *
 * 复用 `renderImageExt`,所以图片/视频/音频/PDF、坏图 chip、lightbox 全都一致;
 * 但**不给 resize 回调** —— 尺寸回写只认 `![alt|宽](地址)`,把 `![[...]]` 交给它
 * 会被改写成另一种语法。v1 只读。
 */
function renderWikiEmbed(p: { wiki: WikiLink; line: number }, key: string, ctx: ExtCtx): ReactNode {
  const target = p.wiki.target
  const kind = noteAssetKindOfUrl(target)
  if (kind !== 'image' && kind !== 'video' && kind !== 'audio' && kind !== 'pdf') {
    return (
      <span
        key={key}
        className="md-wikilink-embed-unsupported"
        title={ctx.wikiLabels?.unsupportedEmbed(target) ?? target}
      >
        {`![[${target}]]`}
      </span>
    )
  }
  const alias = p.wiki.alias ?? ''
  const isSize = /^(?:\d+(?:x\d+)?|x\d+)$/.test(alias)
  const url = /^[a-z][a-z0-9+.-]*:/i.test(target)
    ? target
    : target.includes('/')
      ? target
      : `assets/${target}`
  return renderImageExt(
    // 尺寸写进 alt(Obsidian 的 `![[图|300]]`);没有尺寸时 alt 用别名或文件名
    { alt: isSize ? `|${alias}` : alias === '' ? target : alias, url, line: p.line },
    key,
    // wiki 嵌入的源码是 `![[…]]`，不是 `![…](…)`；按图片地址删会找不到，
    // 这一版只给普通图片 / 媒体标片段。
    { ...ctx, onResizeMedia: undefined, fragmentScope: undefined }
  )
}

function renderInlineExt(parts: InlineExt[], keyBase: string, ctx: ExtCtx): ReactNode[] {
  return parts.map((p, i) => {
    const key = `${keyBase}-${i}`
    if (typeof p === 'string') return p
    if ('br' in p) return <br key={key} />
    if ('code' in p)
      return (
        <code className="md-code-inline" key={key}>
          {p.code}
        </code>
      )
    if ('math' in p) {
      // 没有渲染器就退回字面量:帮助页 / AI 消息不该为公式拖进数学库
      const rendered = ctx.renderMath?.(p.math, p.display)
      return rendered !== undefined && rendered !== null ? (
        <span key={key}>{rendered}</span>
      ) : (
        <span className="md-math-literal" key={key}>
          {p.display ? `$$${p.math}$$` : `$${p.math}$`}
        </span>
      )
    }
    if ('bold' in p) return <strong key={key}>{renderInlineExt(p.bold, key, ctx)}</strong>
    if ('boldItalic' in p)
      return (
        <strong key={key}>
          <em>{renderInlineExt(p.boldItalic, key, ctx)}</em>
        </strong>
      )
    if ('italic' in p) return <em key={key}>{renderInlineExt(p.italic, key, ctx)}</em>
    if ('strike' in p)
      return (
        <del className="md-del" key={key}>
          {renderInlineExt(p.strike, key, ctx)}
        </del>
      )
    if ('sub' in p) return <sub key={key}>{renderInlineExt(p.sub, key, ctx)}</sub>
    if ('sup' in p) return <sup key={key}>{renderInlineExt(p.sup, key, ctx)}</sup>
    if ('highlight' in p)
      return (
        <mark className="md-hl" key={key}>
          {renderInlineExt(p.highlight, key, ctx)}
        </mark>
      )
    if ('alt' in p) return renderImageExt(p, key, ctx)
    if ('wiki' in p) return renderWikiExt(p, key, ctx)
    if (ctx.anchors && p.url.startsWith('#')) {
      return (
        <a
          key={key}
          className="md-link md-anchor"
          href={p.url}
          onClick={(e) => {
            e.preventDefault()
            // ⚠️ 必须 instant:本环境(Electron 44)程序化平滑滚动不工作(同 HelpModal)
            document
              .getElementById(p.url.slice(1))
              ?.scrollIntoView({ behavior: 'instant', block: 'start' })
          }}
        >
          {p.linkText}
        </a>
      )
    }
    return (
      <a
        key={key}
        className="md-link"
        href={p.url}
        onClick={(e) => {
          e.preventDefault()
          openExternal(p.url)
        }}
      >
        {p.linkText}
        <i className="fa-solid fa-arrow-up-right-from-square md-link-icon" />
      </a>
    )
  })
}

/**
 * 按预览的同一套行内语法，把这一块直接画进编辑面。
 * 不用 React：编辑面在一次提交里，再开一个根画不进去，击键也会和 React 抢节点。
 */
export function fillLiveElement(el: HTMLElement, src: string): void {
  const doc = el.ownerDocument
  const frag = doc.createDocumentFragment()
  appendLiveParts(frag, parseInlineExt(src), doc)
  // 空段落没有可放光标的字。留一个零宽，写回时再去掉。
  if (frag.childNodes.length === 0) frag.append(doc.createTextNode('​'))
  el.replaceChildren(frag)
}

function appendLiveParts(parent: ParentNode, parts: InlineExt[], doc: Document): void {
  for (const part of parts) {
    if (typeof part === 'string') {
      appendLiveText(parent, part, doc)
      continue
    }
    if ('br' in part) {
      parent.append(doc.createElement('br'))
      continue
    }
    if ('code' in part) {
      const code = doc.createElement('code')
      code.className = 'md-code-inline'
      code.textContent = part.code
      parent.append(code)
      continue
    }
    if ('bold' in part) {
      const strong = doc.createElement('strong')
      appendLiveParts(strong, part.bold, doc)
      parent.append(strong)
      continue
    }
    if ('boldItalic' in part) {
      const strong = doc.createElement('strong')
      const em = doc.createElement('em')
      appendLiveParts(em, part.boldItalic, doc)
      strong.append(em)
      parent.append(strong)
      continue
    }
    if ('italic' in part) {
      const em = doc.createElement('em')
      appendLiveParts(em, part.italic, doc)
      parent.append(em)
      continue
    }
    if ('strike' in part) {
      const del = doc.createElement('del')
      del.className = 'md-del'
      appendLiveParts(del, part.strike, doc)
      parent.append(del)
      continue
    }
    if ('sub' in part) {
      const sub = doc.createElement('sub')
      appendLiveParts(sub, part.sub, doc)
      parent.append(sub)
      continue
    }
    if ('sup' in part) {
      const sup = doc.createElement('sup')
      appendLiveParts(sup, part.sup, doc)
      parent.append(sup)
      continue
    }
    if ('highlight' in part) {
      // 用 span 而不是 mark。编辑面里点一下，浏览器会把 <mark> 当成选区。
      const mark = doc.createElement('span')
      mark.className = 'md-hl'
      appendLiveParts(mark, part.highlight, doc)
      parent.append(mark)
      continue
    }
    if ('linkText' in part) {
      const link = doc.createElement('a')
      link.className = 'md-link'
      link.href = part.url
      link.textContent = part.linkText
      parent.append(link)
      continue
    }
    if ('math' in part) appendLiveText(parent, part.display ? `$$${part.math}$$` : `$${part.math}$`, doc)
  }
}

function appendLiveText(parent: ParentNode, text: string, doc: Document): void {
  const lines = text.split('\n')
  lines.forEach((line, index) => {
    if (index > 0) parent.append(doc.createElement('br'))
    if (line !== '') parent.append(doc.createTextNode(line))
  })
}

/**
 * 围栏信息串:`js` / `js title="a"` / `c++` / `objective-c` / `{.js}` / `embed https://…`。
 *
 * 第 2 组收**整行剩余部分**而不是第一个词 —— `embed` 这类围栏要把地址原样拿到手,
 * 只收第一个词会把地址丢掉。语言名由 fenceLang() 从这里面取第一个词。
 */
const FENCE_EXT_RE = /^\s*(`{3,}|~{3,})(.*)$/
const HEAD_EXT_RE = /^(#{1,10})\s+(.*)$/

/**
 * 与渲染器完全同一口径的标题识别。
 *
 * 块模型(markdown-blocks)的标题正则更宽松(允许前导空格、裸 `#`),
 * 预览大纲必须只收录**真的会被画成 `.md-h`** 的行,所以统一走这里。
 */
export function parseHeadingLine(line: string): { level: number; title: string } | null {
  const match = HEAD_EXT_RE.exec(line)
  return match === null ? null : { level: match[1].length, title: match[2] }
}
const HR_EXT_RE = /^\s*(-{3,}|\*{3,}|_{3,})\s*$/
// 与块模型对齐:引用最多 3 个前导空格(4 个空格是代码块)。
const QUOTE_EXT_RE = /^ {0,3}>\s?/
/**
 * 段落对齐的包裹行。**这是全项目第二处、也是最后一处「认一小段 HTML」**
 * (第一处是表格单元格里的 `<br>`)—— 同样是字面量匹配 + 产 React 节点,
 * 块里的其它标签照样按纯文本转义。
 *
 * 为什么只能走 HTML:Markdown 没有段落对齐的标准语法。而 align 属性是
 * **实践中可移植**的那一个 —— GitHub 认、Obsidian 也认。
 * 识别规则在 `lib/note-align.ts`:标签名不写死(div / p / span …都行),
 * 闭合行按开标签名配对。这里只负责把包裹块渲染出来。
 */
/**
 * 折叠块。Markdown 标准里**没有**折叠语法,通行的是 HTML 的 details/summary ——
 * GitHub 认、Obsidian 也认。这是全项目第三处「认一小段 HTML」,
 * 同样是字面量匹配 + 产 React 节点,块里的其它标签照样按纯文本转义。
 */
const DETAILS_OPEN_RE = /^\s*<details(\s+open)?\s*>\s*$/i
const DETAILS_ONE_LINE_RE = /^\s*<details(\s+open)?\s*>\s*<summary>([\s\S]*?)<\/summary>\s*>?\s*$/i
const SUMMARY_RE = /^\s*<summary>([\s\S]*?)<\/summary>\s*$/i
const DETAILS_CLOSE_RE = /^\s*<\/details>\s*$/i

interface ListItemExt {
  /** 该行在**原文档**里的下标 —— 任务项勾选要按它回写源文件 */
  line: number
  text: string
  /** undefined = 非任务项 */
  task: boolean | undefined
  /** 源码里的序号。有序列表用它做 `<li value>`,避免浏览器从 1 / a 重数。 */
  value: number | null
  /** 无序项的源码符号。标记样式按它逐项渲染;有序项为 null。 */
  bullet: '-' | '+' | '*' | null
  /**
   * 同一父项下的多段子列表,按文档顺序排列。
   * 缩进 4 空格的一段和 2 空格的一段、`ul` 一段和 `ol` 一段,都挂在这里、彼此同级。
   */
  children: ListNodeExt[]
}
interface ListNodeExt {
  ordered: boolean
  /** 1 / a / i。无序为 null。按写进文件的标记,不按缩进档位强改旧笔记。 */
  type: '1' | 'a' | 'i' | null
  items: ListItemExt[]
}

const ORDERED_TYPE: Record<OrderedStyle, '1' | 'a' | 'i'> = { 0: '1', 1: 'a', 2: 'i' }

/**
 * 无序源码符号 → 预览标记:与编辑器 Tab 换符号的顺序 (`-` → `*` → `+`) 同源。
 * 符号只决定这一项的标记样式,不改变层级;同一缩进下混用符号仍是一个列表。
 */
const BULLET_STYLE: Record<'-' | '+' | '*', 'disc' | 'circle' | 'square'> = {
  '-': 'disc',
  '*': 'circle',
  '+': 'square'
}

/** 预览认的列表行:顶格 a. / i. 不是列表;i. 落在罗马档时序号按罗马读,不按字母第 9 项。 */
function previewListLine(lines: string[], index: number): ReturnType<typeof listSyntaxAt> {
  const syntax = listSyntaxAt(lines, index)
  if (syntax === null || syntax.quote !== '') return null
  return syntax
}

/**
 * `baseLine` 把子数组里的下标换算回原文档的行号(提示块正文会用到)。
 * 宽松语法(`-[]` / `- []` / `- [x]文字`)由 `md-list-syntax` 统一识别,这里只做分组。
 * 同一缩进上 `1.` 和 `a.` 拆成两个列表;无序符号(`-` / `+` / `*`)不参与分组,
 * 只决定该项的标记样式。
 *
 * 空行:单个空行透明(松散列表);**连续 2 个空行是组边界**,结束当前列表和
 * 所有未闭合层级,空行原样留给 `renderBlocks`(不能吞掉)。与块模型
 * `itemRegionEnd` / `parseItemRun`、编辑上下文 `orderedContextOf` 同一口径。
 *
 * 分组规则:
 * - **合并**:缩进完全相等、同为有序 / 无序、有序档位相同,且中间最多一个空行。
 *   无序符号 `-` / `+` / `*` 不同也合并(样式逐项走,BULLET_STYLE)。
 * - **拆开**:中间隔着非列表块(段落 / 标题 / 分隔线 / 围栏 / 表格 / 引用)、
 *   ul ↔ ol 互换、有序档位变化(1. ↔ a. ↔ i.)、连续 2 个空行。
 * - **层级**:只看「比最近的父项更深」。缩进更深的下一项开一段 child run;
 *   child run 结束后如果下一行仍比本项深,再开下一段 —— 所以 4 空格子项后面
 *   跟 2 空格子项时,两段都挂在同一个父项下,视觉同级;反向缩进不会掉到顶层。
 *   一段 run 内部仍要求缩进**字符数完全相等**(同级兄弟的判据)。
 */
function parseListExt(lines: string[], start: number, baseLine = 0): { list: ListNodeExt; next: number } {
  const first = previewListLine(lines, start)!
  const indent = first.indent.length
  const ordered = first.ordered
  const type = first.style === null ? null : ORDERED_TYPE[first.style]
  /** 同层判据与旧循环头完全一致:无引用、缩进严格相等、同有序/无序、同有序档位。 */
  const sameLevel = (m: ReturnType<typeof previewListLine>): boolean =>
    m !== null &&
    m.quote === '' &&
    m.indent.length === indent &&
    m.ordered === ordered &&
    (m.style === null ? null : ORDERED_TYPE[m.style]) === type
  const items: ListItemExt[] = []
  let i = start

  while (i < lines.length) {
    const m = previewListLine(lines, i)
    // 引用行整体由 renderBlocks 的引用分支处理,不能在这里当列表项
    if (m === null || !sameLevel(m)) break
    const line = baseLine + i
    const task: boolean | undefined = m.task ? m.checked : undefined
    const bullet = m.ordered ? null : (m.marker as '-' | '+' | '*')
    i++
    // 列表项的续行:不带标记、也不是块的开头。CommonMark 允许它不缩进(惰性续行),
    // 缩进到内容列的按内容列剥掉。空行处停下 —— 空行后面是第二段还是子块,
    // 这一层只画行内文字,不在这里猜。
    const contentCol = m.indent.length + m.marker.length + 1
    const continuations: string[] = []
    while (i < lines.length) {
      const row = lines[i]
      if (row.trim() === '') break
      if (previewListLine(lines, i) !== null) break
      if (isBlockStartExt(row, lines[i + 1])) break
      let cut = 0
      while (cut < contentCol && cut < row.length && row[cut] === ' ') cut++
      continuations.push(row.slice(cut))
      i++
    }
    // 子列表可以有多段:每段自己决定缩进和种类。child run 结束后,
    // 只要下一非空行仍比本项深,就再开一段 —— 4 空格与 2 空格子项因此同级。
    // 连续 2 个空行 → null,整条递归栈逐层结束(组边界)。
    const children: ListNodeExt[] = []
    for (;;) {
      const childAt = skipTransparentBlankLines(lines, i)
      if (childAt === null || childAt >= lines.length) break
      const n = previewListLine(lines, childAt)
      if (n === null || n.quote !== '' || n.indent.length <= indent) break
      const sub = parseListExt(lines, childAt, baseLine)
      children.push(sub.list)
      i = sub.next
    }
    items.push({
      line,
      text: [m.content, ...continuations].join('\n'),
      task,
      value: m.number,
      bullet,
      children
    })
    // 同层续接:只有下一条非空行仍是本层兄弟时才跨过空行;
    // 否则 i 停在第一个尾随空行上,由 renderBlocks 处理后面的块。
    const siblingAt = skipTransparentBlankLines(lines, i)
    if (siblingAt !== null && siblingAt < lines.length && sameLevel(previewListLine(lines, siblingAt))) {
      i = siblingAt
      continue
    }
    break
  }
  return { list: { ordered, type, items }, next: i }
}

function renderItemText(it: ListItemExt, keyBase: string, ctx: ExtCtx): ReactNode {
  const start = srcLine(ctx, it.line)
  const rows = it.text.split('\n')
  if (rows.length === 1) return renderInlineExt(parseInlineExt(it.text, 0, start), keyBase, ctx)
  // 续行是同一段里的软换行。实时档把软换行画成 <br>(硬换行是 break 节点),
  // 这里也按行拆开,行与行之间插 <br>,两边的行数与高度才对得上。
  return rows.map((row, index) => (
    <Fragment key={index}>
      {index > 0 && <br />}
      {renderInlineExt(parseInlineExt(row, 0, start + index), `${keyBase}-r${index}`, ctx)}
    </Fragment>
  ))
}

function renderListExt(node: ListNodeExt, keyBase: string, ctx: ExtCtx): ReactNode {
  const Tag = node.ordered ? 'ol' : 'ul'
  return (
    <Tag className="md-list" key={keyBase} type={node.type ?? undefined}>
      {node.items.map((it, n) => {
        const slot = liveSlot(ctx, it.line)
        const text = slot ?? renderItemText(it, `${keyBase}-i${n}`, ctx)
        const itemClass = [it.task !== undefined ? 'md-task' : '', slot !== null ? 'md-live-host' : '']
          .filter((name) => name !== '')
          .join(' ')
        return (
        <li
          key={it.line}
          className={itemClass === '' ? undefined : itemClass}
          data-line={anchor(ctx, it.line)}
          data-live-root={liveRoot(ctx)}
          ref={slot !== null ? bindLiveFocusHost : undefined}
          value={node.ordered && it.value !== null ? it.value : undefined}
          // 任务项的 list-style:none 在 CSS 里,内联样式会盖掉它,所以任务项不写。
          style={
            it.task === undefined && !node.ordered && it.bullet !== null
              ? { listStyleType: BULLET_STYLE[it.bullet] }
              : undefined
          }
        >
          {it.task !== undefined && (
            <input
              type="checkbox"
              className="md-task-box"
              checked={it.task}
              disabled={ctx.onToggleTask === undefined}
              readOnly={ctx.onToggleTask === undefined}
              onChange={
                ctx.onToggleTask ? () => ctx.onToggleTask!(srcLine(ctx, it.line), !it.task) : undefined
              }
            />
          )}
          {/*
           * 任务项整行是 flex(复选框 + 内容)。子列表必须放进内容块里,
           * 否则它会成为 flex 的兄弟项、被排到文字右边去 —— 看起来像横排多列。
           */}
          {it.task !== undefined ? (
            <div className="md-task-body">
              {text}
              {it.children.map((child, ci) =>
                renderListExt(child, `${keyBase}-c${n}-${ci}`, ctx)
              )}
            </div>
          ) : (
            <>
              {text}
              {it.children.map((child, ci) =>
                renderListExt(child, `${keyBase}-c${n}-${ci}`, ctx)
              )}
            </>
          )}
        </li>
        )
      })}
    </Tag>
  )
}

/**
 * 围栏代码块。
 *
 * 高亮是**回调**:这份文件因此仍然不依赖任何语法包(它被帮助页与 AI 消息共用,
 * 不该为了笔记的代码块把几十个语法一起拖进来)。调用方不给就退化成纯文本。
 *
 * 语言角标回答「这段到底是什么」,复制按钮回答「我要拿走它」——
 * 少了角标,一段没高亮的配置和普通文本长得一样;少了复制,读的人只能手工划选。
 */
function renderFenceExt(
  code: string,
  lang: string,
  key: string,
  startLine: number,
  ctx: ExtCtx,
  /** 实时档正在编围栏正文时，编辑面替换高亮过的源码。围栏起止行不在这里 */
  slot: ReactNode | null = null,
  /** 正文第一行。点在高亮过的代码上时，按这一行进编辑，不按围栏记号那一行 */
  bodyLine = startLine,
  /** 静态容器里的模块坐标 */
  frag?: string
): ReactNode {
  const editing = slot !== null
  return (
    <div className="md-code-block" key={key} data-line={anchor(ctx, startLine)} data-live-frag={frag}>
      {(lang !== '' || ctx.copyCodeLabel !== undefined) && (
        <div className="md-code-bar">
          {lang !== '' && <span className="md-code-lang">{lang}</span>}
          {ctx.copyCodeLabel !== undefined && (
            <CopyCodeButton
              code={code}
              label={ctx.copyCodeLabel}
              doneLabel={ctx.copyCodeDoneLabel ?? 'Copied'}
            />
          )}
        </div>
      )}
      <pre
        className={editing ? 'md-code md-live-host' : 'md-code'}
        data-line={anchor(ctx, bodyLine)}
        data-live-root={editing ? liveRoot(ctx) : undefined}
        ref={editing ? bindLiveFocusHost : undefined}
      >
        {editing ? (
          slot
        ) : (
          <code>{ctx.highlight ? ctx.highlight(code, lang, key) : code}</code>
        )}
      </pre>
    </div>
  )
}

/**
 * 复制按钮:复制**原始代码**,不带任何高亮标记 —— 拿出去要能直接粘进终端。
 *
 * 成功后只换图标和颜色,不写字。文案留在 title / aria-label 上,屏幕上看不到。
 */
function CopyCodeButton({
  code,
  label,
  doneLabel
}: {
  code: string
  label: string
  doneLabel: string
}): ReactNode {
  const [done, setDone] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // 组件卸载时把定时器清掉,否则会对着已卸载的组件 setState
  useEffect(() => () => {
    if (timer.current !== null) clearTimeout(timer.current)
  }, [])

  const copy = (): void => {
    void copyText(code).then((ok) => {
      if (!ok) return
      setDone(true)
      if (timer.current !== null) clearTimeout(timer.current)
      timer.current = setTimeout(() => setDone(false), 1600)
    })
  }

  const shown = done ? doneLabel : label
  return (
    <button
      type="button"
      className={'md-code-copy' + (done ? ' done' : '')}
      title={shown}
      aria-label={shown}
      aria-live="polite"
      onMouseDown={(event) => {
        // 只拦住编辑器,不要 preventDefault:部分浏览器会因此不再派发 click。
        event.stopPropagation()
      }}
      onClick={(event) => {
        event.preventDefault()
        event.stopPropagation()
        copy()
      }}
    >
      <i className={done ? 'fa-solid fa-check' : 'fa-regular fa-copy'} aria-hidden="true" />
    </button>
  )
}

interface TableGuides {
  cols: number[]
  rows: number[]
  w: number
  h: number
  nested: { left: number; right: number; top: number; bottom: number }[]
}

/** 当前选中的是正文行(0 起)还是列(0 起) —— 同一时刻只有一种 */
type TableSelection = { kind: 'row'; index: number } | { kind: 'col'; index: number }

/** 正在拖动的行 / 列;`before` 是松手后插入到哪一项之前 */
interface TableReorder {
  kind: 'row' | 'col'
  from: number
  before: number
}

/**
 * 编辑框贴着格子。宽度是 CSS 的 100%(列宽已经定了),高度取两样里较大的:
 * 按这个宽度换行后的全文,以及格子当前的内容区。
 *
 * 先把高度收到 0 再读 scrollHeight,软换行才算得进去;行高写在 `<tr>` 上、是下限,
 * 输入框缩到 0 时格子不会比这个更矮,所以下限要在收起之后量。
 * 两步都在同一帧里写回,中间态不会画出来。
 */
function fitCellInput(el: HTMLTextAreaElement): void {
  const cell = el.closest('td, th')
  const style = cell === null ? null : getComputedStyle(cell)
  const padY =
    style === null
      ? 0
      : (Number.parseFloat(style.paddingTop) || 0) + (Number.parseFloat(style.paddingBottom) || 0)
  el.style.height = '0px'
  const content = el.scrollHeight
  const floor = cell === null ? 0 : Math.max(0, cell.clientHeight - padY)
  el.style.height = `${Math.max(content, Math.ceil(floor))}px`
}

/** 格子的输入框事件一律不冒泡给编辑器（ProseMirror 的 keymap 挂在 view.dom 上）。 */
function stopCellEvent(event: Event): void {
  event.stopPropagation()
}

/**
 * 预览里的表格。只读时与以前完全一样;调用方给了 `onEditTable` 才多出编辑能力。
 *
 * **双击进编辑**而不是 contentEditable:后者要让 React 与浏览器共管同一棵子树,
 * 光标位置、受控更新、撤销栈全都会打架。双击把格子换成一个受控 `<input>`,
 * 编辑期间那棵子树完全由 React 说了算 —— 没有那一类问题。
 *
 * 编辑写回时**整块重排**(见 note-table-edit.ts):表格的价值一半在列对齐,
 * 而且列增删本来就要动所有行。重排只动空白,不动任何单元格内容。
 */
function TableView({
  block,
  line,
  ctx,
  k,
  styled,
  width,
  cols,
  rows,
  frag
}: {
  block: TableBlock
  line: number
  ctx: ExtCtx
  k: string
  /** 这张表上方是不是已经有样式注释(宽度/列宽/行高只能存在那儿) */
  styled: boolean
  width: number | null
  /** 每列宽度(px),null 项 = 按内容自动;整个 null = 没指定 */
  cols: (number | null)[] | null
  /** 每行的最小高度(px),下标对数据行(不含表头) */
  rows: (number | null)[] | null
  /** 静态容器里的模块坐标 */
  frag?: string
}): ReactNode {
  /**
   * 能拖尺寸 —— 样式注释的回写是**带前缀**的,引用 / 提示块里也安全。
   */
  const canResize = ctx.onEditTable !== undefined && ctx.body !== undefined && line >= 0
  /**
   * 还能改内容(双击格子、加行加列、删行删列)。
   *
   * 和 canResize 现在是**同一个条件** —— 引用 / 提示块里的表格和正文里的行为完全一致:
   * 那条「按行整段重排」的路也认前缀了(见 note-table-edit 的 at / splice)。
   */
  const editable = canResize
  const labels = ctx.tableLabels

  /**
   * 实时档单击格子直接进编辑（双击仍保留；预览 / 分栏档只走双击）。
   *
   * 单击整表的模块选择由 live-module-select 让路给这里：只有点到表格边框 /
   * 外侧留白（没有 td/th）时才选中整表（见那个文件的 editableCellAt）。
   */
  const clickEdit = editable && ctx.singleClickTableEdit === true
  /** 按下点 + 所在格；点击时位移超过 4px 或换了格子就不算「单击」 */
  const cellDownRef = useRef<{ x: number; y: number; cell: string } | null>(null)
  /**
   * 双击进编辑的第二下 mousedown 落在新建的 textarea 上：浏览器默认会选中一个词，
   * 接着打字就把原字替换了。这段窗口内 preventDefault 掉。
   */
  const suppressMousedownUntil = useRef(0)
  const openCellEditor = (
    row: number,
    col: number,
    raw: string,
    lockW: number | null,
    caret: { x: number; y: number } | null = null
  ): void => {
    suppressMousedownUntil.current = performance.now() + 350
    setEditing({ r: row, c: col, draft: cellToEditText(raw), w: lockW, caret })
  }

  /**
   * 正在编辑的格子 + 它的草稿。
   *
   * ⚠ 双击的落点必须是**整个格子(td/th)**,不能是里面那层文字 span ——
   * 空单元格的 span 宽度是 0,鼠标没有落点,于是「新增一行之后改不了」。
   * 状态放在这里而不是每个格子组件里,也是为了这个:谁在被编辑由格子说了算。
   */
  const [editing, setEditing] = useState<{
    r: number
    c: number
    draft: string
    /** 进编辑前的格子宽度（border-box，px）。auto 布局的列宽会被输入框固有宽度重新分配，锁住它才不会点一下就把列撑宽；固定列宽表为 null。 */
    w: number | null
    /** 点击时的视口坐标：打开出来后把光标放到这个点下的字旁边；null 表示没有落点（退回末尾） */
    caret: { x: number; y: number } | null
  } | null>(null)
  /** 拖拽中的宽度(ref 与 state 并行:updater 必须是纯函数,不能在里面写回) */
  const [dragW, setDragW] = useState<number | null>(null)
  const dragWRef = useRef<number | null>(null)
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const tableRef = useRef<HTMLTableElement | null>(null)
  /** 拖拽中的列宽 / 行高。与 dragW 同一套:ref 存真值,state 只为重渲染 */
  const [dragCols, setDragCols] = useState<(number | null)[] | null>(null)
  const dragColsRef = useRef<(number | null)[] | null>(null)
  const [dragRows, setDragRows] = useState<(number | null)[] | null>(null)
  const dragRowsRef = useRef<(number | null)[] | null>(null)
  /** 拖拽改尺寸时量出来的边界 —— 指针事件里也读得到最新值 */
  const guidesRef = useRef<TableGuides | null>(null)
  /** 当前选中的正文行 / 列;同一时刻只有一种 */
  const [selected, setSelected] = useState<TableSelection | null>(null)
  /** 正在拖动的行 / 列(松手前的落点) */
  const [reorder, setReorder] = useState<TableReorder | null>(null)
  /** 悬停在某个行 / 列手柄上时，给整行 / 整列套一圈高亮框 */
  const [hoverFrame, setHoverFrame] = useState<TableSelection | null>(null)
  /** 手柄被按下(还没松开)。按住期间表格级外框要让位,点击 / 长按拖动都不能露出来 */
  const [handlePress, setHandlePress] = useState(false)
  /** Delete 键的监听器在 effect 里,用 ref 拿到最新一版「删除并同步尺寸」的实现 */
  const deleteRowRef = useRef<(rn: number) => void>(() => {})
  const deleteColRef = useRef<(c: number) => void>(() => {})
  /** 格子输入框；草稿变高时在 effect 里重新量，不靠 ref 回调的隐式时机 */
  const cellInputRef = useRef<HTMLTextAreaElement | null>(null)

  // 草稿每次变化都重量一次高度：格子、行、表格跟着长高 / 缩回。
  // 只改高度，不碰光标（caret 的首次定位仍由 ref 回调里的 dataset 标记负责）。
  useLayoutEffect(() => {
    const el = cellInputRef.current
    if (editing === null || el === null || !el.isConnected) return
    fitCellInput(el)
  }, [editing])

  const run = (fn: (body: string, line: number) => string | null): void => {
    if (ctx.onEditTable === undefined || ctx.body === undefined) return
    const next2 = fn(ctx.body, line)
    if (next2 !== null) ctx.onEditTable(next2)
  }

  // 指针事件的监听器里要拿到最新的 run(表格内容每次编辑都会重渲染)
  const runRef = useRef(run)
  runRef.current = run

  /** 表格在正文里的行区间 —— 所有尺寸回写都要它 */
  const range = { line, to: line + block.to - block.from }

  const colTotal = colCount(block)
  const lastCol = colTotal - 1
  /*
   * ⚠ `cols=` 的项数**必须夹到表格的真实列数**。
   * 多出来的项会让 <colgroup> 凭空造出列:表格列数 = max(colgroup, 单元格数) ——
   * 于是源文里只有 2 列的表会渲染成 4 列、宽到 1317px(栏宽才 754),右边全是空白,
   * 悬停时那个描边框也跟着变成一大条。踩过:删掉一列之后围栏里还留着旧的列宽。
   */
  const clampCols = (list: (number | null)[] | null): (number | null)[] | null =>
    list === null ? null : list.slice(0, colCount(block))
  const shownCols = clampCols(dragCols ?? cols)
  const shownRows = dragRows ?? rows
  /**
   * 点开编辑前量下这一格的 border-box 宽。
   *
   * auto 布局（没有 `cols=`）里，编辑框的固有宽度会参与列宽分配 —— 不锁的话点一下
   * 窄列就被撑宽、旁边的列跟着缩。固定列宽表由 `<colgroup>` 决定列宽，不需要锁。
   * jsdom / 隐藏时量到 0：不锁（0 会把格子压没）。
   */
  const editLockWidth = (el: Element | null): number | null => {
    if (shownCols !== null || el === null) return null
    const w = el.getBoundingClientRect().width
    return w > 0 ? Math.round(w * 100) / 100 : null
  }

  /* ── 行 / 列的选择与拖拽 ──
     选择状态只活在这一张表里;点到别处、按 Escape、或者行/列数变了就失效。 */

  // 选中后 Delete / Backspace 删除,Esc 取消。输入框、格子编辑器和源码编辑器里不抢键。
  useEffect(() => {
    if (selected === null) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        setSelected(null)
        return
      }
      if (e.key !== 'Delete' && e.key !== 'Backspace') return
      // 输入框 / 格子编辑器里不抢 Delete。源码编辑器(contenteditable)不在此列:
      // 选中行/列后按 Delete 的意图很明确,而且点到源码编辑器时选中已被清除。
      const target = e.target
      if (
        target instanceof HTMLElement &&
        target.closest('input, textarea, select') !== null
      ) {
        return
      }
      if (selected.kind === 'row') {
        e.preventDefault()
        e.stopPropagation()
        // 走与菜单相同的 deleteRowAt —— 它会同步删掉 rows= 里对应的那一项
        deleteRowRef.current(selected.index)
      } else if (colTotal > 1) {
        e.preventDefault()
        e.stopPropagation()
        deleteColRef.current(selected.index)
      }
    }
    // 捕获阶段:先把「这是表格选中」的 Delete 吃掉,不再传给源码编辑器
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [selected, colTotal])

  // 点到别处(包括别的格子)就收起选中;手柄、菜单、新增条自己不算「别处」
  useEffect(() => {
    if (selected === null) return
    const onDown = (e: PointerEvent): void => {
      const el = e.target
      if (!(el instanceof HTMLElement)) return
      if (
        el.closest(
          '.md-table-row-handle, .md-table-col-handle, .md-table-selection-menu, .md-table-add-col, .md-table-add-row'
        ) !== null
      ) {
        return
      }
      setSelected(null)
    }
    document.addEventListener('pointerdown', onDown, true)
    return () => document.removeEventListener('pointerdown', onDown, true)
  }, [selected])

  // 表格被别处改小(删行/删列)后,越界的选中自动清掉
  useEffect(() => {
    setSelected((cur) => {
      if (cur === null) return null
      if (cur.kind === 'row' && cur.index >= block.rows.length) return null
      if (cur.kind === 'col' && cur.index >= colTotal) return null
      return cur
    })
  }, [block.rows.length, colTotal])

  /** 当前表格的 rows= / cols= 值(补齐到真实行/列数);没有围栏选项时是 null */
  const rowSizeList = (): (number | null)[] | null =>
    shownRows === null
      ? null
      : Array.from({ length: block.rows.length + 1 }, (_, i) => shownRows[i] ?? null)
  const colSizeList = (): (number | null)[] | null =>
    shownCols === null ? null : Array.from({ length: colTotal }, (_, i) => shownCols[i] ?? null)

  /**
   * 结构编辑(增删行/列)之后同步 rows= / cols= —— 尺寸是按下标存的,
   * 只改内容不改尺寸列表的话,删掉中间一行会让下面的行高整体错位。
   * 没有样式注释时(`styled === false`)不主动造一份尺寸表:用户只是增删行,
   * 不该顺手给表加一行注释。
   */
  const withSizes = (
    next: string | null,
    key: 'rows' | 'cols',
    sizes: (number | null)[] | null,
    edit: (list: (number | null)[]) => (number | null)[]
  ): string | null => {
    if (next === null || !styled || sizes === null) return next
    const list = edit(sizes)
    const value = list.every((n) => n === null) ? null : joinSizeList(list)
    return setTableOptionsInBody(next, range, [[key, value]])
  }

  /** 移动正文行;围栏里有 rows= 时把行高一起搬走 */
  const commitRowMove = (from: number, before: number): void => {
    if (before === from || before === from + 1) {
      setSelected(null)
      return
    }
    runRef.current((b, l) => {
      const next = moveTableRow(b, l, from, before)
      return withSizes(next, 'rows', rowSizeList(), (list) => moveEntry(list, from + 1, before + 1))
    })
    setSelected(null)
  }

  /** 移动整列;围栏里有 cols= 时把列宽一起搬走 */
  const commitColMove = (from: number, before: number): void => {
    if (before === from || before === from + 1) {
      setSelected(null)
      return
    }
    runRef.current((b, l) => {
      const next = moveTableColumn(b, l, from, before)
      return withSizes(next, 'cols', colSizeList(), (list) => moveEntry(list, from, before))
    })
    setSelected(null)
  }

  const insertRowAt = (rn: number, where: 'above' | 'below'): void => {
    const row = where === 'above' ? rn : rn + 1
    runRef.current((b, l) => {
      const next = addTableRow(b, l, row)
      const at = Math.min(Math.max(row, 0), block.rows.length)
      return withSizes(next, 'rows', rowSizeList(), (list) => {
        const out = list.slice()
        out.splice(at + 1, 0, null)
        return out
      })
    })
    setSelected(null)
  }

  const deleteRowAt = (rn: number): void => {
    runRef.current((b, l) => {
      const next = removeTableRow(b, l, rn + 1)
      return withSizes(next, 'rows', rowSizeList(), (list) => {
        const out = list.slice()
        out.splice(rn + 1, 1)
        return out
      })
    })
    setSelected(null)
  }

  const insertColAt = (c: number, where: 'left' | 'right'): void => {
    const at = Math.min(Math.max(where === 'left' ? c : c + 1, 0), colTotal)
    runRef.current((b, l) => {
      const next = addTableColumn(b, l, where === 'left' ? c - 1 : c)
      return withSizes(next, 'cols', colSizeList(), (list) => {
        const out = list.slice()
        out.splice(at, 0, null)
        return out
      })
    })
    setSelected(null)
  }

  const deleteColAt = (c: number): void => {
    if (colTotal <= 1) return
    runRef.current((b, l) => {
      const next = removeTableColumn(b, l, c)
      return withSizes(next, 'cols', colSizeList(), (list) => {
        const out = list.slice()
        out.splice(c, 1)
        return out
      })
    })
    setSelected(null)
  }

  /** 按列改对齐:GFM 就把分隔行里那一格换成 `:---` / `:---:` / `---:` */
  const setColAlign = (c: number, align: TableAlign): void => {
    runRef.current((b, l) => setTableColumnAlignInBody(b, l, c, align))
    setSelected(null)
  }

  deleteRowRef.current = deleteRowAt
  deleteColRef.current = deleteColAt

  /** 末尾追加:同步把 rows= / cols= 补一个 auto,保持下标对齐 */
  const appendRow = (): void => {
    runRef.current((b, l) => {
      const next = addTableRow(b, l, block.rows.length)
      return withSizes(next, 'rows', rowSizeList(), (list) => [...list, null])
    })
  }

  const appendColumn = (): void => {
    runRef.current((b, l) => {
      const next = addTableColumn(b, l, lastCol)
      return withSizes(next, 'cols', colSizeList(), (list) => [...list, null])
    })
  }

  /**
   * 行 / 列手柄的指针逻辑:移动超过 4px 才算拖拽,否则松手就是「选中」。
   * 落点按最近的边界算,与 `moveEntry` 的 before 口径一致。
   */
  const startHandleDrag = (e: React.PointerEvent, kind: 'row' | 'col', index: number): void => {
    if (!editable) return
    e.preventDefault()
    e.stopPropagation()
    // preventDefault 会拦掉浏览器的默认聚焦:手动把焦点放到手柄上,
    // 否则焦点还留在源码编辑器里时,Delete 会先被编辑器吃掉。
    if (e.currentTarget instanceof HTMLElement) e.currentTarget.focus({ preventScroll: true })
    // 拖行 / 拖列时别让悬停边界的 col-resize / row-resize 光标留在表格上
    if (wrapRef.current !== null) wrapRef.current.dataset.cursor = ''
    const guides = guidesRef.current
    const table = tableRef.current
    if (guides === null || table === null) return
    // 按住手柄期间一直算「行列交互中」:表格外框、边界线、缩放手柄都不出现
    setHandlePress(true)
    const rect = table.getBoundingClientRect()
    const startX = e.clientX
    const startY = e.clientY
    let moved = false
    let before = index

    const boundaryAt = (ev: PointerEvent): number => {
      if (kind === 'row') {
        const y = ev.clientY - rect.top
        let best = 0
        let dist = Number.POSITIVE_INFINITY
        for (let b = 0; b <= block.rows.length; b++) {
          const d = Math.abs(y - (guides.rows[b] ?? guides.h))
          if (d < dist) {
            dist = d
            best = b
          }
        }
        return best
      }
      const x = ev.clientX - rect.left
      const bounds = [0, ...guides.cols]
      let best = 0
      let dist = Number.POSITIVE_INFINITY
      for (let b = 0; b <= colTotal; b++) {
        const d = Math.abs(x - (bounds[b] ?? guides.w))
        if (d < dist) {
          dist = d
          best = b
        }
      }
      return best
    }

    const onMove = (ev: PointerEvent): void => {
      if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 4) return
      ev.preventDefault()
      if (!moved) {
        moved = true
        setSelected(null) // 拖动时不要让旧的选中高亮留在旁边
        setHoverFrame(null) // 落点线接管提示,先收起悬停框
      }
      before = boundaryAt(ev)
      setReorder({ kind, from: index, before })
    }
    const cleanup = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
    }
    const onUp = (): void => {
      cleanup()
      setHandlePress(false)
      setReorder(null)
      if (!moved) {
        setSelected({ kind, index })
        return
      }
      if (kind === 'row') commitRowMove(index, before)
      else commitColMove(index, before)
    }
    const onCancel = (): void => {
      cleanup()
      setHandlePress(false)
      setReorder(null)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
  }

  /**
   * 拖列边界 / 行边界。
   *
   * ⚠ 起手必须把**每一列(每一行)的当前实宽(实高)量下来**,而不是只记被拖的那一个:
   * 尺寸是按列/按行存的,只写一个的话其余列会跟着重新分配,拖完一看「别的列也变了」。
   * 量出来的这一份同时也是「有没有变」的判据 —— 点一下没动就不回写。
   */
  const startSizeDrag = (
    // 只用到这几样 —— 收窄成最小形状,React 合成事件与原生事件都能喂进来(见下面的抓手)
    e: { clientX: number; clientY: number; preventDefault: () => void; stopPropagation: () => void },
    axis: 'col' | 'row',
    index: number
  ): void => {
    e.preventDefault()
    e.stopPropagation()
    const table = tableRef.current
    if (table === null) return
    // 与 guides 同理:只量外层表格自己的列 / 行,嵌套表格的行列不能混进来
    const headRow = table.tHead?.rows[0] ?? table.rows[0]
    const boxes =
      axis === 'col'
        ? headRow === undefined
          ? []
          : [...headRow.cells].map((el) => el.getBoundingClientRect().width)
        : // 行高按**所有行**算,表头也算第 0 行 —— 排版表格里内容就写在第一行(它没有数据行)
          [...table.rows].map((el) => el.getBoundingClientRect().height)
    if (boxes.length === 0 || boxes[index] === undefined) return

    const base = boxes.map((n) => Math.round(n))
    const start = axis === 'col' ? e.clientX : e.clientY
    const clamp = axis === 'col' ? clampTableCol : clampTableRow

    const onMove = (ev: PointerEvent): void => {
      const next = base.slice()
      next[index] = clamp(base[index]! + ((axis === 'col' ? ev.clientX : ev.clientY) - start))
      if (axis === 'col') {
        dragColsRef.current = next
        setDragCols(next)
      } else {
        dragRowsRef.current = next
        setDragRows(next)
      }
    }
    const cleanup = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    const onUp = (): void => {
      cleanup()
      const next = axis === 'col' ? dragColsRef.current : dragRowsRef.current
      if (axis === 'col') {
        dragColsRef.current = null
        setDragCols(null)
      } else {
        dragRowsRef.current = null
        setDragRows(null)
      }
      // 尺寸没变就不回写:点一下边界不该往正文里塞一串数字
      if (next === null || next.every((n, i) => n === base[i])) return
      if (axis === 'col') {
        /*
         * 列宽与**整表宽度**一起写。
         * 只写列宽的话,固定布局会把富余的那点宽度摊给别的列 —— 拖窄第一列,
         * 旁边那列反而变宽(实测 105→80 时,147 自己长到了 158)。
         * 两个键必须**在一次调用里**写:没围栏时第一次调用会插入两行,行号就变了。
         */
        const trimmed = next.slice(0, colCount(block))
        const total = trimmed.reduce<number>((a, n) => a + (n ?? 0), 0)
        run((b) =>
          setTableOptionsInBody(b, range, [
            ['cols', joinSizeList(trimmed)],
            ['width', String(clampTableWidth(total))]
          ])
        )
        return
      }
      run((b) => setTableOptionInBody(b, range, 'rows', joinSizeList(next)))
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const cell = (raw: string, row: number, col: number, key: string, head: boolean): ReactNode => {
    const Tag = head ? 'th' : 'td'
    const isEditing = editing !== null && editing.r === row && editing.c === col
    const classes = [
      editable ? 'md-cell-host' : '',
      reorder?.kind === 'col' && reorder.from === col ? 'md-col-dragging' : ''
    ]
      .filter((c) => c !== '')
      .join(' ')

    /*
     * 这一**行**在源文里的行号。
     * ⚠ 不能拿整张表的起始行糊弄:格子里那张图的尺寸要写回**它自己这一行**
     * (`setMediaSizeInBody` 按行号找那一张)。用表格起始行的话,那一行根本没有这张图 ——
     * 表现为「拖得动、松手却弹回去,文件一个字没改」(踩过)。
     * 表头在第 0 行,分隔行占 1 行,所以数据行要再 +1。
     */
    const rowLine = line + row + (row > 0 ? 1 : 0)

    const done = (commit: boolean): void => {
      const d = editing
      setEditing(null)
      if (d === null || !commit) return
      const next = cellFromEditText(d.draft)
      if (next !== raw) run((b, l) => setTableCell(b, l, row, col, next))
    }

    return (
      <Tag
        key={key}
        className={classes === '' ? undefined : classes}
        style={{
          textAlign: block.aligns[col] ?? undefined,
          // 编辑期间锁住点开前的宽度：输入只换行，不把列撑宽。提交 / 取消后自动布局按新内容重排。
          ...(isEditing && editing !== null && editing.w !== null
            ? { width: `${editing.w}px` }
            : undefined)
        }}
        title={editable && !isEditing ? labels?.editHint : undefined}
        /*
         * 实时档：单击格子就进编辑。整表选择改由点到边框 / 外侧留白触发，
         * 所以 live-module-select 对可编辑格子放行（见那边的 editableCellAt）。
         *
         * 这些情况放行给原行为：手柄 / 链接 / 控件、格子里的内层模块（图片 / 图表 /
         * 代码 / 嵌套表等）、拖选文字、按下后移动了位置。
         */
        onPointerDown={
          clickEdit && !isEditing
            ? (e) => {
                // 不能 preventDefault：会破坏原生拖选文字
                cellDownRef.current = { x: e.clientX, y: e.clientY, cell: `${row}:${col}` }
              }
            : undefined
        }
        onClick={
          clickEdit && !isEditing
            ? (e) => {
                // 双击的第二下不算单击（第一下已经打开编辑器）
                if (e.button !== 0 || e.detail !== 1) return
                if (!(e.target instanceof Element)) return
                if (
                  e.target.closest(
                    'a, button, input, textarea, select, summary, iframe, video, audio, object, .md-table-row-handle, .md-table-col-handle, .md-table-add-col, .md-table-add-row, .md-resize-handle'
                  ) !== null
                ) {
                  return
                }
                /*
                 * ⚠ 必须带 `.md-cell-body` 前缀：对齐块（live 里是 `.md-live-html` 里的
                 * `.md-table-block`）是外层格子的祖先，用通用选择器会把整张表误判成
                 * 「格子里的内层模块」。
                 */
                if (
                  e.target.closest(
                    '.md-cell-body .md-table-block, .md-cell-body .md-media-box, .md-cell-body .md-diagram, .md-cell-body .md-code-block, .md-cell-body .md-embed, .md-cell-body .md-math-block'
                  ) !== null
                ) {
                  return
                }
                // 拖选过文字就不进编辑
                const sel = window.getSelection()
                if (sel !== null && !sel.isCollapsed) return
                // 按下到点击位移过大 = 拖选 / 拖动，不算单击
                const down = cellDownRef.current
                if (down === null || down.cell !== `${row}:${col}`) return
                if (Math.abs(e.clientX - down.x) > 4 || Math.abs(e.clientY - down.y) > 4) return
                e.preventDefault()
                openCellEditor(row, col, raw, editLockWidth(e.currentTarget), {
                  x: e.clientX,
                  y: e.clientY
                })
              }
            : undefined
        }
        // 整个格子都是双击落点 —— 空单元格同样点得到。
        // 但格子里的图片 / 图表有自己的双击动作（查看器），别把它抢成编辑格子。
        onDoubleClick={
          editable && !isEditing
            ? (e) => {
                if (e.target instanceof Element && e.target.closest('.md-media-box, .md-diagram') !== null) {
                  return
                }
                setEditing({
                  r: row,
                  c: col,
                  draft: cellToEditText(raw),
                  w: editLockWidth(e.currentTarget),
                  // 双击也用第二下的落点：点在哪段字就落在哪段字旁边。
                  caret: { x: e.clientX, y: e.clientY }
                })
              }
            : undefined
        }
      >
        {isEditing ? (
          // 用 textarea 而不是 input:格子里要能按回车换行(写回时变成 <br>)。
          // 没有边框、背景透明。宽度跟着列,高度取换行后的全文和格子内容区的较大者
          // —— 看起来就是「直接在格子里改」,而不是顶上一条被裁掉的输入框。
          <textarea
            className="md-cell-input"
            /* 固有宽高不能参与列宽计算：默认 cols=20 会把窄列撑宽，rows=2 会抬一行的高度。
               `width: 100%` 由 CSS 给，这里只要一个「最小」的固有尺寸。 */
            cols={1}
            rows={1}
            value={editing.draft}
            /*
             * 不用 autoFocus + onFocus 去放光标:那个组合里 focus 事件的时机不可靠,
             * 实测光标仍停在位置 0(双击一格准备接着改,却要按一下 End)。
             * ref 回调在「节点建好、value 也写进去」之后才跑,这时候设光标才稳。
             * dataset 标记保证只做一次 —— 否则每敲一个字都会把光标弹回末尾。
             */
            ref={(el) => {
              cellInputRef.current = el
              if (el === null) return
              /*
               * 格子输入框整个脱离 ProseMirror —— 在 **textarea 自己的目标阶段** 就把
               * 编辑类事件截住，不再冒泡给编辑器。
               *
               * 为什么不能只靠 React 的 onKeyDown 或 widget 的 stopEvent：
               *   · React 的事件是委托到根节点的，原生事件先经过 editor 的 view.dom，
               *     等 React 处理时回车 / 退格已被 keymap 按「改正文」处理并 preventDefault；
               *   · stopEvent 只对它所在的那几类块生效，表格外面再套引用 / 提示块 /
               *     折叠块 / 对齐块时，事件仍可能被别的路径接走。
               * 输入框自己身上拦，外面套什么块、挂在哪个 widget 里都一致。
               *
               * ⚠ `input` 不能拦：React 的 onChange 用的就是根节点上的 input 监听，
               * 拦掉会把受控输入框打回只读。focusout 同理（onBlur 提交要用）。
               */
              el.onkeydown = (event) => {
                event.stopPropagation()
                // 回车换行、Esc 取消;⌘ / Ctrl + 回车才是提交(回车在这里有更重要的用途)
                if (event.key === 'Escape') {
                  event.preventDefault()
                  done(false)
                } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault()
                  done(true)
                }
              }
              if (el.dataset.cellDetached !== '1') {
                el.dataset.cellDetached = '1'
                // 只挂一次：这些事件不需要最新的闭包，挂重复了会一次又一次地跑。
                /*
                 * ⚠ `keypress` 必须拦。物理键盘回车是 keydown → keypress 两个事件，
                 * 只拦 keydown 的话 keypress 仍会冒到 ProseMirror 的 keypress 监听上；
                 * 那边在「选区不是普通文本选区」时会 preventDefault，把 textarea 的
                 * 换行默认行为整个吃掉 —— 表现就是回车不换行。模拟按键不总触发这条，
                 * 真键盘会。`input` 照旧不能拦（React onChange 靠它）。
                 */
                for (const type of ['keypress', 'beforeinput', 'compositionstart', 'compositionupdate', 'compositionend', 'paste', 'drop']) {
                  el.addEventListener(type, stopCellEvent)
                }
              }
              // 每次输入都重量:列宽决定换行,行高是下限,删掉字也要能缩回去。
              fitCellInput(el)
              if (el.dataset.caretSeeded === '1') return
              el.dataset.caretSeeded = '1'
              /*
               * ⚠ `preventScroll: true` 不能省。
               * 编辑框是刚挂进 DOM 的,此刻布局还没稳 —— 不带这个参数时,浏览器会把它
               * 「滚进视野」,而它算出来的位置是错的:预览会**从你正在改的那张表直接跳到
               * 几千像素以外**(实测 8684 → 697)。格子本来就在视野里,根本不需要滚。
               */
              el.focus({ preventScroll: true })
              /*
               * 光标放到点下去的那个字旁边。点开之后这一格换成了 textarea（值里保留
               * markdown 记号），直接问浏览器「这个屏幕坐标落在输入框的第几个字」最准，
               * 不用把渲染后的格子文字映射回原文。量不到（jsdom、点落在格子留白外）
               * 时退回末尾 —— 和没有落点时的旧行为一致。
               */
              const point = editing.caret
              const offset = point === null ? null : textareaCaretOffsetAt(el, point.x, point.y)
              const at = offset ?? el.value.length
              el.setSelectionRange(at, at)
              // 首次挂上时表格可能还没排好,量到 0;下一帧再量一次。
              requestAnimationFrame(() => {
                if (el.isConnected) fitCellInput(el)
              })
            }}
            onChange={(e) =>
              // 保留点开时锁定的宽度：这个对象每敲一个字都会重建。
              setEditing((cur) => (cur === null ? null : { ...cur, draft: e.target.value }))
            }
            onBlur={() => done(true)}
            /*
             * 双击进编辑的第二下落在已经挂好的 textarea 上：浏览器默认会选中一个词，
             * 接着打字就把它替换掉了。
             *
             * ⚠ 必须用 `pointerdown`：`mousedown` 走不到这里 —— 表格 widget 标着
             * `data-live-selectable`，preview-surface 的选择守卫在 document 捕获阶段
             * 就把 mousedown 停了（那是为了防止 ProseMirror 抢光标，连带 React 的
             * 委托监听也收不到）。pointerdown 不受那条守卫影响；在它上面
             * preventDefault 会取消后续的兼容 mousedown，也就取消了选词。
             */
            onPointerDown={(e) => {
              if (performance.now() < suppressMousedownUntil.current) e.preventDefault()
            }}
          />
        ) : (
          /*
           * 内容套一层 wrapper:单元格里现在可以有块级内容(见 renderCellContent),
           * 而表头后面还跟着一个**绝对定位**的列手柄 —— 没有这层就写不出
           * 「首尾块的外边距归零」:`:last-child` 匹配到的是手柄,不是最后那块内容。
           */
          <div className="md-cell-body">
            {renderCellContent(raw, `${k}-${key}`, ctx, rowLine, { tableLine: line, row, col })}
          </div>
        )}
        {/* 行手柄在第一个格子的**外侧**:高度与整行一致,背景继承格子。
            默认隐藏,只有指针真的进到左侧留白(手柄自己那块)才显形。表头行显示锁。 */}
        {editable && col === 0 && (head ? (
          <span
            className="md-table-row-handle locked"
            title={labels?.headerLocked}
            aria-label={labels?.headerLocked}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            <i className="fa-solid fa-lock" />
          </span>
        ) : (
          <button
            type="button"
            className={
              'md-table-row-handle' +
              (selected?.kind === 'row' && selected.index === row - 1 ? ' active' : '') +
              (reorder?.kind === 'row' && reorder.from === row - 1 ? ' dragging' : '')
            }
            title={labels?.rowHandle}
            aria-label={labels?.rowHandle}
            onPointerDown={(e) => startHandleDrag(e, 'row', row - 1)}
            onPointerEnter={() => {
              // 选中列时不要因为指针停在左侧留白就画出行的悬停框
              if (selected === null || selected.kind === 'row') {
                setHoverFrame({ kind: 'row', index: row - 1 })
              }
            }}
            onPointerLeave={() =>
              setHoverFrame((cur) => (cur?.kind === 'row' && cur.index === row - 1 ? null : cur))
            }
            onDoubleClick={(e) => e.stopPropagation()}
          >
            <i className="fa-solid fa-grip-vertical" />
          </button>
        ))}
        {/* 列手柄在表头格的**外侧上方**:宽度与整列一致,背景继承表头格子。
            默认隐藏,只有指针真的进到上方留白(手柄自己那块)才显形。 */}
        {editable && head && (
          <button
            type="button"
            className={
              'md-table-col-handle' +
              (selected?.kind === 'col' && selected.index === col ? ' active' : '') +
              (reorder?.kind === 'col' && reorder.from === col ? ' dragging' : '')
            }
            title={labels?.colHandle}
            aria-label={labels?.colHandle}
            onPointerDown={(e) => startHandleDrag(e, 'col', col)}
            onPointerEnter={() => {
              // 选中行时不要因为指针停在上方留白就画出列的悬停框
              if (selected === null || selected.kind === 'col') {
                setHoverFrame({ kind: 'col', index: col })
              }
            }}
            onPointerLeave={() =>
              setHoverFrame((cur) => (cur?.kind === 'col' && cur.index === col ? null : cur))
            }
            onDoubleClick={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            <i className="fa-solid fa-grip-horizontal" />
          </button>
        )}
      </Tag>
    )
  }

  /**
   * 拖动改宽。与媒体那套同一个观感:悬停出框与角柄,横向拖。
   *
   * 表格的宽度**没有行内语法可用**,只能写进表头上方注释的 `width=` ——
   * 所以没样式注释的表第一次拖会被**就地补一行注释**(见 note-table-edit 的说明)。
   */
  /*
   * 拖列宽时**整表宽度也跟着预览**。
   *
   * 不跟的话:表格还是原宽度(100% 或旧的 width=),而固定布局会把富余的宽度摊给别的列 ——
   * 表现就是「把这一列拖窄,旁边那列先变大,松手才缩回去」。跟着一起预览就所见即所得了。
   * (写回时本来就同时写 cols= 和 width=,预览只是提前把它演出来。)
   */
  const previewW =
    dragCols === null ? null : clampTableWidth(dragCols.reduce<number>((a, n) => a + (n ?? 0), 0))
  const shown = dragW ?? previewW ?? width

  const startResize = (e: React.PointerEvent): void => {
    e.preventDefault()
    e.stopPropagation()
    // ⚠ 用**表格**的宽度起算:外层块还带着右侧新增条的 24px 留白
    const box = tableRef.current?.getBoundingClientRect() ?? wrapRef.current?.getBoundingClientRect()
    if (box === undefined) return
    const startX = e.clientX
    const startW = box.width
    const onMove = (ev: PointerEvent): void => {
      const w = clampTableWidth(startW + (ev.clientX - startX))
      dragWRef.current = w
      setDragW(w)
    }
    const cleanup = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    const onUp = (): void => {
      cleanup()
      const w = dragWRef.current
      dragWRef.current = null
      setDragW(null)
      if (w !== null && w !== width) {
        run((b) => setTableWidthInBody(b, range, w))
      }
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  /**
   * 列 / 行边界的位置(相对表格左上角)。
   *
   * ⚠ 抓手**不塞在格子里**,而是按坐标命中。格子上的定位基准被列删除 / 行删除按钮占着
   * (`position: relative`),抓手塞进去就被困在一格宽里 —— 表头行的行边界只剩第一列那么宽,
   * 列边界也只能在表头上抓。量出边界位置之后,列边界可以整表高、行边界可以整行宽。
   */
  const edgesRef = useRef<TableGuides>({ cols: [], rows: [], w: 0, h: 0, nested: [] })
  const [guides, setGuides] = useState<TableGuides | null>(null)

  // 每次渲染后重量一次(内容、列宽、行高、整表宽度都会让边界移动)。
  // 量出来没变就不 setState —— 否则「渲染 → 量 → 渲染」会一直转下去。
  useLayoutEffect(() => {
    const t = tableRef.current
    if (t === null || !canResize) {
      edgesRef.current = { cols: [], rows: [], w: 0, h: 0, nested: [] }
      guidesRef.current = null
      setGuides(null)
      return
    }
    const base = t.getBoundingClientRect()
    // **每一列**的右缘都算一条边界,最后一列也是 —— 它的右缘就是表格的右边缘,
    // 拖它改的是最后一列的宽度(整表宽度跟着走)。从前把最后一列切掉了,于是
    // 「行能拖最后一行、列却拖不了最后一列」,不对称(用户报的)。
    /*
     * ⚠ 只能用**外层表格自己**的行 / 表头格。`querySelectorAll('tr')` 会把格子里
     * 嵌套表格的行也一并算进来,guides.rows 的下标随之错位 —— 选第 3 行时高亮
     * 会落到第 2 行。HTMLTableElement.rows / tHead.rows 只包含本表的行。
     */
    const headRow = t.tHead?.rows[0] ?? t.rows[0]
    const cols =
      headRow === undefined
        ? []
        : [...headRow.cells].map((el) => el.getBoundingClientRect().right - base.left)
    const rows = [...t.rows].map((el) => el.getBoundingClientRect().bottom - base.top)
    /*
     * 格子里那张**嵌套表**的纵向范围。
     *
     * 为什么要单独量:外层表的列边界线是整表高的,它会**横穿过**格子里的那张小表 ——
     * 看起来就像小表自己的列线,拖它改的却是外层那一列(用户报过:「看到能调,实际不能」)。
     * 下面画线时按这些范围把线断开,小表身上就不会再出现不属于它的线。
     */
    // ⚠ 基准取**提示层自己**那一层(.md-table-wrap),不是 <table> ——
    // 线是画在前者上的,两者的原点差一点(实测 13px),混用会让线在竖直方向错位。
    const wrapBox = (t.closest('.md-table-wrap') ?? t).getBoundingClientRect()
    const nested = [...t.querySelectorAll('.md-cell-body .md-table-block')].map((el) => {
      const r = el.getBoundingClientRect()
      return {
        left: r.left - wrapBox.left,
        right: r.right - wrapBox.left,
        top: r.top - wrapBox.top,
        bottom: r.bottom - wrapBox.top
      }
    })
    const next = { cols, rows, w: base.width, h: base.height, nested }
    edgesRef.current = next
    guidesRef.current = next
    setGuides((cur) =>
      cur !== null &&
      Math.abs(cur.w - next.w) < 0.5 &&
      Math.abs(cur.h - next.h) < 0.5 &&
      cur.cols.length === cols.length &&
      cur.cols.every((c, i) => Math.abs(c - (cols[i] ?? 0)) < 0.5) &&
      cur.rows.length === rows.length &&
      cur.rows.every((c, i) => Math.abs(c - (rows[i] ?? 0)) < 0.5) &&
      cur.nested.length === nested.length &&
      cur.nested.every((n, i) => Math.abs(n.top - nested[i]!.top) < 0.5)
        ? cur
        : next
    )
  })

  /**
   * 落点离哪条边界最近(±8px)。列边界优先:两线交点上拖列更常用。
   *
   * 8 而不是 4:原来贴着边线按,边线只有 1–2px,要瞄准 —— 用户反馈「非常不好操作」。
   * 放宽到 8 之后,按在抓手身上也算命中(抓手浮在离边线 13px 处,它的内侧半边落在带里)。
   */
  const EDGE_BAND = 8
  const hitEdge = (clientX: number, clientY: number): { axis: 'col' | 'row'; index: number } | null => {
    const t = tableRef.current
    if (t === null) return null
    const base = t.getBoundingClientRect()
    if (clientY < base.top - EDGE_BAND || clientY > base.bottom + EDGE_BAND) return null
    if (clientX < base.left - EDGE_BAND || clientX > base.right + EDGE_BAND) return null
    const x = clientX - base.left
    const y = clientY - base.top
    /*
     * ⚠ 落在**格子里的嵌套表**上时,一律不算命中。
     * 那张小表自己没有手柄(格子只有一行源文,列宽没地方存),所以它身上既不该出现
     * 拖拽光标、也不该响应按下 —— 否则就是「看到能拖、拖了没反应(或改了外层)」。
     * 外层表的线也已经在这张表身上断开了(见下面画线那段),这里把事件一起掐掉,两者才一致。
     */
    const wrapBox = (tableRef.current?.closest('.md-table-wrap') ?? tableRef.current)?.getBoundingClientRect()
    if (wrapBox !== undefined && wrapBox !== null) {
      const wx = clientX - wrapBox.left
      const wy = clientY - wrapBox.top
      const inNested = edgesRef.current.nested.some(
        (n) => wx >= n.left && wx <= n.right && wy >= n.top && wy <= n.bottom
      )
      if (inNested) return null
    }
    const ci = edgesRef.current.cols.findIndex((v) => Math.abs(v - x) <= EDGE_BAND)
    if (ci >= 0) return { axis: 'col', index: ci }
    const ri = edgesRef.current.rows.findIndex((v) => Math.abs(v - y) <= EDGE_BAND)
    if (ri >= 0) return { axis: 'row', index: ri }
    return null
  }

  const onTablePointerDown = (e: React.PointerEvent): void => {
    if (!canResize) return
    const hit = hitEdge(e.clientX, e.clientY)
    if (hit !== null) startSizeDrag(e, hit.axis, hit.index)
  }

  /**
   * 光标提示:悬在列 / 行边界上时,整张表换成拖拽光标。
   *
   * ⚠ 靠**给外层块打 data 属性 + CSS 覆盖**,而不是给表格写 style.cursor ——
   * 格子自带 `.md-cell-host { cursor: text }`,子元素自己的 cursor 会压过祖先继承下来的,
   * 只给表格设的话,指针一进格子就又变回 text(踩过:表格的 style 明明设上了,指针还是文本光标)。
   */
  const onTablePointerMove = (e: React.PointerEvent): void => {
    const el = wrapRef.current
    if (el === null || !canResize) return
    const hit = hitEdge(e.clientX, e.clientY)
    el.dataset.cursor = hit === null ? '' : hit.axis
  }

  const clearCursor = (): void => {
    const el = wrapRef.current
    if (el !== null) el.dataset.cursor = ''
  }

  /** 离开表格:光标立刻复原 */
  const onTablePointerLeave = (): void => {
    clearCursor()
  }

  const selRow = selected?.kind === 'row' ? selected.index : null
  const selCol = selected?.kind === 'col' ? selected.index : null

  /*
      两层是刻意的:
        · 外层 .md-table-block **不滚动** —— 角柄挂在它上面,才能和媒体一样落在框外(-10px)
          而不被 wrap 的 overflow 裁掉;
        · 内层 .md-table-wrap 保留 overflow-x: auto —— 宽表格仍然自己横向滚,
          不必把整栏拖去滚。
    */
  return (
    <div
      className={
        'md-table-block' +
        (canResize ? ' resizable' : '') +
        (editable ? ' framed' : '') +
        (dragW !== null ? ' dragging' : '') +
        (reorder !== null ? ' reordering' : '') +
        (shown !== null ? ' sized' : '')
      }
      data-active={
        selected !== null || hoverFrame !== null || reorder !== null || handlePress ? '' : undefined
      }
      data-line={anchor(ctx, line)}
      data-live-frag={frag}
      ref={wrapRef}
    >
      <div className={'md-table-wrap' + (canResize ? ' editable' : '')}>
      {/*
        宽度设在**表格**上,不是外层块上 —— 表格有最小内容宽度,拖到比它还窄时表格不再缩;
        块若自己带着宽度就会继续缩,于是「框(画在表格上)和角柄(在块上)分家」。
        让块 fit-content 跟着表格走,两者就永远一致。
      */}
      <table
        // `md-table-fixed`:列宽是写死的(有 cols=)→ 格子宽度确定 → 里面的嵌套表可以跟着格子走
        className={'md-table' + (shownCols !== null ? ' md-table-fixed' : '')}
        ref={tableRef}
        onPointerDown={onTablePointerDown}
        onPointerMove={onTablePointerMove}
        onPointerLeave={onTablePointerLeave}
        style={{
          ...(shown !== null ? { width: `${shown}px`, maxWidth: 'none' } : undefined),
          // 给了列宽就切成固定布局 —— auto 布局下浏览器会按内容重新分配,写进去的宽度不生效
          ...(shownCols !== null ? { tableLayout: 'fixed' as const } : undefined)
        }}
      >
        {shownCols !== null && (
          <colgroup>
            {shownCols.map((w, i) => (
              <col key={i} style={w !== null ? { width: `${w}px` } : undefined} />
            ))}
          </colgroup>
        )}
        <thead>
          <tr style={shownRows?.[0] != null ? { height: `${shownRows[0]}px` } : undefined}>
            {block.header.map((h, c) => cell(h, 0, c, `th${c}`, true))}
          </tr>
        </thead>
        <tbody>
          {block.rows.map((r, rn) => (
            // 行高是**最小**高度:`<tr>` 上的 height 在表格里就是下限,内容更高时照样撑开
            <tr
              key={rn}
              className={reorder?.kind === 'row' && reorder.from === rn ? 'md-row-dragging' : undefined}
              style={shownRows?.[rn + 1] != null ? { height: `${shownRows[rn + 1]}px` } : undefined}
            >
              {block.header.map((_, cn) => cell(r[cn] ?? '', rn + 1, cn, `td${rn}-${cn}`, false))}
            </tr>
          ))}
        </tbody>
      </table>
        {/*
          列 / 行边界的可视提示。**不吃指针事件** —— 命中判定在表格的 pointerdown 里按坐标做,
          所以这里的线可以横跨整表(列边界整表高、行边界整行宽),不受格子定位上下文的限制。
        */}
        {canResize && guides !== null && (
          <div className="md-table-guides" style={{ width: `${guides.w}px`, height: `${guides.h}px` }}>

            {guides.cols.flatMap((x, i) => {
              // 避开格子里的嵌套表:线在它身上断开,不给出「小表也能拖」的假象
              const cuts = guides.nested.filter((n) => n.top > 0 && n.bottom < guides.h)
              if (cuts.length === 0) {
                return [
                  <span
                    key={`c${i}`}
                    className="md-col-resize"
                    role="separator"
                    aria-label={labels?.resizeColumn}
                    style={{ left: `${x - 3}px` }}
                  />
                ]
              }
              const segs: { top: number; bottom: number }[] = []
              let cur = 0
              for (const c of [...cuts].sort((a, b) => a.top - b.top)) {
                if (c.top > cur) segs.push({ top: cur, bottom: c.top })
                cur = Math.max(cur, c.bottom)
              }
              if (cur < guides.h) segs.push({ top: cur, bottom: guides.h })
              return segs.map((sg, k) => (
                <span
                  key={`c${i}-${k}`}
                  className="md-col-resize"
                  role="separator"
                  aria-label={labels?.resizeColumn}
                  style={{ left: `${x - 3}px`, top: `${sg.top}px`, height: `${sg.bottom - sg.top}px`, bottom: 'auto' }}
                />
              ))
            })}
            {guides.rows.map((y, i) => (
              <span
                key={`r${i}`}
                className="md-row-resize"
                role="separator"
                aria-label={labels?.resizeRow}
                style={{ top: `${y - 3}px` }}
              />
            ))}
          </div>
        )}
      </div>
      {/* ── 行 / 列控制框 ──
          只在使用预览时出现。默认淡出,悬停表格或已有选中/拖动时显形。
          左侧行手柄落在预览的左留白里;右侧 / 底部的新增条是视觉上的「合并单元格」,
          不写进 Markdown。 */}
      {editable && guides !== null && (
        <>
          {/* 新增条的位置全由 CSS 按块的留白定(右边距 / 底边距就是它们的外沿),
              不再用量出来的 guides.w / guides.h —— 那种量法一旦表格宽度在
              挂载后变过(比如切档后滚动条变了),条就会和表格边缘差几像素。 */}
          <button
            type="button"
            className="md-table-add-col"
            title={labels?.addColumn}
            aria-label={labels?.addColumn}
            onClick={appendColumn}
          >
            <i className="fa-solid fa-plus" />
          </button>
          <button
            type="button"
            className="md-table-add-row"
            title={labels?.addRow}
            aria-label={labels?.addRow}
            onClick={appendRow}
          >
            <i className="fa-solid fa-plus" />
          </button>

          {/* 选中行 / 列:用一整块背景色，不画线，避免边框在格子接缝处断裂 */}
          {selected !== null &&
            !(
              hoverFrame !== null &&
              hoverFrame.kind === selected.kind &&
              hoverFrame.index === selected.index
            ) &&
            (selected.kind === 'row' ? (
              (() => {
                const top = guides.rows[selected.index] ?? 0
                const bottom = guides.rows[selected.index + 1] ?? guides.h
                return (
                  <span
                    className="md-table-selection-band"
                    style={{
                      top: `calc(var(--md-table-col-gutter, 20px) + ${top}px)`,
                      left: 0,
                      width: `${guides.w}px`,
                      height: `${Math.max(0, bottom - top)}px`
                    }}
                  />
                )
              })()
            ) : (
              (() => {
                const left = selected.index === 0 ? 0 : (guides.cols[selected.index - 1] ?? 0)
                const right = guides.cols[selected.index] ?? guides.w
                return (
                  <span
                    className="md-table-selection-band"
                    style={{
                      top: 'var(--md-table-col-gutter, 20px)',
                      left: `${left}px`,
                      width: `${Math.max(0, right - left)}px`,
                      height: `${guides.h}px`
                    }}
                  />
                )
              })()
            ))}

          {/*
            悬停手柄时给整行 / 整列套一圈高亮框。
            表格的 collapsed border 以**格线为中心**画 ±半个线宽,而这里的坐标是格子边;
            所以框的盒要向外扩半个线宽,1px 的框才会正好压住表格线(与手柄框同一条线)。
            贴住表格外框的那一侧不再外扩 —— 那里的坐标本来就是表格盒的边。
          */}
          {hoverFrame !== null &&
            (() => {
              const line = 'var(--md-table-line, 1px)'
              if (hoverFrame.kind === 'row') {
                const top = guides.rows[hoverFrame.index] ?? 0
                const bottom = guides.rows[hoverFrame.index + 1] ?? guides.h
                return (
                  <span
                    className="md-table-hover-frame"
                    style={{
                      top: `calc(var(--md-table-col-gutter, 20px) + ${top}px - ${line} / 2)`,
                      left: 0,
                      width: `${guides.w}px`,
                      height: `calc(${Math.max(0, bottom - top)}px + ${line})`
                    }}
                  />
                )
              }
              const first = hoverFrame.index === 0
              const left = first ? 0 : (guides.cols[hoverFrame.index - 1] ?? 0)
              const right = guides.cols[hoverFrame.index] ?? guides.w
              return (
                <span
                  className="md-table-hover-frame"
                  style={{
                    top: 'var(--md-table-col-gutter, 20px)',
                    left: first ? 0 : `calc(${left}px - ${line} / 2)`,
                    width: first
                      ? `calc(${right - left}px + ${line} / 2)`
                      : `calc(${right - left}px + ${line})`,
                    height: `${guides.h}px`
                  }}
                />
              )
            })()}

          {reorder !== null &&
            (reorder.kind === 'row' ? (
              <span
                className="md-table-drop-line row"
                style={{
                  top: `calc(var(--md-table-col-gutter, 20px) + ${(guides.rows[reorder.before] ?? guides.h) - 1}px)`,
                  width: `${guides.w}px`
                }}
              />
            ) : (
              <span
                className="md-table-drop-line col"
                style={{
                  left: `${
                    (reorder.before === 0 ? 0 : (guides.cols[reorder.before - 1] ?? guides.w)) - 1
                  }px`,
                  height: `${guides.h}px`
                }}
              />
            ))}

          {selRow !== null && selRow < block.rows.length && (
            <div
              className="md-table-selection-menu"
              style={{
                top: `calc(var(--md-table-col-gutter, 20px) + ${guides.rows[selRow] ?? 0}px)`,
                left: '4px'
              }}
              onPointerDown={(e) => e.stopPropagation()}
              role="menu"
            >
              <button type="button" onClick={() => insertRowAt(selRow, 'above')}>
                <i className="fa-solid fa-plus" />
                <span>{labels?.insertRowAbove}</span>
              </button>
              <button type="button" onClick={() => insertRowAt(selRow, 'below')}>
                <i className="fa-solid fa-plus" />
                <span>{labels?.insertRowBelow}</span>
              </button>
              <button type="button" className="danger" onClick={() => deleteRowAt(selRow)}>
                <i className="fa-solid fa-trash-can" />
                <span>{labels?.delRow}</span>
                <span className="md-table-menu-key">Delete</span>
              </button>
            </div>
          )}

          {selCol !== null && selCol < colTotal && (
            <div
              className="md-table-selection-menu"
              style={{
                top: 'calc(var(--md-table-col-gutter, 20px) + 2px)',
                left: `${Math.min(guides.cols[selCol - 1] ?? 0, Math.max(0, guides.w - 132)) + 2}px`
              }}
              onPointerDown={(e) => e.stopPropagation()}
              role="menu"
            >
              {/*
                列维度的对齐:选中一列之后按列改 GFM 分隔行,
                和块菜单里的「整表对齐」共用同一份语法,不互相覆盖。
              */}
              <div className="md-table-align-row" role="group" aria-label={labels?.colAlign}>
                {(
                  [
                    [null, 'fa-minus', labels?.alignDefault],
                    ['left', 'fa-align-left', labels?.alignLeft],
                    ['center', 'fa-align-center', labels?.alignCenter],
                    ['right', 'fa-align-right', labels?.alignRight]
                  ] as const
                ).map(([value, icon, title]) => (
                  <button
                    key={String(value ?? 'default')}
                    type="button"
                    className={
                      'md-table-align-btn' +
                      ((block.aligns[selCol] ?? null) === value ? ' active' : '')
                    }
                    title={title}
                    aria-label={title}
                    aria-pressed={(block.aligns[selCol] ?? null) === value}
                    onClick={() => setColAlign(selCol, value)}
                  >
                    <i className={`fa-solid ${icon}`} />
                  </button>
                ))}
              </div>
              <button type="button" onClick={() => insertColAt(selCol, 'left')}>
                <i className="fa-solid fa-plus" />
                <span>{labels?.insertColumnLeft}</span>
              </button>
              <button type="button" onClick={() => insertColAt(selCol, 'right')}>
                <i className="fa-solid fa-plus" />
                <span>{labels?.insertColumnRight}</span>
              </button>
              <button
                type="button"
                className="danger"
                disabled={colTotal <= 1}
                onClick={() => deleteColAt(selCol)}
              >
                <i className="fa-solid fa-trash-can" />
                <span>{labels?.delColumn}</span>
                <span className="md-table-menu-key">Delete</span>
              </button>
            </div>
          )}
        </>
      )}
      {canResize && (
        <span className="md-resize-handle" role="slider" aria-label="调整宽度" onPointerDown={startResize} />
      )}
    </div>
  )
}

/** 围栏信息串里的 `width=600` → 600;没有或写错就是 null */
function parseFenceWidth(rest: string): number | null {
  const m = /(?:^|\s)width=(\d+)(?:\s|$)/i.exec(rest)
  return m === null ? null : clampMediaSize(Number(m[1]))
}

/**
 * 图表块:与图片/表格同一套 —— 悬停出框与角柄,横向拖改宽。
 *
 * 尺寸写进**围栏信息串**(\`\`\`mermaid width=600):正文是 mermaid 源码,往里塞配置会把图弄坏。
 * 只拖宽度、高度按图自身比例 —— 图表有固有宽高比,硬拉高只会把它拉变形。
 */
function DiagramView({ block, ctx, frag }: { block: DiagramBlock; ctx: ExtCtx; frag?: string }): ReactNode {
  const width = block.width
  const editable = ctx.onEditTable !== undefined && ctx.body !== undefined
  const [dragW, setDragW] = useState<number | null>(null)
  const dragRef = useRef<number | null>(null)
  const boxRef = useRef<HTMLDivElement | null>(null)
  const shown = dragW ?? width

  const startResize = (e: React.PointerEvent): void => {
    e.preventDefault()
    e.stopPropagation()
    const box = boxRef.current?.getBoundingClientRect()
    if (box === undefined) return
    const startX = e.clientX
    const startW = box.width
    const onMove = (ev: PointerEvent): void => {
      const w = clampMediaSize(startW + (ev.clientX - startX))
      dragRef.current = w
      setDragW(w)
    }
    const cleanup = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    const onUp = (): void => {
      cleanup()
      const w = dragRef.current
      dragRef.current = null
      setDragW(null)
      if (w !== null && w !== width && ctx.onEditTable !== undefined && ctx.body !== undefined) {
        const next = setFenceWidthInBody(ctx.body, block.from, w)
        if (next !== null) ctx.onEditTable(next)
      }
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  return (
    <div
      className={'md-diagram' + (editable ? ' resizable' : '') + (dragW !== null ? ' dragging' : '')}
      data-line={anchor(ctx, block.from)}
      data-live-frag={frag}
      ref={boxRef}
      style={shown !== null ? { width: `${shown}px`, maxWidth: 'none' } : undefined}
    >
      {ctx.renderDiagram?.(block)}
      {editable && (
        <span className="md-resize-handle" role="slider" aria-label="调整宽度" onPointerDown={startResize} />
      )}
    </div>
  )
}

/**
 * 单元格的显示内容。`<br>` 渲染成真正的换行 —— 这是全项目唯一认的一小段「HTML」,
 * 而且是**字面量匹配 + 产 React `<br/>`**,不是解析 HTML:markdown.tsx「绝不注入」
 * 那条保证没有被破(单元格里的其它任何标签照样按纯文本转义)。
 */
/** 单元格里的换行标记。源文里一个单元格**只有一行**,`<br>` 就是它的换行符 */
const BR_RE = /<br\s*\/?>/gi

/**
 * 单元格内容。
 *
 * 单元格在源文里只有一行,想在里面写多行结构就只能拿 `<br>` 当行分隔符 ——
 * 于是 `- 甲<br>- 乙` 是一份两行的迷你文档。
 *
 * 分流规则是「**有没有块级行**」,不是「有没有 `<br>`」:
 *   · 没有块级行 → 走行内。`第一行<br>第二行` 必须还是一段两行,不能裂成两个段落
 *     (`<br>` 更常见的用法就是「这里换行」,现有笔记大量这么写);
 *   · 有块级行 → 整格按块渲染。单行也算:写 `- 甲` 的人要的是列表,
 *     而 `- 甲` 单独一行却露出原文、`- 甲<br>- 乙` 才是列表,那种不一致更难解释。
 *
 * 格子里的一切**只读**:这些块全都来自同一行源文,而「写回源文」的入口都是按行定位的,
 * 拿这一行去回写会把整条表格行写坏。图仍然渲染,只是不给「重新编辑」。
 */
function renderCellContent(
  raw: string,
  keyBase: string,
  ctx: ExtCtx,
  line: number,
  anchor: { tableLine: number; row: number; col: number }
): ReactNode {
  // 两条路都走只读上下文:行内那条也一样 —— 单元格里的图片/视频以前会出拖拽角柄,
  // 而回写用的是**表格起始行**的行号,拖完只会「没有改动」,看着像坏了。
  const base = cellCtx(ctx, line)
  const depth = ctx.cellDepth ?? 0
  const ro: ExtCtx = {
    ...base,
    cellDepth: depth + 1,
    /*
     * 只有最外层表格的格子才标片段。嵌套表自己的格子里再标，段号/行号会算错，
     * 删除还可能剪到外层表的行 —— v1 明确不支持（见 docs/live-parity-gaps.md）。
     */
    fragmentScope:
      depth === 0 && ctx.liveModules === true
        ? { mode: 'cell', line, tableLine: anchor.tableLine, row: anchor.row, col: anchor.col }
        : undefined
  }
  const parts = raw.split(BR_RE)
  const trimmed = parts.map((p) => p.trim())

  if (!trimmed.some((p, i) => isBlockStartExt(p, trimmed[i + 1]))) {
    if (parts.length === 1) return renderInlineExt(parseInlineExt(raw, 0, line), keyBase, ro)
    return parts.map((part, i) => (
      <Fragment key={i}>
        {i > 0 && <br />}
        {renderInlineExt(parseInlineExt(part, 0, line), `${keyBase}-p${i}`, ro)}
      </Fragment>
    ))
  }

  return renderBlocks(parts, `${keyBase}-b`, ro, line, { k: 0 })
}

/**
 * 单元格里的块共用的上下文:行号压平,并按「那条回写路径认不认前缀 / 要不要插行」逐个决定开关。
 *
 * | 能力 | 格子里 | 为什么 |
 * |---|---|---|
 * | 拖媒体改尺寸 | **开** | 尺寸语法(`![\|80]`)就写在**这一行里**,回写是**行内替换** —— 不插行,安全 |
 * | 双击改格子 | 关 | 那是整段重排,会把这一行的 `\|` 结构写坏 |
 * | 加行加列 / 删行删列 | 关 | 同上 |
 * | 图表拖宽 / 编辑 | 关 | 它的尺寸要写进表头上方那行注释 —— 那是**插行**,一行里做不到 |
 * | 网页嵌入改尺寸 | 关 | 同上(要往围栏里插 `height:` 行) |
 * | 任务勾选 | 关 | 它要重写「行首的 `- [ ]`」,而这一行行首是 `\|` —— 真开也是空操作,不如不出 |
 */
function cellCtx(ctx: ExtCtx, line: number): ExtCtx {
  return {
    ...ctx,
    flatLine: line,
    onToggleTask: undefined,
    onEditTable: undefined,
    onResizeEmbed: undefined,
    body: undefined
  }
}

/** 表格列对齐:`:---` 左 / `:---:` 中 / `---:` 右 */
function alignmentsOf(sep: string): (('left' | 'center' | 'right') | undefined)[] {
  return splitRow(sep).map((cell) => {
    const s = cell.trim()
    const left = s.startsWith(':')
    const right = s.endsWith(':')
    if (left && right) return 'center'
    if (right) return 'right'
    if (left) return 'left'
    return undefined
  })
}

/** 块级公式的开始行：一行里只有 `$$`(多行) 或 `$$…$$`(单行) */
const MATH_BLOCK_RE = /^\s*\$\$\s*(?:.+\$\$\s*)?$/

/** 单行就写完的块级公式：`$$ tex $$`。拿不到就是多行开始行 */
function singleLineMath(line: string): string | null {
  const m = line.match(/^\s*\$\$(.*\S)\$\$\s*$/)
  return m === null ? null : m[1].trim()
}

/** 多行公式的闭合行：整行只有 `$$` */
function isMathClose(line: string): boolean {
  return /^\s*\$\$\s*$/.test(line)
}

function isBlockStartExt(line: string, next?: string, lines?: readonly string[], index?: number): boolean {
  const list =
    lines !== undefined && index !== undefined ? isListLineAt(lines, index) : isListLineAt([line], 0)
  return (
    alignOpenOf(line) !== null ||
    DETAILS_OPEN_RE.test(line) ||
    DETAILS_ONE_LINE_RE.test(line) ||
    FENCE_EXT_RE.test(line) ||
    MATH_BLOCK_RE.test(line) ||
    HR_EXT_RE.test(line) ||
    HEAD_EXT_RE.test(line) ||
    list ||
    QUOTE_EXT_RE.test(line) ||
    (isTableRow(line) && next !== undefined && isTableSep(next))
  )
}

/** 提示块:图标 + 标题 + 正文(正文按块再走一遍渲染,所以里面可以有列表、代码块…) */
function renderCalloutExt(
  kind: CalloutKind,
  title: string,
  body: string[],
  key: string,
  startLine: number,
  ctx: ExtCtx,
  counter: { k: number }
): ReactNode {
  const label = ctx.calloutLabel ? ctx.calloutLabel(kind) : defaultCalloutLabel(kind)
  return (
    <div className={`md-callout md-callout-${kind}`} key={key} data-line={anchor(ctx, startLine)}>
      <div className="md-callout-hd">
        <i className={`fa-solid ${CALLOUT_ICON[kind]}`} />
        {liveSlot(ctx, startLine) ?? (
          <span>
            {title !== ''
              ? renderInlineExt(parseInlineExt(title, 0, startLine), `${key}-t`, ctx)
              : label}
          </span>
        )}
      </div>
      {body.some((l) => l.trim() !== '') && (
        <div className="md-callout-body">
          {renderBlocks(body, `${key}-b`, nestedCtx(ctx), startLine + 1, counter)}
        </div>
      )}
    </div>
  )
}

/**
 * 网页嵌入。iframe 的 sandbox 是**必须**的:嵌进来的页面是别人写的,
 * 它不该有能力导航我们这一层、弹模态、或者下载东西。
 * 保留 allow-scripts / allow-same-origin 是因为绝大多数站点没有它们就白屏,
 * 而跨源 iframe 本来就碰不到我们的 DOM 与 window.launcher。
 *
 * 它套在 MediaBox 里(与 PDF 同一档:拖高度)—— 之前是裸 iframe,
 * 于是「所有独立渲染区域都能缩放」里独独少了它。
 * 盒子只裹 iframe 本身,不含上面那条地址栏 —— 否则量到的高度会把地址栏也算进去,
 * 拖 100px 结果只长了 71px。
 */
function renderEmbedExt(
  spec: EmbedSpec,
  resolved: string,
  key: string,
  startLine: number,
  ctx: ExtCtx,
  onResize?: (size: MediaSize) => void,
  onEdit?: () => void,
  frag?: string
): ReactNode {
  const external = /^https?:\/\//i.test(spec.url)
  const size: MediaSize = { width: spec.width, height: spec.height }
  const editLabel = ctx.embedLabels?.edit ?? 'Edit'
  return (
    // 定了宽就跟着收:带边框的是**这一层**,只让里面的盒子收,
    // 边框会留在整栏宽上 —— 看起来就是「内容窄了、框没动」。
    <div
      className={'md-embed' + (spec.width !== null ? ' sized' : '') + (onResize === undefined ? '' : ' resizable')}
      key={key}
      data-line={anchor(ctx, startLine)}
      data-live-frag={frag}
    >
      <div className="md-embed-bar">
        <i className="fa-solid fa-globe" />
        <span className="md-embed-url" title={spec.url}>
          {spec.url}
        </span>
        <span className="md-embed-actions">
          {external && (
            <a
              className="md-embed-open"
              href={spec.url}
              title={spec.url}
              onClick={(e) => {
                e.preventDefault()
                openExternal(spec.url)
              }}
            >
              <i className="fa-solid fa-arrow-up-right-from-square" />
            </a>
          )}
          {onEdit !== undefined && (
            <button
              type="button"
              className="md-embed-edit"
              title={editLabel}
              aria-label={editLabel}
              onClick={(e) => {
                e.preventDefault()
                e.stopPropagation()
                onEdit()
              }}
            >
              <i className="fa-solid fa-pen" />
            </button>
          )}
        </span>
      </div>
      <MediaBox
        kind="embed"
        size={size}
        onResize={onResize}
      >
        {(style) => (
          <iframe
            className="md-embed-frame"
            src={resolved}
            title={spec.url}
            // 不给 allow-top-navigation / allow-modals / allow-downloads / allow-popups-to-escape-sandbox
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-presentation"
            referrerPolicy="no-referrer"
            style={style}
          />
        )}
      </MediaBox>
    </div>
  )
}

/**
 * 块级公式右上角的编辑按钮。只在调用方给了 `onEditMath`、且这段不是
 * 表格格子里的迷你文档(没有自己的源文行)时出现。
 */
function mathEditButton(range: EmbedRange, tex: string, ctx: ExtCtx): ReactNode {
  if (ctx.onEditMath === undefined || ctx.flatLine !== undefined) return null
  const label = ctx.mathLabels?.edit ?? 'Edit'
  return (
    <button
      type="button"
      className="md-block-edit"
      title={label}
      aria-label={label}
      onClick={(e) => {
        e.preventDefault()
        e.stopPropagation()
        ctx.onEditMath?.(range, tex)
      }}
    >
      <i className="fa-solid fa-pen" />
    </button>
  )
}

/**
 * CommonMark 的缩进代码块:行首四个空格或一个制表符。
 * 只在新块的开头认(空行之后);正文中间的缩进行是段落的续行,
 * 「缩进代码不能打断段落」这条规则由调用方(段落收集循环)保证。
 */
const INDENTED_CODE_RE = /^(?: {4}|\t)/

/**
 * 块级渲染主循环。
 *
 * `baseLine` 是这一批 lines 在**原文档**里的起始行号 —— 提示块的正文是原文档的
 * 一个子区间,但 `data-line`(滚动同步)与任务项勾选都必须是**绝对行号**,
 * 否则点一下预览里的复选框会改到别处去。
 * `counter` 跨层共享,保证 React key 不重复。
 */
function renderBlocks(
  lines: string[],
  keyPrefix: string,
  ctx: ExtCtx,
  baseLine: number,
  counter: { k: number }
): ReactNode[] {
  const out: ReactNode[] = []
  const key = (): string => `${keyPrefix}-${counter.k++}`
  // 同一行源文在整篇重画时仍是同一个 React key。否则实时档收进编辑面的节点会被拆掉重建。
  const blockKey = (line: number): string => `${keyPrefix}-L${srcLine(ctx, line)}`
  /**
   * 一张表。`opts` 非 null 表示表头上方有样式声明注释 —— 外面套一层带 CSS 变量的壳,
   * 并把宽度 / 列宽 / 行高传给表格;null 就是普通 GFM 表,和预览基础样式一致。
   */
  const tableView = (block: TableBlock, lineNo: number, opts: TableOptions | null, reactKey: string): ReactNode => {
    const view = (
      <TableView
        block={block}
        line={lineNo}
        ctx={ctx}
        k={keyPrefix}
        styled={opts !== null}
        width={opts?.width ?? null}
        cols={opts?.cols ?? null}
        rows={opts?.rows ?? null}
        frag={blockFragment(
          ctx,
          'table',
          lineNo,
          lineNo + (block.to - block.from),
          block.from,
          block.to,
          fragmentSignature(lines[block.from])
        )}
      />
    )
    if (opts === null) return <Fragment key={reactKey}>{view}</Fragment>
    return (
      <div
        className="md-table-scope"
        key={reactKey}
        data-layout={opts.layout ? '' : undefined}
        data-head={opts.head !== null ? '' : undefined}
        data-fill={opts.fill !== null ? '' : undefined}
        style={tableCssVars(opts)}
      >
        {view}
      </div>
    )
  }
  let i = 0

  while (i < lines.length) {
    const line = lines[i]

    // 带标记的空行是刚插入、还没写字的段落。实时档把它画出来才能放进光标。
    if (line === '\u200b' && ctx.lineAnchors) {
      const abs = baseLine + i
      const slot = liveSlot(ctx, abs)
      out.push(
        <p className={slot !== null ? 'md-p md-live-host' : 'md-p'} key={blockKey(abs)} data-line={anchor(ctx, abs)} data-live-root={liveRoot(ctx)} ref={slot !== null ? bindLiveFocusHost : undefined}>
          {slot ?? '\u200b'}
        </p>
      )
      i++
      continue
    }

    // HTML 注释（`<!-- … -->`，CommonMark Type 2 的块级注释）预览里不画出来。
    // `<!-- table: … -->` 紧贴表头（中间可以隔空行 —— 实时档写回时 remark 会在
    // 两个块之间补一行空行）时是那张表的样式声明：认出它就把样式套上去，
    // 注释本身仍然不画；单行 / 多行选项都认。剩下的 HTML 标签照旧按纯文本显示，
    // 这里只认注释。
    if (/^ {0,3}<!--/.test(line)) {
      let end = i
      while (end < lines.length && !isHtmlCommentClose(lines[end] ?? '')) end += 1
      if (end < lines.length) {
        const prefix = linePrefix(line)
        let sameLayer = true
        for (let j = i; j <= end; j += 1) {
          const row = lines[j]
          // 选项行可以有自己的缩进，只要还在同一容器前缀（`> ` / 缩进）里
          if (row === undefined || !row.startsWith(prefix) || (j > i && row.trim() === '')) {
            sameLayer = false
            break
          }
        }
        if (sameLayer && isTableStyleCommentOpen(line)) {
          let header = end + 1
          while (header < lines.length && isBlankGapLine(lines[header], prefix)) header += 1
          const next = lines[header]
          const sep = lines[header + 1]
          if (
            next !== undefined &&
            sep !== undefined &&
            isTableRow(next) &&
            isTableSep(sep) &&
            next.startsWith(prefix) &&
            sep.startsWith(prefix)
          ) {
            const payload = tableStyleCommentBlockPayload(
              lines.slice(i, end + 1).map((row) => row.slice(prefix.length)),
              0,
              end - i
            )
            const block = payload === null ? null : parseTableBlock(lines, header)
            if (block !== null && payload !== null) {
              const opts = parseTableOptions(payload)
              i = block.to + 1
              out.push(tableView(block, baseLine + header, opts, key()))
              continue
            }
          }
        }
        // 不是表格样式声明（或下面根本不是表格）→ 按 HTML 注释整段藏起来。
        i = end + 1
        continue
      }
    }

    // 缩进代码块(四个空格 / 一个制表符)。放在围栏之前:四个空格开头的
    // ``` 在 CommonMark 里也是缩进代码,不是围栏。
    if (INDENTED_CODE_RE.test(line)) {
      const startLine = i
      const body: string[] = []
      while (i < lines.length) {
        const row = lines[i]
        if (row.trim() === '') {
          body.push('')
          i++
          continue
        }
        if (!INDENTED_CODE_RE.test(row)) break
        // 只剥掉一个缩进单位(四空格或一个 tab);更深的缩进是内容的缩进。
        body.push(row.replace(/^(?: {4}|\t)/, ''))
        i++
      }
      // 末尾空行不属于代码块。
      while (body.length > 0 && body[body.length - 1].trim() === '') body.pop()
      const endLine = startLine + Math.max(0, body.length - 1)
      out.push(
        renderFenceExt(
          body.join('\n'),
          '',
          key(),
          baseLine + startLine,
          ctx,
          undefined,
          baseLine + startLine,
          blockFragment(
            ctx,
            'code',
            baseLine + startLine,
            baseLine + endLine,
            startLine,
            endLine,
            fragmentSignature(lines[startLine])
          )
        )
      )
      continue
    }

    // 围栏代码块(``` 或 ~~~,三个以上):未闭合吃到结尾,不静默丢弃后半段
    const fence = line.match(FENCE_EXT_RE)
    if (fence) {
      const startLine = i
      const closeRe = new RegExp(`^\\s*${fence[1][0]}{${fence[1].length},}\\s*$`)
      const body: string[] = []
      i++
      while (i < lines.length && !closeRe.test(lines[i])) body.push(lines[i++])
      const endLine = i < lines.length ? i : Math.max(startLine, lines.length - 1)
      if (i < lines.length) i++
      const code = body.join('\n')
      const info = fence[2] ?? ''
      const lang = fenceLang(info)
      const k0 = key()
      const abs = baseLine + startLine
      const fenceSig = fragmentSignature(lines[startLine])
      const fragment = (kind: LiveFragmentKind): string | undefined =>
        blockFragment(ctx, kind, abs, baseLine + endLine, startLine, endLine, fenceSig)

      // 图表:语言是 mermaid 且调用方给了渲染器。没给就退回普通代码块 ——
      // 帮助页/AI 消息里若出现 ```mermaid,显示源码比显示一块空白强。
      if (lang === 'mermaid' && ctx.renderDiagram !== undefined) {
        out.push(
          <DiagramView
            key={k0}
            block={{
              lang,
              code,
              from: abs,
              to: baseLine + endLine,
              key: k0,
              width: parseFenceWidth(fenceRest(info)),
              // 单元格里的图不给改(见 DiagramBlock.editable):它没有自己的源文行
              editable:
                ctx.onEditTable !== undefined && ctx.body !== undefined && ctx.flatLine === undefined
            }}
            ctx={ctx}
            frag={fragment('diagram')}
          />
        )
        continue
      }

      // 实时服务卡片。解析失败返回 null → 继续往下走,退回普通代码块。
      if (lang === 'service' && ctx.renderService !== undefined) {
        const node = ctx.renderService({
          code,
          from: abs,
          to: baseLine + endLine,
          key: k0
        })
        if (node !== null && node !== undefined) {
          out.push(node)
          continue
        }
      }

      // 网页嵌入。解析不出地址、或调用方不放行(比如 http 未获准)→ 退回代码块,
      // 用户至少能看到自己写了什么,而不是一片空白。
      if (lang === 'embed') {
        const spec = parseEmbed(fenceRest(info), body)
        const resolved = spec !== null && ctx.resolveEmbed ? ctx.resolveEmbed(spec.url) : null
        if (spec !== null && resolved !== null) {
          out.push(
            renderEmbedExt(
              spec,
              resolved,
              k0,
              abs,
              ctx,
              ctx.onResizeEmbed === undefined
                ? undefined
                : (sz) => ctx.onResizeEmbed?.({ from: abs, to: baseLine + endLine }, sz, spec),
              ctx.onEditEmbed === undefined || ctx.flatLine !== undefined
                ? undefined
                : () => ctx.onEditEmbed?.({ from: abs, to: baseLine + endLine }, spec),
              fragment('embed')
            )
          )
          continue
        }
      }

      // 公式围栏。没有渲染器就退回普通代码块 —— 帮助页 / AI 消息不该为公式拖进数学库。
      if (lang === 'math' && ctx.renderMath !== undefined) {
        out.push(
          <div
            className="md-math-block"
            key={k0}
            data-line={anchor(ctx, abs)}
            data-live-frag={fragment('math')}
          >
            {ctx.renderMath(code, true)}
            {mathEditButton({ from: abs, to: baseLine + endLine }, code, ctx)}
          </div>
        )
        continue
      }

      const fenceSlot = liveSlot(ctx, baseLine + startLine + 1)
      out.push(
        renderFenceExt(
          code,
          lang,
          k0,
          abs,
          ctx,
          fenceSlot,
          baseLine + startLine + 1,
          fragment('code')
        )
      )
      continue
    }

    // 块级公式 `$$`。围栏在前,所以代码块里的 `$$` 到不了这里。
    // 单行 `$$ tex $$` 直接渲染;多行收集到单独一行的闭合 `$$`;
    // 没闭合就按普通段落处理 —— 不能把后半篇静默吃掉。
    if (MATH_BLOCK_RE.test(line)) {
      const single = singleLineMath(line)
      const startLine = i
      const k0 = key()
      const abs = baseLine + startLine
      if (single !== null) {
        if (ctx.renderMath !== undefined) {
          out.push(
            <div
              className="md-math-block"
              key={k0}
              data-line={anchor(ctx, abs)}
              data-live-frag={blockFragment(ctx, 'math', abs, abs, startLine, startLine, fragmentSignature(line))}
            >
              {ctx.renderMath(single, true)}
              {mathEditButton({ from: abs, to: abs }, single, ctx)}
            </div>
          )
        } else {
          out.push(
            <p className="md-p md-math-literal" key={k0} data-line={anchor(ctx, abs)}>
              {line.trim()}
            </p>
          )
        }
        i++
        continue
      }
      const body: string[] = []
      let j = i + 1
      while (j < lines.length && !isMathClose(lines[j])) body.push(lines[j++])
      if (j < lines.length) {
        const tex = body.join('\n')
        if (ctx.renderMath !== undefined) {
          out.push(
            <div
              className="md-math-block"
              key={k0}
              data-line={anchor(ctx, abs)}
              data-live-frag={blockFragment(
                ctx,
                'math',
                abs,
                baseLine + j,
                startLine,
                j,
                fragmentSignature(line)
              )}
            >
              {ctx.renderMath(tex, true)}
              {mathEditButton({ from: abs, to: baseLine + j }, tex, ctx)}
            </div>
          )
        } else {
          out.push(
            <p className="md-p md-math-literal" key={k0} data-line={anchor(ctx, abs)}>
              {`$$\n${tex}\n$$`}
            </p>
          )
        }
        i = j + 1
        continue
      }
    }

    // 分隔线(必须在表格与列表之前:`---` 单独一行是 hr)
    if (HR_EXT_RE.test(line)) {
      out.push(<hr className="md-hr" key={key()} data-line={anchor(ctx, baseLine + i)} />)
      i++
      continue
    }

    const head = line.match(HEAD_EXT_RE)
    if (head) {
      const level = head[1].length
      const abs = baseLine + i
      const slot = liveSlot(ctx, abs)
      out.push(
        <div
          className={`md-h md-h${level}${slot !== null ? ' md-live-host' : ''}`}
          // 扩展模式才补语义:基础模式的 DOM 一字不改(帮助页/AI 消息的 CSS 依赖它)
          role="heading"
          aria-level={level}
          id={ctx.anchors ? slugifyHeading(head[2]) : undefined}
          data-line={anchor(ctx, abs)}
          data-live-root={liveRoot(ctx)}
          key={blockKey(abs)}
          ref={slot !== null ? bindLiveFocusHost : undefined}
        >
          {slot ?? renderInlineExt(parseInlineExt(head[2].replaceAll('​', ''), 0, abs), blockKey(abs), ctx)}
        </div>
      )
      i++
      continue
    }

    // 折叠块:<details> 里的内容照常按块渲染,<summary> 那行做折叠标题
    const dOpen = DETAILS_OPEN_RE.exec(line) ?? DETAILS_ONE_LINE_RE.exec(line)
    if (dOpen !== null) {
      const k0 = key()
      const startLine = i
      const oneLine = DETAILS_ONE_LINE_RE.exec(line)
      const summary: string[] = []
      if (oneLine !== null) summary.push(oneLine[2])
      i++
      if (oneLine === null && i < lines.length) {
        const sm = SUMMARY_RE.exec(lines[i])
        if (sm !== null) {
          summary.push(sm[1])
          i++
        }
      }
      /*
       * ⚠ 正文第一行在**原文档**里的下标,必须**数出来**,不能写死成 startLine + 1。
       * 折叠块有三种形态:`<details><summary>x</summary>`(一行)、`<details>` + 单独一行
       * `<summary>`(两行)、`<details>` 不带 summary(一行)—— 吃掉的行数不一样。
       * 写死 +1 的话,第二种(最常见的那种)会**整体差一行**:里面所有按行号回写的东西
       * (表格的列宽行高、双击改格子、任务勾选、媒体拖拽、图表)都会写到**上面一行**去。
       * 踩过:折叠块里的表格一拖列宽,源码就错乱。
       */
      const bodyLine = i
      const body: string[] = []
      while (i < lines.length && !DETAILS_CLOSE_RE.test(lines[i])) body.push(lines[i++])
      if (i < lines.length) i++
      const startOpen = dOpen[1] !== undefined
      out.push(
        <details
          className="md-details"
          key={k0}
          data-line={anchor(ctx, baseLine + startLine)}
          data-live-frag={blockFragment(
            ctx,
            'details',
            baseLine + startLine,
            baseLine + i - 1,
            startLine,
            i - 1,
            fragmentSignature(line)
          )}
          /*
           * ⚠ 不把 `open` 交给 React 当受控属性 —— 那样每次重渲染都会把它按回去,
           * 用户点了展不开。这里只在挂载时按源码里的 `<details open>` 设一次,
           * 之后完全交给浏览器原生行为。
           */
          ref={(el) => {
            if (el === null || el.dataset.openSeeded === '1') return
            el.dataset.openSeeded = '1'
            if (startOpen) el.open = true
          }}
        >
          <summary className="md-summary">
            {renderInlineExt(parseInlineExt(summary.join(' '), 0, baseLine + startLine), `${k0}-s`, ctx)}
          </summary>
          {/* 内容套一层 wrapper 再加内边距 —— 直接给子元素加会把 .md-list 自己的
              padding-left 覆盖掉,列表圆点会贴到边框上(提示块也是这么做的) */}
          <div className="md-details-body">
            {renderBlocks(body, `${k0}-d`, nestedCtx(ctx), baseLine + bodyLine, counter)}
          </div>
        </details>
      )
      continue
    }

    // 段落对齐包裹块:内容照常按块渲染,只是外面套一层 textAlign。
    // 未闭合就吃到结尾 —— 不静默丢掉后半篇。
    const alignOpen = alignOpenOf(line)
    if (alignOpen !== null) {
      const k0 = key()
      const startLine = i
      const body: string[] = []
      i++
      while (i < lines.length && !isAlignClose(lines[i], alignOpen.tag)) body.push(lines[i++])
      const closed = i < lines.length
      if (closed) i++
      const canEdit = closed && ctx.onEditAlign !== undefined && ctx.flatLine === undefined
      const editLabel = ctx.alignLabels?.edit ?? 'Edit'
      out.push(
        <div
          className="md-align"
          key={k0}
          data-line={anchor(ctx, baseLine + startLine)}
          data-live-frag={blockFragment(
            ctx,
            'align',
            baseLine + startLine,
            baseLine + i - 1,
            startLine,
            i - 1,
            fragmentSignature(line)
          )}
          style={{ textAlign: alignOpen.dir }}
        >
          {renderBlocks(body, `${k0}-al`, nestedCtx(ctx), baseLine + startLine + 1, counter)}
          {canEdit && (
            <button
              type="button"
              className="md-block-edit"
              title={editLabel}
              aria-label={editLabel}
              onClick={(e) => {
                e.preventDefault()
                e.stopPropagation()
                ctx.onEditAlign?.(
                  { from: baseLine + startLine, to: baseLine + i - 1 },
                  body.join('\n')
                )
              }}
            >
              <i className="fa-solid fa-pen" />
            </button>
          )}
        </div>
      )
      continue
    }

    if (isListLineAt(lines, i)) {
      const parsed = parseListExt(lines, i, baseLine)
      out.push(renderListExt(parsed.list, key(), nestedCtx(ctx)))
      i = parsed.next
      continue
    }

    if (QUOTE_EXT_RE.test(line)) {
      const startLine = i
      const body: string[] = []
      // 上一行还是引用里的段落文字时，下一行可以不带 `>` 继续(CommonMark 的惰性续行)。
      // 列表、围栏、标题这些块的开头不能这样续 —— 它们必须带 `>` 才算在引用里。
      let lazyOk = false
      while (i < lines.length) {
        const row = lines[i]
        if (QUOTE_EXT_RE.test(row)) {
          const content = row.replace(QUOTE_EXT_RE, '')
          body.push(content)
          lazyOk = content.trim() !== '' && !isBlockStartExt(content)
          i++
          continue
        }
        if (lazyOk && row.trim() !== '' && !isBlockStartExt(row, lines[i + 1])) {
          body.push(row)
          i++
          continue
        }
        break
      }
      const k0 = key()
      const callout = parseCallout(body[0] ?? '')
      if (callout !== null) {
        out.push(
          renderCalloutExt(callout.kind, callout.title, body.slice(1), k0, baseLine + startLine, ctx, counter)
        )
        continue
      }
      /*
       * 普通引用:正文**按块再走一遍渲染**,和提示块同一个做法 —— 于是里面可以有列表、
       * 代码块、表格、嵌套引用。
       *
       * 从前这里是把整段当**行内**文本输出(靠 `.md-quote` 的 `white-space: pre-wrap`
       * 保留换行),块级写法因此原样露出来:`- 甲` 就是字面的「减号 + 甲」,``` 也是字面的
       * 三个反引号。而列表圆点是画在**内容盒左边**的(outside),引用那 12px 内边距根本
       * 不够它落脚,短横线看着就快贴到左边框上了。
       */
      const abs = baseLine + startLine
      out.push(
        <blockquote className="md-quote" key={blockKey(abs)} data-line={anchor(ctx, abs)}>
          {renderBlocks(body, `${k0}-q`, nestedCtx(ctx), abs, counter)}
        </blockquote>
      )
      continue
    }

    if (line.trim() === '') {
      i++
      continue
    }

    if (isTableRow(line) && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const startLine = i
      const block = parseTableBlock(lines, i)
      i = block === null ? i + 2 : block.to + 1
      if (block === null) continue
      out.push(tableView(block, baseLine + startLine, null, key()))
      continue
    }

    const startLine = i
    const para: string[] = [line]
    i++
    while (i < lines.length && lines[i].trim() !== '' && !isBlockStartExt(lines[i], lines[i + 1], lines, i)) {
      para.push(lines[i++])
    }
    const abs = baseLine + startLine
    const slot = liveSlot(ctx, abs)
    out.push(
      <p className={slot !== null ? 'md-p md-live-host' : 'md-p'} key={blockKey(abs)} data-line={anchor(ctx, abs)} data-live-root={liveRoot(ctx)} ref={slot !== null ? bindLiveFocusHost : undefined}>
        {slot ?? renderInlineExt(parseInlineExt(para.join('\n'), 0, abs), key(), ctx)}
      </p>
    )
  }
  return out
}

function renderMarkdownExtended(src: string, keyPrefix: string, opts: MarkdownOptions): ReactNode[] {
  const ctx: ExtCtx = {
    anchors: opts.anchors === true,
    resolveImage: opts.resolveImage,
    onToggleTask: opts.onToggleTask,
    renderDiagram: opts.renderDiagram,
    renderService: opts.renderService,
    highlight: opts.highlight,
    calloutLabel: opts.calloutLabel,
    resolveEmbed: opts.resolveEmbed,
    onResizeMedia: opts.onResizeMedia,
    onResizeEmbed: opts.onResizeEmbed,
    onEditEmbed: opts.onEditEmbed,
    embedLabels: opts.embedLabels,
    onEditMath: opts.onEditMath,
    mathLabels: opts.mathLabels,
    onEditAlign: opts.onEditAlign,
    alignLabels: opts.alignLabels,
    copyCodeLabel: opts.copyCodeLabel,
    copyCodeDoneLabel: opts.copyCodeDoneLabel,
    // 表格编辑按行在 body 里定位。实时档一段一段重排时必须给整篇，
    // 否则收到的「整篇新正文」其实是这一段，会把整篇覆盖掉。
    body: opts.body ?? src,
    onEditTable: opts.onEditTable,
    tableLabels: opts.tableLabels,
    resolveWiki: opts.resolveWiki,
    onWikiClick: opts.onWikiClick,
    wikiLabels: opts.wikiLabels,
    renderMath: opts.renderMath,
    lineAnchors: opts.lineAnchors === true,
    liveLine: opts.liveLine,
    renderLive: opts.renderLive,
    fragmentScope: opts.fragmentScope,
    liveModules: opts.liveModules === true,
    singleClickTableEdit: opts.singleClickTableEdit === true
  }
  return renderBlocks(src.split('\n'), keyPrefix, ctx, opts.baseLine ?? 0, { k: 0 })
}

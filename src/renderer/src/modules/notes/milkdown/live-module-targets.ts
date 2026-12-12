// 实时档里「整块」的选中目标：图片 / 表格 / 图表 / 嵌入 / 对齐、折叠块、普通代码块、
// 行内图片。目标范围一律按当前 ProseMirror 文档算，不靠预览画的 DOM 反向推位置。
//
// 预览重画的块（media / table / html / fence）在 DOM 上带 `data-live-*`，id 里编码了
// 起始文档位置；其余模块是真节点，用 nodeDOM 找到节点视图后按元素包含关系匹配。
// 同一位置同时命中外层折叠块与内层代码 / 图片时，取范围更小的那个。

import type { Node as ProseNode } from '@milkdown/prose/model'
import { Selection } from '@milkdown/prose/state'
import type { EditorView } from '@milkdown/prose/view'
import {
  deleteFragmentFromBody,
  parseFragment,
  LIVE_FRAG_ATTR,
  type LiveFragment
} from '../../../lib/live-fragment'
import { DETAILS_BLOCK } from './live-details'
import {
  surfaceBlocksOf,
  type SurfaceBlocks,
  type SurfaceSource
} from './preview-surface'

export type ModuleKind =
  | 'media'
  | 'table'
  | 'align'
  | 'diagram'
  | 'embed'
  | 'math'
  | 'details'
  | 'quote'
  | 'code'
  | 'image'

export interface ModuleTarget {
  from: number
  to: number
  kind: ModuleKind
  /** 用来画选中框的节点视图 DOM。 */
  el: HTMLElement
  /** 非空 = 静态预览里的模块，按源码坐标删除，不走 ProseMirror 事务。 */
  frag?: LiveFragment
}

export interface ModuleSourceWriter {
  body(): string
  replaceBody(next: string): void
}

/**
 * 当前文档里的全部模块目标。每次文档变化重算一遍，数量很小。
 * `source` 必须与预览插件用同一份 body / prefixLines，`data-live-*` 的 id 才对得上。
 */
export function moduleTargets(view: EditorView, source: SurfaceSource): ModuleTarget[] {
  const doc = view.state.doc
  const runs = surfaceBlocksOf(doc, source)
  const out: ModuleTarget[] = []

  for (const el of Array.from(
    view.dom.querySelectorAll<HTMLElement>(
      '[data-live-media], [data-live-table], [data-live-html], [data-live-fence]'
    )
  )) {
    const target = widgetTargetOf(view, runs, el)
    if (target !== null) out.push(target)
  }

  const covered = (pos: number): boolean => {
    if (runs.html.some((run) => pos >= run.from && pos < run.to)) return true
    if (runs.media.some((run) => pos >= run.from && pos < run.to)) return true
    if (runs.tables.some((run) => pos >= run.from && pos < run.to)) return true
    if (
      runs.tables.some(
        (run) =>
          run.styleFrom !== undefined &&
          run.styleTo !== undefined &&
          pos >= run.styleFrom &&
          pos < run.styleTo
      )
    ) {
      return true
    }
    return runs.fences.some((run) => {
      const node = doc.nodeAt(run.from)
      return node !== null && pos >= run.from && pos < run.from + node.nodeSize
    })
  }

  doc.descendants((node, pos) => {
    // 引用块也是整块容器：悬停出框与角标，点角标删整段引用（含里面的表格 /
    // 图片等）。提示块同样是 blockquote，按同一种删除处理。
    const kind: ModuleKind | null =
      node.type.name === DETAILS_BLOCK
        ? 'details'
        : node.type.name === 'blockquote'
          ? 'quote'
          : node.type.name === 'code_block'
            ? 'code'
            : node.type.name === 'image'
              ? 'image'
              : null
    if (kind === null) return true
    if (covered(pos)) return true
    const el = view.nodeDOM(pos)
    if (!(el instanceof HTMLElement)) return true
    out.push({ from: pos, to: pos + node.nodeSize, kind, el })
    return true
  })

  // 静态预览里的模块（表格格子 / 对齐块）。这些不是 PM 节点，只能按
  // `data-live-frag` 里的源码坐标识别。只接受 React 渲染的 opaque widget
  // 子树里的注解，避免把注解放进 PM 直接管理的 DOM。
  const mediaSeen = new Map<string, number>()
  for (const el of Array.from(view.dom.querySelectorAll<HTMLElement>(`[${LIVE_FRAG_ATTR}]`))) {
    if (el.closest('[data-live-table], [data-live-html]') === null) continue
    const parsed = parseFragment(el.getAttribute(LIVE_FRAG_ATTR))
    if (parsed === null) continue
    let frag = parsed
    if (frag.media !== undefined) {
      const key = `${frag.line}\u0000${frag.media.src}`
      const occurrence = mediaSeen.get(key) ?? 0
      mediaSeen.set(key, occurrence + 1)
      frag = { ...frag, media: { ...frag.media, occurrence } }
    }
    out.push({ from: -1, to: -1, kind: frag.kind, el, frag })
  }

  return out
}

/**
 * 指针下的模块：包含该元素的**最内层**目标。
 *
 * 内层 widget / 片段在 DOM 上更深，天然压过外层表格 / 对齐块；
 * 点外层表头、框边、留白时只有外层包含指针，选的就是外层。
 * 同一元素同时有多条目标时取 PM 范围较小的那个。
 */
export function targetAtElement(
  targets: readonly ModuleTarget[],
  element: Element | null
): ModuleTarget | null {
  if (element === null) return null
  let best: ModuleTarget | null = null
  for (const target of targets) {
    if (!target.el.contains(element)) continue
    if (
      best === null ||
      domDepth(target.el) > domDepth(best.el) ||
      (target.el === best.el && rangeSize(target) < rangeSize(best))
    ) {
      best = target
    }
  }
  return best
}

/**
 * 悬停命中：指针必须落在**画框那层**（组件盒）里，包裹层的空白 / 行盒留白不算。
 *
 * 预览重画的 widget 外层是整宽的 `.md-live-*` 包裹 div，真正画 ring、响应缩放
 * `:hover` 的是里层组件盒（`.md-media-box` 等）。按包裹层判断时，图片旁边、
 * 定宽 PDF 旁边的空白也会被当成模块；这里收紧到组件盒，与缩放柄的触发区一致。
 * 点击选中仍用 `targetAtElement`（保留「点外围留白选外层」的宽松语义）。
 */
export function hoverTargetAt(
  targets: readonly ModuleTarget[],
  element: Element | null
): ModuleTarget | null {
  if (element === null) return null
  let best: ModuleTarget | null = null
  for (const target of targets) {
    // frame 一定是 target.el 的后代：先做 O(1) 粗筛，再查组件盒。
    if (!target.el.contains(element)) continue
    if (!hoverElementsOf(target).some((frame) => frame.contains(element))) continue
    if (
      best === null ||
      domDepth(target.el) > domDepth(best.el) ||
      (target.el === best.el && rangeSize(target) < rangeSize(best))
    ) {
      best = target
    }
  }
  return best
}

/**
 * 悬停出框的触发区：与缩放柄的 `:hover` 区一致。
 *
 * 多数组件把角柄画在组件盒里，盒子就是触发区；表格的角柄挂在
 * `.md-table-block` 上（`.md-table` 的兄弟节点，往右 / 下各让出新增条），
 * 所以整块都算 —— 否则指针落在右下角柄上时，角柄亮着而模块外框 / 角标
 * 却先收起，两套控件的显隐时机又对不上。
 */
function hoverElementsOf(target: ModuleTarget): HTMLElement[] {
  if (target.kind === 'table') {
    const block = frameElementOf(target).closest('.md-table-block')
    if (block instanceof HTMLElement) return [block]
  }
  return frameElementsOf(target)
}

function domDepth(el: Element): number {
  let depth = 0
  let node: Element | null = el
  while (node !== null) {
    depth += 1
    node = node.parentElement
  }
  return depth
}

function rangeSize(target: ModuleTarget): number {
  return target.frag !== undefined ? Number.MAX_SAFE_INTEGER : target.to - target.from
}

/**
 * 光标在文本块首 / 尾时紧挨着的模块。
 *
 * - Backspace：块首位置等于某个模块的 `to`；
 * - Delete：块尾位置等于某个模块的 `from`；
 * - 行内图片不用块边界：直接看同一个文本块里光标前后是不是图片节点。
 */
export function adjacentModule(
  view: EditorView,
  targets: readonly ModuleTarget[],
  direction: 'back' | 'forward'
): ModuleTarget | null {
  const { selection } = view.state
  if (!selection.empty) return null
  const $from = selection.$from
  if (!$from.parent.isTextblock) return null

  const inline =
    direction === 'back' ? $from.nodeBefore : $from.nodeAfter
  if (inline !== null && inline.type.name === 'image') {
    const from = direction === 'back' ? $from.pos - inline.nodeSize : $from.pos
    return (
      targets.find((target) => target.frag === undefined && target.kind === 'image' && target.from === from) ??
      null
    )
  }

  if (direction === 'back') {
    if ($from.parentOffset !== 0 || $from.depth === 0) return null
    const boundary = $from.before($from.depth)
    const target = targets.find((item) => item.frag === undefined && item.to === boundary) ?? null
    return target !== null && opensOnDelete(view, target, direction) ? target : null
  }

  if ($from.parentOffset !== $from.parent.content.size) return null
  const boundary = $from.after($from.depth)
  const target = targets.find((item) => item.frag === undefined && item.from === boundary) ?? null
  return target !== null && opensOnDelete(view, target, direction) ? target : null
}

/** 展开的折叠块不参与相邻删除：正文还开着，退格很可能是想改里面的字。 */
function opensOnDelete(
  view: EditorView,
  target: ModuleTarget,
  _direction: 'back' | 'forward'
): boolean {
  // 引用块里的段落本身就是可编辑的：在它前 / 后一段的边界按退格 / Delete，
  // 更可能是想合并段落，而不是连整段引用一起删。要删引用请点右上角角标。
  if (target.kind === 'quote') return false
  if (target.kind !== 'details') return true
  const node = view.state.doc.nodeAt(target.from)
  return node !== null && node.attrs.open !== true
}

/**
 * 真正画框的那层 DOM。缩放框的描边挂在里层（表格是 `.md-table`），
 * 目标元素本身可能只是外层包裹。悬停命中与画框都按这层算。
 */
export function frameElementsOf(target: ModuleTarget): HTMLElement[] {
  const collect = (selector: string): HTMLElement[] => {
    if (target.el.matches(selector)) return [target.el]
    const found = Array.from(target.el.querySelectorAll<HTMLElement>(selector))
    return found.length > 0 ? found : [target.el]
  }
  switch (target.kind) {
    case 'media':
    case 'image':
      // 图片地址解析失败时会降级成 chip，没有 media box 可挂。
      return collect('.md-media-box, .md-img-chip')
    case 'table':
      return collect('.md-table')
    case 'align':
      return collect('.md-align')
    case 'diagram':
      return collect('.md-diagram')
    case 'embed':
      return collect('.md-embed')
    case 'math':
      return collect('.md-math-block')
    case 'code':
      return collect('.md-code-block')
    case 'quote':
      return collect('.md-quote')
    default:
      return [target.el]
  }
}

export function frameElementOf(target: ModuleTarget): HTMLElement {
  return frameElementsOf(target)[0] ?? target.el
}

/** 删掉整个模块。只改 Markdown，不动 assets 里的文件。 */
export function deleteModule(
  view: EditorView,
  target: ModuleTarget,
  writer?: ModuleSourceWriter
): boolean {
  if (target.frag !== undefined) {
    if (writer === undefined) return false
    const next = deleteFragmentFromBody(writer.body(), target.frag)
    if (next === null) return false
    writer.replaceBody(next)
    view.focus()
    return true
  }
  const doc = view.state.doc
  if (target.from < 0 || target.to > doc.content.size || target.from >= target.to) return false
  const tr = view.state.tr.delete(target.from, target.to)
  const at = tr.doc.resolve(Math.min(target.from, tr.doc.content.size))
  tr.setSelection(Selection.near(at, -1))
  view.dispatch(tr.scrollIntoView())
  view.focus()
  return true
}

function widgetTargetOf(
  view: EditorView,
  runs: SurfaceBlocks,
  el: HTMLElement
): ModuleTarget | null {
  const doc = view.state.doc
  const media = el.dataset.liveMedia
  if (media !== undefined) {
    const run = runs.media.find((item) => item.id === media)
    const pos = run?.from ?? posOfId('media', media)
    if (pos === null) return null
    const node = doc.nodeAt(pos)
    const to = run?.to ?? (node === null ? null : pos + node.nodeSize)
    if (to === null || !hasNode(doc, pos) || to <= pos) return null
    return { from: pos, to, kind: 'media', el }
  }

  const table = el.dataset.liveTable
  if (table !== undefined) {
    const run = runs.tables.find((item) => item.id === table)
    const pos = run?.from ?? posOfId('table', table)
    if (pos === null) return null
    const node = doc.nodeAt(pos)
    const to = run?.to ?? (node === null ? null : pos + node.nodeSize)
    if (to === null || !hasNode(doc, pos) || to <= pos) return null
    return { from: run?.styleFrom ?? pos, to, kind: 'table', el }
  }

  const html = el.dataset.liveHtml
  if (html !== undefined) {
    const run = runs.html.find((item) => item.id === html)
    if (run === undefined) return null
    return { from: run.from, to: run.to, kind: 'align', el }
  }

  const fence = el.dataset.liveFence
  if (fence !== undefined) {
    const run = runs.fences.find((item) => item.id === fence)
    const pos = run?.from ?? posOfId('fence', fence)
    if (pos === null) return null
    const node = doc.nodeAt(pos)
    if (node === null) return null
    return { from: pos, to: pos + node.nodeSize, kind: fenceKind(run?.lang ?? '', node), el }
  }

  return null
}

function posOfId(prefix: 'media' | 'table' | 'html' | 'fence', id: string): number | null {
  const match = new RegExp(`^${prefix}-(\\d+)$`).exec(id)
  return match === null ? null : Number(match[1])
}

function hasNode(doc: ProseNode, pos: number): boolean {
  return doc.nodeAt(pos) !== null
}

function fenceKind(lang: string, node: ProseNode): ModuleKind {
  const info = String(lang || node.attrs.language || '').trim().toLowerCase()
  if (info === 'mermaid') return 'diagram'
  if (info === 'embed') return 'embed'
  if (info === 'math' || info === 'latex') return 'math'
  return 'code'
}

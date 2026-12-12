// 源码档才认的行内记号（高亮 / 上下标）在实时档里是带私有区记号的占位文字。
//
// 浮条要知道「选中的字外面正包着哪一种记号」，块命令也要把这层占位一起算进去，
// 否则在 `^文字^` 里再套 `~` 会写出 `^~文字~^`：预览会把它排成「上标里包着字面
// 波浪线」，实时档更是把整段 raw 当上标文字直接画出来。
//
// 这里只做位置换算，不碰样式；live-marks 与底栏命令共用同一份正则，避免两处漂移。

import type { Node as ProseNode } from '@milkdown/prose/model'
import { SOURCE_MARK } from './source-marks'

export type SourceSlotKind = 'm' | 'b' | 'p' | 'c'

export interface TextSlot {
  kind: SourceSlotKind
  raw: string
  /** 占位本身（含两侧记号）在这段文字里的起止。 */
  from: number
  to: number
  /** 里面那段真文字的起止。 */
  innerFrom: number
  innerTo: number
}

/** 文档里的一个占位：`doc*` 是绝对位置，其余是所在文字块里的偏移。 */
export interface DocSlot extends TextSlot {
  docFrom: number
  docTo: number
  docInnerFrom: number
  docInnerTo: number
}

export const SOURCE_SLOT_RE = new RegExp(
  `${SOURCE_MARK}([mbpc])(\\d+)${SOURCE_MARK}([\\s\\S]*?)${SOURCE_MARK}`,
  'g'
)

/** 一段块文字里的所有占位。 */
export function textSlotsOf(text: string): TextSlot[] {
  const out: TextSlot[] = []
  for (const match of text.matchAll(SOURCE_SLOT_RE)) {
    const index = match.index ?? 0
    const innerFrom = index + 3 + (match[2] ?? '').length
    const raw = match[3] ?? ''
    out.push({
      kind: match[1] as SourceSlotKind,
      raw,
      from: index,
      to: index + match[0].length,
      innerFrom,
      innerTo: innerFrom + raw.length
    })
  }
  return out
}

/** 一个文字块里「拼接文字偏移 ↔ 文档位置」的映射。 */
export interface TextChunk {
  /** 这段文字在文档里的起点。 */
  start: number
  /** 这段文字在整块拼接文字里的起止。 */
  from: number
  to: number
}

export interface TextMap {
  /** 块内容的起点（段落里第一个子节点之前）。 */
  base: number
  /** 块内容结束后的位置。 */
  end: number
  /** 块里所有文字节点的拼接。 */
  text: string
  chunks: TextChunk[]
}

/** 收集一个文字块里的 text 节点。非 text 节点（行内公式、图片、换行）在映射里是屏障。 */
export function textMapOf(parent: ProseNode, base: number): TextMap {
  const chunks: TextChunk[] = []
  let text = ''
  parent.descendants((child, offset) => {
    if (!child.isText) return
    const value = child.text ?? ''
    chunks.push({ start: base + offset, from: text.length, to: text.length + value.length })
    text += value
  })
  return { base, end: base + parent.content.size, text, chunks }
}

/**
 * 拼接文字偏移 → 文档位置。
 *
 * 偏移正好落在文字节点边界、中间又夹着行内公式 / 换行时，`end` 落在原子之前，
 * `start` 落在原子之后。slots 的终点用 `end`、起点用 `start`，范围才不会把
 * 相邻的原子一起吞掉。
 */
export function docPosIn(map: TextMap, offset: number, bias: 'start' | 'end' = 'start'): number {
  const { chunks } = map
  if (chunks.length === 0) return map.base
  const first = chunks[0]
  if (offset <= first.from) return first.start
  for (let i = 0; i < chunks.length; i += 1) {
    const chunk = chunks[i]
    if (offset < chunk.to) return chunk.start + Math.max(0, offset - chunk.from)
    if (offset === chunk.to) {
      const stop = chunk.start + (chunk.to - chunk.from)
      if (bias === 'end') return stop
      const next = chunks[i + 1]
      return next === undefined ? stop : next.start
    }
  }
  return map.end
}

/** 占位跨过了行内非文字节点：那种占位没法用连续装饰表示，调用方应跳过。 */
export function slotCrossesGap(map: TextMap, slot: TextSlot): boolean {
  return docPosIn(map, slot.to, 'end') - docPosIn(map, slot.from, 'start') !== slot.to - slot.from
}

/** 整篇文档里所有占位，位置已经换算成文档位置。跳过代码块与原始 HTML。 */
export function docSlotsOf(doc: ProseNode): DocSlot[] {
  const out: DocSlot[] = []
  doc.descendants((node, pos) => {
    const name = node.type.name
    if (name === 'code_block' || name === 'html' || name === 'hr') return false
    if (!node.isTextblock) return true
    const map = textMapOf(node, pos + 1)
    for (const slot of textSlotsOf(map.text)) {
      if (slotCrossesGap(map, slot)) continue
      out.push({
        ...slot,
        docFrom: docPosIn(map, slot.from, 'start'),
        docTo: docPosIn(map, slot.to, 'end'),
        docInnerFrom: docPosIn(map, slot.innerFrom, 'start'),
        docInnerTo: docPosIn(map, slot.innerTo, 'end')
      })
    }
    return false
  })
  return out
}

/** 位置是否严格落在某个占位看不见的记号里（占位的两侧边界不算）。 */
export function hiddenInteriorAt(
  slots: readonly DocSlot[],
  pos: number
): { slot: DocSlot; side: 'open' | 'close' } | null {
  for (const slot of slots) {
    if (pos > slot.docFrom && pos < slot.docInnerFrom) return { slot, side: 'open' }
    if (pos > slot.docInnerTo && pos < slot.docTo) return { slot, side: 'close' }
  }
  return null
}

/**
 * 占位在界面上实际显示的文字：去掉私有区记号和占位编号，保留原文。
 * 只用于从文档文字里取「人看得见的字」，不参与写回。
 */
export function shownText(text: string): string {
  if (!text.includes(SOURCE_MARK)) return text
  return text
    .replace(new RegExp(`${SOURCE_MARK}[mbpc]\\d+${SOURCE_MARK}`, 'g'), '')
    .split(SOURCE_MARK)
    .join('')
}

/**
 * 选区落在哪一个占位的**内层文字**里。只选中一部分也算。
 *
 * 拖选的端点经常落在两侧零宽的藏记号里：从字形左沿按下时，浏览器给的锚点
 * 就是开记号本身（`^` 与 inner 起点之间），从右沿抬起时同理落在闭记号里。
 * 只要求选区整体不越出这个占位、并且真的碰到里面的可见文字，端点停在记号里
 * 也算「选中的是这段上标 / 下标 / 高亮」；否则浮条不会亮，清除 / 换记号也会
 * 当成普通文字再套一层。
 */
export function slotAround(slots: readonly DocSlot[], from: number, to: number): DocSlot | null {
  const start = Math.min(from, to)
  const end = Math.max(from, to)
  if (end <= start) return null
  for (const slot of slots) {
    if (start < slot.docFrom || end > slot.docTo) continue
    if (start >= slot.docInnerTo || end <= slot.docInnerFrom) continue
    return slot
  }
  return null
}

/** 占位种类 ↔ 源码里的那一对记号。 */
export const SLOT_DELIMITERS: Record<'m' | 'b' | 'p', string> = {
  m: '==',
  b: '~',
  p: '^'
}

/** 浮条按钮的 wrap 记号 → 占位种类。不是这三种就返回 null。 */
export function slotKindOfDelimiter(before: string): 'm' | 'b' | 'p' | null {
  if (before === '==') return 'm'
  if (before === '~') return 'b'
  if (before === '^') return 'p'
  return null
}

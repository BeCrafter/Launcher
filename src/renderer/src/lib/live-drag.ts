// 实时档的块拖动。落点规则和源码档是同一套：指针越过目标块中线才换边，
// 松手后按「放到某块前/后」写回。几何按预览里带行号的块量，不读藏起来的源码区。

import { canDropBeside, isMarkdownBlockDraggable, resolveDropAnchor, type DropSlot, type MarkdownBlock } from './markdown-blocks'
import { locatorOf, type BlockMoveTarget } from './block-move'

export interface LiveDragAnchor {
  id: number
  top: number
  height: number
  block: MarkdownBlock
}

/** 能被拖到旁边的块，按预览里的位置排好。源块自己和它的子树不算落点。 */
export function liveDragAnchors(
  blocks: readonly MarkdownBlock[],
  lines: readonly string[],
  source: MarkdownBlock,
  boxOf: (from: number) => { top: number; bottom: number } | null
): LiveDragAnchor[] {
  const candidates = blocks
    .filter((block) => isMarkdownBlockDraggable(block) && block.kind !== 'frontmatter')
    .filter((block) => block.id !== source.id)
    .filter((block) => !(block.from >= source.from && block.to <= source.to))
    .filter((block) => canDropBeside(blocks, lines, source, block))
    .sort((a, b) => a.from - b.from)

  const placed: { block: MarkdownBlock; top: number; bottom: number }[] = []
  for (const block of candidates) {
    const box = boxOf(block.from)
    if (box !== null) placed.push({ block, top: box.top, bottom: box.bottom })
  }
  return placed.map((item, index) => {
    const next = placed[index + 1]
    const bottom = next === undefined ? item.bottom : next.top
    return { id: item.block.id, top: item.top, height: Math.max(1, bottom - item.top), block: item.block }
  })
}

/** 指针在视口里的 y，换算成这些锚点共用的坐标系后，落在哪一块的前或后。 */
export function liveDropAt(anchors: readonly LiveDragAnchor[], clientY: number, origin: number): DropSlot | null {
  return resolveDropAnchor(
    anchors.map((anchor) => ({ id: anchor.id, from: 0, to: 0, top: anchor.top - origin, height: anchor.height })),
    clientY - origin
  )
}

/** 落点提示线的视口 y。放在目标块的上边或下边。 */
export function liveDropLineY(anchors: readonly LiveDragAnchor[], slot: DropSlot): number | null {
  const anchor = anchors.find((item) => item.id === slot.targetId)
  if (anchor === undefined) return null
  return slot.before ? anchor.top : anchor.top + anchor.height
}

/** 松手时交给编辑器的移动目标。 */
export function liveMoveTarget(anchors: readonly LiveDragAnchor[], slot: DropSlot): BlockMoveTarget | null {
  const anchor = anchors.find((item) => item.id === slot.targetId)
  if (anchor === undefined) return null
  return { type: 'block', locator: locatorOf(anchor.block), before: slot.before }
}

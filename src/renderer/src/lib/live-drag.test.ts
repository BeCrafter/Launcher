import { describe, expect, it } from 'vitest'
import { parseMarkdownBlocks } from './markdown-blocks'
import { liveDragAnchors, liveDropAt, liveDropLineY, liveMoveTarget } from './live-drag'

describe('live drag', () => {
  const body = ['# 标题', '', '第一段。', '', '第二段。', '', '- 列表一项'].join('\n')
  const blocks = parseMarkdownBlocks(body)
  const lines = body.split('\n')
  const second = blocks.find((block) => lines[block.from] === '第二段。')
  const first = blocks.find((block) => lines[block.from] === '第一段。')
  if (second === undefined || first === undefined) throw new Error('fixture missing')

  const boxes = new Map<number, { top: number; bottom: number }>([
    [0, { top: 0, bottom: 28 }],
    [2, { top: 40, bottom: 68 }],
    [4, { top: 80, bottom: 108 }],
    [6, { top: 120, bottom: 148 }]
  ])

  it('drops a paragraph before the one above once the pointer crosses its middle', () => {
    const anchors = liveDragAnchors(blocks, lines, second, (from) => boxes.get(from) ?? null)
    expect(anchors.map((anchor) => anchor.block.from)).toEqual([0, 2, 6])
    const firstAnchor = anchors.find((anchor) => anchor.block.from === 2)
    if (firstAnchor === undefined) throw new Error('missing anchor')
    const mid = firstAnchor.top + firstAnchor.height / 2
    const above = liveDropAt(anchors, mid - 4, 0)
    const below = liveDropAt(anchors, mid + 4, 0)
    expect(above).toEqual({ targetId: first.id, before: true })
    // 越过中线之后不再停在这一块前面。下一块接得上时，落点就是下一块的前面。
    expect(below).not.toEqual(above)
    expect(below?.before).toBe(true)
  })

  it('draws the drop line on the target edge and names that block as the move target', () => {
    const anchors = liveDragAnchors(blocks, lines, second, (from) => boxes.get(from) ?? null)
    const slot = { targetId: first.id, before: true }
    expect(liveDropLineY(anchors, slot)).toBe(40)
    expect(liveMoveTarget(anchors, slot)).toEqual({
      type: 'block',
      locator: { from: 2, kind: 'paragraph' },
      before: true
    })
  })
})

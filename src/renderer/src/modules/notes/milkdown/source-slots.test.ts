// 文字块偏移 ↔ 文档位置的偏向，以及占位文字的可视还原。

import { describe, expect, it } from 'vitest'
import {
  docPosIn,
  hiddenInteriorAt,
  shownText,
  slotAround,
  slotCrossesGap,
  textSlotsOf,
  type DocSlot,
  type TextMap
} from './source-slots'
import { SOURCE_MARK } from './source-marks'

const M = SOURCE_MARK

/** 模拟 `^x^$a$后`：占位文字 `0..6`，行内公式占 `7..8`，最后一段文字 `8..9`。 */
const MAP: TextMap = {
  base: 0,
  end: 10,
  text: `ab${M}cd`,
  chunks: [
    { start: 1, from: 0, to: 2 },
    { start: 8, from: 2, to: 4 }
  ]
}

describe('source-slots:文字块映射', () => {
  it('文字块中间不受影响', () => {
    expect(docPosIn(MAP, 0, 'start')).toBe(1)
    expect(docPosIn(MAP, 1, 'end')).toBe(2)
    expect(docPosIn(MAP, 3, 'start')).toBe(9)
  })

  it('chunk 末尾的偏向：end 停在原子之前，start 落到原子之后', () => {
    expect(docPosIn(MAP, 2, 'end')).toBe(3)
    expect(docPosIn(MAP, 2, 'start')).toBe(8)
  })

  it('跨过行内原子的占位判为无效', () => {
    const spanning = { kind: 'p', raw: `b${M}cd`, from: 1, to: 4, innerFrom: 2, innerTo: 4 } as const
    expect(slotCrossesGap(MAP, spanning)).toBe(true)
    const inside = { kind: 'p', raw: 'ab', from: 0, to: 2, innerFrom: 0, innerTo: 2 } as const
    expect(slotCrossesGap(MAP, inside)).toBe(false)
  })

  it('超出文字长度的偏移落到块尾', () => {
    expect(docPosIn(MAP, 99, 'start')).toBe(10)
  })
})

describe('source-slots:占位解析与可视文字', () => {
  it('完整占位还原成原文', () => {
    expect(shownText(`${M}p1${M}2${M}`)).toBe('2')
    expect(shownText(`前后${M}m12${M}高${M}亮${M}尾`)).toBe('前后高亮尾')
  })

  it('历史残片里的孤立哨兵也去掉，普通文字不动', () => {
    expect(shownText(`m0${M}代码块${M}`)).toBe('m0代码块')
    expect(shownText('2' + M)).toBe('2')
    expect(shownText('普通 == 记号不动')).toBe('普通 == 记号不动')
  })

  it('正则仍能认出完整占位', () => {
    const slots = textSlotsOf(`${M}p1${M}2${M}`)
    expect(slots).toHaveLength(1)
    expect(slots[0]).toMatchObject({ kind: 'p', raw: '2', from: 0, innerFrom: 4, innerTo: 5 })
  })
})

describe('source-slots:隐藏记号内部位置', () => {
  const slot: DocSlot = {
    kind: 'p',
    raw: '2',
    from: 10,
    to: 15,
    innerFrom: 14,
    innerTo: 15,
    docFrom: 20,
    docTo: 25,
    docInnerFrom: 24,
    docInnerTo: 25
  }

  it('只认严格落在不可见记号之间的位置，边界不算', () => {
    expect(hiddenInteriorAt([slot], 21)).toEqual({ slot, side: 'open' })
    expect(hiddenInteriorAt([slot], 20)).toBeNull()
    expect(hiddenInteriorAt([slot], 24)).toBeNull()
    expect(hiddenInteriorAt([slot], 15)).toBeNull()
  })
})

describe('source-slots:选区落在占位里', () => {
  // `^上下^`：开记号 20..24，可见 `上下` 24..26，闭记号 26..27。
  const slot: DocSlot = {
    kind: 'p',
    raw: '上下',
    from: 10,
    to: 19,
    innerFrom: 14,
    innerTo: 16,
    docFrom: 20,
    docTo: 27,
    docInnerFrom: 24,
    docInnerTo: 26
  }

  it('整段可见文字、或其中一部分都算在里面', () => {
    expect(slotAround([slot], 24, 26)).toBe(slot)
    expect(slotAround([slot], 25, 26)).toBe(slot)
  })

  it('拖选端点停在两侧零宽的藏记号里也算（字形左右沿就是记号）', () => {
    // 从左沿按下：锚点落在开记号里；从右沿抬起：焦点落在闭记号里。
    expect(slotAround([slot], 23, 26)).toBe(slot)
    expect(slotAround([slot], 24, 27)).toBe(slot)
    expect(slotAround([slot], 23, 27)).toBe(slot)
    expect(slotAround([slot], 20, 26)).toBe(slot)
    // 反向拖选只是端点对调。
    expect(slotAround([slot], 27, 23)).toBe(slot)
  })

  it('越出占位、或只选中藏记号时不算', () => {
    expect(slotAround([slot], 19, 26)).toBeNull()
    expect(slotAround([slot], 24, 28)).toBeNull()
    expect(slotAround([slot], 20, 24)).toBeNull()
    expect(slotAround([slot], 26, 27)).toBeNull()
    expect(slotAround([slot], 25, 25)).toBeNull()
  })
})

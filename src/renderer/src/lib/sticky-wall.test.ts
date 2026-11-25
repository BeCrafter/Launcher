import { describe, expect, it } from 'vitest'
import {
  clampStickyViewport,
  desktopFirst,
  EMPTY_STICKY_ORDER,
  moveSticky,
  orderStickyIds,
  packStickyColumns,
  retainStickyMounted,
  stickySlotsInView,
  toggleStickyPin
} from './sticky-wall'

describe('orderStickyIds', () => {
  it('没有保存顺序时按列表顺序', () => {
    expect(orderStickyIds(['a', 'b', 'c'], EMPTY_STICKY_ORDER)).toEqual(['a', 'b', 'c'])
  })

  it('置顶在前，其余按保存顺序，新建的插到未置顶最前', () => {
    expect(
      orderStickyIds(['new', 'old', 'pin'], {
        pinned: ['pin', 'gone'],
        rest: ['old']
      })
    ).toEqual(['pin', 'new', 'old'])
  })

  it('置顶拾到最前，取消后回到未置顶最前', () => {
    const pinned = toggleStickyPin(['a', 'b'], { pinned: [], rest: ['a', 'b'] }, 'b')
    expect(orderStickyIds(['a', 'b'], pinned)).toEqual(['b', 'a'])
    const back = toggleStickyPin(['a', 'b'], pinned, 'b')
    expect(orderStickyIds(['a', 'b'], back)).toEqual(['b', 'a'])
    expect(back.pinned).toEqual([])
  })

  it('只在同一组里排，跨组不动', () => {
    const saved = { pinned: ['p1', 'p2'], rest: ['a', 'b'] }
    expect(moveSticky(['p1', 'p2', 'a', 'b'], saved, 'b', 2).rest).toEqual(['b', 'a'])
    expect(moveSticky(['p1', 'p2', 'a', 'b'], saved, 'a', 0)).toEqual({
      pinned: ['p1', 'p2'],
      rest: ['a', 'b']
    })
    expect(moveSticky(['p1', 'p2', 'a', 'b'], saved, 'p2', 0).pinned).toEqual(['p2', 'p1'])
  })

  it('正在桌面上的按原顺序抽到最前，不在这一列里的不算', () => {
    expect(desktopFirst(['p1', 'p2', 'a', 'b'], ['b', 'p2', 'gone'])).toEqual(['p2', 'b', 'p1', 'a'])
    expect(desktopFirst(['a', 'b'], [])).toEqual(['a', 'b'])
  })
})

describe('packStickyColumns', () => {
  it('两列时第三张矮卡回到较矮的第一列，顶边只比第一张底边多一个间隙', () => {
    const pack = packStickyColumns(494, [100, 300, 80])
    expect(pack.columns).toBe(2)
    expect(pack.cardWidth).toBe(240)
    expect(pack.slots.map((slot) => slot.column)).toEqual([0, 1, 0])
    expect(pack.slots[2]?.top).toBe(114)
    expect(pack.slots[2]?.left).toBe(0)
    expect(pack.height).toBe(300)
  })

  it('宽度不够两列时全部竖着堆', () => {
    const pack = packStickyColumns(200, [100, 300, 80])
    expect(pack.columns).toBe(1)
    expect(pack.cardWidth).toBe(200)
    expect(pack.slots.map((slot) => slot.top)).toEqual([0, 114, 428])
    expect(pack.height).toBe(508)
  })
})

describe('便签墙懒加载', () => {
  const tops = [0, 0, 335, 335, 670, 670, 1005, 1005, 1340, 1340, 1675, 1675, 2010, 2010, 2345, 2345]

  it('容器被内容撑到整面墙那么高时，视口仍按父级和窗口里较矮的算', () => {
    expect(clampStickyViewport(2666, 750, 800)).toBe(750)
    expect(clampStickyViewport(750, 800, 800)).toBe(750)
    expect(clampStickyViewport(2666, 2666, 800)).toBe(800)
    expect(clampStickyViewport(0, 0, 0)).toBe(800)
  })

  it('量过高度的多留一屏，再往下的不挂；没量过的不用这一屏', () => {
    const view = clampStickyViewport(2666, 750, 800)
    const visible = stickySlotsInView(
      tops,
      tops.map(() => true),
      0,
      view
    )
    expect(visible).toContain(0)
    expect(visible).toContain(8)
    expect(visible).not.toContain(10)
    expect(visible.length).toBeLessThan(tops.length)
    expect(stickySlotsInView([0, 200, 400, 600, 800], [false, false, false, false, false], 0, 500)).toEqual([
      0, 1, 2
    ])
    expect(stickySlotsInView([0], [true], 0, 0)).toEqual([])
  })

  it('还没往下滚时卸掉多挂的，滚过之后滚回来也不拆', () => {
    expect(retainStickyMounted(['a', 'b', 'c'], ['a'], false)).toEqual(['a'])
    expect(retainStickyMounted(['a', 'b'], ['a'], true)).toEqual(['a', 'b'])
    expect(retainStickyMounted(['a'], ['a', 'c'], true)).toEqual(['a', 'c'])
  })
})

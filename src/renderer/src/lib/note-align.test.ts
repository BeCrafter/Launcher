import { describe, expect, it } from 'vitest'
import { alignOf, findAlignRange, isAlignClose, isAlignOpen, setAlignBody, setBlockAlign } from './note-align'

describe('识别包裹行', () => {
  it('标签名不写死:div / p / span 等都按「标签 + align」识别', () => {
    expect(isAlignOpen('<div align="center">')).toBe(true)
    expect(isAlignOpen('<p align="right">')).toBe(true)
    expect(isAlignOpen('<span align="center">')).toBe(true)
    expect(isAlignOpen("<div align='left'>")).toBe(true)
    expect(isAlignOpen('  <div align="center">  ')).toBe(true)
  })

  it('别的东西一概不认(不解析 HTML)', () => {
    expect(isAlignOpen('<div class="x">')).toBe(false)
    expect(isAlignOpen('<div align="justify">')).toBe(false)
    expect(isAlignOpen('普通文字 <div align="center">')).toBe(false)
  })

  it('alignOf 读出方向', () => {
    expect(alignOf('<div align="center">')).toBe('center')
    expect(alignOf('<p align="RIGHT">')).toBe('right')
    expect(alignOf('<span align="left">')).toBe('left')
    expect(alignOf('随便一行')).toBeNull()
  })

  it('闭合行:不传标签时任意闭合都算,传了标签必须同名', () => {
    expect(isAlignClose('</div>')).toBe(true)
    expect(isAlignClose('</p>')).toBe(true)
    expect(isAlignClose('</span>')).toBe(true)
    expect(isAlignClose('</span>', 'span')).toBe(true)
    expect(isAlignClose('</div>', 'span')).toBe(false)
    expect(isAlignClose('</span>', 'div')).toBe(false)
  })
})

describe('setBlockAlign', () => {
  const BODY = ['前言', '', '这一行要居中', '', '后记'].join('\n')

  it('把选中的行包起来,前后各留一个空行', () => {
    expect(setBlockAlign(BODY, 2, 2, 'center')).toBe(
      ['前言', '', '<div align="center">', '', '这一行要居中', '', '</div>', '', '后记'].join('\n')
    )
  })

  it('**左对齐 = 只摘不包**(左对齐就是 Markdown 的默认)', () => {
    const wrapped = setBlockAlign(BODY, 2, 2, 'center')!
    const back = setBlockAlign(wrapped, 4, 4, 'left')!
    expect(back).toBe(BODY)
  })

  it('**反复换对齐不会套娃** —— 旧的包裹行会被摘掉', () => {
    const once = setBlockAlign(BODY, 2, 2, 'center')!
    const twice = setBlockAlign(once, 4, 4, 'right')!
    expect(twice.match(/<div align=/g)?.length).toBe(1)
    expect(twice).toContain('<div align="right">')
    expect(twice).not.toContain('center')
  })

  it('旧包裹用的是别的标签(span)也能识别并换成 div', () => {
    const body = ['<span align="center">', '', '甲', '', '</span>'].join('\n')
    const out = setBlockAlign(body, 2, 2, 'right')!
    expect(out).toBe(['<div align="right">', '', '甲', '', '</div>'].join('\n'))
  })

  it('多行一起包', () => {
    const body = ['甲', '乙', '丙'].join('\n')
    const out = setBlockAlign(body, 0, 2, 'right')!
    expect(out).toBe(['<div align="right">', '', '甲', '乙', '丙', '', '</div>'].join('\n'))
  })

  it('区间非法 → null(不猜)', () => {
    expect(setBlockAlign(BODY, 2, 99, 'center')).toBeNull()
    expect(setBlockAlign(BODY, -1, 2, 'center')).toBeNull()
    expect(setBlockAlign(BODY, 3, 2, 'center')).toBeNull()
  })

  it('前后文逐字节不变', () => {
    const out = setBlockAlign(BODY, 2, 2, 'center')!
    expect(out.startsWith('前言\n\n')).toBe(true)
    expect(out.endsWith('\n\n后记')).toBe(true)
  })

  it('幂等:同一段用同一个方向连做两次,结果相同', () => {
    const once = setBlockAlign(BODY, 2, 2, 'center')!
    const twice = setBlockAlign(once, 4, 4, 'center')!
    expect(twice).toBe(once)
  })

  describe('引用里的段落', () => {
    const QUOTE = ['> 引用第一行', '>', '> 引用第二行', '', '后面。'].join('\n')

    it('包裹行和空行都带 `> `,正文留在引用里', () => {
      expect(setBlockAlign(QUOTE, 0, 0, 'center')).toBe(
        [
          '> <div align="center">',
          '>',
          '> 引用第一行',
          '>',
          '> </div>',
          '>',
          '> 引用第二行',
          '',
          '后面。'
        ].join('\n')
      )
    })

    it('换方向认得出带前缀的旧包裹,不套娃', () => {
      const once = setBlockAlign(QUOTE, 0, 0, 'center')!
      const twice = setBlockAlign(once, 2, 2, 'right')!
      expect(twice.match(/<div align=/g)?.length).toBe(1)
      expect(twice).toContain('> <div align="right">')
      expect(twice).toContain('> </div>')
      expect(twice).not.toContain('center')
    })

    it('左对齐只摘掉包裹,原文逐字节回来', () => {
      const once = setBlockAlign(QUOTE, 0, 0, 'center')!
      expect(setBlockAlign(once, 2, 2, 'left')).toBe(QUOTE)
    })

    it('只有 `>` 的空行也算空行,不会把引用截断', () => {
      const once = setBlockAlign(QUOTE, 0, 0, 'center')!
      const twice = setBlockAlign(once, 2, 2, 'center')!
      expect(twice).toBe(once)
      // 引用外的空行不是引用的分隔行,不能加 `>`
      expect(twice).toContain('> </div>\n>\n> 引用第二行\n\n后面。')
    })
  })
})

describe('setAlignBody', () => {
  const BODY = ['前言', '', '<div align="center">', '', '原来的一段。', '', '</div>', '', '后记'].join('\n')

  it('只换标签之间那几行,开闭标签与前后文不动', () => {
    const out = setAlignBody(BODY, { from: 2, to: 6 }, '改过的一段。')!
    expect(out).toBe(
      ['前言', '', '<div align="center">', '改过的一段。', '</div>', '', '后记'].join('\n')
    )
  })

  it('多行内容逐行写进去', () => {
    const out = setAlignBody(BODY, { from: 2, to: 6 }, '甲\n\n乙')!
    expect(out).toContain('<div align="center">\n甲\n\n乙\n</div>')
  })

  it('引用里的对齐块,每行都带 `> ` 前缀', () => {
    const body = ['> <div align="center">', '>', '> 原来。', '>', '> </div>'].join('\n')
    const out = setAlignBody(body, { from: 0, to: 4 }, '改过。')!
    expect(out).toBe(['> <div align="center">', '> 改过。', '> </div>'].join('\n'))
  })

  it('区间对不上(不是同一个对齐块)→ null', () => {
    expect(setAlignBody(BODY, { from: 0, to: 6 }, '甲')).toBeNull()
    expect(setAlignBody(BODY, { from: 2, to: 4 }, '甲')).toBeNull()
    expect(setAlignBody(BODY, { from: 2, to: 99 }, '甲')).toBeNull()
  })
})

describe('findAlignRange', () => {
  const BODY = [
    '# 标题',
    '',
    '<div align="center">',
    '',
    '居中的一段。',
    '',
    '</div>',
    '',
    '普通的一段。'
  ].join('\n')

  it('提示区间本身对得上就直接用', () => {
    expect(findAlignRange(BODY, { from: 2, to: 6 }, '\n居中的一段。\n')).toEqual({ from: 2, to: 6 })
  })

  it('行号落后时按正文重新找', () => {
    expect(findAlignRange(BODY, { from: 0, to: 2 }, '\n居中的一段。\n')).toEqual({ from: 2, to: 6 })
  })

  it('多个同文块时取离提示最近的那个', () => {
    const twice = [BODY, '', '<div align="right">', '', '居中的一段。', '', '</div>'].join('\n')
    expect(findAlignRange(twice, { from: 0, to: 1 }, '\n居中的一段。\n')).toEqual({ from: 2, to: 6 })
    expect(findAlignRange(twice, { from: 9, to: 11 }, '\n居中的一段。\n')).toEqual({ from: 10, to: 14 })
  })

  it('正文对不上时返回 null,调用方退回原区间', () => {
    expect(findAlignRange(BODY, { from: 0, to: 1 }, '不存在的一段。')).toBeNull()
  })
})

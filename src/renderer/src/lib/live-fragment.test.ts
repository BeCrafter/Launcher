import { describe, expect, it } from 'vitest'
import {
  cellFragment,
  deleteFragmentFromBody,
  fragmentSignature,
  lineFragment,
  mediaFragment,
  parseFragment,
  type LiveFragment
} from './live-fragment'

describe('片段序列化', () => {
  it('整行片段 JSON 往返', () => {
    const value = lineFragment({ mode: 'line' }, 'diagram', 12, 15, '```mermaid')
    expect(value).toBeDefined()
    const frag = parseFragment(value!)
    expect(frag).toEqual({
      kind: 'diagram',
      line: 12,
      to: 15,
      sig: '```mermaid'
    })
  })

  it('cell 作用域生成表格格子片段', () => {
    const value = cellFragment(
      { mode: 'cell', line: 7, tableLine: 3, row: 2, col: 1 },
      'table',
      0,
      4,
      '\\| a \\|'
    )
    const frag = parseFragment(value!)
    expect(frag).toEqual({
      kind: 'table',
      line: 7,
      cell: { tableLine: 3, row: 2, col: 1, segFrom: 0, segTo: 4 },
      sig: '\\| a \\|'
    })
  })

  it('行内媒体在 cell 里用物理行号', () => {
    const frag = parseFragment(
      mediaFragment({ mode: 'cell', line: 9, tableLine: 9, row: 0, col: 0 }, 'image', 99, 'a.png')!
    )
    expect(frag).toEqual({
      kind: 'image',
      line: 9,
      media: { src: 'a.png', occurrence: 0 }
    })
  })

  it('作用域不匹配时不生成', () => {
    expect(lineFragment({ mode: 'cell', line: 1, tableLine: 1, row: 0, col: 0 }, 'code', 1, 2)).toBe(
      undefined
    )
    expect(cellFragment({ mode: 'line' }, 'code', 0, 1)).toBe(undefined)
    expect(mediaFragment(undefined, 'image', 1, 'a.png')).toBe(undefined)
  })

  it('坏 JSON / 未知类型 / 负数行号一律拒绝', () => {
    expect(parseFragment(null)).toBeNull()
    expect(parseFragment('')).toBeNull()
    expect(parseFragment('{')).toBeNull()
    expect(parseFragment('{"k":"wat","l":1}')).toBeNull()
    expect(parseFragment('{"k":"code","l":-1}')).toBeNull()
    expect(parseFragment('{"k":"code","l":3,"t":2}')).toBeNull()
    expect(parseFragment('{"k":"code","l":3,"c":{"tl":0,"r":0,"c":0,"sf":2,"st":1}}')).toBeNull()
  })

  it('签名只保留开头', () => {
    const long = 'x'.repeat(300)
    expect(fragmentSignature(long)).toHaveLength(120)
    expect(fragmentSignature('   ')).toBe(undefined)
  })
})

describe('删除片段', () => {
  it('行内媒体按同文出现次序删', () => {
    const body = '甲 ![图](a.png) 乙 ![图](a.png) 丙'
    expect(deleteFragmentFromBody(body, { kind: 'image', line: 0, media: { src: 'a.png', occurrence: 0 } })).toBe(
      '甲  乙 ![图](a.png) 丙'
    )
    expect(deleteFragmentFromBody(body, { kind: 'image', line: 0, media: { src: 'a.png', occurrence: 1 } })).toBe(
      '甲 ![图](a.png) 乙  丙'
    )
  })

  it('行内媒体找不到 / 次序越界返回 null', () => {
    expect(deleteFragmentFromBody('甲', { kind: 'image', line: 0, media: { src: 'a.png', occurrence: 0 } })).toBeNull()
    expect(
      deleteFragmentFromBody('![图](a.png)', {
        kind: 'image',
        line: 0,
        media: { src: 'a.png', occurrence: 3 }
      })
    ).toBeNull()
    expect(deleteFragmentFromBody('![图](a.png)', { kind: 'image', line: 9, media: { src: 'a.png', occurrence: 0 } })).toBeNull()
  })

  it('格子中间段：保留首尾与其它 <br> 写法', () => {
    const body = '| 头 | x |\n| --- | --- |\n| 甲<br/>乙<br>丙 | y |'
    const next = deleteFragmentFromBody(body, {
      kind: 'code',
      line: 2,
      cell: { tableLine: 0, row: 1, col: 0, segFrom: 1, segTo: 1 }
    })
    expect(next).not.toBeNull()
    expect(next).toContain('甲<br>丙')
    expect(next).not.toContain('乙')
  })

  it('格子首段 / 末段删除后表格仍完整', () => {
    const body = '| 头 |\n| --- |\n| 甲<br>乙<br>丙 |\n'
    const first = deleteFragmentFromBody(body, {
      kind: 'code',
      line: 2,
      cell: { tableLine: 0, row: 1, col: 0, segFrom: 0, segTo: 0 }
    })
    expect(first).toContain('乙<br>丙')
    const last = deleteFragmentFromBody(body, {
      kind: 'code',
      line: 2,
      cell: { tableLine: 0, row: 1, col: 0, segFrom: 2, segTo: 2 }
    })
    expect(last).toContain('甲<br>乙')
  })

  it('引用里的表格：前缀与其它行都保留', () => {
    const body = '> | 甲 | 乙 |\n> | --- | --- |\n> | 1 | 2 |\n'
    const next = deleteFragmentFromBody(body, {
      kind: 'table',
      line: 2,
      cell: { tableLine: 0, row: 1, col: 0, segFrom: 0, segTo: 0 }
    })
    expect(next).not.toBeNull()
    expect(next).toContain('甲')
    expect(next!.split('\n').filter((line) => line !== '').every((line) => line.startsWith('>')))
      .toBe(true)
  })

  it('格子行 / 列 / 段越界返回 null', () => {
    const body = '| 甲 |\n| --- |\n| 1 |\n'
    const base = { kind: 'code' as const, line: 2, cell: { tableLine: 0, row: 1, col: 0, segFrom: 0, segTo: 0 } }
    expect(deleteFragmentFromBody(body, base)).not.toBeNull()
    expect(
      deleteFragmentFromBody(body, { ...base, cell: { ...base.cell, row: 4 } })
    ).toBeNull()
    expect(
      deleteFragmentFromBody(body, { ...base, cell: { ...base.cell, col: 3 } })
    ).toBeNull()
    expect(
      deleteFragmentFromBody(body, { ...base, cell: { ...base.cell, segFrom: 2, segTo: 2 } })
    ).toBeNull()
  })

  it('整行块：删掉围栏 / 折叠块 / 对齐块的全部行', () => {
    const body = '前\n\n```mermaid\ngraph TD\nA-->B\n```\n\n后\n'
    const next = deleteFragmentFromBody(body, {
      kind: 'diagram',
      line: 2,
      to: 5,
      sig: '```mermaid'
    })
    expect(next).toBe('前\n\n\n后\n')
  })

  it('签名漂移时拒绝，不猜', () => {
    const body = '前\n\n```bash\necho hi\n```\n'
    expect(
      deleteFragmentFromBody(body, { kind: 'code', line: 2, to: 4, sig: '```mermaid' })
    ).toBeNull()
    expect(deleteFragmentFromBody(body, { kind: 'code', line: 2, to: 99 })).toBeNull()
  })

  it('引用前缀不影响签名比较', () => {
    const body = '> <div align="center">\n>\n> 甲\n>\n> </div>\n'
    const next = deleteFragmentFromBody(body, {
      kind: 'align',
      line: 0,
      to: 4,
      sig: '<div align="center">'
    })
    expect(next).toBe('')
  })
})

describe('片段类型', () => {
  it('LiveFragment 允许没有 to / cell / media', () => {
    const frag: LiveFragment = { kind: 'align', line: 3 }
    expect(frag.line).toBe(3)
  })
})

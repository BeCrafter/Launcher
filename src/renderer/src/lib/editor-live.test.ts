import { describe, expect, it } from 'vitest'
import { codeCaretOffset } from './editor-live'

describe('codeCaretOffset(点击代码块预览 → 文档偏移)', () => {
  it('落在指定代码块的正文内部,不按整篇搜文本', () => {
    const lines = ['const a = 1', 'return a']
    // 第一行第 6 列:codeFrom + 6
    expect(codeCaretOffset(lines, { line: 0, column: 6 }, 100)).toBe(106)
    // 第二行第 3 列:codeFrom + 'const a = 1'.length + 1 + 3
    expect(codeCaretOffset(lines, { line: 1, column: 3 }, 100)).toBe(100 + 11 + 1 + 3)
  })

  it('内容完全相同的两个块,靠各自的 codeFrom 分开', () => {
    const lines = ['same', 'body']
    const first = codeCaretOffset(lines, { line: 1, column: 0 }, 10)
    const second = codeCaretOffset(lines, { line: 1, column: 0 }, 50)
    expect(first).toBe(15)
    expect(second).toBe(55)
    expect(first).not.toBe(second)
  })

  it('空围栏落到 codeFrom(闭合围栏行起点),列号不会越界', () => {
    expect(codeCaretOffset([''], { line: 0, column: 5 }, 42)).toBe(42)
  })

  it('列号超过行尾时夹到行尾;行号超过最后一行时夹到最后一行', () => {
    expect(codeCaretOffset(['ab'], { line: 0, column: 99 }, 0)).toBe(2)
    expect(codeCaretOffset(['ab', 'c'], { line: 9, column: 99 }, 0)).toBe(3 + 1)
  })
})

import { describe, expect, it } from 'vitest'
import { codeHitAt } from './quick-note-code-hit'

const lines = ['const a = 1', 'return a']

describe('便签代码块点击落点', () => {
  it('点在第一行文字上,落到这一行的字符', () => {
    expect(codeHitAt(lines, 6 + 8, 6 + 4, 8, 6, 18)).toEqual({ line: 0, column: 6 })
  })

  it('点在块下方的内边距,钳到最后一行而不是块外', () => {
    expect(codeHitAt(lines, 8, 6 + 18 * 2 + 20, 8, 6, 18)).toEqual({ line: 1, column: 0 })
  })

  it('点在块左边的内边距,钳到该行行首', () => {
    expect(codeHitAt(lines, 2, 6 + 18 + 4, 8, 6, 18)).toEqual({ line: 1, column: 0 })
  })

  it('空的围栏正文仍有一个落点', () => {
    expect(codeHitAt([''], 0, 0, 8, 6, 18)).toEqual({ line: 0, column: 0 })
  })
})

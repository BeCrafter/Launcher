import { describe, expect, it } from 'vitest'
import { applyLiveEdit, sourceOffsetFor, visibleOffsetFor } from './live-edit'
import type { LiveBlockSource } from './live-block'

function block(over: Partial<LiveBlockSource> & Pick<LiveBlockSource, 'text'>): LiveBlockSource {
  return { from: 2, to: 2, marker: '', ...over }
}

describe('caret offsets', () => {
  it('skips marker characters', () => {
    expect(sourceOffsetFor('**粗**体', 1)).toBe(3)
    expect(visibleOffsetFor('**粗**体', 3)).toBe(1)
  })
})

describe('applyLiveEdit', () => {
  it('keeps typing inside the same paragraph', () => {
    const edit = applyLiveEdit('上文\n\n第一段\n', block({ text: '第一段' }), '第一段甲', 4)
    expect(edit.text).toBe('第一段甲')
    expect(edit.nextFrom).toBeNull()
  })

  it('splits a paragraph on enter and leaves a blank line between', () => {
    const edit = applyLiveEdit('上文\n\n第一段\n', block({ text: '第一段' }), '第一\n段', 3)
    expect(edit.text).toBe('第一\n\n段')
    expect(edit.nextFrom).toBe(4)
  })

  it('keeps the heading marker and turns the next line into a paragraph', () => {
    const edit = applyLiveEdit('# 标题\n', block({ from: 0, to: 0, text: '标题', marker: '# ' }), '标题\n正文', 3)
    expect(edit.text).toBe('# 标题\n正文')
    expect(edit.nextFrom).toBe(1)
  })

  it('continues a list on enter', () => {
    const edit = applyLiveEdit('- 一项\n', block({ from: 0, to: 0, text: '一项', marker: '- ' }), '一项\n下一项', 3)
    expect(edit.text).toBe('- 一项\n- 下一项')
    expect(edit.nextFrom).toBe(1)
  })

  it('numbers the next ordered item', () => {
    const edit = applyLiveEdit('1. 甲\n', block({ from: 0, to: 0, text: '甲', marker: '1. ' }), '甲\n乙', 2)
    expect(edit.text).toBe('1. 甲\n2. 乙')
  })

  it('lifts an indented list item one level on backspace at the start', () => {
    const edit = applyLiveEdit('  - 一项\n', block({ from: 0, to: 0, text: '一项', marker: '  - ' }), '一项', 0)
    expect(edit.text).toBe('- 一项')
    expect(edit.nextFrom).toBe(0)
    expect(edit.structural).toBe(true)
  })

  it('turns a top-level list item into a paragraph on backspace at the start', () => {
    const edit = applyLiveEdit('- 一项\n', block({ from: 0, to: 0, text: '一项', marker: '- ' }), '一项', 0)
    expect(edit.text).toBe('一项')
    expect(edit.nextFrom).toBeNull()
    expect(edit.structural).toBe(true)
  })

  it('turns an empty list item into a blank line', () => {
    const edit = applyLiveEdit('- 一项\n', block({ from: 0, to: 0, text: '一项', marker: '- ' }), '\n', 0)
    expect(edit.text).toBe('')
    expect(edit.nextFrom).toBe(0)
  })

  it('splits a quoted paragraph the same way as a normal one, keeping the quote marker', () => {
    const edit = applyLiveEdit('> 引用\n', block({ from: 0, to: 0, text: '引用', marker: '> ' }), '引用\n续', 3)
    expect(edit.text).toBe('> 引用\n>\n> 续')
    expect(edit.nextFrom).toBe(2)
  })

  it('keeps a line break inside a code fence as one block', () => {
    const edit = applyLiveEdit('```\nconst a = 1\n```\n', block({ from: 1, to: 1, text: 'const a = 1', marker: '', plain: true }), 'const a = 1\nconst b = 2', 11)
    expect(edit).toEqual({ from: 1, to: 1, text: 'const a = 1\nconst b = 2', nextFrom: null })
  })
})

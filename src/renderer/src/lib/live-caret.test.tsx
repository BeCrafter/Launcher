import { describe, expect, it } from 'vitest'
import { caretOffsetAt, placeCaret, textareaCaretOffsetAt } from './live-caret'

function box(text: string): HTMLElement {
  const el = document.createElement('p')
  el.textContent = text
  document.body.append(el)
  return el
}

describe('caretOffsetAt', () => {
  it('counts characters before the point the browser resolves', () => {
    const el = box('abcdef')
    const node = el.firstChild as Text
    // jsdom 没有布局,点坐标给不出来。这里替它回答「这个点落在第 3 个字」。
    document.caretPositionFromPoint = () =>
      ({ offsetNode: node, offset: 3, getClientRect: () => null }) as CaretPosition
    expect(caretOffsetAt(el, 10, 10)).toBe(3)
    el.remove()
  })

  it('returns null when the point lands outside the block', () => {
    const el = box('abcdef')
    const other = document.createTextNode('别的')
    document.caretPositionFromPoint = () =>
      ({ offsetNode: other, offset: 0, getClientRect: () => null }) as CaretPosition
    expect(caretOffsetAt(el, 10, 10)).toBeNull()
    el.remove()
  })
})

describe('textareaCaretOffsetAt', () => {
  function area(value: string): HTMLTextAreaElement {
    const el = document.createElement('textarea')
    el.value = value
    document.body.append(el)
    return el
  }

  it('uses the character boundary the point resolves to, not the end', () => {
    const el = area('abcdef')
    document.caretPositionFromPoint = () =>
      ({ offsetNode: el, offset: 2, getClientRect: () => null }) as CaretPosition
    expect(textareaCaretOffsetAt(el, 10, 10)).toBe(2)
    el.remove()
  })

  it('returns null when the point lands on another node', () => {
    const el = area('abcdef')
    document.caretPositionFromPoint = () =>
      ({ offsetNode: document.body, offset: 0, getClientRect: () => null }) as CaretPosition
    expect(textareaCaretOffsetAt(el, 10, 10)).toBeNull()
    el.remove()
  })

  it('clamps an offset outside the value', () => {
    const el = area('abcd')
    document.caretPositionFromPoint = () =>
      ({ offsetNode: el, offset: 99, getClientRect: () => null }) as CaretPosition
    expect(textareaCaretOffsetAt(el, 10, 10)).toBe(4)
    document.caretPositionFromPoint = () =>
      ({ offsetNode: el, offset: -1, getClientRect: () => null }) as CaretPosition
    expect(textareaCaretOffsetAt(el, 10, 10)).toBe(0)
    el.remove()
  })
})

describe('placeCaret', () => {
  it('puts the caret at the given character, not at the end', () => {
    const el = box('abcdef')
    el.focus()
    placeCaret(el, 2)
    const sel = document.getSelection()
    expect(sel?.anchorOffset).toBe(2)
    expect(sel?.focusOffset).toBe(2)
    el.remove()
  })

  it('does not count a zero-width placeholder as a character', () => {
    const el = document.createElement('span')
    el.append('第一段。', document.createTextNode('​'))
    document.body.append(el)
    el.focus()
    placeCaret(el, 4)
    const sel = document.getSelection()
    const range = document.createRange()
    range.selectNodeContents(el)
    range.setEnd(sel?.anchorNode ?? el, sel?.anchorOffset ?? 0)
    expect(range.toString().replace(/​/g, '')).toBe('第一段。')
    el.remove()
  })
})

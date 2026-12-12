/** @vitest-environment jsdom */
import { describe, expect, it } from 'vitest'
import { fillLiveElement } from '../../lib/markdown'

describe('fillLiveElement', () => {
  it('puts the formatted text into the element', () => {
    const el = document.createElement('span')
    fillLiveElement(el, '**第一**段')
    expect(el.textContent).toBe('第一段')
    expect(el.querySelector('strong')?.textContent).toBe('第一')
  })

  it('keeps a caret place in an empty paragraph', () => {
    const el = document.createElement('span')
    fillLiveElement(el, '')
    expect(el.textContent).toBe('​')
  })
})

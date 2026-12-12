/** @vitest-environment jsdom */
import { describe, expect, it } from 'vitest'
import { liveMarkFor, rememberLiveSelection, selectionHasMark, toggleLiveMark } from './live-format'

function select(root: HTMLElement, start: number, end: number): Range {
  const node = root.firstChild
  if (node === null) throw new Error('no text')
  const range = document.createRange()
  range.setStart(node, start)
  range.setEnd(node, end)
  const sel = document.getSelection()
  sel?.removeAllRanges()
  sel?.addRange(range)
  return range
}

describe('liveMarkFor', () => {
  it('maps toolbar markers onto the tags the serializer already writes back', () => {
    expect(liveMarkFor('**')).toEqual({ tag: 'strong' })
    expect(liveMarkFor('*')).toEqual({ tag: 'em' })
    expect(liveMarkFor('~~')).toEqual({ tag: 'del' })
    expect(liveMarkFor('==')).toEqual({ tag: 'mark' })
    expect(liveMarkFor('`')).toEqual({ tag: 'code' })
    expect(liveMarkFor('[', '](https://)')).toEqual({ tag: 'a', href: 'https://' })
  })

  it('leaves block-level toolbar actions alone', () => {
    expect(liveMarkFor('## ')).toBeNull()
    expect(liveMarkFor('![', '](assets/)')).toBeNull()
  })
})

describe('toggleLiveMark', () => {
  it('wraps the selection in strong and a second time removes it', () => {
    document.body.innerHTML = '<span class="md-live">第一段正文。</span>'
    const live = document.querySelector('.md-live') as HTMLElement
    select(live, 0, 2)
    expect(toggleLiveMark({ tag: 'strong' })).toBe(true)
    const strong = live.querySelector('strong')
    expect(strong?.textContent).toBe('第一')
    const again = document.createRange()
    again.selectNodeContents(strong as HTMLElement)
    const sel = document.getSelection()
    sel?.removeAllRanges()
    sel?.addRange(again)
    expect(selectionHasMark(again, { tag: 'strong' })).toBe(true)
    expect(toggleLiveMark({ tag: 'strong' })).toBe(true)
    expect(live.querySelector('strong')).toBeNull()
    expect(live.textContent).toBe('第一段正文。')
  })

  it('wraps the selection as a link and leaves the address out of the link text', () => {
    document.body.innerHTML = '<span class="md-live">第一段正文。</span>'
    const live = document.querySelector('.md-live') as HTMLElement
    select(live, 0, 2)
    expect(toggleLiveMark({ tag: 'a', href: 'https://' })).toBe(true)
    const link = live.querySelector('a')
    expect(link?.textContent).toBe('第一')
    expect(link?.getAttribute('href')).toBe('https://')
    const field = live.querySelector('.md-live-href')
    expect(field?.textContent).toBe('https://')
    expect(live.contains(field?.parentElement === live ? field : null)).toBe(true)
    expect(link?.contains(field)).toBe(false)
  })

  it('uses the selection remembered before the toolbar click cleared it', () => {
    document.body.innerHTML = '<span class="md-live">第一段正文。</span>'
    const live = document.querySelector('.md-live') as HTMLElement
    select(live, 0, 2)
    rememberLiveSelection()
    document.getSelection()?.removeAllRanges()
    expect(toggleLiveMark({ tag: 'code' })).toBe(true)
    expect(live.querySelector('code')?.textContent).toBe('第一')
  })

  it('does nothing when the selection is not inside the live surface', () => {
    document.body.innerHTML = '<p>第一段</p>'
    const p = document.querySelector('p') as HTMLElement
    select(p, 0, 2)
    expect(toggleLiveMark({ tag: 'strong' })).toBe(false)
  })
})

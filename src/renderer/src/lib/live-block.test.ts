import { describe, expect, it } from 'vitest'
import { adjacentLiveLine, blankInsertLine, blankParagraphAt, liveBlockAt } from './live-block'

describe('liveBlockAt', () => {
  const body = ['# 标题', '', '第一段', '还是第一段', '', '- 一项', '', '> 引用'].join('\n')

  it('keeps the heading marker out of the edited text', () => {
    expect(liveBlockAt(body, 0)).toEqual({ from: 0, to: 0, text: '标题', marker: '# ' })
  })

  it('joins a paragraph and leaves the next block alone', () => {
    expect(liveBlockAt(body, 3)).toEqual({ from: 2, to: 3, text: '第一段\n还是第一段', marker: '' })
  })

  it('keeps the list marker out of the item text', () => {
    expect(liveBlockAt(body, 5)).toEqual({ from: 5, to: 5, text: '一项', marker: '- ' })
  })

  it('returns nothing for a blank line', () => {
    expect(liveBlockAt(body, 1)).toBeNull()
  })

  it('edits the body of a code fence and leaves the fence lines alone', () => {
    const fenced = ['一段', '```ts', 'const a = 1', 'const b = 2', '```', '另一段'].join('\n')
    expect(liveBlockAt(fenced, 1)).toBeNull()
    expect(liveBlockAt(fenced, 2)).toEqual({
      from: 2,
      to: 3,
      text: 'const a = 1\nconst b = 2',
      marker: '',
      plain: true
    })
    expect(liveBlockAt(fenced, 2)?.to).toBe(3)
    expect(liveBlockAt(fenced, 4)).toBeNull()
    expect(liveBlockAt(fenced, 5)?.text).toBe('另一段')
  })

  it('edits one paragraph inside a quote instead of the whole quote', () => {
    const quoted = ['> 第一段', '>', '> 第二段', '', '外面'].join('\n')
    expect(liveBlockAt(quoted, 0)).toEqual({ from: 0, to: 0, text: '第一段', marker: '> ' })
    expect(liveBlockAt(quoted, 2)).toEqual({ from: 2, to: 2, text: '第二段', marker: '> ' })
  })

  it('inserts a paragraph in the gap or after the last block', () => {
    const doc = ['# 标题', '', '第一段'].join('\n')
    expect(blankParagraphAt(doc, 1).text.replace(/​/g, '·')).toBe('\n·')
    expect(blankParagraphAt(doc, 3).text.replace(/​/g, '·')).toBe('\n·')
    expect(blankParagraphAt('', 0).text.replace(/​/g, '·')).toBe('·')
    expect(blankInsertLine(doc, 2, true)).toBe(1)
    expect(blankInsertLine(doc, 2, false)).toBe(3)
    expect(blankInsertLine(doc, 1, true)).toBe(1)

    const note = ['# 第一节', '', '第一节正文。', '', '## 第二节', '', '第二节正文。'].join('\n')
    const at = blankInsertLine(note, 4, true)
    const gap = blankParagraphAt(note, at)
    const lines = note.split('\n')
    lines.splice(gap.from, 0, ...gap.text.split('\n'))
    const fresh = lines.join('\n')
    const emptyAt = fresh.split('\n').findIndex((_line, index) => liveBlockAt(fresh, index)?.text === '' && liveBlockAt(fresh, index)?.marker === '')
    expect(emptyAt).toBeGreaterThan(0)
    expect(fresh.indexOf('第一节正文')).toBeLessThan(fresh.indexOf('## 第二节'))
    expect(fresh.split('\n').filter((line) => line === '').length).toBeGreaterThan(note.split('\n').filter((line) => line === '').length)
  })

  it('steps to the next editable block, skipping blanks and fence markers', () => {
    const doc = ['# 标题', '', '第一段', '', '```ts', 'const a = 1', '```', '', '- 一项'].join('\n')
    expect(adjacentLiveLine(doc, 0, 'next')).toBe(2)
    expect(adjacentLiveLine(doc, 2, 'next')).toBe(5)
    expect(adjacentLiveLine(doc, 5, 'next')).toBe(8)
    expect(adjacentLiveLine(doc, 8, 'next')).toBeNull()
    expect(adjacentLiveLine(doc, 8, 'prev')).toBe(5)
    expect(adjacentLiveLine(doc, 2, 'prev')).toBe(0)
  })

  it('edits a callout title without swallowing the callout marker', () => {
    const callout = ['> [!NOTE] 注意', '> 正文'].join('\n')
    expect(liveBlockAt(callout, 0)).toEqual({ from: 0, to: 0, text: '注意', marker: '> [!NOTE] ' })
    expect(liveBlockAt(callout, 1)).toEqual({ from: 1, to: 1, text: '正文', marker: '> ' })
  })
})

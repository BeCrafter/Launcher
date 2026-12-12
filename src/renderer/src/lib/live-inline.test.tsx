import { describe, expect, it } from 'vitest'
import { replaceLinesInBody, serializeLiveBlock } from './live-inline'

function el(html: string): HTMLElement {
  const root = document.createElement('div')
  root.innerHTML = html
  return root
}

describe('serializeLiveBlock', () => {
  it('turns a plain paragraph back into text', () => {
    expect(serializeLiveBlock(el('第一段'), { marker: '' })).toBe('第一段')
  })

  it('keeps the heading marker outside the edited text', () => {
    expect(serializeLiveBlock(el('标题'), { marker: '## ' })).toBe('## 标题')
  })

  it('normalizes marks that were edited', () => {
    expect(serializeLiveBlock(el('<strong>粗</strong>和<em>斜</em>和<code>码</code>'), { marker: '' })).toBe(
      '**粗**和*斜*和`码`'
    )
    expect(serializeLiveBlock(el('<del>删</del>'), { marker: '' })).toBe('~~删~~')
  })

  it('writes a link back as markdown', () => {
    expect(serializeLiveBlock(el('<a href="https://example.com">文字</a>'), { marker: '' })).toBe(
      '[文字](https://example.com)'
    )
  })

  it('keeps the list marker and does not let the item text swallow it', () => {
    expect(serializeLiveBlock(el('一项'), { marker: '- ' })).toBe('- 一项')
  })

  it('escapes marker characters the user typed', () => {
    expect(serializeLiveBlock(el('a * b'), { marker: '' })).toBe('a \\* b')
  })

  it('drops the zero-width placeholder once the paragraph has text', () => {
    expect(serializeLiveBlock(el('​文末一段'), { marker: '' })).toBe('文末一段')
  })

})

describe('replaceLinesInBody', () => {
  it('replaces one block and leaves the other lines alone', () => {
    const body = '# 标题\n\n第一段\n\n第二段'
    expect(replaceLinesInBody(body, 2, 2, '改过的第一段')).toBe('# 标题\n\n改过的第一段\n\n第二段')
  })

  it('keeps the heading hashes when only the heading text changes', () => {
    expect(replaceLinesInBody('# 旧\n\n段', 0, 0, '# 新')).toBe('# 新\n\n段')
  })
})

import { describe, expect, it } from 'vitest'
import { joinNote, splitNote } from './frontmatter'

describe('splitNote', () => {
  it('没有前言时整篇都是正文', () => {
    expect(splitNote('# 标题\n\n正文')).toEqual({ prefix: '', body: '# 标题\n\n正文' })
  })

  it('前言原样接回去，未知键不动', () => {
    const text = '---\ntitle: 甲\ncustom: 保留\n---\n# 标题\n'
    const parts = splitNote(text)
    expect(parts.body).toBe('# 标题\n')
    expect(joinNote(parts.prefix, parts.body)).toBe(text)
    expect(parts.prefix).toContain('custom: 保留')
  })

  it('结束围栏是 ... 时也原样接回去', () => {
    const text = '---\ntitle: 甲\n...\n正文'
    const parts = splitNote(text)
    expect(parts.body).toBe('正文')
    expect(joinNote(parts.prefix, '改过')).toBe('---\ntitle: 甲\n...\n改过')
  })

  it('没闭合的前言整段当正文', () => {
    const text = '---\ntitle: 甲\n正文'
    expect(splitNote(text)).toEqual({ prefix: '', body: text })
  })
})

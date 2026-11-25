import { describe, expect, it } from 'vitest'
import type { NoteMeta, NoteLink } from '@shared/notes'
import { BACKLINK_ROW_MAX, collectBacklinks } from './note-backlinks'

function meta(id: string, title: string, links?: NoteLink[], updated = ''): NoteMeta {
  return {
    id,
    title,
    created: '',
    updated,
    tags: [],
    pinned: false,
    refs: [],
    excerpt: '',
    ...(links !== undefined ? { links } : {}),
    mtimeMs: 0,
    size: 0,
    frontmatterIssues: [],
    refsUnparsed: false,
    opaque: false
  }
}

const link = (target: string, snippet = ''): NoteLink => ({ target, snippet })
const sourcesOf = (notes: NoteMeta[], currentId: string) =>
  collectBacklinks(notes, currentId).sources

describe('collectBacklinks', () => {
  it('列出链接到当前笔记的来源与摘要', () => {
    const notes = [
      meta('hub', '中心'),
      meta('a', '来源甲', [link('中心', '见 [[中心]]')]),
      meta('b', '来源乙', [link('中心', '[[中心|别名]] 也说了一遍')])
    ]
    expect(collectBacklinks(notes, 'hub')).toEqual({
      total: 2,
      sources: [
        { id: 'a', title: '来源甲', snippet: '见 [[中心]]' },
        { id: 'b', title: '来源乙', snippet: '[[中心|别名]] 也说了一遍' }
      ]
    })
  })

  it('自链、未解析、指向别篇的都不算', () => {
    const notes = [
      meta('中心', '中心'),
      meta('自链', '自链', [link('自链')]),
      meta('断链', '断链', [link('不存在的笔记')]),
      meta('别篇', '别篇', [link('另一篇')]),
      meta('另一篇', '另一篇')
    ]
    expect(collectBacklinks(notes, '中心')).toEqual({ total: 0, sources: [] })
  })

  it('按标题、文件名解析,和点击链接同一套规则', () => {
    // 标题命中
    const byTitle = [
      meta('docs/中心', '中心'),
      meta('source', '来源', [link('中心', '见 [[中心]]')])
    ]
    expect(sourcesOf(byTitle, 'docs/中心')).toEqual([
      { id: 'source', title: '来源', snippet: '见 [[中心]]' }
    ])
    // 文件名兜底:链接写的是 hub,当前笔记标题是「枢纽」
    const byBase = [meta('docs/hub', '枢纽'), meta('source', '来源', [link('hub')])]
    expect(sourcesOf(byBase, 'docs/hub').map((s) => s.id)).toEqual(['source'])
  })

  it('同一来源的多个链接只出一行,取第一条命中的摘要', () => {
    const notes = [
      meta('中心', '中心'),
      meta('来源', '来源', [link('别处', '第一条'), link('中心', '第一条'), link('中心#小节', '第二条')])
    ]
    expect(sourcesOf(notes, '中心')).toEqual([
      { id: '来源', title: '来源', snippet: '第一条' }
    ])
  })

  it('按 updated 倒序,再按 id 稳定排序', () => {
    const notes = [
      meta('hub', '中心'),
      meta('old', '旧', [link('中心')], '2026-01-01T00:00:00+08:00'),
      meta('new', '新', [link('中心')], '2026-02-01T00:00:00+08:00'),
      meta('beta', '乙', [link('中心')]),
      meta('alpha', '甲', [link('中心')])
    ]
    expect(sourcesOf(notes, 'hub').map((s) => s.id)).toEqual(['new', 'old', 'alpha', 'beta'])
  })

  it('没有来源、currentId 为空时返回空', () => {
    expect(collectBacklinks([meta('hub', '中心')], 'hub')).toEqual({ total: 0, sources: [] })
    expect(collectBacklinks([meta('A', 'A', [link('B')]), meta('B', 'B')], '')).toEqual({
      total: 0,
      sources: []
    })
  })

  it('超过 BACKLINK_ROW_MAX 时只渲染这么多行,总数仍是真的', () => {
    const notes = [meta('hub', '中心')]
    for (let i = 0; i < BACKLINK_ROW_MAX + 5; i += 1) {
      notes.push(meta(`source-${i}`, `来源${i}`, [link('中心')]))
    }
    const listing = collectBacklinks(notes, 'hub')
    expect(listing.sources).toHaveLength(BACKLINK_ROW_MAX)
    expect(listing.total).toBe(BACKLINK_ROW_MAX + 5)
  })
})

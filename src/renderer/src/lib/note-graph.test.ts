import { describe, expect, it } from 'vitest'
import type { NoteLink, NoteMeta } from '@shared/notes'
import { buildNoteGraph } from './note-graph'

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

const link = (target: string): NoteLink => ({ target, snippet: '' })
const ids = (notes: { id: string }[]): string[] => notes.map((note) => note.id)

describe('buildNoteGraph', () => {
  it('1 跳同时收出链与入链,并标出双向关系', () => {
    const notes = [
      meta('hub', '中心', [link('甲'), link('乙')]),
      meta('甲', '甲', [link('中心')]),
      meta('乙', '乙'),
      meta('丙', '丙', [link('中心')])
    ]
    const graph = buildNoteGraph(notes, 'hub', 1)
    expect(graph).not.toBeNull()
    expect(ids(graph!.nodes).sort()).toEqual(['丙', '乙', '甲'].sort())
    expect(graph!.nodes.find((node) => node.id === '甲')?.rel).toBe('both')
    expect(graph!.nodes.find((node) => node.id === '乙')?.rel).toBe('out')
    expect(graph!.nodes.find((node) => node.id === '丙')?.rel).toBe('in')
    expect(graph!.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ from: 'hub', to: '甲', near: true }),
        expect.objectContaining({ from: '甲', to: 'hub', near: true }),
        expect.objectContaining({ from: 'hub', to: '乙', near: true }),
        expect.objectContaining({ from: '丙', to: 'hub', near: true })
      ])
    )
  })

  it('2 跳补上邻居的邻居,但不重复 1 跳或中心', () => {
    const notes = [
      meta('hub', '中心', [link('甲')]),
      meta('甲', '甲', [link('乙'), link('中心')]),
      meta('乙', '乙', [link('丙')]),
      meta('丙', '丙')
    ]
    const graph = buildNoteGraph(notes, 'hub', 2)
    expect(ids(graph!.nodes)).toEqual(['甲', '乙'])
    expect(graph!.nodes.find((node) => node.id === '乙')?.depth).toBe(2)
    expect(graph!.nodes.find((node) => node.id === '乙')?.rel).toBe('link')
    expect(graph!.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ from: '甲', to: '乙', near: false })
      ])
    )
    // 丙 在 3 跳,不出现
    expect(ids(graph!.nodes)).not.toContain('丙')
  })

  it('自链、未解析链接与围栏链接都不画;未解析只计数', () => {
    const notes = [
      meta('hub', '中心', [link('中心'), link('不存在的笔记'), link('甲')]),
      meta('甲', '甲')
    ]
    const graph = buildNoteGraph(notes, 'hub', 2)
    expect(ids(graph!.nodes)).toEqual(['甲'])
    expect(graph!.unresolved).toBe(1)
    expect(graph!.edges).toEqual([expect.objectContaining({ from: 'hub', to: '甲' })])
  })

  it('按上限截断:1 跳优先,再按最近更新补 2 跳', () => {
    const notes = [
      meta('hub', '中心', [link('d0'), link('d1'), link('d2')]),
      meta('d0', 'd0', [link('deep')], '2026-02-03T00:00:00'),
      meta('d1', 'd1', undefined, '2026-02-02T00:00:00'),
      meta('d2', 'd2', undefined, '2026-02-01T00:00:00'),
      meta('deep', '深', undefined, '2026-12-01T00:00:00')
    ]
    const graph = buildNoteGraph(notes, 'hub', 2, 2)
    expect(graph!.nodes).toHaveLength(2)
    expect(graph!.nodes.every((node) => node.depth === 1)).toBe(true)
    expect(graph!.hidden).toBe(1)
  })

  it('当前笔记不存在或 id 为空时返回 null', () => {
    expect(buildNoteGraph([meta('a', 'A')], 'missing', 1)).toBeNull()
    expect(buildNoteGraph([meta('a', 'A')], '', 1)).toBeNull()
  })

  it('循环关系不会无限扩散,边去重', () => {
    const notes = [
      meta('hub', '中心', [link('甲')]),
      meta('甲', '甲', [link('乙')]),
      meta('乙', '乙', [link('甲'), link('中心')])
    ]
    const graph = buildNoteGraph(notes, 'hub', 2)
    expect(ids(graph!.nodes).sort()).toEqual(['乙', '甲'])
    const keys = graph!.edges.map((edge) => `${edge.from}->${edge.to}`)
    expect(new Set(keys).size).toBe(keys.length)
  })
})

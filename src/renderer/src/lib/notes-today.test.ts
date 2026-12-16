import { describe, expect, it } from 'vitest'
import type { NoteMeta } from '@shared/notes'
import { collectToday, taskProgressOf } from './notes-today'

function meta(id: string, over: Partial<NoteMeta> = {}): NoteMeta {
  return {
    id,
    title: id.slice(id.lastIndexOf('/') + 1),
    created: '2026-01-01T10:00:00',
    updated: '2026-01-01T10:00:00',
    tags: [],
    pinned: false,
    refs: [],
    excerpt: '',
    mtimeMs: 0,
    size: 0,
    frontmatterIssues: [],
    refsUnparsed: false,
    opaque: false,
    ...over
  }
}

const TODAY = '2026-03-10'

describe('collectToday', () => {
  it('按文件名与 date 属性归入今天', () => {
    const notes = [
      meta('日记/2026-03-10'),
      meta('周会', { date: '2026-03-10' }),
      meta('别的')
    ]
    const m = collectToday(notes, TODAY)
    expect(m.today).toBe(TODAY)
    expect(m.todayNotes.map((n) => n.id).sort()).toEqual(['周会', '日记/2026-03-10'])
  })

  it('逾期只收「日期早于今天且任务未完成」', () => {
    const notes = [
      meta('a/2026-03-01', { tasks: { done: 1, total: 3 } }),
      meta('b/2026-03-02', { tasks: { done: 2, total: 2 } }),
      meta('c/2026-03-03'),
      meta('d/2026-03-15', { tasks: { done: 0, total: 2 } })
    ]
    const m = collectToday(notes, TODAY)
    expect(m.overdue.map((n) => n.id)).toEqual(['a/2026-03-01'])
    expect(m.upcoming.map((n) => n.id)).toEqual(['d/2026-03-15'])
  })

  it('接下来 7 天含第 7 天，不含第 8 天', () => {
    const notes = [
      meta('a/2026-03-11'),
      meta('b/2026-03-17'),
      meta('c/2026-03-18')
    ]
    const m = collectToday(notes, TODAY)
    expect(m.upcoming.map((n) => n.id)).toEqual(['a/2026-03-11', 'b/2026-03-17'])
  })

  it('逾期与接下来的排序按日期升序，同日按更新时间倒序', () => {
    const notes = [
      meta('a/2026-03-01', { tasks: { done: 0, total: 1 } }),
      meta('b/2026-02-01', { tasks: { done: 0, total: 1 } }),
      meta('c/2026-03-12', { updated: '2026-03-09T10:00:00' }),
      meta('d/2026-03-12', { updated: '2026-03-10T10:00:00' })
    ]
    const m = collectToday(notes, TODAY)
    expect(m.overdue.map((n) => n.id)).toEqual(['b/2026-02-01', 'a/2026-03-01'])
    expect(m.upcoming.map((n) => n.id)).toEqual(['d/2026-03-12', 'c/2026-03-12'])
  })

  it('最近编辑去重、按更新时间倒序、最多 6 篇', () => {
    const notes = Array.from({ length: 10 }, (_, i) =>
      meta(`n${i}.md`, { updated: `2026-03-0${i % 9 + 1}T10:00:00` })
    )
    notes.push(meta('today', { updated: '2026-03-10T23:00:00', date: '2026-03-10' }))
    const m = collectToday(notes, TODAY)
    expect(m.recent).toHaveLength(6)
    expect(m.recent.some((n) => n.id === 'today')).toBe(false)
    const times = m.recent.map((n) => n.updated)
    expect([...times].sort().reverse()).toEqual(times)
  })

  it('没有日期的笔记只进最近编辑', () => {
    const m = collectToday([meta('plain')], TODAY)
    expect(m.todayNotes).toEqual([])
    expect(m.overdue).toEqual([])
    expect(m.upcoming).toEqual([])
    expect(m.recent.map((n) => n.id)).toEqual(['plain'])
  })
})

describe('taskProgressOf', () => {
  it('没有任务或任务数为 0 时返回 null', () => {
    expect(taskProgressOf(meta('a'))).toBeNull()
    expect(taskProgressOf(meta('b', { tasks: { done: 0, total: 0 } }))).toBeNull()
  })
  it('有任务时原样返回', () => {
    expect(taskProgressOf(meta('c', { tasks: { done: 1, total: 2 } }))).toEqual({
      done: 1,
      total: 2
    })
  })
})

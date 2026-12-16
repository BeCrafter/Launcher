import { describe, expect, it } from 'vitest'
import type { NoteMeta } from '@shared/notes'
import {
  EMPTY_FILTER,
  filterViewNotes,
  groupNotesForKanban,
  propertyFacets,
  propertyValueOf,
  sortViewNotes,
  type ViewFilter
} from './notes-views'

function note(id: string, over: Partial<NoteMeta> = {}): NoteMeta {
  return {
    id,
    title: id,
    created: '2026-01-01T08:00:00+08:00',
    updated: '2026-01-01T08:00:00+08:00',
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

const filter = (over: Partial<ViewFilter> = {}): ViewFilter => ({ ...EMPTY_FILTER, ...over })

describe('propertyFacets', () => {
  it('按出现篇数排键,按出现次数排值;空值不收录', () => {
    const notes = [
      note('a', { properties: { status: '待办', priority: 'high' } }),
      note('b', { properties: { status: '待办' } }),
      note('c', { properties: { status: '进行中', priority: '' } })
    ]
    const facets = propertyFacets(notes)
    expect(facets.map((f) => f.key)).toEqual(['status', 'priority'])
    expect(facets[0]).toMatchObject({ count: 3 })
    expect(facets[0].values).toEqual([
      { value: '待办', count: 2 },
      { value: '进行中', count: 1 }
    ])
    expect(facets[1]).toMatchObject({ count: 1 })
    expect(facets[1].values).toEqual([{ value: 'high', count: 1 }])
  })

  it('同数时键名升序;没有 properties 的笔记跳过', () => {
    const facets = propertyFacets([
      note('a', { properties: { zzz: '1', aaa: '2' } }),
      note('b')
    ])
    expect(facets.map((f) => f.key)).toEqual(['aaa', 'zzz'])
  })
})

describe('propertyValueOf', () => {
  it('缺失 / 空白都是 null,有值去首尾空白', () => {
    const n = note('a', { properties: { status: '  待办 ' } })
    expect(propertyValueOf(n, 'status')).toBe('待办')
    expect(propertyValueOf(n, 'missing')).toBeNull()
    expect(propertyValueOf(note('b'), 'status')).toBeNull()
  })
})

describe('filterViewNotes', () => {
  const notes = [
    note('工作/排期', {
      title: '排期',
      tags: ['项目'],
      properties: { status: '进行中', owner: 'Alice' }
    }),
    note('工作/复盘', { title: '复盘', tags: ['复盘'] }),
    note('生活/买菜', { title: '买菜', tags: ['项目'] })
  ]

  it('搜索标题 / 目录 / 标签 / 属性值,大小写不敏感', () => {
    expect(filterViewNotes(notes, filter({ query: '排期' })).map((n) => n.id)).toEqual([
      '工作/排期'
    ])
    expect(filterViewNotes(notes, filter({ query: '生活' })).map((n) => n.id)).toEqual([
      '生活/买菜'
    ])
    expect(filterViewNotes(notes, filter({ query: '项目' })).map((n) => n.id)).toEqual([
      '工作/排期',
      '生活/买菜'
    ])
    expect(filterViewNotes(notes, filter({ query: 'alice' })).map((n) => n.id)).toEqual([
      '工作/排期'
    ])
  })

  it('目录筛选含子目录;空串只取根层', () => {
    expect(filterViewNotes(notes, filter({ folder: '工作' })).map((n) => n.id)).toEqual([
      '工作/排期',
      '工作/复盘'
    ])
    expect(filterViewNotes(notes, filter({ folder: '' }))).toEqual([])
    expect(filterViewNotes(notes, filter({ folder: null }))).toHaveLength(3)
  })

  it('标签按规范化 key 比较;属性按 key + 值精确匹配', () => {
    expect(filterViewNotes(notes, filter({ tag: '#项目' })).map((n) => n.id)).toEqual([
      '工作/排期',
      '生活/买菜'
    ])
    expect(
      filterViewNotes(notes, filter({ prop: { key: 'status', value: '进行中' } })).map(
        (n) => n.id
      )
    ).toEqual(['工作/排期'])
    expect(
      filterViewNotes(notes, filter({ prop: { key: 'status', value: '完成' } }))
    ).toEqual([])
  })

  it('多个条件取交集', () => {
    expect(
      filterViewNotes(
        notes,
        filter({ folder: '工作', tag: '项目', query: 'alice' })
      ).map((n) => n.id)
    ).toEqual(['工作/排期'])
  })
})

describe('sortViewNotes', () => {
  it('按更新倒序;置顶不特殊对待', () => {
    const notes = [
      note('old', { pinned: true, updated: '2026-01-01T08:00:00+08:00' }),
      note('new', { updated: '2026-06-01T08:00:00+08:00' })
    ]
    expect(sortViewNotes(notes, { key: 'updated', dir: 'desc' }).map((n) => n.id)).toEqual([
      'new',
      'old'
    ])
  })

  it('缺失值升降序都排最后(date / prop / 无任务)', () => {
    const notes = [
      note('none'),
      note('set', { date: '2026-03-01', properties: { due: '2026-02-01' } }),
      note('tasks', { tasks: { done: 1, total: 2 } })
    ]
    expect(sortViewNotes(notes, { key: 'date', dir: 'asc' }).map((n) => n.id)).toEqual([
      'set',
      'none',
      'tasks'
    ])
    expect(sortViewNotes(notes, { key: 'date', dir: 'desc' }).map((n) => n.id)).toEqual([
      'set',
      'none',
      'tasks'
    ])
    expect(sortViewNotes(notes, { key: 'prop:due', dir: 'desc' }).map((n) => n.id)).toEqual([
      'set',
      'none',
      'tasks'
    ])
  })

  it('任务按完成率;属性按字符串;并列用 id 决胜', () => {
    const notes = [
      note('b', { tasks: { done: 2, total: 4 } }),
      note('a', { tasks: { done: 2, total: 4 } }),
      note('c', { tasks: { done: 3, total: 4 } })
    ]
    expect(sortViewNotes(notes, { key: 'tasks', dir: 'desc' }).map((n) => n.id)).toEqual([
      'c',
      'a',
      'b'
    ])
    const props = [
      note('z', { properties: { status: 'beta' } }),
      note('y', { properties: { status: 'alpha' } })
    ]
    expect(sortViewNotes(props, { key: 'prop:status', dir: 'asc' }).map((n) => n.id)).toEqual([
      'y',
      'z'
    ])
  })

  it('不修改入参数组', () => {
    const notes = [note('a'), note('b')]
    sortViewNotes(notes, { key: 'title', dir: 'desc' })
    expect(notes.map((n) => n.id)).toEqual(['a', 'b'])
  })
})

describe('groupNotesForKanban', () => {
  const notes = [
    note('a', { title: 'A', properties: { status: '已完成' } }),
    note('b', { title: 'B', properties: { status: '进行中' } }),
    note('c', { title: 'C', properties: { status: '待办' } }),
    note('d', { title: 'D' }),
    note('e', { title: 'E', properties: { status: '自定义' } }),
    note('f', { title: 'F', properties: { status: '待办' } })
  ]

  it('已知状态按固定顺序,未知值居中,未设置最后;列内按标题', () => {
    const columns = groupNotesForKanban(notes, 'status')
    expect(columns.map((c) => c.value)).toEqual(['待办', '进行中', '已完成', '自定义', null])
    expect(columns[0].notes.map((n) => n.id)).toEqual(['c', 'f'])
    expect(columns.at(-1)?.notes.map((n) => n.id)).toEqual(['d'])
  })

  it('分组属性没有值时只有未设置一列', () => {
    expect(groupNotesForKanban([note('a')], 'status')).toEqual([
      { value: null, notes: [note('a')] }
    ])
  })

  it('includeUnsorted 在没有未设置卡片时补一个空列,且永远最后', () => {
    const allSet = notes.filter((n) => propertyValueOf(n, 'status') !== null)
    expect(groupNotesForKanban(allSet, 'status').every((c) => c.value !== null)).toBe(true)
    const columns = groupNotesForKanban(allSet, 'status', { includeUnsorted: true })
    expect(columns.at(-1)).toEqual({ value: null, notes: [] })
    expect(columns.map((c) => c.value)).toEqual(['待办', '进行中', '已完成', '自定义', null])
  })
})

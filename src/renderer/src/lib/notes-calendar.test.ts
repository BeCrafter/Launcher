import { describe, expect, it } from 'vitest'
import type { NoteMeta } from '@shared/notes'
import {
  addDays,
  buildMonthGrid,
  collectCalendar,
  dayLabel,
  dayStats,
  firstDateOfMonth,
  gridStartOf,
  isDailyNoteId,
  lastDateOfMonth,
  monthLabel,
  monthOf,
  shiftMonth,
  todayDate,
  weekStartOf,
  weekdayLabels
} from './notes-calendar'

function meta(id: string, over: Partial<NoteMeta> = {}): NoteMeta {
  return {
    id,
    title: id.slice(id.lastIndexOf('/') + 1),
    created: '2026-11-01T10:00:00',
    updated: '2026-11-01T10:00:00',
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

describe('日期格式', () => {
  it('todayDate 用本地日期补零', () => {
    expect(todayDate(new Date(2026, 0, 5))).toBe('2026-01-05')
    expect(todayDate(new Date(2026, 10, 24))).toBe('2026-11-24')
  })

  it('monthOf 取年月', () => {
    expect(monthOf('2026-11-24')).toBe('2026-11')
  })

  it('shiftMonth 跨年', () => {
    expect(shiftMonth('2026-11', 1)).toBe('2026-12')
    expect(shiftMonth('2026-12', 1)).toBe('2027-01')
    expect(shiftMonth('2026-01', -1)).toBe('2025-12')
    expect(shiftMonth('2026-11', -12)).toBe('2025-11')
  })
})

describe('buildMonthGrid', () => {
  it('周一开始:2026-11-01 是周日,前面补 6 格', () => {
    const cells = buildMonthGrid('2026-11', 1)
    expect(cells).toHaveLength(42)
    expect(cells.slice(0, 6)).toEqual([null, null, null, null, null, null])
    expect(cells[6]).toBe('2026-11-01')
    expect(cells[35]).toBe('2026-11-30')
    expect(cells.slice(36)).toEqual([null, null, null, null, null, null])
  })

  it('周日开始:同一个月从第一格就是 1 号', () => {
    const cells = buildMonthGrid('2026-11', 0)
    expect(cells).toHaveLength(35)
    expect(cells[0]).toBe('2026-11-01')
    expect(cells[29]).toBe('2026-11-30')
  })

  it('闰年二月有 29 号', () => {
    expect(buildMonthGrid('2024-02', 1)).toContain('2024-02-29')
    expect(buildMonthGrid('2025-02', 1)).not.toContain('2025-02-29')
  })

  it('总格数是整周', () => {
    for (const month of ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05']) {
      expect(buildMonthGrid(month, 0).length % 7).toBe(0)
      expect(buildMonthGrid(month, 1).length % 7).toBe(0)
    }
  })
})

describe('日期运算', () => {
  it('addDays 跨月、跨年、闰日', () => {
    expect(addDays('2026-11-30', 1)).toBe('2026-12-01')
    expect(addDays('2026-01-01', -1)).toBe('2025-12-31')
    expect(addDays('2024-02-28', 1)).toBe('2024-02-29')
    expect(addDays('2024-02-29', 1)).toBe('2024-03-01')
    expect(addDays('2026-11-24', 7)).toBe('2026-12-01')
    expect(addDays('2026-11-24', -7)).toBe('2026-11-17')
  })

  it('首末日与网格起点', () => {
    expect(firstDateOfMonth('2026-11')).toBe('2026-11-01')
    expect(lastDateOfMonth('2026-11')).toBe('2026-11-30')
    expect(lastDateOfMonth('2024-02')).toBe('2024-02-29')
    expect(lastDateOfMonth('2025-02')).toBe('2025-02-28')
    // 2026-11-01 是周日:周一开头时网格从 10-26 起,周日开头就是 11-01
    expect(gridStartOf('2026-11', 1)).toBe('2026-10-26')
    expect(gridStartOf('2026-11', 0)).toBe('2026-11-01')
  })
})

describe('标签', () => {
  it('中文周一开始、英文周日开始', () => {
    expect(weekStartOf('zh-CN')).toBe(1)
    expect(weekStartOf('en-US')).toBe(0)
    expect(weekdayLabels('zh-CN')[0]).toBe('一')
    expect(weekdayLabels('en-US')[0]).toBe('Sun')
  })

  it('月份与日期标签', () => {
    expect(monthLabel('2026-11', 'zh-CN')).toContain('2026')
    expect(monthLabel('2026-11', 'en-US')).toContain('November')
    expect(dayLabel('2026-11-24', 'zh-CN')).toContain('24')
    expect(dayLabel('2026-11-24', 'en-US')).toContain('24')
  })
})

describe('collectCalendar', () => {
  it('只收有日期的:文件名日期、date 属性;无日期的笔记不出现', () => {
    const notes = [
      meta('日记/2026-11-24', { title: '24 号' }),
      meta('会议/周会', { date: '2026-11-20' }),
      meta('随便一篇')
    ]
    const byDate = collectCalendar(notes, '日记')
    expect([...byDate.keys()].sort()).toEqual(['2026-11-20', '2026-11-24'])
    expect(byDate.get('2026-11-24')![0]!.id).toBe('日记/2026-11-24')
    expect(byDate.get('2026-11-20')![0]!.isDaily).toBe(false)
  })

  it('文件名日期优先于 date 属性', () => {
    const notes = [meta('2026-11-24', { date: '2026-11-20' })]
    const byDate = collectCalendar(notes, '')
    expect(byDate.has('2026-11-24')).toBe(true)
    expect(byDate.has('2026-11-20')).toBe(false)
  })

  it('非法 date 属性忽略', () => {
    const notes = [meta('x', { date: '2026-02-30' }), meta('y', { date: '不是日期' })]
    expect(collectCalendar(notes, '').size).toBe(0)
  })

  it('日记排第一,其余按 updated 倒序', () => {
    const notes = [
      meta('日记/2026-11-24', { updated: '2026-11-24T08:00:00' }),
      meta('a', { date: '2026-11-24', updated: '2026-11-24T12:00:00' }),
      meta('b', { date: '2026-11-24', updated: '2026-11-24T09:00:00' })
    ]
    const entries = collectCalendar(notes, '日记').get('2026-11-24')!
    expect(entries.map((e) => e.id)).toEqual(['日记/2026-11-24', 'a', 'b'])
  })

  it('标题为空时用文件名,标题/摘要/任务从 meta 来', () => {
    const notes = [
      meta('日记/2026-11-24', { title: '', excerpt: '今天做了什么', tasks: { done: 1, total: 3 } })
    ]
    const [entry] = collectCalendar(notes, '日记').get('2026-11-24')!
    expect(entry).toEqual({
      id: '日记/2026-11-24',
      title: '2026-11-24',
      excerpt: '今天做了什么',
      tasks: { done: 1, total: 3 },
      date: '2026-11-24',
      isDaily: true
    })
  })

  it('草稿覆盖同 id 条目的标题、摘要、任务数', () => {
    const notes = [
      meta('日记/2026-11-24', {
        title: '旧标题',
        excerpt: '旧摘要',
        tasks: { done: 0, total: 1 }
      })
    ]
    const byDate = collectCalendar(notes, '日记', {
      id: '日记/2026-11-24',
      title: '新标题',
      body: '新摘要\n\n- [x] 做完了\n- [ ] 还没'
    })
    const [entry] = byDate.get('2026-11-24')!
    expect(entry!.title).toBe('新标题')
    expect(entry!.excerpt).toBe('新摘要')
    expect(entry!.tasks).toEqual({ done: 1, total: 2 })
  })

  it('草稿对应的笔记还没进列表时也能出现;无日期的草稿不出现', () => {
    const withDate = collectCalendar([], '日记', {
      id: '日记/2026-11-24',
      title: '',
      body: '只有正文'
    })
    expect(withDate.get('2026-11-24')!.map((e) => e.id)).toEqual(['日记/2026-11-24'])
    const noDate = collectCalendar([], '日记', { id: '临时', title: '临时', body: 'x' })
    expect(noDate.size).toBe(0)
  })

  it('isDailyNoteId 跟目录设置走', () => {
    expect(isDailyNoteId('2026-11-24', '2026-11-24', '')).toBe(true)
    expect(isDailyNoteId('日记/2026-11-24', '2026-11-24', '日记/')).toBe(true)
    expect(isDailyNoteId('日记/2026-11-24', '2026-11-24', '')).toBe(false)
  })
})

describe('dayStats', () => {
  it('汇总篇数与任务', () => {
    const entries = collectCalendar(
      [
        meta('日记/2026-11-24', { tasks: { done: 2, total: 3 } }),
        meta('b', { date: '2026-11-24', tasks: { done: 0, total: 1 } })
      ],
      '日记'
    ).get('2026-11-24')!
    expect(dayStats(entries)).toEqual({ notes: 2, done: 2, total: 4 })
  })

  it('空日全零', () => {
    expect(dayStats([])).toEqual({ notes: 0, done: 0, total: 0 })
  })
})

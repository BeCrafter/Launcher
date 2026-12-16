import { describe, expect, it } from 'vitest'
import {
  addISODays,
  diffISODays,
  isMermaidGantt,
  parseMermaidGantt,
  updateGanttTask
} from './mermaid-gantt'

const BASIC = `gantt
    title 发布计划
    dateFormat YYYY-MM-DD
    axisFormat %m-%d
    section 设计
    需求梳理 :done, d1, 2026-01-05, 3d
    评审     :active, d2, after d1, 2d
    section 开发
    实现     :crit, dev1, 2026-01-12, 2026-01-20
    上线     :milestone, m1, 2026-01-21, 0d`

describe('isMermaidGantt', () => {
  it('识别 gantt 围栏，忽略前导注释与空行', () => {
    expect(isMermaidGantt('%% c\ngantt\n  title x')).toBe(true)
    expect(isMermaidGantt('flowchart TD\n A-->B')).toBe(false)
    expect(isMermaidGantt('  sequenceDiagram')).toBe(false)
  })
})

describe('parseMermaidGantt', () => {
  it('解析标题、格式、section、任务与依赖', () => {
    const m = parseMermaidGantt(BASIC)
    expect(m.title).toBe('发布计划')
    expect(m.dateFormat).toBe('YYYY-MM-DD')
    expect(m.axisFormat).toBe('%m-%d')
    expect(m.readOnly).toBe(false)
    expect(m.warnings).toEqual([])
    expect(m.sections.map((s) => s.name)).toEqual(['设计', '开发'])
    expect(m.tasks.map((t) => t.id)).toEqual(['d1', 'd2', 'dev1', 'm1'])
    expect(m.tasks[0]).toMatchObject({ start: '2026-01-05', end: '2026-01-08', startKind: 'date' })
    expect(m.tasks[1]).toMatchObject({ start: '2026-01-08', end: '2026-01-10', startKind: 'after' })
    expect(m.tasks[2]).toMatchObject({ start: '2026-01-12', end: '2026-01-20' })
    expect(m.tasks[3]).toMatchObject({ milestone: true, start: '2026-01-21', end: '2026-01-21' })
    expect(m.range).toEqual({ start: '2026-01-05', end: '2026-01-21' })
  })

  it('支持只有时长、previous 起点的任务', () => {
    const m = parseMermaidGantt(`gantt
    dateFormat YYYY-MM-DD
    A :2026-02-01, 2d
    B :3d
    C :prev, 1d`)
    expect(m.tasks.map((t) => [t.start, t.end])).toEqual([
      ['2026-02-01', '2026-02-03'],
      ['2026-02-03', '2026-02-06'],
      ['2026-02-06', '2026-02-07']
    ])
  })

  it('直到目标任务的开始日（until）', () => {
    const m = parseMermaidGantt(`gantt
    dateFormat YYYY-MM-DD
    A :a, 2026-03-01, 3d
    B :b, 2026-02-27, until a`)
    expect(m.tasks[1]).toMatchObject({ start: '2026-02-27', end: '2026-03-01' })
    expect(m.readOnly).toBe(false)
    // until 型结束不能拖动
    expect(m.tasks[1]!.writable).toBe(false)
  })

  it('inclusiveEndDates 把显式结束日算进当天', () => {
    const m = parseMermaidGantt(`gantt
    dateFormat YYYY-MM-DD
    inclusiveEndDates
    A :a, 2026-04-01, 2026-04-03`)
    expect(m.tasks[0]).toMatchObject({ start: '2026-04-01', end: '2026-04-04' })
  })

  it('excludes weekends 只延长时长型结束日', () => {
    // 2026-01-09 是周五；3 个工作日 → 周一（12 日）结束
    const m = parseMermaidGantt(`gantt
    dateFormat YYYY-MM-DD
    excludes weekends
    A :a, 2026-01-09, 3d
    B :b, 2026-01-09, 2026-01-12`)
    expect(m.tasks[0]).toMatchObject({ start: '2026-01-09', end: '2026-01-14' })
    expect(m.tasks[1]).toMatchObject({ start: '2026-01-09', end: '2026-01-12' })
  })

  it('weekend friday 表示周五、周六休息', () => {
    // 周五开始，1 个工作日后是周日（周六仍是周末）
    const m = parseMermaidGantt(`gantt
    dateFormat YYYY-MM-DD
    excludes weekends
    weekend friday
    A :a, 2026-01-09, 1d`)
    expect(m.tasks[0]!.end).toBe('2026-01-11')
  })

  it('非法的 dateFormat / excludes / 未知依赖整体只读', () => {
    const x = parseMermaidGantt(`gantt
    dateFormat x
    A :a, 1, 2`)
    expect(x.readOnly).toBe(true)
    expect(x.tasks[0]!.writable).toBe(false)

    const include = parseMermaidGantt(`gantt
    dateFormat YYYY-MM-DD
    excludes holidays
    A :a, 2026-01-01, 1d`)
    expect(include.readOnly).toBe(true)

    const dep = parseMermaidGantt(`gantt
    dateFormat YYYY-MM-DD
    A :a, after missing, 1d`)
    expect(dep.readOnly).toBe(true)
    expect(dep.tasks[0]!.writable).toBe(false)
  })

  it('少于/多于任务字段时只读，但不影响其他可解析任务', () => {
    const m = parseMermaidGantt(`gantt
    dateFormat YYYY-MM-DD
    A :a, 2026-01-01
    B :b, 2026-01-02, 1d`)
    expect(m.readOnly).toBe(true)
    expect(m.tasks[0]!.writable).toBe(false)
    expect(m.tasks[1]!.writable).toBe(false)
    expect(m.tasks[1]!.start).toBe('2026-01-02')
  })

  it('MM-DD-YYYY 与 DD-MM-YYYY 读写同一格式', () => {
    const m = parseMermaidGantt(`gantt
    dateFormat DD-MM-YYYY
    A :a, 31-12-2026, 2d`)
    expect(m.tasks[0]!.start).toBe('2026-12-31')
    expect(m.tasks[0]!.end).toBe('2027-01-02')
    const next = updateGanttTask(`gantt
    dateFormat DD-MM-YYYY
    A :a, 31-12-2026, 2d`, 2, { start: '2027-01-01', end: '2027-01-03' })
    expect(next.split('\n')[2]).toBe('    A :a, 01-01-2027, 03-01-2027')
  })

  it('同一个 id 重复时只读', () => {
    const m = parseMermaidGantt(`gantt
    dateFormat YYYY-MM-DD
    A :a, 2026-01-01, 1d
    B :a, 2026-01-02, 1d`)
    expect(m.readOnly).toBe(true)
  })

  it('没有任务时区间为空', () => {
    const m = parseMermaidGantt('gantt\n    title 空')
    expect(m.tasks).toEqual([])
    expect(m.range).toEqual({ start: '', end: '' })
    expect(m.readOnly).toBe(false)
  })
})

describe('updateGanttTask', () => {
  it('只替换目标行，保留标题、标签、section 与其他行字节', () => {
    const next = updateGanttTask(BASIC, 5, { start: '2026-01-06', end: '2026-01-09' })
    const before = BASIC.split('\n')
    const after = next.split('\n')
    expect(after).toHaveLength(before.length)
    expect(after[5]).toBe('    需求梳理 :done, d1, 2026-01-06, 2026-01-09')
    for (let i = 0; i < before.length; i += 1) {
      if (i !== 5) expect(after[i]).toBe(before[i])
    }
  })

  it('没有 id 的任务被拖动时补一个稳定 id', () => {
    const code = `gantt
    dateFormat YYYY-MM-DD
    A :2026-01-01, 2d`
    const next = updateGanttTask(code, 2, { start: '2026-01-03', end: '2026-01-05' })
    expect(next.split('\n')[2]).toBe('    A :task1, 2026-01-03, 2026-01-05')
    // 再加一次拖动不会换 id
    const again = updateGanttTask(next, 2, { start: '2026-01-04', end: '2026-01-06' })
    expect(again.split('\n')[2]).toBe('    A :task1, 2026-01-04, 2026-01-06')
  })

  it('inclusiveEndDates 写回时结束日减一天', () => {
    const code = `gantt
    dateFormat YYYY-MM-DD
    inclusiveEndDates
    A :a, 2026-01-01, 2026-01-03`
    // 模型 end = 2026-01-04；拖动到 04→06 应写 04→05
    const next = updateGanttTask(code, 3, { start: '2026-01-04', end: '2026-01-06' })
    expect(next.split('\n')[3]).toBe('    A :a, 2026-01-04, 2026-01-05')
  })

  it('里程碑保留 milestone 标签，写成 0d', () => {
    const code = `gantt
    dateFormat YYYY-MM-DD
    M :milestone, m, 2026-01-05, 0d`
    const next = updateGanttTask(code, 2, { start: '2026-01-06', end: '2026-01-06' })
    expect(next.split('\n')[2]).toBe('    M :milestone, m, 2026-01-06, 0d')
  })

  it('until 与只读图原样返回', () => {
    const until = `gantt
    dateFormat YYYY-MM-DD
    A :a, 2026-01-01, 3d
    B :b, 2026-01-01, until a`
    expect(updateGanttTask(until, 3, { start: '2026-01-02', end: '2026-01-03' })).toBe(until)
    const readOnly = `gantt
    dateFormat x
    A :a, 1, 2`
    expect(updateGanttTask(readOnly, 2, { start: '2026-01-02', end: '2026-01-03' })).toBe(readOnly)
  })

  it('非法区间不改源码', () => {
    expect(updateGanttTask(BASIC, 5, { start: '2026-01-09', end: '2026-01-06' })).toBe(BASIC)
    expect(updateGanttTask(BASIC, 5, { start: 'nope', end: '2026-01-06' })).toBe(BASIC)
  })

  it('拖完再解析得到同一区间（往返）', () => {
    const next = updateGanttTask(BASIC, 5, { start: '2026-01-07', end: '2026-01-11' })
    const task = parseMermaidGantt(next).tasks.find((t) => t.line === 5)!
    expect(task.start).toBe('2026-01-07')
    expect(task.end).toBe('2026-01-11')
  })
})

describe('日期工具', () => {
  it('跨月与闰日', () => {
    expect(addISODays('2024-02-28', 1)).toBe('2024-02-29')
    expect(addISODays('2024-02-29', 1)).toBe('2024-03-01')
    expect(diffISODays('2026-01-31', '2026-02-01')).toBe(1)
  })
})

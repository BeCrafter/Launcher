import { describe, expect, it } from 'vitest'
import {
  dailyNoteId,
  dailyNotePlan,
  isDailyNote,
  renderNoteTemplate,
  resolveDailyDir
} from './note-template'

const VARS = { title: '2026-11-24', date: '2026-11-24', time: '09:41' }

describe('renderNoteTemplate', () => {
  it('替换三种占位符', () => {
    expect(renderNoteTemplate('# {{title}}\n日期 {{date}} {{time}}', VARS)).toBe(
      '# 2026-11-24\n日期 2026-11-24 09:41'
    )
  })

  it('同一占位符出现多次全部替换', () => {
    expect(renderNoteTemplate('{{date}} / {{date}}', VARS)).toBe('2026-11-24 / 2026-11-24')
  })

  it('未知占位符原样保留', () => {
    expect(renderNoteTemplate('{{tags}} {{TITLE}}', VARS)).toBe('{{tags}} {{TITLE}}')
  })

  it('没有占位符的正文原样返回', () => {
    expect(renderNoteTemplate('今天想做的事\n\n- [ ] ', VARS)).toBe('今天想做的事\n\n- [ ] ')
  })
})

describe('dailyNotePlan', () => {
  // 本地时间构造,不经过时区转换
  const now = new Date(2026, 0, 5, 7, 3)

  it('默认目录:落在 日记/YYYY-MM-DD,月份/日期/时间补零', () => {
    expect(dailyNotePlan('日记', now)).toEqual({
      id: '日记/2026-01-05',
      date: '2026-01-05',
      time: '07:03',
      vars: { title: '2026-01-05', date: '2026-01-05', time: '07:03' }
    })
  })

  it('空目录 = 笔记根层', () => {
    expect(dailyNotePlan('', now).id).toBe('2026-01-05')
    expect(dailyNotePlan('   ', now).id).toBe('2026-01-05')
  })

  it('多级目录保留层级,忽略末尾斜杠', () => {
    expect(dailyNotePlan('日常/日记', now).id).toBe('日常/日记/2026-01-05')
    expect(dailyNotePlan('日常/日记/', now).id).toBe('日常/日记/2026-01-05')
  })
})

describe('resolveDailyDir', () => {
  it('去空白与末尾斜杠;空串保持为空(根层)', () => {
    expect(resolveDailyDir(' 日记/ ')).toBe('日记')
    expect(resolveDailyDir('日常/日记//')).toBe('日常/日记')
    expect(resolveDailyDir('   ')).toBe('')
    expect(resolveDailyDir('')).toBe('')
  })

  it('未设置时用默认目录', () => {
    expect(resolveDailyDir(undefined)).toBe('日记')
    expect(resolveDailyDir(null)).toBe('日记')
  })
})

describe('isDailyNote', () => {
  it('目录下的日期文件名是日记;尾斜杠不影响判断', () => {
    expect(isDailyNote('日记/2026-11-24', '日记')).toBe(true)
    expect(isDailyNote('日记/2026-11-24', '日记/')).toBe(true)
  })

  it('根层日记只在目录为空时成立', () => {
    expect(isDailyNote('2026-11-24', '')).toBe(true)
    expect(isDailyNote('2026-11-24', '日记')).toBe(false)
  })

  it('其他目录的同名日期、非日期文件名、非法日期都不算', () => {
    expect(isDailyNote('工作/2026-11-24', '日记')).toBe(false)
    expect(isDailyNote('日记/周记', '日记')).toBe(false)
    expect(isDailyNote('日记/2026-02-30', '日记')).toBe(false)
    expect(isDailyNote('日记/2026-13-01', '日记')).toBe(false)
  })

  it('dailyNoteId 与判断使用同一份规格', () => {
    expect(dailyNoteId(' 日记/ ', '2026-11-24')).toBe('日记/2026-11-24')
    expect(isDailyNote(dailyNoteId('日记/', '2026-11-24'), ' 日记 ')).toBe(true)
  })
})

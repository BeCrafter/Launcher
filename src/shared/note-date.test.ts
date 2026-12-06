import { describe, expect, it } from 'vitest'
import { dateOfNoteId, normalizeNoteDate } from './note-date'

describe('normalizeNoteDate', () => {
  it('合法的日期原样返回', () => {
    expect(normalizeNoteDate('2026-11-24')).toBe('2026-11-24')
    expect(normalizeNoteDate(' 2026-01-05 ')).toBe('2026-01-05')
    expect(normalizeNoteDate('2024-02-29')).toBe('2024-02-29') // 闰年
  })

  it('ISO 日期时间只取日期前缀', () => {
    expect(normalizeNoteDate('2026-11-24T09:30:00+08:00')).toBe('2026-11-24')
    expect(normalizeNoteDate('2026-11-24 09:30')).toBe('2026-11-24')
  })

  it('不存在的日历日被拒绝,而不是被 Date 滚到下个月', () => {
    expect(normalizeNoteDate('2026-02-30')).toBeNull()
    expect(normalizeNoteDate('2026-13-01')).toBeNull()
    expect(normalizeNoteDate('2026-00-10')).toBeNull()
    expect(normalizeNoteDate('2023-02-29')).toBeNull() // 平年
  })

  it('形态不对、非字符串都当作没有日期', () => {
    expect(normalizeNoteDate('2026-11-24abc')).toBeNull()
    expect(normalizeNoteDate('2026/11/24')).toBeNull()
    expect(normalizeNoteDate('24')).toBeNull()
    expect(normalizeNoteDate('')).toBeNull()
    expect(normalizeNoteDate(undefined)).toBeNull()
    expect(normalizeNoteDate(20261124)).toBeNull()
  })
})

describe('dateOfNoteId', () => {
  it('取文件名那一段', () => {
    expect(dateOfNoteId('日记/2026-11-24')).toBe('2026-11-24')
    expect(dateOfNoteId('2026-11-24')).toBe('2026-11-24')
    expect(dateOfNoteId('日常/日记/2024-02-29')).toBe('2024-02-29')
  })

  it('不是日期的文件名 / 非法日期都不算', () => {
    expect(dateOfNoteId('日记/11-24')).toBeNull()
    expect(dateOfNoteId('日记/2026-11-24-补记')).toBeNull()
    expect(dateOfNoteId('日记/2026-02-30')).toBeNull()
    expect(dateOfNoteId('日记/随手记')).toBeNull()
  })
})

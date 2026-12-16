import { describe, expect, it } from 'vitest'
import type { NoteMeta } from '@shared/notes'
import { MAX_NOTE_PROPERTIES } from '@shared/notes'
import {
  datePatchOf,
  propertyPatchOf,
  propertySuggestions,
  validateNewProperty,
  validateNoteDate,
  validatePropertyKey,
  validatePropertyValue
} from './note-properties'

function note(id: string, properties?: Record<string, string>): NoteMeta {
  return {
    id,
    title: id,
    created: '2026-01-01T00:00:00+08:00',
    updated: '2026-01-01T00:00:00+08:00',
    tags: [],
    pinned: false,
    refs: [],
    excerpt: '',
    ...(properties === undefined ? {} : { properties }),
    mtimeMs: 0,
    size: 0,
    frontmatterIssues: [],
    refsUnparsed: false,
    opaque: false
  }
}

describe('validatePropertyKey', () => {
  it('空 / 形状 / 保留键 / 系统键 / 重复 / 超限都能指出原因', () => {
    expect(validatePropertyKey('', {})).toEqual({ ok: false, issue: 'keyEmpty' })
    for (const bad of ['has space', '1abc', '-abc', 'a.b', '__proto__', 'constructor']) {
      expect(validatePropertyKey(bad, {})).toEqual({ ok: false, issue: 'keyShape' })
    }
    for (const sys of ['title', 'created', 'updated', 'tags', 'pinned', 'refs', 'date']) {
      expect(validatePropertyKey(sys, {})).toEqual({ ok: false, issue: 'keySystem' })
    }
    expect(validatePropertyKey('status', { status: '待办' })).toEqual({
      ok: false,
      issue: 'keyDuplicate'
    })
    expect(validatePropertyKey('x'.repeat(65), {})).toEqual({ ok: false, issue: 'keyTooLong' })
  })

  it('允许 64 字符与下划线 / 连字符 / 数字', () => {
    expect(validatePropertyKey('x'.repeat(64), {})).toEqual({ ok: true })
    expect(validatePropertyKey('_a-1', {})).toEqual({ ok: true })
  })

  it(`已有 ${MAX_NOTE_PROPERTIES} 条时拒绝新增`, () => {
    const full = Object.fromEntries(
      Array.from({ length: MAX_NOTE_PROPERTIES }, (_, i) => [`k${i}`, 'v'])
    )
    expect(validatePropertyKey('next', full)).toEqual({ ok: false, issue: 'tooMany' })
  })
})

describe('validatePropertyValue / validateNoteDate', () => {
  it('空值与超长拒绝，其余接受', () => {
    expect(validatePropertyValue('   ')).toEqual({ ok: false, issue: 'valueEmpty' })
    expect(validatePropertyValue('x'.repeat(121))).toEqual({ ok: false, issue: 'valueTooLong' })
    expect(validatePropertyValue('待办')).toEqual({ ok: true })
    expect(validatePropertyValue('x'.repeat(120))).toEqual({ ok: true })
  })

  it('空日期 = 清除；不存在的日历日拒绝', () => {
    expect(validateNoteDate('')).toEqual({ ok: true })
    expect(validateNoteDate('2026-12-01')).toEqual({ ok: true })
    expect(validateNoteDate('2026-03-01T08:00:00+08:00')).toEqual({ ok: true })
    for (const bad of ['2026-02-30', '2026-13-01', '明天']) {
      expect(validateNoteDate(bad)).toEqual({ ok: false, issue: 'dateInvalid' })
    }
  })

  it('新增组合校验：键错先报键，值错再报值', () => {
    expect(validateNewProperty('', 'x', {})).toEqual({ ok: false, issue: 'keyEmpty' })
    expect(validateNewProperty('status', '', {})).toEqual({ ok: false, issue: 'valueEmpty' })
    expect(validateNewProperty('status', '待办', {})).toEqual({ ok: true })
  })
})

describe('propertyPatchOf / datePatchOf', () => {
  it('只带差异：新增、改值、删除为 null；没有变化返回 undefined', () => {
    const base = { status: '待办', priority: '高', keep: '1' }
    expect(propertyPatchOf({ ...base, status: '进行中', owner: '甲' }, base)).toEqual({
      status: '进行中',
      owner: '甲'
    })
    expect(propertyPatchOf({ status: '待办', priority: '高' }, base)).toEqual({ keep: null })
    expect(propertyPatchOf(base, base)).toBeUndefined()
  })

  it('date：改值、清除、不变', () => {
    expect(datePatchOf('2026-12-01', '2026-11-24')).toBe('2026-12-01')
    expect(datePatchOf('', '2026-11-24')).toBeNull()
    expect(datePatchOf('2026-11-24', '2026-11-24')).toBeUndefined()
  })
})

describe('propertySuggestions', () => {
  it('键取全库已有的，去掉当前已写与系统键', () => {
    const notes = [
      note('a', { status: '待办', priority: '高' }),
      note('b', { status: '进行中' }),
      note('c', { priority: '低' })
    ]
    const out = propertySuggestions(notes, { status: '待办' }, '')
    expect(out.keys).toEqual(['priority']) // status 已写、被排除;余下按出现篇数
  })

  it('值取选中键在全库的取值；库里没有时给状态起始参考', () => {
    const notes = [note('a', { status: '待办' }), note('b', { status: '已完成' })]
    expect(propertySuggestions(notes, {}, 'status').values).toEqual(['待办', '已完成'])
    expect(propertySuggestions(notes, {}, 'status').starter).toBe(false)
    expect(propertySuggestions([], {}, 'status').values).toEqual(['待办', '进行中', '已完成'])
    expect(propertySuggestions([], {}, 'status').starter).toBe(true)
    expect(propertySuggestions([], {}, 'priority').values).toEqual([])
  })
})

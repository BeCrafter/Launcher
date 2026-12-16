import { describe, expect, it } from 'vitest'
import { composeNoteMarkdown } from './note-export'

const base = {
  body: '新正文\n',
  meta: {} as Record<string, never>,
  createdIso: '2026-01-01T08:00:00+08:00',
  nowIso: '2026-11-17T12:00:00+08:00',
  touchUpdated: false
}

describe('composeNoteMarkdown', () => {
  it('保留未知 frontmatter 键与注释，只替换标题', () => {
    const raw = [
      '---',
      'title: 旧标题',
      'custom: keep-me',
      '# 注释也留着',
      'created: 2026-01-01T08:00:00+08:00',
      'updated: 2026-02-02T09:00:00+08:00',
      '---',
      '旧正文',
      ''
    ].join('\n')

    const out = composeNoteMarkdown({
      ...base,
      raw,
      body: '新正文\n',
      meta: { title: '新标题' }
    })
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.text).toContain('title: 新标题')
    expect(out.text).toContain('custom: keep-me')
    expect(out.text).toContain('# 注释也留着')
    // 导出不动 updated
    expect(out.text).toContain('updated: 2026-02-02T09:00:00+08:00')
    expect(out.text.endsWith('新正文\n')).toBe(true)
  })

  it('保留 BOM 与 CRLF', () => {
    const raw = '﻿---\r\ntitle: A\r\ncreated: 2026-01-01T08:00:00+08:00\r\n---\r\n旧\r\n'
    const out = composeNoteMarkdown({ ...base, raw, body: '新\n' })
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.text.charCodeAt(0)).toBe(0xfeff)
    expect(out.text).toContain('\r\n')
    expect(out.text.includes('\n') && !out.text.includes('\r\n')).toBe(false)
    expect(out.text.replace(/\r\n/g, '')).not.toContain('\n')
  })

  it('无 frontmatter 且无 meta 时不凭空长出围栏', () => {
    const out = composeNoteMarkdown({ ...base, raw: '旧正文\n', body: '新正文\n' })
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.text).toBe('新正文\n')
  })

  it('无 frontmatter 但有 meta 时新建 frontmatter，并补 created', () => {
    const out = composeNoteMarkdown({
      ...base,
      raw: '旧正文\n',
      meta: { title: '标题', tags: ['a'] }
    })
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.text.startsWith('---\n')).toBe(true)
    expect(out.text).toContain('title: 标题')
    expect(out.text).toContain('created: 2026-01-01T08:00:00+08:00')
    expect(out.text).toContain('tags:')
    // 导出不写 updated
    expect(out.text).not.toContain('updated:')
  })

  it('touchUpdated=true 时写 nowIso（保存路径）', () => {
    const raw = '---\ntitle: A\n---\n旧\n'
    const out = composeNoteMarkdown({
      ...base,
      raw,
      touchUpdated: true,
      meta: { title: 'A' }
    })
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.text).toContain('updated: 2026-11-17T12:00:00+08:00')
  })

  it('有围栏但缺 created 时补 created，导出仍不动 updated', () => {
    const raw = '---\ntitle: A\nupdated: 2026-02-02T09:00:00+08:00\n---\n旧\n'
    const out = composeNoteMarkdown({ ...base, raw, meta: { title: 'B' } })
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.text).toContain('created: 2026-01-01T08:00:00+08:00')
    expect(out.text).toContain('updated: 2026-02-02T09:00:00+08:00')
    expect(out.text).toContain('title: B')
  })

  it('未闭合围栏 + 有 meta → 拒绝（与保存一致）', () => {
    const out = composeNoteMarkdown({
      ...base,
      raw: '---\ntitle: A\n正文\n',
      meta: { title: 'B' }
    })
    expect(out).toEqual({ ok: false, error: 'frontmatter 围栏未闭合,无法改写元数据' })
  })

  it('未闭合围栏 + 无 meta → 整份当正文，照常导出', () => {
    const out = composeNoteMarkdown({
      ...base,
      raw: '---\ntitle: A\n正文\n',
      body: '新正文\n'
    })
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.text).toBe('新正文\n')
  })

  it('只有 properties 的裸文件也会新建 frontmatter，并补 created', () => {
    const out = composeNoteMarkdown({
      ...base,
      raw: '旧正文\n',
      meta: { properties: { status: '待办' } }
    })
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.text.startsWith('---\n')).toBe(true)
    expect(out.text).toContain('created: 2026-01-01T08:00:00+08:00')
    expect(out.text).toContain('status: 待办')
    // 导出不写 updated
    expect(out.text).not.toContain('updated:')
  })

  it('properties 与 owned 键一起写，未知键与注释保留', () => {
    const raw = ['---', 'title: A', 'custom: keep', '# 注释', 'status: 待办', '---', '旧', ''].join(
      '\n'
    )
    const out = composeNoteMarkdown({
      ...base,
      raw,
      meta: { title: 'B', properties: { status: '进行中', priority: 'high' } }
    })
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.text).toContain('title: B')
    expect(out.text).toContain('custom: keep')
    expect(out.text).toContain('# 注释')
    expect(out.text).toContain('status: 进行中')
    expect(out.text).toContain('priority: high')
  })

  it('properties 删除键（null）时只删那一行', () => {
    const raw = '---\ntitle: A\nstatus: 待办\nkeep: 1\n---\n旧\n'
    const out = composeNoteMarkdown({
      ...base,
      raw,
      meta: { properties: { status: null } }
    })
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.text).not.toContain('status:')
    expect(out.text).toContain('keep: 1')
  })

  it('opaque frontmatter（>16 KiB）带 properties → 拒绝，owned 键仍可改', () => {
    const filler = Array.from({ length: 700 }, (_, i) => `k${i}: ${'x'.repeat(40)}`).join('\n')
    const raw = `---\ntitle: A\n${filler}\n---\n旧\n`
    const withProps = composeNoteMarkdown({
      ...base,
      raw,
      meta: { properties: { status: '待办' } }
    })
    expect(withProps).toEqual({ ok: false, error: 'frontmatter 过大,无法改写属性' })

    const ownedOnly = composeNoteMarkdown({ ...base, raw, meta: { title: 'B' } })
    expect(ownedOnly.ok).toBe(true)
  })

  it('现有属性值是 flow 集合时拒绝整次写入', () => {
    const raw = '---\ntitle: A\nstatus: [待办, 进行中]\n---\n旧\n'
    const out = composeNoteMarkdown({ ...base, raw, meta: { properties: { status: '完成' } } })
    expect(out.ok).toBe(false)
    if (out.ok) return
    expect(out.error).toContain('无法解析')
  })

  it('date 原位改写：只换那一行，注释 / 未知键 / updated 原样', () => {
    const raw = [
      '---',
      'title: A',
      'date: 2026-11-24 # 日记',
      'custom: keep',
      '# 注释',
      'updated: 2026-02-02T09:00:00+08:00',
      '---',
      '旧',
      ''
    ].join('\n')
    const out = composeNoteMarkdown({ ...base, raw, meta: { date: '2026-12-01' } })
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.text).toContain('date: 2026-12-01 # 日记')
    expect(out.text).toContain('custom: keep')
    expect(out.text).toContain('# 注释')
    expect(out.text).toContain('updated: 2026-02-02T09:00:00+08:00')
  })

  it('date 传 null 删除该键行，其余行不变', () => {
    const raw = '---\ntitle: A\ndate: 2026-11-24\nkeep: 1\n---\n旧\n'
    const out = composeNoteMarkdown({ ...base, raw, meta: { date: null } })
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.text).not.toContain('date:')
    expect(out.text).toContain('keep: 1')
  })

  it('只有 date 的裸文件新建 frontmatter；date:null 不凭空长出围栏', () => {
    const added = composeNoteMarkdown({ ...base, raw: '旧正文\n', meta: { date: '2026-12-01' } })
    expect(added.ok).toBe(true)
    if (!added.ok) return
    expect(added.text.startsWith('---\n')).toBe(true)
    expect(added.text).toContain('created: 2026-01-01T08:00:00+08:00')
    expect(added.text).toContain('date: 2026-12-01')

    const removed = composeNoteMarkdown({ ...base, raw: '旧正文\n', meta: { date: null } })
    expect(removed).toEqual({ ok: true, text: '新正文\n' })
  })

  it('properties 与 date 一起写，各走各的补丁', () => {
    const raw = '---\ntitle: A\nstatus: 待办\ndate: 2026-11-24\n---\n旧\n'
    const out = composeNoteMarkdown({
      ...base,
      raw,
      meta: { properties: { status: '进行中' }, date: '2026-12-01' }
    })
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.text).toContain('status: 进行中')
    expect(out.text).toContain('date: 2026-12-01')
  })

  it('非法 date → 拒绝整次写入', () => {
    const raw = '---\ntitle: A\n---\n旧\n'
    const out = composeNoteMarkdown({ ...base, raw, meta: { date: '2026-02-30' } })
    expect(out.ok).toBe(false)
    if (out.ok) return
    expect(out.error).toContain('不是合法日期')
  })

  it('opaque / 未闭合 frontmatter 带 date → 拒绝', () => {
    const filler = Array.from({ length: 700 }, (_, i) => `k${i}: ${'x'.repeat(40)}`).join('\n')
    const opaque = `---\ntitle: A\n${filler}\n---\n旧\n`
    const a = composeNoteMarkdown({ ...base, raw: opaque, meta: { date: '2026-12-01' } })
    expect(a.ok).toBe(false)

    const unclosed = '---\ntitle: A\ndate: 2026-11-24\n旧\n'
    const b = composeNoteMarkdown({ ...base, raw: unclosed, meta: { date: '2026-12-01' } })
    expect(b).toEqual({ ok: false, error: 'frontmatter 围栏未闭合,无法改写元数据' })
  })
})

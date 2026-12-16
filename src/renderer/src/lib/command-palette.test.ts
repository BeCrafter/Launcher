import { describe, expect, it } from 'vitest'
import type { PortService } from '@shared/models'
import type { NoteFileMeta, NoteMeta } from '@shared/notes'
import {
  buildCommandItems,
  groupCommandItems,
  initialCommandItems,
  scoreCommand,
  searchCommandItems,
  type CommandItem
} from './command-palette'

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

function file(path: string): NoteFileMeta {
  return { path, name: path.slice(path.lastIndexOf('/') + 1), ext: 'png', size: 1, mtimeMs: 0 }
}

function svc(over: Partial<PortService> = {}): PortService {
  return {
    id: '1:3000',
    port: 3000,
    name: 'dev-server',
    pid: 1,
    command: 'node',
    user: 'me',
    cmd: 'node server.js',
    status: 'running',
    addr: '127.0.0.1',
    proto: 'tcp',
    uptime: '1m',
    ...over
  }
}

function sources() {
  return {
    notes: [
      meta('项目/发布计划', {
        title: '发布计划',
        tags: ['发布', 'release'],
        properties: { status: '进行中' },
        updated: '2026-03-01T10:00:00'
      }),
      meta('周会', { title: '周会记录', updated: '2026-03-05T10:00:00' }),
      meta('置顶', { title: '置顶笔记', pinned: true, updated: '2025-01-01T10:00:00' })
    ],
    files: [file('素材/截图.png'), file('设计/logo.svg')],
    services: [svc(), svc({ id: '2:4000', port: 4000, name: 'worker', status: 'exited' })],
    actions: [
      { id: 'today', label: '打开今日' },
      { id: 'calendar', label: '打开日历', keywords: ['calendar'] }
    ]
  }
}

describe('buildCommandItems', () => {
  it('摊平四类数据，标题为空时回退到文件名', () => {
    const items = buildCommandItems({
      ...sources(),
      notes: [meta('目录/2026-03-10', { title: '' })]
    })
    const note = items.find((item) => item.kind === 'note')!
    expect(note.title).toBe('2026-03-10')
    expect(note.subtitle).toBe('目录')
    expect(new Set(items.map((i) => i.group))).toEqual(
      new Set(['notes', 'resources', 'actions'])
    )
  })
})

describe('scoreCommand', () => {
  const items = buildCommandItems(sources())
  const note = items.find((item) => item.kind === 'note' && item.title === '发布计划')!
  const action = items.find((item) => item.kind === 'action')!
  it('标题精确 > 前缀 > 子串', () => {
    expect(scoreCommand(note!, '发布计划')).toBeGreaterThan(scoreCommand(note!, '发布'))
    expect(scoreCommand(note!, '发布')).toBeGreaterThan(scoreCommand(note!, '划'))
  })
  it('标签、属性值、目录都参与命中', () => {
    expect(scoreCommand(note!, 'release')).toBeGreaterThan(0)
    expect(scoreCommand(note!, '进行中')).toBeGreaterThan(0)
    expect(scoreCommand(note!, '项目')).toBeGreaterThan(0)
  })
  it('不匹配返回 0，大小写不敏感', () => {
    expect(scoreCommand(note!, 'zzz')).toBe(0)
    expect(scoreCommand(action!, '打开')).toBeGreaterThan(0)
  })
  it('置顶有小幅加权', () => {
    const two = buildCommandItems({
      ...sources(),
      notes: [meta('a', { title: '同名' }), meta('b', { title: '同名', pinned: true })]
    })
    const pinned = two.find((item) => item.pinned)!
    const plain = two.find((item) => item.kind === 'note' && !item.pinned)!
    expect(scoreCommand(pinned, '同名')).toBeGreaterThan(scoreCommand(plain, '同名'))
  })
})

describe('searchCommandItems', () => {
  const items = buildCommandItems(sources())
  it('按分数排序并限制条数', () => {
    expect(searchCommandItems(items, '打开', { limit: 1 })).toHaveLength(1)
    const hits = searchCommandItems(items, '打开', { limit: 2 })
    expect(hits).toHaveLength(2)
    expect(hits.every((item) => item.kind === 'action')).toBe(true)
    expect(searchCommandItems(items, '发布', { limit: 2 })[0]!.title).toBe('发布计划')
  })
  it('服务端口与命令可搜', () => {
    const hits = searchCommandItems(items, '3000')
    expect(hits.some((item) => item.kind === 'service')).toBe(true)
    expect(searchCommandItems(items, 'node server')[0]!.kind).toBe('service')
  })
  it('文件路径可搜', () => {
    expect(searchCommandItems(items, 'logo.svg')[0]!.kind).toBe('file')
  })
  it('正文补充命中也能进入结果', () => {
    const hits = searchCommandItems(items, '正文里才有的词', {
      extraNoteIds: new Set(['周会'])
    })
    expect(hits.map((i) => i.title)).toContain('周会记录')
  })
  it('空查询返回动作、运行中服务与最近笔记，不含文件和已退出服务', () => {
    const hits = initialCommandItems(items)
    expect(hits.some((i) => i.kind === 'action')).toBe(true)
    expect(hits.some((i) => i.kind === 'file')).toBe(false)
    expect(hits.filter((i) => i.kind === 'service')).toHaveLength(1)
    expect(hits.filter((i) => i.kind === 'service')[0]!.title).toBe('dev-server')
    // 置顶笔记即使很旧也排在最近笔记前
    expect(hits.find((i) => i.kind === 'note')!.title).toBe('置顶笔记')
  })
})

describe('groupCommandItems', () => {
  const items: CommandItem[] = buildCommandItems(sources())
  it('默认按 笔记 / 资源 / 动作 分组，空组省略', () => {
    const groups = groupCommandItems(searchCommandItems(items, 'logo'))
    expect(groups.map((g) => g.key)).toEqual(['resources'])
  })
  it('空查询时动作优先', () => {
    const groups = groupCommandItems(initialCommandItems(items), { actionsFirst: true })
    expect(groups[0]!.key).toBe('actions')
  })
})

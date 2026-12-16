// 笔记 store 的「保存被切走」竞态。
// 打开笔记时,上一篇的保存已经改成后台执行 —— 它完成得比切换晚是常态,
// 这条晚到的回写绝不能碰当前笔记的缓冲:
//   · 不能把新笔记的 dirty 清掉(否则新笔记的输入再也不会被保存);
//   · 旧笔记的冲突不能挂到新笔记的裁决上(否则「使用磁盘版本」会把旧内容灌进新草稿)。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Note, NoteFileStat, NoteFileTextDoc, NoteMeta } from '@shared/notes'

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  list: vi.fn(),
  read: vi.fn(),
  save: vi.fn(),
  search: vi.fn(),
  createFile: vi.fn(),
  renameFile: vi.fn(),
  move: vi.fn(),
  statFile: vi.fn(),
  flushFile: vi.fn(),
  repath: vi.fn()
}))

vi.mock('../lib/utils', () => ({ showToast: mocks.toast }))
vi.mock('../data', () => ({
  dataSource: (): unknown => ({
    notes: {
      list: mocks.list,
      read: mocks.read,
      save: mocks.save,
      search: mocks.search,
      createFile: mocks.createFile,
      renameFile: mocks.renameFile,
      move: mocks.move,
      statFile: mocks.statFile,
      rename: vi.fn()
    }
  })
}))
vi.mock('./files-store', () => ({
  useFilesStore: {
    getState: (): unknown => ({
      file: filesState.file,
      flush: mocks.flushFile,
      repath: mocks.repath
    })
  }
}))

import { useNotesStore } from './notes-store'
import { useNotesViewsStore } from './notes-views-store'
import { todayDate } from '../lib/notes-calendar'

/** files-store 被桩掉了,移动用例用这个对象模拟「当前打开的文件」。 */
const filesState: { file: NoteFileTextDoc | null } = { file: null }

function noteOf(id: string, body: string): Note {
  return {
    id,
    title: id,
    body,
    created: '2026-01-01T00:00:00.000Z',
    updated: '2026-01-01T00:00:00.000Z',
    tags: [],
    pinned: false,
    refs: [],
    excerpt: '',
    mtimeMs: 0,
    size: body.length,
    frontmatterIssues: [],
    refsUnparsed: false,
    opaque: false,
    revision: `rev-${id}-${body}`
  }
}

function metaOf(note: Note): Omit<Note, 'body' | 'revision'> {
  const { body: _body, revision: _revision, ...meta } = note
  return meta
}

function seed(notes: Note[]): void {
  useNotesStore.setState({
    notes: notes.map(metaOf),
    folders: [],
    files: [],
    expanded: new Set(),
    loaded: true,
    error: null,
    query: '',
    searchResults: null,
    currentId: null,
    draft: null,
    openingId: null,
    docSession: 0,
    dirty: false,
    saving: false,
    savedAt: 0,
    externalChanged: false,
    conflict: null
  })
}

/** 把当前微任务队列跑干净(deferred save 的续体都在这里) */
async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0)
}

describe('notes-store:保存期间切换笔记', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mocks.toast.mockReset()
    mocks.list.mockReset()
    mocks.read.mockReset()
    mocks.save.mockReset()
    mocks.search.mockReset()
    mocks.list.mockResolvedValue({
      notes: [],
      folders: [],
      files: [],
      dir: '',
      truncated: 0,
      truncatedFiles: 0,
      error: null
    })
    mocks.search.mockResolvedValue([])
  })

  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
  })

  it('旧笔记的保存完成不清掉新笔记的 dirty,新笔记仍会被保存', async () => {
    const a = noteOf('A', 'a1')
    const b = noteOf('B', 'b1')
    seed([a, b])
    mocks.read.mockImplementation(async (id: string) => (id === 'A' ? a : b))
    const pending: Array<{
      input: { id: string; body: string }
      resolve: (value: unknown) => void
    }> = []
    mocks.save.mockImplementation(
      (input: { id: string; body: string }) =>
        new Promise((resolve) => {
          pending.push({ input, resolve })
        })
    )

    await useNotesStore.getState().open('A')
    useNotesStore.getState().setBody('a2')
    expect(useNotesStore.getState().dirty).toBe(true)

    // 切到 B:不会等 A 的保存;B 显示出来后立刻在 B 里输入
    await useNotesStore.getState().open('B')
    expect(useNotesStore.getState().currentId).toBe('B')
    expect(useNotesStore.getState().draft?.body).toBe('b1')
    expect(pending).toHaveLength(1) // A 的保存在飞

    useNotesStore.getState().setBody('b2')
    expect(useNotesStore.getState().dirty).toBe(true)

    // A 的保存晚到:它的完成只能更新列表,不能动当前草稿
    pending[0]!.resolve({ ok: true, note: noteOf('A', 'a2') })
    await settle()
    expect(useNotesStore.getState().currentId).toBe('B')
    expect(useNotesStore.getState().draft?.body).toBe('b2')
    expect(useNotesStore.getState().dirty).toBe(true) // 关键:B 的 dirty 不能被清掉

    // 900ms 去抖后 B 自己的一次保存带上 b2
    await vi.advanceTimersByTimeAsync(900)
    expect(pending).toHaveLength(2)
    expect(pending[1]!.input.id).toBe('B')
    expect(pending[1]!.input.body).toBe('b2')

    pending[1]!.resolve({ ok: true, note: noteOf('B', 'b2') })
    await settle()
    expect(useNotesStore.getState().dirty).toBe(false)
  })

  it('打开期间又在上一篇里输入:切换前仍把它交给后台保存', async () => {
    const a = noteOf('A', 'a1')
    const b = noteOf('B', 'b1')
    seed([a, b])
    let releaseRead: ((value: Note) => void) | null = null
    mocks.read.mockImplementation((id: string) =>
      id === 'B'
        ? new Promise((resolve) => {
            releaseRead = resolve
          })
        : Promise.resolve(a)
    )
    const saves: Array<{ id: string; body: string }> = []
    mocks.save.mockImplementation(async (input: { id: string; body: string }) => {
      saves.push({ id: input.id, body: input.body })
      return { ok: true, note: noteOf(input.id, input.body) }
    })

    await useNotesStore.getState().open('A')
    const opening = useNotesStore.getState().open('B')
    await settle() // 让 open(B) 的同步段与后台链跑完,此时还停在 A
    expect(useNotesStore.getState().currentId).toBe('A')

    useNotesStore.getState().setBody('a2-读盘期间输入')
    releaseRead!(b)
    await opening
    await settle()

    expect(useNotesStore.getState().currentId).toBe('B')
    expect(useNotesStore.getState().draft?.body).toBe('b1')
    expect(saves).toContainEqual({ id: 'A', body: 'a2-读盘期间输入' })
  })

  it('旧笔记的保存冲突不挂到新笔记上,只提示一次', async () => {
    const a = noteOf('A', 'a1')
    const b = noteOf('B', 'b1')
    seed([a, b])
    mocks.read.mockImplementation(async (id: string) => (id === 'A' ? a : b))
    const pending: Array<(value: unknown) => void> = []
    mocks.save.mockImplementation(
      () =>
        new Promise((resolve) => {
          pending.push(resolve)
        })
    )

    await useNotesStore.getState().open('A')
    useNotesStore.getState().setBody('a2')
    await useNotesStore.getState().open('B')
    expect(pending).toHaveLength(1)

    pending[0]!({ ok: false, kind: 'conflict', latest: noteOf('A', '磁盘上的 A') })
    await settle()

    const state = useNotesStore.getState()
    expect(state.currentId).toBe('B')
    expect(state.draft?.body).toBe('b1')
    expect(state.conflict).toBeNull() // 不能把 A 的 latest 交给 B 的冲突裁决
    expect(mocks.toast).toHaveBeenCalledTimes(1)
  })
})

describe('notes-store:leave(切到文件视图)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mocks.toast.mockReset()
    mocks.read.mockReset()
    mocks.save.mockReset()
    mocks.list.mockResolvedValue({
      notes: [],
      folders: [],
      files: [],
      dir: '',
      truncated: 0,
      truncatedFiles: 0,
      error: null
    })
  })

  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
  })

  it('干净笔记 leave 后清空视图', async () => {
    const a = noteOf('A', 'a1')
    seed([a])
    mocks.read.mockResolvedValue(a)

    await useNotesStore.getState().open('A')
    await useNotesStore.getState().leave()

    const s = useNotesStore.getState()
    expect(s.currentId).toBeNull()
    expect(s.draft).toBeNull()
  })

  it('保存失败时 leave 保留草稿与 dirty,不丢字', async () => {
    const a = noteOf('A', 'a1')
    seed([a])
    mocks.read.mockResolvedValue(a)
    mocks.save.mockResolvedValue({ ok: false, kind: 'io', message: '磁盘不可写' })

    await useNotesStore.getState().open('A')
    useNotesStore.getState().setBody('a2-没存上')
    await useNotesStore.getState().leave()

    const s = useNotesStore.getState()
    expect(s.currentId).toBe('A')
    expect(s.draft?.body).toBe('a2-没存上')
    expect(s.dirty).toBe(true)
    expect(mocks.toast).toHaveBeenCalled()
  })

  it('leave 等保存期间又打开了新笔记:leave 不清新笔记', async () => {
    const a = noteOf('A', 'a1')
    const b = noteOf('B', 'b1')
    seed([a, b])
    mocks.read.mockImplementation(async (id: string) => (id === 'A' ? a : b))
    const pending: Array<(value: unknown) => void> = []
    mocks.save.mockImplementation(
      () =>
        new Promise((resolve) => {
          pending.push(resolve)
        })
    )

    await useNotesStore.getState().open('A')
    useNotesStore.getState().setBody('a2')
    const leaving = useNotesStore.getState().leave()
    await settle()
    expect(pending).toHaveLength(1) // A 的保存在飞

    await useNotesStore.getState().open('B')
    pending[0]!({ ok: true, note: noteOf('A', 'a2') })
    await leaving
    await settle()

    const s = useNotesStore.getState()
    expect(s.currentId).toBe('B')
    expect(s.draft?.body).toBe('b1')
  })
})

describe('notes-store:createFile(新建任意类型的文件)', () => {
  it('成功后重扫列表、展开父目录并返回路径', async () => {
    seed([])
    mocks.list.mockResolvedValue({
      notes: [],
      folders: ['docs'],
      files: [
        {
          path: 'docs/app.js',
          name: 'app.js',
          ext: 'js',
          kind: 'code',
          mime: 'text/javascript',
          size: 0,
          mtimeMs: 1,
          editable: true,
          tooLarge: false
        }
      ],
      dir: '/notes',
      truncated: 0,
      truncatedFiles: 0,
      error: null
    })
    mocks.createFile.mockResolvedValue({
      ok: true,
      file: { path: 'docs/app.js', name: 'app.js', ext: 'js', kind: 'code', mime: 'text/javascript', size: 0, mtimeMs: 1, editable: true, tooLarge: false }
    })

    const path = await useNotesStore.getState().createFile('docs', 'app.js')
    expect(path).toBe('docs/app.js')
    expect(mocks.createFile).toHaveBeenCalledWith({ parent: 'docs', name: 'app.js' })
    expect(useNotesStore.getState().expanded.has('docs')).toBe(true)
    expect(useNotesStore.getState().files.map((f) => f.path)).toContain('docs/app.js')
  })

  it('失败(同名/非法名)返回 null 并提示', async () => {
    seed([])
    mocks.createFile.mockResolvedValue({ ok: false, kind: 'exists', message: '同名文件已存在' })
    expect(await useNotesStore.getState().createFile('', 'app.js')).toBeNull()
    expect(mocks.toast).toHaveBeenCalled()
    expect(mocks.list).not.toHaveBeenCalled()
  })
})

describe('notes-store:renameFile(重命名文件)', () => {
  const renamed = {
    path: 'docs/new.js',
    name: 'new.js',
    ext: 'js',
    kind: 'code',
    mime: 'text/javascript',
    size: 3,
    mtimeMs: 2,
    editable: true,
    tooLarge: false
  }

  it('成功后重扫列表、返回权威元信息并提示', async () => {
    seed([])
    mocks.renameFile.mockResolvedValue({ ok: true, file: renamed })
    mocks.list.mockResolvedValue({
      notes: [],
      folders: ['docs'],
      files: [renamed],
      dir: '/notes',
      truncated: 0,
      truncatedFiles: 0,
      error: null
    })

    const out = await useNotesStore.getState().renameFile('docs/old.js', 'new.js')
    expect(out).toEqual(renamed)
    expect(mocks.renameFile).toHaveBeenCalledWith({ path: 'docs/old.js', name: 'new.js' })
    expect(useNotesStore.getState().files.map((f) => f.path)).toContain('docs/new.js')
    expect(mocks.toast).toHaveBeenCalled()
  })

  it('同名 / 失败返回 null 并提示', async () => {
    seed([])
    mocks.renameFile.mockResolvedValue({ ok: false, kind: 'exists', message: '同名文件已存在' })
    expect(await useNotesStore.getState().renameFile('a.js', 'b.js')).toBeNull()
    expect(mocks.toast).toHaveBeenCalled()
    expect(mocks.list).not.toHaveBeenCalled()
  })
})

const emptyList = {
  notes: [],
  folders: [] as string[],
  files: [] as NoteFileStat[],
  dir: '/notes',
  truncated: 0,
  truncatedFiles: 0,
  error: null
}

function fileDoc(path: string): NoteFileTextDoc {
  const name = path.slice(path.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  return {
    path,
    name,
    ext: dot < 0 ? '' : name.slice(dot + 1),
    kind: 'text',
    mime: 'text/plain',
    size: 4,
    mtimeMs: 1,
    editable: true,
    tooLarge: false,
    revision: 'rev-1',
    encoding: 'utf8',
    eol: '\n',
    text: 'hello'
  }
}

describe('notes-store:moveNote(拖拽移动)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mocks.toast.mockReset()
    mocks.move.mockReset()
    mocks.statFile.mockReset()
    mocks.flushFile.mockReset()
    mocks.repath.mockReset()
    mocks.list.mockReset()
    mocks.list.mockResolvedValue(emptyList)
    mocks.flushFile.mockResolvedValue(undefined)
    filesState.file = null
    useNotesStore.setState({
      moving: false,
      draft: null,
      currentId: null,
      dirty: false,
      expanded: new Set(),
      selectedFolder: ''
    })
  })

  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
    filesState.file = null
  })

  it('move 挂起时 moving 为真,结束后为假;挂起期间第二次调用不再请求', async () => {
    let release: ((value: unknown) => void) | null = null
    mocks.move.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve
        })
    )

    const first = useNotesStore.getState().moveNote('甲', '乙', 'folder')
    await vi.advanceTimersByTimeAsync(0)
    expect(useNotesStore.getState().moving).toBe(true)
    expect(mocks.move).toHaveBeenCalledTimes(1)

    await useNotesStore.getState().moveNote('甲', '丙', 'folder')
    expect(mocks.move).toHaveBeenCalledTimes(1)

    release!({ ok: true, id: '乙/甲' })
    await first
    expect(useNotesStore.getState().moving).toBe(false)
    expect([...useNotesStore.getState().expanded]).toEqual(['乙'])
    // 目录树播完才清。这里不挂目录树,落地信息留着。
    expect(useNotesStore.getState().moveLand).toEqual({ fromId: '甲', toId: '乙/甲', kind: 'folder' })
  })

  it('移动失败也要清掉 moving', async () => {
    useNotesStore.setState({ moveLand: { fromId: '旧', toId: '旧/处', kind: 'note' } })
    mocks.move.mockResolvedValue({ ok: false, message: '不能把目录移动到它自己里面' })
    await useNotesStore.getState().moveNote('甲', '甲', 'folder')
    expect(useNotesStore.getState().moving).toBe(false)
    expect(useNotesStore.getState().moveLand).toBeNull()
    expect(mocks.toast).toHaveBeenCalled()
    expect(mocks.list).not.toHaveBeenCalled()
  })

  it('打开的文件路径跟着换,展开的子目录前缀和目标祖先一起换', async () => {
    filesState.file = fileDoc('甲/note.txt')
    useNotesStore.setState({
      expanded: new Set(['甲', '甲/子', '旁路']),
      selectedFolder: '甲/子'
    })
    const next: NoteFileStat = {
      path: '乙/甲/note.txt',
      name: 'note.txt',
      ext: 'txt',
      kind: 'text',
      mime: 'text/plain',
      size: 4,
      mtimeMs: 2,
      editable: true,
      tooLarge: false
    }
    mocks.move.mockResolvedValue({ ok: true, id: '乙/甲' })
    mocks.statFile.mockResolvedValue(next)

    await useNotesStore.getState().moveNote('甲', '乙', 'folder')

    expect(mocks.flushFile).toHaveBeenCalledTimes(1)
    expect(mocks.statFile).toHaveBeenCalledWith('乙/甲/note.txt')
    expect(mocks.repath).toHaveBeenCalledWith('甲/note.txt', next)
    expect([...useNotesStore.getState().expanded].sort()).toEqual(['乙', '乙/甲', '乙/甲/子', '旁路'])
    expect(useNotesStore.getState().selectedFolder).toBe('乙/甲/子')
    expect(useNotesStore.getState().moving).toBe(false)
    expect(useNotesStore.getState().moveLand).toEqual({ fromId: '甲', toId: '乙/甲', kind: 'folder' })
  })

  it('文件移动直接用返回的元信息,不再 stat', async () => {
    filesState.file = fileDoc('pic.png')
    const next: NoteFileStat = {
      path: '乙/pic.png',
      name: 'pic.png',
      ext: 'png',
      kind: 'image',
      mime: 'image/png',
      size: 4,
      mtimeMs: 2,
      editable: false,
      tooLarge: false
    }
    mocks.move.mockResolvedValue({ ok: true, id: '乙/pic.png', file: next })

    await useNotesStore.getState().moveNote('pic.png', '乙', 'file')

    expect(mocks.statFile).not.toHaveBeenCalled()
    expect(mocks.repath).toHaveBeenCalledWith('pic.png', next)
    expect([...useNotesStore.getState().expanded]).toEqual(['乙'])
    expect(useNotesStore.getState().moveLand).toEqual({ fromId: 'pic.png', toId: '乙/pic.png', kind: 'file' })
  })
})

describe('notes-store:文件行置顶', () => {
  const png = {
    path: '素材/图.png',
    name: '图.png',
    ext: 'png',
    size: 4,
    mtimeMs: 1
  }

  beforeEach(() => {
    mocks.toast.mockReset()
    mocks.list.mockReset()
    mocks.renameFile.mockReset()
    mocks.list.mockResolvedValue({
      notes: [],
      folders: ['素材'],
      files: [png],
      dir: '/notes',
      truncated: 0,
      truncatedFiles: 0,
      error: null
    })
    useNotesStore.setState({
      files: [png],
      folders: ['素材'],
      dir: '/notes',
      loaded: true,
      pinnedFiles: [],
      pinnedOrder: [],
      pinnedCollapsed: false
    })
  })

  it('置顶 / 取消置顶只改列表,不碰文件字节', () => {
    useNotesStore.getState().setFilePinned(png.path, true)
    expect(useNotesStore.getState().pinnedFiles).toEqual([png.path])

    useNotesStore.getState().setFilePinned(png.path, false)
    expect(useNotesStore.getState().pinnedFiles).toEqual([])
  })

  it('不存在的文件不会被置顶', () => {
    useNotesStore.getState().setFilePinned('走了.png', true)
    expect(useNotesStore.getState().pinnedFiles).toEqual([])
  })

  it('拖动排序按混排顺序的下标挪动,未置顶的路径不动', () => {
    const txt = (path: string) => ({
      path,
      name: path,
      ext: 'txt',
      size: 2,
      mtimeMs: 1
    })
    const files = [txt('a.txt'), txt('b.txt'), txt('c.txt')]
    useNotesStore.setState({
      files,
      pinnedOrder: ['f:a.txt', 'f:b.txt', 'f:c.txt'],
      pinnedFiles: ['a.txt', 'b.txt', 'c.txt']
    })

    useNotesStore.getState().reorderPinned('file', 'c.txt', 0)
    expect(useNotesStore.getState().pinnedFiles).toEqual(['c.txt', 'a.txt', 'b.txt'])

    useNotesStore.getState().reorderPinned('file', 'c.txt', 3)
    expect(useNotesStore.getState().pinnedFiles).toEqual(['a.txt', 'b.txt', 'c.txt'])

    useNotesStore.getState().reorderPinned('file', '走了.txt', 0)
    expect(useNotesStore.getState().pinnedFiles).toEqual(['a.txt', 'b.txt', 'c.txt'])
  })

  it('改名后 pin 跟着服务端返回的新路径', async () => {
    useNotesStore.setState({
      pinnedOrder: [`f:${png.path}`],
      pinnedFiles: [png.path]
    })
    const next: NoteFileStat = {
      path: '素材/新名字.png',
      name: '新名字.png',
      ext: 'png',
      kind: 'image',
      mime: 'image/png',
      size: 4,
      mtimeMs: 2,
      editable: false,
      tooLarge: false
    }
    mocks.renameFile.mockResolvedValue({ ok: true, file: next })
    mocks.list.mockResolvedValue({
      notes: [],
      folders: ['素材'],
      files: [next],
      dir: '/notes',
      truncated: 0,
      truncatedFiles: 0,
      error: null
    })

    await useNotesStore.getState().renameFile(png.path, next.name)

    expect(useNotesStore.getState().pinnedFiles).toEqual([next.path])
  })

  it('改成 .md 变成笔记后不再保留文件 pin', async () => {
    useNotesStore.setState({
      pinnedOrder: [`f:${png.path}`],
      pinnedFiles: [png.path]
    })
    const next: NoteFileStat = {
      path: '素材/笔记.md',
      name: '笔记.md',
      ext: 'md',
      kind: 'markdown',
      mime: 'text/markdown',
      size: 4,
      mtimeMs: 2,
      editable: true,
      tooLarge: false
    }
    mocks.renameFile.mockResolvedValue({ ok: true, file: next })
    mocks.list.mockResolvedValue({
      notes: [],
      folders: ['素材'],
      files: [],
      dir: '/notes',
      truncated: 0,
      truncatedFiles: 0,
      error: null
    })

    await useNotesStore.getState().renameFile(png.path, next.name)

    expect(useNotesStore.getState().pinnedFiles).toEqual([])
  })
})

describe('置顶区混排顺序', () => {
  const note = (id: string, pinned = true): NoteMeta => ({
    id,
    title: id,
    created: '2026-01-01T00:00:00+08:00',
    updated: '2026-01-01T00:00:00+08:00',
    tags: [],
    pinned,
    refs: [],
    excerpt: '',
    mtimeMs: 1,
    size: 1,
    frontmatterIssues: [],
    refsUnparsed: false,
    opaque: false
  })

  const txt = (path: string) => ({ path, name: path, ext: 'txt', size: 2, mtimeMs: 1 })

  const payload = (notes: NoteMeta[], files: { path: string; name: string; ext: string; size: number; mtimeMs: number }[] = []) => ({
    notes,
    folders: [],
    files,
    dir: '/notes',
    truncated: 0,
    truncatedFiles: 0,
    error: null
  })

  beforeEach(() => {
    mocks.toast.mockReset()
    mocks.list.mockReset()
    useNotesStore.setState({
      notes: [note('a'), note('b'), note('c')],
      folders: [],
      files: [txt('x.txt')],
      dir: '/notes',
      loaded: true,
      pinnedFiles: [],
      pinnedOrder: ['n:a', 'n:b', 'n:c']
    })
  })

  it('笔记与文件在同一条顺序里任意交错拖动', () => {
    useNotesStore.setState({
      pinnedOrder: ['n:a', 'f:x.txt', 'n:b', 'n:c'],
      pinnedFiles: ['x.txt']
    })

    useNotesStore.getState().reorderPinned('file', 'x.txt', 0)
    expect(useNotesStore.getState().pinnedOrder).toEqual(['f:x.txt', 'n:a', 'n:b', 'n:c'])
    expect(useNotesStore.getState().pinnedFiles).toEqual(['x.txt'])

    useNotesStore.getState().reorderPinned('note', 'c', 0)
    expect(useNotesStore.getState().pinnedOrder).toEqual(['n:c', 'f:x.txt', 'n:a', 'n:b'])

    useNotesStore.getState().reorderPinned('note', '不在了', 0)
    expect(useNotesStore.getState().pinnedOrder).toEqual(['n:c', 'f:x.txt', 'n:a', 'n:b'])
  })

  it('新置顶的文件插到最前,取消置顶就从顺序里移除', () => {
    useNotesStore.setState({ pinnedOrder: ['n:a'], pinnedFiles: [] })
    useNotesStore.getState().setFilePinned('x.txt', true)
    expect(useNotesStore.getState().pinnedOrder).toEqual(['f:x.txt', 'n:a'])
    expect(useNotesStore.getState().pinnedFiles).toEqual(['x.txt'])

    useNotesStore.getState().setFilePinned('x.txt', false)
    expect(useNotesStore.getState().pinnedOrder).toEqual(['n:a'])
    expect(useNotesStore.getState().pinnedFiles).toEqual([])
  })

  it('取消置顶的笔记在 reload 后从顺序里移除,文件条目保留', async () => {
    useNotesStore.setState({ pinnedOrder: ['n:a', 'f:x.txt', 'n:b', 'n:c'], pinnedFiles: ['x.txt'] })
    mocks.list.mockResolvedValue(payload([note('a'), note('b', false), note('c')], [txt('x.txt')]))
    await useNotesStore.getState().load()
    expect(useNotesStore.getState().pinnedOrder).toEqual(['n:a', 'f:x.txt', 'n:c'])
  })

  it('升级前就置顶的笔记 / 旧的文件 pin 在首次加载后补到末尾', async () => {
    // 模拟升级后第一次打开:内存里还没加载过,只有旧 key
    useNotesStore.setState({ pinnedOrder: [], pinnedFiles: [], loaded: false })
    mocks.list.mockResolvedValue(
      payload([note('x'), note('y'), note('z', false)], [txt('old.txt')])
    )
    // 旧 key 里的文件 pin(迁移用)
    vi.stubGlobal('localStorage', {
      getItem: (key: string) =>
        key === 'launcherNotesPinnedFiles'
          ? JSON.stringify({ '/notes': ['old.txt'] })
          : null,
      setItem: (): void => undefined
    })
    try {
      await useNotesStore.getState().load()
    } finally {
      vi.unstubAllGlobals()
    }
    expect(useNotesStore.getState().pinnedOrder).toEqual(['n:x', 'n:y', 'f:old.txt'])
    expect(useNotesStore.getState().pinnedFiles).toEqual(['old.txt'])
  })

  it('文件被删除后 reload 把它的条目 prune 掉', async () => {
    useNotesStore.setState({ pinnedOrder: ['f:x.txt', 'n:a'], pinnedFiles: ['x.txt'] })
    mocks.list.mockResolvedValue(payload([note('a')], []))
    await useNotesStore.getState().load()
    expect(useNotesStore.getState().pinnedOrder).toEqual(['n:a'])
    expect(useNotesStore.getState().pinnedFiles).toEqual([])
  })
})

describe('notes-store:历史占位残片自愈', () => {
  it('打开带 m0 + 私有区哨兵的笔记，草稿里已是干净的高亮', async () => {
    const mark = String.fromCharCode(0xe000)
    const broken = noteOf('BROKEN', `> [!TIP] 标题、m0${mark}代码块${mark}、图片${mark}`)
    seed([broken])
    mocks.read.mockReset()
    mocks.read.mockResolvedValue(broken)
    await useNotesStore.getState().open('BROKEN')
    expect(useNotesStore.getState().draft?.body).toBe('> [!TIP] 标题、==代码块==、图片')
  })
})

describe('notes-store:日记视图模式与待定的一天', () => {
  it('日记默认实时;两个视图模式的 key 互不影响', () => {
    expect(useNotesStore.getState().dailyViewMode).toBe('live')
    const viewBefore = useNotesStore.getState().viewMode
    const mem = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => mem.get(key) ?? null,
      setItem: (key: string, value: string) => mem.set(key, value)
    })
    try {
      useNotesStore.getState().setDailyViewMode('edit')
      expect(mem.get('launcherNotesDailyViewMode')).toBe('edit')
      expect(mem.has('launcherNotesViewMode')).toBe(false)
      // 普通笔记的偏好完全不动。主干默认是实时,不假定旧的分栏默认值。
      expect(useNotesStore.getState().viewMode).toBe(viewBefore)
    } finally {
      vi.unstubAllGlobals()
      useNotesStore.getState().setDailyViewMode('live')
    }
  })

  it('openPendingDay:清掉日历与目录选中,保留日期本身', () => {
    useNotesStore.setState({
      pendingDay: null,
      calendarOpen: true,
      calendarMonth: '2026-11',
      calendarSelected: '2026-11-24',
      selectedFolder: '工作',
      currentId: null,
      draft: null,
      dirty: false,
      saving: false
    })
    useNotesStore.getState().openPendingDay('2026-11-25')
    const s = useNotesStore.getState()
    expect(s.pendingDay).toBe('2026-11-25')
    expect(s.calendarOpen).toBe(false)
    expect(s.selectedFolder).toBe('')
    // 日历自己记住的月/选中不被待定日改写
    expect(s.calendarMonth).toBe('2026-11')
    expect(s.calendarSelected).toBe('2026-11-24')
  })

  it('打开笔记(包括点回当前这篇)立即退出待定日', async () => {
    useNotesStore.setState({ pendingDay: '2026-11-25', currentId: 'a', openingId: null })
    await useNotesStore.getState().open('a')
    expect(useNotesStore.getState().pendingDay).toBeNull()
  })

  it('进日历、点目录、关笔记都会清掉待定日', async () => {
    useNotesStore.setState({ pendingDay: '2026-11-25' })
    useNotesStore.getState().setSelectedFolder('工作')
    expect(useNotesStore.getState().pendingDay).toBeNull()

    useNotesStore.setState({ pendingDay: '2026-11-25', currentId: null, draft: null })
    useNotesStore.getState().openCalendar()
    expect(useNotesStore.getState().pendingDay).toBeNull()

    useNotesStore.setState({ pendingDay: '2026-11-25', currentId: null, draft: null })
    await useNotesStore.getState().close()
    expect(useNotesStore.getState().pendingDay).toBeNull()

    useNotesStore.setState({ pendingDay: '2026-11-25' })
    useNotesStore.getState().clearPendingDay()
    expect(useNotesStore.getState().pendingDay).toBeNull()
  })

  it('普通笔记也能选实时:写自己的 key,不影响日记的偏好', () => {
    const mem = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => mem.get(key) ?? null,
      setItem: (key: string, value: string) => mem.set(key, value)
    })
    try {
      useNotesStore.setState({ dailyViewMode: 'edit' })
      useNotesStore.getState().setViewMode('live')
      expect(mem.get('launcherNotesViewMode')).toBe('live')
      expect(mem.has('launcherNotesDailyViewMode')).toBe(false)
      expect(useNotesStore.getState().dailyViewMode).toBe('edit')
    } finally {
      vi.unstubAllGlobals()
      useNotesStore.setState({ dailyViewMode: 'live' })
      useNotesStore.getState().setViewMode('split')
    }
  })

  it('openCalendar:首次打开选中今天;同月保留上次选中;跨月清掉选中', () => {
    const today = todayDate(new Date())
    const month = today.slice(0, 7)
    // 挑一个肯定不是今天的日子来验证「保留上次选中」
    const otherDay = today.endsWith('-01') ? `${month}-02` : `${month}-01`

    useNotesStore.setState({
      calendarOpen: false,
      calendarMonth: '',
      calendarSelected: '',
      currentId: null,
      draft: null
    })
    useNotesStore.getState().openCalendar()
    expect(useNotesStore.getState().calendarMonth).toBe(month)
    expect(useNotesStore.getState().calendarSelected).toBe(today)

    useNotesStore.setState({ calendarOpen: false, calendarSelected: otherDay })
    useNotesStore.getState().openCalendar()
    expect(useNotesStore.getState().calendarSelected).toBe(otherDay)

    // 停在上个月:打开时月份与选中都保留,不跳回今天
    useNotesStore.setState({
      calendarOpen: false,
      calendarMonth: '2000-01',
      calendarSelected: '2000-01-15'
    })
    useNotesStore.getState().openCalendar()
    expect(useNotesStore.getState().calendarMonth).toBe('2000-01')
    expect(useNotesStore.getState().calendarSelected).toBe('2000-01-15')

    // 月份不是今天所在月、也没有选中:不替用户选一天
    useNotesStore.setState({ calendarOpen: false, calendarMonth: '2000-01', calendarSelected: '' })
    useNotesStore.getState().openCalendar()
    expect(useNotesStore.getState().calendarSelected).toBe('')
  })
})

describe('notes-store:今日页', () => {
  beforeEach(() => {
    seed([])
    useNotesViewsStore.getState().close()
    useNotesStore.setState({
      calendarOpen: false,
      calendarMonth: '',
      calendarSelected: '',
      todayOpen: false,
      pendingDay: null,
      selectedFolder: ''
    })
  })

  it('openToday 与日历 / 待定日 / 聚合视图 / 目录选中互斥', () => {
    useNotesStore.setState({
      calendarOpen: true,
      pendingDay: '2026-01-01',
      selectedFolder: '目录'
    })
    useNotesViewsStore.getState().openViews('kanban')

    useNotesStore.getState().openToday()

    const s = useNotesStore.getState()
    expect(s.todayOpen).toBe(true)
    expect(s.calendarOpen).toBe(false)
    expect(s.pendingDay).toBeNull()
    expect(s.selectedFolder).toBe('')
    expect(useNotesViewsStore.getState().open).toBe(false)
  })

  it('打开日历 / 选目录 / 待定的一天都会关掉今日', () => {
    useNotesStore.setState({ todayOpen: true })
    useNotesStore.getState().openCalendar()
    expect(useNotesStore.getState().todayOpen).toBe(false)

    useNotesStore.setState({ todayOpen: true })
    useNotesStore.getState().setSelectedFolder('目录')
    expect(useNotesStore.getState().todayOpen).toBe(false)

    useNotesStore.setState({ todayOpen: true })
    useNotesStore.getState().openPendingDay('2026-01-02')
    expect(useNotesStore.getState().todayOpen).toBe(false)
  })

  it('任何路径打开笔记都会关掉今日', async () => {
    useNotesStore.setState({ todayOpen: true })
    mocks.read.mockResolvedValue(noteOf('a', '正文'))
    await useNotesStore.getState().open('a')
    expect(useNotesStore.getState().todayOpen).toBe(false)
    expect(useNotesStore.getState().currentId).toBe('a')
  })

  it('closeToday 只关今日,不动其他状态', () => {
    useNotesStore.setState({ todayOpen: true, calendarOpen: false })
    useNotesStore.getState().closeToday()
    expect(useNotesStore.getState().todayOpen).toBe(false)
  })
})

describe('notes-store:文档属性', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mocks.toast.mockReset()
    mocks.list.mockReset()
    mocks.read.mockReset()
    mocks.save.mockReset()
    mocks.search.mockReset()
    mocks.list.mockResolvedValue({
      notes: [],
      folders: [],
      files: [],
      dir: '',
      truncated: 0,
      truncatedFiles: 0,
      error: null
    })
    mocks.search.mockResolvedValue([])
  })

  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
  })

  function noted(extra: Partial<Note> = {}): Note {
    return {
      ...noteOf('A', '正文'),
      properties: { status: '待办', priority: '高' },
      date: '2026-11-24',
      ...extra
    }
  }

  async function opened(extra: Partial<Note> = {}): Promise<Note> {
    const note = noted(extra)
    seed([note])
    mocks.read.mockResolvedValue(note)
    mocks.save.mockImplementation(async () => ({ ok: true, note }))
    await useNotesStore.getState().open('A')
    return note
  }

  it('打开笔记时带出属性与 date，并记下基线', async () => {
    await opened()
    const d = useNotesStore.getState().draft!
    expect(d.properties).toEqual({ status: '待办', priority: '高' })
    expect(d.propertyBase).toEqual(d.properties)
    expect(d.date).toBe('2026-11-24')
    expect(d.dateBase).toBe('2026-11-24')
  })

  it('保存只带差异：改一条属性只发这一条', async () => {
    await opened()
    useNotesStore.getState().setProperty('status', '进行中')
    expect(useNotesStore.getState().dirty).toBe(true)
    await useNotesStore.getState().flush()
    const input = mocks.save.mock.calls.at(-1)![0]
    expect(input.meta.properties).toEqual({ status: '进行中' })
    expect(input.meta.date).toBeUndefined() // 没变就不发
    expect(useNotesStore.getState().draft!.propertyBase).toEqual({
      status: '待办',
      priority: '高'
    })
  })

  it('删除属性发 null；清除日期发 null', async () => {
    await opened()
    useNotesStore.getState().deleteProperty('status')
    useNotesStore.getState().setDate('')
    await useNotesStore.getState().flush()
    const input = mocks.save.mock.calls.at(-1)![0]
    expect(input.meta.properties).toEqual({ status: null })
    expect(input.meta.date).toBeNull()
  })

  it('新增属性与改日期一起保存', async () => {
    const note = await opened()
    mocks.save.mockImplementation(async () => ({
      ok: true,
      note: {
        ...note,
        properties: { status: '待办', priority: '高', owner: '甲' },
        date: '2026-12-01'
      }
    }))
    useNotesStore.getState().setProperty('owner', '甲')
    useNotesStore.getState().setDate('2026-12-01')
    await useNotesStore.getState().flush()
    const input = mocks.save.mock.calls.at(-1)![0]
    expect(input.meta.properties).toEqual({ owner: '甲' })
    expect(input.meta.date).toBe('2026-12-01')
    expect(useNotesStore.getState().draft!.propertyBase.owner).toBe('甲')
    expect(useNotesStore.getState().draft!.dateBase).toBe('2026-12-01')
  })

  it('非法键 / 系统键 / 空值 / 非法日期都不进草稿，也不标脏', async () => {
    await opened()
    const before = useNotesStore.getState().draft
    useNotesStore.getState().setProperty('title', 'x')
    useNotesStore.getState().setProperty('has space', 'x')
    useNotesStore.getState().setProperty('status', '   ')
    useNotesStore.getState().setDate('2026-02-30')
    const after = useNotesStore.getState().draft
    expect(after).toBe(before)
    expect(useNotesStore.getState().dirty).toBe(false)
  })

  it('保存期间又改属性：回写基线但保持 dirty，再存一次', async () => {
    const note = await opened()
    let resolve!: (v: unknown) => void
    mocks.save.mockImplementationOnce(
      (input: unknown) =>
        new Promise((r) => {
          resolve = r
        })
    )
    useNotesStore.getState().setProperty('status', '进行中')
    const flushing = useNotesStore.getState().flush()
    useNotesStore.getState().setProperty('status', '完成')
    resolve({ ok: true, note })
    await flushing
    await settle()
    const d = useNotesStore.getState().draft!
    expect(d.properties.status).toBe('完成')
    expect(d.propertyBase.status).toBe('待办') // 基线来自这次保存的回读
    expect(useNotesStore.getState().dirty).toBe(true) // 第二次改动仍待保存
  })
})

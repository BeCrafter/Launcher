import { beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_VIEW_SORT } from '../lib/notes-views'
import { EMPTY_VIEWS_FILTERS, useNotesViewsStore } from './notes-views-store'

function reset(): void {
  useNotesViewsStore.setState({
    open: false,
    tab: 'table',
    filters: { ...EMPTY_VIEWS_FILTERS },
    groupBy: 'status',
    sort: { ...DEFAULT_VIEW_SORT },
    scroll: { tableTop: 0, tableLeft: 0, boardLeft: 0, columns: {} }
  })
}

beforeEach(reset)

describe('notes-views-store 会话状态', () => {
  it('setFilters 合并字段,clearFilters 只清筛选', () => {
    const store = useNotesViewsStore.getState()
    store.setFilters({ query: 'alpha', folder: '工作' })
    store.setFilters({ tag: 'todo', propKey: 'status', propValue: '待办' })
    store.setGroupBy('priority')
    store.setSort({ key: 'title', dir: 'asc' })

    expect(useNotesViewsStore.getState().filters).toEqual({
      query: 'alpha',
      folder: '工作',
      tag: 'todo',
      propKey: 'status',
      propValue: '待办'
    })

    useNotesViewsStore.getState().clearFilters()
    expect(useNotesViewsStore.getState().filters).toEqual(EMPTY_VIEWS_FILTERS)
    expect(useNotesViewsStore.getState().groupBy).toBe('priority')
    expect(useNotesViewsStore.getState().sort).toEqual({ key: 'title', dir: 'asc' })
  })

  it('close 与重新 openViews 都保留筛选 / 排序 / 分组 / 滚动', () => {
    const store = useNotesViewsStore.getState()
    store.setFilters({ query: 'keep' })
    store.setGroupBy('priority')
    store.setSort({ key: 'updated', dir: 'asc' })
    store.rememberTableScroll(120, 30)
    store.rememberBoardScroll(80)
    store.rememberColumnScroll('priority:high', 44)
    store.openViews('kanban')

    useNotesViewsStore.getState().close()
    expect(useNotesViewsStore.getState().open).toBe(false)

    useNotesViewsStore.getState().openViews()
    const after = useNotesViewsStore.getState()
    expect(after.open).toBe(true)
    expect(after.tab).toBe('kanban')
    expect(after.filters.query).toBe('keep')
    expect(after.groupBy).toBe('priority')
    expect(after.sort).toEqual({ key: 'updated', dir: 'asc' })
    expect(after.scroll).toEqual({
      tableTop: 120,
      tableLeft: 30,
      boardLeft: 80,
      columns: { 'priority:high': 44 }
    })
  })

  it('滚动位置按轴与列键分别记录', () => {
    const store = useNotesViewsStore.getState()
    store.rememberTableScroll(10, 20)
    store.rememberColumnScroll('status:待办', 30)
    store.rememberColumnScroll('status:进行中', 40)
    store.rememberBoardScroll(50)

    expect(useNotesViewsStore.getState().scroll).toEqual({
      tableTop: 10,
      tableLeft: 20,
      boardLeft: 50,
      columns: { 'status:待办': 30, 'status:进行中': 40 }
    })
  })
})

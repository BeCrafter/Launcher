// 聚合视图(表格 / 看板)的开关、页签与会话状态。
//
// 独立于 notes-store:编辑器正在另一条分支重写,把「视图」状态放这里,
// 合并时只需在 notes-store 里加几行 close(),不用改动它的 state 结构。
//
// 筛选 / 排序 / 分组 / 滚动是会话状态:从笔记返回、或从底栏重新进入「视图」
// 都要保持上次的位置。只有页签写 localStorage,重启后仍停在表格 / 看板。

import { create } from 'zustand'
import { DEFAULT_VIEW_SORT, type ViewSort } from '../lib/notes-views'

export type NotesViewsTab = 'table' | 'kanban'

export interface ViewsFilters {
  query: string
  folder: string | null
  tag: string | null
  propKey: string
  propValue: string
}

export interface ViewsScroll {
  tableTop: number
  tableLeft: number
  boardLeft: number
  /** key = `${groupBy}:${value ?? ''}`;切分组字段不串列 */
  columns: Record<string, number>
}

export const EMPTY_VIEWS_FILTERS: ViewsFilters = {
  query: '',
  folder: null,
  tag: null,
  propKey: '',
  propValue: ''
}

function emptyScroll(): ViewsScroll {
  return { tableTop: 0, tableLeft: 0, boardLeft: 0, columns: {} }
}

const TAB_LS_KEY = 'launcherNotesViewsTab'

function readTab(): NotesViewsTab {
  try {
    return localStorage.getItem(TAB_LS_KEY) === 'kanban' ? 'kanban' : 'table'
  } catch {
    return 'table'
  }
}

function writeTab(tab: NotesViewsTab): void {
  try {
    localStorage.setItem(TAB_LS_KEY, tab)
  } catch {
    /* 记不住偏好不是错误 */
  }
}

interface NotesViewsState {
  open: boolean
  tab: NotesViewsTab
  filters: ViewsFilters
  groupBy: string
  sort: ViewSort
  scroll: ViewsScroll
  /** 打开聚合页;带 tab 时同时切页签(并记住) */
  openViews: (tab?: NotesViewsTab) => void
  setTab: (tab: NotesViewsTab) => void
  close: () => void
  setFilters: (patch: Partial<ViewsFilters>) => void
  clearFilters: () => void
  setGroupBy: (key: string) => void
  setSort: (sort: ViewSort) => void
  rememberTableScroll: (top: number, left: number) => void
  rememberBoardScroll: (left: number) => void
  rememberColumnScroll: (key: string, top: number) => void
}

export const useNotesViewsStore = create<NotesViewsState>((set) => ({
  open: false,
  tab: readTab(),
  filters: { ...EMPTY_VIEWS_FILTERS },
  groupBy: 'status',
  sort: { ...DEFAULT_VIEW_SORT },
  scroll: emptyScroll(),
  openViews: (tab) => {
    if (tab !== undefined) {
      writeTab(tab)
      set({ open: true, tab })
    } else {
      set({ open: true })
    }
  },
  setTab: (tab) => {
    writeTab(tab)
    set({ tab })
  },
  // 只关页面,筛选 / 排序 / 分组 / 滚动留给下一次进入
  close: () => set({ open: false }),
  setFilters: (patch) => set((s) => ({ filters: { ...s.filters, ...patch } })),
  clearFilters: () => set({ filters: { ...EMPTY_VIEWS_FILTERS } }),
  setGroupBy: (key) => set({ groupBy: key }),
  setSort: (sort) => set({ sort }),
  rememberTableScroll: (tableTop, tableLeft) =>
    set((s) => ({ scroll: { ...s.scroll, tableTop, tableLeft } })),
  rememberBoardScroll: (boardLeft) => set((s) => ({ scroll: { ...s.scroll, boardLeft } })),
  rememberColumnScroll: (key, top) =>
    set((s) => ({
      scroll: { ...s.scroll, columns: { ...s.scroll.columns, [key]: top } }
    }))
}))

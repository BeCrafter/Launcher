// 「当前活动文档」的协调:同一时刻只有一篇笔记或一个文件。
// 两个 store 各自独立、互不 import;切换语义只在这一层收口,组件不要自己拼。
//
// 约定:先让**目标**开始打开(它的 openingId/openingPath 会同步置上,视图立刻切过去),
// 再让**来源**在后台保存并收起 —— 这样点击后的下一帧就是目标文档,不会被上一份的保存卡住。
//
// 另外记一份「从哪儿跳过来的」:白板卡片、聚合视图(表格 / 看板)、日历、今日
// 都是文档页之外的整页入口,从那里跳走以后文档页头部要能一键/一按 Esc 回到原页面,
// 并恢复离开前的状态。普通目录点击不记来源,避免任何文档都挂返回。

import { create } from 'zustand'
import { baseNameOf, parentOf } from '@shared/notes'
import { useFilesStore } from '../../state/files-store'
import { useNotesStore } from '../../state/notes-store'
import { useNotesViewsStore, type NotesViewsTab } from '../../state/notes-views-store'
import { useSettingsStore } from '../../state/settings-store'
import { openOrCreateDaily, type DailyOpenResult } from '../../lib/daily-note'
import { dailyNoteId, resolveDailyDir } from '../../lib/note-template'
import { cleanIpcErrorMessage } from '../../lib/ipc-error'
import { showToast } from '../../lib/utils'
import { getCurrentLang, makeT } from '../../i18n'

const t = (): ((k: string) => string) => makeT(getCurrentLang())

/**
 * 当前要显示的文档种类。**按用户最后一次点击同步切换**,而不是从两个 store 的状态反推:
 * 笔记的 leave()/文件的 leave() 都是异步保存,反推会在「旧文档还没收完」的窗口里
 * 把刚点开的新文档又盖回去(两个 store 同时非空时无法判断谁更晚)。
 */
const useActiveDoc = create<{ kind: 'note' | 'file' }>(() => ({ kind: 'note' }))

export function useActiveDocKind(): 'note' | 'file' {
  return useActiveDoc((s) => s.kind)
}

/**
 * 文档页要回到的上一站。白板带路径与显示名;聚合视图只带页签(筛选等状态在
 * views-store 里);日历带月份与选中日,返回时精确复原。
 *
 * `note` 是笔记内跳转(关系图 / 反向链接 / 已解析双链):带上上一篇的 id 与标题,
 * 以及离开时的阅读位置。它和整页来源共用一条栈,所以
 * 「日历 → A → 关系图 B」可以逐层退回日历。
 */
export interface NoteReturnScroll {
  /** 预览滚动容器的 scrollTop */
  previewTop: number
  /** 编辑器视口顶部的源码行(0 起) */
  editorLine: number
}

export type DocOrigin =
  | { kind: 'board'; path: string; name: string }
  | { kind: 'views'; tab: NotesViewsTab }
  | { kind: 'calendar'; month: string; selected: string }
  | { kind: 'today' }
  | { kind: 'note'; id: string; name: string; scroll?: NoteReturnScroll }

/** 嵌套跳转(白板 → 子白板 → 笔记)只在会话里保留最近几层。 */
const ORIGIN_LIMIT = 8

const useDocOrigins = create<{ origins: DocOrigin[] }>(() => ({ origins: [] }))

/** 文档页头部的返回入口读它:栈顶就是上一站(页面或上一篇笔记)。 */
export function useDocOrigin(): DocOrigin | null {
  return useDocOrigins((s) => s.origins[s.origins.length - 1] ?? null)
}

/**
 * 返回上一篇时要恢复的阅读位置。只活到目标笔记渲染出来为止:
 * 任何新的主动导航都会清掉它,避免下一次碰巧打开同一篇时莫名滚动。
 */
const useNoteReturnScroll = create<{
  value: { id: string; scroll: NoteReturnScroll } | null
}>(() => ({ value: null }))

export function usePendingNoteScroll(): { id: string; scroll: NoteReturnScroll } | null {
  return useNoteReturnScroll((s) => s.value)
}

export function clearPendingNoteScroll(): void {
  useNoteReturnScroll.setState({ value: null })
}

function setPendingNoteScroll(id: string, scroll: NoteReturnScroll | undefined): void {
  useNoteReturnScroll.setState({
    value: scroll === undefined ? null : { id, scroll }
  })
}

/** 由当前白板路径生成来源。没在白板里(或路径未知)就没有来源。 */
export function boardOrigin(path: string | null | undefined): DocOrigin | null {
  if (path === null || path === undefined || path === '') return null
  return { kind: 'board', path, name: baseNameOf(path) }
}

/** 从聚合视图点开笔记时的来源;页签由返回时复原。 */
export function viewsOrigin(): DocOrigin {
  return { kind: 'views', tab: useNotesViewsStore.getState().tab }
}

/** 从日历点开笔记时的来源;月份与选中日在返回时精确复原。 */
export function calendarOrigin(): DocOrigin {
  const notes = useNotesStore.getState()
  return { kind: 'calendar', month: notes.calendarMonth, selected: notes.calendarSelected }
}

/** 从今日页点开笔记时的来源。 */
export function todayOrigin(): DocOrigin {
  return { kind: 'today' }
}

/** 从关系图 / 反向链接 / 已解析双链打开另一篇时的来源。 */
export function noteOrigin(
  id: string,
  name: string,
  scroll?: NoteReturnScroll
): DocOrigin | null {
  if (id === '') return null
  return { kind: 'note', id, name, ...(scroll === undefined ? {} : { scroll }) }
}

function pushOrigin(from: DocOrigin | null): void {
  // 新的主动导航一到,上一次返回留下的滚动位置就作废
  clearPendingNoteScroll()
  useDocOrigins.setState((s) =>
    from === null
      ? { origins: [] }
      : { origins: [...s.origins, from].slice(-ORIGIN_LIMIT) }
  )
}

/**
 * 相邻日导航的序号。点「前一天/后一天」要先读盘判断文件在不在,
 * 连点时只认最后一次 —— 旧的读盘结果晚到不能把用户已经选的日期盖掉。
 */
let dailyNavSeq = 0

export function openNoteDoc(id: string, from: DocOrigin | null = null): void {
  dailyNavSeq += 1
  pushOrigin(from)
  useActiveDoc.setState({ kind: 'note' })
  useNotesStore.getState().closeCalendar()
  useNotesStore.getState().closeToday()
  useNotesViewsStore.getState().close()
  void useFilesStore.getState().leave()
  void useNotesStore.getState().open(id)
}

export function openFileDoc(path: string, from: DocOrigin | null = null): void {
  dailyNavSeq += 1
  pushOrigin(from)
  useActiveDoc.setState({ kind: 'file' })
  // 文件页不会经过 notes.open(),待定日 / 日历 / 今日要在这里显式让位
  useNotesStore.getState().clearPendingDay()
  useNotesStore.getState().closeCalendar()
  useNotesStore.getState().closeToday()
  useNotesViewsStore.getState().close()
  void useNotesStore.getState().leave()
  void useFilesStore.getState().open(path)
}

/**
 * 进日历:文件页开着也能进。日历不是文档,先把文件让出去;
 * 笔记的草稿由 notes.openCalendar() 交给后台保存(日历首帧用草稿覆盖)。
 */
export function openCalendarView(): void {
  pushOrigin(null)
  useActiveDoc.setState({ kind: 'note' })
  void useFilesStore.getState().leave()
  useNotesStore.getState().openCalendar()
}

/**
 * 进便签卡片墙。入口已经不在目录树里,所以这里要自己离开文件页;
 * 目录选中仍走 setSelectedFolder,它会收起日历并让出正在编辑的笔记。
 */
export function openStickyWallView(): void {
  const sticky = (useSettingsStore.getState().settings?.quickNoteDir ?? '便签').trim()
  if (sticky === '') return
  pushOrigin(null)
  useActiveDoc.setState({ kind: 'note' })
  void useFilesStore.getState().leave()
  useNotesStore.getState().setSelectedFolder(sticky)
}

/**
 * 进今日页:与日历同序 —— 文件页让出去,开着的笔记交给后台保存。
 * 今日页与日历 / 聚合视图 / 待定日互斥,状态在 notes-store 里收口。
 */
export function openTodayView(): void {
  pushOrigin(null)
  useActiveDoc.setState({ kind: 'note' })
  void useFilesStore.getState().leave()
  useNotesStore.getState().openToday()
}

/**
 * 进聚合视图(表格 / 看板):和日历同序 —— 文件页让出去,开着的笔记交给
 * 后台保存;`setSelectedFolder('')` 顺带清目录高亮并关掉日历 / 待定日。
 */
export function openViewsView(tab?: NotesViewsTab): void {
  pushOrigin(null)
  useActiveDoc.setState({ kind: 'note' })
  void useFilesStore.getState().leave()
  useNotesStore.getState().setSelectedFolder('')
  void useNotesStore.getState().leave()
  useNotesViewsStore.getState().openViews(tab)
}

/**
 * 返回笔记来源时把 id 对到当前列表里真实存在的那一篇。
 * `syncFileName` 可能在跳走后按标题改了文件 id;原 id 不在时按
 * 「同目录同标题唯一项 → 全库同标题唯一项」找回。列表还没加载时保留原 id 再试一次。
 */
function resolveNoteOriginId(target: Extract<DocOrigin, { kind: 'note' }>): string | null {
  const notes = useNotesStore.getState().notes
  if (notes.length === 0) return target.id
  const byId = notes.find((note) => note.id === target.id)
  const parent = parentOf(target.id)
  const sameParent = notes.filter(
    (note) => note.title === target.name && parentOf(note.id) === parent
  )
  // 原 id 还在、且没有更强的改名候选 → 就是它
  if (
    byId !== undefined &&
    (sameParent.length === 0 || sameParent.some((note) => note.id === byId.id))
  ) {
    return byId.id
  }
  if (sameParent.length === 1) return sameParent[0].id
  const sameTitle = notes.filter((note) => note.title === target.name)
  if (sameTitle.length === 1) return sameTitle[0].id
  return byId?.id ?? null
}

/**
 * 回到栈顶来源。不能复用 openFileDoc / openCalendarView / openViewsView ——
 * 它们会 pushOrigin(null) 清空整条来源链,嵌套白板就没法继续一层层退回去。
 */
export function returnToOrigin(): void {
  const origins = useDocOrigins.getState().origins
  const target = origins[origins.length - 1]
  if (target === undefined) return
  dailyNavSeq += 1
  useDocOrigins.setState({ origins: origins.slice(0, -1) })

  if (target.kind === 'board') {
    useActiveDoc.setState({ kind: 'file' })
    useNotesStore.getState().clearPendingDay()
    useNotesStore.getState().closeCalendar()
    useNotesStore.getState().closeToday()
    // 先让来源文档在后台保存并收起,再开目标;open() 会作废这次的收起结果,
    // 但 flush 已经把脏内容写下去了(和 openFileDoc 同序)。
    void useNotesStore.getState().leave()
    void useFilesStore.getState().leave()
    void useFilesStore.getState().open(target.path)
    return
  }

  if (target.kind === 'note') {
    const id = resolveNoteOriginId(target)
    if (id === null) {
      showToast(t()('toast.noteMissing'), '#fbbf24', 'fa-triangle-exclamation')
      return
    }
    useActiveDoc.setState({ kind: 'note' })
    setPendingNoteScroll(id, target.scroll)
    // 不经过 openNoteDoc:它会 push,剩余来源链必须原样保留
    void useNotesStore.getState().open(id)
    return
  }

  useActiveDoc.setState({ kind: 'note' })

  if (target.kind === 'views') {
    const notes = useNotesStore.getState()
    // 清目录高亮,并关掉视图 / 日历 / 待定日;之后才能把视图重新立起来
    notes.setSelectedFolder('')
    void notes.leave()
    void useFilesStore.getState().leave()
    useNotesViewsStore.getState().openViews(target.tab)
    return
  }

  if (target.kind === 'today') {
    const notes = useNotesStore.getState()
    void notes.leave()
    void useFilesStore.getState().leave()
    notes.openToday()
    return
  }

  const notes = useNotesStore.getState()
  void notes.leave()
  void useFilesStore.getState().leave()
  notes.openCalendar()
  // setCalendarMonth 会清空选中,所以先切月再选日;月份为空时保留 openCalendar 的选择
  if (target.month !== '') {
    notes.setCalendarMonth(target.month)
    if (target.selected !== '') notes.selectCalendarDay(target.selected)
  }
}

/** 日记目录(用户设置)下某一天的笔记 id */
function dailyIdOf(date: string): string {
  const dir = resolveDailyDir(useSettingsStore.getState().settings?.dailyNoteDir)
  return dailyNoteId(dir, date)
}

/**
 * 打开某一天的日记:先确认磁盘上是否真的存在(列表可能因为刚删/刚建而滞后),
 * 存在则打开,不存在则进入「待定的一天」(不自动建文件)。
 */
export function openDailyDate(date: string): void {
  const seq = ++dailyNavSeq
  const id = dailyIdOf(date)
  void (async () => {
    try {
      const note = await window.launcher.notes.read(id)
      if (seq !== dailyNavSeq) return
      if (note !== null) openNoteDoc(note.id)
      else openPendingDayDoc(date)
    } catch (err) {
      if (seq !== dailyNavSeq) return
      showToast(cleanIpcErrorMessage(err), '#f87171', 'fa-circle-exclamation')
    }
  })()
}

/** 主区切到「这一天还没有日记」占位视图;真正的文件等用户点创建 */
export function openPendingDayDoc(date: string): void {
  pushOrigin(null)
  useActiveDoc.setState({ kind: 'note' })
  void useFilesStore.getState().leave()
  useNotesStore.getState().openPendingDay(date)
}

/** 返回日历并选中那一天。setCalendarMonth 会清空选中,所以必须先切月再选日 */
export function returnToCalendar(date: string): void {
  dailyNavSeq += 1
  openCalendarView()
  const notes = useNotesStore.getState()
  notes.setCalendarMonth(date.slice(0, 7))
  notes.selectCalendarDay(date)
}

/** 待定日里点「新建当天日记」:按设置里的目录与模板落盘,再正常打开 */
export async function createDailyDoc(date: string): Promise<DailyOpenResult> {
  dailyNavSeq += 1
  const result = await openOrCreateDaily(date)
  openNoteDoc(result.id)
  return result
}

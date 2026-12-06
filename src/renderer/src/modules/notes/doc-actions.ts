// 「当前活动文档」的协调:同一时刻只有一篇笔记或一个文件。
// 两个 store 各自独立、互不 import;切换语义只在这一层收口,组件不要自己拼。
//
// 约定:先让**目标**开始打开(它的 openingId/openingPath 会同步置上,视图立刻切过去),
// 再让**来源**在后台保存并收起 —— 这样点击后的下一帧就是目标文档,不会被上一份的保存卡住。
//
// 另外记一份「从哪块白板跳过来的」:白板卡片是文档页之外唯一的入口,从那里跳走以后
// 文档页头部要能一键/一按 Esc 回到原白板。普通目录点击不记来源,避免任何文档都挂返回。

import { create } from 'zustand'
import { baseNameOf } from '@shared/notes'
import { useFilesStore } from '../../state/files-store'
import { useNotesStore } from '../../state/notes-store'
import { useSettingsStore } from '../../state/settings-store'
import { openOrCreateDaily, type DailyOpenResult } from '../../lib/daily-note'
import { dailyNoteId, resolveDailyDir } from '../../lib/note-template'
import { cleanIpcErrorMessage } from '../../lib/ipc-error'
import { showToast } from '../../lib/utils'

/**
 * 当前要显示的文档种类。**按用户最后一次点击同步切换**,而不是从两个 store 的状态反推:
 * 笔记的 leave()/文件的 leave() 都是异步保存,反推会在「旧文档还没收完」的窗口里
 * 把刚点开的新文档又盖回去(两个 store 同时非空时无法判断谁更晚)。
 */
const useActiveDoc = create<{ kind: 'note' | 'file' }>(() => ({ kind: 'note' }))

export function useActiveDocKind(): 'note' | 'file' {
  return useActiveDoc((s) => s.kind)
}

/** 来源白板:库内路径 + 显示名(只用于按钮文案)。 */
export interface DocOrigin {
  path: string
  name: string
}

/** 嵌套跳转(白板 → 子白板 → 笔记)只在会话里保留最近几层。 */
const ORIGIN_LIMIT = 8

const useDocOrigins = create<{ origins: DocOrigin[] }>(() => ({ origins: [] }))

/** 文档页头部的返回入口读它:栈顶就是「上一块白板」。 */
export function useDocOrigin(): DocOrigin | null {
  return useDocOrigins((s) => s.origins[s.origins.length - 1] ?? null)
}

/** 由当前白板路径生成来源。没在白板里(或路径未知)就没有来源。 */
export function boardOrigin(path: string | null | undefined): DocOrigin | null {
  if (path === null || path === undefined || path === '') return null
  return { path, name: baseNameOf(path) }
}

function pushOrigin(from: DocOrigin | null): void {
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
  void useFilesStore.getState().leave()
  void useNotesStore.getState().open(id)
}

export function openFileDoc(path: string, from: DocOrigin | null = null): void {
  dailyNavSeq += 1
  pushOrigin(from)
  useActiveDoc.setState({ kind: 'file' })
  // 文件页不会经过 notes.open(),待定日要在这里显式让位
  useNotesStore.getState().clearPendingDay()
  useNotesStore.getState().closeCalendar()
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
 * 回到栈顶来源白板。不能复用 openFileDoc —— 它会清空整条来源链,
 * 嵌套白板就没法继续一层层退回去。
 */
export function returnToOrigin(): void {
  const origins = useDocOrigins.getState().origins
  const target = origins[origins.length - 1]
  if (target === undefined) return
  dailyNavSeq += 1
  useDocOrigins.setState({ origins: origins.slice(0, -1) })
  useActiveDoc.setState({ kind: 'file' })
  useNotesStore.getState().clearPendingDay()
  useNotesStore.getState().closeCalendar()
  // 先让来源文档在后台保存并收起,再开目标;open() 会作废这次的收起结果,
  // 但 flush 已经把脏内容写下去了(和 openFileDoc 同序)。
  void useNotesStore.getState().leave()
  void useFilesStore.getState().leave()
  void useFilesStore.getState().open(target.path)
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

// 日历:按月聚合所有「有日期」的笔记。
//
// 日期归属只有两种(文件名优先):`YYYY-MM-DD` 文件名、frontmatter `date:`。
// 选中的一天在右侧(窄窗在下方)列出当天全部笔记;当天的日记作为其中一条,
// 排在第一位,并额外给「打开/新建当天日记」的直达按钮。
//
// 正在编辑的草稿由 collectCalendar 覆盖标题/摘要/任务数 —— 回到日历的下一帧
// 就是刚打的内容,不等自动保存。

import { useMemo, useState } from 'react'
import { parentOf } from '@shared/notes'
import { useT } from '../../hooks/useT'
import { openOrCreateDaily } from '../../lib/daily-note'
import { resolveDailyDir } from '../../lib/note-template'
import {
  addDays,
  buildMonthGrid,
  collectCalendar,
  dayLabel,
  dayStats,
  firstDateOfMonth,
  gridStartOf,
  lastDateOfMonth,
  monthLabel,
  shiftMonth,
  todayDate,
  weekStartOf,
  weekdayLabels
} from '../../lib/notes-calendar'
import { cleanIpcErrorMessage } from '../../lib/ipc-error'
import { showToast } from '../../lib/utils'
import { useNotesStore } from '../../state/notes-store'
import { useSettingsStore } from '../../state/settings-store'
import { calendarOrigin, openNoteDoc } from './doc-actions'

export interface NotesCalendarProps {
  /** 左栏折叠状态:日历头部放同一颗折叠按钮,不再浮在月历上方挡住上个月 */
  railCollapsed: boolean
  onToggleRail: () => void
}

export function NotesCalendar({ railCollapsed, onToggleRail }: NotesCalendarProps): React.JSX.Element {
  const t = useT()
  const lang = useSettingsStore((s) => s.settings?.language ?? 'zh-CN')
  const dailyDir = resolveDailyDir(useSettingsStore((s) => s.settings?.dailyNoteDir))
  const notes = useNotesStore((s) => s.notes)
  const draft = useNotesStore((s) => s.draft)
  const month = useNotesStore((s) => s.calendarMonth)
  const selected = useNotesStore((s) => s.calendarSelected)
  const setMonth = useNotesStore((s) => s.setCalendarMonth)
  const selectDay = useNotesStore((s) => s.selectCalendarDay)
  const [creating, setCreating] = useState(false)

  const now = new Date()
  const today = todayDate(now)
  const shownMonth = month === '' ? today.slice(0, 7) : month
  const weekStart = weekStartOf(lang)
  const cells = useMemo(
    () => buildMonthGrid(shownMonth, weekStart),
    [shownMonth, weekStart]
  )
  const byDate = useMemo(() => collectCalendar(notes, dailyDir, draft), [notes, dailyDir, draft])
  const dayEntries = selected === '' ? [] : (byDate.get(selected) ?? [])
  const stats = dayStats(dayEntries)
  const dailyEntry = dayEntries.find((entry) => entry.isDaily) ?? null

  // 键盘焦点落在哪一格:选中日 → 今天 → 当月 1 号。Tab 只会停在这里一格,
  // 其余日期靠方向键移动(roving tabindex,和原生表格/日历的走法一致)。
  const focusDate =
    selected !== '' && selected.startsWith(shownMonth)
      ? selected
      : today.startsWith(shownMonth)
        ? today
        : firstDateOfMonth(shownMonth)
  const gridStart = gridStartOf(shownMonth, weekStart)

  const goMonth = (delta: number): void => {
    const nextMonth = shiftMonth(shownMonth, delta)
    const day =
      selected !== ''
        ? Math.min(Number(selected.slice(8, 10)), Number(lastDateOfMonth(nextMonth).slice(8, 10)))
        : null
    setMonth(nextMonth)
    // 翻月时把选中带到新月份的同一天(月末不够长就落到月末),不再清空详情
    if (day !== null) selectDay(`${nextMonth}-${String(day).padStart(2, '0')}`)
  }
  const goToday = (): void => {
    setMonth(today.slice(0, 7))
    selectDay(today)
  }

  const focusDay = (date: string): void => {
    // 翻月后那一格要等 React 渲染出来才能聚焦;同一帧里查不到就下一帧再查
    requestAnimationFrame(() => {
      document
        .querySelector<HTMLElement>(`[data-calendar-day][data-date="${date}"]`)
        ?.focus()
    })
  }

  const onGridKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const target = event.target instanceof HTMLElement ? event.target : null
    if (target === null || !target.hasAttribute('data-calendar-day')) return
    const current = target.dataset.date ?? focusDate
    let next: string
    switch (event.key) {
      case 'ArrowLeft':
        next = addDays(current, -1)
        break
      case 'ArrowRight':
        next = addDays(current, 1)
        break
      case 'ArrowUp':
        next = addDays(current, -7)
        break
      case 'ArrowDown':
        next = addDays(current, 7)
        break
      case 'Home':
        next = firstDateOfMonth(shownMonth)
        break
      case 'End':
        next = lastDateOfMonth(shownMonth)
        break
      case 'PageUp':
      case 'PageDown': {
        const nextMonth = shiftMonth(shownMonth, event.key === 'PageUp' ? -1 : 1)
        const day = Math.min(
          Number(current.slice(8, 10)),
          Number(lastDateOfMonth(nextMonth).slice(8, 10))
        )
        next = `${nextMonth}-${String(day).padStart(2, '0')}`
        break
      }
      default:
        return
    }
    event.preventDefault()
    const nextMonth = next.slice(0, 7)
    if (nextMonth !== shownMonth) setMonth(nextMonth)
    selectDay(next)
    focusDay(next)
  }

  const createDaily = async (): Promise<void> => {
    if (creating || selected === '') return
    setCreating(true)
    // 创建要等磁盘;来源按点击时的日历状态捕获,返回时才能回到同一天
    const origin = calendarOrigin()
    try {
      const result = await openOrCreateDaily(selected)
      if (result.templateMissing) {
        showToast(t('notes.daily.templateMissing'), '#fbbf24', 'fa-triangle-exclamation')
      }
      openNoteDoc(result.id, origin)
    } catch (err) {
      showToast(cleanIpcErrorMessage(err), '#f87171', 'fa-circle-exclamation')
    } finally {
      setCreating(false)
    }
  }

  return (
    <div className="notes-calendar" data-calendar>
      <div className="notes-cal-head">
        <div className="notes-cal-left">
          {/* 与编辑页标题行同一颗折叠按钮的位置:放在月历头部左侧,不再浮在月历上方 */}
          <button
            type="button"
            className="notes-rail-toggle notes-cal-railtoggle"
            data-calendar-rail-toggle
            title={railCollapsed ? t('notes.rail.expand') : t('notes.rail.collapse')}
            aria-label={railCollapsed ? t('notes.rail.expand') : t('notes.rail.collapse')}
            onClick={onToggleRail}
          >
            <i className={railCollapsed ? 'fa-solid fa-angles-right' : 'fa-solid fa-angles-left'} />
          </button>
          <span className="notes-cal-sep" aria-hidden="true" />
          <div className="notes-cal-nav">
          <button
            type="button"
            className="notes-cal-navbtn"
            data-calendar-prev
            title={t('notes.calendar.prev')}
            aria-label={t('notes.calendar.prev')}
            onClick={() => goMonth(-1)}
          >
            <i className="fa-solid fa-chevron-left" />
          </button>
          <div className="notes-cal-month" data-calendar-month aria-live="polite">
            {monthLabel(shownMonth, lang)}
          </div>
          <button
            type="button"
            className="notes-cal-navbtn"
            data-calendar-next
            title={t('notes.calendar.next')}
            aria-label={t('notes.calendar.next')}
            onClick={() => goMonth(1)}
          >
            <i className="fa-solid fa-chevron-right" />
          </button>
          </div>
        </div>
        <button type="button" className="notes-cal-today" data-calendar-today onClick={goToday}>
          {t('notes.calendar.today')}
        </button>
      </div>

      <div className="notes-cal-body">
        <div className="notes-cal-monthwrap">
          <div className="notes-cal-weekdays" aria-hidden="true">
            {weekdayLabels(lang).map((label) => (
              <span key={label} className="notes-cal-weekday">
                {label}
              </span>
            ))}
          </div>
          <div
            className="notes-cal-grid"
            role="grid"
            aria-label={monthLabel(shownMonth, lang)}
            onKeyDown={onGridKeyDown}
          >
            {cells.map((date, index) => {
              if (date === null) {
                // 空位画成邻月的灰色日期,整块月历才不会被挖出一片一片的洞;
                // 它们不可点、不可聚焦,也不参与聚合
                const outside = addDays(gridStart, index)
                return (
                  <span
                    key={`blank-${index}`}
                    className="notes-cal-day notes-cal-outside"
                    aria-hidden="true"
                  >
                    <span className="notes-cal-daytop">
                      <span className="notes-cal-daynum">{Number(outside.slice(8, 10))}</span>
                    </span>
                  </span>
                )
              }
              const entries = byDate.get(date) ?? []
              const count = entries.length
              // 格子里显示当天的「主预览」:有日记就显示日记,否则显示最近更新的一篇。
              // 日记的标题就是日期,所以优先用正文摘要;没有正文才退回标题。
              const preview = entries.find((entry) => entry.isDaily) ?? entries[0] ?? null
              const previewText =
                preview === null ? '' : preview.excerpt !== '' ? preview.excerpt : preview.title
              const tasks = entries.reduce(
                (acc, entry) => ({
                  done: acc.done + entry.tasks.done,
                  total: acc.total + entry.tasks.total
                }),
                { done: 0, total: 0 }
              )
              return (
                <button
                  key={date}
                  type="button"
                  className="notes-cal-day"
                  role="gridcell"
                  data-calendar-day
                  data-date={date}
                  data-calendar-count={count}
                  data-today={date === today ? 'true' : undefined}
                  data-selected={date === selected ? 'true' : undefined}
                  data-has-notes={count > 0 ? 'true' : undefined}
                  aria-pressed={date === selected}
                  tabIndex={date === focusDate ? 0 : -1}
                  title={previewText === '' ? undefined : previewText}
                  aria-label={
                    count === 0
                      ? date
                      : `${date} · ${t('notes.calendar.dayNotes').replace('{N}', String(count))}`
                  }
                  onClick={() => selectDay(date)}
                >
                  <span className="notes-cal-daytop">
                    <span className="notes-cal-daynum">{Number(date.slice(8, 10))}</span>
                    {preview?.isDaily === true && (
                      <i className="notes-cal-daydaily" aria-hidden="true" />
                    )}
                    {tasks.total > 0 && (
                      <span className="notes-cal-daytasks">
                        {tasks.done}/{tasks.total}
                      </span>
                    )}
                  </span>
                  {previewText !== '' && (
                    <span className="notes-cal-daytext">{previewText}</span>
                  )}
                  {count > 1 && <span className="notes-cal-daymore">+{count - 1}</span>}
                </button>
              )
            })}
          </div>
        </div>

        <aside className="notes-cal-detail" data-calendar-detail>
          {selected === '' ? (
            <div className="notes-cal-hint">{t('notes.calendar.empty')}</div>
          ) : (
            <>
              <div className="notes-cal-detail-top">
                <div className="notes-cal-detail-head">
                  <div className="notes-cal-detail-day" data-calendar-detail-date={selected}>
                    {dayLabel(selected, lang)}
                  </div>
                  <div className="notes-cal-detail-stats" data-calendar-detail-stats>
                    <span>{t('notes.calendar.dayNotes').replace('{N}', String(stats.notes))}</span>
                    {stats.total > 0 && (
                      <span className="notes-cal-taskstat">
                        <i className="fa-solid fa-list-check" aria-hidden="true" />
                        {t('notes.calendar.dayTasks')
                          .replace('{D}', String(stats.done))
                          .replace('{T}', String(stats.total))}
                      </span>
                    )}
                  </div>
                </div>

                <div className="notes-cal-actions">
                  {dailyEntry === null ? (
                    <button
                      type="button"
                      className="notes-cal-action"
                      data-calendar-new-daily
                      disabled={creating}
                      onClick={() => void createDaily()}
                    >
                      <i className="fa-regular fa-calendar-plus" aria-hidden="true" />
                      {creating ? t('notes.calendar.creating') : t('notes.calendar.newDaily')}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="notes-cal-action"
                      data-calendar-open-daily
                      onClick={() => openNoteDoc(dailyEntry.id, calendarOrigin())}
                    >
                      <i className="fa-regular fa-calendar-check" aria-hidden="true" />
                      {t('notes.calendar.openDaily')}
                    </button>
                  )}
                </div>
              </div>

              {dayEntries.length === 0 ? (
                <div className="notes-cal-empty" data-calendar-empty-day>
                  {t('notes.calendar.noNotes')}
                </div>
              ) : (
                <div className="notes-cal-entries">
                  {dayEntries.map((entry) => {
                    const dir = parentOf(entry.id)
                    return (
                      <button
                        key={entry.id}
                        type="button"
                        className="notes-cal-entry"
                        data-calendar-entry
                        data-note-id={entry.id}
                        data-daily={entry.isDaily ? 'true' : undefined}
                        onClick={() => openNoteDoc(entry.id, calendarOrigin())}
                      >
                        <span className="notes-cal-entry-top">
                          <span className="notes-cal-entry-title">{entry.title}</span>
                          {entry.isDaily && (
                            <span className="notes-cal-chip notes-cal-chip-daily">
                              {t('notes.calendar.dailyChip')}
                            </span>
                          )}
                          {entry.tasks.total > 0 && (
                            <span className="notes-cal-chip notes-cal-chip-tasks">
                              {entry.tasks.done}/{entry.tasks.total}
                            </span>
                          )}
                        </span>
                        {dir !== '' && <span className="notes-cal-entry-dir">{dir}</span>}
                        {entry.excerpt !== '' && (
                          <span className="notes-cal-entry-excerpt">{entry.excerpt}</span>
                        )}
                      </button>
                    )
                  })}
                </div>
              )}
            </>
          )}
        </aside>
      </div>
    </div>
  )
}

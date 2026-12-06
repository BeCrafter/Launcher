// 日记的日期上下文条:前一天 / 日期 / 后一天 / 返回日历。
//
// 它不是标题栏的一部分:`.notes-hd` 固定 24px、`.notes-meta` 固定 30px,
// 把导航塞进去会改变其他用例已经钉住的高度。这里作为 `.notes-main` 的
// 独立 flex 子项,插在横幅与正文之间。

import { useT } from '../../hooks/useT'
import { addDays, dayLabel, todayDate } from '../../lib/notes-calendar'
import { useSettingsStore } from '../../state/settings-store'
import { openDailyDate, returnToCalendar } from './doc-actions'

export function DailyContextBar({
  date,
  railCollapsed,
  onToggleRail
}: {
  date: string
  /** 待定日视图没有标题栏,折叠按钮放在这里,避免「左栏已折叠且无法展开」的死胡同 */
  railCollapsed?: boolean
  onToggleRail?: () => void
}): React.JSX.Element {
  const t = useT()
  const lang = useSettingsStore((s) => s.settings?.language ?? 'zh-CN')
  const isToday = date === todayDate(new Date())
  return (
    <div className="notes-daily-bar" data-daily-bar data-daily-date={date}>
      {onToggleRail !== undefined && (
        <button
          type="button"
          className="notes-rail-toggle"
          title={railCollapsed === true ? t('notes.rail.expand') : t('notes.rail.collapse')}
          onClick={onToggleRail}
        >
          <i
            className={
              railCollapsed === true ? 'fa-solid fa-angles-right' : 'fa-solid fa-angles-left'
            }
          />
        </button>
      )}
      <button
        type="button"
        className="notes-daily-nav"
        data-daily-prev
        title={t('notes.daily.prevDay')}
        aria-label={t('notes.daily.prevDay')}
        onClick={() => openDailyDate(addDays(date, -1))}
      >
        <i className="fa-solid fa-chevron-left" />
      </button>
      <span className="notes-daily-label" data-daily-date-label>
        {dayLabel(date, lang)}
      </span>
      {isToday && <span className="notes-daily-today">{t('notes.daily.today')}</span>}
      <button
        type="button"
        className="notes-daily-nav"
        data-daily-next
        title={t('notes.daily.nextDay')}
        aria-label={t('notes.daily.nextDay')}
        onClick={() => openDailyDate(addDays(date, 1))}
      >
        <i className="fa-solid fa-chevron-right" />
      </button>
      <span className="notes-daily-spacer" />
      <button
        type="button"
        className="notes-daily-back"
        data-daily-calendar
        title={t('notes.daily.backToCalendar')}
        onClick={() => returnToCalendar(date)}
      >
        <i className="fa-regular fa-calendar" />
        <span>{t('notes.daily.backToCalendar')}</span>
      </button>
    </div>
  )
}

// 「这一天还没有日记」:前一天/后一天翻到不存在的日期时不自动建文件,
// 先停在这里,由用户点「新建当天日记」才按设置里的目录与模板落盘。

import { useState } from 'react'
import { useT } from '../../hooks/useT'
import { cleanIpcErrorMessage } from '../../lib/ipc-error'
import { showToast } from '../../lib/utils'
import { DailyContextBar } from './DailyContextBar'
import { NotesFooter } from './NotesFooter'
import { createDailyDoc } from './doc-actions'

export function DailyPendingView({
  date,
  railCollapsed,
  onToggleRail
}: {
  /** `YYYY-MM-DD` */
  date: string
  railCollapsed: boolean
  onToggleRail: () => void
}): React.JSX.Element {
  const t = useT()
  const [creating, setCreating] = useState(false)

  const create = (): void => {
    if (creating) return
    setCreating(true)
    void (async () => {
      try {
        const result = await createDailyDoc(date)
        if (result.templateMissing) {
          showToast(t('notes.daily.templateMissing'), '#fbbf24', 'fa-triangle-exclamation')
        }
      } catch (err) {
        showToast(cleanIpcErrorMessage(err), '#f87171', 'fa-circle-exclamation')
      } finally {
        setCreating(false)
      }
    })()
  }

  return (
    <div
      className="notes-main notes-main-empty"
      data-daily-pending
      data-daily-pending-date={date}
    >
      <DailyContextBar date={date} railCollapsed={railCollapsed} onToggleRail={onToggleRail} />
      <div className="notes-empty-body">
        <div className="notes-daily-pending">
          <div className="notes-firstrun-icon">
            <i className="fa-regular fa-calendar" />
          </div>
          <div className="notes-firstrun-title">{t('notes.daily.pendingTitle')}</div>
          <p className="notes-firstrun-hint">{t('notes.daily.pendingHint')}</p>
          <button
            type="button"
            className="notes-daily-create"
            data-daily-create
            disabled={creating}
            onClick={create}
          >
            <i className={creating ? 'fa-solid fa-spinner fa-spin' : 'fa-solid fa-plus'} />
            <span>
              {creating ? t('notes.calendar.creating') : t('notes.daily.pendingCreate')}
            </span>
          </button>
        </div>
      </div>
      <NotesFooter />
    </div>
  )
}

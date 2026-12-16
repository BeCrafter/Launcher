// 今日页:今天 / 逾期 / 接下来 7 天 / 最近编辑 / 运行中的服务。
//
// 只读聚合,不拥有任何数据:笔记列表来自 notes-store,服务来自 services-store。
// 点击笔记统一带上 todayOrigin(),文档页头部就能回到这一页。

import { useEffect, useMemo } from 'react'
import { baseNameOf, parentOf, type NoteMeta } from '@shared/notes'
import type { PortService } from '@shared/models'
import { useT } from '../../hooks/useT'
import { cardKey } from '../../lib/svc-override'
import { openOrCreateDaily } from '../../lib/daily-note'
import { cleanIpcErrorMessage } from '../../lib/ipc-error'
import { dailyNoteId, resolveDailyDir } from '../../lib/note-template'
import { dayLabel, noteDate, todayDate } from '../../lib/notes-calendar'
import { collectToday, taskProgressOf } from '../../lib/notes-today'
import { showToast } from '../../lib/utils'
import { goToTarget } from '../../lib/notes-nav'
import { useNotesStore } from '../../state/notes-store'
import { useServicesStore } from '../../state/services-store'
import { useSettingsStore } from '../../state/settings-store'
import { openCalendarView, openNoteDoc, todayOrigin } from './doc-actions'
import '../../styles/notes-today.css'

export interface NotesTodayProps {
  railCollapsed: boolean
  onToggleRail: () => void
}

function noteTitle(note: NoteMeta): string {
  return note.title === '' ? baseNameOf(note.id) : note.title
}

function noteMeta(note: NoteMeta, today: string): string {
  const parts: string[] = []
  const date = noteDate(note)
  if (date !== null && date !== today) parts.push(date.slice(5).replace('-', '/'))
  if (date === null) {
    const dir = parentOf(note.id)
    if (dir !== '') parts.push(dir)
  }
  const tasks = taskProgressOf(note)
  if (tasks !== null) parts.push(`${tasks.done}/${tasks.total}`)
  return parts.join(' · ')
}

function NoteRow({
  note,
  today,
  onOpen
}: {
  note: NoteMeta
  today: string
  onOpen: (note: NoteMeta) => void
}): React.JSX.Element {
  const meta = noteMeta(note, today)
  return (
    <button
      type="button"
      className="notes-today-note"
      data-today-note={note.id}
      onClick={() => onOpen(note)}
    >
      <i className="fa-regular fa-file-lines notes-today-note-icon" aria-hidden="true" />
      <span className="notes-today-note-title">{noteTitle(note)}</span>
      {meta !== '' && <span className="notes-today-note-meta">{meta}</span>}
    </button>
  )
}

function Section({
  id,
  title,
  icon,
  count,
  empty,
  children
}: {
  id: string
  title: string
  icon: string
  count?: number
  empty?: string
  children?: React.ReactNode
}): React.JSX.Element {
  return (
    <section className="notes-today-section" data-today-section={id}>
      <header className="notes-today-section-head">
        <i className={icon} aria-hidden="true" />
        <span className="notes-today-section-title">{title}</span>
        {count !== undefined && count > 0 && (
          <span className="notes-today-section-count">{count}</span>
        )}
      </header>
      {children ?? (empty !== undefined && <p className="notes-today-empty">{empty}</p>)}
    </section>
  )
}

function ServiceRow({
  svc,
  onOpen
}: {
  svc: PortService
  onOpen: (svc: PortService) => void
}): React.JSX.Element {
  return (
    <button
      type="button"
      className="notes-today-service"
      data-today-service={cardKey(svc)}
      onClick={() => onOpen(svc)}
    >
      <span className="notes-today-service-dot" aria-hidden="true" />
      <span className="notes-today-service-name">{svc.name === '' ? svc.command : svc.name}</span>
      <span className="notes-today-service-port">:{svc.port}</span>
      <span className="notes-today-service-addr">{svc.addr}</span>
    </button>
  )
}

export function NotesToday({ railCollapsed, onToggleRail }: NotesTodayProps): React.JSX.Element {
  const t = useT()
  const lang = useSettingsStore((s) => s.settings?.language ?? 'zh-CN')
  const dailyDir = resolveDailyDir(useSettingsStore((s) => s.settings?.dailyNoteDir))
  const notes = useNotesStore((s) => s.notes)
  const services = useServicesStore((s) => s.services)
  const servicesLoaded = useServicesStore((s) => s.loaded)
  const loadServices = useServicesStore((s) => s.load)

  const today = todayDate(new Date())
  const model = useMemo(() => collectToday(notes, today), [notes, today])
  const dailyId = dailyNoteId(dailyDir, today)
  const hasDaily = notes.some((note) => note.id === dailyId)
  const running = useMemo(
    () => services.filter((svc) => svc.status === 'running').slice(0, 6),
    [services]
  )

  useEffect(() => {
    if (!servicesLoaded) void loadServices()
  }, [servicesLoaded, loadServices])

  const openNote = (note: NoteMeta): void => {
    openNoteDoc(note.id, todayOrigin())
  }

  const openDaily = (): void => {
    void (async () => {
      try {
        const result = await openOrCreateDaily(today)
        if (result.templateMissing) {
          showToast(t('notes.daily.templateMissing'), '#fbbf24', 'fa-triangle-exclamation')
        }
        openNoteDoc(result.id, todayOrigin())
      } catch (err) {
        showToast(cleanIpcErrorMessage(err), '#f87171', 'fa-circle-exclamation')
      }
    })()
  }

  const openService = (svc: PortService): void => {
    goToTarget({ kind: 'service', cardKey: cardKey(svc) })
  }

  return (
    <div className="notes-today" data-today-page>
      <header className="notes-today-hero">
        <div className="notes-today-hero-left">
          <button
            type="button"
            className="notes-rail-toggle notes-views-railtoggle"
            data-today-rail-toggle
            title={railCollapsed ? t('notes.rail.expand') : t('notes.rail.collapse')}
            aria-label={railCollapsed ? t('notes.rail.expand') : t('notes.rail.collapse')}
            onClick={onToggleRail}
          >
            <i className={railCollapsed ? 'fa-solid fa-angles-right' : 'fa-solid fa-angles-left'} />
          </button>
          <div className="notes-today-date">
            <span className="notes-today-date-main">{dayLabel(today, lang)}</span>
            <span className="notes-today-date-iso">{today}</span>
          </div>
        </div>
        <div className="notes-today-hero-actions">
          <button
            type="button"
            className="notes-today-action notes-today-action-primary"
            data-today-open-daily
            onClick={openDaily}
          >
            <i className="fa-regular fa-calendar-check" aria-hidden="true" />
            <span>{hasDaily ? t('notes.today.openDaily') : t('notes.today.createDaily')}</span>
          </button>
          <button
            type="button"
            className="notes-today-action"
            data-today-open-calendar
            onClick={openCalendarView}
          >
            <i className="fa-regular fa-calendar-days" aria-hidden="true" />
            <span>{t('notes.today.openCalendar')}</span>
          </button>
        </div>
      </header>

      <p className="notes-today-hint">{t('notes.today.heroHint')}</p>

      <div className="notes-today-grid">
        <Section
          id="today"
          title={t('notes.today.today')}
          icon="fa-regular fa-sun"
          count={model.todayNotes.length}
          empty={t('notes.today.sectionEmpty')}
        >
          {model.todayNotes.length > 0 ? (
            <div className="notes-today-list">
              {model.todayNotes.map((note) => (
                <NoteRow key={note.id} note={note} today={today} onOpen={openNote} />
              ))}
            </div>
          ) : undefined}
        </Section>

        {model.overdue.length > 0 && (
          <Section
            id="overdue"
            title={t('notes.today.overdue')}
            icon="fa-solid fa-triangle-exclamation"
            count={model.overdue.length}
          >
            <div className="notes-today-list">
              {model.overdue.map((note) => (
                <NoteRow key={note.id} note={note} today={today} onOpen={openNote} />
              ))}
            </div>
          </Section>
        )}

        {model.upcoming.length > 0 && (
          <Section
            id="upcoming"
            title={t('notes.today.upcoming')}
            icon="fa-regular fa-calendar-plus"
            count={model.upcoming.length}
          >
            <div className="notes-today-list">
              {model.upcoming.map((note) => (
                <NoteRow key={note.id} note={note} today={today} onOpen={openNote} />
              ))}
            </div>
          </Section>
        )}

        {model.recent.length > 0 && (
          <Section
            id="recent"
            title={t('notes.today.recent')}
            icon="fa-regular fa-clock"
            count={model.recent.length}
          >
            <div className="notes-today-list">
              {model.recent.map((note) => (
                <NoteRow key={note.id} note={note} today={today} onOpen={openNote} />
              ))}
            </div>
          </Section>
        )}

        {running.length > 0 && (
          <Section
            id="services"
            title={t('notes.today.services')}
            icon="fa-solid fa-server"
            count={running.length}
          >
            <div className="notes-today-list">
              {running.map((svc) => (
                <ServiceRow key={cardKey(svc)} svc={svc} onOpen={openService} />
              ))}
            </div>
          </Section>
        )}
      </div>
    </div>
  )
}

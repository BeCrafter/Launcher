// 交互式甘特视图。
//
// 数据真相始终是围栏里的 mermaid 源码:这里只负责把解析结果画成可拖的条,
// 用户松手时回写**被改任务的那一行**。静态 SVG 仍是默认视图,这个组件只在
// 用户点「编辑排期」后挂载(MermaidBlock 负责切换)。
//
// 拖动阈值内不写、Esc 取消、只读图不挂 handle —— 任何不确定的情况都退回只读,
// 不猜用户的意思。

import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useT } from '../../hooks/useT'
import { autoScrollVelocityForViewport } from '../../lib/editor-blocks'
import {
  addISODays,
  dateOfDay,
  dayOf,
  diffISODays,
  updateGanttTask,
  type GanttModel,
  type GanttTask
} from '../../lib/mermaid-gantt'
import { todayDate } from '../../lib/notes-calendar'
import '../../styles/notes-gantt.css'

const LEFT_WIDTH = 208
const ROW_TASK = 34
const ROW_SECTION = 24
const AXIS_HEIGHT = 30
const MIN_WIDTH = 420

type Zoom = 'day' | 'week' | 'month'

const ZOOM_PX: Record<Zoom, number> = { day: 26, week: 10, month: 4.5 }
const ZOOM_PAD: Record<Zoom, number> = { day: 7, week: 14, month: 31 }

export interface GanttViewProps {
  code: string
  model: GanttModel
  /** 传了才可编辑;父层负责把新源码写回编辑器 */
  onCommit?: (nextCode: string) => void
  /** 外层知道有编辑器但当前无法写回时,仍按只读渲染 */
  readOnly?: boolean
}

interface DragState {
  task: GanttTask
  mode: 'move' | 'start' | 'end'
  startX: number
  startScrollLeft: number
  lastClientX: number
  moved: boolean
  deltaDays: number
  previewStart: string
  previewEnd: string
}

type Row =
  | { kind: 'section'; name: string; top: number }
  | { kind: 'task'; task: GanttTask; top: number }

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

function axisLabel(iso: string, zoom: Zoom): string {
  const [y, m, d] = iso.split('-')
  if (zoom === 'month') return `${y}/${m}`
  if (zoom === 'day') {
    const day = dayOf(iso)
    const weekday = day === null ? 0 : ((day + 4) % 7 + 7) % 7
    return weekday === 1 || d === '01' ? `${Number(m)}/${Number(d)}` : String(Number(d))
  }
  return `${Number(m)}/${Number(d)}`
}

function nextMonthOf(month: string): string {
  const [y, m] = month.split('-').map(Number)
  const at = new Date(Date.UTC(y!, m!, 1))
  return `${at.getUTCFullYear()}-${pad2(at.getUTCMonth() + 1)}`
}

/** 拖动后任务的新起止（移动 / 拉左 / 拉右） */function applyDelta(
  task: GanttTask,
  mode: DragState['mode'],
  delta: number
): { start: string; end: string } {
  if (mode === 'start') {
    const start = addISODays(task.start, delta)
    return diffISODays(start, task.end) >= 1
      ? { start, end: task.end }
      : { start: addISODays(task.end, -1), end: task.end }
  }
  if (mode === 'end') {
    const end = addISODays(task.end, delta)
    return diffISODays(task.start, end) >= 1
      ? { start: task.start, end }
      : { start: task.start, end: addISODays(task.start, 1) }
  }
  return {
    start: addISODays(task.start, delta),
    end: addISODays(task.end, delta)
  }
}

export function GanttView({ code, model, onCommit, readOnly }: GanttViewProps): React.JSX.Element {
  const t = useT()
  const [zoom, setZoom] = useState<Zoom>('day')
  const [drag, setDrag] = useState<DragState | null>(null)
  const dragRef = useRef<DragState | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const didInitialScroll = useRef(false)
  const arrowId = useId().replace(/:/g, '')

  const interactive = onCommit !== undefined && !readOnly && !model.readOnly
  const pxPerDay = ZOOM_PX[zoom]
  const gridPx = pxPerDay * (zoom === 'day' ? 1 : zoom === 'week' ? 7 : 30)
  const today = todayDate(new Date())

  const { rangeStart, rangeEnd, days, timelineWidth } = useMemo(() => {
    const pad = ZOOM_PAD[zoom]
    let start = model.range.start === '' ? today : model.range.start
    let end = model.range.end === '' ? addISODays(today, 21) : model.range.end
    start = addISODays(start, -pad)
    end = addISODays(end, pad)
    if (diffISODays(start, today) < 0 && diffISODays(today, end) < 0) {
      // 今天落在图外时至少把今天露出来
      start = addISODays(today, -pad)
      end = addISODays(today, pad + 14)
    }
    const span = Math.max(21, diffISODays(start, end))
    return {
      rangeStart: start,
      rangeEnd: addISODays(start, span),
      days: span,
      timelineWidth: Math.max(MIN_WIDTH, span * pxPerDay)
    }
  }, [model.range.start, model.range.end, pxPerDay, today])

  const leftOf = (iso: string): number => Math.max(0, diffISODays(rangeStart, iso) * pxPerDay)

  const rows = useMemo(() => {
    const out: Row[] = []
    let top = 0
    for (const section of model.sections) {
      if (section.name !== null) {
        out.push({ kind: 'section', name: section.name, top })
        top += ROW_SECTION
      }
      for (const task of section.tasks) {
        out.push({ kind: 'task', task, top })
        top += ROW_TASK
      }
    }
    return { list: out, height: top }
  }, [model.sections])

  const taskTops = useMemo(() => {
    const map = new Map<number, number>()
    for (const row of rows.list) {
      if (row.kind === 'task') map.set(row.task.line, row.top)
    }
    return map
  }, [rows.list])

  const ticks = useMemo(() => {
    const out: Array<{ left: number; width: number; label: string }> = []
    if (zoom === 'month') {
      let month = rangeStart.slice(0, 7)
      const last = rangeEnd.slice(0, 7)
      while (month <= last) {
        const first = `${month}-01`
        const next = `${nextMonthOf(month)}-01`
        const left = leftOf(first)
        const endLeft = Math.min(timelineWidth, leftOf(next))
        out.push({
          left,
          width: Math.max(pxPerDay, endLeft - left),
          label: axisLabel(first, zoom)
        })
        month = nextMonthOf(month)
      }
      return out
    }
    const step = zoom === 'week' ? 7 : 1
    for (let i = 0; i < days; i += step) {
      const iso = dateOfDay((dayOf(rangeStart) ?? 0) + i)
      out.push({
        left: i * pxPerDay,
        width: step * pxPerDay,
        label: axisLabel(iso, zoom)
      })
    }
    return out
  }, [zoom, rangeStart, rangeEnd, days, pxPerDay, timelineWidth])

  const todayX =
    diffISODays(rangeStart, today) >= 0 && diffISODays(today, rangeEnd) >= 0
      ? leftOf(today) + pxPerDay / 2
      : null

  // 第一次进入交互层时把今天露出来;缩放会改变比例,但只在首次自动定位,
  // 之后用户滚到哪儿就停在哪儿。
  useEffect(() => {
    const sc = scrollRef.current
    if (sc === null || didInitialScroll.current) return
    didInitialScroll.current = true
    if (todayX === null) return
    const raf = requestAnimationFrame(() => {
      sc.scrollLeft = Math.max(0, todayX - sc.clientWidth / 3)
    })
    return () => cancelAnimationFrame(raf)
  }, [todayX])

  const scrollToToday = (): void => {
    const sc = scrollRef.current
    if (sc === null) return
    const x = todayX ?? 0
    sc.scrollTo({ left: Math.max(0, x - sc.clientWidth / 3), behavior: 'instant' })
  }

  const commit = (task: GanttTask, start: string, end: string): void => {
    if (!interactive || !task.writable || onCommit === undefined) return
    const next = updateGanttTask(code, task.line, { start, end })
    if (next !== code) onCommit(next)
  }

  const liveDelta = (d: DragState, clientX: number): number => {
    const sc = scrollRef.current
    const scrollDelta = (sc?.scrollLeft ?? 0) - d.startScrollLeft
    return Math.round((clientX - d.startX + scrollDelta) / pxPerDay)
  }

  const applyPreview = (d: DragState, delta: number): void => {
    const next = applyDelta(d.task, d.mode, delta)
    const updated: DragState = {
      ...d,
      deltaDays: delta,
      previewStart: next.start,
      previewEnd: next.end
    }
    dragRef.current = updated
    setDrag(updated)
  }

  const beginDrag = (task: GanttTask, event: React.PointerEvent<HTMLElement>): void => {
    if (!interactive || !task.writable) return
    const target = event.target as HTMLElement
    const handle = target.closest<HTMLElement>('[data-gantt-handle]')
    const mode: DragState['mode'] =
      handle?.dataset.ganttHandle === 'start'
        ? 'start'
        : handle?.dataset.ganttHandle === 'end'
          ? 'end'
          : 'move'
    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    const sc = scrollRef.current
    const next: DragState = {
      task,
      mode,
      startX: event.clientX,
      startScrollLeft: sc?.scrollLeft ?? 0,
      lastClientX: event.clientX,
      moved: false,
      deltaDays: 0,
      previewStart: task.start,
      previewEnd: task.end
    }
    dragRef.current = next
    setDrag(next)
  }

  const onPointerMove = (event: React.PointerEvent<HTMLElement>): void => {
    const d = dragRef.current
    if (d === null) return
    event.preventDefault()
    const moved = d.moved || Math.abs(event.clientX - d.startX) > 4
    const withPos: DragState = { ...d, moved, lastClientX: event.clientX }
    dragRef.current = withPos
    applyPreview(withPos, liveDelta(withPos, event.clientX))
  }

  const finishDrag = (event: React.PointerEvent<HTMLElement>): void => {
    const d = dragRef.current
    if (d === null) return
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {
      // pointer capture 可能已由浏览器释放
    }
    dragRef.current = null
    setDrag(null)
    if (!d.moved) return
    if (d.previewStart === d.task.start && d.previewEnd === d.task.end) return
    commit(d.task, d.previewStart, d.previewEnd)
  }

  const cancelDrag = (): void => {
    if (dragRef.current === null) return
    dragRef.current = null
    setDrag(null)
  }

  const dragging = drag !== null

  useEffect(() => {
    if (!dragging) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      cancelDrag()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [dragging])

  // 贴住时间轴左右边缘时自动横向滚动;滚动本身也计入拖动位移
  useEffect(() => {
    if (!dragging) return
    let raf = 0
    const started = performance.now()
    const tick = (): void => {
      const d = dragRef.current
      const sc = scrollRef.current
      if (d === null || sc === null) return
      const rect = sc.getBoundingClientRect()
      const velocity = autoScrollVelocityForViewport(
        d.lastClientX,
        rect.left + LEFT_WIDTH,
        rect.right,
        performance.now() - started
      )
      if (velocity !== 0) {
        const before = sc.scrollLeft
        sc.scrollLeft += velocity
        if (sc.scrollLeft !== before) {
          applyPreview(d, liveDelta(d, d.lastClientX))
        }
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [dragging, pxPerDay])

  const onBarKeyDown = (task: GanttTask, event: React.KeyboardEvent<HTMLElement>): void => {
    if (!interactive || !task.writable) return
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const delta = event.key === 'ArrowLeft' ? -1 : 1
    if (event.shiftKey && !task.milestone) {
      const end = addISODays(task.end, delta)
      if (diffISODays(task.start, end) >= 1) commit(task, task.start, end)
      return
    }
    commit(task, addISODays(task.start, delta), addISODays(task.end, delta))
  }

  const zoomLabel = (value: Zoom): string =>
    value === 'day'
      ? t('notes.gantt.zoomDay')
      : value === 'week'
        ? t('notes.gantt.zoomWeek')
        : t('notes.gantt.zoomMonth')

  if (model.tasks.length === 0) {
    return (
      <div className="notes-gantt" data-gantt>
        <div className="notes-gantt-empty" data-gantt-empty>
          <i className="fa-regular fa-calendar" aria-hidden="true" />
          <span>{t('notes.gantt.noTasks')}</span>
        </div>
      </div>
    )
  }

  return (
    <div className="notes-gantt" data-gantt data-readonly={interactive ? undefined : 'true'}>
      <div className="notes-gantt-toolbar">
        <div className="notes-gantt-heading">
          <i className="fa-solid fa-timeline" aria-hidden="true" />
          <span className="notes-gantt-title">{model.title ?? t('notes.gantt.title')}</span>
        </div>
        <div className="notes-gantt-actions">
          <div className="notes-gantt-zoom" role="group" aria-label={t('notes.gantt.zoom')}>
            {(['day', 'week', 'month'] as const).map((value) => (
              <button
                key={value}
                type="button"
                className="notes-gantt-zoom-btn"
                data-gantt-zoom={value}
                data-active={zoom === value ? 'true' : undefined}
                aria-pressed={zoom === value}
                onClick={() => setZoom(value)}
              >
                {zoomLabel(value)}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="notes-gantt-today-btn"
            data-gantt-today
            title={t('notes.gantt.today')}
            aria-label={t('notes.gantt.today')}
            onClick={scrollToToday}
          >
            <i className="fa-regular fa-circle-dot" aria-hidden="true" />
          </button>
        </div>
      </div>

      {(!interactive || model.warnings.length > 0) && (
        <div
          className="notes-gantt-notice"
          data-gantt-notice
          title={model.warnings.join('\n')}
        >
          <i className="fa-solid fa-circle-info" aria-hidden="true" />
          <span>
            {!interactive
              ? t('notes.gantt.readOnly')
              : t('notes.gantt.warnings').replace('{N}', String(model.warnings.length))}
          </span>
        </div>
      )}

      <div className="notes-gantt-scroll" ref={scrollRef} data-gantt-scroll>
        <div className="notes-gantt-canvas" style={{ width: LEFT_WIDTH + timelineWidth }}>
          <div
            className="notes-gantt-axis-row"
            style={{ height: AXIS_HEIGHT }}
            data-gantt-axis
          >
            <div className="notes-gantt-left-cell notes-gantt-corner" style={{ width: LEFT_WIDTH }}>
              {t('notes.gantt.taskColumn')}
            </div>
            <div className="notes-gantt-axis" style={{ width: timelineWidth }}>
              {ticks.map((tick, index) => (
                <span
                  key={`${tick.left}-${index}`}
                  className="notes-gantt-tick"
                  style={{ left: tick.left, width: tick.width }}
                >
                  <span className="notes-gantt-tick-label">{tick.label}</span>
                </span>
              ))}
            </div>
          </div>

          <div className="notes-gantt-body" style={{ height: rows.height }}>
            {todayX !== null && (
              <div
                className="notes-gantt-today-line"
                data-gantt-today-line
                style={{ left: LEFT_WIDTH + todayX }}
                aria-hidden="true"
              />
            )}

            <svg
              className="notes-gantt-deps"
              style={{ left: LEFT_WIDTH, width: timelineWidth, height: rows.height }}
              aria-hidden="true"
            >
              <defs>
                <marker
                  id={`gantt-arrow-${arrowId}`}
                  viewBox="0 0 8 8"
                  refX="7"
                  refY="4"
                  markerWidth="7"
                  markerHeight="7"
                  orient="auto-start-reverse"
                >
                  <path d="M0,0 L8,4 L0,8 Z" className="notes-gantt-arrow-head" />
                </marker>
              </defs>
              {model.tasks.flatMap((task) => {
                const toTop = taskTops.get(task.line)
                if (toTop === undefined) return []
                const x2 = leftOf(task.start)
                const y2 = toTop + ROW_TASK / 2
                return task.dependencies.flatMap((depId) => {
                  const dep = model.tasks.find((candidate) => candidate.id === depId)
                  const fromTop = dep === undefined ? undefined : taskTops.get(dep.line)
                  if (dep === undefined || fromTop === undefined) return []
                  const x1 = leftOf(dep.end)
                  const y1 = fromTop + ROW_TASK / 2
                  const mid = Math.max(x1 + 6, x2 - 10)
                  return [
                    <path
                      key={`${task.key}-${depId}`}
                      d={`M ${x1} ${y1} H ${mid} V ${y2} H ${x2 - 5}`}
                      className="notes-gantt-dep"
                      markerEnd={`url(#gantt-arrow-${arrowId})`}
                    />
                  ]
                })
              })}
            </svg>

            {rows.list.map((row) => {
              if (row.kind === 'section') {
                return (
                  <div
                    className="notes-gantt-row notes-gantt-row-section"
                    key={`section-${row.top}-${row.name}`}
                    style={{ top: row.top, height: ROW_SECTION }}
                  >
                    <div
                      className="notes-gantt-left-cell notes-gantt-section-cell"
                      style={{ width: LEFT_WIDTH }}
                    >
                      <span className="notes-gantt-section-name">{row.name}</span>
                    </div>
                    <div
                      className="notes-gantt-track"
                      style={{
                        width: timelineWidth,
                        backgroundSize: `${gridPx}px 100%`
                      }}
                    />
                  </div>
                )
              }

              const task = row.task
              const isDragging = drag?.task.line === task.line
              const start = isDragging ? drag.previewStart : task.start
              const end = isDragging ? drag.previewEnd : task.end
              const left = leftOf(start)
              const width = Math.max(task.milestone ? 12 : pxPerDay, diffISODays(start, end) * pxPerDay)
              const status = task.tags.includes('done')
                ? 'done'
                : task.tags.includes('active')
                  ? 'active'
                  : task.tags.includes('crit')
                    ? 'crit'
                    : undefined
              const writable = interactive && task.writable
              return (
                <div
                  className="notes-gantt-row"
                  key={task.key}
                  style={{ top: row.top, height: ROW_TASK }}
                >
                  <div
                    className="notes-gantt-left-cell notes-gantt-task-cell"
                    style={{ width: LEFT_WIDTH }}
                  >
                    <span className="notes-gantt-task-title" title={task.title}>
                      {task.title === '' ? task.id : task.title}
                    </span>
                  </div>
                  <div
                    className="notes-gantt-track"
                    style={{
                      width: timelineWidth,
                      backgroundSize: `${gridPx}px 100%`
                    }}
                    data-gantt-grid-row
                  >
                    <div
                      className="notes-gantt-bar"
                      data-gantt-task
                      data-gantt-bar
                      data-gantt-task-id={task.id === '' ? task.key : task.id}
                      data-status={status}
                      data-milestone={task.milestone ? 'true' : undefined}
                      data-writable={writable ? 'true' : undefined}
                      data-dragging={isDragging ? 'true' : undefined}
                      role={writable ? 'button' : 'group'}
                      tabIndex={0}
                      aria-label={`${task.title === '' ? task.id : task.title}: ${task.start} → ${task.end}`}
                      title={writable ? t('notes.gantt.dragHint') : undefined}
                      style={{ left, width }}
                      onPointerDown={(event) => beginDrag(task, event)}
                      onPointerMove={onPointerMove}
                      onPointerUp={finishDrag}
                      onPointerCancel={cancelDrag}
                      onKeyDown={(event) => onBarKeyDown(task, event)}
                    >
                      <span className="notes-gantt-bar-label">
                        {task.milestone ? '◆' : task.title}
                      </span>
                      {writable && !task.milestone && (
                        <>
                          <span
                            className="notes-gantt-handle notes-gantt-handle-start"
                            data-gantt-handle="start"
                            aria-hidden="true"
                          />
                          <span
                            className="notes-gantt-handle notes-gantt-handle-end"
                            data-gantt-handle="end"
                            aria-hidden="true"
                          />
                        </>
                      )}
                    </div>
                    {isDragging && drag.deltaDays !== 0 && (
                      <span
                        className="notes-gantt-delta"
                        style={{ left: left + width + 8 }}
                        data-gantt-delta
                      >
                        {drag.deltaDays > 0 ? '+' : ''}
                        {t('notes.gantt.days').replace('{N}', String(drag.deltaDays))}
                      </span>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      </div>
    </div>
  )
}

// 聚合视图的看板页签:按某个属性分列,拖动卡片把属性值写回 frontmatter。
//
// 拖拽用指针事件而不是 HTML5 dnd:块手柄 / 便签墙已经用同一套范式(主键 + 4px 阈值 +
// fixed 幽灵 + Escape 取消),CDP 注入的真实鼠标事件也能直接驱动。
// 落点与当前值相同不改文件;拖到「未设置」= 删除该键。

import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { parentOf, type NoteMeta } from '@shared/notes'
import { useT } from '../../hooks/useT'
import { autoScrollVelocityForViewport } from '../../lib/editor-blocks'
import { noteTagsOf } from '../../lib/note-tags'
import {
  groupNotesForKanban,
  propertyValueOf,
  type PropertyFacet
} from '../../lib/notes-views'
import { EmptyState } from '../../components/ui/EmptyState'
import { TagChip } from '../../components/ui/TagChip'
import { useNotesViewsStore } from '../../state/notes-views-store'
import { openNoteDoc, viewsOrigin } from './doc-actions'

export interface NotesKanbanViewProps {
  notes: NoteMeta[]
  facets: PropertyFacet[]
  groupBy: string
  onGroupBy: (key: string) => void
  /** 把属性值写回文件;返回是否成功(失败时调用方已 toast + reload) */
  onMove: (note: NoteMeta, key: string, value: string | null) => Promise<boolean>
}

interface DropTarget {
  value: string | null
  index: number
}

interface DragState {
  note: NoteMeta
  startX: number
  startY: number
  x: number
  y: number
  active: boolean
  target: DropTarget | null
}

interface Override {
  key: string
  value: string | null
}

const DRAG_THRESHOLD = 4
/** 贴边自动滚动的边缘带（px）;速度上限交给 autoScrollVelocityForViewport */
const DRAG_EDGE = 56

function cardDate(note: NoteMeta): string {
  if (note.date !== undefined) return note.date
  return note.updated === '' ? '' : note.updated.slice(0, 10)
}

function columnScrollKey(groupBy: string, value: string | null): string {
  return `${groupBy}:${value ?? ''}`
}

/**
 * 指针落在哪一列的哪个插入位。拖拽 update 与贴边滚动后的重算共用;
 * 幽灵是 pointer-events:none,不会被 elementFromPoint 命中。
 */
function findDropTarget(x: number, y: number): DropTarget | null {
  const el = document.elementFromPoint(x, y)
  const col =
    el instanceof Element
      ? el.closest<HTMLElement>('[data-kanban-column], [data-kanban-unsorted]')
      : null
  if (col === null) return null
  const value = col.hasAttribute('data-kanban-unsorted')
    ? null
    : (col.dataset.kanbanColumn ?? null)
  const cards = [...col.querySelectorAll<HTMLElement>('[data-kanban-card]')]
  let index = cards.length
  for (let i = 0; i < cards.length; i++) {
    const rect = cards[i].getBoundingClientRect()
    if (y < rect.top + rect.height / 2) {
      index = i
      break
    }
  }
  return { value, index }
}

export function NotesKanbanView({
  notes,
  facets,
  groupBy,
  onGroupBy,
  onMove
}: NotesKanbanViewProps): React.JSX.Element {
  const t = useT()
  const [overrides, setOverrides] = useState<Record<string, Override>>({})
  const [drag, setDrag] = useState<DragState | null>(null)
  const boardRef = useRef<HTMLDivElement>(null)
  const columnRefs = useRef(new Map<string, HTMLDivElement>())
  const pointerRef = useRef({ x: 0, y: 0 })

  const groupByRef = useRef(groupBy)
  groupByRef.current = groupBy
  const onMoveRef = useRef(onMove)
  onMoveRef.current = onMove
  const dragRef = useRef<DragState | null>(null)
  dragRef.current = drag

  // 乐观移动:写盘回来 / reload 之前,卡片先显示在新列
  const displayNotes = useMemo(() => {
    return notes.map((note) => {
      const over = overrides[note.id]
      if (over === undefined || over.key !== groupBy) return note
      const properties = { ...(note.properties ?? {}) }
      if (over.value === null) delete properties[over.key]
      else properties[over.key] = over.value
      return {
        ...note,
        properties: Object.keys(properties).length > 0 ? properties : undefined
      }
    })
  }, [notes, overrides, groupBy])

  const columns = useMemo(
    () =>
      groupBy === ''
        ? []
        : groupNotesForKanban(displayNotes, groupBy, { includeUnsorted: true }),
    [displayNotes, groupBy]
  )
  const hasBoard = facets.length > 0 && groupBy !== '' && notes.length > 0

  // 回到看板时恢复横向位置与各列纵向位置;不订阅 store,避免滚动时整页重渲染
  useLayoutEffect(() => {
    const board = boardRef.current
    if (board === null) return
    const { boardLeft, columns: saved } = useNotesViewsStore.getState().scroll
    board.scrollLeft = boardLeft
    for (const [key, el] of columnRefs.current) {
      el.scrollTop = saved[key] ?? 0
    }
  }, [groupBy, hasBoard])

  const clearOverride = (id: string): void => {
    setOverrides((prev) => {
      if (!(id in prev)) return prev
      const next = { ...prev }
      delete next[id]
      return next
    })
  }

  // 指针拖动:window 上订阅一次,期间通过 ref 读最新状态
  const dragging = drag !== null
  useEffect(() => {
    if (!dragging) return

    const onPointerMove = (event: PointerEvent): void => {
      const d = dragRef.current
      if (d === null) return
      event.preventDefault()
      pointerRef.current = { x: event.clientX, y: event.clientY }
      const active =
        d.active || Math.hypot(event.clientX - d.startX, event.clientY - d.startY) >= DRAG_THRESHOLD
      setDrag({
        ...d,
        x: event.clientX,
        y: event.clientY,
        active,
        target: active ? findDropTarget(event.clientX, event.clientY) : d.target
      })
    }

    // 贴边自动滚动:横向找列、纵向找插入位。只有落点真的变了才 setDrag。
    let edgeStartX = 0
    let edgeStartY = 0
    let raf = 0
    const tick = (now: number): void => {
      const current = dragRef.current
      if (current === null) return
      if (current.active) {
        const { x, y } = pointerRef.current
        const board = boardRef.current
        if (board !== null) {
          const boardRect = board.getBoundingClientRect()
          if (x >= boardRect.left && x <= boardRect.right) {
            const inEdge = x < boardRect.left + DRAG_EDGE || x > boardRect.right - DRAG_EDGE
            if (inEdge) {
              if (edgeStartX === 0) edgeStartX = now
            } else {
              edgeStartX = 0
            }
            const velocity = autoScrollVelocityForViewport(
              x,
              boardRect.left,
              boardRect.right,
              edgeStartX === 0 ? 0 : now - edgeStartX,
              { edge: DRAG_EDGE, maxSpeed: 24 }
            )
            if (velocity !== 0) board.scrollLeft += velocity
          } else {
            edgeStartX = 0
          }

          const hovered = document.elementFromPoint(x, y)
          const col =
            hovered instanceof Element
              ? hovered.closest<HTMLElement>('[data-kanban-column], [data-kanban-unsorted]')
              : null
          const cards = col?.querySelector<HTMLElement>('.notes-kanban-cards') ?? null
          if (cards !== null) {
            const cardsRect = cards.getBoundingClientRect()
            if (y >= cardsRect.top && y <= cardsRect.bottom) {
              const inEdge = y < cardsRect.top + DRAG_EDGE || y > cardsRect.bottom - DRAG_EDGE
              if (inEdge) {
                if (edgeStartY === 0) edgeStartY = now
              } else {
                edgeStartY = 0
              }
              const velocity = autoScrollVelocityForViewport(
                y,
                cardsRect.top,
                cardsRect.bottom,
                edgeStartY === 0 ? 0 : now - edgeStartY,
                { maxSpeed: 18 }
              )
              if (velocity !== 0) cards.scrollTop += velocity
            } else {
              edgeStartY = 0
            }
          } else {
            edgeStartY = 0
          }
        }

        const next = findDropTarget(x, y)
        const prev = dragRef.current?.target ?? null
        if (
          (next?.value ?? null) !== (prev?.value ?? null) ||
          (next?.index ?? -1) !== (prev?.index ?? -1)
        ) {
          const latest = dragRef.current
          if (latest !== null) {
            const updated = { ...latest, target: next }
            dragRef.current = updated
            setDrag(updated)
          }
        }
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)

    const finish = (event: PointerEvent, canceled: boolean): void => {
      const d = dragRef.current
      dragRef.current = null
      setDrag(null)
      if (d === null) return
      if (!d.active) {
        // 没超过阈值 = 点击:打开笔记
        if (!canceled && event.type === 'pointerup') {
          openNoteDoc(d.note.id, viewsOrigin())
        }
        return
      }
      // 自动滚动可能让列在最后一帧移位,落点当场重算
      const target = canceled ? null : findDropTarget(event.clientX, event.clientY)
      if (canceled || target === null) return
      const key = groupByRef.current
      if (key === '') return
      if (propertyValueOf(d.note, key) === target.value) return
      const value = target.value
      setOverrides((prev) => ({ ...prev, [d.note.id]: { key, value } }))
      void onMoveRef.current(d.note, key, value).then(() => clearOverride(d.note.id))
    }

    const onPointerUp = (event: PointerEvent): void => finish(event, false)
    const onPointerCancel = (event: PointerEvent): void => finish(event, true)
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      dragRef.current = null
      setDrag(null)
    }

    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerCancel)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerCancel)
      window.removeEventListener('keydown', onKeyDown)
      cancelAnimationFrame(raf)
    }
  }, [dragging])

  if (facets.length === 0) {
    return (
      <div className="notes-views-empty" data-kanban-no-props>
        <EmptyState icon="fa-solid fa-table-columns" text={t('notes.views.noPropsTitle')} />
        <p className="notes-views-empty-hint">{t('notes.views.noPropsHint')}</p>
      </div>
    )
  }

  if (groupBy === '' || notes.length === 0) {
    return (
      <div className="notes-views-empty">
        <EmptyState icon="fa-regular fa-square-check" text={t('notes.views.emptyTitle')} />
        <p className="notes-views-empty-hint">{t('notes.views.emptyHint')}</p>
      </div>
    )
  }

  const onCardPointerDown = (event: React.PointerEvent, note: NoteMeta): void => {
    if (event.button !== 0 || event.isPrimary === false) return
    setDrag({
      note,
      startX: event.clientX,
      startY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      active: false,
      target: null
    })
  }

  const onCardKeyDown = (event: React.KeyboardEvent, note: NoteMeta): void => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    openNoteDoc(note.id, viewsOrigin())
  }

  const dragSourceValue = drag === null ? null : propertyValueOf(drag.note, groupBy)
  const dragTarget = drag !== null && drag.active ? drag.target : null
  const sameColumn = dragTarget !== null && dragTarget.value === dragSourceValue

  return (
    <div className="notes-kanban" data-kanban>
      <div className="notes-kanban-toolbar">
        <label className="notes-kanban-group">
          <span>{t('notes.views.groupBy')}</span>
          <select
            data-kanban-group-by
            value={groupBy}
            onChange={(event) => onGroupBy(event.target.value)}
          >
            {facets.map((facet) => (
              <option key={facet.key} value={facet.key}>
                {facet.key}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div
        className="notes-kanban-board"
        ref={boardRef}
        onScroll={(event) =>
          useNotesViewsStore.getState().rememberBoardScroll(event.currentTarget.scrollLeft)
        }
      >
        {columns.map((column) => {
          const over =
            !sameColumn && dragTarget !== null && dragTarget.value === column.value
              ? dragTarget
              : null
          const scrollKey = columnScrollKey(groupBy, column.value)
          return (
            <section
              key={column.value ?? 'unsorted'}
              className="notes-kanban-col"
              data-kanban-column={column.value ?? undefined}
              data-kanban-unsorted={column.value === null ? 'true' : undefined}
              data-drop={over !== null ? 'true' : undefined}
            >
              <header className="notes-kanban-col-head">
                <span className="notes-kanban-col-title">
                  {column.value ?? t('notes.views.unsorted')}
                </span>
                <span className="notes-kanban-col-count" data-kanban-count>
                  {column.notes.length}
                </span>
              </header>
              <div
                className="notes-kanban-cards"
                ref={(el) => {
                  if (el === null) columnRefs.current.delete(scrollKey)
                  else columnRefs.current.set(scrollKey, el)
                }}
                onScroll={(event) =>
                  useNotesViewsStore
                    .getState()
                    .rememberColumnScroll(scrollKey, event.currentTarget.scrollTop)
                }
              >
                {column.notes.map((note, index) => (
                  <Fragment key={note.id}>
                    {over !== null && over.index === index && (
                      <div className="notes-kanban-drop" aria-hidden="true" />
                    )}
                    <article
                      className="notes-kanban-card"
                      data-kanban-card
                      data-note-id={note.id}
                      data-dragging={
                        drag !== null && drag.active && drag.note.id === note.id
                          ? 'true'
                          : undefined
                      }
                      role="button"
                      tabIndex={0}
                      aria-label={note.title}
                      onPointerDown={(event) => onCardPointerDown(event, note)}
                      onKeyDown={(event) => onCardKeyDown(event, note)}
                    >
                      <div className="notes-kanban-card-title">{note.title}</div>
                      <div className="notes-kanban-card-meta">
                        {parentOf(note.id) !== '' && (
                          <span className="notes-kanban-card-folder">{parentOf(note.id)}</span>
                        )}
                        {cardDate(note) !== '' && (
                          <span className="notes-kanban-card-date">{cardDate(note)}</span>
                        )}
                        {note.tasks !== undefined && note.tasks.total > 0 && (
                          <span className="notes-kanban-card-tasks" data-kanban-card-tasks>
                            <i className="fa-solid fa-list-check" aria-hidden="true" />
                            {note.tasks.done}/{note.tasks.total}
                          </span>
                        )}
                      </div>
                      {noteTagsOf(note).length > 0 && (
                        <div className="notes-kanban-card-tags">
                          {noteTagsOf(note).map((tag) => (
                            <TagChip key={tag} text={`#${tag}`} />
                          ))}
                        </div>
                      )}
                    </article>
                  </Fragment>
                ))}
                {over !== null && over.index >= column.notes.length && (
                  <div className="notes-kanban-drop" aria-hidden="true" />
                )}
              </div>
            </section>
          )
        })}
      </div>
      {drag !== null && drag.active && (
        <div
          className="notes-kanban-ghost"
          style={{ left: drag.x, top: drag.y }}
          aria-hidden="true"
        >
          <div className="notes-kanban-ghost-title">{drag.note.title}</div>
          {dragTarget !== null && (
            <div className="notes-kanban-ghost-target">
              {sameColumn
                ? t('notes.views.noChange')
                : (dragTarget.value ?? t('notes.views.unsorted'))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

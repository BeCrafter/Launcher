// 聚合视图的表格页签:一行一篇笔记,列为「笔记 → 属性 → 标签 → 更新 → 任务 → 日期」。
//
// v1 只读:行点击 / Enter 打开笔记;表头点击排序。
// 属性列从**全量笔记**的属性面来(由外壳传 facets),筛选时列不忽隐忽现。

import { useLayoutEffect, useRef } from 'react'
import { parentOf, type NoteMeta } from '@shared/notes'
import { useT } from '../../hooks/useT'
import { noteTagsOf } from '../../lib/note-tags'
import {
  propertyValueOf,
  type PropertyFacet,
  type ViewSort,
  type ViewSortKey
} from '../../lib/notes-views'
import { EmptyState } from '../../components/ui/EmptyState'
import { TagChip } from '../../components/ui/TagChip'
import { useNotesViewsStore } from '../../state/notes-views-store'
import { openNoteDoc, viewsOrigin } from './doc-actions'

export interface NotesTableViewProps {
  notes: NoteMeta[]
  facets: PropertyFacet[]
  sort: ViewSort
  onSort: (key: ViewSortKey) => void
  /** 全量笔记里有人写了 `date:` 才显示这一列 */
  showDate: boolean
}

function formatTime(iso: string | undefined): string {
  if (iso === undefined || iso === '') return '—'
  return iso.slice(0, 16).replace('T', ' ')
}

export function NotesTableView({
  notes,
  facets,
  sort,
  onSort,
  showDate
}: NotesTableViewProps): React.JSX.Element {
  const t = useT()
  const wrapRef = useRef<HTMLDivElement>(null)
  const hasRows = notes.length > 0

  // 回到聚合页时恢复离开前的滚动位置;store 不订阅,避免每帧滚动触发重渲染
  useLayoutEffect(() => {
    const el = wrapRef.current
    if (el === null) return
    const { tableTop, tableLeft } = useNotesViewsStore.getState().scroll
    el.scrollTop = tableTop
    el.scrollLeft = tableLeft
  }, [hasRows])

  const header = (key: ViewSortKey, label: string, extraClass?: string): React.JSX.Element => {
    const active = sort.key === key
    return (
      <th
        className={extraClass}
        data-views-sort={key}
        data-sort-dir={active ? sort.dir : undefined}
        aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
      >
        <button type="button" className="notes-table-sort" onClick={() => onSort(key)}>
          <span>{label}</span>
          {active && (
            <i
              className={
                sort.dir === 'asc' ? 'fa-solid fa-arrow-up-short-wide' : 'fa-solid fa-arrow-down-wide-short'
              }
            />
          )}
        </button>
      </th>
    )
  }

  const open = (note: NoteMeta): void => openNoteDoc(note.id, viewsOrigin())
  const onRowKeyDown = (event: React.KeyboardEvent<HTMLTableRowElement>, note: NoteMeta): void => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    open(note)
  }

  if (notes.length === 0) {
    return (
      <div className="notes-views-empty">
        <EmptyState icon="fa-regular fa-rectangle-list" text={t('notes.views.emptyTitle')} />
        <p className="notes-views-empty-hint">{t('notes.views.emptyHint')}</p>
      </div>
    )
  }

  return (
    <div
      className="notes-table-wrap"
      ref={wrapRef}
      onScroll={(event) =>
        useNotesViewsStore
          .getState()
          .rememberTableScroll(event.currentTarget.scrollTop, event.currentTarget.scrollLeft)
      }
    >
      <table
        className="notes-table"
        data-views-table
        data-sort-key={sort.key}
        data-sort-dir={sort.dir}
      >
        <thead>
          <tr>
            {header('title', t('notes.views.colNote'), 'notes-table-col-note')}
            {facets.map((facet) =>
              header(`prop:${facet.key}`, facet.key, 'notes-table-col-prop')
            )}
            <th className="notes-table-col-tags">{t('notes.views.colTags')}</th>
            {header('updated', t('notes.views.colUpdated'))}
            {header('tasks', t('notes.views.colTasks'))}
            {showDate && header('date', t('notes.views.colDate'))}
          </tr>
        </thead>
        <tbody>
          {notes.map((note) => {
            const folder = parentOf(note.id)
            return (
              <tr
                key={note.id}
                className="notes-table-row"
                data-views-row
                data-note-id={note.id}
                tabIndex={0}
                onClick={() => open(note)}
                onKeyDown={(event) => onRowKeyDown(event, note)}
              >
                <td data-views-cell="note" className="notes-table-col-note">
                  <span className="notes-table-title">{note.title}</span>
                  {folder !== '' && <span className="notes-table-folder">{folder}</span>}
                </td>
                {facets.map((facet) => {
                  const value = propertyValueOf(note, facet.key)
                  return (
                    <td
                      key={facet.key}
                      data-views-cell={`prop:${facet.key}`}
                      className="notes-table-col-prop"
                    >
                      {value ?? '—'}
                    </td>
                  )
                })}
                <td data-views-cell="tags" className="notes-table-col-tags">
                  <span className="notes-table-tags">
                    {noteTagsOf(note).map((tag) => (
                      <TagChip key={tag} text={`#${tag}`} />
                    ))}
                  </span>
                </td>
                <td data-views-cell="updated">{formatTime(note.updated)}</td>
                <td data-views-cell="tasks">
                  {note.tasks === undefined ? '—' : `${note.tasks.done}/${note.tasks.total}`}
                </td>
                {showDate && <td data-views-cell="date">{note.date ?? '—'}</td>}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

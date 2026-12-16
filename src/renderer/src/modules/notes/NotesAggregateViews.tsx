// 聚合视图外壳:页签(表格 / 看板)+ 共享筛选栏。
//
// 全局笔记范围:不跟随左栏目录选中;筛选栏本身提供目录 / 标签 / 属性。
// 筛选 / 排序 / 分组是视图会话状态,放 notes-views-store:从笔记返回或重新
// 进入「视图」都保留上次位置。只有页签写进 localStorage。

import { useMemo } from 'react'
import { parentOf, type NoteMeta } from '@shared/notes'
import { useT } from '../../hooks/useT'
import { aggregateTags } from '../../lib/note-tags'
import {
  EMPTY_FILTER,
  filterViewNotes,
  propertyFacets,
  sortViewNotes,
  type ViewFilter,
  type ViewSortKey
} from '../../lib/notes-views'
import { cleanIpcErrorMessage } from '../../lib/ipc-error'
import { showToast } from '../../lib/utils'
import { dataSource } from '../../data'
import { useNotesStore } from '../../state/notes-store'
import { useNotesViewsStore, type NotesViewsTab } from '../../state/notes-views-store'
import { NotesTableView } from './NotesTableView'
import { NotesKanbanView } from './NotesKanbanView'
import '../../styles/notes-views.css'

export interface NotesAggregateViewsProps {
  railCollapsed: boolean
  onToggleRail: () => void
}

/** 所有出现过的目录(含父级),'' 是根目录 */
function collectFolders(notes: NoteMeta[]): string[] {
  const set = new Set<string>([''])
  for (const note of notes) {
    let dir = parentOf(note.id)
    while (!set.has(dir)) {
      set.add(dir)
      if (dir === '') break
      dir = parentOf(dir)
    }
  }
  return [...set].sort((a, b) => a.localeCompare(b, 'zh'))
}

export function NotesAggregateViews({
  railCollapsed,
  onToggleRail
}: NotesAggregateViewsProps): React.JSX.Element {
  const t = useT()
  const notes = useNotesStore((s) => s.notes)
  const tab = useNotesViewsStore((s) => s.tab)
  const setTab = useNotesViewsStore((s) => s.setTab)
  const filters = useNotesViewsStore((s) => s.filters)
  const groupBy = useNotesViewsStore((s) => s.groupBy)
  const sort = useNotesViewsStore((s) => s.sort)
  const setFilters = useNotesViewsStore((s) => s.setFilters)
  const clearFilters = useNotesViewsStore((s) => s.clearFilters)
  const setGroupBy = useNotesViewsStore((s) => s.setGroupBy)
  const setSort = useNotesViewsStore((s) => s.setSort)

  const { query, folder, tag, propKey, propValue } = filters

  // 属性面 / 标签 / 目录都从全量笔记发现:筛选时列与下拉不忽隐忽现
  const facets = useMemo(() => propertyFacets(notes), [notes])
  const tagCounts = useMemo(() => aggregateTags(notes), [notes])
  const folders = useMemo(() => collectFolders(notes), [notes])
  const showDate = useMemo(() => notes.some((note) => note.date !== undefined), [notes])

  const effectiveGroupBy = useMemo(() => {
    if (facets.some((facet) => facet.key === groupBy)) return groupBy
    return facets[0]?.key ?? ''
  }, [facets, groupBy])

  const propFacet = facets.find((facet) => facet.key === propKey) ?? null
  const filter = useMemo<ViewFilter>(
    () => ({
      ...EMPTY_FILTER,
      query: filters.query,
      folder: filters.folder,
      tag: filters.tag,
      prop:
        filters.propKey !== '' && filters.propValue !== ''
          ? { key: filters.propKey, value: filters.propValue }
          : null
    }),
    [filters]
  )
  const filtered = useMemo(() => filterViewNotes(notes, filter), [notes, filter])
  const sorted = useMemo(() => sortViewNotes(filtered, sort), [filtered, sort])
  const hasFilters =
    query.trim() !== '' ||
    folder !== null ||
    tag !== null ||
    propKey !== '' ||
    propValue !== ''

  const toggleSort = (key: ViewSortKey): void => {
    setSort(
      sort.key === key
        ? { key, dir: sort.dir === 'asc' ? 'desc' : 'asc' }
        : { key, dir: key === 'title' || key.startsWith('prop:') ? 'asc' : 'desc' }
    )
  }

  const moveNote = async (
    note: NoteMeta,
    key: string,
    value: string | null
  ): Promise<boolean> => {
    try {
      const full = await dataSource().notes.read(note.id)
      if (full === null) {
        showToast(t('notes.views.saveFailed'), '#f87171', 'fa-circle-exclamation')
        return false
      }
      const outcome = await dataSource().notes.save({
        id: full.id,
        body: full.body,
        expectedRevision: full.revision,
        meta: { properties: { [key]: value } },
        // 拖看板只改状态,不把笔记顶到「最近更新」
        touchUpdated: false
      })
      if (!outcome.ok) {
        const message =
          outcome.kind === 'conflict' ? t('notes.views.conflict') : outcome.message
        showToast(message, '#f87171', 'fa-circle-exclamation')
      }
      await useNotesStore.getState().load()
      return outcome.ok
    } catch (err) {
      showToast(cleanIpcErrorMessage(err), '#f87171', 'fa-circle-exclamation')
      return false
    }
  }

  const tabLabel = (value: NotesViewsTab): string =>
    value === 'table' ? t('notes.views.tabTable') : t('notes.views.tabKanban')

  return (
    <div className="notes-views" data-views-page>
      <div className="notes-views-head">
        <div className="notes-views-head-left">
          <button
            type="button"
            className="notes-rail-toggle notes-views-railtoggle"
            data-views-rail-toggle
            title={railCollapsed ? t('notes.rail.expand') : t('notes.rail.collapse')}
            aria-label={railCollapsed ? t('notes.rail.expand') : t('notes.rail.collapse')}
            onClick={onToggleRail}
          >
            <i className={railCollapsed ? 'fa-solid fa-angles-right' : 'fa-solid fa-angles-left'} />
          </button>
          <div className="notes-views-tabs" role="tablist">
            {(['table', 'kanban'] as const).map((value) => (
              <button
                key={value}
                type="button"
                role="tab"
                className="notes-views-tab"
                data-views-tab={value}
                data-active={tab === value ? 'true' : undefined}
                aria-selected={tab === value}
                onClick={() => setTab(value)}
              >
                <i
                  className={
                    value === 'table' ? 'fa-solid fa-table-list' : 'fa-solid fa-table-columns'
                  }
                />
                <span>{tabLabel(value)}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="notes-views-filters">
          <input
            type="search"
            className="notes-views-search"
            data-views-search
            value={query}
            placeholder={t('notes.views.search')}
            aria-label={t('notes.views.search')}
            onChange={(event) => setFilters({ query: event.target.value })}
          />
          <select
            className="notes-views-select"
            data-views-folder
            aria-label={t('notes.views.allFolders')}
            value={folder === null ? '__all__' : folder}
            onChange={(event) =>
              setFilters({ folder: event.target.value === '__all__' ? null : event.target.value })
            }
          >
            <option value="__all__">{t('notes.views.allFolders')}</option>
            {folders.map((dir) => (
              <option key={dir} value={dir}>
                {dir === '' ? t('notes.views.rootFolder') : dir}
              </option>
            ))}
          </select>
          <select
            className="notes-views-select"
            data-views-tag
            aria-label={t('notes.views.allTags')}
            value={tag ?? ''}
            onChange={(event) =>
              setFilters({ tag: event.target.value === '' ? null : event.target.value })
            }
          >
            <option value="">{t('notes.views.allTags')}</option>
            {tagCounts.map((item) => (
              <option key={item.key} value={item.key}>
                #{item.tag}
              </option>
            ))}
          </select>
          <select
            className="notes-views-select"
            data-views-prop-key
            aria-label={t('notes.views.allProps')}
            value={propKey}
            onChange={(event) =>
              setFilters({ propKey: event.target.value, propValue: '' })
            }
          >
            <option value="">{t('notes.views.allProps')}</option>
            {facets.map((facet) => (
              <option key={facet.key} value={facet.key}>
                {facet.key}
              </option>
            ))}
          </select>
          <select
            className="notes-views-select"
            data-views-prop-value
            aria-label={t('notes.views.allValues')}
            value={propValue}
            disabled={propFacet === null}
            onChange={(event) => setFilters({ propValue: event.target.value })}
          >
            <option value="">{t('notes.views.allValues')}</option>
            {(propFacet?.values ?? []).map((item) => (
              <option key={item.value} value={item.value}>
                {item.value}
              </option>
            ))}
          </select>
          {hasFilters && (
            <button
              type="button"
              className="notes-views-clear"
              data-views-clear
              title={t('notes.views.clearFilters')}
              aria-label={t('notes.views.clearFilters')}
              onClick={clearFilters}
            >
              <i className="fa-solid fa-filter-circle-xmark" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
      <div className="notes-views-body">
        {tab === 'table' ? (
          <NotesTableView
            notes={sorted}
            facets={facets}
            sort={sort}
            onSort={toggleSort}
            showDate={showDate}
          />
        ) : (
          <NotesKanbanView
            notes={filtered}
            facets={facets}
            groupBy={effectiveGroupBy}
            onGroupBy={setGroupBy}
            onMove={moveNote}
          />
        )}
      </div>
    </div>
  )
}

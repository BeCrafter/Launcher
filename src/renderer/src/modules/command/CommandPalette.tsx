// 全局命令面板(⌘K / Ctrl+K)。
//
// 搜索源直接用左栏已有的笔记 / 文件列表和服务列表,不新建索引;查询非空时再去
// 后台补一次正文命中。键盘操作全部在这里收口:↑↓ / Home / End / Enter / Esc,
// 打开前记住焦点,关闭后还回去。

import { useEffect, useMemo, useRef, useState } from 'react'
import { useT } from '../../hooks/useT'
import {
  buildCommandItems,
  groupCommandItems,
  searchCommandItems,
  type CommandGroupKey,
  type CommandItem
} from '../../lib/command-palette'
import { dataSource } from '../../data'
import { openOrCreateDaily } from '../../lib/daily-note'
import { cleanIpcErrorMessage } from '../../lib/ipc-error'
import { showToast } from '../../lib/utils'
import { todayDate } from '../../lib/notes-calendar'
import { goToTarget } from '../../lib/notes-nav'
import { useCommandPaletteStore } from '../../state/command-palette-store'
import { useNotesStore } from '../../state/notes-store'
import { useServicesStore } from '../../state/services-store'
import { useUiStore } from '../../state/ui-store'
import {
  openCalendarView,
  openFileDoc,
  openNoteDoc,
  openTodayView,
  openViewsView
} from '../notes/doc-actions'
import '../../styles/command-palette.css'

const KIND_ICON: Record<CommandItem['kind'], string> = {
  note: 'fa-regular fa-file-lines',
  file: 'fa-regular fa-file',
  service: 'fa-solid fa-server',
  action: 'fa-solid fa-bolt'
}

export function CommandPalette(): React.JSX.Element | null {
  const t = useT()
  const open = useCommandPaletteStore((s) => s.open)
  const closePalette = useCommandPaletteStore((s) => s.closePalette)
  const openPalette = useCommandPaletteStore((s) => s.openPalette)
  const notes = useNotesStore((s) => s.notes)
  const files = useNotesStore((s) => s.files)
  const services = useServicesStore((s) => s.services)

  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [bodyIds, setBodyIds] = useState<ReadonlySet<string>>(new Set())
  const [searching, setSearching] = useState(false)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const lastFocus = useRef<HTMLElement | null>(null)

  const actions = useMemo(
    () => [
      { id: 'today', label: t('notes.command.openToday'), keywords: ['today', '今日'] },
      {
        id: 'calendar',
        label: t('notes.command.openCalendar'),
        keywords: ['calendar', '日历']
      },
      { id: 'table', label: t('notes.command.table'), keywords: ['table', '表格'] },
      {
        id: 'kanban',
        label: t('notes.command.kanban'),
        keywords: ['kanban', 'board', '看板']
      },
      {
        id: 'newDaily',
        label: t('notes.command.newDaily'),
        keywords: ['daily', 'journal', '日记']
      },
      { id: 'newNote', label: t('notes.command.newNote'), keywords: ['new', 'create', '新建'] },
      { id: 'settings', label: t('notes.command.settings'), keywords: ['settings', '设置'] },
      { id: 'help', label: t('notes.command.help'), keywords: ['help', '帮助'] }
    ],
    [t]
  )

  const items = useMemo(
    () => buildCommandItems({ notes, files, services, actions }),
    [notes, files, services, actions]
  )

  const results = useMemo(
    () => searchCommandItems(items, query, { limit: 24, extraNoteIds: bodyIds }),
    [items, query, bodyIds]
  )
  const groups = useMemo(
    () => groupCommandItems(results, { actionsFirst: query.trim() === '' }),
    [results, query]
  )
  const flat = useMemo(() => groups.flatMap((group) => group.items), [groups])
  const indexById = useMemo(
    () => new Map(flat.map((item, index) => [item.id, index])),
    [flat]
  )

  // 打开时重置查询并记住焦点;关闭时把焦点还回去
  useEffect(() => {
    if (!open) return
    lastFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setQuery('')
    setActive(0)
    const raf = requestAnimationFrame(() => inputRef.current?.focus())
    return () => {
      cancelAnimationFrame(raf)
      const target = lastFocus.current
      lastFocus.current = null
      if (target !== null && document.contains(target)) target.focus()
    }
  }, [open])

  // 正文命中:查询至少两个字才发 IPC,180ms 去抖
  useEffect(() => {
    const q = query.trim()
    if (!open || q.length < 2) {
      setBodyIds(new Set())
      setSearching(false)
      return
    }
    let alive = true
    setBodyIds(new Set())
    setSearching(true)
    const timer = setTimeout(() => {
      void dataSource()
        .notes.search(q, 20)
        .then((hits) => {
          if (!alive) return
          setBodyIds(new Set(hits.map((note) => note.id)))
          setSearching(false)
        })
        .catch(() => {
          if (!alive) return
          setBodyIds(new Set())
          setSearching(false)
        })
    }, 180)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [query, open])

  useEffect(() => {
    if (flat.length === 0) {
      if (active !== 0) setActive(0)
      return
    }
    if (active > flat.length - 1) setActive(flat.length - 1)
  }, [flat.length, active])

  useEffect(() => {
    if (!open) return
    const el = listRef.current?.querySelector<HTMLElement>('[data-active="true"]')
    el?.scrollIntoView({ block: 'nearest' })
  }, [active, open, flat.length])

  // 全局快捷键:⌘K 打开,Esc 关闭。模态/抽屉打开时不抢键。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.isComposing || event.repeat) return
      const mod = event.metaKey || event.ctrlKey
      if (mod && !event.altKey && !event.shiftKey && (event.key === 'k' || event.key === 'K')) {
        if (event.defaultPrevented) return
        if (document.querySelector('.modal-mask.open, .edit-drawer-mask.open') !== null) return
        event.preventDefault()
        openPalette()
        return
      }
      if (event.key === 'Escape' && useCommandPaletteStore.getState().open) {
        event.preventDefault()
        event.stopPropagation()
        closePalette()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [openPalette, closePalette])

  const runAction = (id: string): void => {
    const ui = useUiStore.getState()
    closePalette()
    if (id === 'today') {
      ui.switchModule('notes')
      openTodayView()
      return
    }
    if (id === 'calendar') {
      ui.switchModule('notes')
      openCalendarView()
      return
    }
    if (id === 'table' || id === 'kanban') {
      ui.switchModule('notes')
      openViewsView(id)
      return
    }
    if (id === 'newNote') {
      ui.switchModule('notes')
      void useNotesStore.getState().create()
      return
    }
    if (id === 'newDaily') {
      ui.switchModule('notes')
      void openOrCreateDaily(todayDate(new Date()))
        .then((result) => {
          if (result.templateMissing) {
            showToast(t('notes.daily.templateMissing'), '#fbbf24', 'fa-triangle-exclamation')
          }
          openNoteDoc(result.id)
        })
        .catch((err) => showToast(cleanIpcErrorMessage(err), '#f87171', 'fa-circle-exclamation'))
      return
    }
    if (id === 'help') {
      ui.openOverlay('helpModal')
      return
    }
    ui.switchModule('settings')
  }

  const choose = (item: CommandItem): void => {
    if (item.kind === 'action') {
      runAction(item.ref)
      return
    }
    closePalette()
    if (item.kind === 'note') {
      useUiStore.getState().switchModule('notes')
      openNoteDoc(item.ref)
      return
    }
    if (item.kind === 'file') {
      useUiStore.getState().switchModule('notes')
      openFileDoc(item.ref)
      return
    }
    goToTarget({ kind: 'service', cardKey: item.ref })
  }

  const move = (delta: number): void => {
    if (flat.length === 0) return
    setActive((current) => (current + delta + flat.length) % flat.length)
  }

  const onInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      move(1)
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      move(-1)
      return
    }
    if (event.key === 'Home') {
      event.preventDefault()
      setActive(0)
      return
    }
    if (event.key === 'End') {
      event.preventDefault()
      setActive(Math.max(0, flat.length - 1))
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      const item = flat[active]
      if (item !== undefined) choose(item)
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closePalette()
      return
    }
    // 焦点留在输入框,列表用 aria-activedescendant 跟随
    if (event.key === 'Tab') event.preventDefault()
  }

  if (!open) return null

  const groupLabel = (key: CommandGroupKey): string =>
    key === 'notes'
      ? t('notes.command.groupNotes')
      : key === 'resources'
        ? t('notes.command.groupResources')
        : t('notes.command.groupActions')

  return (
    <div
      className="command-mask"
      data-command-palette
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) closePalette()
      }}
    >
      <div
        className="command-panel"
        role="dialog"
        aria-modal="true"
        aria-label={t('notes.command.title')}
      >
        <div className="command-input-wrap">
          <i className="fa-solid fa-magnifying-glass" aria-hidden="true" />
          <input
            ref={inputRef}
            className="command-input"
            data-command-input
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls="command-list"
            aria-autocomplete="list"
            aria-activedescendant={flat[active] === undefined ? undefined : `command-item-${active}`}
            placeholder={t('notes.command.placeholder')}
            spellCheck={false}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              setActive(0)
            }}
            onKeyDown={onInputKeyDown}
          />
          <kbd className="command-kbd">esc</kbd>
        </div>

        {flat.length === 0 ? (
          <div className="command-empty" data-command-empty>
            <i
              className={searching ? 'fa-solid fa-spinner fa-spin' : 'fa-regular fa-face-frown'}
              aria-hidden="true"
            />
            <span>{searching ? t('notes.command.searching') : t('notes.command.noResults')}</span>
          </div>
        ) : (
          <div
            className="command-list"
            id="command-list"
            role="listbox"
            aria-label={t('notes.command.title')}
            ref={listRef}
          >
            {groups.map((group) => (
              <div className="command-group" data-command-group={group.key} key={group.key}>
                <div className="command-group-title">{groupLabel(group.key)}</div>
                {group.items.map((item) => {
                  const index = indexById.get(item.id) ?? 0
                  const selected = index === active
                  return (
                    <button
                      key={item.id}
                      id={`command-item-${index}`}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      className="command-item"
                      data-command-item
                      data-command-kind={item.kind}
                      data-active={selected ? 'true' : undefined}
                      tabIndex={-1}
                      onMouseMove={() => setActive(index)}
                      onClick={() => choose(item)}
                    >
                      <i className={`${KIND_ICON[item.kind]} command-item-icon`} aria-hidden="true" />
                      <span className="command-item-title">{item.title}</span>
                      {item.subtitle !== '' && (
                        <span className="command-item-sub">{item.subtitle}</span>
                      )}
                      {item.running && <span className="command-item-dot" aria-hidden="true" />}
                    </button>
                  )
                })}
              </div>
            ))}
          </div>
        )}

        <div className="command-foot">
          <span>{t('notes.command.hint')}</span>
          {searching && <span data-command-searching>{t('notes.command.searching')}</span>}
        </div>
      </div>
    </div>
  )
}

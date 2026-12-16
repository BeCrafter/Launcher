// 文档属性(frontmatter 顶层标量):头部 chips + 锚定弹层。
//
// 为什么放在头部而不是预览正文里:frontmatter 不属于正文缓冲(编辑器 / 预览只拿
// `bodyText(split)`),但它又确实是这篇文档的一部分。把它做成头部的一排 chips,
// 编辑 / 分栏 / 纯预览 / 实时模式都能看到,点开就能改,也能从这里跳到聚合视图。
//
// 写入纪律由主进程兜底;这里只做**提交前**的校验与交互。

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { MAX_NOTE_PROPERTIES, MAX_NOTE_PROPERTY_KEY, MAX_NOTE_PROPERTY_VALUE } from '@shared/notes'
import { dateOfNoteId } from '@shared/note-date'
import { useFmt, useT } from '../../hooks/useT'
import { showToast } from '../../lib/utils'
import {
  propertySuggestions,
  validateNewProperty,
  validatePropertyValue,
  type PropertyIssue
} from '../../lib/note-properties'
import { useNotesStore } from '../../state/notes-store'
import { useNotesViewsStore } from '../../state/notes-views-store'
import { useUiStore } from '../../state/ui-store'
import { openViewsView } from './doc-actions'
import '../../styles/notes-properties.css'

export interface PropertyAnchor {
  rect: DOMRect
  /** 从哪条 chip 打开的;弹层打开后把焦点放到那一行 */
  focusKey?: string
}

const PANEL_W = 380
const PANEL_MAX_H = 520

// ── 头部属性条 ──

/**
 * 只画 chips(日期 + 每条属性),不画「添加」。
 * 位置由调用方决定:有属性时放进正文上方的 `.notes-props` 独立条,
 * 没有属性时只在工具条行留一个「＋ 属性」入口 —— 不给空笔记白占一行高度。
 */
export function NotePropertyChips(props: {
  properties: Record<string, string>
  date: string
  onOpen: (el: HTMLElement, focusKey?: string) => void
}): React.JSX.Element | null {
  const entries = Object.entries(props.properties)
  if (props.date === '' && entries.length === 0) return null
  return (
    <>
      {props.date !== '' && (
        <button
          type="button"
          className="notes-prop-chip date"
          data-property-date
          title={`date: ${props.date}`}
          onClick={(e) => props.onOpen(e.currentTarget, 'date')}
        >
          <i className="fa-regular fa-calendar" />
          <span className="notes-prop-chip-key">date</span>
          <span className="notes-prop-chip-value">{props.date}</span>
        </button>
      )}
      {entries.map(([key, value]) => (
        <button
          key={key}
          type="button"
          className="notes-prop-chip"
          data-property-chip={key}
          title={`${key}: ${value}`}
          onClick={(e) => props.onOpen(e.currentTarget, key)}
        >
          <span className="notes-prop-chip-key">{key}</span>
          <span className="notes-prop-chip-value">{value}</span>
        </button>
      ))}
    </>
  )
}

/** 「＋ 属性 / ＋ 添加」入口。没有属性时在工具条行,有属性时在属性条末尾。 */
export function NotePropertyAdd(props: {
  label: string
  onOpen: (el: HTMLElement) => void
}): React.JSX.Element {
  return (
    <button
      type="button"
      className="notes-add-ref notes-prop-open"
      data-properties-open
      onClick={(e) => props.onOpen(e.currentTarget)}
    >
      <i className="fa-solid fa-plus" />
      <span>{props.label}</span>
    </button>
  )
}

// ── 弹层 ──

function issueText(
  issue: PropertyIssue,
  t: (key: string) => string,
  fmt: (tpl: string, vars: Record<string, string | number>) => string,
  key = ''
): string {
  switch (issue) {
    case 'keyEmpty':
      return t('notes.prop.err.keyEmpty')
    case 'keyShape':
      return t('notes.prop.err.keyShape')
    case 'keyTooLong':
      return fmt(t('notes.prop.err.keyTooLong'), { KEY: MAX_NOTE_PROPERTY_KEY })
    case 'keySystem':
      return fmt(t('notes.prop.err.keySystem'), { KEY: key })
    case 'keyDuplicate':
      return t('notes.prop.err.keyDuplicate')
    case 'tooMany':
      return fmt(t('notes.prop.err.tooMany'), { COUNT: MAX_NOTE_PROPERTIES })
    case 'valueEmpty':
      return t('notes.prop.err.valueEmpty')
    case 'valueTooLong':
      return fmt(t('notes.prop.err.valueTooLong'), { VALUE: MAX_NOTE_PROPERTY_VALUE })
    case 'dateInvalid':
      return t('notes.prop.err.dateInvalid')
  }
}

export function NotePropertiesPopover(props: {
  anchor: PropertyAnchor | null
  onClose: () => void
}): React.JSX.Element | null {
  const t = useT()
  const fmt = useFmt()
  const anchor = props.anchor
  const draft = useNotesStore((s) => s.draft)
  const notes = useNotesStore((s) => s.notes)
  const setProperty = useNotesStore((s) => s.setProperty)
  const deleteProperty = useNotesStore((s) => s.deleteProperty)
  const setDate = useNotesStore((s) => s.setDate)
  const flush = useNotesStore((s) => s.flush)
  const close = props.onClose
  const open = anchor !== null && draft !== null
  const locked = draft !== null && (draft.opaque || draft.unclosed)

  const ref = useRef<HTMLDivElement>(null)
  const addKeyRef = useRef<HTMLInputElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number; maxHeight: number } | null>(null)
  const [keyInput, setKeyInput] = useState('')
  const [valueInput, setValueInput] = useState('')
  const [addError, setAddError] = useState<string | null>(null)

  // 每次打开 / 换锚点:清空新增表单,把焦点放到被点的那一行或新增键输入框
  useEffect(() => {
    if (!open) return
    setKeyInput('')
    setValueInput('')
    setAddError(null)
    const raf = requestAnimationFrame(() => {
      const focusKey = anchor?.focusKey
      if (focusKey === 'date') {
        ref.current?.querySelector<HTMLElement>('[data-property-date-input]')?.focus()
        return
      }
      if (focusKey !== undefined) {
        ref.current
          ?.querySelector<HTMLElement>(`[data-property-row="${CSS.escape(focusKey)}"] input`)
          ?.focus()
        return
      }
      addKeyRef.current?.focus()
    })
    return () => cancelAnimationFrame(raf)
  }, [open, anchor])

  // 定位于锚点下方;放不下就翻到上方。高度用估算值,内容再多交给 max-height 滚动。
  useLayoutEffect(() => {
    if (anchor === null) {
      setPos(null)
      return
    }
    const h = Math.min(PANEL_MAX_H, 440)
    const below = anchor.rect.bottom + 6
    const top =
      below + h <= window.innerHeight - 8
        ? below
        : Math.max(8, anchor.rect.top - h - 6)
    const left = Math.max(8, Math.min(anchor.rect.left, window.innerWidth - PANEL_W - 8))
    setPos({ left, top, maxHeight: Math.max(160, Math.min(PANEL_MAX_H, window.innerHeight - top - 8)) })
  }, [anchor])

  // 点外面 / Esc 关闭。属性条上的按钮不算外面 —— 它们自己的 click 会重新锚定。
  useEffect(() => {
    if (!open) return
    const onPointer = (event: PointerEvent): void => {
      const target = event.target
      if (target instanceof Node && ref.current?.contains(target) === true) return
      if (
        target instanceof Element &&
        target.closest('[data-properties-open], [data-property-chip], [data-property-date]') !== null
      ) {
        return
      }
      close()
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') close()
    }
    window.addEventListener('pointerdown', onPointer)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('pointerdown', onPointer)
      window.removeEventListener('keydown', onKey)
    }
  }, [open, close])

  const suggestions = useMemo(
    () =>
      draft === null
        ? { keys: [] as string[], values: [] as string[], starter: false }
        : propertySuggestions(notes, draft.properties, keyInput.trim()),
    [draft, notes, keyInput]
  )

  if (anchor === null || draft === null) return null

  const style: CSSProperties = pos ?? {
    left: Math.max(8, Math.min(anchor.rect.left, window.innerWidth - PANEL_W - 8)),
    top: anchor.rect.bottom + 6,
    width: PANEL_W,
    maxHeight: PANEL_MAX_H
  }

  const commit = (name: string, raw: string): void => {
    setProperty(name, raw)
  }

  const add = (): void => {
    const key = keyInput.trim()
    const value = valueInput.trim()
    const check = validateNewProperty(key, value, draft.properties)
    if (!check.ok) {
      setAddError(issueText(check.issue, t, fmt, key))
      return
    }
    setProperty(key, value)
    setKeyInput('')
    setValueInput('')
    setAddError(null)
    addKeyRef.current?.focus()
  }

  const filterBy = (key: string): void => {
    void (async () => {
      // 先落盘:表格的 facets 来自笔记列表,刚输入的值必须先回到列表里。
      // 值也必须在 flush 之后重读 —— 行输入框的 blur 提交可能正巧发生在点击之前,
      // 这次 render 闭包里的 draft 还是旧值。
      await flush()
      const s = useNotesStore.getState()
      if (s.conflict !== null || s.dirty) {
        showToast(t('notes.prop.err.filterBlocked'), '#fbbf24', 'fa-triangle-exclamation')
        return
      }
      const value = (s.draft?.properties[key] ?? '').trim()
      if (value === '') {
        showToast(t('notes.prop.err.filterEmpty'), '#fbbf24', 'fa-triangle-exclamation')
        return
      }
      close()
      useNotesViewsStore.getState().clearFilters()
      useNotesViewsStore.getState().setFilters({ propKey: key, propValue: value })
      openViewsView('table')
    })()
  }

  const fileDate = dateOfNoteId(draft.id)
  const entries = Object.entries(draft.properties)

  return (
    <div
      ref={ref}
      className="notes-properties-popover"
      data-properties-popover
      style={style}
      role="dialog"
      aria-label={t('notes.prop.title')}
    >
      <div className="notes-properties-head">
        <span className="notes-properties-title">
          <i className="fa-solid fa-table-list" />
          {t('notes.prop.title')}
        </span>
        <button
          type="button"
          className="notes-properties-close"
          onClick={close}
          aria-label={t('notes.prop.close')}
        >
          <i className="fa-solid fa-xmark" />
        </button>
      </div>

      <div className="notes-properties-body">
        {entries.length === 0 && draft.date === '' && (
          <p className="notes-properties-empty">{t('notes.prop.empty')}</p>
        )}

        {entries.map(([key, value]) => (
          <PropertyRow
            key={key}
            name={key}
            value={value}
            disabled={locked}
            onCommit={commit}
            onDelete={() => deleteProperty(key)}
            onFilter={() => filterBy(key)}
            t={t}
            fmt={fmt}
          />
        ))}

        <div className="notes-property-row date" data-property-row="date">
          <span className="notes-property-key">{t('notes.prop.dateLabel')}</span>
          <input
            type="date"
            className="notes-property-date"
            data-property-date-input
            value={draft.date}
            disabled={locked}
            onChange={(e) => setDate(e.target.value)}
          />
          {draft.date !== '' && (
            <button
              type="button"
              className="notes-property-act"
              title={t('notes.prop.delete')}
              aria-label={t('notes.prop.delete')}
              onClick={() => setDate('')}
            >
              <i className="fa-solid fa-xmark" />
            </button>
          )}
          <p className="notes-property-hint">
            {fileDate !== null
              ? fmt(t('notes.prop.filenamePriority'), { DATE: fileDate })
              : t('notes.prop.dateHint')}
          </p>
        </div>

        <div className="notes-properties-add">
          <div className="notes-properties-add-fields">
            <input
              ref={addKeyRef}
              className="notes-property-key-input"
              data-property-key
              value={keyInput}
              placeholder={t('notes.prop.keyPlaceholder')}
              disabled={locked}
              spellCheck={false}
              onChange={(e) => {
                setKeyInput(e.target.value)
                setAddError(null)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') add()
              }}
            />
            <input
              className="notes-property-value-input"
              data-property-value
              value={valueInput}
              placeholder={t('notes.prop.valuePlaceholder')}
              disabled={locked}
              onChange={(e) => {
                setValueInput(e.target.value)
                setAddError(null)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') add()
              }}
            />
            <button type="button" className="d-btn" data-property-add onClick={add} disabled={locked}>
              {t('notes.prop.addButton')}
            </button>
          </div>
          {addError !== null && (
            <p className="notes-property-error" data-property-error role="alert">
              {addError}
            </p>
          )}
          {suggestions.keys.length > 0 && (
            <div className="notes-property-suggest">
              <span className="notes-property-suggest-label">{t('notes.prop.suggestKeys')}</span>
              {suggestions.keys.slice(0, 8).map((k) => (
                <button
                  key={k}
                  type="button"
                  className="notes-property-suggest-chip"
                  data-suggest-key={k}
                  onClick={() => {
                    setKeyInput(k)
                    setValueInput('')
                    setAddError(null)
                  }}
                >
                  {k}
                </button>
              ))}
            </div>
          )}
          {keyInput.trim() !== '' && suggestions.values.length > 0 && (
            <div className="notes-property-suggest">
              <span className="notes-property-suggest-label">
                {suggestions.starter ? t('notes.prop.starter') : t('notes.prop.suggestValues')}
              </span>
              {suggestions.values.slice(0, 10).map((v) => (
                <button
                  key={v}
                  type="button"
                  className="notes-property-suggest-chip"
                  data-suggest-value={v}
                  onClick={() => setValueInput(v)}
                >
                  {v}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="notes-properties-help">
          <p>{t('notes.prop.helpLine')}</p>
          <p>
            {fmt(t('notes.prop.limit'), {
              COUNT: MAX_NOTE_PROPERTIES,
              KEY: MAX_NOTE_PROPERTY_KEY,
              VALUE: MAX_NOTE_PROPERTY_VALUE
            })}
          </p>
          <button
            type="button"
            className="notes-properties-help-link"
            data-properties-help
            onClick={() => useUiStore.getState().openOverlay('helpModal')}
          >
            <i className="fa-regular fa-circle-question" />
            {t('notes.prop.help')}
          </button>
        </div>
      </div>
    </div>
  )
}

function PropertyRow(props: {
  name: string
  value: string
  disabled: boolean
  onCommit: (name: string, value: string) => void
  onDelete: () => void
  onFilter: () => void
  t: (key: string) => string
  fmt: (tpl: string, vars: Record<string, string | number>) => string
}): React.JSX.Element {
  const [text, setText] = useState(props.value)
  const [error, setError] = useState<string | null>(null)
  const { name, value, t, fmt } = props

  useEffect(() => {
    setText(value)
    setError(null)
  }, [value])

  const commit = (): void => {
    const v = text.trim()
    const check = validatePropertyValue(v)
    if (!check.ok) {
      setError(issueText(check.issue, t, fmt))
      // 清空后离开输入框:回退到已保存的值,别留一个「看起来空、实际没改」的输入
      if (check.issue === 'valueEmpty') setText(value)
      return
    }
    setError(null)
    if (v !== value) props.onCommit(name, v)
  }

  return (
    <div className="notes-property-row" data-property-row={name}>
      <span className="notes-property-key">{name}</span>
      <input
        className="notes-property-value-input"
        value={text}
        disabled={props.disabled}
        spellCheck={false}
        onChange={(e) => {
          setText(e.target.value)
          setError(null)
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit()
        }}
      />
      <button
        type="button"
        className="notes-property-act"
        data-property-filter
        title={t('notes.prop.filter')}
        aria-label={t('notes.prop.filter')}
        onClick={props.onFilter}
      >
        <i className="fa-solid fa-filter" />
      </button>
      <button
        type="button"
        className="notes-property-act danger"
        data-property-delete
        title={t('notes.prop.delete')}
        aria-label={t('notes.prop.delete')}
        onClick={props.onDelete}
      >
        <i className="fa-solid fa-xmark" />
      </button>
      {error !== null && (
        <p className="notes-property-error" data-property-error role="alert">
          {error}
        </p>
      )}
    </div>
  )
}

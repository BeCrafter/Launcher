// 选择日记模板:从现有笔记里挑一篇当骨架。
// 第一行固定「不使用模板」—— 空串是设置层的合法值,没有这一行用户就回不到「空白日记」。
import { useEffect, useMemo, useRef, useState } from 'react'
import type { NoteMeta } from '@shared/notes'
import { Modal } from '../../components/Modal'
import { useT } from '../../hooks/useT'

/** 一次最多列这么多行;搜索框负责缩小范围,不用把整库都渲染出来 */
const ROW_MAX = 100

interface Row {
  id: string
  title: string
}

export function DailyTemplatePicker({
  open,
  current,
  onPick,
  onClose
}: {
  open: boolean
  /** 当前模板 id;空串 = 不使用模板 */
  current: string
  onPick: (id: string) => void
  onClose: () => void
}): React.JSX.Element | null {
  const t = useT()
  const [notes, setNotes] = useState<NoteMeta[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)

  // 每次打开回到顶部并聚焦搜索框;列表只拉一次,失败时给错误文案而不是空列表
  useEffect(() => {
    if (!open) return
    setQuery('')
    setActive(0)
    requestAnimationFrame(() => inputRef.current?.focus())
    if (notes !== null || failed) return
    let cancelled = false
    void window.launcher.notes
      .list()
      .then((payload) => {
        if (!cancelled) setNotes(payload.notes)
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [open, notes, failed])

  const rows = useMemo<Row[]>(() => {
    const q = query.trim().toLowerCase()
    const matched = (notes ?? [])
      .filter(
        (n) =>
          q === '' || n.title.toLowerCase().includes(q) || n.id.toLowerCase().includes(q)
      )
      .map((n) => ({ id: n.id, title: n.title === '' ? n.id : n.title }))
      .sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'))
      .slice(0, ROW_MAX)
    return [{ id: '', title: t('settings.notes.daily.none') }, ...matched]
  }, [notes, query, t])

  useEffect(() => setActive(0), [query])

  // 键盘移动时把当前行滚进可视区
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-row-index="${active}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  }, [active])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null

  const pick = (index: number): void => {
    const row = rows[index]
    if (row === undefined) return
    onPick(row.id)
    onClose()
  }

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActive((i) => Math.min(rows.length - 1, i + 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((i) => Math.max(0, i - 1))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      pick(active)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      onClose()
    }
  }

  const empty = notes !== null && query.trim() !== '' && rows.length === 1

  return (
    <Modal id="dailyTemplatePicker" open={open} onClose={onClose}>
      <div className="modal-box daily-tpl-box">
        <div className="modal-hdr">
          <span className="modal-title">
            <i className="fa-solid fa-file-lines" style={{ color: 'var(--accent2)', marginRight: 7 }} />
            <span>{t('settings.notes.daily.pickerTitle')}</span>
          </span>
          <button className="modal-close" onClick={onClose} aria-label={t('common.close')}>
            <i className="fa-solid fa-xmark" />
          </button>
        </div>
        <div className="modal-body">
          <input
            ref={inputRef}
            className="f-input daily-tpl-search"
            type="text"
            value={query}
            placeholder={t('settings.notes.daily.pickerSearch')}
            aria-label={t('settings.notes.daily.pickerSearch')}
            spellCheck={false}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
          />
          {failed ? (
            <div className="daily-tpl-empty" data-daily-tpl-state="error">
              {t('settings.notes.daily.pickerError')}
            </div>
          ) : notes === null ? (
            <div className="daily-tpl-empty" data-daily-tpl-state="loading">
              {t('settings.notes.daily.pickerLoading')}
            </div>
          ) : empty ? (
            <div className="daily-tpl-empty" data-daily-tpl-state="empty">
              {t('settings.notes.daily.pickerEmpty')}
            </div>
          ) : (
            <div className="daily-tpl-list" ref={listRef} role="listbox" aria-label={t('settings.notes.daily.pickerTitle')}>
              {rows.map((row, i) => (
                <button
                  key={row.id === '' ? '\u0000none' : row.id}
                  type="button"
                  role="option"
                  aria-selected={row.id === current}
                  data-template-id={row.id}
                  data-row-index={i}
                  data-active={i === active ? '' : undefined}
                  className={
                    'daily-tpl-row' +
                    (i === active ? ' active' : '') +
                    (row.id === current ? ' current' : '') +
                    (row.id === '' ? ' none' : '')
                  }
                  onMouseEnter={() => setActive(i)}
                  onClick={() => pick(i)}
                >
                  <span className="daily-tpl-title">{row.title}</span>
                  <span className="daily-tpl-id">{row.id === '' ? '' : row.id}</span>
                  {row.id === current && <i className="fa-solid fa-check daily-tpl-check" />}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </Modal>
  )
}

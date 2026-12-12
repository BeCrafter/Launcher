// 关联选择器:从当前**真实的**三个域里挑对象挂到笔记上。
//
// 挂到根级(App.tsx)—— rail 与编辑区都是 overflow:auto,挂里面会被裁掉。
// 数据取自各域已加载的 store,不额外发 IPC:用户要挂的必然是刚刚在界面上看到的那一个。
//
// 不另列「已关联」。已经挂上的就在这份列表里勾着:勾上即关联,取消即移除。
// 元数据行不再一条条铺芯片,只留一枚按钮打开这里。

import { useEffect, useMemo, useState } from 'react'
import type { NoteRef } from '@shared/notes'
import { Modal } from '../../components/Modal'
import { EmptyState } from '../../components/ui/EmptyState'
import { useT } from '../../hooks/useT'
import {
  EMPTY_OVERRIDES,
  refForAgent,
  refForCron,
  refForService,
  refKey,
  refTypeIcon,
  refTypeLabel,
  resolveRef,
  uniqueByRefKey,
  useRefContext,
  type RefResolution
} from '../../lib/note-refs'
import { serviceIdentityKey } from '@shared/service-identity'
import { useAgentsStore } from '../../state/agents-store'
import { useCronStore } from '../../state/cron-store'
import { useNoteRefPickerStore } from '../../state/note-ref-picker-store'
import { useNotesStore } from '../../state/notes-store'
import { useServicesStore } from '../../state/services-store'
import { useSettingsStore } from '../../state/settings-store'
import { showToast } from '../../lib/utils'

const EMPTY_REFS: NoteRef[] = []

const PANEL_W = 460
const PANEL_H = 520

interface Row {
  ref: NoteRef
  /** 第二行:作用域 / 表达式 / host:port —— 帮用户区分同名项 */
  sub: string
  icon: string
}

interface LinkMatch {
  ref: NoteRef
  changed: Extract<RefResolution, { state: 'changed' }> | null
}

export function NoteRefPicker(): React.JSX.Element {
  const t = useT()
  const open = useNoteRefPickerStore((s) => s.open)
  const x = useNoteRefPickerStore((s) => s.x)
  const y = useNoteRefPickerStore((s) => s.y)
  const readonly = useNoteRefPickerStore((s) => s.readonly)
  const close = useNoteRefPickerStore((s) => s.close)

  const agents = useAgentsStore((s) => s.agents)
  const crons = useCronStore((s) => s.crons)
  const services = useServicesStore((s) => s.services)
  const overrides = useSettingsStore((s) => s.settings?.serviceOverrides ?? EMPTY_OVERRIDES)
  const addRef = useNotesStore((s) => s.addRef)
  const removeRef = useNotesStore((s) => s.removeRef)
  // ⚠ 空数组兜底必须是同一个引用:内联 `?? []` 会让选择器每次返回新数组 → 无限重渲染
  const existing = useNotesStore((s) => s.draft?.refs ?? EMPTY_REFS)
  const ctx = useRefContext()

  const [q, setQ] = useState('')

  useEffect(() => {
    if (open) setQ('')
  }, [open])

  const groups = useMemo(() => {
    const s = q.trim().toLowerCase()
    const hit = (...fields: string[]): boolean =>
      s === '' || fields.some((f) => f.toLowerCase().includes(s))

    const agentRows: Row[] = agents
      .filter((a) => hit(a.label, a.fileName ?? '', a.program))
      .map((a) => ({ ref: refForAgent(a), sub: a.scope, icon: 'fa-solid fa-rocket' }))

    const cronRows: Row[] = crons
      .filter((j) => hit(j.desc, j.cmd, j.expr))
      .map((j) => ({ ref: refForCron(j), sub: `${j.expr} · ${j.cmd}`, icon: 'fa-regular fa-clock' }))

    const svcRows: Row[] = services
      .filter((sv) => hit(sv.name, sv.cmd, sv.command, String(sv.port)))
      .map((sv) => ({
        ref: refForService(sv, overrides[serviceIdentityKey(sv)]),
        sub: `${sv.addr === '*' || sv.addr === '' ? '127.0.0.1' : sv.addr}:${sv.port}`,
        icon: 'fa-solid fa-network-wired'
      }))

    // 服务身份键不含 addr:同一进程同时监听 IPv4 / IPv6 时会有两条记录 →
    // 不去重就会出现两个相同 React key(React 会直接报警,行也会重复)。
    const uniqueRows = (rows: Row[]): Row[] => uniqueByRefKey(rows, (row) => refKey(row.ref))

    return [
      { key: 'agent', title: t('notes.ref.picker.groupAgent'), rows: uniqueRows(agentRows) },
      { key: 'cron', title: t('notes.ref.picker.groupCron'), rows: uniqueRows(cronRows) },
      { key: 'service', title: t('notes.ref.picker.groupService'), rows: uniqueRows(svcRows) }
    ].filter((g) => g.rows.length > 0)
  }, [agents, crons, services, overrides, q, t])

  const linked = uniqueByRefKey(existing, refKey)
  const qNorm = q.trim().toLowerCase()
  const queryHit = (label: string): boolean => qNorm === '' || label.toLowerCase().includes(qNorm)

  function matchFor(row: Row): LinkMatch | null {
    const id = refKey(row.ref)
    for (const r of linked) {
      if (refKey(r) !== id) continue
      const res = resolveRef(r, ctx)
      if (res.state === 'stale') return null
      return { ref: r, changed: res.state === 'changed' ? res : null }
    }
    for (const r of linked) {
      const res = resolveRef(r, ctx)
      if (res.state !== 'changed') continue
      const hit =
        (res.target.kind === 'agent' && row.ref.type === 'agent' && res.target.id === row.ref.key) ||
        (res.target.kind === 'cron' && row.ref.type === 'cron' && res.target.id === row.ref.key)
      if (hit) return { ref: r, changed: res }
    }
    return null
  }

  const shown = (['agent', 'cron', 'service'] as const).flatMap((key) => {
    const live = groups.find((g) => g.key === key)
    const stale = linked.filter(
      (r) => r.type === key && resolveRef(r, ctx).state === 'stale' && queryHit(r.label)
    )
    const rows = live?.rows ?? []
    if (rows.length === 0 && stale.length === 0) return []
    const title =
      live?.title ??
      (key === 'agent'
        ? t('notes.ref.picker.groupAgent')
        : key === 'cron'
          ? t('notes.ref.picker.groupCron')
          : t('notes.ref.picker.groupService'))
    return [{ key, title, rows, stale }]
  })
  const otherStale = linked.filter(
    (r) => r.type !== 'agent' && r.type !== 'cron' && r.type !== 'service' && resolveRef(r, ctx).state === 'stale' && queryHit(r.label)
  )
  const total = shown.reduce((n, g) => n + g.rows.length + g.stale.length, 0) + otherStale.length

  const left = Math.min(x, window.innerWidth - PANEL_W - 12)
  const top = Math.min(y, window.innerHeight - PANEL_H - 12)

  function toggleRow(row: Row, match: LinkMatch | null, checked: boolean): void {
    if (readonly) return
    if (checked) {
      if (match) return
      addRef(row.ref)
      showToast(t('toast.noteRefAdded'), '#4ade80', 'fa-link')
      return
    }
    if (match) removeRef(match.ref)
  }

  function updateLink(old: NoteRef, res: Extract<RefResolution, { state: 'changed' }>): void {
    const next: NoteRef =
      res.target.kind === 'agent'
        ? { type: 'agent', key: res.target.id, label: res.label, detail: old.detail }
        : res.target.kind === 'cron'
          ? { type: 'cron', key: res.target.id, label: res.label, detail: old.detail }
          : { type: 'service', key: old.key, label: res.label, detail: old.detail }
    removeRef(old)
    addRef(next)
    showToast(t('toast.noteRefUpdated'), '#4ade80', 'fa-link')
  }

  function rowTitle(row: Row, match: LinkMatch | null): string {
    if (match?.changed) return t('notes.ref.changed.title')
    return `${refTypeLabel(row.ref.type, t)} · ${row.ref.label}`
  }

  return (
    <Modal id="noteRefPicker" open={open} onClose={close}>
      <div className="note-ref-picker" style={{ left, top, width: PANEL_W, maxHeight: PANEL_H }}>
        <div className="note-ref-picker-hd">
          <i className="fa-solid fa-link" />
          <span>{t('notes.ref.picker.title')}</span>
          <button type="button" className="modal-close" onClick={close} title={t('common.close')}>
            <i className="fa-solid fa-xmark" />
          </button>
        </div>
        <div className="note-ref-picker-search">
          <i className="fa-solid fa-magnifying-glass" />
          <input
            autoFocus={!readonly}
            value={q}
            placeholder={t('notes.ref.picker.search')}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <div className="note-ref-picker-body">
          {total === 0 && <EmptyState icon="fa-regular fa-face-meh" text={t('notes.ref.picker.empty')} />}
          {shown.map((g) => (
            <div key={g.key} className="note-ref-picker-group">
              <div className="note-ref-picker-group-title">{g.title}</div>
              {g.stale.map((r) => (
                <div key={refKey(r)} className="note-ref-picker-row is-stale">
                  <label className="note-ref-picker-check" title={t('notes.ref.stale.title')}>
                    <input
                      type="checkbox"
                      disabled={readonly}
                      checked
                      onChange={(e) => {
                        if (!readonly && !e.target.checked) removeRef(r)
                      }}
                    />
                    <i className={refTypeIcon(r.type)} />
                    <span className="note-ref-picker-label">{r.label}</span>
                    <span className="note-ref-picker-sub">{t('notes.ref.stale')}</span>
                  </label>
                </div>
              ))}
              {g.rows.map((row) => {
                const match = matchFor(row)
                const id = refKey(row.ref)
                return (
                  <div key={id} className={'note-ref-picker-row' + (match?.changed ? ' is-changed' : '')}>
                    <label className="note-ref-picker-check" title={rowTitle(row, match)}>
                      <input
                        type="checkbox"
                        disabled={readonly}
                        checked={match !== null}
                        onChange={(e) => toggleRow(row, match, e.target.checked)}
                      />
                      <i className={row.icon} />
                      <span className="note-ref-picker-label">{row.ref.label}</span>
                      <span className="note-ref-picker-sub">{row.sub}</span>
                    </label>
                    {match?.changed && !readonly && (
                      <button
                        type="button"
                        className="note-ref-picker-act"
                        title={t('notes.ref.update')}
                        onClick={() => {
                          if (match?.changed) updateLink(match.ref, match.changed)
                        }}
                      >
                        <i className="fa-solid fa-rotate" />
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          ))}
          {otherStale.length > 0 && (
            <div className="note-ref-picker-group">
              <div className="note-ref-picker-group-title">{t('notes.ref.type.unknown')}</div>
              {otherStale.map((r) => (
                <div key={refKey(r)} className="note-ref-picker-row is-stale">
                  <label className="note-ref-picker-check" title={t('notes.ref.stale.title')}>
                    <input
                      type="checkbox"
                      disabled={readonly}
                      checked
                      onChange={(e) => {
                        if (!readonly && !e.target.checked) removeRef(r)
                      }}
                    />
                    <i className="fa-regular fa-circle-question" />
                    <span className="note-ref-picker-label">{r.label}</span>
                    <span className="note-ref-picker-sub">{t('notes.ref.stale')}</span>
                  </label>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </Modal>
  )
}

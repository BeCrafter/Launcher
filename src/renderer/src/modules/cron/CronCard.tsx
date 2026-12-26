// Cron 卡片(demo renderCron 卡片 markup + row-expand hover 详情 + cron-edit-expand 内联编辑)
// #cronGrid > .cron-cell > (.cron-col-card + .row-expand + .cron-edit-expand) 嵌套为 CSS hover 契约,逐字保留
import { useMemo, useState } from 'react'
import { useT } from '../../hooks/useT'
import { useUnsavedEditor } from '../../hooks/useUnsavedEditor'
import { StatusDot } from '../../components/ui/StatusDot'
import { TagChip } from '../../components/ui/TagChip'
import { ActBtn } from '../../components/ui/ActBtn'
import { refForCron } from '../../lib/note-refs'
import { openNotesFor } from '../../lib/notes-nav'
import { Toggle } from '../../components/ui/Toggle'
import { parseCronExpr, formatNextRun, cronErrorToast } from '../../lib/cron'
import { CRON_PRESETS } from '../../lib/cron-presets'
import { copyText, showToast } from '../../lib/utils'
import { fmt } from '../../i18n'
import { useCronStore } from '../../state/cron-store'
import { useSettingsStore } from '../../state/settings-store'
import { useUiStore } from '../../state/ui-store'
import { cronLogDrawer } from './CronLogDrawer'
import { ELEVATION, confirmDangerous } from '../../lib/elevation'
import type { CronJob } from '@shared/models'

const FIELDS = ['Min', 'Hour', 'Dom', 'Mon', 'Dow'] as const

export function CronCard({ job }: { job: CronJob }): React.JSX.Element {
  const t = useT()
  const lang = useSettingsStore((s) => s.settings?.language ?? 'zh-CN')
  const retainDays = useSettingsStore((s) => s.settings?.cronLogRetainDays ?? 3)
  const editingId = useCronStore((s) => s.editingId)
  const setEditingId = useCronStore((s) => s.setEditingId)
  const setEnabled = useCronStore((s) => s.setEnabled)
  const repairEscaping = useCronStore((s) => s.repairEscaping)
  const migrateLog = useCronStore((s) => s.migrateLog)
  const setLog = useCronStore((s) => s.setLog)
  const save = useCronStore((s) => s.save)
  const remove = useCronStore((s) => s.remove)
  const cronDesc = useMemo(() => parseCronExpr(job.expr, lang, t), [job.expr, lang, t])
  const nextDesc = useMemo(() => formatNextRun(job.expr, t), [job.expr, t])

  // 内联编辑字段(demo 由 DOM 输入框直接承载;React 收敛为本地 state)
  const [fields, setFields] = useState(job.expr.split(' '))
  const [cmd, setCmd] = useState(job.cmd)
  const [desc, setDesc] = useState(job.desc)
  const [presetActive, setPresetActive] = useState<string | null>(null)
  const isEditing = editingId === job.id

  const openEdit = (): void => {
    setFields(job.expr.split(' '))
    setCmd(job.cmd)
    setDesc(job.desc)
    setPresetActive(null)
    setEditingId(isEditing ? null : job.id)
    // demo toggleCronEdit:滚动让面板进入可视区
    setTimeout(() => {
      const el = document.getElementById('cronEdit_' + job.id)
      const scrollBox = el?.closest('.list-container') as HTMLElement | null
      const card = el?.closest('.cron-col-card')
      if (el && scrollBox && card) {
        scrollBox.scrollTop += card.getBoundingClientRect().top - scrollBox.getBoundingClientRect().top - 12
      }
    }, 100)
  }

  const applyPreset = (expr: string): void => {
    setFields(expr.split(' '))
    setPresetActive(expr)
  }

  const liveExpr = fields.map((f) => f || '*').join(' ')
  const liveDesc = parseCronExpr(liveExpr, lang, t)

  // 升级自动重启会退出应用;内联编辑器只在展开时才算未保存,收起/保存后自动注销。
  useUnsavedEditor(
    `cron:${job.id}`,
    isEditing && (liveExpr !== job.expr || cmd !== job.cmd || desc !== job.desc)
  )

  const onSave = async (): Promise<void> => {
    try {
      if (job.system) {
        // 应用侧说明窗(密码在系统原生框输入,macOS 授权缓存由系统控制)
        const ok = await ELEVATION.request({
          detail: t('elev.cron.detail'),
          command: t('elev.cron.cmdEdit')
        })
        if (!ok) return
      }
      await save(job, { expr: liveExpr, cmd, desc })
    } catch (err) {
      cronErrorToast(err, t)
    }
  }

  const onDelete = async (): Promise<void> => {
    try {
      if (job.system) {
        const confirmed = await confirmDangerous.request(t('elev.cron.detail') + '（/etc/crontab）')
        if (!confirmed) return
        const ok = await ELEVATION.request({
          detail: t('elev.cron.detail'),
          command: t('elev.cron.cmdDelete')
        })
        if (!ok) return
      }
      await remove(job)
    } catch (err) {
      cronErrorToast(err, t)
    }
  }

  const copyPath = async (): Promise<void> => {
    if (!job.logPath) return
    await copyText(job.logPath)
    showToast(t('toast.pathCopied'), '#22d3ee', 'fa-copy')
  }

  const viewLog = (): void => {
    useUiStore.getState().openOverlay('cronLogDrawer')
    cronLogDrawer.emit(job.id)
  }

  return (
    <div className="cron-cell">
      <div className="cron-col-card">
        <div className="cron-r1">
          <StatusDot status={job.enabled ? 'running' : 'stopped'} />
          <span className="cron-cmd" title={job.cmd}>
            {job.cmd}
          </span>
          {job.percentUnescaped && (
            <button
              className="d-btn"
              type="button"
              style={{ padding: '2px 7px', fontSize: 10, flexShrink: 0, color: 'var(--yellow-ink)', borderColor: 'rgba(250,204,21,.45)' }}
              title={t('cron.percentWarn.title')}
              onClick={(e) => {
                e.stopPropagation()
                void repairEscaping(job).catch((err) => cronErrorToast(err, t))
              }}
            >
              <i className="fa-solid fa-triangle-exclamation" style={{ fontSize: 9 }} /> {t('cron.percentWarn')}
            </button>
          )}
          {/* 旧式日志(迁移前的整份单文件):每次执行追加、mtime 永远新鲜 → 永远不会被保留期清理。
              未启用时不提示(文件不增长,且启用本身就会重写该行)。 */}
          {job.log && !job.logTemplate && job.enabled && (
            <button
              className="d-btn"
              type="button"
              style={{ padding: '2px 7px', fontSize: 10, flexShrink: 0, color: 'var(--yellow-ink)', borderColor: 'rgba(250,204,21,.45)' }}
              title={t('cron.log.notSegmented.title')}
              onClick={(e) => {
                e.stopPropagation()
                void migrateLog(job).catch((err) => cronErrorToast(err, t))
              }}
            >
              <i className="fa-solid fa-layer-group" style={{ fontSize: 9 }} /> {t('cron.log.notSegmented')}
            </button>
          )}
          <label className="toggle" title={job.enabled ? t('cron.disable') : t('cron.enable')}>
            <input
              type="checkbox"
              checked={job.enabled}
              onChange={(e) => void setEnabled(job, e.target.checked).catch((err) => cronErrorToast(err, t))}
            />
            <div className="toggle-track" />
            <div className="toggle-thumb" />
          </label>
        </div>
        <div className="cron-desc">{job.desc || cronDesc}</div>
        <div className="cron-repeat">
          <span className="cron-repeat-text">{cronDesc}</span>
          <span className="cron-repeat-tags">
            <TagChip text={job.user} cls="blue" />
            <TagChip text={job.system ? t('cron.tag.systemEtc') : t('cron.tag.user')} cls={job.system ? 'red' : 'blue'} />
          </span>
        </div>
        <div id={`cronNext_${job.id}`} style={{ fontSize: 10.5, color: 'var(--dim)', display: 'flex', alignItems: 'center', gap: 5, marginTop: 3 }}>
          <i className="fa-regular fa-hourglass-half" style={{ fontSize: 10 }} />
          <span>{t('cron.next.label')}</span>
          <span style={{ color: 'var(--muted)' }}>{nextDesc}</span>
        </div>
        <div className="cron-r4">
          <span className="cron-expr" title={job.expr}>
            {job.expr}
          </span>
          <div className="row-actions" onClick={(e) => e.stopPropagation()}>
            <ActBtn icon={isEditing ? 'fa-solid fa-xmark' : 'fa-solid fa-pen'} opts={{ cls: 'accent', title: t('cron.edit'), onPress: openEdit }} />
            {/* 反向入口:从这个定时任务找到与它相关的笔记 */}
            <ActBtn
              icon="fa-regular fa-note-sticky"
              opts={{
                title: t('notes.ref.related'),
                onPress: () => openNotesFor(refForCron(job))
              }}
            />
            <ActBtn icon="fa-solid fa-trash-can" opts={{ cls: 'red', title: t('cron.delete'), onPress: () => void onDelete() }} />
          </div>
        </div>
      </div>

      {/* hover 详情(demo 纯 CSS hover 契约) */}
      <div className="row-expand" id={`exp_cron_${job.id}`}>
        <div className="cron-log-block">
          <div className="expand-field" style={{ marginBottom: 8 }}>
            <div className="expand-key">
              {t('cron.log.path')}
              {job.log && job.logTemplate && (
                <span style={{ marginLeft: 6, fontWeight: 400, color: 'var(--dim)' }}>{t('cron.log.segment.current')}</span>
              )}
            </div>
            <div style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} className="expand-val">
              {job.log && job.logPath ? job.logPath : t('cron.log.no')}
            </div>
            {/* 分段状态:让"按小时分段"在列表层就能被看见(旧式任务则提示可一键迁移) */}
            {job.log && (
              <div style={{ fontSize: 10, marginTop: 4, color: job.logTemplate ? 'var(--muted)' : 'var(--yellow-ink)' }}>
                {job.logTemplate
                  ? `${t('cron.log.segmented')} · ${fmt(t('cron.log.segmentedCount'), { N: job.segmentCount ?? 0 })}`
                  : t('cron.log.segment.legacy')}
              </div>
            )}
          </div>
          <div className="cron-log-row" style={{ display: job.log ? 'flex' : 'none', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 10, color: 'var(--dim)' }}>{fmt(t('cron.log.retainHintDyn'), { D: retainDays })}</span>
            <div style={{ display: 'flex', gap: 6 }}>
              <button className="d-btn blue" type="button" style={{ padding: '4px 10px', fontSize: 10.5 }} disabled={!job.log} onClick={() => void copyPath()}>
                <i className="fa-solid fa-copy" /> <span>{t('cron.log.copyPath')}</span>
              </button>
              <button className="d-btn accent" type="button" style={{ padding: '4px 10px', fontSize: 10.5 }} disabled={!job.log} onClick={viewLog}>
                <i className="fa-solid fa-scroll" /> <span>{t('cron.log.view')}</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* 内联编辑面板 */}
      <div className={`cron-edit-expand${isEditing ? ' open' : ''}`} id={`cronEdit_${job.id}`}>
        <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text)', marginBottom: 10 }}>
          <i className="fa-regular fa-clock" style={{ color: 'var(--accent2)', marginRight: 5 }} />
          {t('cron.editTitle')}
        </div>
        <div style={{ fontSize: 10.5, color: 'var(--muted)', marginBottom: 6, fontWeight: 600 }}>{t('cron.quickPreset')}</div>
        <div className="cron-preset-row" id={`cronPresets_${job.id}`}>
          {CRON_PRESETS.map((p) => (
            <button
              key={p.expr}
              type="button"
              className={`cron-preset-chip ${(presetActive ?? job.expr) === p.expr && presetActive !== null ? 'active' : ''}`}
              onClick={() => applyPreset(p.expr)}
            >
              {t(p.labelKey)}
            </button>
          ))}
        </div>
        <div className="cron-expr-preview" id={`cronExprPreview_${job.id}`}>
          <i className="fa-regular fa-clock" style={{ color: 'var(--cyan-ink)', fontSize: 13, flexShrink: 0 }} />
          <code id={`cronExprCode_${job.id}`}>{liveExpr}</code>
          <span className="cron-expr-desc" id={`cronExprDescText_${job.id}`}>{liveDesc}</span>
          <span style={{ fontSize: 10, color: 'var(--dim)', flexShrink: 0 }}>
            <i className="fa-regular fa-hourglass-half" style={{ marginRight: 3 }} />
            {formatNextRun(liveExpr, t)}
          </span>
        </div>
        <div className="cron-edit-grid">
          {FIELDS.map((f, i) => (
            <div className="f-row center" key={f}>
              <span className="f-lbl" style={{ width: 60 }}>{t('cron.field.' + ['minute', 'hour', 'day', 'month', 'dow'][i])}</span>
              <input
                className="f-input mono"
                type="text"
                value={fields[i] ?? '*'}
                onChange={(e) => {
                  const next = [...fields]
                  next[i] = e.target.value
                  setFields(next)
                }}
              />
            </div>
          ))}
        </div>
        <div className="f-row center" style={{ marginBottom: 8 }}>
          <span className="f-lbl" style={{ width: 60 }}>{t('cron.field.cmd')}</span>
          <input className="f-input mono" type="text" value={cmd} onChange={(e) => setCmd(e.target.value)} />
        </div>
        {job.percentUnescaped && (
          <div style={{ fontSize: 10, color: 'var(--yellow-ink)', marginBottom: 8, paddingLeft: 60 }}>
            <i className="fa-solid fa-triangle-exclamation" style={{ fontSize: 9, marginRight: 4 }} />
            {t('cron.percentWarn.hint')}
          </div>
        )}
        <div className="f-row center" style={{ marginBottom: 8 }}>
          <span className="f-lbl" style={{ width: 60 }}>{t('cron.field.desc')}</span>
          <input className="f-input" type="text" value={desc} onChange={(e) => setDesc(e.target.value)} />
        </div>
        <div className="f-row center">
          <span className="f-lbl" style={{ width: 60 }}>{t('cron.log.label')}</span>
          <Toggle checked={!!job.log} onChange={(v) => void setLog(job, v).catch((err) => cronErrorToast(err, t))} />
          <span style={{ fontSize: 10, color: 'var(--dim)', flex: 1, minWidth: 0 }}>{t('cron.log.hint')}</span>
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 7, marginTop: 12 }}>
          <button className="d-btn" type="button" onClick={() => setEditingId(null)}>
            <i className="fa-solid fa-xmark" /> {t('common.cancel')}
          </button>
          <button className="d-btn accent" type="button" onClick={() => void onSave()}>
            <i className="fa-solid fa-check" /> {t('common.save')}
          </button>
        </div>
      </div>
    </div>
  )
}

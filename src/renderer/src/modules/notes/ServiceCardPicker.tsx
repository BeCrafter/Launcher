// 「插入 → 服务卡片」的选择器:从当前真实的三类对象里挑一个,插入只读围栏。
//
// 与关联选择器同一套数据源;区别是这里只选一个、插进正文,而不是挂 frontmatter。
// 打开时主动重扫一次端口服务 —— 用户刚在终端起的服务应该能立刻选中。

import { useEffect, useMemo, useRef, useState } from 'react'
import type { Agent, CronJob, PortService } from '@shared/models'
import { useT } from '../../hooks/useT'
import { EMPTY_OVERRIDES } from '../../lib/note-refs'
import { agentFenceBody, cronFenceBody, portFenceBody } from '../../lib/service-card'
import { displayName, serviceIdentityKey } from '../../lib/svc-override'
import { useAgentsStore } from '../../state/agents-store'
import { useCronStore } from '../../state/cron-store'
import { useServicesStore } from '../../state/services-store'
import { useSettingsStore } from '../../state/settings-store'

const PANEL_W = 340
const PANEL_H = 430

interface Anchor {
  top: number
  right: number
}

interface Row {
  key: string
  group: 'port' | 'agent' | 'cron'
  title: string
  sub: string
  status: string
  statusKey: string
  body: string
  /** 端口服务的端口,给用例与调试一个稳定的选择键 */
  port?: number
}

function sortPorts(a: PortService, b: PortService, overrides: Record<string, { alias?: string }>): number {
  const ar = a.status === 'running' ? 0 : 1
  const br = b.status === 'running' ? 0 : 1
  if (ar !== br) return ar - br
  return displayName(a, overrides[serviceIdentityKey(a)]).localeCompare(
    displayName(b, overrides[serviceIdentityKey(b)])
  )
}

const AGENT_RANK: Record<Agent['status'], number> = { running: 0, loaded: 1, stopped: 2 }

function sortAgents(a: Agent, b: Agent): number {
  const ar = AGENT_RANK[a.status] ?? 3
  const br = AGENT_RANK[b.status] ?? 3
  if (ar !== br) return ar - br
  return (a.label || a.fileName || a.id).localeCompare(b.label || b.fileName || b.id)
}

function sortCrons(a: CronJob, b: CronJob): number {
  if (a.enabled !== b.enabled) return a.enabled ? -1 : 1
  return (a.desc || a.cmd).localeCompare(b.desc || b.cmd)
}

export function ServiceCardPicker({
  anchor,
  onPick,
  onClose
}: {
  anchor: Anchor
  onPick: (body: string) => void
  onClose: () => void
}): React.JSX.Element {
  const t = useT()
  const ref = useRef<HTMLDivElement | null>(null)
  const [q, setQ] = useState('')

  const services = useServicesStore((s) => s.services)
  const servicesLoaded = useServicesStore((s) => s.loaded)
  const agents = useAgentsStore((s) => s.agents)
  const agentsLoaded = useAgentsStore((s) => s.loaded)
  const crons = useCronStore((s) => s.crons)
  const cronsLoaded = useCronStore((s) => s.loaded)
  const overrides = useSettingsStore((s) => s.settings?.serviceOverrides ?? EMPTY_OVERRIDES)

  // 打开选择器时主动扫一轮:刚起的端口服务不该等下一次服务页轮询才出现
  useEffect(() => {
    void useServicesStore.getState().load().catch(() => {})
  }, [])

  useEffect(() => {
    const onPointer = (event: PointerEvent): void => {
      if (ref.current?.contains(event.target as Node) !== true) onClose()
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('pointerdown', onPointer)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('pointerdown', onPointer)
      window.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase()
    const hit = (...fields: string[]): boolean =>
      needle === '' || fields.some((field) => field.toLowerCase().includes(needle))

    const portRows: Row[] = services
      .slice()
      .sort((a, b) => sortPorts(a, b, overrides))
      .filter((svc) => hit(svc.name, svc.command, svc.cmd, String(svc.port)))
      .map((svc) => {
        const name = displayName(svc, overrides[serviceIdentityKey(svc)])
        return {
          key: `port:${svc.port}:${serviceIdentityKey(svc)}`,
          group: 'port',
          title: name === '' ? `:${svc.port}` : name,
          sub: `:${svc.port}${svc.pid !== undefined ? ` · PID ${svc.pid}` : ''} · ${svc.command || svc.name}`,
          status: `notes.serviceCard.status.${svc.status === 'running' ? 'running' : 'exited'}`,
          statusKey: svc.status,
          body: portFenceBody(svc),
          port: svc.port
        }
      })

    const agentRows: Row[] = agents
      .slice()
      .sort(sortAgents)
      // 非任务 / plist 损坏的条目没有可展示的运行态,插进笔记只会得到一张灰卡
      .filter((agent) => agent.isNotTask !== true && agent.parseError === undefined)
      .filter((agent) => hit(agent.label, agent.fileName ?? '', agent.program))
      .map((agent) => {
        const title = agent.label || agent.fileName || agent.id
        return {
          key: `agent:${agent.id}`,
          group: 'agent',
          title,
          sub: `${agent.scope}${agent.program !== '' ? ` · ${agent.program}` : ''}`,
          status: `notes.serviceCard.status.${agent.status}`,
          statusKey: agent.status,
          body: agentFenceBody(agent)
        }
      })

    const cronRows: Row[] = crons
      .slice()
      .sort(sortCrons)
      .filter((job) => hit(job.desc, job.cmd, job.expr))
      .map((job) => ({
        key: `cron:${job.id}`,
        group: 'cron',
        title: job.desc.trim() !== '' ? job.desc : job.cmd,
        sub: `${job.expr} · ${job.cmd}`,
        status: `notes.serviceCard.status.${job.enabled ? 'enabled' : 'disabled'}`,
        statusKey: job.enabled ? 'enabled' : 'disabled',
        body: cronFenceBody(job)
      }))

    return [
      { key: 'port', title: t('notes.servicePicker.groupPort'), rows: portRows },
      { key: 'agent', title: t('notes.servicePicker.groupAgent'), rows: agentRows },
      { key: 'cron', title: t('notes.servicePicker.groupCron'), rows: cronRows }
    ].filter((group) => group.rows.length > 0)
  }, [services, agents, crons, overrides, q, t])

  const total = groups.reduce((n, group) => n + group.rows.length, 0)
  const loading = !(servicesLoaded && agentsLoaded && cronsLoaded)
  const left = Math.max(8, Math.min(anchor.right + 8, window.innerWidth - PANEL_W - 8))
  const top = Math.max(8, Math.min(anchor.top, window.innerHeight - PANEL_H - 8))

  return (
    <div
      ref={ref}
      className="notes-service-picker"
      data-service-picker=""
      style={{ left, top, width: PANEL_W, maxHeight: PANEL_H }}
      role="dialog"
      aria-label={t('notes.servicePicker.title')}
    >
      <div className="notes-service-picker-hd">
        <i className="fa-solid fa-server" aria-hidden="true" />
        <span>{t('notes.servicePicker.title')}</span>
        <button type="button" className="notes-service-picker-close" onClick={onClose} title={t('common.close')}>
          <i className="fa-solid fa-xmark" />
        </button>
      </div>
      <div className="notes-service-picker-search">
        <i className="fa-solid fa-magnifying-glass" aria-hidden="true" />
        <input
          autoFocus
          value={q}
          placeholder={t('notes.servicePicker.search')}
          onChange={(event) => setQ(event.target.value)}
        />
      </div>
      <div className="notes-service-picker-body">
        {total === 0 && (
          <div className="notes-service-picker-empty">
            {loading ? t('notes.servicePicker.loading') : t('notes.servicePicker.empty')}
          </div>
        )}
        {groups.map((group) => (
          <div key={group.key} className="notes-service-picker-group">
            <div className="notes-service-picker-group-title">{group.title}</div>
            {group.rows.map((row) => (
              <button
                key={row.key}
                type="button"
                className="notes-service-picker-row"
                data-svc-pick={row.group}
                data-svc-pick-status={row.statusKey}
                data-svc-pick-port={row.port ?? ''}
                onClick={() => onPick(row.body)}
              >
                <span className="notes-service-picker-dot" data-status={row.statusKey} aria-hidden="true" />
                <span className="notes-service-picker-main">
                  <span className="notes-service-picker-title">{row.title}</span>
                  <span className="notes-service-picker-sub">{row.sub}</span>
                </span>
                <span className="notes-service-picker-state">{t(row.status)}</span>
              </button>
            ))}
          </div>
        ))}
      </div>
      <div className="notes-service-picker-ft">{t('notes.servicePicker.hint')}</div>
    </div>
  )
}

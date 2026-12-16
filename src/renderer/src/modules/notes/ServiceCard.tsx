// 笔记预览里的实时服务卡片:只读展示,动作只做「打开 URL / 跳到对应模块」。
//
// 卡片自己订阅各域 store —— 主进程推送到来时 React 只重渲染这一张卡,
// 不会让整篇 Markdown 重解析(渲染器给的是一个稳定的组件元素)。

import { useMemo } from 'react'
import { useT } from '../../hooks/useT'
import { goToTarget } from '../../lib/notes-nav'
import { EMPTY_OVERRIDES } from '../../lib/note-refs'
import {
  parseServiceFence,
  resolveServiceCard,
  type ServiceCardInfo,
  type ServiceCardSpec
} from '../../lib/service-card'
import { isOpenableUrl } from '../../lib/svc-override'
import { openExternal, showToast } from '../../lib/utils'
import { useAgentsStore } from '../../state/agents-store'
import { useCronStore } from '../../state/cron-store'
import { useServicesStore } from '../../state/services-store'
import { useSettingsStore } from '../../state/settings-store'

function statusKey(info: ServiceCardInfo): string {
  return `notes.serviceCard.status.${info.status}`
}

function kindKey(kind: ServiceCardSpec['kind']): string {
  return `notes.serviceCard.kind.${kind}`
}

function missingKey(kind: ServiceCardSpec['kind']): string {
  return `notes.serviceCard.missing.${kind}`
}

export function ServiceCard({ code }: { code: string }): React.JSX.Element | null {
  const t = useT()
  const services = useServicesStore((s) => s.services)
  const agents = useAgentsStore((s) => s.agents)
  const crons = useCronStore((s) => s.crons)
  const overrides = useSettingsStore((s) => s.settings?.serviceOverrides ?? EMPTY_OVERRIDES)

  const spec = useMemo(() => parseServiceFence(code), [code])
  const info = useMemo(
    () => (spec === null ? null : resolveServiceCard(spec, { services, agents, crons, overrides })),
    [spec, services, agents, crons, overrides]
  )

  // 围栏写错:退回代码块由 markdown 层做(这里不渲染),不让一段坏配置变成空白
  if (spec === null || info === null) return null

  const openModule = (): void => {
    if (info.target === null) return
    goToTarget(info.target)
  }

  const openUrl = (): void => {
    if (info.url === null || !isOpenableUrl(info.url)) {
      showToast(t('notes.serviceCard.openFailed'), '#f87171', 'fa-circle-exclamation')
      return
    }
    openExternal(info.url)
  }

  const canOpenUrl = info.state === 'ok' && info.status === 'running' && info.url !== null
  const kindLabel = t(kindKey(info.kind))
  // 便签小窗没有应用导航:模块跳转在这里点不动,不如不显示(「打开 URL」仍然可用)。
  // 便签页在 body 上带 quick-note-body,主窗口没有。
  const inQuickNote =
    typeof document !== 'undefined' && document.body.classList.contains('quick-note-body')

  return (
    <div
      className="note-svc-card"
      data-service-card=""
      data-kind={info.kind}
      data-state={info.state}
      data-status={info.status}
      data-svc-target={info.target === null ? '' : info.target.kind}
      data-svc-port={info.port ?? ''}
      data-svc-pid={info.pid ?? ''}
    >
      <div className="note-svc-head">
        <span className="note-svc-dot" data-status={info.status} aria-hidden="true" />
        <span className="note-svc-status">{t(statusKey(info))}</span>
        <span className="note-svc-title" title={info.title}>
          {info.title}
        </span>
        <span className="note-svc-kind">{kindLabel}</span>
      </div>

      {info.command !== '' && (
        <div className="note-svc-cmd" title={info.command}>
          {info.command}
        </div>
      )}

      {info.state === 'ok' && (
        <div className="note-svc-meta">
          {info.port !== null && <span data-svc-meta="port">:{info.port}</span>}
          {info.pid !== null && <span data-svc-meta="pid">PID {info.pid}</span>}
          {info.uptime !== null && info.uptime !== '' && <span>{info.uptime}</span>}
          {info.exitCode !== null && (
            <span data-svc-meta="exit">
              {t('notes.serviceCard.exit').replace('{N}', String(info.exitCode))}
            </span>
          )}
        </div>
      )}

      {info.state === 'missing' && (
        <div className="note-svc-hint" data-svc-hint="missing">
          {t(missingKey(info.kind)).replace('{TARGET}', info.title)}
        </div>
      )}

      {info.state === 'ambiguous' && (
        <div className="note-svc-hint" data-svc-hint="ambiguous">
          <span>{t('notes.serviceCard.ambiguous')}</span>
          {info.candidates.length > 0 && (
            <span className="note-svc-candidates">{info.candidates.join(' · ')}</span>
          )}
        </div>
      )}

      {(canOpenUrl || (info.target !== null && !inQuickNote)) && (
        <div className="note-svc-actions">
          {canOpenUrl && (
            <button type="button" className="note-svc-act accent" data-svc-open-url onClick={openUrl}>
              <i className="fa-solid fa-arrow-up-right-from-square" aria-hidden="true" />
              <span>{t('notes.serviceCard.openUrl')}</span>
            </button>
          )}
          {info.target !== null && !inQuickNote && (
            <button type="button" className="note-svc-act" data-svc-open-module onClick={openModule}>
              <i className={`${info.kind === 'port' ? 'fa-solid fa-network-wired' : info.kind === 'agent' ? 'fa-solid fa-rocket' : 'fa-regular fa-clock'}`} aria-hidden="true" />
              <span>{t(`notes.serviceCard.openIn.${info.kind}`)}</span>
            </button>
          )}
        </div>
      )}
    </div>
  )
}

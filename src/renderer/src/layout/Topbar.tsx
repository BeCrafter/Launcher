// 顶栏(demo index.html L67-84):菜单钮 + 面包屑 + 搜索 + 模块操作区
// 面包屑/搜索占位来自 MODULES 记录;操作区组件按模块切换(demo actions() 模板等价)
import { useT } from '../hooks/useT'
import { MODULES } from '../lib/modules'
import { useUiStore } from '../state/ui-store'
import { useSettingsStore } from '../state/settings-store'
import { useAgentsStore } from '../state/agents-store'
import { useDrawerStore } from '../state/drawer-store'
import { useCronStore } from '../state/cron-store'
import { useServicesStore } from '../state/services-store'
import { useForwardsStore } from '../state/forwards-store'
import { useAiStore } from '../state/ai-store'
import { cronErrorToast } from '../lib/cron'
import { showToast } from '../lib/utils'

export function Topbar(): React.JSX.Element {
  const t = useT()
  const module = useUiStore((s) => s.module)
  const searchQuery = useUiStore((s) => s.searchQuery)
  const setSearch = useUiStore((s) => s.setSearch)
  const rec = MODULES[module]
  const label = rec.breadcrumbKey ? t(rec.breadcrumbKey) : module
  const placeholder = rec.searchPlaceholderKey ? t(rec.searchPlaceholderKey) : t('topbar.search')
  const resetSettings = useSettingsStore((s) => s.reset)
  const servicesPane = useForwardsStore((s) => s.pane)

  return (
    <div className="topbar">
      <button className="topbar-btn" style={{ display: 'none' }} id="menuToggle" type="button">
        <i className="fa-solid fa-bars" />
      </button>
      <div className="topbar-breadcrumb" id="topBreadcrumb">
        <i className={`fa-solid ${rec.icon}`} style={{ color: 'var(--accent2)', fontSize: 12 }} />
        <span>{label}</span>
      </div>
      <div className="topbar-spacer" />
      <div className="topbar-actions">
        {/* 有搜索行为的模块才渲染搜索框:由 MODULES 的 searchPlaceholderKey 驱动。
            设置页与 AI 对话页在 demo 里就没有搜索框(注册表里也没有 searchPlaceholderKey)——
            此前按 module !== 'ai' 硬判,给设置页多渲染了一个点了没反应的搜索框。 */}
        {rec.searchPlaceholderKey && !(module === 'services' && servicesPane === 'forwards') && (
          <SearchBox placeholder={placeholder} value={searchQuery} onChange={setSearch} />
        )}
        {module === 'agents' && <AgentsActions />}
        {module === 'crontab' && <CrontabActions />}
        {module === 'services' && <ServicesActions />}
        {module === 'ai' && <AiActions />}
        {module === 'settings' && (
          <>
            <button
              className="topbar-btn"
              type="button"
              onClick={() => showToast(t('toast.autosaveNote'), '#4ade80', 'fa-circle-check')}
            >
              <i className="fa-solid fa-circle-check" />
              <span>{t('topbar.autosave')}</span>
            </button>
            <button className="topbar-btn" type="button" onClick={() => void resetSettings()}>
              <i className="fa-solid fa-rotate-left" />
              <span>{t('topbar.restoreDefault')}</span>
            </button>
          </>
        )}
      </div>
    </div>
  )
}

export function SearchBox({
  placeholder,
  value,
  onChange
}: {
  placeholder: string
  value: string
  onChange: (v: string) => void
}): React.JSX.Element {
  return (
    <div className="search-wrap">
      <i className="fa-solid fa-magnifying-glass" />
      <input
        type="text"
        placeholder={placeholder}
        id="globalSearch"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  )
}

// ── 模块操作区(demo config.js actions() 模板对应;交互随各视图阶段接线) ──

function AgentsActions(): React.JSX.Element {
  const t = useT()
  // demo newAgentWithScope:label 前缀 + taskname 去重 → 草稿入抽屉
  const newWithScope = async (scope: 'user' | 'system' | 'daemon'): Promise<void> => {
    const prefix = useSettingsStore.getState().settings?.labelPrefix ?? 'com.user.'
    let label = prefix + 'taskname'
    let idx = 1
    const agents = useAgentsStore.getState().agents
    while (agents.some((a) => a.scope === scope && a.label === label)) label = prefix + 'taskname.' + idx++
    const draft = await useAgentsStore.getState().createDraft(scope, label)
    await useDrawerStore.getState().openDraft(draft)
  }
  return (
    <>
      <button
        className="topbar-btn"
        type="button"
        onClick={() => useUiStore.getState().openOverlay('importModal')}
      >
        <i className="fa-solid fa-file-import" />
        <span>{t('topbar.importConfig')}</span>
      </button>
      <div className="new-agent-group">
        <button className="topbar-btn accent" type="button">
          <i className="fa-solid fa-plus" />
          <span>{t('topbar.newTask')}</span>
        </button>
        <div className="new-agent-menu" id="newAgentMenu">
          <button className="new-agent-menu-item" type="button" onClick={() => void newWithScope('user')}>
            <i className="fa-solid fa-user" />
            {t('modal.newAgent.scopeUser')}
          </button>
          <button className="new-agent-menu-item" type="button" onClick={() => void newWithScope('system')}>
            <i className="fa-solid fa-building" />
            {t('modal.newAgent.scopeSystem')}
          </button>
          <button className="new-agent-menu-item" type="button" onClick={() => void newWithScope('daemon')}>
            <i className="fa-solid fa-server" />
            {t('modal.newAgent.scopeDaemon')}
          </button>
        </div>
      </div>
    </>
  )
}

function CrontabActions(): React.JSX.Element {
  const t = useT()
  return (
    <>
      <button
        className="topbar-btn"
        type="button"
        onClick={() => {
          // 真实重读 crontab(外部改动后手动同步的入口)
          void useCronStore
            .getState()
            .load()
            .then(() => showToast(t('toast.crontabReloaded'), '#4ade80', 'fa-arrows-rotate'))
            .catch((err) => cronErrorToast(err, t))
        }}
      >
        <i className="fa-solid fa-arrows-rotate" />
        <span>{t('topbar.refresh')}</span>
      </button>
      <button className="topbar-btn accent" type="button" onClick={() => useUiStore.getState().openOverlay('newCronModal')}>
        <i className="fa-solid fa-plus" />
        <span>{t('topbar.newCron')}</span>
      </button>
    </>
  )
}

function ServicesActions(): React.JSX.Element {
  const t = useT()
  const polling = useServicesStore((s) => s.polling)
  const pane = useForwardsStore((s) => s.pane)
  // 转发页用不到端口扫描的两个按钮；新建规则跟顶栏其它「主操作」放一起
  if (pane === 'forwards') {
    return (
      <button
        className="topbar-btn accent"
        type="button"
        id="pfNewBtn"
        onClick={() => useForwardsStore.getState().requestCompose('local')}
      >
        <i className="fa-solid fa-plus" />
        <span>{t('forwards.new')}</span>
      </button>
    )
  }
  return (
    <>
      <button
        className="topbar-btn"
        type="button"
        onClick={() => {
          // 立即重扫一次(不等下一轮轮询)
          void useServicesStore
            .getState()
            .load()
            .then(() => showToast(t('toast.scanRefreshed'), '#4ade80', 'fa-arrows-rotate'))
            .catch(() => showToast(t('toast.containerActionFailed'), '#f87171', 'fa-circle-exclamation'))
        }}
      >
        <i className="fa-solid fa-arrows-rotate" />
        <span>{t('topbar.rescan')}</span>
      </button>
      <button
        className={`topbar-btn${polling ? ' accent' : ''}`}
        type="button"
        onClick={() => {
          const next = !polling
          void useServicesStore
            .getState()
            .setPolling(next)
            .then(() => showToast(next ? t('toast.autoPollingOn') : t('toast.pollingOff'), '#22d3ee', 'fa-bolt'))
            .catch(() => {})
        }}
      >
        <i className="fa-solid fa-bolt" />
        <span>{t('topbar.watchState')}</span>
      </button>
    </>
  )
}

// AI 模块唯一操作:接入 MCP(弹窗挂载在 AiView 内,经 ai-store 的 mcpOpen 通信)
function AiActions(): React.JSX.Element {
  const t = useT()
  return (
    <button
      className="topbar-btn"
      type="button"
      onClick={() => void useAiStore.getState().openMcp()}
    >
      <i className="fa-solid fa-plug" />
      <span>{t('ai.mcp.title')}</span>
    </button>
  )
}

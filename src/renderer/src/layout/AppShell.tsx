// 应用外壳:侧边栏 + 主内容(顶栏/视图/状态栏)+ Toast
// 状态栏显隐由 MODULES[module].showStatusBar 驱动;模型按模块从数据 store 派生
import { useEffect } from 'react'
import { Sidebar } from './Sidebar'
import { Topbar } from './Topbar'
import { ViewHost } from './ViewHost'
import { StatusBar } from '../components/StatusBar'
import { Toast } from '../components/ui/Toast'
import { MODULES, type StatusBarModel } from '../lib/modules'
import { useUiStore } from '../state/ui-store'
import { useSettingsStore } from '../state/settings-store'
import { useSidebarLayout, toggleSidebarCollapse } from '../hooks/useSidebarLayout'
import { useT, useFmt } from '../hooks/useT'
import { useAppInfo } from '../hooks/useAppInfo'
import { agentsStatusBar, crontabStatusBar, servicesStatusBar, forwardsStatusBar, aiStatusBar } from '../lib/statusbars'
import { themeLabelKey, languageLabel } from '../lib/labels'
import { archLabel } from '../lib/arch'
import { showToast } from '../lib/utils'
import { useAgentsStore } from '../state/agents-store'
import { useCronStore } from '../state/cron-store'
import { useServicesStore } from '../state/services-store'
import { useForwardsStore } from '../state/forwards-store'
import { useAiStore, countToolCalls } from '../state/ai-store'
import { GITHUB_REPO_URL } from '@shared/constants'

export function AppShell(): React.JSX.Element {
  const t = useT()
  const fmt = useFmt()
  const module = useUiStore((s) => s.module)
  const sidebarCollapsed = useSettingsStore((s) => s.settings?.sidebarCollapsed ?? false)
  const agents = useAgentsStore((s) => s.agents)
  const crons = useCronStore((s) => s.crons)
  const services = useServicesStore((s) => s.services)
  const servicesError = useServicesStore((s) => s.error)
  const servicesPane = useForwardsStore((s) => s.pane)
  const forwardRules = useForwardsStore((s) => s.rules)
  const forwardStates = useForwardsStore((s) => s.states)
  const theme = useSettingsStore((s) => s.settings?.theme ?? 'system')
  const language = useSettingsStore((s) => s.settings?.language ?? 'zh-CN')
  const info = useAppInfo()
  const arch = info ? archLabel(info.arch) : ''
  // AI 状态栏数据源(派生标量订阅,见下方 ai 分支)
  const aiEngine = useAiStore((s) => s.engine)
  const aiSkillsCount = useAiStore((s) => s.skills.length)
  const aiCalls = useAiStore((s) => countToolCalls(s.messages))
  useSidebarLayout(sidebarCollapsed)

  // 设置页默认折叠侧边栏(demo switchModule('settings') 行为,toast 文案同款)
  useEffect(() => {
    if (module === 'settings') {
      toggleSidebarCollapse(true, (collapsed) => {
        useSettingsStore.getState().set({ sidebarCollapsed: collapsed })
        showToast(
          collapsed ? '侧边栏已折叠' : '侧边栏已展开',
          '#2997ff',
          collapsed ? 'fa-angles-right' : 'fa-angles-left'
        )
      })
    }
  }, [module])

  const rec = MODULES[module]
  let model: StatusBarModel | null = null
  if (module === 'agents') model = agentsStatusBar({ agents }, t, fmt)
  else if (module === 'crontab') model = crontabStatusBar({ crons }, t, fmt)
  else if (module === 'services') {
    if (servicesPane === 'forwards') {
      const running = forwardStates.filter(
        (f) => f.status === 'running' || f.status === 'starting' || f.status === 'reconnecting'
      ).length
      const errors = forwardStates.filter((f) => f.status === 'error').length
      model = forwardsStatusBar(
        { rules: forwardRules.length, running, stopped: forwardRules.length - running - errors, errors },
        t,
        fmt
      )
    } else {
      model = servicesStatusBar({ services, error: servicesError }, t, fmt)
    }
  }
  else if (module === 'ai') {
    // 引擎行跟随 AI 配置(demo MODULES.ai.statusbar);调用数 = 当前会话 toolCall 块计数
    // 订阅的是派生标量(计数/长度),流式 token 增量不会引起外壳重渲染
    model = aiStatusBar(
      {
        // 供应商/模型不在这里重复(见 lib/statusbars.ts 的说明)
        ready: !!aiEngine?.configured,
        skills: aiSkillsCount,
        calls: aiCalls
      },
      t,
      fmt
    )
  }
  else if (module === 'settings')
    model = {
      summaryIcon: 'fa-sliders',
      summaryHtml: `Launcher${info ? ` <strong>v${info.version}</strong>` : ''}`,
      items: [
        { dot: 'running', textHtml: `${t('statusbar.theme')} <strong>${t(themeLabelKey(theme))}</strong>` },
        { dot: 'loaded', textHtml: `${t('statusbar.language')} <strong>${languageLabel(language, t)}</strong>` },
        { dot: 'unloaded', textHtml: `${t('statusbar.arch')} <strong>${arch}</strong>` }
      ],
      pathIcon: 'fa-brands fa-github',
      path: GITHUB_REPO_URL.replace(/^https?:\/\//, ''),
      pathHref: GITHUB_REPO_URL,
      monitor: t('statusbar.prefsAutoSave')
    }

  return (
    <div className="window-root">
      {/* 标题栏接管色带:与侧边栏同色(--surface),兼作拖动区(styles/app-chrome.css) */}
      <div className="titlebar-drag" />
      <div className="app-shell">
        <Sidebar />
        <div className="main-content">
          {/* 顶栏由注册表决定显隐:笔记页把它整条让给内容(操作都在 rail 里) */}
          {!rec.hideTopbar && <Topbar />}
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', minHeight: 0 }}>
            <ViewHost module={module} />
          </div>
          {rec.showStatusBar && model ? (
            <StatusBar model={model} />
          ) : (
            <div className="launch-statusbar hidden" id="launchStatusBar" />
          )}
        </div>
        <Toast />
      </div>
    </div>
  )
}

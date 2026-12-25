// 设置 store:renderer 侧缓存 + 乐观更新;持久化经 IPC 到 ~/.config/launcher/config.json
// 副作用:body.light-theme(对齐 demo setTheme/loadSettings 语义)、主强调色 CSS 令牌、documentElement.lang、t() 语言镜像

import { create } from 'zustand'
import { DEFAULT_ACCENT_COLOR, themeCssVars } from '@shared/accent-theme'
import type { LauncherSettings } from '@shared/settings'
import { IPC_EVENTS } from '@shared/ipc'
import { setRuntimeLang } from '../i18n'

interface SettingsState {
  settings: LauncherSettings | null // bootstrap 前 null
  set(patch: Partial<LauncherSettings>): void
  reset(): void
  applyFromMain(s: LauncherSettings): void
}

function applyThemeSideEffects(s: LauncherSettings): void {
  // demo setTheme 三态语义:light → 加类;dark → 移类;system → 跟随 prefers-color-scheme
  let isLight = false
  if (s.theme === 'light') {
    isLight = true
  } else if (s.theme === 'dark') {
    isLight = false
  } else {
    const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
    isLight = !prefersDark
  }
  const shade = isLight ? 'light' : 'dark'
  const accentId = s.accentColor ?? DEFAULT_ACCENT_COLOR
  document.body.classList.toggle('light-theme', isLight)
  document.documentElement.dataset.theme = shade
  document.documentElement.dataset.accent = accentId
  // 完整主题规格单一事实来源：同时写入 documentElement.style 与 body.style，
  // 确保浅色下不被 base.css 的 body.light-theme 覆盖，切换色系或深浅时全站表面/文字/语义色同步过渡。
  const vars = themeCssVars(accentId, shade)
  const rootStyle = document.documentElement.style
  const bodyStyle = document.body.style
  for (const [key, value] of Object.entries(vars)) {
    rootStyle.setProperty(key, value)
    bodyStyle.setProperty(key, value)
  }
}

function applyAllSideEffects(s: LauncherSettings): void {
  applyThemeSideEffects(s)
  setRuntimeLang(s.language)
  document.documentElement.lang = s.language
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  settings: null,

  set(patch) {
    const current = get().settings
    if (current) {
      const next = { ...current, ...patch }
      set({ settings: next })
      applyAllSideEffects(next)
    }
    // 乐观更新后异步持久化；若本地缓存缺失（如开发态 HMR 重载 store），用主进程回包立刻同步并落位副作用
    void window.launcher
      .setSettings(patch)
      .then((saved) => {
        if (!current && saved) {
          set({ settings: saved })
          applyAllSideEffects(saved)
        }
      })
      .catch((err) => console.error('[settings] 持久化失败', err))
  },

  reset() {
    void window.launcher
      .resetSettings()
      .then((s) => {
        set({ settings: s })
        applyAllSideEffects(s)
      })
      .catch((err) => console.error('[settings] 重置失败', err))
  },

  applyFromMain(s) {
    set({ settings: s })
    applyAllSideEffects(s)
  }
}))

let unbindEvents: (() => void) | null = null

// bootstrap:用注入的首帧设置立即生效(无闪烁),再订阅 main 推送
export function initSettingsFromMain(): void {
  unbindEvents?.()
  const store = useSettingsStore
  store.getState().applyFromMain(window.launcher.initialSettings)
  const offSettings = window.launcher.onEvent(IPC_EVENTS.settingsChanged, (payload) => {
    if (payload) store.getState().applyFromMain(payload as LauncherSettings)
  })
  // system 主题下跟随系统外观变化(demo 行为:setTheme('system') 时 matchMedia 决定类名)
  const mql = window.matchMedia?.('(prefers-color-scheme: dark)')
  const onMedia = (): void => {
    const s = store.getState().settings
    if (s && s.theme === 'system') applyThemeSideEffects(s)
  }
  mql?.addEventListener('change', onMedia)
  unbindEvents = () => {
    offSettings()
    mql?.removeEventListener('change', onMedia)
  }
}

// 开发态 HMR 热替换本模块时保留已有设置并重绑事件，避免 settings 重置为 null 导致设置项点击失效
if (import.meta.hot) {
  const prev = import.meta.hot.data?.settings as LauncherSettings | null | undefined
  if (prev && typeof window !== 'undefined' && window.launcher) {
    initSettingsFromMain()
    useSettingsStore.getState().applyFromMain(prev)
  }
  import.meta.hot.dispose((data) => {
    data.settings = useSettingsStore.getState().settings
    unbindEvents?.()
    unbindEvents = null
  })
}

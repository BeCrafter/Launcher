// 设置副作用模块契约:applier 之间不互相依赖;electron 运行时经 ctx 注入(纯逻辑 applier 可单测)

import type { BrowserWindow } from 'electron'
import type { LauncherSettings } from '../../shared/settings'

// Tray 生命周期唯一持有者(appliers/tray.ts 工厂创建;IPC 角标计数经此注入)
export interface TrayController {
  ensure(visible: boolean): void
  setBadgeCount(count: number): void
  refreshBadge(enabled: boolean): void
  /** 菜单栏动画。关掉、或托盘不在时，图标保持静止。 */
  setMotion(enabled: boolean): void
  /** 运行中的 Agent、转发，以及 AI 是否在跑，合成后的活动数。 */
  setActivity(count: number): void
  motionActive(): boolean
  readonly badgeCount: number
}

export interface ApplyCtx {
  logoDir(): string
  getWindow(): BrowserWindow | null
  tray: TrayController
  watchDirs: string[]
  broadcast(channel: string, payload?: unknown): void
}

export interface SettingsApplier {
  readonly key: string
  apply(s: LauncherSettings, prev: LauncherSettings | null, ctx: ApplyCtx): void
}

// Tray 域:trayVisible → 生命周期(原 index.ts 内联代码逐行迁入);
// menubarBadge + renderer 上报的运行中计数 → setTitle 角标
// (title 与 template icon 独立渲染层,不破坏明暗自适应)
// trayMotion:空闲时轨道变淡、火箭前探、尾焰变长;有进行中的事情时轨道恢复高亮并转动;点击另播一段。只在 macOS 上动。

import { app, BrowserWindow, Menu, Tray, nativeImage, systemPreferences } from 'electron'
import { join } from 'node:path'
import { APP_NAME } from '../../../shared/constants'
import type { Language } from '../../../shared/settings'
import { createTrayMotion, type TrayPose } from '../tray-motion'
import type { SettingsApplier, TrayController } from '../types'

const FRAME_NAMES = [
  ...Array.from({ length: 8 }, (_, i) => `idle-${String(i).padStart(2, '0')}`),
  ...Array.from({ length: 12 }, (_, i) => `loop-${String(i).padStart(2, '0')}`),
  ...Array.from({ length: 8 }, (_, i) => `click-${String(i).padStart(2, '0')}`),
  'held'
]

function frameName(pose: TrayPose): string {
  if (pose.image === 'idle') return `idle-${String(pose.index).padStart(2, '0')}`
  if (pose.image === 'loop') return `loop-${String(pose.index).padStart(2, '0')}`
  if (pose.image === 'click') return `click-${String(pose.index).padStart(2, '0')}`
  if (pose.image === 'held') return 'held'
  return 'loop-00'
}

function reducedMotion(): boolean {
  try {
    return systemPreferences.getAnimationSettings().prefersReducedMotion
  } catch {
    return false
  }
}

export function createTrayController(deps: {
  logoDir(): string
  getWindow(): BrowserWindow | null
  /** 唤起主窗口:**必须**走 main 的显示门控(启动未就绪时不会露出未绘制的窗口底色) */
  revealWindow(): void
  /** 快速便签小窗(菜单栏常驻时唯一的兜底入口;快捷键可能被别的应用占用) */
  openQuickNote?(): void
  language?(): Language
}): TrayController {
  let tray: Tray | null = null
  let count = 0
  // 初值与 DEFAULT_SETTINGS.menubarBadge 对齐(角标默认关);applier 启动时会用设置值刷新
  let badgeEnabled = false
  // applier 紧接着会用设置值调用 setMotion。先关着，避免设置是关时先动一下。
  let motionWanted = false
  let activity = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  let shown = ''
  const motion = createTrayMotion()
  const frames = new Map<string, Electron.NativeImage>()

  const reveal = (): void => deps.revealWindow()

  function motionActive(): boolean {
    return tray !== null && motionWanted && process.platform === 'darwin'
  }

  function syncTitle(): void {
    const title = badgeEnabled && count > 0 ? String(count) : ''
    tray?.setTitle(title)
    console.log(`[tray] title="${title}"`)
  }

  function syncTip(): void {
    if (!tray) return
    // 动画关掉后不再计数，提示也回到应用名，免得停在旧的活动数上。
    if (!motionActive() || activity <= 0) {
      tray.setToolTip(APP_NAME)
      return
    }
    const en = deps.language?.() === 'en-US'
    tray.setToolTip(en ? `${APP_NAME} · ${activity} running` : `${APP_NAME} · ${activity} 项进行中`)
  }

  function loadFrames(): void {
    if (frames.size > 0) return
    const dir = join(deps.logoDir(), 'tray')
    for (const name of FRAME_NAMES) {
      const icon = nativeImage.createFromPath(join(dir, `${name}.png`))
      icon.setTemplateImage(true)
      frames.set(name, icon)
    }
  }

  function show(pose: TrayPose): void {
    if (!tray) return
    const name = frameName(pose)
    if (name === shown) return
    const icon = frames.get(name) ?? frames.get('loop-00')
    if (!icon) return
    tray.setImage(icon)
    shown = name
  }

  function clearTimer(): void {
    if (timer) clearTimeout(timer)
    timer = null
  }

  function schedule(): void {
    clearTimer()
    if (!tray) return
    const now = Date.now()
    motion.setReduced(reducedMotion(), now)
    const step = motion.step(now)
    show(step.pose)
    const wait = step.wakeIn
    if (wait === null) return
    timer = setTimeout(schedule, wait)
  }

  function syncMotion(): void {
    const active = motionActive()
    motion.setEnabled(active, Date.now())
    if (active) {
      loadFrames()
      motion.setActivity(activity, Date.now())
      schedule()
    } else {
      clearTimer()
      shown = ''
      if (tray) {
        const icon = nativeImage.createFromPath(join(deps.logoDir(), 'iconTemplate.png'))
        icon.setTemplateImage(true)
        tray.setImage(icon)
      }
    }
    syncTip()
  }

  return {
    ensure(visible) {
      if (!visible) {
        if (tray) console.log('[tray] destroyed')
        clearTimer()
        tray?.destroy()
        tray = null
        shown = ''
        motion.setEnabled(false, Date.now())
        return
      }
      if (tray) return
      const icon = nativeImage.createFromPath(join(deps.logoDir(), 'iconTemplate.png'))
      icon.setTemplateImage(true)
      tray = new Tray(icon)
      tray.setToolTip(APP_NAME)
      // 左键留给点击动画和切换窗口。菜单挂在右键上，否则同一次左键会把菜单盖在转动上面。
      const menu = Menu.buildFromTemplate([
          {
            label: `显示 ${APP_NAME}`,
            click: () => {
              reveal()
            }
          },
          ...(deps.openQuickNote
            ? [
                {
                  label: '快速便签',
                  click: () => deps.openQuickNote?.()
                }
              ]
            : []),
          { type: 'separator' as const },
          {
            label: '退出',
            click: () => {
              app.quit()
            }
          }
        ])
      tray.on('right-click', () => {
        tray?.popUpContextMenu(menu)
      })
      tray.on('click', () => {
        if (motionActive()) {
          motion.click(Date.now())
          schedule()
        }
        const win = deps.getWindow()
        if (win?.isVisible()) {
          win.hide()
        } else {
          reveal()
        }
      })
      syncTitle()
      syncTip()
      syncMotion()
    },
    setBadgeCount(n) {
      count = n
      syncTitle()
    },
    refreshBadge(enabled) {
      badgeEnabled = enabled
      syncTitle()
    },
    setMotion(enabled) {
      motionWanted = enabled
      syncMotion()
    },
    setActivity(n) {
      activity = Math.max(0, Math.floor(n))
      syncTip()
      if (!motionActive()) return
      motion.setActivity(activity, Date.now())
      schedule()
    },
    motionActive,
    get badgeCount() {
      return count
    }
  }
}

export function createTrayApplier(): SettingsApplier {
  return {
    key: 'tray',
    apply(s, _prev, ctx) {
      ctx.tray.ensure(s.trayVisible)
      ctx.tray.refreshBadge(s.menubarBadge)
      ctx.tray.setMotion(s.trayMotion)
    }
  }
}

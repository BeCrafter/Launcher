// 菜单栏图标动画的状态机。不读时钟、不碰 Electron,由调用方把当前时间传进来。
// 空闲时不要求唤醒;有任务时按圈推进;点击另播一段,播完回到当时该显示的那一帧。

export const TRAY_SHOW_DELAY_MS = 300
export const TRAY_HOLD_MS = 2000
export const TRAY_LOOP_FRAMES = 12
export const TRAY_CLICK_FRAMES = 8
export const TRAY_CLICK_FRAME_MS = 60

export function trayPaceMs(activity: number): number {
  // 12 帧一圈。一个任务约 2 秒；再多也别快过 1.2 秒，菜单栏里转太快会抢眼。
  if (activity >= 4) return 100
  if (activity >= 2) return 133
  return 167
}

export type TrayPose =
  | { image: 'idle' }
  | { image: 'loop'; index: number }
  | { image: 'click'; index: number }
  | { image: 'held' }

type Mode = 'idle' | 'pending' | 'spin' | 'held'

export interface TrayMotionStep {
  pose: TrayPose
  /** 距下一次需要 step 的毫秒数。null = 现在没有帧定时器。 */
  wakeIn: number | null
}

export interface TrayMotion {
  setEnabled(on: boolean, now: number): void
  setReduced(on: boolean, now: number): void
  setActivity(count: number, now: number): void
  click(now: number): void
  step(now: number): TrayMotionStep
}

export function createTrayMotion(): TrayMotion {
  let enabled = false
  let reducedWanted = false
  let reducedActive = false
  let activity = 0
  let mode: Mode = 'idle'
  let pendingAt = 0
  let quietAt: number | null = null
  let finishing = false
  let loopIndex = 0
  let loopPace = trayPaceMs(1)
  let loopAt = 0
  let clickIndex: number | null = null
  let clickAt = 0

  function beginBusy(now: number): void {
    quietAt = null
    finishing = false
    reducedActive = reducedWanted
    if (reducedActive) {
      mode = 'held'
      return
    }
    mode = 'spin'
    loopIndex = 0
    loopPace = trayPaceMs(Math.max(1, activity))
    loopAt = now
  }

  function goIdle(): void {
    mode = 'idle'
    quietAt = null
    finishing = false
    loopIndex = 0
  }

  function advance(now: number): void {
    if (!enabled) return

    if (mode === 'pending' && activity > 0 && now - pendingAt >= TRAY_SHOW_DELAY_MS) beginBusy(now)

    if (mode === 'spin') {
      while (now - loopAt >= loopPace) {
        loopAt += loopPace
        loopIndex = (loopIndex + 1) % TRAY_LOOP_FRAMES
        if (loopIndex !== 0) continue
        // 一圈结束。节奏和「减少动态效果」只在这里重取。
        reducedActive = reducedWanted
        if (activity <= 0 && quietAt !== null && now - quietAt >= TRAY_HOLD_MS) finishing = true
        if (finishing && activity <= 0) {
          goIdle()
          break
        }
        if (reducedActive) {
          mode = 'held'
          break
        }
        loopPace = trayPaceMs(Math.max(1, activity))
      }
    }

    if (mode === 'held') {
      reducedActive = reducedWanted
      if (!reducedActive && activity > 0) beginBusy(now)
      else if (activity <= 0 && quietAt !== null && now - quietAt >= TRAY_HOLD_MS) goIdle()
    }

    if (clickIndex !== null) {
      while (clickIndex !== null && now - clickAt >= TRAY_CLICK_FRAME_MS) {
        clickAt += TRAY_CLICK_FRAME_MS
        clickIndex += 1
        if (clickIndex >= TRAY_CLICK_FRAMES) clickIndex = null
      }
    }
  }

  function pose(): TrayPose {
    if (!enabled) return { image: 'idle' }
    if (clickIndex !== null) return { image: 'click', index: clickIndex }
    if (mode === 'held') return { image: 'held' }
    if (mode === 'spin') return { image: 'loop', index: loopIndex }
    return { image: 'idle' }
  }

  function wakeIn(now: number): number | null {
    if (!enabled) return null
    const waits: number[] = []
    if (mode === 'pending' && activity > 0) waits.push(TRAY_SHOW_DELAY_MS - (now - pendingAt))
    if (mode === 'spin') waits.push(loopPace - (now - loopAt))
    if ((mode === 'spin' || mode === 'held') && activity <= 0 && quietAt !== null && !finishing) {
      waits.push(TRAY_HOLD_MS - (now - quietAt))
    }
    if (clickIndex !== null) waits.push(TRAY_CLICK_FRAME_MS - (now - clickAt))
    if (waits.length === 0) return null
    return Math.max(0, Math.min(...waits))
  }

  return {
    setEnabled(on, now) {
      enabled = on
      if (!on) {
        goIdle()
        clickIndex = null
        activity = 0
      } else if (activity > 0 && mode === 'idle') {
        mode = 'pending'
        pendingAt = now
      }
    },
    setReduced(on) {
      reducedWanted = on
    },
    setActivity(count, now) {
      const next = Math.max(0, Math.floor(count))
      const was = activity
      activity = next
      if (!enabled) return
      if (next > 0) {
        quietAt = null
        finishing = false
        // 固定姿势还在时，任务又回来了，不必再等 300ms，也不闪回静止图。
        if (mode === 'held') return
        if (was <= 0 && mode === 'idle') {
          mode = 'pending'
          pendingAt = now
        }
        return
      }
      if (mode === 'pending') {
        mode = 'idle'
        return
      }
      if ((mode === 'spin' || mode === 'held') && quietAt === null) quietAt = now
    },
    click(now) {
      if (!enabled || reducedWanted) return
      clickIndex = 0
      clickAt = now
    },
    step(now) {
      advance(now)
      return { pose: pose(), wakeIn: wakeIn(now) }
    }
  }
}

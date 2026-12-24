import { describe, expect, it } from 'vitest'
import {
  TRAY_CLICK_FRAME_MS,
  TRAY_HOLD_MS,
  TRAY_IDLE_FRAME_MS,
  TRAY_SHOW_DELAY_MS,
  createTrayMotion,
  trayPaceMs
} from './tray-motion'

function boot() {
  const motion = createTrayMotion()
  motion.setEnabled(true, 0)
  return motion
}

describe('tray motion', () => {
  it('空闲时轨道不转，尾焰按自己的节奏换帧', () => {
    const motion = boot()
    const start = motion.step(0)
    expect(start.pose).toEqual({ image: 'idle', index: 0 })
    expect(start.wakeIn).toBe(TRAY_IDLE_FRAME_MS)
    expect(motion.step(TRAY_IDLE_FRAME_MS).pose).toEqual({ image: 'idle', index: 1 })
  })

  it('不到 300ms 的活动不开始转循环，但播一段短动画', () => {
    const motion = boot()
    motion.setActivity(1, 0)
    expect(motion.step(0).pose.image).toBe('idle')
    motion.setActivity(0, 200)
    const step = motion.step(200)
    expect(step.pose).toEqual({ image: 'click', index: 0 })
    expect(motion.step(200 + TRAY_CLICK_FRAME_MS * 8).pose.image).toBe('idle')
    expect(motion.step(TRAY_SHOW_DELAY_MS + TRAY_CLICK_FRAME_MS * 8).pose.image).toBe('idle')
  })

  it('活动持续超过 300ms 后开始转，并按当前节奏给出下一帧', () => {
    const motion = boot()
    motion.setActivity(1, 0)
    const started = motion.step(TRAY_SHOW_DELAY_MS)
    expect(started.pose).toEqual({ image: 'loop', index: 0 })
    expect(started.wakeIn).toBe(trayPaceMs(1))
    expect(motion.step(TRAY_SHOW_DELAY_MS + trayPaceMs(1)).pose).toEqual({ image: 'loop', index: 1 })
  })

  it('节奏只在一圈开始时改，不在一圈中途变速', () => {
    const motion = boot()
    motion.setActivity(1, 0)
    motion.step(TRAY_SHOW_DELAY_MS)
    motion.setActivity(4, TRAY_SHOW_DELAY_MS + 10)
    const mid = motion.step(TRAY_SHOW_DELAY_MS + trayPaceMs(1))
    expect(mid.pose).toEqual({ image: 'loop', index: 1 })
    expect(mid.wakeIn).toBe(trayPaceMs(1))
    const cycle = TRAY_SHOW_DELAY_MS + trayPaceMs(1) * 12
    const wrapped = motion.step(cycle)
    expect(wrapped.pose).toEqual({ image: 'loop', index: 0 })
    expect(wrapped.wakeIn).toBe(trayPaceMs(4))
  })

  it('活动结束后继续转 2 秒，再把这一圈转完，回到尾焰伸缩', () => {
    const motion = boot()
    motion.setActivity(1, 0)
    const start = TRAY_SHOW_DELAY_MS
    motion.step(start)
    const pace = trayPaceMs(1)
    motion.step(start + pace * 3)
    motion.setActivity(0, start + pace * 3)
    const during = motion.step(start + pace * 3 + TRAY_HOLD_MS - 1)
    expect(during.pose.image).toBe('loop')
    const afterHold = start + pace * 3 + TRAY_HOLD_MS
    const finishing = motion.step(afterHold)
    expect(finishing.pose.image).toBe('loop')
    const end = motion.step(start + pace * 24)
    expect(end.pose).toEqual({ image: 'idle', index: 0 })
    expect(end.wakeIn).toBe(TRAY_IDLE_FRAME_MS)
  })

  it('减少动态效果时空闲保持静止，有活动时只换固定姿势，点击也不播动画', () => {
    const motion = boot()
    motion.setReduced(true, 0)
    expect(motion.step(0).pose).toEqual({ image: 'still' })
    motion.setActivity(2, 0)
    expect(motion.step(TRAY_SHOW_DELAY_MS - 1).pose).toEqual({ image: 'still' })
    const held = motion.step(TRAY_SHOW_DELAY_MS)
    expect(held.pose).toEqual({ image: 'held' })
    motion.click(TRAY_SHOW_DELAY_MS + 10)
    expect(motion.step(TRAY_SHOW_DELAY_MS + 10).pose).toEqual({ image: 'held' })
    motion.setActivity(0, TRAY_SHOW_DELAY_MS + 20)
    expect(motion.step(TRAY_SHOW_DELAY_MS + 20 + TRAY_HOLD_MS).pose).toEqual({ image: 'still' })
  })

  it('循环中途打开减少动态效果，这一圈转完再停到固定姿势', () => {
    const motion = boot()
    motion.setActivity(1, 0)
    const start = TRAY_SHOW_DELAY_MS
    motion.step(start)
    motion.setReduced(true, start + 10)
    const pace = trayPaceMs(1)
    expect(motion.step(start + pace).pose).toEqual({ image: 'loop', index: 1 })
    expect(motion.step(start + pace * 12).pose).toEqual({ image: 'held' })
  })

  it('点击动画盖住循环，播完回到循环的当前帧', () => {
    const motion = boot()
    motion.setActivity(1, 0)
    const start = TRAY_SHOW_DELAY_MS
    motion.step(start)
    const pace = trayPaceMs(1)
    motion.step(start + pace * 2)
    motion.click(start + pace * 2)
    expect(motion.step(start + pace * 2).pose).toEqual({ image: 'click', index: 0 })
    const later = start + pace * 2 + TRAY_CLICK_FRAME_MS * 3
    expect(motion.step(later).pose).toEqual({ image: 'click', index: 3 })
    const clickMs = TRAY_CLICK_FRAME_MS * 8
    const done = motion.step(start + pace * 2 + clickMs)
    expect(done.pose).toEqual({ image: 'loop', index: (2 + Math.floor(clickMs / pace)) % 12 })
  })

  it('一个任务大约 2 秒一圈，再多也不快过 1.2 秒一圈', () => {
    expect(trayPaceMs(1) * 12).toBeGreaterThanOrEqual(1900)
    expect(trayPaceMs(1) * 12).toBeLessThanOrEqual(2100)
    expect(trayPaceMs(2) * 12).toBeGreaterThan(trayPaceMs(4) * 12)
    expect(trayPaceMs(4) * 12).toBe(1200)
  })

  it('关掉后不再要求唤醒，点击也不换图', () => {
    const motion = boot()
    motion.setActivity(3, 0)
    motion.step(TRAY_SHOW_DELAY_MS)
    motion.setEnabled(false, TRAY_SHOW_DELAY_MS + 10)
    motion.click(TRAY_SHOW_DELAY_MS + 20)
    const step = motion.step(TRAY_SHOW_DELAY_MS + 20)
    expect(step.pose).toEqual({ image: 'still' })
    expect(step.wakeIn).toBeNull()
  })
})

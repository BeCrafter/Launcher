// 快速便签收起 / 展开的时长与缓动。主进程逐帧改窗口尺寸,
// 渲染层用同一个时长做 CSS 过渡;两边各取所需,数值只在这里定义。

export const QUICK_NOTE_MOTION_MS = 200

/** easeOutCubic。CSS 侧用近似曲线 cubic-bezier(.22,.61,.36,1) */
export function quickNoteMotionEase(t: number): number {
  const clamped = Math.min(1, Math.max(0, t))
  return 1 - (1 - clamped) ** 3
}

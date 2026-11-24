// 端到端静默跑法。只在 LAUNCHER_E2E_QUIET=1 时生效,正常启动不走这里。
//
// 鼠标和键盘本来就由 CDP 注入渲染进程,不需要窗口成为前台。
// 不能靠「挪到屏幕外面」:macOS 会把完全离屏的窗口拽回来,多屏时一块屏的右边
// 就是另一块屏。露出时把窗口缩到 1×1、去掉阴影、透明度打到 0、点击穿透、不可聚焦。
// setBounds 改的是窗口外框,不改页面视口;CDP 截图和 getBoundingClientRect 仍是原尺寸。
// 窗口透明度不参与渲染帧;isVisible() 仍为 true,用例里「窗口还在不在」的判断不用改。
// 页面是否有焦点由 CDP 的焦点仿真负责。

export function e2eQuiet(): boolean {
  return process.env['LAUNCHER_E2E_QUIET'] === '1'
}

export interface QuietWindow {
  isDestroyed(): boolean
  getBounds(): { x: number; y: number; width: number; height: number }
  /** 主窗口和便签都有最小尺寸,不放开的话 setBounds(1, 1) 会被夹回 700×450 / 380×148。 */
  setMinimumSize(width: number, height: number): void
  setBounds(bounds: { x: number; y: number; width: number; height: number }): void
  setHasShadow(hasShadow: boolean): void
  setOpacity(opacity: number): void
  setIgnoreMouseEvents(ignore: boolean): void
  /** macOS 上 showInactive 仍可能把应用激活。禁止激活后,点击穿透的透明窗口点不回来。 */
  setFocusable(focusable: boolean): void
  showInactive(): void
}

/** 把窗口露出来,但不成为前台、不抢键盘、不占可见面积。 */
export function revealWithoutFocus(target: QuietWindow): void {
  if (target.isDestroyed()) return
  const bounds = target.getBounds()
  target.setMinimumSize(1, 1)
  target.setBounds({ x: bounds.x, y: bounds.y, width: 1, height: 1 })
  if (target.isDestroyed()) return
  target.setHasShadow(false)
  target.setOpacity(0)
  target.setIgnoreMouseEvents(true)
  target.setFocusable(false)
  target.showInactive()
}

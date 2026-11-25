// 快速便签窗口控制器:快捷键的注册 / 注销 / 失败兜底。
//
// 全局快捷键是系统级的,E2E 触发不到;这里用桩把 register/unregister 钉住。
// 窗口本身不在这里建 —— 单测环境没有 Electron,open() 会走到未 mock 的 BrowserWindow。

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const registered = new Set<string>()
let rejectNext: string | null = null
let throwNext = false

type RecordedCall = { method: string; args: unknown[] }

// vi.mock 的工厂会被提到文件顶部,记录用的数组只能从 hoisted 里拿
const harness = vi.hoisted(() => ({
  windows: [] as Array<{ calls: Array<{ method: string; args: unknown[] }> }>
}))

vi.mock('electron', () => ({
  globalShortcut: {
    register: (accelerator: string, _handler: () => void): boolean => {
      if (throwNext) {
        throwNext = false
        throw new Error('bad accelerator')
      }
      if (rejectNext === accelerator) {
        rejectNext = null
        return false
      }
      registered.add(accelerator)
      return true
    },
    unregister: (accelerator: string): void => {
      registered.delete(accelerator)
    }
  },
  nativeTheme: {
    on: () => {},
    removeListener: () => {},
    shouldUseDarkColors: false
  },
  // 建窗行为(置顶 / 跨空间 / 显示)在这里按调用记录,钉便签的回归点靠它断言
  BrowserWindow: class FakeWindow {
    static byContents = new Map<unknown, FakeWindow>()
    calls: RecordedCall[] = []
    opts: Record<string, unknown>
    destroyed = false
    resizable: boolean
    contentWidth: number
    contentHeight: number
    x = 100
    y = 100
    min: [number, number] | null = null
    max: [number, number] | null = null
    listeners = new Map<string, Array<(...args: never[]) => void>>()
    webContents = {
      isLoading: () => false,
      setWindowOpenHandler: () => {},
      on: () => {},
      once: () => {},
      send: () => {},
      isDestroyed: () => false,
      // 静默跑改布局视口要走 CDP;这里桩成永不 attach、命令直接成功
      debugger: {
        isAttached: () => true,
        attach: () => {},
        sendCommand: () => Promise.resolve({})
      }
    }
    constructor(opts?: Record<string, unknown>) {
      this.opts = opts ?? {}
      this.resizable = (opts?.['resizable'] as boolean | undefined) ?? true
      this.contentWidth = (opts?.['width'] as number | undefined) ?? 380
      this.contentHeight = (opts?.['height'] as number | undefined) ?? 232
      FakeWindow.byContents.set(this.webContents, this)
      harness.windows.push(this)
    }
    static fromWebContents(contents: unknown): FakeWindow | null {
      return FakeWindow.byContents.get(contents) ?? null
    }
    private record(method: string, ...args: unknown[]): void {
      this.calls.push({ method, args })
    }
    setAlwaysOnTop(...args: unknown[]): void {
      this.record('setAlwaysOnTop', ...args)
    }
    setVisibleOnAllWorkspaces(...args: unknown[]): void {
      this.record('setVisibleOnAllWorkspaces', ...args)
    }
    show(): void {
      this.record('show')
    }
    focus(): void {
      this.record('focus')
    }
    hide(): void {
      this.record('hide')
    }
    destroy(): void {
      this.destroyed = true
      this.record('destroy')
    }
    isDestroyed(): boolean {
      return this.destroyed
    }
    isVisible(): boolean {
      return !this.destroyed
    }
    on(event: string, listener: (...args: never[]) => void): void {
      const list = this.listeners.get(event) ?? []
      list.push(listener)
      this.listeners.set(event, list)
    }
    once(): void {}
    emit(event: string, ...args: unknown[]): void {
      for (const listener of this.listeners.get(event) ?? []) {
        ;(listener as (...rest: unknown[]) => void)(...args)
      }
    }
    loadFile(): Promise<void> {
      return Promise.resolve()
    }
    loadURL(): Promise<void> {
      return Promise.resolve()
    }
    setBackgroundColor(): void {
      this.record('setBackgroundColor')
    }
    setOpacity(value: number): void {
      this.record('setOpacity', value)
    }
    setHasShadow(value: boolean): void {
      this.record('setHasShadow', value)
    }
    setIgnoreMouseEvents(value: boolean): void {
      this.record('setIgnoreMouseEvents', value)
    }
    setFocusable(value: boolean): void {
      this.record('setFocusable', value)
    }
    showInactive(): void {
      this.record('showInactive')
    }
    getPosition(): [number, number] {
      return [this.x, this.y]
    }
    setPosition(x: number, y: number): void {
      this.x = x
      this.y = y
      this.record('setPosition', x, y)
    }
    getBounds(): { x: number; y: number; width: number; height: number } {
      return { x: this.x, y: this.y, width: this.contentWidth, height: this.contentHeight }
    }
    setBounds(bounds: { x: number; y: number; width: number; height: number }): void {
      this.x = bounds.x
      this.y = bounds.y
      this.contentWidth = bounds.width
      this.contentHeight = bounds.height
      this.record('setBounds', bounds)
    }
    setResizable(value: boolean): void {
      this.resizable = value
      this.record('setResizable', value)
    }
    isResizable(): boolean {
      return this.resizable
    }
    setMinimumSize(width: number, height: number): void {
      this.min = [width, height]
      this.record('setMinimumSize', width, height)
    }
    setMaximumSize(width: number, height: number): void {
      this.max = [width, height]
      this.record('setMaximumSize', width, height)
    }
    setContentSize(width: number, height: number): void {
      this.contentWidth = width
      this.contentHeight = height
      this.record('setContentSize', width, height)
    }
    getContentSize(): [number, number] {
      return [this.contentWidth, this.contentHeight]
    }
  },
  screen: {
    getCursorScreenPoint: () => ({ x: 100, y: 100 }),
    getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } })
  }
}))

const { createQuickNoteWindow } = await import('./quick-note-window')

function controller() {
  const logs: string[] = []
  const ctl = createQuickNoteWindow({
    getSettingsJson: () => '{}',
    log: (message) => logs.push(message)
  })
  return { ctl, logs }
}

describe('快速便签快捷键', () => {
  const previousQuiet = process.env['LAUNCHER_E2E_QUIET']
  beforeEach(() => {
    registered.clear()
    rejectNext = null
    throwNext = false
    delete process.env['LAUNCHER_E2E_QUIET']
  })
  afterEach(() => {
    if (previousQuiet === undefined) delete process.env['LAUNCHER_E2E_QUIET']
    else process.env['LAUNCHER_E2E_QUIET'] = previousQuiet
  })

  it('启用时注册,重复应用同一快捷键不重复注册', () => {
    const { ctl } = controller()
    ctl.applyShortcut(true, 'CommandOrControl+Alt+N')
    ctl.applyShortcut(true, 'CommandOrControl+Alt+N')
    expect([...registered]).toEqual(['CommandOrControl+Alt+N'])
    expect(ctl.registeredShortcut()).toBe('CommandOrControl+Alt+N')
    ctl.dispose()
  })

  it('换快捷键时先注销旧的', () => {
    const { ctl } = controller()
    ctl.applyShortcut(true, 'CommandOrControl+Alt+N')
    ctl.applyShortcut(true, 'CommandOrControl+Shift+N')
    expect([...registered]).toEqual(['CommandOrControl+Shift+N'])
    ctl.dispose()
  })

  it('关闭开关或空串时注销且不再注册', () => {
    const { ctl } = controller()
    ctl.applyShortcut(true, 'CommandOrControl+Alt+N')
    ctl.applyShortcut(false, 'CommandOrControl+Alt+N')
    expect(registered.size).toBe(0)
    expect(ctl.registeredShortcut()).toBeNull()
    ctl.applyShortcut(true, '   ')
    expect(registered.size).toBe(0)
    ctl.dispose()
  })

  it('注册被拒只记日志,不抛错', () => {
    const { ctl, logs } = controller()
    rejectNext = 'CommandOrControl+Alt+N'
    expect(() => ctl.applyShortcut(true, 'CommandOrControl+Alt+N')).not.toThrow()
    expect(ctl.registeredShortcut()).toBeNull()
    expect(logs.some((line) => line.includes('注册失败'))).toBe(true)
    ctl.dispose()
  })

  it('非法 accelerator 抛错被吃掉', () => {
    const { ctl, logs } = controller()
    throwNext = true
    expect(() => ctl.applyShortcut(true, 'not a shortcut')).not.toThrow()
    expect(ctl.registeredShortcut()).toBeNull()
    expect(logs.some((line) => line.includes('注册异常'))).toBe(true)
    ctl.dispose()
  })

  it('静默验收不注册快捷键,避免占用用户的组合键', () => {
    process.env['LAUNCHER_E2E_QUIET'] = '1'
    const { ctl } = controller()
    ctl.applyShortcut(true, 'CommandOrControl+Alt+N')
    expect(registered.size).toBe(0)
    expect(ctl.registeredShortcut()).toBeNull()
    ctl.dispose()
  })

  it('dispose 注销快捷键', () => {
    const { ctl } = controller()
    ctl.applyShortcut(true, 'CommandOrControl+Alt+N')
    ctl.dispose()
    expect(registered.size).toBe(0)
    expect(ctl.registeredShortcut()).toBeNull()
  })
})

describe('快速便签钉到桌面', () => {
  const previousQuiet = process.env['LAUNCHER_E2E_QUIET']
  beforeEach(() => {
    harness.windows.length = 0
    delete process.env['LAUNCHER_E2E_QUIET']
  })
  afterEach(() => {
    if (previousQuiet === undefined) delete process.env['LAUNCHER_E2E_QUIET']
    else process.env['LAUNCHER_E2E_QUIET'] = previousQuiet
  })

  // 回归:setVisibleOnAllWorkspaces 不带 skipTransformProcessType 时,
  // Electron 会把进程切成 UIElementApplication —— Dock 图标和 Cmd+Tab 一起消失
  it('置顶并跨空间可见,但不切换进程类型', () => {
    const { ctl } = controller()
    ctl.pin({ id: '便签/甲', revision: 'r1', text: '甲的正文' })
    const win = harness.windows.at(-1)
    expect(win).toBeDefined()
    const methods = win?.calls.map((call) => call.method) ?? []
    expect(methods).toContain('show')
    expect(methods).toContain('focus')
    expect(win?.calls).toContainEqual({ method: 'setAlwaysOnTop', args: [true, 'floating'] })
    expect(win?.calls).toContainEqual({
      method: 'setVisibleOnAllWorkspaces',
      args: [true, { visibleOnFullScreen: true, skipTransformProcessType: true }]
    })
    ctl.dispose()
  })

  it('从卡片墙取消钉住会销毁那一张窗;没在桌面上的返回 false', () => {
    const { ctl } = controller()
    ctl.pin({ id: '便签/甲', revision: 'r1', text: '甲的正文' })
    expect(ctl.openIds()).toEqual(['便签/甲'])
    const win = harness.windows.at(-1)
    expect(ctl.unpin('便签/甲')).toBe(true)
    expect(win?.calls.map((call) => call.method)).toContain('destroy')
    expect(ctl.openIds()).toEqual([])
    expect(ctl.unpin('便签/乙')).toBe(false)
    ctl.dispose()
  })
})

interface FakeWin {
  calls: RecordedCall[]
  opts: Record<string, unknown>
  webContents: unknown
  resizable: boolean
  contentWidth: number
  contentHeight: number
  x: number
  y: number
  emit: (event: string, ...args: unknown[]) => void
}

function lastWindow(): FakeWin {
  const win = harness.windows.at(-1) as unknown as FakeWin | undefined
  if (win === undefined) throw new Error('没有建窗')
  return win
}

describe('快速便签收起后锁死尺寸', () => {
  const previousQuiet = process.env['LAUNCHER_E2E_QUIET']
  beforeEach(() => {
    harness.windows.length = 0
    delete process.env['LAUNCHER_E2E_QUIET']
    // 收起 / 展开是分帧的;单测把 16ms 帧用假定时器推完
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
    if (previousQuiet === undefined) delete process.env['LAUNCHER_E2E_QUIET']
    else process.env['LAUNCHER_E2E_QUIET'] = previousQuiet
  })

  // 回归:macOS 无边框窗不认 setResizable(false),收起的条还能被拉高。
  // 收起时把 min/max 夹到同一个数,展开再松开;形变走逐帧 setBounds
  it('收起时逐帧缩到 300×26,终帧锁死 min/max,展开后恢复原尺寸', () => {
    const { ctl } = controller()
    ctl.pin({ id: '便签/甲', revision: 'r1', text: '甲的正文' })
    const win = lastWindow()
    const sender = win.webContents as never
    expect(ctl.frame(sender)).toMatchObject({ width: 380, height: 232, collapsed: false, resizable: true })
    const startX = win.x
    const startY = win.y
    win.calls.length = 0

    const folded = ctl.setCollapsed(sender, true)
    // 返回值立即是终值,帧内几何慢慢追
    expect(folded).toMatchObject({ width: 300, height: 26, collapsed: true, resizable: false })
    // 展开态的 min 380×148 会夹住收缩,必须先把下界放开,再开始 setBounds
    const releaseMin = win.calls.findIndex(
      (call) => call.method === 'setMinimumSize' && call.args[0] === 1 && call.args[1] === 1
    )
    const firstBounds = win.calls.findIndex((call) => call.method === 'setBounds')
    expect(releaseMin).toBeGreaterThanOrEqual(0)
    expect(firstBounds).toBeGreaterThan(releaseMin)

    vi.advanceTimersByTime(100)
    expect(win.contentWidth).toBeGreaterThan(300)
    expect(win.contentWidth).toBeLessThan(380)
    expect(win.contentHeight).toBeGreaterThan(26)
    expect(win.contentHeight).toBeLessThan(232)
    expect(win.x).toBeGreaterThan(startX)
    expect(win.x).toBeLessThan(startX + 80)

    vi.advanceTimersByTime(200)
    expect(win.calls).toContainEqual({ method: 'setMaximumSize', args: [300, 26] })
    expect(win.calls).toContainEqual({ method: 'setMinimumSize', args: [300, 26] })
    expect(win.calls).toContainEqual({ method: 'setBounds', args: [{ x: startX + 80, y: startY, width: 300, height: 26 }] })
    expect(win.calls).toContainEqual({ method: 'setResizable', args: [false] })
    expect([win.contentWidth, win.contentHeight]).toEqual([300, 26])
    // 右缘不动:收起条比展开窗窄,左边距窗原点右移 80
    expect(win.x).toBe(startX + 80)

    const opened = ctl.setCollapsed(sender, false)
    expect(opened).toMatchObject({ width: 380, height: 232, collapsed: false, resizable: true })
    // 收起态的 max 300×26 会夹住展开,先放开上界
    expect(win.calls).toContainEqual({ method: 'setMaximumSize', args: [10000, 10000] })
    vi.advanceTimersByTime(250)
    // macOS 上 setMaximumSize(0, 0) 不复位,展开必须显式放大上界
    expect(win.calls).toContainEqual({ method: 'setMinimumSize', args: [380, 148] })
    expect(win.calls).toContainEqual({ method: 'setResizable', args: [true] })
    expect([win.contentWidth, win.contentHeight]).toEqual([380, 232])
    expect(win.x).toBe(startX)
    ctl.dispose()
  })

  // 回归:重复点收起会把 restoreSize 覆写成收起尺寸,展开就回不到原来的宽高
  it('重复收起是幂等的,展开仍回到最初的尺寸', () => {
    const { ctl } = controller()
    ctl.pin({ id: '便签/甲', revision: 'r1', text: '甲的正文' })
    const win = lastWindow()
    const sender = win.webContents as never
    ctl.setCollapsed(sender, true)
    vi.advanceTimersByTime(250)
    expect(ctl.setCollapsed(sender, true)).toMatchObject({ width: 300, height: 26, collapsed: true })
    ctl.setCollapsed(sender, false)
    vi.advanceTimersByTime(250)
    expect(ctl.frame(sender)).toMatchObject({ width: 380, height: 232, collapsed: false })
    ctl.dispose()
  })

  it('动画中途反向:从当前实际尺寸接着走,最终仍回原尺寸,restore 不被污染', () => {
    const { ctl } = controller()
    ctl.pin({ id: '便签/甲', revision: 'r1', text: '甲的正文' })
    const win = lastWindow()
    const sender = win.webContents as never
    ctl.setCollapsed(sender, true)
    vi.advanceTimersByTime(80)
    // 还没收完就展开:起点是中间的宽高,目标仍是收起前记下的 380×232
    ctl.setCollapsed(sender, false)
    expect(ctl.frame(sender)).toMatchObject({ width: 380, height: 232, collapsed: false })
    vi.advanceTimersByTime(250)
    expect([win.contentWidth, win.contentHeight]).toEqual([380, 232])
    // 再收一次,仍然记回 380×232(不是中间的某个值)
    ctl.setCollapsed(sender, true)
    vi.advanceTimersByTime(250)
    expect(ctl.setCollapsed(sender, false)).toMatchObject({ width: 380, height: 232, collapsed: false })
    ctl.dispose()
  })

  it('隐藏时把未完成的形变落回目标尺寸,复用时不会被卡在中间高度', () => {
    const { ctl } = controller()
    // 未保存的草稿窗 hide 后会复用;钉住的窗是直接销毁,不走这条路
    ctl.open()
    const win = lastWindow()
    ctl.setCollapsed(win.webContents as never, true)
    vi.advanceTimersByTime(60)
    expect(win.contentHeight).toBeGreaterThan(26)
    ctl.hide(win.webContents as never)
    expect([win.contentWidth, win.contentHeight]).toEqual([300, 26])
    expect(win.calls).toContainEqual({ method: 'setBounds', args: [{ x: win.x, y: win.y, width: 300, height: 26 }] })
    ctl.dispose()
  })

  it('animate=false 或静默验收时一次到位,不产生形变帧', () => {
    const { ctl } = controller()
    ctl.pin({ id: '便签/甲', revision: 'r1', text: '甲的正文' })
    const win = lastWindow()
    const sender = win.webContents as never
    win.calls.length = 0
    expect(ctl.setCollapsed(sender, true, false)).toMatchObject({ width: 300, height: 26, collapsed: true })
    expect(win.calls).toContainEqual({ method: 'setContentSize', args: [300, 26] })
    expect(win.calls.some((call) => call.method === 'setBounds')).toBe(false)
    vi.advanceTimersByTime(300)
    expect(win.calls.some((call) => call.method === 'setBounds')).toBe(false)
    ctl.dispose()
  })

  it('构造的是透明窗:圆角交给 CSS,不交给 macOS', () => {
    const { ctl } = controller()
    ctl.pin({ id: '便签/甲', revision: 'r1', text: '甲的正文' })
    const win = lastWindow()
    expect(win.opts).toMatchObject({
      transparent: true,
      backgroundColor: '#00000000',
      roundedCorners: false,
      frame: false
    })
    // 不透明的窗口底色会把 CSS 圆角重新填成直角
    expect(win.calls.map((call) => call.method)).not.toContain('setBackgroundColor')
    ctl.dispose()
  })

  it('收起时用户拖边被 will-resize 拦下,展开后放行', () => {
    const { ctl } = controller()
    ctl.pin({ id: '便签/甲', revision: 'r1', text: '甲的正文' })
    const win = lastWindow()
    const sender = win.webContents as never
    ctl.setCollapsed(sender, true)

    let prevented = 0
    win.emit('will-resize', { preventDefault: () => (prevented += 1) }, { width: 420, height: 60 }, { edge: 'right' })
    expect(prevented).toBe(1)

    ctl.setCollapsed(sender, false)
    prevented = 0
    win.emit('will-resize', { preventDefault: () => (prevented += 1) }, { width: 420, height: 260 }, { edge: 'right' })
    expect(prevented).toBe(0)
    ctl.dispose()
  })

  it('某个系统版本绕过 min==max 时,resize 把尺寸拉回收起条', () => {
    const { ctl } = controller()
    ctl.pin({ id: '便签/甲', revision: 'r1', text: '甲的正文' })
    const win = lastWindow()
    const sender = win.webContents as never
    ctl.setCollapsed(sender, true)
    // 形变结束后兜底监听才接管;动画期间它必须让位给逐帧 setBounds
    vi.advanceTimersByTime(250)

    win.contentWidth = 460
    win.contentHeight = 90
    win.emit('resize')
    expect([win.contentWidth, win.contentHeight]).toEqual([300, 26])
    expect(win.calls.at(-1)).toEqual({ method: 'setContentSize', args: [300, 26] })
    ctl.dispose()
  })
})

describe('便签窗的不透明度', () => {
  const previousQuiet = process.env['LAUNCHER_E2E_QUIET']
  beforeEach(() => {
    harness.windows.length = 0
    delete process.env['LAUNCHER_E2E_QUIET']
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
    if (previousQuiet === undefined) delete process.env['LAUNCHER_E2E_QUIET']
    else process.env['LAUNCHER_E2E_QUIET'] = previousQuiet
  })

  function opacityCalls(win: FakeWin): number[] {
    return win.calls
      .filter((call) => call.method === 'setOpacity')
      .map((call) => call.args[0] as number)
  }

  it('收起静置按设置值 ×0.4 变淡,悬停和展开回到设置值', () => {
    const { ctl } = controller()
    ctl.pin({ id: '便签/甲', revision: 'r1', text: '甲的正文' })
    const win = lastWindow()
    const sender = win.webContents as never
    ctl.setChrome(sender, { opacity: 0.8 })
    expect(opacityCalls(win).at(-1)).toBe(0.8)

    ctl.setHover(sender, true)
    expect(ctl.frame(sender).opacity).toBe(0.8)
    ctl.setHover(sender, false)

    // 收起:目标值立即对外可见,窗口透明度等形变终帧再写
    expect(ctl.setCollapsed(sender, true).opacity).toBe(0.32)
    const during = opacityCalls(win).length
    // 形变期间渲染层按缩小的窗口重算悬停;这里只记状态,不和逐帧动画抢属性
    ctl.setHover(sender, true)
    expect(opacityCalls(win).length).toBe(during)
    vi.advanceTimersByTime(250)
    expect(ctl.frame(sender).opacity).toBe(0.8)
    expect(opacityCalls(win).at(-1)).toBe(0.8)

    ctl.setHover(sender, false)
    expect(opacityCalls(win).at(-1)).toBe(0.32)

    expect(ctl.setCollapsed(sender, false).opacity).toBe(0.8)
    vi.advanceTimersByTime(250)
    expect(opacityCalls(win).at(-1)).toBe(0.8)
    ctl.dispose()
  })

  it('展开时悬停不改透明度,同一目标值不重复写原生窗口', () => {
    const { ctl } = controller()
    ctl.pin({ id: '便签/甲', revision: 'r1', text: '甲的正文' })
    const win = lastWindow()
    const sender = win.webContents as never
    ctl.setChrome(sender, { opacity: 0.6 })
    const before = opacityCalls(win).length
    ctl.setHover(sender, true)
    ctl.setHover(sender, false)
    expect(opacityCalls(win).slice(before)).toEqual([])
    ctl.dispose()
  })

  it('相邻 0.01 各写一次,相同值只写一次', () => {
    const { ctl } = controller()
    ctl.pin({ id: '便签/甲', revision: 'r1', text: '甲的正文' })
    const win = lastWindow()
    const sender = win.webContents as never
    win.calls.length = 0
    ctl.setChrome(sender, { opacity: 0.8 })
    ctl.setChrome(sender, { opacity: 0.8 })
    expect(opacityCalls(win)).toEqual([0.8])
    ctl.setChrome(sender, { opacity: 0.81 })
    expect(opacityCalls(win)).toEqual([0.8, 0.81])
    ctl.dispose()
  })

  it('形变期间只记预览值,终帧只写最终有效透明度', () => {
    const { ctl } = controller()
    ctl.pin({ id: '便签/甲', revision: 'r1', text: '甲的正文' })
    const win = lastWindow()
    const sender = win.webContents as never
    ctl.setChrome(sender, { opacity: 0.8 })
    win.calls.length = 0
    ctl.setCollapsed(sender, true)
    // 拖动还没松手:形变期间不抢原生透明度
    ctl.setChrome(sender, { opacity: 0.9 })
    ctl.setChrome(sender, { opacity: 1 })
    expect(opacityCalls(win)).toEqual([])
    vi.advanceTimersByTime(250)
    // 收起且未悬停:1 × 0.4,只在终帧写一次
    expect(opacityCalls(win)).toEqual([0.4])
    expect(ctl.frame(sender).opacity).toBe(0.4)
    ctl.dispose()
  })

  it('静默验收一次 setOpacity 都不调,但仍按同一口径报目标值', () => {
    process.env['LAUNCHER_E2E_QUIET'] = '1'
    const { ctl } = controller()
    ctl.pin({ id: '便签/甲', revision: 'r1', text: '甲的正文' })
    const win = lastWindow()
    const sender = win.webContents as never
    // 静默露出本身会 setOpacity(0);只看这之后的透明度调用
    win.calls.length = 0
    ctl.setChrome(sender, { opacity: 0.8 })
    const folded = ctl.setCollapsed(sender, true)
    ctl.setHover(sender, true)
    ctl.setHover(sender, false)
    expect(folded.opacity).toBe(0.32)
    expect(ctl.frame(sender).opacity).toBe(0.32)
    expect(opacityCalls(win)).toEqual([])
    // 静默跑的外框恒为 1×1:形变帧一次都不能出现
    expect(win.calls.some((call) => call.method === 'setBounds')).toBe(false)
    ctl.dispose()
  })
})

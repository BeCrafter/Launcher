// 快速便签小窗:独立的置顶 BrowserWindow。
//
// 保存之后这张窗继续留在桌面上(置顶、所有空间都可见)。再按快捷键 / 再点入口,
// 是另一张新的;已经钉住的不会被收掉,也不会被拿去当空白稿复用。
// 还没保存的那张才是「收起后复用」:Esc 只是藏起来,草稿还在。
//
// 刻意**不**复用主窗口的渲染入口:主入口会跑完整 bootstrap(服务轮询、Agent 监听、
// 笔记 store …),第二个窗口再跑一遍会与主窗口争同一组「全局开关」。这里只加载
// quick-note.html 这一份轻量入口(见 renderer/src/quick-note.tsx)。
//
// 保存本身不在这里:拆标题/正文、选目录、广播 notes:changed 都在 ipc.ts 的
// quickNote:save handler 里 —— 本模块只负责窗口、快捷键与生命周期。

import { BrowserWindow, globalShortcut, nativeTheme, screen, type WebContents } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  IPC_EVENTS,
  type QuickNoteChrome,
  type QuickNoteFrameState,
  type QuickNotePinPayload,
  type QuickNoteMoveInput,
  type QuickNoteResizeInput
} from '../../shared/ipc'
import { QUICK_NOTE_OPACITY_DEFAULT, quickNoteEffectiveOpacity } from '../../shared/quick-note-appearance'
import { QUICK_NOTE_MOTION_MS, quickNoteMotionEase } from '../../shared/quick-note-motion'
import { applyQuietViewport, e2eQuiet, revealWithoutFocus } from './e2e-quiet'
import {
  QUICK_NOTE_COLLAPSED_HEIGHT,
  QUICK_NOTE_MIN_HEIGHT,
  QUICK_NOTE_MIN_WIDTH,
  isQuickNoteEdge,
  nextCollapsedSize,
  resizeQuickNote,
  type QuickNoteSize
} from './quick-note-frame'

/** 默认就是最小宽度。用户仍可以拖宽,minWidth 没变 */
const WIDTH = 380
const HEIGHT = 232
/** 离屏幕工作区右上角的留白 */
const EDGE = 24
/** 动画每帧的间隔。200ms 约 12 帧,和窗口拖边缩放的节奏一致 */
const FRAME_MS = 16

interface QuickNoteRect {
  x: number
  y: number
  width: number
  height: number
}

/** 一次收起/展开形变。取消时用 rect/size 把窗口落回目标,不能停在中间尺寸 */
interface FrameAnimation {
  timer: ReturnType<typeof setTimeout> | null
  from: QuickNoteRect
  rect: QuickNoteRect
  size: QuickNoteSize
  collapsed: boolean
  tick: number
  steps: number
}

export interface QuickNoteWindowController {
  open(): void
  toggle(): void
  /** 收起调用方那一张。all 为真时收起全部(主窗口收尾、测试隔离) */
  hide(sender?: WebContents, all?: boolean): void
  /** 保存成功:这张窗钉在桌面上,再开一张新的,不把它收起。noteId 用来从列表再钉同一篇时聚焦它 */
  markPinned(sender: WebContents, noteId?: string): void
  /** 把已经在便签目录里的一篇钉到桌面。同一篇已经开着就聚焦,不另开,也不占用未保存的草稿窗 */
  pin(payload: QuickNotePinPayload): void
  /** 从卡片墙取消钉住:关掉正在展示这一篇的小窗(文件保留)。返回是否关掉了什么 */
  unpin(noteId: string): boolean
  /** 这张窗若是从列表钉上来的,返回要填进输入框的内容;普通新开的窗是 null */
  pending(sender: WebContents): QuickNotePinPayload | null
  /** 只改调用方那一张的不透明度。窗口是透明的,圆角由 CSS 画 */
  setChrome(sender: WebContents, chrome: QuickNoteChrome): void
  /** 指针进出这一张。收起条静置时按比例变淡,悬停回到设置透明度 */
  setHover(sender: WebContents, hovered: boolean): void
  /** 当前内容尺寸。静默跑的窗外框是 1×1,这个才是页面要排的数 */
  frame(sender: WebContents): QuickNoteFrameState
  /** 收起成一条,或展开回记下的宽高。animate=false(减少动态效果)时一次到位。返回改完后的尺寸 */
  setCollapsed(sender: WebContents, collapsed: boolean, animate?: boolean): QuickNoteFrameState
  /** 从边或角拖一段。收起后高度不再改 */
  resize(sender: WebContents, input: QuickNoteResizeInput): QuickNoteFrameState
  /** 按住标题条拖动这一张。start/move/end 三段;静默跑也改位置,外框仍是 1×1 */
  move(sender: WebContents, input: QuickNoteMoveInput): void
  isOpen(): boolean
  /** 正显示在桌面上的张数。调试目标列表把隐藏的窗口也算进去,数不清 */
  openCount(): number
  /** 正显示在桌面上、并且已经落盘的笔记 id。没保存的草稿没有 id,不算 */
  openIds(): string[]
  /** 退出前调用:注销快捷键、摘主题监听、销毁窗口(不依赖 close 的 hide 拦截) */
  dispose(): void
  /** 设置变化时重注册。enabled=false 或 accelerator 为空串 = 不注册 */
  applyShortcut(enabled: boolean, accelerator: string): void
  /** 仅供单测/诊断:当前注册中的 accelerator */
  registeredShortcut(): string | null
}

export function createQuickNoteWindow(opts: {
  /** 首帧设置以 additionalArguments 注入 preload(主题/语言不闪烁) */
  getSettingsJson: () => string
  log?: (message: string) => void
  /** 正在桌面上的笔记 id 变了。卡片墙靠它把这些张排到前面 */
  onOpenIds?: (ids: string[]) => void
}): QuickNoteWindowController {
  const wins = new Set<BrowserWindow>()
  /** 已经落盘、应留在桌面上的窗。再 open() 不复用它,收起时直接销毁(内容在文件里) */
  const pinned = new WeakSet<WebContents>()
  /** 这张窗正在展示的笔记 id。从列表再钉同一篇时聚焦它,而不是另开一张盖住 */
  const loaded = new WeakMap<WebContents, string>()
  /** 从列表钉上来时,渲染层挂载后要填进输入框的内容。不取走:StrictMode 会挂载两次 */
  const pendingLoad = new WeakMap<WebContents, QuickNotePinPayload>()
  /** 页面正在用的内容尺寸。静默跑的外框是 1×1,不能拿 getContentSize 当这个数 */
  const contentSize = new WeakMap<WebContents, QuickNoteSize>()
  /** 收起前的宽高。展开时恢复它,不是创建时写死的 380×232 */
  const restoreSize = new WeakMap<WebContents, QuickNoteSize>()
  const collapsed = new WeakSet<WebContents>()
  /** 设置里的透明度。收起静置时按比例变淡,不是另外存一份设置 */
  const configuredOpacity = new WeakMap<WebContents, number>()
  /** 上一次真正写给原生窗口的有效透明度。同一个值不再重复 setOpacity */
  const appliedOpacity = new WeakMap<WebContents, number>()
  /** 指针此刻在不在这一张窗里。收起条的静置半透明靠它切回来 */
  const hovered = new WeakSet<WebContents>()
  /** 正在收起/展开的那张窗。逐帧一次 setBounds,终帧落锁;按窗存,多张可以同时动 */
  const frameAnim = new WeakMap<BrowserWindow, FrameAnimation>()
  let quitting = false
  let registered: string | null = null
  /** 上次推出去的 id 列。没变就不推,避免每次聚焦都刷卡片墙 */
  let published = ''
  const log = opts.log ?? ((message: string): void => console.log(`[quick-note] ${message}`))

  const devBase = process.env['ELECTRON_RENDERER_URL']
  const entry = devBase
    ? `${devBase.replace(/\/$/, '')}/quick-note.html`
    : pathToFileURL(join(__dirname, '../renderer/quick-note.html')).href

  function placeWindow(target: BrowserWindow, slot: number): void {
    if (process.platform !== 'darwin' && process.platform !== 'win32') return
    try {
      const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
      // 多张便签错开一截,后开的不会正好盖住已经钉在桌面上的那张
      const shift = (slot % 8) * 28
      const x = Math.round(area.x + area.width - WIDTH - EDGE - shift)
      const y = Math.round(area.y + EDGE + shift)
      target.setBounds({ x, y, width: WIDTH, height: HEIGHT })
    } catch (err) {
      // 无显示器/远程会话下 screen 可能不可用 —— 让 Electron 用默认位置,别因此打不开
      log(`定位失败,使用默认位置:${String(err)}`)
    }
  }

  function floatOnDesktop(target: BrowserWindow): void {
    if (target.isDestroyed()) return
    // 静默验收不置顶、不跟随所有空间:这两样会把便签盖到用户正在用的应用上,
    // 包括全屏。窗口仍是可见的,isVisible() 不变,用例仍能判断它还在不在。
    if (e2eQuiet()) return
    target.setAlwaysOnTop(true, 'floating')
    // 换空间、全屏应用时也留在桌面上;保存之后不该只在「正在编辑」时才看得到。
    // 不切换进程类型:默认会把进程切成 UIElementApplication,Dock 图标和 Cmd+Tab
    // 会一起消失,而且没地方切回来 —— 只剩菜单栏图标
    target.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true
    })
  }

  function create(slot: number): BrowserWindow {
    const target = new BrowserWindow({
      width: WIDTH,
      height: HEIGHT,
      minWidth: 380,
      minHeight: 148,
      show: false,
      frame: false,
      resizable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      // 静默验收创建时就不置顶。reveal 里的 floatOnDesktop 会跳过,
      // 但窗口在 load 完成前就已经存在,那一下不该先盖到用户的屏幕上。
      alwaysOnTop: !e2eQuiet(),
      title: '快速便签',
      // 透明窗是自绘 8px 圆角的前提:页面本体透明,CSS 画圆角。
      // 不设 roundedCorners:false 的话,macOS 原生大圆角会先裁一刀
      transparent: true,
      backgroundColor: '#00000000',
      roundedCorners: false,
      paintWhenInitiallyHidden: true,
      webPreferences: {
        preload: join(__dirname, '../preload/index.mjs'),
        contextIsolation: true,
        sandbox: false,
        additionalArguments: [`--launcher-initial-settings=${opts.getSettingsJson()}`]
      }
    })
    placeWindow(target, slot)
    contentSize.set(target.webContents, { width: WIDTH, height: HEIGHT })
    floatOnDesktop(target)

    // 与主窗口同一套导航闸:拖进来的文件不能把这扇窗口导航走
    target.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    target.webContents.on('will-navigate', (event, url) => {
      const allowed = url === entry || url.startsWith(`${entry}#`) || url.startsWith(`${entry}?`)
      if (!allowed) event.preventDefault()
    })

    // 还没保存:⌘W 只收起,下次复用,草稿还在。
    // 已经钉住:收起就是关掉这张桌面卡片(文件还在),不拦 close。
    target.on('close', (event) => {
      if (quitting) return
      if (pinned.has(target.webContents)) {
        pinned.delete(target.webContents)
        return
      }
      event.preventDefault()
      target.hide()
    })
    target.on('closed', () => {
      cancelFrameAnimation(target, false)
      wins.delete(target)
      publishOpenIds()
    })

    // 收起后系统边缘也不能拉动。setResizable(false) 在 macOS 无边框窗上
    // 时灵时不灵,min==max 是主锁;这两条兜住绕过它的版本
    target.on('will-resize', (event) => {
      if (collapsed.has(target.webContents)) event.preventDefault()
    })
    target.on('resize', () => {
      // 静默跑的外框是 1×1,页面尺寸是 CDP 视口,不能拿它校正
      if (e2eQuiet()) return
      if (target.isDestroyed()) return
      // 形变的每一帧都会触发 resize;终帧自己写精确尺寸,这里不能抢
      if (frameAnim.has(target)) return
      if (!collapsed.has(target.webContents)) return
      const want = contentSize.get(target.webContents)
      if (want === undefined) return
      const [width, height] = target.getContentSize()
      if (width === want.width && height === want.height) return
      target.setContentSize(want.width, want.height)
    })

    if (devBase) void target.loadURL(entry)
    else void target.loadFile(join(__dirname, '../renderer/quick-note.html'))
    return target
  }

  function reveal(target: BrowserWindow): void {
    if (target.isDestroyed()) return
    floatOnDesktop(target)
    if (e2eQuiet()) {
      revealWithoutFocus(target)
    } else {
      target.show()
      target.focus()
    }
    // 隐藏后再唤起不会重新挂载,渲染层靠这条事件把焦点放回输入框
    target.webContents.send(IPC_EVENTS.quickNoteShown)
    publishOpenIds()
  }

  function alive(): BrowserWindow[] {
    return [...wins].filter((target) => !target.isDestroyed())
  }

  function open(): void {
    const openWins = alive()
    // 还在写的那张(没保存)直接聚焦,不另开一张空白的盖住它
    const draftVisible = openWins.find((target) => target.isVisible() && !pinned.has(target.webContents))
    if (draftVisible !== undefined) {
      reveal(draftVisible)
      return
    }
    // 收起过、还没保存的草稿:复用,不新建
    const draftHidden = openWins.find((target) => !target.isVisible() && !pinned.has(target.webContents))
    if (draftHidden !== undefined) {
      reveal(draftHidden)
      return
    }
    const target = create(openWins.length)
    wins.add(target)
    if (target.webContents.isLoading()) {
      target.webContents.once('did-finish-load', () => reveal(target))
    } else {
      reveal(target)
    }
  }

  function toggle(): void {
    // 快捷键是「再来一张」,不是把已经钉在桌面上的便签收起来
    open()
  }

  function pin(payload: QuickNotePinPayload): void {
    const openWins = alive()
    const existing = openWins.find((target) => loaded.get(target.webContents) === payload.id)
    if (existing !== undefined) {
      // 已经在桌面上(或还没显示完):聚焦,不把正在改的内容换掉,也不另开
      reveal(existing)
      return
    }
    const target = create(openWins.length)
    wins.add(target)
    const stored: QuickNotePinPayload = {
      id: payload.id,
      revision: payload.revision,
      text: payload.text
    }
    pendingLoad.set(target.webContents, stored)
    loaded.set(target.webContents, stored.id)
    // 内容在文件里:这张从一开始就是钉住的,不能被当成未保存草稿复用或藏起来
    pinned.add(target.webContents)
    if (target.webContents.isLoading()) {
      target.webContents.once('did-finish-load', () => reveal(target))
    } else {
      reveal(target)
    }
  }

  function unpin(noteId: string): boolean {
    const targets = alive().filter((target) => loaded.get(target.webContents) === noteId)
    for (const target of targets) dismiss(target)
    // 真实窗口销毁后还会走一遍 closed → publishOpenIds,这里先推一次,diff 会去重
    if (targets.length > 0) publishOpenIds()
    return targets.length > 0
  }

  function pending(sender: WebContents): QuickNotePinPayload | null {
    const payload = pendingLoad.get(sender)
    if (payload === undefined) return null
    return {
      id: payload.id,
      revision: payload.revision,
      text: payload.text,
      ...(payload.stickyTheme !== undefined ? { stickyTheme: payload.stickyTheme } : {}),
      ...(payload.stickyShade !== undefined ? { stickyShade: payload.stickyShade } : {})
    }
  }

  function effectiveOpacityOf(sender: WebContents): number {
    return quickNoteEffectiveOpacity(
      configuredOpacity.get(sender) ?? QUICK_NOTE_OPACITY_DEFAULT,
      collapsed.has(sender),
      hovered.has(sender)
    )
  }

  function applyEffectiveOpacity(target: BrowserWindow, force = false): void {
    // 静默跑的透明度是 0。外观、悬停都不能把它拉回来,否则便签会盖到用户正在用的屏幕上
    if (e2eQuiet() || target.isDestroyed()) return
    // 形变期间渲染层正按缩小的窗口重算悬停。透明度留给终帧统一写,避免两边抢同一个值
    if (!force && frameAnim.has(target)) return
    const next = effectiveOpacityOf(target.webContents)
    // 滑块按帧发预览,相邻两次常常算出同一个有效值;别重复写原生窗口
    if (!force && appliedOpacity.get(target.webContents) === next) return
    target.setOpacity(next)
    // 只记真正写下去的值。以后新增原生透明度写入也必须走这里,否则这张表会失真
    appliedOpacity.set(target.webContents, next)
  }

  function setChrome(sender: WebContents, chrome: QuickNoteChrome): void {
    const target = BrowserWindow.fromWebContents(sender)
    if (target === null || !wins.has(target) || target.isDestroyed()) return
    configuredOpacity.set(sender, chrome.opacity)
    applyEffectiveOpacity(target)
  }

  function setHover(sender: WebContents, isHovered: boolean): void {
    const target = BrowserWindow.fromWebContents(sender)
    if (target === null || !wins.has(target) || target.isDestroyed()) return
    if (isHovered) hovered.add(sender)
    else hovered.delete(sender)
    applyEffectiveOpacity(target)
  }

  function sizeOf(sender: WebContents): QuickNoteSize {
    return contentSize.get(sender) ?? { width: WIDTH, height: HEIGHT }
  }

  function readFrame(sender: WebContents): QuickNoteFrameState {
    const size = sizeOf(sender)
    return {
      width: size.width,
      height: size.height,
      collapsed: collapsed.has(sender),
      // 动画期间实际约束还没落锁,但对外一直报目标状态,和 opacity 的口径一致
      resizable: !collapsed.has(sender),
      // 静默验收不真的调 setOpacity,但口径一致,供用例断言收起静置的半透明
      opacity: effectiveOpacityOf(sender)
    }
  }

  function commitSize(sender: WebContents, size: QuickNoteSize, isCollapsed: boolean): void {
    contentSize.set(sender, size)
    if (isCollapsed) collapsed.add(sender)
    else collapsed.delete(sender)
  }

  /** 形变终帧:先落 min/max,再一次 setBounds 把位置和尺寸写死,最后补透明度 */
  function applyFrameEnd(target: BrowserWindow, anim: FrameAnimation): void {
    frameAnim.delete(target)
    if (target.isDestroyed()) return
    const { width, height } = anim.size
    if (anim.collapsed) {
      target.setMaximumSize(width, QUICK_NOTE_COLLAPSED_HEIGHT)
      target.setMinimumSize(width, QUICK_NOTE_COLLAPSED_HEIGHT)
    } else {
      target.setMaximumSize(10000, 10000)
      target.setMinimumSize(QUICK_NOTE_MIN_WIDTH, QUICK_NOTE_MIN_HEIGHT)
    }
    target.setBounds(anim.rect)
    target.setResizable(!anim.collapsed)
    applyEffectiveOpacity(target, true)
  }

  /** 取消形变。snap=true 时把窗口落回目标帧(隐藏 / 复用前必须做,否则会停在中间尺寸) */
  function cancelFrameAnimation(target: BrowserWindow, snap: boolean): void {
    const anim = frameAnim.get(target)
    if (anim === undefined) return
    if (anim.timer !== null) clearTimeout(anim.timer)
    if (snap) applyFrameEnd(target, anim)
    else frameAnim.delete(target)
  }

  function settleFrame(target: BrowserWindow): void {
    if (frameAnim.has(target)) cancelFrameAnimation(target, true)
  }

  function animateFrame(target: BrowserWindow, size: QuickNoteSize, isCollapsed: boolean): void {
    // 中途反向:接着当前实际几何走,旧定时器丢掉。restore 记账已经按目标值写好,不会被污染
    cancelFrameAnimation(target, false)
    const from = target.getBounds()
    const right = from.x + from.width
    const rect: QuickNoteRect = {
      x: Math.round(right - size.width),
      y: from.y,
      width: size.width,
      height: size.height
    }
    // 先松开会被动画夹住的那一头:收起时展开态的 min 380×148 会把高度卡住,
    // 展开时收起态的 max 300×26 会把宽度卡住
    if (isCollapsed) target.setMinimumSize(1, 1)
    else target.setMaximumSize(10000, 10000)
    const anim: FrameAnimation = {
      timer: null,
      from,
      rect,
      size,
      collapsed: isCollapsed,
      tick: 0,
      steps: Math.max(1, Math.round(QUICK_NOTE_MOTION_MS / FRAME_MS))
    }
    frameAnim.set(target, anim)
    const step = (): void => {
      // 被新的收起/展开或 hide 取消:这一步不能再写窗口
      if (frameAnim.get(target) !== anim) return
      if (target.isDestroyed()) {
        frameAnim.delete(target)
        return
      }
      anim.tick += 1
      if (anim.tick >= anim.steps) {
        applyFrameEnd(target, anim)
        return
      }
      const k = quickNoteMotionEase(anim.tick / anim.steps)
      const width = Math.round(from.width + (size.width - from.width) * k)
      const height = Math.round(from.height + (size.height - from.height) * k)
      // 右缘不动:宽度怎么变,x 都按右缘反推,展开按钮始终留在光标下
      target.setBounds({ x: Math.round(right - width), y: from.y, width, height })
      anim.timer = setTimeout(step, FRAME_MS)
    }
    step()
  }

  function applyContentSize(target: BrowserWindow, size: QuickNoteSize, isCollapsed: boolean): void {
    if (target.isDestroyed()) return
    commitSize(target.webContents, size, isCollapsed)
    if (e2eQuiet()) {
      // 外框保持 1×1。只改布局视口和系统缩放开档,透明度、穿透和不聚焦不动
      target.setResizable(!isCollapsed)
      void applyQuietViewport(target.webContents, size.width, size.height).catch((err: unknown) => {
        log(`静默视口未改:${String(err)}`)
      })
      return
    }
    if (isCollapsed) {
      // 收起后是一条 300×26 的小条。macOS 无边框窗常常不认
      // setResizable(false),所以再把 min 和 max 夹到同一个数 —— 系统拖边
      // 没有可去的地方;will-resize / resize 两处还有兜底(见 create)
      const w = size.width
      target.setMaximumSize(w, QUICK_NOTE_COLLAPSED_HEIGHT)
      target.setMinimumSize(w, QUICK_NOTE_COLLAPSED_HEIGHT)
      target.setContentSize(w, QUICK_NOTE_COLLAPSED_HEIGHT)
      target.setResizable(false)
      return
    }
    // 展开:先松开上界再放开下界。macOS 上 setMaximumSize(0, 0) 复位不可靠,
    // 用一个足够大的数明确清掉,不然恢复尺寸会卡在收起的高度
    target.setMaximumSize(10000, 10000)
    target.setMinimumSize(QUICK_NOTE_MIN_WIDTH, QUICK_NOTE_MIN_HEIGHT)
    target.setContentSize(size.width, size.height)
    target.setResizable(true)
  }

  function setCollapsed(sender: WebContents, want: boolean, animate = true): QuickNoteFrameState {
    const target = BrowserWindow.fromWebContents(sender)
    if (target === null || !wins.has(target) || target.isDestroyed()) return readFrame(sender)
    // 已经是目标状态:再收起一次会把 restoreSize 覆盖成收起尺寸,展开时丢掉原宽高
    if (collapsed.has(sender) === want) return readFrame(sender)
    const current = sizeOf(sender)
    const next = nextCollapsedSize(current, restoreSize.get(sender) ?? null, want)
    if (next.restore === null) restoreSize.delete(sender)
    else restoreSize.set(sender, next.restore)
    if (e2eQuiet() || !animate) {
      // 收起条比展开窗窄。窗口钉在桌面右上角,右缘不动,展开按钮就留在光标下;
      // 展开时按同样的差移回去。静默跑的外框是 1×1,位置不归这里管
      const dx = current.width - next.size.width
      if (!e2eQuiet() && dx !== 0) {
        const [x, y] = target.getPosition()
        target.setPosition(Math.round(x + dx), y)
      }
      applyContentSize(target, next.size, want)
      applyEffectiveOpacity(target)
      return readFrame(sender)
    }
    // 记账先按目标值写好:动画中途读 frame / 反向切换都看得到终态
    commitSize(sender, next.size, want)
    animateFrame(target, next.size, want)
    return readFrame(sender)
  }

  function resize(sender: WebContents, input: QuickNoteResizeInput): QuickNoteFrameState {
    const target = BrowserWindow.fromWebContents(sender)
    if (target === null || !wins.has(target) || target.isDestroyed()) return readFrame(sender)
    if (!isQuickNoteEdge(input.edge)) return readFrame(sender)
    // 拖着边进来时形变还没结束:先落到终帧,两套尺寸逻辑不能同时写窗口
    settleFrame(target)
    const dx = Number.isFinite(input.dx) ? input.dx : 0
    const dy = Number.isFinite(input.dy) ? input.dy : 0
    const isCollapsed = collapsed.has(sender)
    const next = resizeQuickNote(sizeOf(sender), input.edge, dx, dy, isCollapsed)
    applyContentSize(target, next, isCollapsed)
    return readFrame(sender)
  }

  /** 拖动起点:光标与窗口原点。按绝对位移算,丢帧不会累积漂移 */
  const moveOrigin = new WeakMap<WebContents, { cursor: { x: number; y: number }; win: { x: number; y: number } }>()

  function move(sender: WebContents, input: QuickNoteMoveInput): void {
    const target = BrowserWindow.fromWebContents(sender)
    if (target === null || !wins.has(target) || target.isDestroyed()) return
    // 形变中开始拖窗:先把窗口落到目标帧,拖动起点才和视觉一致
    settleFrame(target)
    const x = Number.isFinite(input.x) ? input.x : 0
    const y = Number.isFinite(input.y) ? input.y : 0
    if (input.phase === 'end') {
      moveOrigin.delete(sender)
      return
    }
    if (input.phase === 'start') {
      const [wx, wy] = target.getPosition()
      moveOrigin.set(sender, { cursor: { x, y }, win: { x: wx, y: wy } })
      return
    }
    const origin = moveOrigin.get(sender)
    if (origin === undefined) return
    target.setPosition(
      Math.round(origin.win.x + x - origin.cursor.x),
      Math.round(origin.win.y + y - origin.cursor.y)
    )
  }

  function dismiss(target: BrowserWindow): void {
    if (target.isDestroyed()) {
      cancelFrameAnimation(target, false)
      wins.delete(target)
      return
    }
    if (pinned.has(target.webContents)) {
      pinned.delete(target.webContents)
      cancelFrameAnimation(target, false)
      target.destroy()
      return
    }
    // 草稿窗会 hide 后复用:必须先把形变落回目标尺寸,否则会停在中间高度
    settleFrame(target)
    target.hide()
    publishOpenIds()
  }

  function hide(sender?: WebContents, all?: boolean): void {
    if (all === true) {
      for (const win of alive()) {
        pinned.delete(win.webContents)
        cancelFrameAnimation(win, false)
        win.destroy()
      }
      wins.clear()
      publishOpenIds()
      return
    }
    const target = sender === undefined ? null : BrowserWindow.fromWebContents(sender)
    // 认不出是哪一张时什么都不做。以前会收起全部,多张窗并存时一次认错就把
    // 不该收的也拆了
    if (target !== null && wins.has(target)) dismiss(target)
  }

  function markPinned(sender: WebContents, noteId?: string): void {
    const target = BrowserWindow.fromWebContents(sender)
    if (target === null || !wins.has(target)) return
    pinned.add(sender)
    if (typeof noteId === 'string' && noteId !== '') loaded.set(sender, noteId)
    publishOpenIds()
  }

  function isOpen(): boolean {
    return alive().some((target) => target.isVisible())
  }

  function openCount(): number {
    return alive().filter((target) => target.isVisible()).length
  }

  function openIds(): string[] {
    const ids: string[] = []
    for (const target of alive()) {
      if (!target.isVisible()) continue
      const id = loaded.get(target.webContents)
      if (id !== undefined && id !== '') ids.push(id)
    }
    return ids
  }

  function publishOpenIds(): void {
    const ids = openIds()
    const key = ids.join('\n')
    if (key === published) return
    published = key
    opts.onOpenIds?.(ids)
  }

  function applyShortcut(enabled: boolean, accelerator: string): void {
    // 静默验收不注册全局快捷键:CDP 触发不到它,注册却会占用用户自己的组合键。
    if (e2eQuiet()) enabled = false
    const want = enabled ? accelerator.trim() : ''
    if (registered !== null && registered !== want) {
      globalShortcut.unregister(registered)
      registered = null
    }
    if (want === '' || registered === want) return
    try {
      if (globalShortcut.register(want, toggle)) {
        registered = want
        log(`快捷键已注册:${want}`)
      } else {
        log(`快捷键注册失败(可能被别的应用占用):${want}`)
      }
    } catch (err) {
      // 非法 accelerator 会抛;注册失败不该影响应用其它部分
      log(`快捷键注册异常:${want} ${String(err)}`)
    }
  }

  // 便签底色由渲染层按每张窗自己的色板来设。这里只在系统深浅变化时通知它们重算,
  // 不再用主应用的一个颜色把所有便签刷成同一个底。不走 quickNoteShown,那条会抢焦点
  const onThemeUpdated = (): void => {
    for (const win of alive()) win.webContents.send(IPC_EVENTS.quickNoteScheme)
  }
  nativeTheme.on('updated', onThemeUpdated)

  function dispose(): void {
    quitting = true
    nativeTheme.removeListener('updated', onThemeUpdated)
    if (registered !== null) {
      globalShortcut.unregister(registered)
      registered = null
    }
    for (const win of alive()) {
      cancelFrameAnimation(win, false)
      win.destroy()
    }
    wins.clear()
  }

  return {
    open,
    toggle,
    hide,
    markPinned,
    pin,
    unpin,
    pending,
    setChrome,
    setHover,
    frame: readFrame,
    setCollapsed,
    resize,
    move,
    isOpen,
    openCount,
    openIds,
    dispose,
    applyShortcut,
    registeredShortcut: () => registered
  }
}

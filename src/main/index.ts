import { app, BrowserWindow, ipcMain, nativeTheme, net, screen, session, shell } from 'electron'
import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { APP_NAME } from '../shared/constants'
import { resolveNotesDir } from '../shared/notes'
import { IPC, IPC_EVENTS, type BootPaintPhase, type InstallChannel, type NotesSyncStatus } from '../shared/ipc'
import { createSettingsStore, defaultConfigPath, type SettingsStore } from './settings/store'
import { applyDockIcon } from './settings/appliers/dock'
import { applyThemeSource, windowBgColor } from './settings/appliers/appearance'
import { createTrayController } from './settings/appliers/tray'
import { createApplierRegistry } from './settings/appliers'
import { launchdWatchDirs } from './services/dir-watcher'
import { createAgentLogRotation } from './services/agent-log-rotation'
import { createAgentRuntimeWatch, type AgentRuntimeWatch } from './services/agent-runtime'
import { resolveLogoDir } from './services/logo-dir'
import { createQuickNoteWindow } from './services/quick-note-window'
import { createShellRunner } from './services/shell-runner'
import { createElevationExecutor } from './services/elevation'
import { toServicesPayload } from './services/process-discovery'
import { detectInstallChannel } from './services/install-channel'
import { createUpdateController } from './services/update-controller'
import { createUpdateScheduler } from './services/update-scheduler'
import { createUpdateBootReady, type UpdateBootReadyGate } from './services/update-boot-ready'
import { appBundleFromExecutable } from './services/update-target'
import { createBootGate, type BootGate } from './services/boot-gate'
import { createCoreServices } from './core-services'
import { createPortForwardService, resolveSshPath } from './services/port-forward-service'
import { createSshHostService } from './services/ssh-host-service'
import { handleNotesProtocol } from './services/notes-protocol'
import { handleDrawioProtocol } from './services/drawio-protocol'
import { registerPrivilegedSchemes } from './services/schemes'
import { createDrawioPack } from './services/drawio-pack'
import { connectSync } from './services/vault-sync/connect'
import { createSyncSecrets } from './services/vault-sync/secrets'
import { createVaultSync } from './services/vault-sync/service'
import { installFrameScrollbar } from './services/frame-scrollbar'
import { e2eQuiet, revealWithoutFocus } from './services/e2e-quiet'
import { shouldRevealTrafficLights } from './traffic-lights'
import {
  otherLang,
  sampleNoteBody,
  sampleNoteTags,
  sampleNoteTitle
} from './domains/note-sample'
import { createAiStack } from './ai'
import type { ApplyCtx, TrayController } from './settings/types'
import type { PortForwardService } from './services/port-forward-service'
import { registerIpc } from './ipc'

let mainWindow: BrowserWindow | null = null
let store: SettingsStore
/** 运行态轮询。只在 Electron 主进程里起,MCP 进程没有窗口也不该扫 launchctl。 */
let agentRuntime: AgentRuntimeWatch | null = null
/** 菜单栏只统计进行中的事情，不统计已经在跑的 Agent 或已经连上的转发。 */
let trayCtlRef: TrayController | null = null
let trayForwardsService: PortForwardService | null = null
let trayAgentOps = 0
let trayForwards = 0
let trayForwardStops = 0
let trayAi = false
let traySync = false
let trayUpdate = false
/** 窗口显示门控(每个窗口一份;见 services/boot-gate.ts 的说明) */
let bootGate: BootGate | null = null
/** 新版本 ready 标记的门控:启动序完成 + 渲染层进入正常应用树后,才解除助手的回滚看门狗 */
let updateBootReady: UpdateBootReadyGate | null = null
/**
 * 「whenReady 的启动序已走完」。
 * 在这之前收到 second-instance / Dock activate(用户在启动途中又点了一次图标)时**不要**建窗 ——
 * 否则会造出第二扇 show:false 且永不被显示的窗口(第一扇还会被后面的 createWindow 顶掉),
 * 白白多一个渲染进程。启动序自己会建窗并交给门控显示。
 */
let startupDone = false
/** 开发态清缓存只做一次。建窗前做完，避免清缓存拖过启动看门狗。 */
let devRendererCacheCleared: Promise<void> | null = null

function ensureDevRendererCacheCleared(): Promise<void> {
  if (!process.env['ELECTRON_RENDERER_URL']) return Promise.resolve()
  devRendererCacheCleared ??= session.defaultSession.clearCache().then(
    () => undefined,
    (err) => {
      console.error('[boot] 清理开发缓存失败', err)
    }
  )
  return devRendererCacheCleared
}
/** 安装来源探测的记忆化 promise(懒发起:第一个消费者来问时才 spawn,避开启动期 I/O 争抢) */
let channelProbe: Promise<InstallChannel> | null = null

// dev 自动化验证端口(如 CDP 交互测试);生产不生效
if (process.env['ELECTRON_RENDERER_URL'] && process.env['LAUNCHER_DEV_DEBUG_PORT']) {
  app.commandLine.appendSwitch('remote-debugging-port', process.env['LAUNCHER_DEV_DEBUG_PORT'])
}

// E2E:隔离 userData(与正在运行的实例互不争抢单实例锁/缓存);必须在取锁之前设置
// ⚠ 用 LAUNCHER_E2E_USER_DATA 同时隔离设置文件:此前它只隔离 userData,而设置文件仍写真实的
//   ~/.config/launcher/config.json —— 自动化验证会悄悄改掉用户的配置(本项目真发生过)。
//   `home` 由 NSHomeDirectory 决定,改 HOME 环境变量对它无效,故只能在这里显式改路径。
// ⚠ 打包版**也必须**生效(此前只认 dev):「首次安装后第一次启动」这类场景只能在打包产物上复现,
//   而它恰恰需要冷 profile(全新 userData = 空的 Code Cache)与不碰用户配置。不设这个环境变量时
//   一切照旧(走真实路径),故对正常使用无影响。
const e2eUserData = process.env['LAUNCHER_E2E_USER_DATA']
if (e2eUserData) {
  // 目录不存在时先建出来:`app.setPath` 对不存在的路径会抛错,而这一抛发生在模块求值期
  // ⇒ 一行栈、零窗口、静默不启动(正是本轮要消灭的那类失败形态)
  try {
    mkdirSync(e2eUserData, { recursive: true })
    app.setPath('userData', e2eUserData)
    console.warn(
      `[boot] LAUNCHER_E2E_USER_DATA 生效:userData、设置与笔记目录都改指 ${e2eUserData}`
    )
  } catch (err) {
    console.error('[boot] LAUNCHER_E2E_USER_DATA 无法使用,回退真实路径:', err)
  }
}

// 本地协议(笔记附件 + draw.io 资源)必须在 app ready **之前**登记特权,
// 且只能合并成一次调用:registerSchemesAsPrivileged 第二次会覆盖上一次的清单。
// 放在模块求值期是刻意的:它必须在 whenReady 之前跑完。
registerPrivilegedSchemes()

/*
 * 预览和白板里嵌进来的 PDF、本地网页、外部网页都是跨源帧,父页面的 CSS 进不去。
 * 帧载入完成后由主进程补装一套细滚动条(与 .notes-preview 同款,滚动时才显形)。
 * 只处理子帧和笔记协议里的文档,不改应用自己的主框架。细节见 services/frame-scrollbar.ts。
 */
app.on('web-contents-created', (_event, wc) => {
  wc.on('did-frame-finish-load', (_e, _isMain, processId, routingId) => {
    const frame = wc.mainFrame.framesInSubtree.find(
      (f) => f.processId === processId && f.routingId === routingId
    )
    if (frame !== undefined) void installFrameScrollbar(frame)
  })
})

// 单实例锁：重复启动时唤起既有窗口
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
}

app.on('second-instance', () => showMainWindow())

/**
 * 示例笔记用到的媒体样例(一张图 / 一段视频 / 一段音频 / 一个 PDF / 一个本地网页)。
 * dev 下从仓库的 resources/ 读;打包后由 electron-builder 的 extraResources 释放到
 * Contents/Resources/note-sample(与 logo 同一套做法)。
 */
function sampleAssetsDir(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'note-sample')
    : join(__dirname, '../../resources/note-sample/assets')
}

/** 把示例媒体拷进笔记目录的 assets/。**只在不覆盖的前提下拷** —— 目标已存在就跳过 */
function seedSampleAssets(notesDir: string): void {
  const src = sampleAssetsDir()
  if (!existsSync(src)) return
  const dst = join(notesDir, 'assets')
  mkdirSync(dst, { recursive: true })
  for (const name of readdirSync(src)) {
    const to = join(dst, name)
    if (existsSync(to)) continue
    try {
      copyFileSync(join(src, name), to)
    } catch (err) {
      console.warn(`[notes] 示例素材 ${name} 拷贝失败:`, err)
    }
  }
}

function logoDir(): string {
  // 开发态图标在 resources/logo/rocketOrbit2。打包时 electron-builder 把该目录摊平到 Contents/Resources/logo
  return resolveLogoDir(app.isPackaged, process.resourcesPath, __dirname)
}

// main → renderer 推送(applier 事件与 settings:changed 共用;renderer 侧经 preload 白名单订阅)
function broadcast(channel: string, payload?: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    // 窗口正在关闭时 webContents 可能已销毁;这里抛错会把调用方(例如一次
    // AI 运行)带进错误分支,不能让它影响主流程。
    if (win.isDestroyed() || win.webContents.isDestroyed()) continue
    try {
      win.webContents.send(channel, payload)
    } catch {
      /* 单个窗口推送失败不影响其它窗口 */
    }
  }
}

/** 启动打点:每条 [boot] 日志带相对进程启动的毫秒数(排查「首启慢/白屏」时唯一可量化的依据) */
const bootT0 = Date.now()
const bootLog = (msg: string): void => console.log(`[boot] +${Date.now() - bootT0}ms ${msg}`)

/** 真正把窗口露出来(唯一实现;门控与常规唤起都走它) */
function revealMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  // 静默验收:CDP 注入输入,窗口不需要成为前台。缩到 1×1、透明、点击穿透,
  // 不抢键盘、不占可见面积。正常启动不设这个环境变量,走下面的 show + focus。
  if (e2eQuiet()) {
    revealWithoutFocus(mainWindow)
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore() // macOS 上 show() 不会取消最小化
  mainWindow.show()
  mainWindow.focus()
}

/**
 * 启动进度上报(renderer → main):'splash' 过渡页已上屏 / 'app' 应用已 commit。
 * 注册一次即可 —— 门控是模块级变量,按 sender 认窗口,避免重复注册累积监听器。
 */
ipcMain.on(IPC.appBootPainted, (e, phase: BootPaintPhase) => {
  if (!mainWindow || mainWindow.isDestroyed() || e.sender !== mainWindow.webContents) return
  if (phase === 'splash') bootGate?.splashPainted()
  else if (phase === 'app') bootGate?.appPainted()
  // 'app' 只代表「画了一帧」,引导失败/诊断页也会发;升级 ready 标记要求正常应用树已 commit。
  else if (phase === 'ready') updateBootReady?.appReady()
})

/**
 * 问渲染层「屏幕上已经有东西了吗」(过渡页在 DOM 里,或应用已经渲染出内容)。
 * 用于 watchdog 到期前的最后一探:探到就说明慢的是速度而不是死活,照常显示即可。
 * 探测自身带超时 —— 渲染层卡死时不能把窗口永远挂在探测上。
 */
async function rendererPaintedWithin(timeoutMs: number): Promise<boolean> {
  const wc = mainWindow?.webContents
  if (!wc || wc.isDestroyed()) return false
  try {
    const probe = wc.executeJavaScript(
      '!!document.getElementById("boot-splash") || (document.getElementById("root")?.childElementCount ?? 0) > 0'
    )
    const timeout = new Promise<boolean>((resolve) => setTimeout(() => resolve(false), timeoutMs))
    return (await Promise.race([probe, timeout])) === true
  } catch {
    return false
  }
}

/** 加载失败时的兜底页:同样是主题化底色 —— 绝不让「失败」变成一块白 */
function bootErrorPage(reason: string): string {
  const bg = windowBgColor()
  const fg = nativeTheme.shouldUseDarkColors ? '#8e8ea8' : '#6d7489'
  const safe = reason.replace(/[<&]/g, (c) => (c === '<' ? '&lt;' : '&amp;')).slice(0, 200)
  const html =
    `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>Launcher</title>` +
    `<style>html,body{margin:0;height:100%;background:${bg};color:${fg};font-family:system-ui,sans-serif}` +
    `body{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;text-align:center;padding:0 24px}` +
    `</style></head><body><div style="font-size:13px;font-weight:600">Launcher 启动失败</div>` +
    `<div style="font-size:12px">界面资源没能加载完成：${safe}</div></body></html>`
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`
}

// 主进程主题(应用内切换或系统外观变化)变化 → 窗口底色 + Dock 图标随明暗切换
// 窄路径:不重跑 registry(themeSource 重赋值虽幂等,避免潜在 'updated' 回环)
nativeTheme.on('updated', () => {
  applyDockIcon(logoDir)
  mainWindow?.setBackgroundColor(windowBgColor())
})

function pushTrayActivity(): void {
  const n =
    trayAgentOps + trayForwards + trayForwardStops + (trayAi ? 1 : 0) + (traySync ? 1 : 0) + (trayUpdate ? 1 : 0)
  trayCtlRef?.setActivity(n)
}

function countTrayForwards(): number {
  if (!trayForwardsService) return 0
  // 已经连上的隧道是常驻状态，不算进行中。只有正在连、或断线重连才转。
  return trayForwardsService
    .snapshot()
    .states.filter((state) => state.status === 'starting' || state.status === 'reconnecting')
    .length
}

function updateTrayBusy(phase: string): boolean {
  return phase === 'downloading' || phase === 'verifying' || phase === 'applying' || phase === 'restarting'
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 700,
    minHeight: 450,
    show: false,
    title: APP_NAME,
    // 接管标题栏:应用自绘 12px 色带(与侧边栏同色 --surface),交通灯默认藏起来,
    // 只在光标进入窗口顶部 24px 时露出(见下方 shouldRevealTrafficLights)。
    // 露出位置在左侧栏头(窗口 y12–66)的中线上,允许压住 Logo:
    //   x=6:灯组宽 52px(3×12 + 2×8),左对齐后落在 6–58,仍在折叠态 64px 侧栏内,左边留 6px;
    //   y=33:12px 灯体落在 33–45,正好盖住 Logo(23–55)中部。
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 6, y: 33 },
    backgroundColor: windowBgColor(), // 依据生效主题(启动序里 themeSource 已先应用)
    // 显式写出:窗口在隐藏期间仍要产出帧,否则「渲染层真的画出来了」这件事无从观测,
    // 整个显示门控就只能退回到计时器(见 services/boot-gate.ts)
    paintWhenInitiallyHidden: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.mjs'),
      contextIsolation: true,
      sandbox: false,
      /*
       * Chromium 里现在只剩一个「插件」:自带的 PDF 阅读器。不开它,
       * 笔记里嵌的 PDF 就是一个空白框。开它等于把这个阅读器交给渲染层 ——
       * 而 PDF 只能来自笔记目录的 assets/(附件协议的白名单管着),不是任意来源。
       */
      plugins: true,
      // 首帧前把初始设置带进 preload(免同步 IPC、无主题/语言闪烁)
      additionalArguments: [`--launcher-initial-settings=${JSON.stringify(store.get())}`]
    }
  })
  bootLog('window created')

  // 交通灯悬停显隐:默认隐藏,光标进入窗口顶部触发带才露出。
  // 拖动带是 `-webkit-app-region: drag`,渲染层收不到鼠标事件,所以按光标位置轮询;
  // 定时器只在窗口可见且聚焦时存在,失焦/隐藏立刻藏灯并停表。
  let trafficLightsVisible = false
  const setTrafficLightsVisible = (visible: boolean): void => {
    if (mainWindow === null || mainWindow.isDestroyed()) return
    if (process.platform === 'darwin') mainWindow.setWindowButtonVisibility(visible)
  }
  const syncTrafficLights = (): void => {
    if (mainWindow === null || mainWindow.isDestroyed()) return
    const reveal =
      process.platform === 'darwin' &&
      mainWindow.isVisible() &&
      mainWindow.isFocused() &&
      !mainWindow.isFullScreen() &&
      shouldRevealTrafficLights(screen.getCursorScreenPoint(), mainWindow.getBounds())
    if (reveal === trafficLightsVisible) return
    trafficLightsVisible = reveal
    setTrafficLightsVisible(reveal)
  }
  let trafficLightsTimer: NodeJS.Timeout | null = null
  const startTrafficLightsPolling = (): void => {
    if (trafficLightsTimer !== null) return
    syncTrafficLights()
    trafficLightsTimer = setInterval(syncTrafficLights, 120)
  }
  const stopTrafficLightsPolling = (): void => {
    if (trafficLightsTimer !== null) {
      clearInterval(trafficLightsTimer)
      trafficLightsTimer = null
    }
    if (trafficLightsVisible) {
      trafficLightsVisible = false
      setTrafficLightsVisible(false)
    }
  }
  setTrafficLightsVisible(false) // 打开窗口时先藏起来;hover 到顶部再出现
  mainWindow.on('focus', startTrafficLightsPolling)
  mainWindow.on('show', startTrafficLightsPolling)
  mainWindow.on('blur', stopTrafficLightsPolling)
  mainWindow.on('hide', stopTrafficLightsPolling)

  // 菜单栏常驻时关窗只是 hide。不在前台就不扫 launchctl。
  const syncRuntimeVisible = (): void => {
    const on = !!mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && mainWindow.isFocused()
    agentRuntime?.setVisible(on)
  }
  mainWindow.on('focus', syncRuntimeVisible)
  mainWindow.on('blur', syncRuntimeVisible)
  mainWindow.on('show', syncRuntimeVisible)
  mainWindow.on('hide', syncRuntimeVisible)

  // 显示门控:窗口何时可以露出来,由渲染层的真实进度决定(rAF → 过渡页已上屏;应用 commit → 直接显示)
  bootGate = createBootGate({
    reveal: (reason) => {
      bootLog(`reveal reason=${reason}`)
      revealMainWindow()
    },
    log: (m) => bootLog(m),
    // 兜底不是「到点就掀盖子」:先问渲染层一句「你画过东西了吗」——
    // 冷启动只是慢(而不是坏)时,这一问让窗口显示**过渡页**,而不是本 PR 要消灭的窗口底色
    onWatchdog: () => {
      void rendererPaintedWithin(1500).then((painted) => {
        bootLog(`watchdog: renderer painted=${painted}`)
        bootGate?.revealNow('watchdog')
      })
    }
  })
  // 双 rAF = 至少有一帧已提交给合成器 —— 这是「马上 show 出去的那一帧里有东西」的唯一证明
  mainWindow.webContents.once('dom-ready', () => {
    void mainWindow?.webContents
      .executeJavaScript('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))')
      .then(() => bootGate?.splashPainted())
      .catch(() => {
        /* 渲染层异常:交给 watchdog 兜底显示 */
      })
  })
  // 加载失败:换成主题化的错误页再显示(绝不让「失败」变成一块白)
  // ⚠ 两道闸,缺一个都会误伤正在跑的界面:
  //   · `errorCode === -3`(ERR_ABORTED)是**导航被打断**的常规码 —— 重新加载、HMR、后续 loadURL
  //     都会带它出现(实测 Electron 44),按失败处理会把用户自己的 reload 换成一页静态错误;
  //   · 已经显示过窗口就说明界面是好的,任何后续 did-fail-load 都不该接管(否则整页被换掉且没有回退入口)。
  const ERR_ABORTED = -3
  mainWindow.webContents.on('did-fail-load', (_e, errorCode, desc, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === ERR_ABORTED || bootGate?.isRevealed()) return
    bootLog(`did-fail-load code=${errorCode} ${validatedURL}`)
    void mainWindow?.loadURL(bootErrorPage(desc)).then(
      () => bootGate?.fail(),
      () => bootGate?.fail() // 错误页自身也可能被覆盖/中断 —— 不能把 fail() 吞掉(否则只能等 watchdog)
    )
  })

  // menubarOnly:关窗 → 隐藏常驻菜单栏;false 时关窗即退出
  mainWindow.on('close', (e) => {
    if (store.get().menubarOnly) {
      e.preventDefault()
      mainWindow?.hide()
    }
  })

  // window.open / target=_blank 一律走系统浏览器(http/https 白名单)
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })

  // 拖文件到非 drop 区域时,Chromium 默认可能导航到本地文件;preload 会在该页面上暴露 IPC。
  // 只允许应用入口自身(dev server 同 URL / 打包后的 index.html)。
  const entryUrl =
    process.env['ELECTRON_RENDERER_URL'] ??
    pathToFileURL(join(__dirname, '../renderer/index.html')).href
  mainWindow.webContents.on('will-navigate', (e, url) => {
    const allowed = url === entryUrl || url.startsWith(`${entryUrl}#`) || url.startsWith(`${entryUrl}?`)
    if (!allowed) e.preventDefault()
  })

  // dev 可见性：渲染层控制台错误转发到主进程输出，启动后自检 root 是否渲染
  const isDev = Boolean(process.env['ELECTRON_RENDERER_URL'])
  if (isDev) {
    mainWindow.webContents.on('console-message', (_e, level, message) => {
      if (level >= 2) console.log(`[renderer:${level}]`, message)
    })
    mainWindow.webContents.on('did-finish-load', () => {
      setTimeout(async () => {
        try {
          const result = (await mainWindow?.webContents.executeJavaScript(
            "JSON.stringify({url: location.href.slice(0,80), root: !!document.getElementById('root'), rootKids: document.getElementById('root')?.childElementCount ?? -1, bodyKids: document.body.childElementCount, shell: !!document.querySelector('.app-shell')})"
          )) as string
          console.log(`[dev-check] ${result}`)
        } catch (err) {
          console.log('[dev-check] failed:', err)
        }
      }, 1500)
    })
  }

  // 只作诊断:显示时机由 bootGate 决定(ready-to-show 可能在「文档里什么都没有」时也触发,
  // 它是否等于「首帧已绘制」在 Electron 里无法从代码侧证实 —— 而 2026-09-23 的白屏正说明不能赌它)
  mainWindow.on('ready-to-show', () => {
    bootLog('ready-to-show')
  })

  mainWindow.on('closed', () => {
    stopTrafficLightsPolling()
    bootGate?.dispose()
    bootGate = null
    mainWindow = null
  })

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) {
    // Vite 把预构建依赖标成 immutable，缓存一年。重新拆 chunk 时文件名会变，?v= 却可能不变。
    // Electron 若混用旧 chunk 和新 chunk，prosemirror-tables 会把 cell selection 注册两次，
    // 渲染层在挂载前抛错，窗口只剩启动失败页。缓存清完再加载。
    void ensureDevRendererCacheCleared().then(() => {
      if (!mainWindow || mainWindow.isDestroyed()) return
      void mainWindow.loadURL(devUrl)
    })
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

/**
 * 唤起主窗口(Dock 图标点击 / 重复启动 / 托盘共用的入口)。
 * ⚠ menubarOnly(默认开)下关窗只是 hide —— 窗口对象仍在,`getAllWindows().length` 仍为 1,
 * 用「有没有窗口」判断会漏掉「窗口存在但被隐藏」这一态(Electron 脚手架的 activate 写法即如此,
 * 会让 Dock 点击静默无效)。这里只判窗口对象是否可用,已销毁才重建。
 *
 * ⚠ 启动还没就绪时**不能**直接 show:那会在渲染层什么都没画的时候露出窗口底色(浅色主题下
 * 就是白屏 —— 首次安装后用户在「半天没反应」的几秒里再点一次图标正是这条路径)。
 * 未就绪则交给门控挂起,等渲染层信号或 watchdog。
 */
function showMainWindow(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (bootGate && !bootGate.isRevealed()) {
      bootGate.requestReveal()
      return
    }
    revealMainWindow()
    return
  }
  // 启动序尚未走完:窗口马上会被创建并显示,这里什么都不做(见 startupDone 的说明)
  if (!startupDone) return
  createWindow()
}

/**
 * 启动序主体:设置加载 → 主题落位 → 服务栈装配 → IPC → 建窗 → 其余副作用。
 * 由 whenReady 包在 try/catch 里调用 —— 任何一步抛错都要留下「能看见失败的窗口」,而不是静默不启动。
 */
async function startApp(): Promise<void> {
  // 启动序:设置加载 → applier 注册表副作用(themeSource/Tray/Dock/登录项/目录监听) → 建窗 → IPC
  store = createSettingsStore(
    e2eUserData ? join(e2eUserData, 'config.json') : defaultConfigPath(app.getPath('home'))
  )
  // 快速便签:窗口与全局快捷键。窗口按需创建;快捷键在 whenReady 之后注册(startApp 就来自 whenReady)。
  const quickNote = createQuickNoteWindow({
    getSettingsJson: () => JSON.stringify(store.get()),
    log: (m) => console.log(`[quick-note] ${m}`),
    onOpenIds: (ids) => broadcast(IPC_EVENTS.quickNoteDesktop, ids)
  })
  quickNote.applyShortcut(store.get().quickNoteEnabled, store.get().quickNoteShortcut)
  // applyShortcut 幂等:每次设置变化重算一次,不必在调用方比对新旧值
  store.onChange((s) => quickNote.applyShortcut(s.quickNoteEnabled, s.quickNoteShortcut))
  app.once('will-quit', () => quickNote.dispose())
  const trayCtl = createTrayController({
    logoDir,
    getWindow: () => mainWindow,
    revealWindow: showMainWindow,
    openQuickNote: () => quickNote.open(),
    language: () => store.get().language
  })
  trayCtlRef = trayCtl
  const ctx: ApplyCtx = {
    logoDir,
    getWindow: () => mainWindow,
    tray: trayCtl,
    watchDirs: launchdWatchDirs(app.getPath('home')),
    broadcast
  }
  const registry = createApplierRegistry(ctx, { onDirsChanged: () => plists.invalidate() })

  // 执行层(阶段 2/3):ShellRunner(cmdTimeout 注入)/ 提权 / 定时任务服务
  const runner = createShellRunner({ getTimeoutMs: () => store.get().cmdTimeout })
  const elevate = createElevationExecutor()

  const xmlIndentOf = (): string => {
    const v = store.get().xmlIndent
    return v === 'tab' ? '\t' : ' '.repeat(Number(v))
  }

  // 核心服务栈(定时任务/Launch Agents/端口服务)——装配单一来源见 core-services.ts
  // (launcher-mcp 独立进程复用同一份,避免两处漂移)
  const notifyNotesChanged = (ids: string[]): void => broadcast(IPC_EVENTS.notesChanged, { ids })
  const { plists, agents, cron, discovery, termination, docker, launchctl, brew, notes } =
    createCoreServices({
      runner,
      elevate,
      home: app.getPath('home'),
      getXmlIndent: xmlIndentOf,
      getCronRetainDays: () => store.get().cronLogRetainDays,
      getNotesDir: () =>
        resolveNotesDir({
          notesDir: store.get().notesDir,
          home: app.getPath('home'),
          // E2E 强制覆盖:否则自动化验证会往用户真实笔记目录里写(见 e2eUserData 的说明)
          e2eUserData
        }),
      onServicesChange: (r, polling) => broadcast(IPC_EVENTS.servicesUpdated, toServicesPayload(r, polling)),
      onNotesChange: notifyNotesChanged,
      // AI/MCP 的写工具直接走领域服务,不经过 renderer store —— 变更后必须推一次事件,
      // 否则「新建/启停」后列表会一直停在旧状态,只有重启应用才刷新。
      onAgentsChange: () => broadcast(IPC_EVENTS.agentsChanged),
      onAgentsMembershipChange: () => broadcast(IPC_EVENTS.agentsChanged),
      // 应用内删除走系统废纸篓(用户可恢复);独立进程没有 shell,退回 <dir>/.trash/
      trashNote: (path) => shell.trashItem(path),
      log: (m) => console.log(`[notes] ${m}`)
    })
  // 菜单栏只在启停还没结束时转。已经在跑的 Agent 不算。界面和 AI 工具走的是同一个 agents 对象。
  const agentOps = agents.ops.bind(agents)
  const agentBrew = agents.brewAction.bind(agents)
  const trackAgentOp = async <T>(work: () => Promise<T>): Promise<T> => {
    trayAgentOps += 1
    pushTrayActivity()
    try {
      return await work()
    } finally {
      trayAgentOps = Math.max(0, trayAgentOps - 1)
      pushTrayActivity()
    }
  }
  // 启用、停用也是一次有始有终的操作，和启动、停止一样计入。
  agents.ops = (id, action) => trackAgentOp(() => agentOps(id, action))
  agents.brewAction = (kind, id) => trackAgentOp(() => agentBrew(kind, id))
  // 建窗前只需要主题先落位:窗口底色与过渡页配色都读 nativeTheme.themeSource(见 appearance.ts)
  applyThemeSource(store.get())

  // draw.io 离线资源:默认在线,首次切换离线时下载到 userData/drawio/v<版本>/
  // E2E 不碰 50MB 真实包:协议层直接提供实现同一套 embed 协议的 stub 页面。
  const drawioStub = process.env['LAUNCHER_E2E_DRAWIO_STUB'] === '1'
  const drawio = createDrawioPack({
    userDataDir: app.getPath('userData'),
    stub: drawioStub,
    fetchImpl: (input, init) => net.fetch(input, init),
    log: (m) => console.log(`[drawio] ${m}`)
  })

  // 安装来源探测的记忆化入口(IPC 与更新控制器共用;首个消费者来问时才 spawn)
  const getInstallChannel = (): Promise<InstallChannel> =>
    (channelProbe ??= detectInstallChannel({ runner }))

  // 应用内更新:状态机在 main(下载/替换不依赖渲染层是否挂载)。
  // 网络走 Electron 的 net.fetch —— 它遵守系统代理,企业内网/镜像下比 Node 的 fetch 可靠。
  const updater = createUpdateController({
    currentVersion: () => app.getVersion(),
    hostVersion: process.getSystemVersion(),
    arch: process.arch === 'arm64' ? 'arm64' : 'x64',
    // dev 下 process.execPath 是 Electron 本体,不是 .app —— 只能给命令行兜底
    bundlePath: app.isPackaged ? appBundleFromExecutable(process.execPath) : null,
    userDataDir: app.getPath('userData'),
    runner,
    getChannel: getInstallChannel,
    fetchImpl: ((input: RequestInfo | URL, init?: RequestInit) =>
      net.fetch(input as never, init as never)) as typeof fetch,
    broadcast: (state) => {
      broadcast(IPC_EVENTS.appUpdateChanged, state)
      // 检查更新是后台动作，不转。下载、校验、安装才算进行中。
      trayUpdate = updateTrayBusy(state.phase)
      pushTrayActivity()
    },
    quit: () => app.quit(),
    // E2E 测试缝:e2e 跑的是未打包的 out/,bundlePath 为 null → 真实探测永远是 none,
    // 横幅不会出现。只在隔离 profile 下生效,生产环境不受影响。
    resolveMode:
      e2eUserData !== undefined && process.env['LAUNCHER_E2E_UPDATE_MODE'] === 'self'
        ? async () => ({ mode: 'self', brewPath: null, caskAppPath: null, reason: null })
        : undefined,
    log: (m) => console.log(`[update] ${m}`)
  })
  app.once('before-quit', () => updater.dispose())

  // 自动检查:启动后先查一次,之后每 10 分钟。e2e 会用更短的间隔(见 LAUNCHER_UPDATE_CHECK_*)。
  const envMs = (name: string, fallback: number): number => {
    const n = Number(process.env[name])
    return Number.isFinite(n) && n >= 200 ? Math.trunc(n) : fallback
  }
  const updateScheduler = createUpdateScheduler({
    check: (opts) => updater.check(opts),
    getPhase: () => updater.getState().phase,
    getAutoEnabled: () => store.get().autoUpdateCheck,
    firstDelayMs: envMs('LAUNCHER_UPDATE_CHECK_FIRST_MS', 15_000),
    intervalMs: envMs('LAUNCHER_UPDATE_CHECK_INTERVAL_MS', 10 * 60 * 1000),
    log: (m) => console.log(`[update-check] ${m}`)
  })
  app.once('before-quit', () => updateScheduler.stop())
  // ready 标记必须等「启动序完成 + 渲染层正常应用树」两个信号都到齐;两个信号谁先来都行。
  updateBootReady = createUpdateBootReady(() => updater.markReady())

  // AI 助手(阶段 4):pi 引擎 + ToolRegistry + 内置会话 —— 同步装配,不含网络/重磁盘活
  const ai = createAiStack({
    store,
    services: { plists, agents, cron, discovery, termination, docker, launchctl, brew, notes },
    home: app.getPath('home'),
    userDataDir: app.getPath('userData'),
    emit: (ev) => {
      broadcast(IPC_EVENTS.aiRunEvent, ev)
      // run 在 finally 里才清空。结束事件到达时 isRunning() 仍是 true，所以只看事件类型。
      if (ev.type === 'run_start') trayAi = true
      else if (ev.type === 'run_end' || ev.type === 'run_error') trayAi = false
      else return
      pushTrayActivity()
    }
  })

  // 笔记同步。秘密和快照都在 userData,不进笔记目录。MCP 进程不走这里。
  const userDataDir = app.getPath('userData')
  const notesSyncSecrets = createSyncSecrets({ path: join(userDataDir, 'notes-sync-secrets.json') })
  const syncHttp = {
    fetch: ((input: RequestInfo | URL, init?: RequestInit) => net.fetch(input as never, init as never)) as typeof fetch
  }
  const notesRoot = (): string =>
    resolveNotesDir({
      notesDir: store.get().notesDir,
      home: app.getPath('home'),
      e2eUserData
    })
  const vaultSync = createVaultSync({
    getRoot: notesRoot,
    getIgnore: () => store.get().notesSync.ignore,
    getTargetId: () => '',
    getStore: () => {
      const cfg = store.get().notesSync
      if (!cfg.enabled) return null
      return connectSync(cfg, notesSyncSecrets, syncHttp)?.store ?? null
    },
    statePath: join(userDataDir, 'notes-sync-state.json'),
    maxBytes: () => connectSync(store.get().notesSync, notesSyncSecrets, syncHttp)?.maxBytes ?? 0,
    debounceMs: 30_000,
    onPulled: () => {
      // 拉取是外部写入。扫一遍让打开着的笔记走现有的重载/冲突,不在这里改 lastKnownRevision
      void notes.list().then((payload) => broadcast(IPC_EVENTS.notesChanged, { ids: payload.notes.map((n) => n.id) }))
    },
    trash: (path) => shell.trashItem(path),
    log: (m) => console.log(`[notes-sync] ${m}`),
    onStatus: (status) => {
      traySync = status.phase === 'running'
      pushTrayActivity()
    }
  })
  const publishSync = (): void => {
    const status: NotesSyncStatus = { ...vaultSync.status(), hasSecret: {} }
    broadcast(IPC_EVENTS.notesSyncChanged, status)
  }
  const syncTest = async (): Promise<{ ok: boolean; message: string }> => {
    const connected = connectSync(store.get().notesSync, notesSyncSecrets, syncHttp)
    if (connected === null) return { ok: false, message: '还没填完' }
    try {
      await connected.store.list()
      return { ok: true, message: '' }
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) }
    }
  }

  // 运行态轮询不放进 createCoreServices:MCP 进程复用那份装配,它没有窗口。
  agentRuntime = createAgentRuntimeWatch({
    agents,
    getWindow: () => mainWindow,
    broadcast: (snap) => broadcast(IPC_EVENTS.agentsRuntime, snap),
    log: (m) => console.log(`[agents] ${m}`)
  })

  // ⚠ 顺序约束(别顺手调换):
  //   · 主题必须在建窗**之前**(否则窗口底色跟随系统而不是应用主题);
  //   · registerIpc() 也必须在建窗**之前** —— 渲染层启动瞬间就会调 settings:get / agents:list;
  //   · 其余副作用(Dock/Tray/登录项/fs.watch = registry.apply 的剩余部分、服务发现、安装来源
  //     探测、MCP 起服)一律放到建窗**之后**:它们要 spawn 子进程(brew 冷启动可达数秒),
  //     与渲染层冷解析抢 I/O,而窗口早出现一秒、过渡页就能多覆盖一秒。
  // 端口转发(SSH 隧道):先加载规则并回收上次崩溃残留。
  // 建窗前创建是为了 registerIpc 能拿到;自动启动放到建窗之后,且只处理勾选了的回环规则。
  const forwards = createPortForwardService({
    userDataDir: app.getPath('userData'),
    getRules: () => store.get().portForwards,
    saveRules: (rules) => {
      store.save({ portForwards: rules })
    },
    onUpdate: () => {
      broadcast(IPC_EVENTS.forwardsChanged, forwards.snapshot())
      trayForwards = countTrayForwards()
      pushTrayActivity()
    },
    // E2E 用可控的假 ssh 验证转发链路；只在隔离 profile 下生效，生产仍走系统 ssh
    resolveSsh: () => (e2eUserData && process.env['LAUNCHER_E2E_FORWARD_SSH']) || resolveSshPath()
  })
  trayForwardsService = forwards
  // 停止期间状态仍是 running，快照里看不出来。停到进程退出之前都算进行中。
  const forwardStop = forwards.stop.bind(forwards)
  forwards.stop = (id) => {
    trayForwardStops += 1
    pushTrayActivity()
    return forwardStop(id).finally(() => {
      trayForwardStops = Math.max(0, trayForwardStops - 1)
      pushTrayActivity()
    })
  }
  app.once('before-quit', () => forwards.dispose())
  const sshHosts = createSshHostService({
    homeDir: app.getPath('home'),
    // E2E 使用隔离 profile 里的配置，避免读取/依赖真实 ~/.ssh/config
    sshConfigPath: e2eUserData ? join(e2eUserData, '.ssh', 'config') : undefined,
    resolveSsh: () => (e2eUserData && process.env['LAUNCHER_E2E_FORWARD_SSH']) || resolveSshPath()
  })

  registerIpc({
    store,
    tray: trayCtl,
    agents,
    runtime: agentRuntime,
    cron,
    discovery,
    termination,
    docker,
    forwards,
    sshHosts,
    // 懒发起 + 记忆化:第一个消费者来问时才 spawn(它在建窗之后,不再和渲染层抢启动期的 I/O)
    getInstallChannel,
    ai,
    notes,
    quickNote,
    notifyNotesChanged,
    drawio,
    updater,
    sync: { engine: vaultSync, secrets: notesSyncSecrets, test: syncTest }
  })

  // 先清掉开发缓存再开窗。清缓存放在建窗之后会拖过 3 秒看门狗，窗口会在页面画出来之前被掀开。
  await ensureDevRendererCacheCleared()
  createWindow()
  startupDone = true
  // 窗口已经出来再拉自动启动的隧道,避免 ssh 连接拖慢开窗
  forwards.startAuto()
  // 只清理上一轮安装残留;ready 标记要等启动序完成且渲染层进入正常应用树后再写
  // (见 update-boot-ready.ts:建完窗就写会让升级助手的 30s 回滚看门狗提前失效)。
  updater.cleanupOnBoot()

  // 建窗后才跑:全量 applier(各 applier 幂等;此前只落位过主题)+ 设置变更订阅
  registry.apply(store.get())
  store.onChange((s) => registry.apply(s))
  // 设置被外部改动/重置后,停掉规则已不存在或已变化的隧道(规则只由 setter 改时这里无操作)
  store.onChange(() => forwards.reconcile())

  // 笔记目录换了 → 监听要跟着换。watcher 的目录在 start() 时绑定,不重建就会一直盯着旧目录
  // (界面照常工作,只是外部改动不再上报 —— 属于「静默失效」,所以要显式处理)。
  let watchedNotesDir = store.get().notesDir
  store.onChange((s) => {
    if (s.notesDir === watchedNotesDir) return
    watchedNotesDir = s.notesDir
    notes.stop()
    notes.start()
  })

  discovery.start() // 启动扫一次(侧边栏角标初值);页面激活后按 3s 轮询
  agentRuntime.start() // 计时器先挂上;页面没打开、窗口不在前台时 tick 直接返回
  trayForwards = countTrayForwards()
  pushTrayActivity()
  // 附件协议:预览加载笔记目录内的图片(唯一入口,三道闸见 services/notes-protocol.ts)
  handleNotesProtocol(
    () =>
      resolveNotesDir({
        notesDir: store.get().notesDir,
        home: app.getPath('home'),
        e2eUserData
      }),
    (m) => console.log(`[notes] ${m}`)
  )
  // draw.io 离线资源:只服务 userData 下的固定版本目录(路径穿越闸在这一层)
  handleDrawioProtocol({
    userDataDir: app.getPath('userData'),
    stub: drawioStub,
    log: (m) => console.log(`[drawio] ${m}`)
  })
  notes.start() // 笔记目录 fs.watch(仅上报外部改动;正确性不依赖它 —— list() 每次都 stat)

  // 目录变动(应用自己的保存、以及访达里的改动)都进同步。去抖在引擎里。
  notes.onDirChange(() => {
    if (store.get().notesSync.enabled) vaultSync.notifyLocalChange()
  })
  // 较长的一轮,盖住没触发目录事件的情况。设置关掉就空转。
  const syncInterval = setInterval(() => {
    if (store.get().notesSync.enabled) void vaultSync.syncNow().then(publishSync)
  }, 15 * 60 * 1000)
  app.once('before-quit', () => {
    clearInterval(syncInterval)
    vaultSync.stop()
  })

  // launchd 日志轮转:user 作用域且位于 ~/Library/Logs 下的 stdout/stderr。
  // 建窗后才启动,启动 5s 后跑一轮,之后每小时;settings 改动在下一轮生效。
  const agentLogRotation = createAgentLogRotation({
    agents,
    home: app.getPath('home'),
    getMaxMB: () => store.get().agentLogMaxMB,
    getKeep: () => store.get().agentLogKeep,
    log: (m) => console.log(`[agent-log] ${m}`)
  })
  agentLogRotation.start()
  app.once('before-quit', () => agentLogRotation.stop())
  // 建窗之后再启动:首次检查避开启动序,且此时设置文件已加载完
  updateScheduler.start()

  // 首次运行:目录完全为空时放一篇「随心手记示例」进去(见 domains/note-sample.ts)。
  // 不 await —— 它只是个引导,失败了也不该拖住启动。
  const syncSample = (): void => {
    const lang = store.get().language
    void notes
      .ensureSample({
        title: sampleNoteTitle(lang),
        body: sampleNoteBody(lang),
        // 示例自己带标签:标签面板、筛选与搜索置顶才有真实数据可演示
        tags: sampleNoteTags(lang),
        onSeed: () =>
          seedSampleAssets(
            resolveNotesDir({ notesDir: store.get().notesDir, home: app.getPath('home'), e2eUserData })
          ),
        // 另一种语言的版本:用来认出「那篇是我们的示例,而且用户没动过」
        other: {
          title: sampleNoteTitle(otherLang(lang)),
          body: sampleNoteBody(otherLang(lang)),
          tags: sampleNoteTags(otherLang(lang))
        }
      })
      .then((r) => {
        if (r === 'created') console.log('[notes] 已写入示例笔记')
        else if (r === 'switched') console.log('[notes] 示例笔记已跟随界面语言切换')
      })
      .catch((err) => console.error('[notes] 示例笔记失败', err))
  }
  syncSample()
  // 换语言时再对一次:示例若还没被改过,就跟着换过去。
  // onChange 只给新值,所以上一次的语言自己记 —— 不能靠回调的第二个参数
  let lastLang = store.get().language
  store.onChange((s) => {
    if (s.language === lastLang) return
    lastLang = s.language
    syncSample()
  })

  // MCP 端点起服放在建窗之后:它只影响 MCP 客户端,不该拖慢首屏;
  // 顺带修掉「抛错 → whenReady 回调 unhandled rejection → 整个启动序中断」的隐患
  void ai.start().catch((err) => console.error('[mcp] 启动失败', err))

  // Dock 图标点击 / 重新打开应用 → 唤起(Dock 点击由 macOS 的 applicationShouldHandleReopen 触发,必发此事件)
  app.on('activate', () => showMainWindow())

  // 最后再放行 ready 标记:到这里建窗后的关键初始化(registry / notes / discovery / 文件监听)
  // 都已成功执行;这之前任何同步抛错都会跳过它(升级助手会按启动失败回滚)。
  // 若渲染层还没上报 ready,门控会继续等它;两者都到齐才写 ready 标记。
  updateBootReady?.startupComplete()
}

app.whenReady().then(async () => {
  // 重复启动(第二次点图标)时 app.quit() 已经在上面调过了 —— 这里直接收手:
  // 继续往下走会白建一扇窗口、起一遍服务(第二次启动的窗口还会随退出闪一下)
  if (!gotLock) return
  // accessory 不占 Dock、不换菜单栏。要在第一次露出窗口之前设下,
  // 否则启动那一下仍会把用户当前应用换掉。
  if (e2eQuiet() && process.platform === 'darwin') {
    app.setActivationPolicy('accessory')
  }
  try {
    await startApp()
  } catch (err) {
    // 启动序里任何一处抛错都不能变成「进程活着但永远没有窗口」:兜底建一扇显示失败的窗口,
    // 并把 startupDone 置位,让 Dock/托盘/第二次启动这些唤起路径仍然可用。
    console.error('[boot] 启动序失败', err)
    bootLog(`startup failed: ${String(err)}`)
    try {
      if (!mainWindow) createWindow()
      startupDone = true
      const fail = (): void => bootGate?.fail()
      void mainWindow?.loadURL(bootErrorPage(String(err))).then(fail, fail)
    } catch (inner) {
      console.error('[boot] 兜底窗口也建不出来', inner)
    }
  }
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

// menubarOnly 关窗只隐藏,退出须经 Tray 菜单 / Cmd+Q(默认 macOS 行为保留)
app.on('before-quit', () => {
  agentRuntime?.stop()
  // 允许 quit 流程真正退出(绕过 close 的 hide 拦截)
  mainWindow?.removeAllListeners('close')
  mainWindow?.destroy()
})

// IPC 注册:settings 读写重置 / app 信息 / 外链打开 / Agent 角标计数 / 定时任务(阶段 2);设置变更广播到所有窗口

import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { existsSync, promises as fsp } from 'node:fs'
import { join } from 'node:path'
import {
  IPC,
  IPC_EVENTS,
  type AppInfo,
  type QuickNoteChrome,
  type QuickNoteFrameInput,
  type QuickNoteMoveInput,
  type QuickNoteResizeInput,
  type ContainerAction,
  type InstallChannel,
  type NoteExportMarkdownInput,
  type PickedFile,
  type PickFileMode,
  isQuickNoteId,
  quickNoteText,
  type QuickNotePinResult,
  type QuickNoteSaveInput,
  type QuickNoteSaveResult,
  type SavePdfInput,
  type SaveTextFileInput,
  type ServicesListPayload,
  type NotesSyncStatus,
  type SettingsPatch
} from '../shared/ipc'
import { encodeTextBytes } from '../shared/text-file'
import { pickExportPath } from './domains/export-target'
import { renderPdf } from './services/pdf-export'
import { isAllowedExternalUrl } from '../shared/url-guard'
import { clampQuickNoteOpacity, readStickyOverride, QUICK_NOTE_SHADES, QUICK_NOTE_THEMES } from '../shared/quick-note-appearance'
import type { AgentScope, CloneInput, CronJob, CronScope, RenameInput, SaveFormInput, SaveXmlInput } from '../shared/models'
import type { AgentService } from './services/agent-service'
import type { AgentRuntimeWatch } from './services/agent-runtime'
import type { CrontabService } from './services/crontab-service'
import type { DockerService } from './services/docker-service'
import { toServicesPayload as buildServicesPayload } from './services/process-discovery'
import type { ProcessDiscovery, ScanResult } from './services/process-discovery'
import type { PortForwardService } from './services/port-forward-service'
import type { SshHostService } from './services/ssh-host-service'
import type { PortForwardRule } from '../shared/forwards'
import type { TerminationService } from './services/termination'
import type { SettingsStore } from './settings/store'
import type { TrayController } from './settings/types'
import type { AiStack } from './ai'
import type { NotesService } from './services/notes-service'
import type { QuickNoteWindowController } from './services/quick-note-window'
import type { DrawioPack } from './services/drawio-pack'
import type { DrawioStatusEvent } from '../shared/drawio'
import type { UpdateController } from './services/update-controller'
import type { VaultSync } from './services/vault-sync/service'
import { SYNC_SECRET_IDS, type SyncSecretId, type SyncSecrets } from './services/vault-sync/secrets'
import type {
  NoteCreateInput,
  NoteFileCreateInput,
  NoteFileRenameInput,
  NoteFileSaveInput,
  NoteExternalProbeInput,
  NoteImportInput,
  NoteRemoveInput,
  NoteRenameInput,
  NoteSaveAssetInput,
  NoteSaveInput
} from '../shared/notes'
import { baseNameOf, canOpenFileExternally, noteFileKind, splitFileExt } from '../shared/notes'
import type {
  AiApprovalInput,
  AiAutoApproveInput,
  AiBranchInput,
  AiGetMessagesOpts,
  AiRetractInput,
  AiSendInput
} from '../shared/ipc'
import type { AiProviderId } from '../shared/settings'

export interface IpcDeps {
  store: SettingsStore
  tray: TrayController
  agents: AgentService
  /** 运行态轮询。MCP 进程不传:它没有窗口,也不该扫 launchctl。 */
  runtime?: AgentRuntimeWatch
  cron: CrontabService
  discovery: ProcessDiscovery
  termination: TerminationService
  docker: DockerService
  /** 端口转发(SSH 隧道)运行态 */
  forwards: PortForwardService
  /** SSH 主机只读辅助 */
  sshHosts: SshHostService
  /**
   * 安装来源(brew/npm/manual),决定「检查更新」给哪条升级命令。
   * 传的是**一个 promise** 而不是结果:探测里要跑 `brew list --cask`(冷启动可达数秒),
   * 不能挡在建窗之前;但也不能先返回 'manual' 再改 —— 渲染层 useAppInfo 是模块级一次性缓存,
   * 先拿到 manual 会整个会话显示错误的升级命令。故两个消费者各自 await 它。
   */
  getInstallChannel: () => Promise<InstallChannel>
  /** AI 助手(阶段 4):会话/引擎/授权;MCP 端点由它一并管着 */
  ai: AiStack
  /** 笔记(阶段 5) */
  notes: NotesService
  /** 快速便签置顶小窗(独立渲染入口) */
  quickNote: QuickNoteWindowController
  /**
   * 新建/保存后主动推 notes:changed。NotesService.create/save 自己不推送,
   * 目录监听又只盯根目录且非递归 —— 写进 `便签/`、`日记/` 的笔记不会可靠触发主窗口刷新。
   */
  notifyNotesChanged: (ids: string[]) => void
  /** draw.io 离线资源包(按需下载/校验/解压) */
  drawio: DrawioPack
  /** 应用内更新(检查/下载/重启) */
  updater: UpdateController
  /** 笔记同步。独立进程不传:它没有网络和设置 */
  sync?: { engine: VaultSync; secrets: SyncSecrets; test: () => Promise<{ ok: boolean; message: string }> }
}

export function registerIpc(deps: IpcDeps): void {
  const { store } = deps

  // 负载构造单一来源在 process-discovery(推送侧 index.ts 共用同一条,避免字段漂移)
  const toServicesPayload = (r: ScanResult): ServicesListPayload =>
    buildServicesPayload(r, deps.discovery.polling)
  const findService = (id: string): { pid?: number; cmd: string } | undefined =>
    deps.discovery.getLast().services.find((s) => s.id === id)
  ipcMain.handle(IPC.settingsGet, () => store.get())

  ipcMain.handle(IPC.settingsSet, (_e, patch: SettingsPatch) => {
    return store.save(patch ?? {})
  })

  ipcMain.handle(IPC.settingsReset, () => store.reset())

  ipcMain.handle(
    IPC.appInfo,
    async (): Promise<AppInfo> => ({
      arch: process.arch,
      platform: process.platform,
      version: app.getVersion(),
      isPackaged: app.isPackaged,
      installChannel: await deps.getInstallChannel()
    })
  )

  ipcMain.handle(IPC.openExternal, (_e, url: string) => {
    if (!isAllowedExternalUrl(url)) {
      throw new Error(`blocked external url: ${String(url)}`)
    }
    console.log(`[ipc] openExternal ${url}`)
    // E2E:真的拉起系统浏览器会抢焦点且不可控。日志保留,调用本身短路。
    if (process.env['LAUNCHER_E2E_STUB_OPEN'] === '1') return
    return shell.openExternal(url)
  })

  // renderer 上报运行中 Agent 计数(menubarBadge 角标;数据在 renderer,阶段 1 换真实源后 main 自算)
  ipcMain.handle(IPC.agentsBadge, (_e, count: unknown) => {
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 0 || count > 999) {
      throw new Error(`invalid badge count: ${String(count)}`)
    }
    deps.tray.setBadgeCount(count)
  })

  // ── 应用内更新(状态机在 main;渲染层只发意图,进度走 appUpdateChanged 事件) ──
  ipcMain.handle(IPC.appUpdateState, () => deps.updater.getState())
  ipcMain.handle(IPC.appUpdateCheck, () => deps.updater.check())
  ipcMain.handle(IPC.appUpdateDownload, () => deps.updater.download())
  ipcMain.handle(IPC.appUpdateApply, () => deps.updater.apply())
  ipcMain.handle(IPC.appUpdateCancel, () => deps.updater.cancel())
  ipcMain.handle(IPC.appUpdateResult, () => deps.updater.consumeResult())
  ipcMain.handle(IPC.appUpdateRevealLog, async (): Promise<string | null> => {
    const path = deps.updater.logPath()
    if (path === null || !existsSync(path)) return null
    shell.showItemInFolder(path)
    return path
  })

  // ── 原生对话框(渲染层传意图,系统对话框选路径;文件读写都在 main) ──
  ipcMain.handle(IPC.shellPickFile, async (e, opts: { mode: PickFileMode; title?: string }): Promise<PickedFile | null> => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const isPlist = opts?.mode === 'plist'
    const isWar = opts?.mode === 'war'
    const r = await dialog.showOpenDialog(win ?? undefined as never, {
      title: opts?.title,
      defaultPath: isPlist
        ? join(app.getPath('home'), 'Library/LaunchAgents')
        : isWar
          ? app.getPath('downloads')
          : '/usr/local/bin',
      properties: ['openFile', 'showHiddenFiles'],
      filters: isPlist
        ? [{ name: 'Property List', extensions: ['plist'] }]
        : isWar
          ? [{ name: 'draw.io Web 包', extensions: ['war'] }]
          : undefined
    })
    if (r.canceled || r.filePaths.length === 0) return null
    const path = r.filePaths[0]
    let content: string | null = null
    if (isPlist) {
      const st = await fsp.stat(path)
      if (st.size > 1024 * 1024) throw new Error('plist 文件过大(>1MB)')
      content = await fsp.readFile(path, 'utf8')
    }
    return { path, content }
  })

  ipcMain.handle(IPC.shellSaveText, async (e, opts: SaveTextFileInput): Promise<string | null> => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const path = await pickExportPath(win, {
      title: opts?.title,
      suggestedName: opts?.suggestedName ?? 'export.txt',
      filters: opts?.filters
    })
    if (path === null) return null
    // 原文导出要保留 BOM/行尾;没有 encoding/eol 就维持旧的 UTF-8 写法
    const bytes =
      opts?.encoding !== undefined && opts?.eol !== undefined
        ? encodeTextBytes(opts.encoding, opts.eol, opts.content ?? '')
        : (opts?.content ?? '')
    await fsp.writeFile(path, bytes)
    const size = typeof bytes === 'string' ? Buffer.byteLength(bytes) : bytes.byteLength
    console.log(`[note-export] write ${path} ${size}`)
    return path
  })

  // 导出 PDF:隐藏窗口打印一段 HTML。见 services/pdf-export.ts 的取舍说明。
  ipcMain.handle(IPC.shellSavePdf, async (e, opts: SavePdfInput): Promise<string | null> => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const path = await pickExportPath(win, {
      title: opts?.title,
      suggestedName: opts?.suggestedName ?? 'export.pdf',
      filters: [{ name: 'PDF', extensions: ['pdf'] }]
    })
    if (path === null) return null
    const pdf = await renderPdf({ html: opts?.html ?? '' })
    await fsp.writeFile(path, pdf)
    console.log(`[note-export] pdf ${path} ${pdf.byteLength}`)
    return path
  })

  // 只截发起这次调用的窗口,并且矩形必须落在页面里。不能拿来截别的屏幕。
  ipcMain.handle(
    IPC.shellSaveViewportPng,
    async (
      e,
      opts: { x: number; y: number; width: number; height: number; suggestedName: string; title?: string }
    ): Promise<string | null> => {
      const win = BrowserWindow.fromWebContents(e.sender)
      if (win === null) return null
      const [contentWidth, contentHeight] = win.getContentSize()
      const x = Math.round(Number(opts?.x))
      const y = Math.round(Number(opts?.y))
      const width = Math.round(Number(opts?.width))
      const height = Math.round(Number(opts?.height))
      if (![x, y, width, height].every((n) => Number.isFinite(n))) return null
      if (width < 1 || height < 1 || width > 8000 || height > 8000) return null
      if (x < 0 || y < 0 || x + width > contentWidth + 1 || y + height > contentHeight + 1) return null
      const image = await e.sender.capturePage({
        x,
        y,
        width: Math.min(width, contentWidth - x),
        height: Math.min(height, contentHeight - y)
      })
      const suggested = typeof opts?.suggestedName === 'string' ? opts.suggestedName.replace(/[/\\]/g, '') : ''
      const r = await dialog.showSaveDialog(win, {
        title: opts?.title,
        defaultPath: suggested === '' ? 'canvas.png' : suggested,
        filters: [{ name: 'PNG', extensions: ['png'] }]
      })
      if (r.canceled || !r.filePath) return null
      await fsp.writeFile(r.filePath, image.toPNG())
      console.log(`[ipc] saveViewportPng ${r.filePath}`)
      return r.filePath
    }
  )

  // ── Launch Agents(阶段 1) ──
  ipcMain.handle(IPC.agList, () => deps.agents.list())
  ipcMain.handle(IPC.agSetWatch, (_e, on: boolean) => {
    deps.runtime?.setWatch(on)
  })
  ipcMain.handle(IPC.agBrewAction, (_e, kind: 'start' | 'stop', id: string) => deps.agents.brewAction(kind, id))
  ipcMain.handle(IPC.agCreateDraft, (_e, scope: AgentScope, label: string) => deps.agents.createDraft(scope, label))
  ipcMain.handle(IPC.agSaveForm, (_e, input: SaveFormInput) => deps.agents.saveForm(input))
  ipcMain.handle(IPC.agRename, (_e, input: RenameInput) => deps.agents.renameAgent(input))
  ipcMain.handle(IPC.agRemove, (_e, id: string, expectedRevision: string) => deps.agents.remove(id, expectedRevision))
  ipcMain.handle(IPC.agClone, (_e, input: CloneInput) => deps.agents.clone(input))
  ipcMain.handle(IPC.agOps, (_e, id: string, action: 'start' | 'stop' | 'restart' | 'reload' | 'enable' | 'disable') => deps.agents.ops(id, action))
  ipcMain.handle(IPC.agReadDocument, (_e, id: string) => deps.agents.readDocument(id))
  ipcMain.handle(IPC.agSaveXml, (_e, input: SaveXmlInput) => deps.agents.saveXml(input))
  ipcMain.handle(IPC.agReadStatus, (_e, id: string) => deps.agents.readStatus(id))
  ipcMain.handle(IPC.agReadLogs, (_e, id: string, source: 'file' | 'system') => deps.agents.readLogs(id, source))
  ipcMain.handle(IPC.agClearLogs, (_e, id: string) => deps.agents.clearLogs(id))
  ipcMain.handle(IPC.agValidateXml, (_e, xml: string) => deps.agents.validateXml(xml))
  ipcMain.handle(IPC.agCheckMissing, (_e, candidates: { scope: AgentScope; label: string }[]) =>
    deps.agents.checkMissing(candidates ?? [])
  )
  // 日志文件在访达中显示(路径解析在 agent-service,揭示在 shell)
  ipcMain.handle(IPC.shellRevealLog, async (_e, id: string): Promise<string | null> => {
    const path = await deps.agents.logFilePath(id)
    if (path === null || !existsSync(path)) return null
    shell.showItemInFolder(path)
    return path
  })

  // ── 定时任务(阶段 2) ──
  ipcMain.handle(IPC.cronList, () => deps.cron.list())
  ipcMain.handle(IPC.cronCreate, (_e, job: Omit<CronJob, 'id'>) => deps.cron.create(job))
  ipcMain.handle(IPC.cronUpdate, (_e, job: CronJob, patch: Partial<CronJob>) => deps.cron.update(job, patch))
  ipcMain.handle(IPC.cronRemove, (_e, job: CronJob) => deps.cron.remove(job))
  ipcMain.handle(IPC.cronReadLog, (_e, id: string, name?: string) => deps.cron.readLog(id, name))
  ipcMain.handle(IPC.cronListLogs, (_e, id: string) => deps.cron.listLogs(id))
  ipcMain.handle(IPC.cronDeleteLog, (_e, id: string, name: string) => deps.cron.deleteLog(id, name))
  ipcMain.handle(IPC.cronCleanupLogs, () => deps.cron.cleanupLogs())
  ipcMain.handle(IPC.cronWriteHeader, (_e, scope: CronScope, text: string) => deps.cron.writeHeader(scope, text))

  // ── 端口服务(阶段 3) ──
  ipcMain.handle(IPC.svcList, async () => {
    const r = await deps.discovery.scanOnce()
    return toServicesPayload(r)
  })
  ipcMain.handle(IPC.svcKill, async (_e, id: string, opts?: { privileged?: boolean }) => {
    const pid = Number.parseInt(id.split(':')[0], 10)
    if (!Number.isInteger(pid) || pid <= 0) throw new Error(`invalid service id: ${id}`)
    const outcome = await deps.termination.kill(pid, opts)
    void deps.discovery.scanOnce() // 立即反映(不等下一轮轮询)
    return outcome
  })
  ipcMain.handle(IPC.svcRestart, async (_e, id: string, opts?: { privileged?: boolean }) => {
    const job = findService(id)
    if (!job) return { ok: false, newPid: null, error: 'notFound' }
    const r = await deps.termination.restart(job.pid ?? 0, job.cmd, opts)
    void deps.discovery.scanOnce()
    return r
  })
  ipcMain.handle(IPC.svcContainerAction, async (_e, id: string, action: ContainerAction) => {
    await deps.docker.action(id, action)
    void deps.discovery.scanOnce()
  })
  ipcMain.handle(IPC.svcSetPolling, async (_e, enabled: boolean) => {
    deps.discovery.setPolling(enabled)
    const r = await deps.discovery.scanOnce()
    return toServicesPayload(r)
  })
  // ── 端口转发(SSH 隧道) ──
  ipcMain.handle(IPC.forwardsList, () => deps.forwards.list())
  ipcMain.handle(IPC.forwardsAdd, (_e, rule: Omit<PortForwardRule, 'id'>) => deps.forwards.add(rule))
  ipcMain.handle(IPC.forwardsUpdate, (_e, rule: PortForwardRule) => deps.forwards.update(rule))
  ipcMain.handle(IPC.forwardsRemove, (_e, id: string) => deps.forwards.remove(id))
  ipcMain.handle(IPC.forwardsStart, (_e, id: string) => deps.forwards.start(id))
  ipcMain.handle(IPC.forwardsStop, (_e, id: string) => deps.forwards.stop(id))
  ipcMain.handle(IPC.forwardsSshHosts, () => deps.sshHosts.listHosts())
  ipcMain.handle(IPC.forwardsResolveSshHost, (_e, host: string) => deps.sshHosts.resolveHost(host))
  ipcMain.handle(IPC.forwardsCheckSshHost, (_e, host: string) => deps.sshHosts.checkHost(host))
  // 端口扫描是进程级的:主窗口的笔记页 / 服务页,以及独立的便签小窗都可能同时要它。
  // 按 webContents 记账 —— 关掉一个窗口只撤自己那一份,全部离开才真的停;
  // 直接传 boolean 的话,关掉便签小窗会把主窗口里还在看的服务卡片一起冻住。
  const serviceWatchers = new Set<number>()
  const serviceWatcherCleanup = new Set<number>()
  const syncServiceActive = (): void => deps.discovery.setActive(serviceWatchers.size > 0)
  ipcMain.handle(IPC.svcSetActive, (event, active: boolean) => {
    const wc = event.sender
    if (active) {
      serviceWatchers.add(wc.id)
      if (!serviceWatcherCleanup.has(wc.id)) {
        serviceWatcherCleanup.add(wc.id)
        wc.once('destroyed', () => {
          serviceWatcherCleanup.delete(wc.id)
          serviceWatchers.delete(wc.id)
          syncServiceActive()
        })
      }
    } else {
      serviceWatchers.delete(wc.id)
    }
    syncServiceActive()
  })

  // 设置任意写入(main 自身 applier 或 renderer patch)后广播
  store.onChange((s) => {
    for (const w of BrowserWindow.getAllWindows()) {
      w.webContents.send(IPC_EVENTS.settingsChanged, s)
    }
  })

  // cronLogRetainDays 变更 → 立即执行一次日志清理(不必等下一次 list 的节流窗口)
  let lastRetainDays = store.get().cronLogRetainDays
  store.onChange((s) => {
    if (s.cronLogRetainDays !== lastRetainDays) {
      lastRetainDays = s.cronLogRetainDays
      void deps.cron.cleanupLogs()
    }
  })

  // ── AI 助手(阶段 4) ──
  // Key 只有「送进去」的方向:setKey 收明文,返回的状态里只有 hasKey 布尔
  ipcMain.handle(IPC.aiGetState, () => deps.ai.chat.getEngineState())
  ipcMain.handle(IPC.aiSetKey, (_e, providerId: AiProviderId, apiKey: string) =>
    deps.ai.chat.setKey(providerId, String(apiKey ?? ''))
  )
  ipcMain.handle(IPC.aiClearKey, (_e, providerId: AiProviderId) => deps.ai.chat.clearKey(providerId))
  ipcMain.handle(IPC.aiRevealKey, (_e, providerId: AiProviderId) => deps.ai.chat.revealKey(providerId))
  ipcMain.handle(IPC.aiTestConnection, (_e, providerId: AiProviderId) => deps.ai.chat.testConnection(providerId))
  ipcMain.handle(IPC.aiListSessions, () => deps.ai.chat.listSessions())
  ipcMain.handle(IPC.aiCreateSession, () => deps.ai.chat.createSession())
  ipcMain.handle(IPC.aiDeleteSession, (_e, id: string) => deps.ai.chat.deleteSession(String(id)))
  ipcMain.handle(IPC.aiGetMessages, (_e, sessionId: string, opts?: AiGetMessagesOpts) =>
    deps.ai.chat.getMessages(String(sessionId), opts)
  )
  ipcMain.handle(IPC.aiSend, (_e, input: AiSendInput) => deps.ai.chat.send(input))
  ipcMain.handle(IPC.aiRetract, (_e, input: AiRetractInput) => deps.ai.chat.retract(input))
  ipcMain.handle(IPC.aiBranch, (_e, input: AiBranchInput) => deps.ai.chat.branch(input))
  ipcMain.handle(IPC.aiAbort, () => deps.ai.chat.abort())
  ipcMain.handle(IPC.aiRespondApproval, (_e, input: AiApprovalInput) => deps.ai.chat.respondApproval(input))
  ipcMain.handle(IPC.aiSetAutoApprove, (_e, input: AiAutoApproveInput) => deps.ai.chat.setAutoApprove(input))
  ipcMain.handle(IPC.aiSkills, () => deps.ai.chat.skills())
  ipcMain.handle(IPC.aiCatalog, (_e, providerId: AiProviderId) => deps.ai.chat.catalog(providerId))
  ipcMain.handle(IPC.aiMcpInfo, () => deps.ai.mcpInfo())
  ipcMain.handle(IPC.aiInstallMcpLink, () => deps.ai.installMcpLink())

  // ── 笔记(阶段 5) ──
  // 薄转发:逻辑全在 NotesService,与应用外(MCP stdio)共用同一份实现
  ipcMain.handle(IPC.notesList, () => deps.notes.list())
  ipcMain.handle(IPC.notesRead, (_e, id: string) => deps.notes.read(String(id)))
  ipcMain.handle(IPC.notesCreate, (_e, input: NoteCreateInput) => deps.notes.create(input))
  ipcMain.handle(IPC.notesSave, (_e, input: NoteSaveInput) => deps.notes.save(input))
  ipcMain.handle(IPC.notesExportMarkdown, (_e, input: NoteExportMarkdownInput) =>
    deps.notes.exportMarkdown(input)
  )
  ipcMain.handle(IPC.notesRename, (_e, input: NoteRenameInput) => deps.notes.rename(input))
  ipcMain.handle(IPC.notesRemove, (_e, input: NoteRemoveInput) => deps.notes.remove(input))
  ipcMain.handle(IPC.notesSearch, (_e, query: string, limit?: number) =>
    deps.notes.search(String(query ?? ''), limit)
  )
  ipcMain.handle(IPC.notesDir, () => deps.notes.dir())
  ipcMain.handle(IPC.notesSaveAsset, (_e, input: NoteSaveAssetInput) => deps.notes.saveAsset(input))
  ipcMain.handle(IPC.notesCreateFolder, (_e, input: { parent: string; name: string }) =>
    deps.notes.createFolder({ parent: String(input?.parent ?? ''), name: String(input?.name ?? '') })
  )
  ipcMain.handle(IPC.notesRemoveFolder, (_e, id: string) => deps.notes.removeFolder({ id: String(id) }))
  ipcMain.handle(IPC.notesRenameFolder, (_e, input: { id: string; name: string }) =>
    deps.notes.renameFolder({ id: String(input?.id ?? ''), name: String(input?.name ?? '') })
  )
  ipcMain.handle(
    IPC.notesMove,
    (_e, input: { id?: unknown; parent?: unknown; kind?: unknown }) =>
      deps.notes.move({
        id: String(input?.id ?? ''),
        parent: String(input?.parent ?? ''),
        // 缺省不猜成笔记:无扩展名文件和同名笔记会撞车,猜错就把旁边那份搬走
        kind: input?.kind as 'note' | 'folder' | 'file'
      })
  )
  ipcMain.handle(IPC.notesSaveOrder, (_e, folders: unknown) => deps.notes.saveOrder(folders))
  ipcMain.handle(IPC.notesImport, (_e, input: NoteImportInput) =>
    deps.notes.importPaths({
      target: String(input?.target ?? ''),
      paths: Array.isArray(input?.paths) ? input.paths.map(String) : []
    })
  )
  ipcMain.handle(IPC.notesProbeExternal, (_e, input: NoteExternalProbeInput) =>
    deps.notes.probeExternal({
      source: String(input?.source ?? ''),
      host: String(input?.host ?? '')
    })
  )
  ipcMain.handle(IPC.notesRemoveFile, (_e, path: string) =>
    deps.notes.removeFile(String(path ?? ''))
  )
  ipcMain.handle(IPC.notesStatFile, (_e, path: string) => deps.notes.statFile(String(path ?? '')))
  ipcMain.handle(IPC.notesReadFile, (_e, path: string) => deps.notes.readFile(String(path ?? '')))
  ipcMain.handle(IPC.notesReadFileBytes, (_e, path: string, maxBytes?: number) =>
    deps.notes.readFileBytes(String(path ?? ''), typeof maxBytes === 'number' ? maxBytes : undefined)
  )
  ipcMain.handle(IPC.notesSaveFile, (_e, input: NoteFileSaveInput) =>
    deps.notes.saveFile({
      path: String(input?.path ?? ''),
      text: typeof input?.text === 'string' ? input.text : '',
      expectedRevision: String(input?.expectedRevision ?? ''),
      force: input?.force === true
    })
  )
  ipcMain.handle(IPC.notesCreateFile, (_e, input: NoteFileCreateInput) =>
    deps.notes.createFile({
      parent: String(input?.parent ?? ''),
      name: String(input?.name ?? '')
    })
  )
  ipcMain.handle(IPC.notesRenameFile, (_e, input: NoteFileRenameInput) =>
    deps.notes.renameFile({
      path: String(input?.path ?? ''),
      name: String(input?.name ?? '')
    })
  )

  // ── 快速便签 ──
  ipcMain.handle(IPC.quickNoteOpen, () => {
    deps.quickNote.open()
  })
  ipcMain.handle(IPC.quickNoteHide, (e, all: unknown) => {
    deps.quickNote.hide(e.sender, all === true)
  })
  ipcMain.handle(IPC.quickNoteIsOpen, () => deps.quickNote.isOpen())
  ipcMain.handle(IPC.quickNoteOpenCount, () => deps.quickNote.openCount())
  ipcMain.handle(IPC.quickNoteOpenIds, () => deps.quickNote.openIds())
  ipcMain.handle(IPC.quickNotePending, (e) => deps.quickNote.pending(e.sender))
  // 拖动透明度是高频单向消息,不走 invoke
  ipcMain.on(IPC.quickNoteChrome, (e, chrome: QuickNoteChrome | undefined) => {
    deps.quickNote.setChrome(e.sender, { opacity: clampQuickNoteOpacity(chrome?.opacity) })
  })
  ipcMain.handle(IPC.quickNoteFrame, (e, input: QuickNoteFrameInput | undefined) => {
    if (input === undefined || input === null) return deps.quickNote.frame(e.sender)
    return deps.quickNote.setCollapsed(e.sender, input.collapsed === true, input.animate !== false)
  })
  ipcMain.handle(IPC.quickNoteResize, (e, input: QuickNoteResizeInput) => {
    return deps.quickNote.resize(e.sender, input)
  })
  // 拖动是高频单向消息,不走 invoke
  ipcMain.on(IPC.quickNoteMove, (e, input: QuickNoteMoveInput | undefined) => {
    if (input === undefined || input === null) return
    deps.quickNote.move(e.sender, input)
  })
  // 指针进出:只认布尔,收起条的静置透明度靠它切换
  ipcMain.on(IPC.quickNoteHover, (e, hovered: unknown) => {
    deps.quickNote.setHover(e.sender, hovered === true)
  })
  ipcMain.handle(IPC.quickNotePin, async (_e, id: unknown): Promise<QuickNotePinResult> => {
    const requested = typeof id === 'string' ? id : ''
    const dir = store.get().quickNoteDir
    // 小窗只改便签目录里的文件。别的笔记留在主窗口,不从这里写出去
    if (!isQuickNoteId(requested, dir)) return { ok: false, message: 'not-sticky' }
    const note = await deps.notes.read(requested)
    if (note === null) return { ok: false, message: 'not-found' }
    deps.quickNote.pin({
      id: note.id,
      revision: note.revision,
      text: quickNoteText(note.title, note.body),
      ...(note.stickyTheme !== undefined ? { stickyTheme: note.stickyTheme } : {}),
      ...(note.stickyShade !== undefined ? { stickyShade: note.stickyShade } : {})
    })
    return { ok: true }
  })
  ipcMain.handle(IPC.quickNoteUnpin, (_e, id: unknown): QuickNotePinResult => {
    const requested = typeof id === 'string' ? id : ''
    if (!isQuickNoteId(requested, store.get().quickNoteDir)) {
      return { ok: false, message: 'not-sticky' }
    }
    if (!deps.quickNote.unpin(requested)) return { ok: false, message: 'not-pinned' }
    return { ok: true }
  })
  ipcMain.handle(
    IPC.quickNoteSave,
    async (e, input: QuickNoteSaveInput): Promise<QuickNoteSaveResult> => {
      const raw = typeof input?.text === 'string' ? input.text : ''
      // 统一换行,再整体去掉首尾空白:第一行标题、其余正文
      const text = raw.replace(/\r\n?/g, '\n').trim()
      if (text === '') return { ok: false, message: 'empty' }
      const [first, ...rest] = text.split('\n')
      const title = first.trim()
      if (title === '') return { ok: false, message: 'empty' }
      const body = rest.join('\n').trimStart()
      // 只在这次保存带了字段时才改 frontmatter。空串 = 删掉这篇上的覆盖
      const stickyTheme =
        input?.stickyTheme === undefined
          ? undefined
          : (readStickyOverride(input.stickyTheme, QUICK_NOTE_THEMES) ?? '')
      const stickyShade =
        input?.stickyShade === undefined
          ? undefined
          : (readStickyOverride(input.stickyShade, QUICK_NOTE_SHADES) ?? '')
      const stickyMeta = {
        ...(stickyTheme !== undefined ? { stickyTheme } : {}),
        ...(stickyShade !== undefined ? { stickyShade } : {})
      }
      const dir = store.get().quickNoteDir
      const requested = typeof input?.id === 'string' ? input.id : ''
      const expectedRevision = typeof input?.expectedRevision === 'string' ? input.expectedRevision : ''
      // 只改自己目录里的那篇。别的 id 当成新的一张,避免小窗写到任意笔记上
      const sameNote =
        isQuickNoteId(requested, dir) && expectedRevision !== ''
      try {
        if (sameNote) {
          const saved = await deps.notes.save({
            id: requested,
            body,
            expectedRevision,
            meta: { title, ...stickyMeta }
          })
          if (saved.ok && !('removed' in saved)) {
            deps.notifyNotesChanged([saved.note.id])
            deps.quickNote.markPinned(e.sender, saved.note.id)
            return { ok: true, id: saved.note.id, revision: saved.note.revision }
          }
          if (!saved.ok && saved.kind === 'conflict') {
            // 桌面上这张就是用户正在看的内容:用最新 revision 再写一次,不把小窗卡死
            const again = await deps.notes.save({
              id: requested,
              body,
              expectedRevision: saved.latest.revision,
              meta: { title, ...stickyMeta },
              force: true
            })
            if (again.ok && !('removed' in again)) {
              deps.notifyNotesChanged([again.note.id])
              deps.quickNote.markPinned(e.sender, again.note.id)
              return { ok: true, id: again.note.id, revision: again.note.revision }
            }
            return {
              ok: false,
              message: !again.ok && again.kind !== 'conflict' ? again.message : 'conflict'
            }
          }
          if (!saved.ok && saved.kind !== 'not-found') {
            return { ok: false, message: saved.message }
          }
          // not-found:文件已被删,下面按新的一篇重新创建
        }
        const note = await deps.notes.create({
          title,
          body,
          parent: dir,
          ...stickyMeta
        })
        // create() 不广播(见 IpcDeps.notifyNotesChanged 的说明)
        deps.notifyNotesChanged([note.id])
        // 保存后留在桌面上,不收起
        deps.quickNote.markPinned(e.sender, note.id)
        return { ok: true, id: note.id, revision: note.revision }
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) }
      }
    }
  )

  // ── draw.io 离线资源包 ──
  ipcMain.handle(IPC.drawioStatus, () => deps.drawio.status())
  ipcMain.handle(IPC.drawioCancel, () => {
    deps.drawio.cancel()
  })
  ipcMain.handle(IPC.drawioDownload, async (e) => {
    const send = (event: DrawioStatusEvent): void => {
      if (!e.sender.isDestroyed()) e.sender.send(IPC_EVENTS.drawioChanged, event)
    }
    const initial = await deps.drawio.status()
    send({ status: { ...initial, downloading: true } })
    try {
      const status = await deps.drawio.download((progress) => {
        send({ status: { ...initial, downloading: true }, progress })
      })
      send({ status })
      return { ok: true, status }
    } catch (err) {
      const status = await deps.drawio.status()
      send({ status })
      return { ok: false, status, message: errorText(err) }
    }
  })
  ipcMain.handle(IPC.drawioImportWar, async (_e, warPath: unknown) => {
    try {
      const status = await deps.drawio.importWar(String(warPath ?? ''))
      return { ok: true, status }
    } catch (err) {
      return { ok: false, status: await deps.drawio.status(), message: errorText(err) }
    }
  })

  ipcMain.handle(IPC.notesOpenFile, async (_e, path: string) => {
    const abs = deps.notes.resolveNoteFile(String(path ?? ''))
    if (abs === null) return { ok: false, message: '文件不存在或不在笔记目录内' }
    // 白板 / 图表是应用自己的格式,交给系统应用只会看到裸 JSON / XML。
    const name = baseNameOf(abs)
    if (!canOpenFileExternally(noteFileKind(splitFileExt(name).ext, name))) {
      return { ok: false, message: '白板和图表不支持用默认应用打开' }
    }
    // E2E 不能真的拉起系统应用(会抢焦点、在 CI 上不可控);只验证到路径解析这一层
    if (process.env['LAUNCHER_E2E_STUB_OPEN'] === '1') {
      console.log(`[note-open] ${abs}`)
      return { ok: true }
    }
    const error = await shell.openPath(abs)
    return error === '' ? { ok: true } : { ok: false, message: error }
  })
  ipcMain.handle(IPC.notesReveal, async (_e, id?: string) => {
    // E2E 不真的在访达里打开目录(会抢焦点);只验证解析到的路径
    if (process.env['LAUNCHER_E2E_STUB_OPEN'] === '1') {
      console.log(
        `[note-reveal] ${typeof id === 'string' && id !== '' ? id : deps.notes.dir()}`
      )
      return
    }
    if (typeof id === 'string' && id !== '') {
      const note = await deps.notes.read(id)
      if (note) {
        const file = join(deps.notes.dir(), `${id}.md`)
        shell.showItemInFolder(file)
        return
      }
      const file = deps.notes.resolveNoteFile(id)
      if (file !== null) {
        shell.showItemInFolder(file)
        return
      }
    }
    await shell.openPath(deps.notes.dir())
  })

  // ── 笔记同步 ──
  // 状态只含布尔,秘密明文只在设置页点眼睛时取一次
  const isSecretId = (provider: string): provider is SyncSecretId =>
    (SYNC_SECRET_IDS as readonly string[]).includes(provider)
  const syncStatus = (): NotesSyncStatus => {
    const base = deps.sync?.engine.status() ?? {
      phase: 'idle' as const,
      lastSyncAt: 0,
      conflicts: [],
      errors: []
    }
    const hasSecret: NotesSyncStatus['hasSecret'] = {}
    for (const id of SYNC_SECRET_IDS) hasSecret[id] = deps.sync?.secrets.has(id) ?? false
    return { ...base, hasSecret }
  }
  ipcMain.handle(IPC.notesSyncStatus, () => syncStatus())
  const pushSync = (): NotesSyncStatus => {
    const status = syncStatus()
    for (const w of BrowserWindow.getAllWindows()) {
      if (w.isDestroyed() || w.webContents.isDestroyed()) continue
      w.webContents.send(IPC_EVENTS.notesSyncChanged, status)
    }
    return status
  }
  ipcMain.handle(IPC.notesSyncNow, async () => {
    if (deps.sync) await deps.sync.engine.syncNow()
    return pushSync()
  })
  ipcMain.handle(IPC.notesSyncResolve, async (_e, path: string, keep: 'local' | 'remote') => {
    if (deps.sync && (keep === 'local' || keep === 'remote')) {
      await deps.sync.engine.resolve(String(path ?? ''), keep)
    }
    return pushSync()
  })
  ipcMain.handle(IPC.notesSyncSetSecret, (_e, provider: string, secret: string) => {
    if (!deps.sync || !isSecretId(provider)) return syncStatus()
    deps.sync.secrets.set(provider, String(secret ?? ''))
    return syncStatus()
  })
  ipcMain.handle(IPC.notesSyncRevealSecret, (_e, provider: string) => {
    if (!deps.sync || !isSecretId(provider)) return ''
    return deps.sync.secrets.get(provider) ?? ''
  })
  ipcMain.handle(IPC.notesSyncTest, () => deps.sync?.test() ?? { ok: false, message: '同步未启用' })
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

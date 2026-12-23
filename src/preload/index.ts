import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { APP_NAME } from '../shared/constants'
import { IPC, IPC_EVENTS, type IpcEventChannel } from '../shared/ipc'
import { normalizeSettings } from '../shared/settings'
import type { DrawioStatusEvent } from '../shared/drawio'
import type { LauncherApi } from '../shared/api'

// main 经 additionalArguments 注入的首帧设置(--launcher-initial-settings=<json>)
function readInitialSettings(): ReturnType<typeof normalizeSettings> {
  const arg = process.argv.find((a) => a.startsWith('--launcher-initial-settings='))
  if (!arg) return normalizeSettings(undefined)
  try {
    return normalizeSettings(JSON.parse(arg.slice('--launcher-initial-settings='.length)))
  } catch {
    return normalizeSettings(undefined)
  }
}

// 事件订阅白名单:防渲染层监听任意通道
const EVENT_CHANNELS: readonly IpcEventChannel[] = [
  IPC_EVENTS.settingsChanged,
  IPC_EVENTS.agentsDirChanged,
  IPC_EVENTS.agentsChanged,
  IPC_EVENTS.agentsRuntime,
  IPC_EVENTS.servicesUpdated,
  IPC_EVENTS.forwardsChanged,
  IPC_EVENTS.aiRunEvent,
  IPC_EVENTS.notesChanged,
  IPC_EVENTS.appUpdateChanged,
  IPC_EVENTS.notesSyncChanged,
  IPC_EVENTS.drawioChanged,
  IPC_EVENTS.quickNoteShown,
  IPC_EVENTS.quickNoteScheme,
  IPC_EVENTS.quickNoteDesktop
]

const api: LauncherApi = {
  appName: APP_NAME,
  versions: {
    electron: process.versions.electron,
    node: process.versions.node,
    chrome: process.versions.chrome
  },
  initialSettings: readInitialSettings(),
  // Electron 44 移除了 File.path;拖入的文件只能在 preload 里取路径
  filePath: (file) => webUtils.getPathForFile(file as Parameters<typeof webUtils.getPathForFile>[0]),
  getSettings: () => ipcRenderer.invoke(IPC.settingsGet),
  setSettings: (patch) => ipcRenderer.invoke(IPC.settingsSet, patch),
  resetSettings: () => ipcRenderer.invoke(IPC.settingsReset),
  getAppInfo: () => ipcRenderer.invoke(IPC.appInfo),
  openExternal: (url) => ipcRenderer.invoke(IPC.openExternal, url),
  pickFile: (opts) => ipcRenderer.invoke(IPC.shellPickFile, opts),
  saveTextFile: (opts) => ipcRenderer.invoke(IPC.shellSaveText, opts),
  savePdf: (opts) => ipcRenderer.invoke(IPC.shellSavePdf, opts),
  saveViewportPng: (opts) => ipcRenderer.invoke(IPC.shellSaveViewportPng, opts),
  reportBadgeCount: (count) => ipcRenderer.invoke(IPC.agentsBadge, count),
  // 启动进度上报:单向 send(不需要回执),main 据此决定何时显示窗口
  notifyBootPainted: (phase) => ipcRenderer.send(IPC.appBootPainted, phase),
  updates: {
    getState: () => ipcRenderer.invoke(IPC.appUpdateState),
    check: () => ipcRenderer.invoke(IPC.appUpdateCheck),
    download: () => ipcRenderer.invoke(IPC.appUpdateDownload),
    apply: () => ipcRenderer.invoke(IPC.appUpdateApply),
    cancel: () => ipcRenderer.invoke(IPC.appUpdateCancel),
    consumeResult: () => ipcRenderer.invoke(IPC.appUpdateResult),
    revealLog: () => ipcRenderer.invoke(IPC.appUpdateRevealLog)
  },
  agents: {
    list: () => ipcRenderer.invoke(IPC.agList),
    setWatch: (on) => ipcRenderer.invoke(IPC.agSetWatch, on),
    brewAction: (kind, id) => ipcRenderer.invoke(IPC.agBrewAction, kind, id),
    createDraft: (scope, label) => ipcRenderer.invoke(IPC.agCreateDraft, scope, label),
    readDocument: (id) => ipcRenderer.invoke(IPC.agReadDocument, id),
    saveForm: (input) => ipcRenderer.invoke(IPC.agSaveForm, input),
    saveXml: (input) => ipcRenderer.invoke(IPC.agSaveXml, input),
    renameAgent: (input) => ipcRenderer.invoke(IPC.agRename, input),
    remove: (id, expectedRevision) => ipcRenderer.invoke(IPC.agRemove, id, expectedRevision),
    clone: (input) => ipcRenderer.invoke(IPC.agClone, input),
    ops: (id, action) => ipcRenderer.invoke(IPC.agOps, id, action),
    readStatus: (id) => ipcRenderer.invoke(IPC.agReadStatus, id),
    readLogs: (id, source) => ipcRenderer.invoke(IPC.agReadLogs, id, source),
    clearLogs: (id) => ipcRenderer.invoke(IPC.agClearLogs, id),
    validateXml: (xml) => ipcRenderer.invoke(IPC.agValidateXml, xml),
    checkMissing: (candidates) => ipcRenderer.invoke(IPC.agCheckMissing, candidates),
    revealLog: (id) => ipcRenderer.invoke(IPC.shellRevealLog, id)
  },
  cron: {
    list: () => ipcRenderer.invoke(IPC.cronList),
    create: (job) => ipcRenderer.invoke(IPC.cronCreate, job),
    update: (job, patch) => ipcRenderer.invoke(IPC.cronUpdate, job, patch),
    remove: (job) => ipcRenderer.invoke(IPC.cronRemove, job),
    readLog: (id, name) => ipcRenderer.invoke(IPC.cronReadLog, id, name),
    listLogs: (id) => ipcRenderer.invoke(IPC.cronListLogs, id),
    deleteLog: (id, name) => ipcRenderer.invoke(IPC.cronDeleteLog, id, name),
    cleanupLogs: () => ipcRenderer.invoke(IPC.cronCleanupLogs),
    writeHeader: (scope, text) => ipcRenderer.invoke(IPC.cronWriteHeader, scope, text)
  },
  services: {
    list: () => ipcRenderer.invoke(IPC.svcList),
    kill: (id, opts) => ipcRenderer.invoke(IPC.svcKill, id, opts ?? {}),
    restart: (id, opts) => ipcRenderer.invoke(IPC.svcRestart, id, opts ?? {}),
    containerAction: (id, action) => ipcRenderer.invoke(IPC.svcContainerAction, id, action),
    setPolling: (enabled) => ipcRenderer.invoke(IPC.svcSetPolling, enabled),
    setActive: (active) => ipcRenderer.invoke(IPC.svcSetActive, active)
  },
  forwards: {
    list: () => ipcRenderer.invoke(IPC.forwardsList),
    add: (rule) => ipcRenderer.invoke(IPC.forwardsAdd, rule),
    update: (rule) => ipcRenderer.invoke(IPC.forwardsUpdate, rule),
    remove: (id) => ipcRenderer.invoke(IPC.forwardsRemove, id),
    start: (id) => ipcRenderer.invoke(IPC.forwardsStart, id),
    stop: (id) => ipcRenderer.invoke(IPC.forwardsStop, id),
    sshHosts: () => ipcRenderer.invoke(IPC.forwardsSshHosts),
    resolveSshHost: (host) => ipcRenderer.invoke(IPC.forwardsResolveSshHost, host),
    checkSshHost: (host) => ipcRenderer.invoke(IPC.forwardsCheckSshHost, host)
  },
  onEvent: (channel, cb) => {
    if (!EVENT_CHANNELS.includes(channel)) {
      throw new Error(`event channel not allowed: ${channel}`)
    }
    const listener = (_e: Electron.IpcRendererEvent, payload: unknown): void => cb(payload)
    ipcRenderer.on(channel, listener)
    return () => ipcRenderer.removeListener(channel, listener)
  },
  ai: {
    getState: () => ipcRenderer.invoke(IPC.aiGetState),
    setKey: (providerId, apiKey) => ipcRenderer.invoke(IPC.aiSetKey, providerId, apiKey),
    clearKey: (providerId) => ipcRenderer.invoke(IPC.aiClearKey, providerId),
    revealKey: (providerId) => ipcRenderer.invoke(IPC.aiRevealKey, providerId),
    testConnection: (providerId) => ipcRenderer.invoke(IPC.aiTestConnection, providerId),
    listSessions: () => ipcRenderer.invoke(IPC.aiListSessions),
    createSession: () => ipcRenderer.invoke(IPC.aiCreateSession),
    deleteSession: (id) => ipcRenderer.invoke(IPC.aiDeleteSession, id),
    getMessages: (sessionId, opts) => ipcRenderer.invoke(IPC.aiGetMessages, sessionId, opts),
    send: (input) => ipcRenderer.invoke(IPC.aiSend, input),
    retract: (input) => ipcRenderer.invoke(IPC.aiRetract, input),
    branch: (input) => ipcRenderer.invoke(IPC.aiBranch, input),
    abort: () => ipcRenderer.invoke(IPC.aiAbort),
    respondApproval: (input) => ipcRenderer.invoke(IPC.aiRespondApproval, input),
    setAutoApprove: (input) => ipcRenderer.invoke(IPC.aiSetAutoApprove, input),
    skills: () => ipcRenderer.invoke(IPC.aiSkills),
    catalog: (providerId) => ipcRenderer.invoke(IPC.aiCatalog, providerId),
    mcpInfo: () => ipcRenderer.invoke(IPC.aiMcpInfo),
    installMcpLink: () => ipcRenderer.invoke(IPC.aiInstallMcpLink)
  },
  notes: {
    list: () => ipcRenderer.invoke(IPC.notesList),
    read: (id) => ipcRenderer.invoke(IPC.notesRead, id),
    create: (input) => ipcRenderer.invoke(IPC.notesCreate, input),
    save: (input) => ipcRenderer.invoke(IPC.notesSave, input),
    exportMarkdown: (input) => ipcRenderer.invoke(IPC.notesExportMarkdown, input),
    rename: (input) => ipcRenderer.invoke(IPC.notesRename, input),
    remove: (input) => ipcRenderer.invoke(IPC.notesRemove, input),
    search: (query, limit) => ipcRenderer.invoke(IPC.notesSearch, query, limit),
    dir: () => ipcRenderer.invoke(IPC.notesDir),
    reveal: (id) => ipcRenderer.invoke(IPC.notesReveal, id),
    saveAsset: (input) => ipcRenderer.invoke(IPC.notesSaveAsset, input),
    createFolder: (input) => ipcRenderer.invoke(IPC.notesCreateFolder, input),
    removeFolder: (id) => ipcRenderer.invoke(IPC.notesRemoveFolder, id),
    renameFolder: (input) => ipcRenderer.invoke(IPC.notesRenameFolder, input),
    move: (input) => ipcRenderer.invoke(IPC.notesMove, input),
    saveOrder: (folders) => ipcRenderer.invoke(IPC.notesSaveOrder, folders),
    import: (input) => ipcRenderer.invoke(IPC.notesImport, input),
    probeExternal: (input) => ipcRenderer.invoke(IPC.notesProbeExternal, input),
    removeFile: (path) => ipcRenderer.invoke(IPC.notesRemoveFile, path),
    openFile: (path) => ipcRenderer.invoke(IPC.notesOpenFile, path),
    statFile: (path) => ipcRenderer.invoke(IPC.notesStatFile, path),
    readFile: (path) => ipcRenderer.invoke(IPC.notesReadFile, path),
    readFileBytes: (path, maxBytes) => ipcRenderer.invoke(IPC.notesReadFileBytes, path, maxBytes),
    saveFile: (input) => ipcRenderer.invoke(IPC.notesSaveFile, input),
    createFile: (input) => ipcRenderer.invoke(IPC.notesCreateFile, input),
    renameFile: (input) => ipcRenderer.invoke(IPC.notesRenameFile, input)
  },
  quickNote: {
    open: () => ipcRenderer.invoke(IPC.quickNoteOpen),
    hide: (all) => ipcRenderer.invoke(IPC.quickNoteHide, all),
    isOpen: () => ipcRenderer.invoke(IPC.quickNoteIsOpen),
    openCount: () => ipcRenderer.invoke(IPC.quickNoteOpenCount),
    openIds: () => ipcRenderer.invoke(IPC.quickNoteOpenIds),
    pin: (id) => ipcRenderer.invoke(IPC.quickNotePin, id),
    unpin: (id) => ipcRenderer.invoke(IPC.quickNoteUnpin, id),
    pending: () => ipcRenderer.invoke(IPC.quickNotePending),
    save: (input) => ipcRenderer.invoke(IPC.quickNoteSave, input),
    // 拖动透明度每帧都可能发一条,和 move / hover 一样发完即走
    setChrome: (chrome) => ipcRenderer.send(IPC.quickNoteChrome, chrome),
    frame: (input) => ipcRenderer.invoke(IPC.quickNoteFrame, input),
    resize: (input) => ipcRenderer.invoke(IPC.quickNoteResize, input),
    // 拖动每帧都可能发一条,用 send 不等回执,窗口才跟手
    move: (input) => ipcRenderer.send(IPC.quickNoteMove, input),
    // 指针进出只是状态切换,同样发完即走
    hover: (hovered) => ipcRenderer.send(IPC.quickNoteHover, hovered === true)
  },
  notesSync: {
    status: () => ipcRenderer.invoke(IPC.notesSyncStatus),
    syncNow: () => ipcRenderer.invoke(IPC.notesSyncNow),
    resolve: (path, keep) => ipcRenderer.invoke(IPC.notesSyncResolve, path, keep),
    setSecret: (provider, secret) => ipcRenderer.invoke(IPC.notesSyncSetSecret, provider, secret),
    revealSecret: (provider) => ipcRenderer.invoke(IPC.notesSyncRevealSecret, provider),
    test: () => ipcRenderer.invoke(IPC.notesSyncTest)
  },
  drawio: {
    status: () => ipcRenderer.invoke(IPC.drawioStatus),
    download: () => ipcRenderer.invoke(IPC.drawioDownload),
    cancel: () => ipcRenderer.invoke(IPC.drawioCancel),
    importWar: (warPath) => ipcRenderer.invoke(IPC.drawioImportWar, warPath),
    onStatus: (cb) => {
      const listener = (_e: Electron.IpcRendererEvent, payload: unknown): void => {
        cb(payload as DrawioStatusEvent)
      }
      ipcRenderer.on(IPC_EVENTS.drawioChanged, listener)
      return () => ipcRenderer.removeListener(IPC_EVENTS.drawioChanged, listener)
    }
  }
}

contextBridge.exposeInMainWorld('launcher', api)

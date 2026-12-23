// IPC 通道常量与负载类型(main ↔ preload ↔ renderer 契约,防字符串漂移)

import type { AgentScope, CronJob } from './models'
import type { CronScope, DockerContainer, DockerUnavailableReason, PortService } from './models'
import type { LauncherSettings, NotesSyncProvider } from './settings'
import type { AiApprovalDecision, AiAttachment, AiMention, AiUserSegment } from './ai'
import type { ExportFileFilter } from './note-export'
import type { NoteFileTextEncoding, NoteMetaPatch } from './notes'
import type { PortForwardRule } from './forwards'

// ── invoke 通道 ──
export const IPC = {
  settingsGet: 'settings:get',
  settingsSet: 'settings:set',
  settingsReset: 'settings:reset',
  appInfo: 'app:info',
  openExternal: 'shell:openExternal',
  shellPickFile: 'shell:pickFile',
  shellSaveText: 'shell:saveText',
  shellSavePdf: 'shell:savePdf',
  shellSaveViewportPng: 'shell:saveViewportPng',
  shellRevealLog: 'agents:revealLog',
  agentsBadge: 'agents:badgeCount',
  /** 启动进度上报(renderer → main,单向):决定窗口何时显示,见 main/services/boot-gate.ts */
  appBootPainted: 'app:bootPainted',
  // ── Launch Agents(阶段 1) ──
  agList: 'agents:list',
  /** 页面可见或抽屉开着时让 main 轮询运行态(窗口不在前台时 main 侧仍会停) */
  agSetWatch: 'agents:setWatch',
  agBrewAction: 'agents:brewAction',
  agCreateDraft: 'agents:createDraft',
  agSaveForm: 'agents:saveForm',
  agRename: 'agents:rename',
  agRemove: 'agents:remove',
  agClone: 'agents:clone',
  agOps: 'agents:ops',
  agReadDocument: 'agents:readDocument',
  agSaveXml: 'agents:saveXml',
  agReadStatus: 'agents:readStatus',
  agReadLogs: 'agents:readLogs',
  agClearLogs: 'agents:clearLogs',
  agValidateXml: 'agents:validateXml',
  agCheckMissing: 'agents:checkMissing',
  /** 旧的「只检查」入口;新流程用 appUpdate* 系列,保留常量避免旧渲染层/测试漂移 */
  appCheckUpdates: 'app:checkUpdates',
  // ── 应用更新(检查/下载/准备/重启) ──
  appUpdateState: 'app:updateState',
  appUpdateCheck: 'app:updateCheck',
  appUpdateDownload: 'app:updateDownload',
  appUpdateApply: 'app:updateApply',
  appUpdateCancel: 'app:updateCancel',
  appUpdateResult: 'app:updateResult',
  appUpdateRevealLog: 'app:updateRevealLog',
  // ── 定时任务(阶段 2) ──
  cronList: 'cron:list',
  cronCreate: 'cron:create',
  cronUpdate: 'cron:update',
  cronRemove: 'cron:remove',
  cronReadLog: 'cron:readLog',
  cronListLogs: 'cron:listLogs',
  cronDeleteLog: 'cron:deleteLog',
  cronCleanupLogs: 'cron:cleanupLogs',
  cronWriteHeader: 'cron:writeHeader',
  // ── 端口服务(阶段 3) ──
  svcList: 'services:list',
  svcKill: 'services:kill',
  svcRestart: 'services:restart',
  svcContainerAction: 'services:containerAction',
  svcSetPolling: 'services:setPolling',
  svcSetActive: 'services:setActive',
  // ── 端口转发(SSH 隧道) ──
  forwardsList: 'forwards:list',
  forwardsAdd: 'forwards:add',
  forwardsUpdate: 'forwards:update',
  forwardsRemove: 'forwards:remove',
  forwardsStart: 'forwards:start',
  forwardsStop: 'forwards:stop',
  forwardsSshHosts: 'forwards:sshHosts',
  forwardsResolveSshHost: 'forwards:resolveSshHost',
  forwardsCheckSshHost: 'forwards:checkSshHost',
  // ── AI 助手(阶段 4) ──
  aiGetState: 'ai:getState',
  aiSetKey: 'ai:setKey',
  aiClearKey: 'ai:clearKey',
  aiRevealKey: 'ai:revealKey',
  aiTestConnection: 'ai:testConnection',
  aiListSessions: 'ai:listSessions',
  aiCreateSession: 'ai:createSession',
  aiDeleteSession: 'ai:deleteSession',
  aiGetMessages: 'ai:getMessages',
  aiSend: 'ai:send',
  aiRetract: 'ai:retract',
  /** 基于某条助手消息创建分支会话 */
  aiBranch: 'ai:branch',
  aiAbort: 'ai:abort',
  aiRespondApproval: 'ai:respondApproval',
  aiSetAutoApprove: 'ai:setAutoApprove',
  aiSkills: 'ai:skills',
  aiInstallMcpLink: 'ai:installMcpLink',
  aiCatalog: 'ai:catalog',
  aiMcpInfo: 'ai:mcpInfo',
  // ── 笔记(阶段 5)──
  notesList: 'notes:list',
  notesRead: 'notes:read',
  notesCreate: 'notes:create',
  notesSave: 'notes:save',
  /** 拼出完整 .md(含 frontmatter)供导出,不写盘 */
  notesExportMarkdown: 'notes:exportMarkdown',
  notesRename: 'notes:rename',
  notesRemove: 'notes:remove',
  notesSearch: 'notes:search',
  /** 生效目录(设置里为空时是默认路径) */
  notesDir: 'notes:dir',
  /** 在访达中显示(id 省略 → 打开目录本身) */
  notesReveal: 'notes:reveal',
  /** 图片/附件落盘,返回相对笔记目录的路径 */
  notesSaveAsset: 'notes:saveAsset',
  /** 新建目录(目录笔记) */
  notesCreateFolder: 'notes:createFolder',
  /** 删除目录(连同其中的笔记进废纸篓) */
  notesRemoveFolder: 'notes:removeFolder',
  /** 目录改名 */
  notesRenameFolder: 'notes:renameFolder',
  /** 跨目录移动(笔记与目录共用) */
  notesMove: 'notes:move',
  /** 保存目录树自定义顺序(整份替换,写进笔记库) */
  notesSaveOrder: 'notes:saveOrder',
  /** 把 OS 文件/文件夹原样复制进目标目录 */
  notesImport: 'notes:import',
  /** 白板外部文件在这台电脑上还在不在(不读内容) */
  notesProbeExternal: 'notes:probeExternal',
  /** 删除文件(进系统废纸篓) */
  notesRemoveFile: 'notes:removeFile',
  /** 用系统默认应用打开文件(相对笔记目录的路径) */
  notesOpenFile: 'notes:openFile',
  /** 文件元信息与类型(不读内容) */
  notesStatFile: 'notes:statFile',
  /** 读文本文件(按 BOM 探测编码;二进制/超限回占位) */
  notesReadFile: 'notes:readFile',
  /** 读原始字节(Office / 压缩包 / PSD / 3D 查看器) */
  notesReadFileBytes: 'notes:readFileBytes',
  /** 按原编码/EOL 写回文本文件(CAS) */
  notesSaveFile: 'notes:saveFile',
  /** 在指定目录新建空文件(非 Markdown) */
  notesCreateFile: 'notes:createFile',
  /** 重命名文件(完整新文件名,含扩展名) */
  notesRenameFile: 'notes:renameFile',
  // ── 快速便签(独立置顶小窗) ──
  quickNoteOpen: 'quickNote:open',
  quickNoteHide: 'quickNote:hide',
  /** 还有没有一张便签正显示在桌面上(隐藏的草稿不算) */
  quickNoteIsOpen: 'quickNote:isOpen',
  /** 正显示在桌面上的张数 */
  quickNoteOpenCount: 'quickNote:openCount',
  /** 正显示在桌面上、并且已经落盘的笔记 id。没保存的草稿不算 */
  quickNoteOpenIds: 'quickNote:openIds',
  /** 把便签目录里已有的一篇钉到桌面。已经在桌面上则聚焦那一张,不另开 */
  quickNotePin: 'quickNote:pin',
  /** 从卡片墙取消钉住:关掉正在展示这一篇的小窗,文件保留 */
  quickNoteUnpin: 'quickNote:unpin',
  /** 这张窗如果是从列表钉上来的,把要填进输入框的内容交出去;没有则 null */
  quickNotePending: 'quickNote:pending',
  /** 保存:主进程拆第一行标题、其余正文,写进设置里的便签目录并广播。窗口不收起 */
  quickNoteSave: 'quickNote:save',
  /** 只改调用方那一张窗的不透明度 */
  quickNoteChrome: 'quickNote:chrome',
  /** 收起成一条或展开回记下的尺寸。只改调用方那一张 */
  quickNoteFrame: 'quickNote:frame',
  /** 从边或角拖一段。只改调用方那一张的内容尺寸 */
  quickNoteResize: 'quickNote:resize',
  /** 按住标题条空白处拖动窗口。只改调用方那一张的位置 */
  quickNoteMove: 'quickNote:move',
  /** 指针进出这张窗。收起条靠它在静置半透明和设置透明度之间切换 */
  quickNoteHover: 'quickNote:hover',
  // ── draw.io 离线资源 ──
  drawioStatus: 'drawio:status',
  drawioDownload: 'drawio:download',
  drawioCancel: 'drawio:cancel',
  drawioImportWar: 'drawio:importWar',
  // ── 笔记同步 ──
  notesSyncStatus: 'notesSync:status',
  notesSyncNow: 'notesSync:syncNow',
  notesSyncResolve: 'notesSync:resolve',
  notesSyncSetSecret: 'notesSync:setSecret',
  notesSyncRevealSecret: 'notesSync:revealSecret',
  notesSyncTest: 'notesSync:test'
} as const

// ── main → renderer 推送事件(preload onEvent 白名单) ──
export const IPC_EVENTS = {
  settingsChanged: 'settings:changed',
  agentsDirChanged: 'agents:dirChanged',
  /** Agent 运行态/文件被 main 侧改变(含 AI/MCP 工具写入、启停)→ renderer 重新拉取列表 */
  agentsChanged: 'agents:changed',
  /** 运行态快照(进程启停/崩溃拉起;不含 plist 增删)。负载是 AgentRuntimePayload */
  agentsRuntime: 'agents:runtime',
  servicesUpdated: 'services:updated',
  /** 端口转发规则或运行态变化 */
  forwardsChanged: 'forwards:changed',
  /** AI 运行事件流(AiRunEvent;高频,只在会话运行期间推送) */
  aiRunEvent: 'ai:runEvent',
  /** 笔记目录被外部改动(去抖命中;ids = 内容真的变了的那些) */
  notesChanged: 'notes:changed',
  /** 应用更新状态快照(阶段变化 + 下载进度,节流后推送) */
  appUpdateChanged: 'app:updateChanged',
  /** 笔记同步状态变化(跑完一轮、冲突、失败) */
  notesSyncChanged: 'notesSync:changed',
  /** draw.io 离线包状态/下载进度 */
  drawioChanged: 'drawio:changed',
  /** 快速便签窗口被唤起(隐藏后复用同一窗口,渲染层据此聚焦输入框) */
  quickNoteShown: 'quickNote:shown',
  /** 系统深浅变了。便签的 system 档要重算,但不该把焦点抢回去 */
  quickNoteScheme: 'quickNote:scheme',
  /** 正在桌面上的笔记 id。负载是 string[]，只在这一列变化时推 */
  quickNoteDesktop: 'quickNote:desktop'
} as const

export type IpcEventChannel = (typeof IPC_EVENTS)[keyof typeof IPC_EVENTS]

/**
 * 启动进度:
 *   'splash' = 过渡页已产出第一帧
 *   'app'    = 应用已首次 commit(仅用于显示窗口;失败诊断页也会发)
 *   'ready'  = 正常应用树已 commit,不是 preload 缺失/引导失败诊断页
 * 窗口显示只看 splash/app;升级助手是否回滚看 ready(见 main/services/update-boot-ready.ts)。
 */
export type BootPaintPhase = 'splash' | 'app' | 'ready'

export interface AppInfo {
  arch: string
  platform: string
  version: string
  isPackaged: boolean
  /** 探测到的安装来源(brew/npm/manual)——决定「检查更新」给哪条升级命令 */
  installChannel: InstallChannel
}

// agents:dirChanged 负载(launchd 目录 fs.watch 去抖命中)
export interface AgentsDirChangedPayload {
  dirs: string[]
}

/** 安装来源:三条通道 + 探测不出来的兜底(详见 main/services/install-channel.ts) */
export type InstallChannel = 'brew' | 'npm' | 'manual'

/**
 * 各通道的升级命令 —— 界面直接展示给用户照抄。
 * ⚠ 与另三处是同一套入口,改通道文档/地址时一起改:
 *   packaging/homebrew/README.md、packaging/npm/README.md、scripts/install.sh 的 usage、
 *   .github/workflows/publish-install-script.yml(安装脚本由它上传到 R2)。
 *   curl 那条走的是 R2 上的 `<cdn 根>/install.sh`(不带分支),不再是 GitHub raw。
 */
export const UPGRADE_COMMAND: Record<InstallChannel, string> = {
  brew: 'brew upgrade --cask becrafter/brew/launcher',
  npm: 'npx -y @becrafter/launcher@latest upgrade --relaunch',
  manual: 'curl -fsSL https://repo.iskill.site/launcher/install.sh | bash -s -- --relaunch'
}

export interface LatestVersionInfo {
  version: string
  /** 清单里的最新稳定版(全是预发布时为 null) */
  stable: string | null
}

// app:checkUpdates 结果(四态:最新/有新版本/尚未发版/请求失败)
export interface UpdateCheckResult {
  status: 'upToDate' | 'available' | 'noRelease' | 'error'
  currentVersion: string
  latest: LatestVersionInfo | null
  /** 判定所用的安装来源(界面据此挑升级文案;**从结果里取,不要反推命令字符串**) */
  installChannel: InstallChannel
  /** 该通道对应的升级命令(界面照抄给用户) */
  upgradeCommand: string
  /** 失败原因(HTTP 码 / 请求超时 / 网络错误);成功为 null */
  errorMessage: string | null
}

/**
 * 应用更新状态机 —— 由 main 的 UpdateController 持有,渲染层只是视图。
 * 这样离开设置页/窗口重载都不会丢进度;下载和准备也不依赖某个 React 组件是否挂载。
 */
export type UpdatePhase =
  | 'idle'
  | 'checking'
  | 'upToDate'
  | 'available'
  | 'downloading'
  | 'verifying'
  | 'ready'
  | 'applying'
  | 'restarting'
  | 'error'

/** 实际执行升级的引擎:brew 走 cask;self 是应用内原地替换;none 只能走命令兜底 */
export type UpdateMode = 'brew' | 'self' | 'none'

export type UpdateErrorCode =
  | 'network'
  | 'manifest'
  | 'download'
  | 'verify'
  | 'permission'
  | 'unsupported'
  | 'apply'
  | 'unknown'

export interface UpdateProgress {
  received: number
  /** 服务端未给 content-length 时为 null */
  total: number | null
  /** total 未知时为 null */
  percent: number | null
}

export interface UpdateError {
  code: UpdateErrorCode
  message: string
  /** main 侧升级日志路径;没有日志时为 null */
  logPath: string | null
}

export interface UpdateState {
  phase: UpdatePhase
  currentVersion: string
  targetVersion: string | null
  channel: InstallChannel
  mode: UpdateMode
  progress: UpdateProgress | null
  /** 当前阶段的补充说明(brew 日志最后一行、取消原因等) */
  message: string | null
  error: UpdateError | null
  /** 该通道可照抄到终端的命令(应用内升级不可用/失败时的兜底) */
  fallbackCommand: string
  /** 上次检查完成的时间(epoch ms) */
  checkedAt: number | null
  /** 目标包大小(清单里拿到的字节数;brew 通道为 null) */
  downloadSize: number | null
  canCheck: boolean
  canCancel: boolean
  canApply: boolean
}

/**
 * 上次升级留下的结果(helper 写入,新版本启动时消费一次)。
 * installed = 新版本已替换并拉起;rolled-back = 启动失败后已自动回到旧版本;
 * failed = 替换/brew 升级失败(旧版本仍在或原样保留)。
 */
export interface UpdateResultInfo {
  status: 'installed' | 'rolled-back' | 'failed'
  from: string
  to: string
  backup: string | null
  /** epoch ms;无法解析时为 null */
  at: number | null
}

// ── 原生对话框负载(渲染层只传意图,路径选择由系统对话框完成) ──

export type PickFileMode = 'executable' | 'plist' | 'war'

export interface PickedFile {
  path: string
  /** plist 模式返回文件内容(≤1MB);executable 模式为 null */
  content: string | null
}

// ── 导出负载 ──

/** shell:saveText 的入参(顺手承担笔记/文件导出的「弹框 + 写盘」) */
export interface SaveTextFileInput {
  suggestedName: string
  content: string
  title?: string
  filters?: ExportFileFilter[]
  /**
   * 原文导出:按原编码/行尾写回。缺省 = UTF-8 写入(兼容旧的日志导出)。
   * 内容仍是 LF 归一的字符串,由 main 侧 encodeTextBytes 还原。
   */
  encoding?: NoteFileTextEncoding
  eol?: '\n' | '\r\n'
}

/** shell:savePdf:把一段 HTML 打印成 PDF 并弹框保存 */
export interface SavePdfInput {
  suggestedName: string
  html: string
  title?: string
}

/** notes:exportMarkdown:用当前缓冲拼完整 .md,不写盘 */
export interface NoteExportMarkdownInput {
  id: string
  body: string
  meta?: NoteMetaPatch
}

export type NoteExportMarkdownResult =
  | { ok: true; text: string }
  | { ok: false; message: string }

// ── Launch Agents 负载 ──

/** 「已加载但 plist 已不存在」的孤儿服务(定向复核结果) */
export interface MissingAgent {
  label: string
  scope: AgentScope
  path: string | null
  pid: number | null
}

// ── 定时任务负载 ──

/** cron:update 结果;stale=true 表示原 id 失配,按命令降级匹配成功(外部改动过文件) */
export interface CronUpdateResult {
  job: CronJob
  stale: boolean
}

// ── 端口服务负载 ──

export interface ServicesListPayload {
  services: PortService[]
  brewServices: string[]
  containers: DockerContainer[]
  dockerAvailable: boolean
  /** dockerAvailable 为 false 时的原因(UI 据此区分「未装 CLI」/「daemon 未运行」/「超时」) */
  dockerReason: DockerUnavailableReason | null
  polling: boolean
  scannedAt: number
  /**
   * 本轮扫描的失败原因(非空 ⇒ 这份 services 是**上次成功的结果**,不是当前真相)。
   * 不带上它,「扫描挂了」与「真的没有监听端口」在 UI 上完全同形 —— 之前正是因此把整张表
   * 静默清空并显示成「共 0 个端口服务」。
   */
  error: string | null
}

export type KillOutcome = 'ok' | 'alreadyGone' | 'denied' | 'notFound' | 'timeout'

export interface RestartOutcome {
  ok: boolean
  newPid: number | null
  error: string | null
}

export type ContainerAction = 'start' | 'stop' | 'restart'

// ── 端口转发负载 ──

export type ForwardStatus = 'stopped' | 'starting' | 'running' | 'reconnecting' | 'error'

export interface ForwardRuntimeState {
  ruleId: string
  status: ForwardStatus
  pid: number | null
  startedAt: number | null
  /** 最近一次失败原因(stderr 尾部;非失败为空) */
  error: string | null
  exitCode: number | null
}

export interface ForwardsPayload {
  rules: PortForwardRule[]
  states: ForwardRuntimeState[]
}

// 提权失败/取消的稳定错误码:经 IPC 错误消息透传,renderer 以 includes 判定
// (Electron invoke 的错误跨进程只剩 message,故用固定前缀而非 Error 子类)
export const ELEVATION_CANCELLED = 'ELEVATION_CANCELLED'
export const ELEVATION_FAILED = 'ELEVATION_FAILED'

// settings:set 的合法 patch(部分键)
export type SettingsPatch = Partial<LauncherSettings>

/** 笔记同步状态。秘密不在这里,只回每个协议有没有配 */
export interface NotesSyncStatus {
  phase: 'idle' | 'running' | 'conflict' | 'error'
  lastSyncAt: number
  conflicts: string[]
  errors: { path: string; message: string }[]
  message?: string
  /** github / gitlab / webdav / s3。SMB 没有秘密,不出现 */
  hasSecret: Partial<Record<Exclude<NotesSyncProvider, 'smb'>, boolean>>
}

export interface NotesSyncTestResult {
  ok: boolean
  message: string
}

// ── 快速便签 ──

/**
 * quickNote:save 的入参:第一行是标题,其余行是正文。
 * 带 id + expectedRevision 时改同一篇(小窗还钉在桌面上,不能每按一次就新建一篇)。
 */
export interface QuickNoteSaveInput {
  text: string
  id?: string
  expectedRevision?: string
  /** 这篇自己的色板。空串 = 删掉覆盖,回到共用默认。缺省 = 这次保存不改这个键 */
  stickyTheme?: string
  /** 这篇自己的深浅。空串 = 删掉覆盖。缺省 = 这次保存不改这个键 */
  stickyShade?: string
}

/**
 * 保存结果。失败回 message 而不是抛错:小窗要留在原地把内容还给用户,
 * 弹一个未处理的异常只会让输入框看起来「没反应」。
 * 成功不收起窗口 —— 便签保存后继续置顶在桌面上。
 */
export type QuickNoteSaveResult =
  | { ok: true; id: string; revision: string }
  | { ok: false; message: string }

/**
 * 便签小窗只读写设置里的便签目录。
 * 别的笔记不走这扇窗:列表里的图钉是另一件事(收进「置顶」分组),不是钉到桌面。
 */
export function isQuickNoteId(id: string, dir: string): boolean {
  const root = dir.trim()
  if (root === '' || id === '') return false
  return id === root || id.startsWith(`${root}/`)
}

/** 从列表钉回桌面时,把标题和正文拼回小窗那一格。第一行是标题,其余是正文,与 quickNote:save 的拆法对称 */
export function quickNoteText(title: string, body: string): string {
  const head = title.replace(/\r\n?/g, '\n').split('\n', 1)[0]?.trim() ?? ''
  const rest = body.replace(/\r\n?/g, '\n').trim()
  if (head === '') return rest
  return rest === '' ? head : `${head}\n${rest}`
}

/** 从列表钉到桌面时,小窗要装进去的那一篇 */
export interface QuickNotePinPayload {
  id: string
  revision: string
  text: string
  /** 这篇自己的色板。没有 = 跟着共用默认,窗口不要先闪一下共用色再改 */
  stickyTheme?: string
  /** 这篇自己的深浅。没有 = 跟着共用默认 */
  stickyShade?: string
}

/** 只改调用方那一张窗的不透明度。窗口本身是透明的,圆角由 CSS 画 */
export interface QuickNoteChrome {
  opacity: number
}

/** 当前内容尺寸。静默跑的窗外框是 1×1,页面按这个数排版 */
export interface QuickNoteFrameState {
  width: number
  height: number
  collapsed: boolean
  /** 收起后主进程会关掉系统级窗口缩放,边缘贴鼠标也拉不动。
   *  动画期间实际约束还没落锁,这里报的是目标状态 */
  resizable: boolean
  /** 这张窗此刻的目标不透明度:收起静置 = 设置值 × 0.4,悬停/展开 = 设置值。
   *  静默验收不真的调 setOpacity,这里仍按同一口径算,供用例断言 */
  opacity: number
}

/** 收起或展开。展开恢复的是收起前记下的宽高 */
export interface QuickNoteFrameInput {
  collapsed: boolean
  /** 是否要形变动画。用户开了「减少动态效果」时渲染层传 false,主进程一次到位 */
  animate?: boolean
}

/** 按住标题条拖动窗口。start 记光标与窗口起点,move 跟到光标,end 结束 */
export interface QuickNoteMoveInput {
  phase: 'start' | 'move' | 'end'
  /** 光标屏幕坐标。main 只按「位移 = 当前 - 起点」移动,不累加 */
  x: number
  y: number
}

/** 从边或角拖一段。dx 向右为正,dy 向下为正 */
export interface QuickNoteResizeInput {
  edge:
    | 'left'
    | 'right'
    | 'top'
    | 'bottom'
    | 'top-left'
    | 'top-right'
    | 'bottom-left'
    | 'bottom-right'
  dx: number
  dy: number
}

export type QuickNotePinResult = { ok: true } | { ok: false; message: string }

// ── AI 助手负载(阶段 4) ──

/** ai:send 的入参 */
export interface AiSendInput {
  sessionId: string
  text: string
  mentions?: AiMention[]
  /** 图片/文本文件附件(渲染层已压缩/截断;main 会再收敛一次) */
  attachments?: AiAttachment[]
  /** 输入框内联排版;main 会校验引用确实存在后才落库 */
  segments?: AiUserSegment[]
  /** 技能 id 列表(欢迎态技能卡 / 输入框 `/` 选择时带;可多个,顺序即选择顺序) */
  skillIds?: string[]
  /** 旧的单技能字段;新代码读写 skillIds,这里只做兼容 */
  skillId?: string
  /**
   * 渲染层乐观上屏用的消息 id。main 落库时复用它,保证「发送后立即撤回」
   * 能在库里找到同一条消息(否则本地临时 id 与 main 生成 id 对不上)。
   */
  clientMessageId?: string
}

/** ai:retract 的入参:撤回一条用户消息及其之后的全部回复,供输入框重新编辑 */
export interface AiRetractInput {
  sessionId: string
  messageId: string
}

/** ai:retract 的结果:被撤回消息的原始内容(引用/附件一并带回输入框) */
export interface AiRetractResult {
  text: string
  mentions?: AiMention[]
  attachments?: AiAttachment[]
  /** 回到输入框时还原文字与引用/附件/技能的原始交错位置 */
  segments?: AiUserSegment[]
  /** 被撤回消息选中的技能(可多个) */
  skillIds?: string[]
  /** 旧的单技能字段(首个技能) */
  skillId?: string
}

/** ai:branch 的入参:从某条助手回复分叉出新会话 */
export interface AiBranchInput {
  sessionId: string
  messageId: string
}

/** ai:getMessages 的可选参数;light = 只取正文,剥离附件负载(搜索缓存用) */
export interface AiGetMessagesOpts {
  light?: boolean
}

/** ai:testConnection 结果 */
export interface AiTestResult {
  ok: boolean
  message: string
}

/** ai:respondApproval 入参 */
export interface AiApprovalInput {
  runId: string
  toolCallId: string
  decision: AiApprovalDecision
  /**
   * true = 本次授权后,本会话内的**普通写操作**不再逐条询问。
   * 危险操作(覆盖/删除/系统级等)由 main 侧继续逐条拦截,这个标志会被忽略。
   */
  rememberSession?: boolean
}

/** ai:respondApproval 的结果:应答后该会话是否处于普通写入自动允许状态 */
export interface AiApprovalResult {
  autoApprove: boolean
}

/** ai:setAutoApprove 入参:开启/关闭某会话的普通写入自动允许 */
export interface AiAutoApproveInput {
  sessionId: string
  enabled: boolean
}

export interface AiAutoApproveResult {
  autoApprove: boolean
}

/** PATH 上 launcher-mcp 链接的状态 */
export type McpLinkState =
  /** 指向**本应用**的脚本,可直接用短命令 */
  | 'linked'
  /** PATH 上找不到 */
  | 'missing'
  /** 找到了但目标不存在(应用被移动/删除过) */
  | 'dangling'
  /** 指向另一个 Launcher 副本 */
  | 'foreign'

export interface AiMcpLink {
  state: McpLinkState
  /** 在 PATH 上命中的路径;missing 时为 null */
  foundAt: string | null
  /** 期望指向的目标(本应用包内脚本) */
  expected: string
}

/** ai:mcpInfo —— 接入弹窗的两条用法(权限模式读设置里的 mcpPermission) */
export interface AiMcpInfo {
  /**
   * 命令行挂载要运行的**命令本身**(链接可用时是 `launcher-mcp`,否则是完整路径)。
   * 刻意不是 `claude mcp add ...` —— 那是某一家客户端的配置语法,不是命令;
   * 各家客户端(gui 配置 / 其他 CLI)要的都是"跑什么",那部分才是通用的。
   */
  stdioCommand: string
  httpUrl: string
  /** HTTP 端点是否在监听(需应用在跑) */
  httpRunning: boolean
  /** 命令名(展示用,如 launcher-mcp) */
  binName: string
  /** PATH 上那条链接的真实状态 —— 命令给短形式还是完整路径就以此为准 */
  link: AiMcpLink
}

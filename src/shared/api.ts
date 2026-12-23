// 渲染层可用 API 契约(preload contextBridge 注入 window.launcher)

import type {
  AppInfo,
  BootPaintPhase,
  ContainerAction,
  MissingAgent,
  PickedFile,
  PickFileMode,
  CronUpdateResult,
  IpcEventChannel,
  KillOutcome,
  NotesSyncStatus,
  NotesSyncTestResult,
  RestartOutcome,
  ServicesListPayload,
  ForwardsPayload,
  SettingsPatch,
  UpdateResultInfo,
  UpdateState,
  AiApprovalInput,
  AiApprovalResult,
  AiAutoApproveInput,
  AiAutoApproveResult,
  AiMcpInfo,
  AiBranchInput,
  AiGetMessagesOpts,
  AiRetractInput,
  AiRetractResult,
  AiSendInput,
  AiTestResult,
  NoteExportMarkdownInput,
  NoteExportMarkdownResult,
  QuickNoteChrome,
  QuickNoteFrameInput,
  QuickNoteFrameState,
  QuickNotePinPayload,
  QuickNoteMoveInput,
  QuickNoteResizeInput,
  QuickNotePinResult,
  QuickNoteSaveInput,
  QuickNoteSaveResult,
  SavePdfInput,
  SaveTextFileInput
} from './ipc'
import type { DrawioStatus, DrawioStatusEvent } from './drawio'
import type { PortForwardRule } from './forwards'
import type { ParsedSshG, SshHostCheckResult } from './ssh-hosts'
import type {
  Agent,
  AgentDocument,
  AgentScope,
  CloneInput,
  CronJob,
  CronListPayload,
  CronLogFileInfo,
  CronScope,
  DrawerStatusModel,
  LogLine,
  OpsState,
  RenameInput,
  SaveFormInput,
  SaveOutcome,
  SaveXmlInput
} from './models'
import type { LauncherSettings, AiProviderId, NotesSyncProvider } from './settings'
import type { AiEngineState, AiMessage, AiSession, AiSkillInfo } from './ai'
import type {
  Note,
  NoteCreateInput,
  NoteFileBytesOutcome,
  NoteFileOutcome,
  NoteFileReadOutcome,
  NoteFileCreateInput,
  NoteFileCreateOutcome,
  NoteFileRenameInput,
  NoteFileRenameOutcome,
  NoteFileSaveInput,
  NoteFileSaveOutcome,
  NoteFileStat,
  NoteExternalProbeInput,
  NoteExternalProbeResult,
  NoteImportInput,
  NoteImportResult,
  NoteMeta,
  NoteRemoveInput,
  NoteRenameInput,
  NoteSaveAssetInput,
  NoteSaveAssetResult,
  NoteSaveInput,
  NoteSaveOutcome,
  NotesListPayload
} from './notes'

export interface LauncherApi {
  appName: string
  versions: {
    electron: string
    node: string
    chrome: string
  }
  // 启动时由 main 经 additionalArguments 注入的首帧设置(免同步 IPC,无主题/语言闪烁)
  initialSettings: LauncherSettings
  getSettings: () => Promise<LauncherSettings>
  setSettings: (patch: SettingsPatch) => Promise<LauncherSettings>
  resetSettings: () => Promise<LauncherSettings>
  getAppInfo: () => Promise<AppInfo>
  openExternal: (url: string) => Promise<void>
  /** 原生文件选择:plist(含内容,用于导入)/ executable(仅路径,用于表单) */
  pickFile: (opts: { mode: PickFileMode; title?: string }) => Promise<PickedFile | null>
  /** 原生保存框 + 写文本(日志导出 / 文档导出);取消 → null */
  saveTextFile: (opts: SaveTextFileInput) => Promise<string | null>
  /** 原生保存框 + 把 HTML 打印成 PDF;取消 → null */
  savePdf: (opts: SavePdfInput) => Promise<string | null>
  /** 截当前窗口里的一块区域,弹出保存框写成 PNG;取消 → null */
  saveViewportPng: (opts: {
    x: number
    y: number
    width: number
    height: number
    suggestedName: string
    title?: string
  }) => Promise<string | null>
  // 运行中 Agent 计数上报(menubarBadge 角标;数据在 renderer,阶段 1 换真实源后由 main 自算)
  reportBadgeCount: (count: number) => Promise<void>
  /**
   * 启动进度上报(单向上报,无回执):'splash' = 过渡页已产出第一帧,'app' = 应用已首次 commit,
   * 'ready' = 正常应用树已 commit(诊断失败页不发)。
   * main 据此决定**何时**把窗口显示出来、以及升级助手是否可以解除回滚看门狗 ——
   * 详见 main/services/boot-gate.ts 与 update-boot-ready.ts。
   */
  notifyBootPainted: (phase: BootPaintPhase) => void
  /**
   * 应用内更新:main 持有状态机,渲染层只发意图 + 订阅 IPC_EVENTS.appUpdateChanged。
   * check 命中新版后自动开始下载;ready 后可 apply(退出 → 替换 → 重新拉起)。
   */
  updates: {
    getState: () => Promise<UpdateState>
    check: () => Promise<UpdateState>
    download: () => Promise<UpdateState>
    apply: () => Promise<UpdateState>
    cancel: () => Promise<UpdateState>
    /** 上次升级的结果(升级助手写入);每次升级只消费一次,无结果 → null */
    consumeResult: () => Promise<UpdateResultInfo | null>
    /** 在访达中显示升级日志;没有日志 → null */
    revealLog: () => Promise<string | null>
  }
  // Launch Agents(阶段 1:真实 launchctl/plist)
  agents: {
    list: () => Promise<{ agents: Agent[]; epoch: number }>
    /** Agents 页可见或抽屉开着时打开运行态轮询;离开时关掉。 */
    setWatch: (on: boolean) => Promise<void>
    brewAction: (kind: 'start' | 'stop', id: string) => Promise<Agent>
    createDraft: (scope: AgentScope, label: string) => Promise<Agent>
    /** 文档读取(表单 + 原文 + 兼容报告 + revision) */
    readDocument: (id: string) => Promise<AgentDocument>
    saveForm: (input: SaveFormInput) => Promise<SaveOutcome>
    saveXml: (input: SaveXmlInput) => Promise<SaveOutcome>
    renameAgent: (input: RenameInput) => Promise<SaveOutcome>
    remove: (id: string, expectedRevision: string) => Promise<SaveOutcome>
    clone: (input: CloneInput) => Promise<SaveOutcome>
    ops: (id: string, action: 'start' | 'stop' | 'restart' | 'reload' | 'enable' | 'disable') => Promise<OpsState>
    readStatus: (id: string) => Promise<DrawerStatusModel>
    readLogs: (id: string, source: 'file' | 'system') => Promise<LogLine[]>
    clearLogs: (id: string) => Promise<{ cleared: string[]; failed: { path: string; error: string }[] }>
    validateXml: (xml: string) => Promise<{ ok: boolean; error: string | null }>
    /** 定向复核:这些(scope,label)对是否「仍被加载但 plist 已不存在」 */
    checkMissing: (candidates: { scope: AgentScope; label: string }[]) => Promise<MissingAgent[]>
    /** 在访达中显示该 agent 的日志文件;无文件 → null */
    revealLog: (id: string) => Promise<string | null>
  }
  // 定时任务(阶段 2:真实 crontab 读写)
  cron: {
    list: () => Promise<CronListPayload>
    create: (job: Omit<CronJob, 'id'>) => Promise<CronJob>
    update: (job: CronJob, patch: Partial<CronJob>) => Promise<CronUpdateResult>
    remove: (job: CronJob) => Promise<void>
    readLog: (id: string, name?: string) => Promise<LogLine[]>
    /** 该任务已有的日志文件(新 → 旧),供日志抽屉的文件列表 */
    listLogs: (id: string) => Promise<CronLogFileInfo[]>
    /** 删除单个日志文件(文件名须属于该任务;已不存在按成功处理) */
    deleteLog: (id: string, name: string) => Promise<void>
    /** 清理超过保留期的日志文件,返回删除数量 */
    cleanupLogs: () => Promise<number>
    writeHeader: (scope: CronScope, text: string) => Promise<void>
  }
  // 端口服务(阶段 3:真实进程发现/终止)
  services: {
    list: () => Promise<ServicesListPayload>
    kill: (id: string, opts?: { privileged?: boolean }) => Promise<KillOutcome>
    restart: (id: string, opts?: { privileged?: boolean }) => Promise<RestartOutcome>
    containerAction: (id: string, action: ContainerAction) => Promise<void>
    setPolling: (enabled: boolean) => Promise<ServicesListPayload>
    setActive: (active: boolean) => Promise<void>
  }
  // 端口转发(SSH 隧道:规则持久化在设置里,运行态只在 main)
  forwards: {
    list: () => Promise<ForwardsPayload>
    /** 新增规则;返回最新快照 */
    add: (rule: Omit<PortForwardRule, 'id'>) => Promise<ForwardsPayload>
    update: (rule: PortForwardRule) => Promise<ForwardsPayload>
    remove: (id: string) => Promise<ForwardsPayload>
    /** 显式启动;不会由应用启动自动触发 */
   start: (id: string) => Promise<ForwardsPayload>
    stop: (id: string) => Promise<ForwardsPayload>
    /** ~/.ssh/config 里的 Host 别名（只读） */
    sshHosts: () => Promise<string[]>
    /** ssh -G 解析结果（只读） */
    resolveSshHost: (host: string) => Promise<ParsedSshG | null>
    /** 一次性非交互连接检测 */
    checkSshHost: (host: string) => Promise<SshHostCheckResult>
  }
  // main → renderer 推送订阅(白名单通道),返回退订函数
  onEvent: (channel: IpcEventChannel, cb: (payload: unknown) => void) => () => void
  // AI 助手(阶段 4:pi 引擎 + ToolRegistry + MCP)
  ai: {
    /** 引擎状态(协议/模型/有无 Key);Key 本体永不出 main */
    getState: () => Promise<AiEngineState>
    /**
     * 读回某协议已存的 API Key(明文)。
     * ⚠ 与「只回 hasKey 布尔」的克制相比,这是一处**刻意放宽**:设置页要能一直显示配好的 Key,
     *   否则用户无从确认自己当初填了什么。Key 仍然只存在于 safeStorage(不落设置文件),
     *   也只在打开设置页时按需取一次,不随引擎态广播到各处。
     */
    revealKey: (providerId: AiProviderId) => Promise<string>
    /** 写入某协议的 API Key(safeStorage 加密) */
    setKey: (providerId: AiProviderId, apiKey: string) => Promise<AiEngineState>
    clearKey: (providerId: AiProviderId) => Promise<AiEngineState>
    /** 用当前配置真连一次端点(testConnection 用于设置页的「测试连接」) */
    testConnection: (providerId: AiProviderId) => Promise<AiTestResult>
    listSessions: () => Promise<AiSession[]>
    createSession: () => Promise<AiSession>
    deleteSession: (id: string) => Promise<void>
    /** light = 只取正文,剥离附件负载(会话搜索缓存用) */
    getMessages: (sessionId: string, opts?: AiGetMessagesOpts) => Promise<AiMessage[]>
    /** 发起一轮对话;过程经 onEvent(IPC_EVENTS.aiRunEvent) 流式推送 */
    send: (input: AiSendInput) => Promise<void>
    /** 撤回一条用户消息及其之后的全部回复(运行中的会话会先中止) */
    retract: (input: AiRetractInput) => Promise<AiRetractResult>
    /** 基于某条助手回复创建分支会话 */
    branch: (input: AiBranchInput) => Promise<AiSession>
    /** 中止当前运行 */
    abort: () => Promise<void>
    /** 应答授权卡(approve / cancel);rememberSession 只对普通写操作生效 */
    respondApproval: (input: AiApprovalInput) => Promise<AiApprovalResult>
    /** 开启/关闭某会话的普通写入自动允许(仅当前应用运行期,不落盘) */
    setAutoApprove: (input: AiAutoApproveInput) => Promise<AiAutoApproveResult>
    skills: () => Promise<AiSkillInfo[]>
    /** 该协议的模型目录(仅 Anthropic 有内置目录,其余返回空 —— 模型名需用户自填) */
    catalog: (providerId: AiProviderId) => Promise<{ id: string; name: string }[]>
    mcpInfo: () => Promise<AiMcpInfo>
    /** 把 launcher-mcp 安装到 PATH(用户显式点击才调用);error 非空时如实带回原因 */
    installMcpLink: () => Promise<{ info: AiMcpInfo; error: string | null }>
  }
  // 笔记(阶段 5:一笔记一 .md + frontmatter,外部可编辑)
  notes: {
    list: () => Promise<NotesListPayload>
    read: (id: string) => Promise<Note | null>
    create: (input: NoteCreateInput) => Promise<Note>
    /** 写正文/元数据;带 expectedRevision 做 CAS,冲突回 conflict 而不是静默覆盖 */
    save: (input: NoteSaveInput) => Promise<NoteSaveOutcome>
    /** 拼出完整 .md(含 frontmatter)供导出;不写盘、不改 updated */
    exportMarkdown: (input: NoteExportMarkdownInput) => Promise<NoteExportMarkdownResult>
    /** 改标题并重命名文件(显式动作;改标题本身不会自动改文件名) */
    rename: (input: NoteRenameInput) => Promise<NoteSaveOutcome>
    /** 删除:应用内走系统废纸篓,可恢复 */
    remove: (input: NoteRemoveInput) => Promise<NoteSaveOutcome>
    /** 全文检索(main 侧扫正文,含标题/标签/关联名) */
    search: (query: string, limit?: number) => Promise<NoteMeta[]>
    /** 生效目录(设置里为空时是默认路径) */
    dir: () => Promise<string>
    /** 在访达中显示(id 省略 → 打开目录本身) */
    reveal: (id?: string) => Promise<void>
    /** 图片/附件落盘,返回相对笔记目录的路径(如 assets/xxx.png) */
    saveAsset: (input: NoteSaveAssetInput) => Promise<NoteSaveAssetResult>
    /** 新建目录;返回目录 id(相对路径) */
    createFolder: (input: { parent: string; name: string }) => Promise<{ id: string }>
    /** 删除目录(连同其中的笔记进废纸篓) */
    removeFolder: (id: string) => Promise<NoteSaveOutcome>
    /** 目录改名 */
    renameFolder: (input: {
      id: string
      name: string
    }) => Promise<{ id: string; retargeted?: string[] }>
    /**
     * 移动到另一个目录。kind 必须与磁盘相符:note / folder / file。
     * parent 为空串 = 根层。文件成功时带回新的 file 元信息。
     * 白板里指向它的引用会一起改写,改过的路径放在 retargeted。
     */
    move: (input: {
      id: string
      parent: string
      kind: 'note' | 'folder' | 'file'
    }) => Promise<
      | {
          ok: true
          id: string
          renamed?: { from: string; to: string }
          file?: NoteFileStat
          retargeted?: string[]
        }
      | { ok: false; message: string }
    >
    /** 保存目录树自定义顺序(整份替换),返回实际写下去的顺序 */
    saveOrder: (folders: Record<string, string[]>) => Promise<Record<string, string[]>>
    /** 把 OS 文件/文件夹原样复制进目标目录 */
    import: (input: NoteImportInput) => Promise<NoteImportResult>
    /** 白板外部文件在这台电脑上还在不在(不读内容) */
    probeExternal: (input: NoteExternalProbeInput) => Promise<NoteExternalProbeResult>
    /** 删除文件(进系统废纸篓) */
    removeFile: (path: string) => Promise<NoteFileOutcome>
    /** 用系统默认应用打开文件 */
    openFile: (path: string) => Promise<NoteFileOutcome>
    /** 文件元信息与类型(不读内容);不存在 → null */
    statFile: (path: string) => Promise<NoteFileStat | null>
    /** 读文本文件(按 BOM 探测编码;二进制/超限回占位而不是抛错) */
    readFile: (path: string) => Promise<NoteFileReadOutcome>
    /** 读原始字节(Office / 压缩包 / PSD / 3D 查看器);超过 maxBytes 回 too-large */
    readFileBytes: (path: string, maxBytes?: number) => Promise<NoteFileBytesOutcome>
    /** 按原编码/EOL 写回文本文件;expectedRevision 做 CAS */
    saveFile: (input: NoteFileSaveInput) => Promise<NoteFileSaveOutcome>
    /** 在指定目录新建空文件(非 .md;Markdown 笔记走 create) */
    createFile: (input: NoteFileCreateInput) => Promise<NoteFileCreateOutcome>
    /** 重命名文件(完整新文件名,含扩展名) */
    renameFile: (input: NoteFileRenameInput) => Promise<NoteFileRenameOutcome>
  }
  /** 快速便签:独立置顶小窗,不启动完整应用引导 */
  quickNote: {
    open: () => Promise<void>
    /** all 为真时收起全部(主窗口收尾)。否则只收调用方那一张 */
    hide: (all?: boolean) => Promise<void>
    /** 还有没有一张便签正显示在桌面上 */
    isOpen: () => Promise<boolean>
    /** 正显示在桌面上的张数。隐藏的草稿不算 */
    openCount: () => Promise<number>
    /** 正显示在桌面上、并且已经落盘的笔记 id。变化时走 quickNote:desktop */
    openIds: () => Promise<string[]>
    /** 把便签目录里已有的一篇钉到桌面。已经开着则聚焦那一张 */
    pin: (id: string) => Promise<QuickNotePinResult>
    /** 从卡片墙取消钉住:关掉展示这一篇的小窗,文件保留 */
    unpin: (id: string) => Promise<QuickNotePinResult>
    /** 这张窗若是从列表钉上来的,返回要填进输入框的内容;否则 null */
    pending: () => Promise<QuickNotePinPayload | null>
    /** 第一行是标题,其余是正文;目录由设置决定。成功后窗口不收起 */
    save: (input: QuickNoteSaveInput) => Promise<QuickNoteSaveResult>
    /** 只改调用方那一张窗的不透明度。高频单向消息,发完即走 */
    setChrome: (chrome: QuickNoteChrome) => void
    /** 当前内容尺寸。没有传参是查询;传了就收起或展开这一张 */
    frame: (input?: QuickNoteFrameInput) => Promise<QuickNoteFrameState>
    /** 从边或角拖一段,返回拖完后的内容尺寸 */
    resize: (input: QuickNoteResizeInput) => Promise<QuickNoteFrameState>
    /** 按住标题条空白处拖动这一张窗。发完即走,不等回执 */
    move: (input: QuickNoteMoveInput) => void
    /** 指针进出这一张窗。收起条据此在静置半透明和设置透明度之间切换 */
    hover: (hovered: boolean) => void
  }
  /** 笔记目录同步。秘密明文只在设置页点眼睛时取一次 */
  notesSync: {
    status: () => Promise<NotesSyncStatus>
    syncNow: () => Promise<NotesSyncStatus>
    resolve: (path: string, keep: 'local' | 'remote') => Promise<NotesSyncStatus>
    setSecret: (provider: Exclude<NotesSyncProvider, 'smb'>, secret: string) => Promise<NotesSyncStatus>
    revealSecret: (provider: Exclude<NotesSyncProvider, 'smb'>) => Promise<string>
    test: () => Promise<NotesSyncTestResult>
  }
  /** draw.io 离线编辑器资源包(首次切换离线时按需下载) */
  drawio: {
    status: () => Promise<DrawioStatus>
    /** 下载 + 校验 + 解压;过程经 onStatus 推送 */
    download: () => Promise<{ ok: boolean; status: DrawioStatus; message?: string }>
    cancel: () => Promise<void>
    /** 导入本地 draw.war(先经 pickFile({ mode: 'war' }) 选路径) */
    importWar: (warPath: string) => Promise<{ ok: boolean; status: DrawioStatus; message?: string }>
    onStatus: (cb: (event: DrawioStatusEvent) => void) => () => void
  }
  /**
   * 从拖入的 File 取本地绝对路径(Electron 44 已移除 File.path)。
   * 参数类型留成 unknown:shared 同时被没有 DOM lib 的 main tsconfig 编译。
   */
  filePath: (file: unknown) => string
}

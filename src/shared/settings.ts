// LauncherSettings:设置持久化 schema 单一事实来源(main/renderer/测试共用)
// 物理路径:${HOME}/.config/launcher/config.json(见 src/main/settings/store.ts)
// 键名承接原型 localStorage(launcherTheme → theme 等)

import { TABLE_BORDERS, type TableBorder } from './note-table-style'
import { normalizePortForwards, type PortForwardRule } from './forwards'
import { DEFAULT_SYNC_IGNORE, SYNC_IGNORE_MAX, isSafeNoteId } from './notes'
import {
  APP_ACCENT_COLORS,
  DEFAULT_ACCENT_COLOR,
  type AppAccentColor
} from './accent-theme'
import {
  DEFAULT_QUICK_NOTE_THEME,
  QUICK_NOTE_OPACITY_DEFAULT,
  QUICK_NOTE_SHADES,
  clampQuickNoteOpacity,
  normalizeQuickNoteTheme,
  type QuickNoteShade,
  type QuickNoteThemeId
} from './quick-note-appearance'

export type ThemeMode = 'system' | 'light' | 'dark'
export type Language = 'zh-CN' | 'en-US'
export type XmlIndent = '2' | '4' | 'tab'

/** 表格边框颜色的合法形态:十六进制或颜色关键字。它会被写进 style,不能放任意串过去 */
const TABLE_COLOR_RE = /^(?:#(?:[0-9a-f]{3}|[0-9a-f]{6})|[a-z]{3,20})$/i

/** 单个端口服务的用户覆写(应用新增;UI-only、可逆,不影响 main 的发现管线) */
export interface ServiceOverride {
  /** 自定义显示名;空 = 回退自动名 */
  alias?: string
  /** 可连接 host(裸主机名/IP,不带 scheme 与端口);空 = 由 svc.addr 推导 */
  host?: string
  /** 附加路径(空 = 无)。URL = http://{host}:{port}{path} */
  path?: string
}

// 上限:设置经 additionalArguments 注入每个新窗口 argv,且每次 save() 全量 normalize。
// 无上限时损坏文件可把 argv/广播撑大。最坏情形(CJK 3 字节/码元)≈143KB,约 macOS ARG_MAX 的 14%;
// 典型情形(别名 4 字、host 9 字符)≈12KB。
export const SERVICE_OVERRIDE_MAX_ENTRIES = 128
const OVERRIDE_FIELD_MAX = { alias: 40, host: 64, path: 160 } as const
const OVERRIDE_KEY_MAX = 96

/** 接入协议 = pi 的线协议适配器(阶段 4 只接两条:anthropic-messages / openai-completions) */
export type AiProviderId = 'anthropic' | 'openai-compatible'

/** MCP 权限模式:只暴露只读工具 / 兼暴露写工具(仅约束 HTTP 环回连接) */
export type McpPermission = 'readOnly' | 'full'

/**
 * 单个接入协议的配置。
 * ⚠ API Key **不在这里** —— 它由 main 进程 safeStorage 加密后另存(见 main/ai/secret-store.ts),
 * 设置文件是明文 JSON,不得落 Key。
 */
export interface AiProviderConfig {
  /** 服务端点(官方地址 / 代理网关 / 本地服务均可) */
  baseUrl: string
  /**
   * 该协议使用的模型 id。
   * ⚠ **必须按协议各存各的**:此前是全局单值,切到另一个协议再切回来就丢了
   * (端点一直是按协议存的,模型却只有一个全局槽位 —— 两者不对称就是那个 bug)。
   */
  modelId?: string
  /** 最近用过的模型 id(新的在前,最多 {@link RECENT_MODEL_MAX} 个),用作快捷填入 */
  recentModels?: string[]
  /**
   * 上下文窗口(token)的手动覆盖。
   * 留空 = 自动:内置目录按模型 id 查真实值,查不到再按 128k 估算。
   * 有些 OpenAI 兼容网关的模型名完全自定义,自动查不到时才需要填这里。
   */
  contextWindow?: number
  /**
   * 附加到每次模型请求上的自定义请求头(键值对)。
   * 存在的理由:不少企业网关/反代会按客户端标识放行 —— 例如要求 `User-Agent` 必须是某个 CLI,
   * 否则一律 403(实测某企业 Claude 网关就是如此)。没有这个口子,这类端点根本用不了。
   */
  headers?: Record<string, string>
}

export interface AiProvidersConfig {
  anthropic: AiProviderConfig
  'openai-compatible': AiProviderConfig
}

export interface LauncherSettings {
  /**
   * 设置 schema 版本:写盘时记录当前版本,main 加载旧配置时据此判断要不要迁移。
   * 读取端一律当成当前版本,不做版本分支 —— 迁移只在 `settings/store.ts` 的 load() 里跑。
   */
  settingsVersion: number
  // ── 外观与语言 ──
  theme: ThemeMode
  /** 应用主强调色维度。所有 `--accent*` 令牌、组件聚焦态与「跟随主色」便签统一从此派生 */
  accentColor: AppAccentColor
  language: Language
  // ── 窗口与形态 ──
  sidebarCollapsed: boolean
  launchAtLogin: boolean
  menubarOnly: boolean
  trayVisible: boolean
  dockVisible: boolean
  menubarBadge: boolean
  /** 有任务在跑时菜单栏图标转动。只在 macOS 上生效。 */
  trayMotion: boolean
  // ── 更新 ──
  /**
   * 启动后自动检查新版本,之后每 10 分钟一次。
   * 只做提示、不自动下载 —— 一次静默下载几百 MB 属于替用户做决定。
   */
  autoUpdateCheck: boolean
  // ── launchd 引擎 ──
  fseventsActive: boolean
  cmdTimeout: number
  cronLogRetainDays: number
  /** launchd 日志轮转:单个文件超过多少 MB 时 copytruncate;0 = 关闭 */
  agentLogMaxMB: number
  /** 轮转保留多少个历史文件(.1 … .N) */
  agentLogKeep: number
  // ── 编辑器 ──
  labelPrefix: string
  xmlIndent: XmlIndent
  /**
   * 笔记目录。**空串 = 走默认路径**(`$HOME/.config/launcher/notes`)。
   *
   * 为什么默认值留空而不是写死绝对路径:normalizeSettings 在 preload 里也会跑
   * (src/preload/index.ts),那里拿不到 homedir(),必须保持纯函数。
   * 真正解析成绝对路径的是 shared/notes.ts 的 resolveNotesDir()。
   */
  notesDir: string
  /**
   * 笔记里表格的默认边框。单张表可以在表头上方写一行 `<!-- table: border=none -->` 覆盖 ——
   * 之所以要有全局默认:GFM 的表格语法没有属性位,不给默认值的话每张表都得写注释,
   * 默认那套留在设置里,文件仍然是最标准、别的编辑器也认的 markdown。
   */
  notesTableBorder: TableBorder
  /** 表格边框颜色;**空串 = 跟主题**(用 --border) */
  notesTableBorderColor: string
  // ── 快速便签 / 日记 ──
  /**
   * 快速便签窗口总开关。关掉只是不再注册全局快捷键,菜单入口仍在
   * (否则关掉之后就没有任何办法写便签了)。
   */
  quickNoteEnabled: boolean
  /** 全局快捷键(Electron accelerator)。空串 = 不注册 */
  quickNoteShortcut: string
  /** 便签落点目录(相对笔记目录的安全 note id);空串 = 根层 */
  quickNoteDir: string
  /** 日记落点目录(相对笔记目录的安全 note id);空串 = 根层 */
  dailyNoteDir: string
  /**
   * 日记模板笔记的完整 note id;空串 = 不套模板(正文为空)。
   * 在「设置 → 笔记 → 日记」里从现有笔记中选,不再有约定俗成的固定路径。
   */
  dailyNoteTemplate: string
  /** 全部便签共用的色板。单张便签可以在自己的 frontmatter 里覆盖 */
  quickNoteTheme: QuickNoteThemeId
  /** 全部便签共用的深浅。system 跟随系统,不跟主应用的 theme 绑死 */
  quickNoteShade: QuickNoteShade
  /** 全部便签共用的不透明度。0.45–1,没有单张覆盖 */
  quickNoteOpacity: number
  // ── 安全 ──
  authCacheMin: number
  confirmDangerous: boolean
  // ── 端口服务覆写 ──
  /** identityKey → ServiceOverride(键规则见 renderer lib/svc-override.ts) */
  serviceOverrides: Record<string, ServiceOverride>
  // ── 端口转发(SSH 隧道) ──
  /**
   * 转发规则。只存规则,不存运行态;应用启动后不会自动拉起任何隧道,
   * 必须由用户在「端口转发」里逐条点启动。秘密(密码/密钥)永不落这里,只走 ssh-agent。
   */
  portForwards: PortForwardRule[]
  // ── AI 引擎 ──
  /** 当前接入协议 */
  aiProviderId: AiProviderId
  /** 按协议各存各的端点与模型(切协议互不覆盖) */
  aiProviders: AiProvidersConfig
  /** 单次回答内最多连续调用多少次领域工具 */
  aiToolCallLimit: number
  /** 逐字显示生成结果;关闭后整段一次性显示 */
  aiStream: boolean
  /** 单次模型请求等待上限(秒) */
  aiRequestTimeout: number
  /** MCP 外部访问权限模式 */
  mcpPermission: McpPermission
  // ── 笔记同步 ──
  /** 同步哪一种远端。只启用这一项,没有自动探测 */
  notesSync: NotesSyncSettings
}

export type NotesSyncProvider = 'github' | 'gitlab' | 'webdav' | 'smb' | 's3'

/** GitHub 与 GitLab 共用的非秘密字段。Token 在 notes-sync-secrets.json */
export interface NotesSyncGitConfig {
  /** GitHub 是 owner/repo,GitLab 是 namespace/project */
  repo: string
  /** 空 = 仓库默认分支(GitHub)或 main(GitLab) */
  branch: string
  /** 空 = 官方 API。自建填这里 */
  apiBaseUrl: string
}

export interface NotesSyncWebDavConfig {
  /** 目录 URL */
  url: string
  username: string
}

export interface NotesSyncSmbConfig {
  /** 访达挂载点。密码不进应用 */
  mountPath: string
}

export interface NotesSyncS3Config {
  endpoint: string
  region: string
  bucket: string
  /** 只同步这个前缀下面;空 = 整个桶 */
  prefix: string
  accessKeyId: string
  forcePathStyle: boolean
}

/**
 * 笔记目录同步。秘密(Token / 密码 / S3 Secret)不在这里 —— 设置文件是明文 JSON。
 * 五枝各自留着:切走再切回来,没选中的那一枝不会被清掉。
 */
export interface NotesSyncSettings {
  enabled: boolean
  provider: NotesSyncProvider
  /**
   * gitignore 风格的排除文本。默认是 {@link DEFAULT_SYNC_IGNORE}。
   * 空串是用户明确要全部同步,不要填回默认。
   */
  ignore: string
  github: NotesSyncGitConfig
  gitlab: NotesSyncGitConfig
  webdav: NotesSyncWebDavConfig
  smb: NotesSyncSmbConfig
  s3: NotesSyncS3Config
}

/** 当前设置 schema 版本,迁移按它判断新旧(见 LauncherSettings.settingsVersion) */
export const SETTINGS_VERSION = 2

export const DEFAULT_SETTINGS: LauncherSettings = {
  settingsVersion: SETTINGS_VERSION,
  theme: 'system',
  accentColor: DEFAULT_ACCENT_COLOR,
  language: 'zh-CN',
  sidebarCollapsed: false,
  launchAtLogin: true,
  menubarOnly: true,
  trayVisible: true,
  dockVisible: true,
  // 默认关:菜单栏图标本身已经占位,计数角标属于附加信息 —— 想要就在设置里打开
  menubarBadge: false,
  trayMotion: true,
  autoUpdateCheck: true,
  fseventsActive: true,
  cmdTimeout: 5000,
  cronLogRetainDays: 3,
  agentLogMaxMB: 10,
  agentLogKeep: 3,
  labelPrefix: 'com.user.',
  xmlIndent: '2',
  // 空串 = 默认目录($HOME/.config/launcher/notes),由 shared/notes.ts 的 resolveNotesDir 解析
  notesDir: '',
  notesTableBorder: 'thin',
  // 空串 = 跟主题
  notesTableBorderColor: '',
  // 快速便签 / 日记
  quickNoteEnabled: true,
  quickNoteShortcut: 'CommandOrControl+Alt+N',
  quickNoteDir: '便签',
  quickNoteTheme: DEFAULT_QUICK_NOTE_THEME,
  quickNoteShade: 'system',
  quickNoteOpacity: QUICK_NOTE_OPACITY_DEFAULT,
  dailyNoteDir: '日记',
  // 空串 = 不套模板。模板由用户在设置里选,不做路径约定
  dailyNoteTemplate: '',
  authCacheMin: 5,
  confirmDangerous: true,
  // ⚠ schema 里唯一的引用型默认值:normalizeServiceOverrides 始终返回新对象,
  //   切勿写成 `r.serviceOverrides ?? d.serviceOverrides`(会把同一对象发给所有调用方)
  serviceOverrides: {},
  // 空数组:规则由用户自己建,不预置任何隧道
  portForwards: [],
  // AI 引擎(默认端点取 pi 目录里的官方地址;Key 未配置 → 进入未配置引导态)
  aiProviderId: 'anthropic',
  aiProviders: {
    // Anthropic 有内置目录,给一个默认可直接跑;OpenAI 兼容连到哪家未知,留空由用户自己填
    anthropic: {
      baseUrl: 'https://api.anthropic.com',
      modelId: 'claude-opus-5',
      recentModels: ['claude-opus-5']
    },
    'openai-compatible': { baseUrl: 'https://api.openai.com/v1' }
  },
  aiToolCallLimit: 8,
  aiStream: true,
  aiRequestTimeout: 60,
  mcpPermission: 'readOnly',
  notesSync: {
    enabled: false,
    provider: 'github',
    ignore: DEFAULT_SYNC_IGNORE,
    github: { repo: '', branch: '', apiBaseUrl: '' },
    gitlab: { repo: '', branch: '', apiBaseUrl: '' },
    webdav: { url: '', username: '' },
    smb: { mountPath: '' },
    s3: { endpoint: '', region: '', bucket: '', prefix: '', accessKeyId: '', forcePathStyle: false }
  }
}

const THEME_VALUES: ThemeMode[] = ['system', 'light', 'dark']
const LANGUAGE_VALUES: Language[] = ['zh-CN', 'en-US']
const XML_INDENT_VALUES: XmlIndent[] = ['2', '4', 'tab']
const CMD_TIMEOUT_VALUES = [3000, 5000, 10000]
const CRON_RETAIN_VALUES = [1, 3, 7, 14]
const AGENT_LOG_MAX_VALUES = [0, 5, 10, 25, 50]
const AGENT_LOG_KEEP_VALUES = [1, 2, 3, 5]
const AUTH_CACHE_VALUES = [0, 5, 15]
const AI_PROVIDER_VALUES: AiProviderId[] = ['anthropic', 'openai-compatible']
const AI_TOOL_ROUNDS_VALUES = [4, 8, 16]
const AI_TIMEOUT_VALUES = [30, 60, 120]
const MCP_PERMISSION_VALUES: McpPermission[] = ['readOnly', 'full']
const NOTES_SYNC_PROVIDERS: NotesSyncProvider[] = ['github', 'gitlab', 'webdav', 'smb', 's3']
const SYNC_FIELD_MAX = 400
/** 模型 id 上限:防损坏文件塞进超长串(正常模型 id 数十字符) */
const AI_MODEL_ID_MAX = 200
/** 快捷填入最多留几个模型:再多会把这一行撑爆(demo 原本列整个目录,用户要求收敛到最近 3 个) */
export const RECENT_MODEL_MAX = 3
const AI_BASE_URL_MAX = 400
/**
 * 手动上下文窗口的合法范围。下限 1k 避免误填导致用量表恒满,上限 10M
 * 覆盖当前最大的商用窗口;非整数/科学计数法由 Number 解析后截断。
 */
export const AI_CONTEXT_WINDOW_MIN = 1_024
export const AI_CONTEXT_WINDOW_MAX = 10_000_000
/** 自定义请求头上限:键值都会进请求,不设界时损坏文件能塞进任意大的串 */
export const HEADER_MAX_ENTRIES = 16
const HEADER_NAME_MAX = 64
const HEADER_VALUE_MAX = 400
/** 笔记目录路径上限:防损坏文件塞进超长串(正常路径数十字符) */
const NOTES_DIR_MAX = 500
/** 快捷键串上限:accelerator 正常只有十几个字符 */
const QUICK_NOTE_SHORTCUT_MAX = 40

/** 目录 / 模板这类相对 note id:非法输入回默认;allowRoot 时空串 = 根层 */
function noteIdOr(v: unknown, fallback: string, allowRoot = false): string {
  if (typeof v !== 'string') return fallback
  const s = v.trim()
  if (s === '') return allowRoot ? '' : fallback
  return isSafeNoteId(s) ? s : fallback
}

function boolOr(v: unknown, fallback: boolean): boolean {
  return typeof v === 'boolean' ? v : fallback
}

// 收 readonly:调用方常拿 `as const` 的常量表来传,不该逼它们复制一份可变数组
function enumOr<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(v as T) ? (v as T) : fallback
}

function enumNumberOr(v: unknown, allowed: number[], fallback: number): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN
  return allowed.includes(n) ? n : fallback
}

/** 单条覆写:非对象回 null;三字段各自 trim + 截断;全空条目丢弃(避免记录无限增长) */
function overrideOr(v: unknown): ServiceOverride | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null
  const o = v as Record<string, unknown>
  const out: ServiceOverride = {}
  for (const k of ['alias', 'host', 'path'] as const) {
    const raw = o[k]
    if (typeof raw !== 'string') continue
    const s = raw.trim().slice(0, OVERRIDE_FIELD_MAX[k])
    if (s !== '') out[k] = s
  }
  return out.alias || out.host || out.path ? out : null
}

export function normalizeServiceOverrides(v: unknown): Record<string, ServiceOverride> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return {}
  const out: Record<string, ServiceOverride> = {}
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (Object.keys(out).length >= SERVICE_OVERRIDE_MAX_ENTRIES) break
    // ⚠ 必须显式跳过:JSON.parse 会把 "__proto__" 造为自有属性,而 out[k] = … 走的是
    // Object.prototype 的 __proto__ setter → 会改写 out 的原型而非写入条目(原型污染)
    if (k === '__proto__' || k.length === 0 || k.length > OVERRIDE_KEY_MAX) continue
    const o = overrideOr(val)
    if (o) out[k] = o
  }
  return out
}

/** 模型 id:trim + 截断(自由字符串 —— 自定义端点连到哪家未知) */
function modelIdOr(v: unknown): string {
  return typeof v === 'string' ? v.trim().slice(0, AI_MODEL_ID_MAX) : ''
}

/** 自定义请求头:同 serviceOverrides 的守卫(丢 __proto__、逐键截断、空值丢弃) */
export function normalizeHeaders(v: unknown): Record<string, string> | undefined {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return undefined
  const out: Record<string, string> = {}
  for (const [rawK, rawV] of Object.entries(v as Record<string, unknown>)) {
    if (Object.keys(out).length >= HEADER_MAX_ENTRIES) break
    if (rawK === '__proto__') continue
    if (typeof rawV !== 'string') continue
    const k = rawK.trim().slice(0, HEADER_NAME_MAX)
    const val = rawV.trim().slice(0, HEADER_VALUE_MAX)
    if (k === '' || val === '') continue
    out[k] = val
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/**
 * 单条协议配置:非对象回默认端点;baseUrl 空串回默认(端点不能为空,否则请求必失败)。
 * `legacyModelId` 只给「当前生效的那个协议」,用于把老配置里的全局 aiModelId 迁移过来。
 */
function aiProviderConfigOr(v: unknown, fallback: AiProviderConfig, legacyModelId: string): AiProviderConfig {
  const o = typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
  const base = typeof o.baseUrl === 'string' ? o.baseUrl.trim().slice(0, AI_BASE_URL_MAX) : ''
  const out: AiProviderConfig = { baseUrl: base === '' ? fallback.baseUrl : base }

  const own = modelIdOr(o.modelId)
  const model = own !== '' ? own : legacyModelId !== '' ? legacyModelId : (fallback.modelId ?? '')
  if (model !== '') out.modelId = model

  const recents = Array.isArray(o.recentModels) ? o.recentModels : []
  const list: string[] = []
  for (const r of recents) {
    const id = modelIdOr(r)
    if (id === '' || list.includes(id)) continue
    list.push(id)
    if (list.length >= RECENT_MODEL_MAX) break
  }
  // 当前模型保证在列表里:chip 行就是「最近用过的模型」,当前那个以 active 态呈现
  // (否则在用满 3 个时,用户只看得到 2 颗,与「显示最近 3 个」的预期不符)
  if (model !== '' && !list.includes(model)) list.unshift(model)
  if (list.length > 0) out.recentModels = list.slice(0, RECENT_MODEL_MAX)

  if (typeof o.contextWindow === 'number' && Number.isFinite(o.contextWindow)) {
    const n = Math.trunc(o.contextWindow)
    if (n >= AI_CONTEXT_WINDOW_MIN && n <= AI_CONTEXT_WINDOW_MAX) out.contextWindow = n
  }

  const headers = normalizeHeaders(o.headers)
  if (headers) out.headers = headers
  return out
}

/**
 * 按固定两条协议逐键取值 —— 不遍历入参键名(未知键丢弃,形状恒定)。
 * `legacyModelId` 是老配置(RECENT_MODEL_MAX 之前的全局 aiModelId)的迁移入口,
 * 只落到当前生效的协议上;没有它就说明是新配置,各协议用各自的默认模型。
 */
export function normalizeAiProviders(
  v: unknown,
  activeProviderId: AiProviderId,
  legacyModelId = ''
): AiProvidersConfig {
  const o = typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
  const d = DEFAULT_SETTINGS.aiProviders
  const legacyFor = (id: AiProviderId): string => (id === activeProviderId ? legacyModelId : '')
  return {
    anthropic: aiProviderConfigOr(o.anthropic, d.anthropic, legacyFor('anthropic')),
    'openai-compatible': aiProviderConfigOr(
      o['openai-compatible'],
      d['openai-compatible'],
      legacyFor('openai-compatible')
    )
  }
}

// 未知键丢弃、枚举白名单纠正、类型错误回默认;input 缺失/损坏时整体安全
export function normalizeSettings(raw: unknown): LauncherSettings {
  const r = (raw ?? {}) as Record<string, unknown>
  const d = DEFAULT_SETTINGS
  // 先定协议,再解析协议配置:老配置的全局 aiModelId 只迁给「当时生效的那个协议」
  const activeAiProviderId = enumOr(r.aiProviderId, AI_PROVIDER_VALUES, d.aiProviderId)
  return {
    // 读到的旧配置一律视为当前版本:迁移已在 store.load() 里做完
    settingsVersion: SETTINGS_VERSION,
    // 外观与语言
    theme: enumOr(r.theme, THEME_VALUES, d.theme),
    accentColor: enumOr(r.accentColor, APP_ACCENT_COLORS, d.accentColor),
    language: enumOr(r.language, LANGUAGE_VALUES, d.language),
    // 窗口与形态
    sidebarCollapsed: boolOr(r.sidebarCollapsed, d.sidebarCollapsed),
    launchAtLogin: boolOr(r.launchAtLogin, d.launchAtLogin),
    menubarOnly: boolOr(r.menubarOnly, d.menubarOnly),
    trayVisible: boolOr(r.trayVisible, d.trayVisible),
    dockVisible: boolOr(r.dockVisible, d.dockVisible),
    menubarBadge: boolOr(r.menubarBadge, d.menubarBadge),
    trayMotion: boolOr(r.trayMotion, d.trayMotion),
    // 更新
    autoUpdateCheck: boolOr(r.autoUpdateCheck, d.autoUpdateCheck),
    // launchd 引擎
    fseventsActive: boolOr(r.fseventsActive, d.fseventsActive),
    cmdTimeout: enumNumberOr(r.cmdTimeout, CMD_TIMEOUT_VALUES, d.cmdTimeout),
    cronLogRetainDays: enumNumberOr(r.cronLogRetainDays, CRON_RETAIN_VALUES, d.cronLogRetainDays),
    agentLogMaxMB: enumNumberOr(r.agentLogMaxMB, AGENT_LOG_MAX_VALUES, d.agentLogMaxMB),
    agentLogKeep: enumNumberOr(r.agentLogKeep, AGENT_LOG_KEEP_VALUES, d.agentLogKeep),
    // 编辑器
    labelPrefix: typeof r.labelPrefix === 'string' && r.labelPrefix.length > 0 ? r.labelPrefix : d.labelPrefix,
    xmlIndent: enumOr(r.xmlIndent, XML_INDENT_VALUES, d.xmlIndent),
    // 空串 = 默认目录(见 LauncherSettings.notesDir 的说明)
    notesDir: typeof r.notesDir === 'string' ? r.notesDir.trim().slice(0, NOTES_DIR_MAX) : d.notesDir,
    notesTableBorder: enumOr(r.notesTableBorder, TABLE_BORDERS, d.notesTableBorder),
    // 只收十六进制与颜色关键字 —— 它会被写进 style,不能让任意字符串过去
    notesTableBorderColor:
      typeof r.notesTableBorderColor === 'string' && TABLE_COLOR_RE.test(r.notesTableBorderColor.trim())
        ? r.notesTableBorderColor.trim()
        : d.notesTableBorderColor,
    // 快速便签 / 日记(快捷键空串 = 不注册;目录空串 = 根层)
    quickNoteEnabled: boolOr(r.quickNoteEnabled, d.quickNoteEnabled),
    quickNoteShortcut:
      typeof r.quickNoteShortcut === 'string'
        ? r.quickNoteShortcut.trim().slice(0, QUICK_NOTE_SHORTCUT_MAX)
        : d.quickNoteShortcut,
    quickNoteDir: noteIdOr(r.quickNoteDir, d.quickNoteDir, true),
    dailyNoteDir: noteIdOr(r.dailyNoteDir, d.dailyNoteDir, true),
    // 模板可空:空串 = 不套模板
    dailyNoteTemplate: noteIdOr(r.dailyNoteTemplate, '', true),
    quickNoteTheme: normalizeQuickNoteTheme(r.quickNoteTheme, d.quickNoteTheme),
    quickNoteShade: enumOr(r.quickNoteShade, QUICK_NOTE_SHADES, d.quickNoteShade),
    quickNoteOpacity: clampQuickNoteOpacity(
      typeof r.quickNoteOpacity === 'number' ? r.quickNoteOpacity : d.quickNoteOpacity
    ),
    // 安全
    authCacheMin: enumNumberOr(r.authCacheMin, AUTH_CACHE_VALUES, d.authCacheMin),
    confirmDangerous: boolOr(r.confirmDangerous, d.confirmDangerous),
    // 端口服务覆写
    serviceOverrides: normalizeServiceOverrides(r.serviceOverrides),
    // 端口转发规则(逐条校验;非数组/损坏回空表)
    portForwards: normalizePortForwards(r.portForwards),
    // AI 引擎(模型按协议各存各的;老配置的全局 aiModelId 迁移给当时生效的协议)
    aiProviderId: activeAiProviderId,
    aiProviders: normalizeAiProviders(r.aiProviders, activeAiProviderId, modelIdOr(r.aiModelId)),
    aiToolCallLimit: enumNumberOr(r.aiToolCallLimit, AI_TOOL_ROUNDS_VALUES, d.aiToolCallLimit),
    aiStream: boolOr(r.aiStream, d.aiStream),
    aiRequestTimeout: enumNumberOr(r.aiRequestTimeout, AI_TIMEOUT_VALUES, d.aiRequestTimeout),
    mcpPermission: enumOr(r.mcpPermission, MCP_PERMISSION_VALUES, d.mcpPermission),
    notesSync: normalizeNotesSync(r.notesSync)
  }
}

function syncText(v: unknown, max = SYNC_FIELD_MAX): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : ''
}

function syncGit(v: unknown): NotesSyncGitConfig {
  const o = typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
  return {
    repo: syncText(o.repo),
    branch: syncText(o.branch),
    apiBaseUrl: syncText(o.apiBaseUrl)
  }
}

/**
 * 五枝都读,不因当前 provider 丢掉其余枝。
 * ignore 只截断,空串保持空串。
 */
export function normalizeNotesSync(v: unknown): NotesSyncSettings {
  const d = DEFAULT_SETTINGS.notesSync
  const o = typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
  const web = typeof o.webdav === 'object' && o.webdav !== null ? (o.webdav as Record<string, unknown>) : {}
  const smb = typeof o.smb === 'object' && o.smb !== null ? (o.smb as Record<string, unknown>) : {}
  const s3 = typeof o.s3 === 'object' && o.s3 !== null ? (o.s3 as Record<string, unknown>) : {}
  const ignore = typeof o.ignore === 'string' ? o.ignore.slice(0, SYNC_IGNORE_MAX) : d.ignore
  return {
    enabled: boolOr(o.enabled, d.enabled),
    provider: enumOr(o.provider, NOTES_SYNC_PROVIDERS, d.provider),
    ignore,
    github: syncGit(o.github),
    gitlab: syncGit(o.gitlab),
    webdav: { url: syncText(web.url), username: syncText(web.username) },
    smb: { mountPath: syncText(smb.mountPath) },
    s3: {
      endpoint: syncText(s3.endpoint),
      region: syncText(s3.region),
      bucket: syncText(s3.bucket),
      prefix: syncText(s3.prefix),
      accessKeyId: syncText(s3.accessKeyId),
      forcePathStyle: boolOr(s3.forcePathStyle, d.s3.forcePathStyle)
    }
  }
}

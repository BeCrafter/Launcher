// 端口转发(SSH 隧道)规则模型:纯函数,main / renderer / preload 共用
// 只描述规则与 ssh 参数,不碰 Electron、不执行进程(执行在 main/services/port-forward-service.ts)

export const FORWARD_KINDS = ['local', 'socks', 'remote'] as const
export type ForwardKind = (typeof FORWARD_KINDS)[number]

/**
 * 监听地址白名单。默认只允许回环;0.0.0.0 必须由用户显式选择并经界面确认。
 * 不开放任意地址,避免把隧道悄悄暴露到局域网/公网。
 */
export const FORWARD_BIND_ADDRESSES = ['127.0.0.1', '0.0.0.0'] as const
export type ForwardBindAddress = (typeof FORWARD_BIND_ADDRESSES)[number]

/** 规则条数上限:正常用户远到不了,只防损坏/被塞满的配置文件 */
export const PORT_FORWARD_MAX = 64

const LABEL_MAX = 80
const HOST_MAX = 255

/**
 * 一条转发规则。不同 kind 用到的字段不同,但结构保持统一,方便设置文件归一化与表单绑定:
 * - local : bindAddress + localPort 监听本机,经服务器转到 remoteHost:remotePort
 * - socks : bindAddress + localPort 在本机提供 SOCKS5 代理;remote* 不参与
 * - remote: 服务器上 remoteBindAddress + remotePort 监听,转到本机 remoteHost:localPort;
 *           bindAddress 不参与(连接始终由本机发起)
 */
export interface PortForwardRule {
  id: string
  /** 展示名,可空(空时界面显示推导摘要) */
  label: string
  kind: ForwardKind
  /** ~/.ssh/config 的 Host 别名或 user@host */
  sshHost: string
  /** -L/-D:本机监听端口;-R:本机被转发到的目标端口 */
  localPort: number
  /** -L/-D 本机监听地址(默认 127.0.0.1) */
  bindAddress: ForwardBindAddress
  /** -L:远端目标主机;-R:本机目标主机(默认 127.0.0.1) */
  remoteHost: string
  /** -L:远端目标端口;-R:远端监听端口 */
  remotePort: number
  /** -R 在服务器上的监听地址(默认 127.0.0.1) */
  remoteBindAddress: ForwardBindAddress
  /** 打开 Launcher 时启动这条规则。默认关闭；0.0.0.0 监听不会自动启动 */
  autoStart: boolean
  /** 已启动的隧道意外断开后自动重连。手动停止和退出应用不会重连 */
  reconnect: boolean
}

export const FORWARD_KIND_VALUES: readonly ForwardKind[] = FORWARD_KINDS
export const FORWARD_BIND_VALUES: readonly ForwardBindAddress[] = FORWARD_BIND_ADDRESSES

export type ForwardField =
  | 'id'
  | 'label'
  | 'kind'
  | 'sshHost'
  | 'localPort'
  | 'bindAddress'
  | 'remoteHost'
  | 'remotePort'
  | 'remoteBindAddress'

// 允许 user@host、IPv4、IPv6(含冒号)与 ~/.ssh/config 别名;不允许空白、shell 元字符,
// 且首字符不能是 `-`(防止被 ssh 当成选项;spawn 数组本身也不经 shell)
const HOST_RE = /^[A-Za-z0-9_][A-Za-z0-9._@:-]*$/
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/

export function isForwardPort(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 65535
}

export function isForwardHost(s: unknown): s is string {
  if (typeof s !== 'string') return false
  const v = s.trim()
  return v.length > 0 && v.length <= HOST_MAX && HOST_RE.test(v) && !v.startsWith('-')
}

export function isForwardBindAddress(s: unknown): s is ForwardBindAddress {
  return typeof s === 'string' && (FORWARD_BIND_ADDRESSES as readonly string[]).includes(s)
}

/** 返回不合法的字段(空数组 = 合法)。界面据此逐字段提示,服务据此拒绝启动 */
export function forwardRuleErrors(rule: Partial<PortForwardRule>): ForwardField[] {
  const errs: ForwardField[] = []
  if (typeof rule.id !== 'string' || !ID_RE.test(rule.id)) errs.push('id')
  if (typeof rule.label !== 'string' || rule.label.length > LABEL_MAX) errs.push('label')
  if (typeof rule.kind !== 'string' || !(FORWARD_KINDS as readonly string[]).includes(rule.kind)) errs.push('kind')
  if (!isForwardHost(rule.sshHost)) errs.push('sshHost')
  if (!isForwardPort(rule.localPort)) errs.push('localPort')
  if (!isForwardBindAddress(rule.bindAddress)) errs.push('bindAddress')
  if (!isForwardHost(rule.remoteHost)) errs.push('remoteHost')
  // socks 不使用远端端口;其余类型必须是合法端口
  if (rule.kind !== 'socks' && !isForwardPort(rule.remotePort)) errs.push('remotePort')
  if (!isForwardBindAddress(rule.remoteBindAddress)) errs.push('remoteBindAddress')
  return errs
}

export function isValidForwardRule(rule: Partial<PortForwardRule>): rule is PortForwardRule {
  return forwardRuleErrors(rule).length === 0
}

function pickBind(v: unknown, fallback: ForwardBindAddress = '127.0.0.1'): ForwardBindAddress {
  return isForwardBindAddress(v) ? v : fallback
}

function pickHost(v: unknown): string {
  return typeof v === 'string' ? v.trim() : ''
}

function pickPort(v: unknown): number {
  return isForwardPort(v) ? v : 0
}

/** 单条规则归一化:字段缺失/损坏回默认值,整体不合法时返回 null(丢弃) */
export function normalizeForwardRule(raw: unknown): PortForwardRule | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (typeof r.kind !== 'string' || !(FORWARD_KINDS as readonly string[]).includes(r.kind)) return null
  const kind = r.kind as ForwardKind
  const rule: PortForwardRule = {
    id: typeof r.id === 'string' ? r.id : '',
    label: typeof r.label === 'string' ? r.label.trim().slice(0, LABEL_MAX) : '',
    kind,
    sshHost: pickHost(r.sshHost),
    localPort: pickPort(r.localPort),
    bindAddress: pickBind(r.bindAddress),
    remoteHost: pickHost(r.remoteHost) || '127.0.0.1',
    remotePort: kind === 'socks' ? 0 : pickPort(r.remotePort),
    remoteBindAddress: pickBind(r.remoteBindAddress),
    autoStart: r.autoStart === true,
    reconnect: r.reconnect === true
  }
  return isValidForwardRule(rule) ? rule : null
}

/** 列表归一化:逐条校验、id 去重、截断到上限 */
export function normalizePortForwards(raw: unknown): PortForwardRule[] {
  if (!Array.isArray(raw)) return []
  const out: PortForwardRule[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (out.length >= PORT_FORWARD_MAX) break
    const rule = normalizeForwardRule(item)
    if (!rule || seen.has(rule.id)) continue
    seen.add(rule.id)
    out.push(rule)
  }
  return out
}

/** -L/-D/-R 的转发参数(不含选项与目标主机) */
export function buildForwardSpec(rule: PortForwardRule): string {
  switch (rule.kind) {
    case 'local':
      return `${rule.bindAddress}:${rule.localPort}:${rule.remoteHost}:${rule.remotePort}`
    case 'socks':
      return `${rule.bindAddress}:${rule.localPort}`
    case 'remote':
      return `${rule.remoteBindAddress}:${rule.remotePort}:${rule.remoteHost}:${rule.localPort}`
  }
}

export function forwardKindFlag(kind: ForwardKind): '-L' | '-D' | '-R' {
  return kind === 'local' ? '-L' : kind === 'socks' ? '-D' : '-R'
}

export interface SshArgsOptions {
  /** 唯一的 ControlPath,同时作为命令行识别标记(崩溃残留回收用) */
  controlPath: string
}

/** ssh -o 的参数按 ssh 自己的配置语法切词；含空格/引号的路径必须加双引号 */
export function quoteSshOptionValue(value: string): string {
  if (!/[\s"'\\]/.test(value)) return value
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/**
 * 组装 ssh 参数(不含可执行文件路径)。
 * - 不改 StrictHostKeyChecking:主机密钥照常校验;BatchMode 让未知密钥/密码认证直接失败而不是卡住
 * - ExitOnForwardFailure:绑不上端口就退出,不会出现「显示在跑其实没通」
 * - ControlMaster=no + 唯一 ControlPath:避免用户 ssh_config 的复用让子进程提前退出,
 *   也让命令行带上本应用的标记
 */
export function buildSshArgs(rule: PortForwardRule, opts: SshArgsOptions): string[] {
  return [
    '-N',
    '-o', 'BatchMode=yes',
    '-o', 'ExitOnForwardFailure=yes',
    '-o', 'ServerAliveInterval=30',
    '-o', 'ServerAliveCountMax=3',
    '-o', 'ControlMaster=no',
    '-o', `ControlPath=${quoteSshOptionValue(opts.controlPath)}`,
    forwardKindFlag(rule.kind),
    buildForwardSpec(rule),
    rule.sshHost
  ]
}

/** 规则的一句话摘要(不依赖界面文案,用于 title/日志/默认 label) */
export function describeForwardRule(rule: PortForwardRule): string {
  switch (rule.kind) {
    case 'local':
      return `127.0.0.1:${rule.localPort} → ${rule.sshHost}:${rule.remoteHost}:${rule.remotePort}`
    case 'socks':
      return `SOCKS5 ${rule.bindAddress}:${rule.localPort} via ${rule.sshHost}`
    case 'remote':
      return `${rule.sshHost}:${rule.remoteBindAddress}:${rule.remotePort} → ${rule.remoteHost}:${rule.localPort}`
  }
}

export interface ForwardUsageScenario {
  /** i18n 键后缀:界面用 forwards.usage.<id>.title / .note 取标题与说明 */
  id: string
  commands: string[]
}

/** 运行中规则的使用指南场景：只按规则字段生成命令，不含秘密；界面自行映射文案 */
export function forwardUsageScenarios(rule: PortForwardRule): ForwardUsageScenario[] {
  const port = rule.localPort
  if (rule.kind === 'local') {
    return [
      { id: 'local.client', commands: [`127.0.0.1:${port}`] },
      { id: 'local.http', commands: [`http://127.0.0.1:${port}`, `curl http://127.0.0.1:${port}/`] },
      { id: 'local.postgres', commands: [`psql -h 127.0.0.1 -p ${port} -U <user> -d <db>`] },
      { id: 'local.mysql', commands: [`mysql -h 127.0.0.1 -P ${port} -u <user> -p`] },
      { id: 'local.redis', commands: [`redis-cli -h 127.0.0.1 -p ${port}`] }
    ]
  }
  if (rule.kind === 'socks') {
    return [
      { id: 'socks.curl', commands: [`curl --socks5-hostname 127.0.0.1:${port} https://example.com`] },
      { id: 'socks.browser', commands: [`127.0.0.1:${port}`] },
      { id: 'socks.env', commands: [`export ALL_PROXY=socks5h://127.0.0.1:${port}`] },
      { id: 'socks.test', commands: [`curl --socks5-hostname 127.0.0.1:${port} https://ifconfig.me`] },
      {
        id: 'socks.ssh',
        commands: [`ssh -o ProxyCommand='nc -X 5 -x 127.0.0.1:${port} %h %p' user@host`]
      }
    ]
  }
  const remotePort = rule.remotePort
  return [
    { id: 'remote.server', commands: [`curl http://127.0.0.1:${remotePort}/`] },
    { id: 'remote.viaSsh', commands: [`ssh ${rule.sshHost} 'curl http://127.0.0.1:${remotePort}/'`] },
    { id: 'remote.client', commands: [`127.0.0.1:${remotePort}`] },
    { id: 'remote.lan', commands: [`http://<server-ip>:${remotePort}`] }
  ]
}

/** 新规则的默认值(由界面「新建」与场景说明预填共用) */
export function createForwardRule(kind: ForwardKind, patch: Partial<PortForwardRule> = {}): PortForwardRule {
  const base: PortForwardRule = {
    id: '',
    label: '',
    kind,
    sshHost: '',
    localPort: kind === 'local' ? 15432 : kind === 'socks' ? 1080 : 3000,
    bindAddress: '127.0.0.1',
    remoteHost: '127.0.0.1',
    remotePort: kind === 'local' ? 5432 : kind === 'remote' ? 8080 : 0,
    remoteBindAddress: '127.0.0.1',
    autoStart: false,
    reconnect: false
  }
  return { ...base, ...patch }
}

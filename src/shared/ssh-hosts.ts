// SSH 主机辅助：只读解析 ~/.ssh/config 与 ssh -G 输出，分类连接失败原因
// 纯函数，main / renderer 共用；不读写密钥，不修改用户配置

export interface ParsedSshConfig {
  hosts: string[]
  includes: string[]
}

function unquote(value: string): string {
  const v = value.trim()
  if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) {
    return v.slice(1, -1)
  }
  return v
}

/** 解析一段 ssh_config 文本：Host 别名（忽略通配/否定模式）与 Include 参数 */
export function parseSshConfig(text: string): ParsedSshConfig {
  const hosts: string[] = []
  const includes: string[] = []
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const m = /^([A-Za-z][A-Za-z0-9]*)(?:\s*=\s*|\s+)(.*)$/.exec(line)
    if (!m) continue
    const key = m[1].toLowerCase()
    const rest = m[2].replace(/\s+#.*$/, '').trim()
    if (key === 'host') {
      for (const token of rest.split(/\s+/)) {
        const alias = unquote(token)
        if (!alias) continue
        if (/[*?!]/.test(alias)) continue
        if (!hosts.includes(alias)) hosts.push(alias)
      }
    } else if (key === 'include') {
      for (const token of rest.match(/"[^"]*"|'[^']*'|\S+/g) ?? []) {
        const pattern = unquote(token)
        if (pattern) includes.push(pattern)
      }
    }
  }
  return { hosts, includes }
}

export function parseSshConfigHosts(text: string): string[] {
  return parseSshConfig(text).hosts
}

export interface ParsedSshG {
  hostname: string
  user: string
  port: number
  proxyJump: string | null
  hasProxyCommand: boolean
  identityFiles: string[]
}

/** 解析 `ssh -G <host>` 的输出 */
export function parseSshGOutput(text: string): ParsedSshG {
  interface Raw {
    hostname?: string
    user?: string
    port?: string
    proxyjump?: string
    proxycommand?: string
    identityFiles: string[]
  }
  const raw: Raw = { identityFiles: [] }
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const space = trimmed.indexOf(' ')
    if (space < 0) continue
    const key = trimmed.slice(0, space).toLowerCase()
    const value = unquote(trimmed.slice(space + 1))
    if (key === 'hostname') raw.hostname = value
    else if (key === 'user') raw.user = value
    else if (key === 'port') raw.port = value
    else if (key === 'proxyjump') raw.proxyjump = value
    else if (key === 'proxycommand') raw.proxycommand = value
    else if (key === 'identityfile') raw.identityFiles.push(value)
  }
  const port = raw.port ? Number.parseInt(raw.port, 10) : Number.NaN
  const proxyJump = raw.proxyjump && raw.proxyjump.toLowerCase() !== 'none' ? raw.proxyjump : null
  const proxyCommand = raw.proxycommand && raw.proxycommand.toLowerCase() !== 'none'
  return {
    hostname: raw.hostname ?? '',
    user: raw.user ?? '',
    port: Number.isInteger(port) && port > 0 ? port : 22,
    proxyJump,
    hasProxyCommand: Boolean(proxyCommand),
    identityFiles: raw.identityFiles
  }
}

export type SshFailureCategory =
  | 'hostkey-unknown'
  | 'hostkey-changed'
  | 'auth'
  | 'network'
  | 'timeout'
  | 'ssh-missing'
  | 'port-in-use'
  | 'remote-forward'
  | 'other'

/** 把 ssh 的 stderr 归类成可操作的失败原因 */
export function classifySshFailure(stderr: string): SshFailureCategory {
  const text = stderr.toLowerCase()
  if (text.includes('address already in use') || text.includes('cannot listen to port')) {
    return 'port-in-use'
  }
  if (
    text.includes('remote port forwarding failed') ||
    text.includes('administratively prohibited') ||
    text.includes('forwarding is disabled')
  ) {
    return 'remote-forward'
  }
  if (text.includes('remote host identification has changed') || text.includes('host key has changed')) {
    return 'hostkey-changed'
  }
  if (
    text.includes('host key verification failed') ||
    /no .* host key is known/.test(text) ||
    text.includes('authenticity of host')
  ) {
    return 'hostkey-unknown'
  }
  if (
    text.includes('permission denied') ||
    text.includes('authentication failed') ||
    text.includes('too many authentication failures') ||
    text.includes('no more authentication methods')
  ) {
    return 'auth'
  }
  if (
    text.includes('connection timed out') ||
    text.includes('operation timed out') ||
    text.includes('connection refused') ||
    text.includes('could not resolve hostname') ||
    text.includes('network is unreachable') ||
    text.includes('no route to host') ||
    text.includes('connection closed')
  ) {
    return 'network'
  }
  return 'other'
}

export interface SshAgentStatus {
  available: boolean
  keys: number | null
}

export interface SshHostCheckResult {
  ok: boolean
  category: 'ok' | SshFailureCategory
  stderr: string
  sshPath: string
  agent: SshAgentStatus
}

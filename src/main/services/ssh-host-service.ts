// SSH 主机只读辅助：列出 ~/.ssh/config 的 Host、用 ssh -G 解析、做一次性非交互连通性检测。
// 绝不修改用户配置/密钥；检测与转发共用同一 ssh 路径与环境（buildEnv）。

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { homedir } from 'node:os'
import {
  classifySshFailure,
  parseSshConfig,
  parseSshGOutput,
  type ParsedSshG,
  type SshAgentStatus,
  type SshHostCheckResult
} from '../../shared/ssh-hosts'
import { isForwardHost } from '../../shared/forwards'
import { buildEnv, resolveSshPath } from './port-forward-service'
import { createShellRunner, type ShellRunResult } from './shell-runner'

export interface SshHostServiceDeps {
  homeDir?: string
  /** 显式指定配置路径（E2E 隔离用）：列表读这个文件，ssh 命令带 -F */
  sshConfigPath?: string
  resolveSsh?: () => string
  run?: (file: string, args: string[], opts: { env: NodeJS.ProcessEnv; timeoutMs: number }) => Promise<ShellRunResult>
}

export interface SshHostService {
  listHosts(): string[]
  resolveHost(host: string): Promise<ParsedSshG | null>
  checkHost(host: string): Promise<SshHostCheckResult>
}

function listDirSafe(dir: string): string[] {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

function expandGlobPath(pattern: string, listDir: (dir: string) => string[]): string[] {
  const segments = pattern.split('/')
  const starIndex = segments.findIndex((seg) => seg.includes('*'))
  if (starIndex < 0) return [pattern]
  const prefix = segments.slice(0, starIndex).join('/') || '/'
  const segment = segments[starIndex]
  const rest = segments.slice(starIndex + 1)
  const esc = segment.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')
  const re = new RegExp(`^${esc}$`)
  const names = listDir(prefix).filter((name) => re.test(name))
  const full = names.map((name) => join(prefix, name))
  if (rest.length === 0) return full
  return full.flatMap((base) => expandGlobPath(join(base, ...rest), listDir))
}

export function createSshHostService(deps: SshHostServiceDeps = {}): SshHostService {
  const home = deps.homeDir ?? homedir()
  const explicitConfig = deps.sshConfigPath
  const configPath = explicitConfig ?? join(home, '.ssh', 'config')
  const baseDir = dirname(configPath)
  const resolveSsh = deps.resolveSsh ?? (() => resolveSshPath())
  const run =
    deps.run ??
    ((file, args, opts) =>
      createShellRunner({ getTimeoutMs: () => opts.timeoutMs }).run(file, args, {
        env: opts.env,
        timeoutMs: opts.timeoutMs
      }))

  function listHosts(): string[] {
    const out: string[] = []
    const visited = new Set<string>()
    const visit = (file: string): void => {
      if (visited.has(file)) return
      visited.add(file)
      if (!existsSync(file)) return
      let text: string
      try {
        text = readFileSync(file, 'utf8')
      } catch {
        return
      }
      const parsed = parseSshConfig(text)
      for (const host of parsed.hosts) {
        if (!out.includes(host)) out.push(host)
      }
      for (const rawPattern of parsed.includes) {
        let pattern = rawPattern
        if (pattern === '~') pattern = home
        else if (pattern.startsWith('~/')) pattern = join(home, pattern.slice(2))
        else if (!isAbsolute(pattern)) pattern = join(baseDir, pattern)
        for (const match of expandGlobPath(pattern, listDirSafe)) visit(match)
      }
    }
    visit(configPath)
    return out
  }

  function configArgs(): string[] {
    return explicitConfig ? ['-F', explicitConfig] : []
  }

  async function resolveHost(host: string): Promise<ParsedSshG | null> {
    const trimmed = host.trim()
    if (!isForwardHost(trimmed)) return null
    const sshPath = resolveSsh()
    try {
      const result = await run(sshPath, [...configArgs(), '-G', trimmed], {
        env: buildEnv(sshPath),
        timeoutMs: 5000
      })
      if (result.timedOut || result.code !== 0) return null
      return parseSshGOutput(result.stdout)
    } catch {
      return null
    }
  }

  async function agentStatus(env: NodeJS.ProcessEnv, sshPath: string): Promise<SshAgentStatus> {
    const sshAdd = sshPath.includes('/') ? join(dirname(sshPath), 'ssh-add') : 'ssh-add'
    try {
      const result = await run(sshAdd, ['-l'], { env, timeoutMs: 2000 })
      if (result.error) return { available: false, keys: null }
      if (result.code === 0) {
        const keys = result.stdout
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean).length
        return { available: true, keys }
      }
      if (result.code === 1) return { available: true, keys: 0 }
      return { available: false, keys: null }
    } catch {
      return { available: false, keys: null }
    }
  }

  async function checkHost(host: string): Promise<SshHostCheckResult> {
    const trimmed = host.trim()
    const sshPath = resolveSsh()
    const env = buildEnv(sshPath)
    if (!isForwardHost(trimmed)) {
      return { ok: false, category: 'other', stderr: 'invalid host', sshPath, agent: { available: false, keys: null } }
    }
    const args = [
      ...configArgs(),
      '-T',
      '-o',
      'BatchMode=yes',
      '-o',
      'ConnectTimeout=8',
      '-o',
      'ControlMaster=no',
      trimmed,
      'true'
    ]
    let category: SshHostCheckResult['category'] = 'other'
    let stderr = ''
    try {
      const result = await run(sshPath, args, { env, timeoutMs: 12000 })
      stderr = (result.stderr || result.error || '').trim()
      if (result.timedOut) category = 'timeout'
      else if (result.error && /ENOENT|not found/i.test(result.error)) category = 'ssh-missing'
      else if (result.code === 0) category = 'ok'
      else category = classifySshFailure(stderr)
    } catch (err) {
      stderr = err instanceof Error ? err.message : String(err)
      category = /ENOENT/i.test(stderr) ? 'ssh-missing' : 'other'
    }
    const agent = await agentStatus(env, sshPath)
    return { ok: category === 'ok', category, stderr, sshPath, agent }
  }

  return { listHosts, resolveHost, checkHost }
}

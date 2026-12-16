// 笔记里的 ```` ```service ```` 围栏:把一个端口服务 / LaunchAgent / cron 任务
// 变成一张只读的实时卡片。
//
// 安全边界:
//   · 围栏只描述「看谁」,不能携带命令;渲染层只读现有 store 里主进程推送的数据;
//   · 卡片上的动作只有「打开 URL」与「跳到对应模块」,重启 / 停止仍走各模块原有授权流程;
//   · 解析失败返回 null,调用方退回普通代码块 —— 用户至少还能看到自己写了什么。

import type { Agent, CronJob, PortService } from '@shared/models'
import type { ServiceOverride } from '@shared/settings'
import { serviceIdentityKey } from '@shared/service-identity'
import { cardKey, displayName, serviceUrl } from './svc-override'

/** 单行目标上限:围栏是给人手写的,病态输入不应把渲染拖进长循环 */
const TARGET_MAX = 300
const CMD_MAX = 2000

export type ServiceCardSpec =
  | { kind: 'port'; port: number; name: string | null }
  | { kind: 'agent'; target: string; name: string | null }
  | { kind: 'cron'; expr: string; cmd: string | null }

export type ServiceCardState = 'ok' | 'missing' | 'ambiguous'

export type ServiceCardStatus =
  | 'running'
  | 'loaded'
  | 'stopped'
  | 'exited'
  | 'enabled'
  | 'disabled'
  | 'missing'
  | 'ambiguous'

export interface ServiceCardInfo {
  kind: ServiceCardSpec['kind']
  state: ServiceCardState
  status: ServiceCardStatus
  title: string
  /** 命令 / 程序 / crontab 行 */
  command: string
  pid: number | null
  port: number | null
  uptime: string | null
  exitCode: number | null
  /** 模糊匹配时的候选标题,最多 3 个 */
  candidates: string[]
  /** 可直接打开的服务 URL(只有端口服务且有合法地址时) */
  url: string | null
  /** 卡片动作跳去哪;missing / ambiguous 为 null */
  target: { kind: 'service'; cardKey: string } | { kind: 'agent'; id: string } | { kind: 'cron'; id: string } | null
}

export interface ServiceCardContext {
  services: PortService[]
  agents: Agent[]
  crons: CronJob[]
  overrides: Record<string, ServiceOverride>
}

function clipped(value: string, max: number): string {
  return Array.from(value).length <= max ? value : Array.from(value).slice(0, max).join('')
}

function fieldMap(code: string): Map<string, string> | null {
  const allowed = new Set(['port', 'service', 'agent', 'cron', 'name', 'cmd', 'command'])
  const map = new Map<string, string>()
  for (const raw of code.split('\n')) {
    const line = raw.trim()
    if (line === '' || line.startsWith('#')) continue
    const colon = line.indexOf(':')
    if (colon < 0) return null
    const key = line.slice(0, colon).trim().toLowerCase()
    const value = line.slice(colon + 1).trim()
    // 未知键一律拒绝:拼错的 `prot:` / `expr:` 静默忽略比报错更糟
    if (key === '' || value === '' || !allowed.has(key)) return null
    // 同名键取第一条,后面的重复键视为手写错误(避免「看起来生效了其实没有」)
    if (map.has(key)) return null
    map.set(key, value)
  }
  return map
}

/**
 * 正文里是否至少有一个 ```service 围栏。
 *
 * 预览与实时编辑共用:有卡片时笔记页要主动开启主进程的端口扫描,否则卡片只是
 * 打开笔记那一刻的旧快照。按行首围栏匹配,行内 ```service 不算。
 */
export function hasServiceFence(body: string): boolean {
  return /(^|\n)[ \t]{0,3}(`{3,}|~{3,})[ \t]*service[ \t]*$/m.test(body)
}

/**
 * 解析围栏正文。三种目标写法,同一份围栏里只能有一个:
 *
 * ```service
 * port: 8080
 * name: node        # 同端口有多个服务时用来收窄
 * ```
 * ```service
 * agent: com.foo.bar
 * ```
 * ```service
 * cron: 0 9 * * *
 * cmd: /path/to/backup.sh
 * ```
 */
export function parseServiceFence(code: string): ServiceCardSpec | null {
  const fields = fieldMap(code)
  if (fields === null) return null
  const portRaw = fields.get('port') ?? fields.get('service')
  const agent = fields.get('agent')
  const cron = fields.get('cron')
  const name = fields.get('name') ?? null
  const cmd = fields.get('cmd') ?? fields.get('command') ?? null

  const targets = [portRaw !== undefined, agent !== undefined, cron !== undefined].filter(Boolean)
  if (targets.length !== 1) return null

  if (portRaw !== undefined) {
    if (!/^\d{1,5}$/.test(portRaw)) return null
    const port = Number.parseInt(portRaw, 10)
    if (port < 1 || port > 65535) return null
    return { kind: 'port', port, name: name === null ? null : clipped(name, TARGET_MAX) }
  }

  if (agent !== undefined) {
    const target = clipped(agent, TARGET_MAX)
    if (target === '') return null
    return { kind: 'agent', target, name: name === null ? null : clipped(name, TARGET_MAX) }
  }

  // cron:允许 `expr | cmd` 写在一行;也接受两行字段
  const bar = (cron ?? '').indexOf('|')
  const expr = clipped(bar >= 0 ? (cron ?? '').slice(0, bar).trim() : (cron ?? ''), TARGET_MAX)
  const inlineCmd = bar >= 0 ? (cron ?? '').slice(bar + 1).trim() : ''
  const command = clipped(inlineCmd !== '' ? inlineCmd : cmd ?? '', CMD_MAX)
  if (expr === '') return null
  return { kind: 'cron', expr, cmd: command === '' ? null : command }
}

function makeMatcher(...values: string[]): (needle: string) => boolean {
  return (needle: string): boolean => {
    const n = needle.toLowerCase()
    return values.some((value) => value.toLowerCase().includes(n))
  }
}

function candidatesOf(items: string[]): string[] {
  return [...new Set(items)].slice(0, 3)
}

/** 端口服务:先按端口收窄,再用 name 在 name / command / cmd 里匹配。 */
function resolvePort(
  spec: Extract<ServiceCardSpec, { kind: 'port' }>,
  ctx: ServiceCardContext
): ServiceCardInfo {
  const samePort = ctx.services.filter((svc) => svc.port === spec.port)
  const filtered =
    spec.name === null ? samePort : samePort.filter((svc) => makeMatcher(svc.name, svc.command, svc.cmd)(spec.name!))

  // 同一进程监听 IPv4 / IPv6 时会有两条记录;身份键相同就按一张卡处理
  const uniq = new Map<string, PortService>()
  for (const svc of filtered) {
    const key = serviceIdentityKey(svc)
    if (!uniq.has(key)) uniq.set(key, svc)
  }
  const found = [...uniq.values()].sort((a, b) => cardKey(a).localeCompare(cardKey(b)))

  if (found.length === 0) {
    return missing('port', `:${spec.port}`, spec.name)
  }
  if (found.length > 1) {
    return ambiguous(
      'port',
      `:${spec.port}`,
      found.map((svc) => displayName(svc, ctx.overrides[serviceIdentityKey(svc)]))
    )
  }

  const svc = found[0]!
  const override = ctx.overrides[serviceIdentityKey(svc)]
  return {
    kind: 'port',
    state: 'ok',
    status: svc.status === 'running' ? 'running' : 'exited',
    title: displayName(svc, override),
    command: svc.cmd,
    pid: svc.pid ?? null,
    port: svc.port,
    uptime: svc.uptime,
    exitCode: null,
    candidates: [],
    url: serviceUrl(svc, override),
    target: { kind: 'service', cardKey: cardKey(svc) }
  }
}

function resolveAgent(
  spec: Extract<ServiceCardSpec, { kind: 'agent' }>,
  ctx: ServiceCardContext
): ServiceCardInfo {
  const key = spec.target
  const labelOf = (agent: Agent): string => agent.label || agent.fileName || agent.id
  const exactId = ctx.agents.filter((agent) => agent.id === key)
  const exactLabel = ctx.agents.filter((agent) => labelOf(agent) === key)
  const looseLabel = ctx.agents.filter((agent) => makeMatcher(labelOf(agent), agent.program)(key))
  let pool = exactId.length > 0 ? exactId : exactLabel.length > 0 ? exactLabel : looseLabel
  if (spec.name !== null) {
    const needle = spec.name
    const narrowed = pool.filter((agent) => makeMatcher(`${labelOf(agent)} ${agent.program}`)(needle))
    if (narrowed.length > 0) pool = narrowed
  }
  const uniq = new Map(pool.map((agent) => [agent.id, agent]))
  const found = [...uniq.values()]
  if (found.length === 0) return missing('agent', key, spec.name)
  if (found.length > 1) return ambiguous('agent', key, found.map(labelOf))

  const agent = found[0]!
  return {
    kind: 'agent',
    state: 'ok',
    status: agent.status,
    title: labelOf(agent),
    command: agent.program || agent.desc,
    pid: agent.pid,
    port: null,
    uptime: agent.uptime,
    exitCode: agent.exitCode,
    candidates: [],
    url: null,
    target: { kind: 'agent', id: agent.id }
  }
}

function resolveCron(
  spec: Extract<ServiceCardSpec, { kind: 'cron' }>,
  ctx: ServiceCardContext
): ServiceCardInfo {
  let pool = ctx.crons.filter((job) => job.expr === spec.expr)
  if (spec.cmd !== null) {
    const needle = spec.cmd
    const narrowed = pool.filter((job) => makeMatcher(job.cmd, job.desc)(needle))
    if (narrowed.length > 0) pool = narrowed
  }
  if (pool.length === 0) return missing('cron', spec.expr, spec.cmd)
  if (pool.length > 1) return ambiguous('cron', spec.expr, pool.map((job) => job.desc || job.cmd))

  const job = pool[0]!
  return {
    kind: 'cron',
    state: 'ok',
    status: job.enabled ? 'enabled' : 'disabled',
    title: job.desc.trim() !== '' ? job.desc : job.cmd,
    command: `${job.expr} · ${job.cmd}`,
    pid: null,
    port: null,
    uptime: null,
    exitCode: null,
    candidates: [],
    url: null,
    target: { kind: 'cron', id: job.id }
  }
}

function missing(
  kind: ServiceCardSpec['kind'],
  title: string,
  extra: string | null
): ServiceCardInfo {
  return {
    kind,
    state: 'missing',
    status: 'missing',
    title,
    command: extra ?? '',
    pid: null,
    port: kind === 'port' ? Number.parseInt(title.slice(1), 10) || null : null,
    uptime: null,
    exitCode: null,
    candidates: [],
    url: null,
    target: null
  }
}

function ambiguous(
  kind: ServiceCardSpec['kind'],
  title: string,
  candidateTitles: string[]
): ServiceCardInfo {
  return {
    kind,
    state: 'ambiguous',
    status: 'ambiguous',
    title,
    command: '',
    pid: null,
    port: kind === 'port' ? Number.parseInt(title.slice(1), 10) || null : null,
    uptime: null,
    exitCode: null,
    candidates: candidatesOf(candidateTitles),
    url: null,
    target: null
  }
}

/** 解析目标 + 对照当前实时数据。调用方每帧用 store 里的最新数据重算。 */
export function resolveServiceCard(spec: ServiceCardSpec, ctx: ServiceCardContext): ServiceCardInfo {
  if (spec.kind === 'port') return resolvePort(spec, ctx)
  if (spec.kind === 'agent') return resolveAgent(spec, ctx)
  return resolveCron(spec, ctx)
}

// ── 插入菜单用:生成围栏正文 ──

function oneLine(value: string): string {
  return value.replace(/\r?\n/g, ' ').trim()
}

export function portFenceBody(svc: PortService): string {
  const stem = oneLine(svc.command || svc.name)
  return stem === '' ? `port: ${svc.port}` : `port: ${svc.port}\nname: ${clipped(stem, TARGET_MAX)}`
}

export function agentFenceBody(agent: Agent): string {
  return `agent: ${clipped(oneLine(agent.label || agent.fileName || agent.id), TARGET_MAX)}`
}

export function cronFenceBody(job: CronJob): string {
  return `cron: ${clipped(oneLine(job.expr), TARGET_MAX)}\ncmd: ${clipped(oneLine(job.cmd), CMD_MAX)}`
}

// 端口转发(SSH 隧道)运行态服务:调用系统 ssh 执行 -L/-D/-R,管理子进程生命周期
//
// 约定:
// - 规则本身存在设置里(main 持有);本服务只管运行态,从不自动启动任何隧道
// - ssh 参数全部经 spawn 数组传入,不经 shell;不关闭主机密钥校验
// - 子进程自成进程组(detached),停止/退出时整组终止;崩溃残留靠 userData 下的账本 + 命令行标记回收

import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import {
  buildSshArgs,
  forwardRuleErrors,
  isValidForwardRule,
  PORT_FORWARD_MAX,
  type PortForwardRule
} from '../../shared/forwards'
import { classifySshFailure } from '../../shared/ssh-hosts'
import type { ForwardRuntimeState, ForwardsPayload } from '../../shared/ipc'

const SSH_CANDIDATES = [
  '/usr/bin/ssh', // macOS 自带 OpenSSH
  '/opt/homebrew/bin/ssh',
  '/usr/local/bin/ssh'
]

export function resolveSshPath(exists: (p: string) => boolean = existsSync): string {
  for (const p of SSH_CANDIDATES) {
    if (exists(p)) return p
  }
  return 'ssh'
}

const STDERR_MAX = 4096
const LEDGER_FILE = 'port-forwards.json'

interface LedgerEntry {
  pid: number
  ruleId: string
  marker: string
  startedAt: number
}

/** 只依赖实际用到的子集,测试可注入假进程 */
export interface ForwardChild {
  pid?: number
  stderr?: NodeJS.ReadableStream | null
  exitCode?: number | null
  on(event: 'spawn', cb: () => void): unknown
  on(event: 'error', cb: (err: Error) => void): unknown
  on(event: 'exit', cb: (code: number | null, signal: NodeJS.Signals | null) => void): unknown
  kill(signal?: NodeJS.Signals | number): boolean
}

export type ForwardSpawn = (
  file: string,
  args: string[],
  opts: { detached: boolean; stdio: ['ignore', 'ignore', 'pipe']; env: NodeJS.ProcessEnv }
) => ForwardChild

export interface PortForwardServiceDeps {
  userDataDir: string
  getRules: () => PortForwardRule[]
  saveRules: (rules: PortForwardRule[]) => void
  /** 状态/规则变化后的推送(广播 forwardsChanged) */
  onUpdate: () => void
  spawnImpl?: ForwardSpawn
  resolveSsh?: () => string
  killImpl?: (pid: number, signal: NodeJS.Signals) => void
  /** 查询指定 pid 的完整命令行(用于回收残留时核对标记) */
  processCommand?: (pid: number) => string | null
  killGraceMs?: number
  now?: () => number
  generateId?: () => string
  log?: (m: string) => void
}

interface Entry {
  state: ForwardRuntimeState
  child?: ForwardChild
  stderr: string
  stopping: boolean
  settled: boolean
  marker?: string
  /** 启动时 ssh 参数的指纹:设置被外部改动后据此判断要不要停掉旧隧道 */
  argsSignature?: string
  killTimer?: NodeJS.Timeout
  resolveStop?: () => void
  /** 这条规则曾经成功跑起来过;意外退出后据此决定要不要重连 */
  wasRunning: boolean
  reconnectAttempt: number
  reconnectTimer?: NodeJS.Timeout
}

export interface PortForwardService {
  snapshot(): ForwardsPayload
  list(): ForwardsPayload
  add(rule: Omit<PortForwardRule, 'id'>): ForwardsPayload
  update(rule: PortForwardRule): ForwardsPayload
  remove(id: string): ForwardsPayload
  start(id: string): ForwardsPayload
  /** 应用启动后调用:只拉起勾了自动启动、且监听在回环上的规则 */
  startAuto(): ForwardsPayload
  stop(id: string): Promise<ForwardsPayload>
  /** 设置被外部改动(例如重置)后,停掉规则已不存在或已改动的隧道 */
  reconcile(): void
  /** 应用退出:同步终止全部子进程,不等回执 */
  dispose(): void
}

function stoppedState(ruleId: string): ForwardRuntimeState {
  return { ruleId, status: 'stopped', pid: null, startedAt: null, error: null, exitCode: null }
}

function signalGroup(pid: number, signal: NodeJS.Signals, killImpl: (pid: number, sig: NodeJS.Signals) => void): void {
  try {
    killImpl(-pid, signal)
  } catch {
    try {
      killImpl(pid, signal)
    } catch {
      /* 进程已不在:无需处理 */
    }
  }
}

export function createPortForwardService(deps: PortForwardServiceDeps): PortForwardService {
  const spawnImpl: ForwardSpawn = deps.spawnImpl ?? ((file, args, opts) => nodeSpawn(file, args, opts) as unknown as ChildProcess & ForwardChild)
  const killImpl =
    deps.killImpl ??
    ((pid: number, signal: NodeJS.Signals): void => {
      process.kill(pid, signal)
    })
  const processCommand = deps.processCommand ?? defaultProcessCommand
  const killGraceMs = deps.killGraceMs ?? 2000
  const now = deps.now ?? Date.now
  const generateId = deps.generateId ?? randomUUID
  const log = deps.log ?? (() => {})
  const resolveSsh = deps.resolveSsh ?? (() => resolveSshPath())

  const ledgerPath = join(deps.userDataDir, LEDGER_FILE)
  // ControlPath 只是残留识别的命令行标记（ControlMaster=no，不会真的建 socket），
  // 但 ssh 仍校验长度必须 < 104 字节：用 /tmp 下的短哈希，避免 userData 路径过长/带空格。
  const markerBase = process.platform === 'win32' ? tmpdir() : '/tmp'
  const entries = new Map<string, Entry>()
  let disposed = false

  // ── 崩溃残留回收 ──
  // 只处理账本里有记录、且 pid 当前命令行确实带本应用 marker 的 ssh;不匹配就当 PID 已复用,不动它。
  reconcileOrphans()
  writeLedger(new Map())

  function markerFor(ruleId: string): string {
    const digest = createHash('sha256').update(`${deps.userDataDir}\0${ruleId}`).digest('hex').slice(0, 16)
    return join(markerBase, `launcher-pf-${digest}.sock`)
  }

  function readLedger(): LedgerEntry[] {
    try {
      const raw = JSON.parse(readFileSync(ledgerPath, 'utf8')) as unknown
      if (!Array.isArray(raw)) return []
      const out: LedgerEntry[] = []
      for (const item of raw) {
        if (typeof item !== 'object' || item === null) continue
        const r = item as Record<string, unknown>
        if (
          typeof r['pid'] === 'number' &&
          Number.isInteger(r['pid']) &&
          r['pid'] > 0 &&
          typeof r['ruleId'] === 'string' &&
          typeof r['marker'] === 'string'
        ) {
          out.push({
            pid: r['pid'],
            ruleId: r['ruleId'],
            marker: r['marker'],
            startedAt: typeof r['startedAt'] === 'number' ? r['startedAt'] : 0
          })
        }
      }
      return out
    } catch {
      return []
    }
  }

  function writeLedger(entriesMap: Map<string, LedgerEntry>): void {
    try {
      mkdirSync(dirname(ledgerPath), { recursive: true })
      const tmp = `${ledgerPath}.tmp`
      writeFileSync(tmp, JSON.stringify([...entriesMap.values()], null, 2))
      renameSync(tmp, ledgerPath)
    } catch (err) {
      log(`ledger write failed: ${String(err)}`)
    }
  }

  function ledgerAdd(ruleId: string, pid: number, marker: string, startedAt: number): void {
    const map = new Map(readLedger().map((e) => [e.ruleId, e]))
    map.set(ruleId, { pid, ruleId, marker, startedAt })
    writeLedger(map)
  }

  function ledgerRemove(ruleId: string): void {
    const map = new Map(readLedger().map((e) => [e.ruleId, e]))
    if (!map.delete(ruleId)) return
    writeLedger(map)
  }

  function reconcileOrphans(): void {
    for (const entry of readLedger()) {
      try {
        const cmd = processCommand(entry.pid)
        if (!cmd || !cmd.includes('ControlPath=') || !cmd.includes(entry.marker)) continue
        // 确实是我们上次留下的 ssh:终止整组
        signalGroup(entry.pid, 'SIGTERM', killImpl)
        log(`killed orphan ssh pid=${entry.pid} rule=${entry.ruleId}`)
      } catch (err) {
        log(`orphan cleanup failed pid=${entry.pid}: ${String(err)}`)
      }
    }
  }

  function rules(): PortForwardRule[] {
    return deps.getRules()
  }

  function stateFor(id: string): ForwardRuntimeState {
    return entries.get(id)?.state ?? stoppedState(id)
  }

  function snapshot(): ForwardsPayload {
    const rs = rules()
    return { rules: rs, states: rs.map((r) => ({ ...stateFor(r.id) })) }
  }

  function emit(): void {
    if (disposed) return
    try {
      deps.onUpdate()
    } catch (err) {
      log(`onUpdate failed: ${String(err)}`)
    }
  }

  function setState(entry: Entry, patch: Partial<ForwardRuntimeState>): void {
    entry.state = { ...entry.state, ...patch }
    emit()
  }

  function appendStderr(entry: Entry, chunk: string): void {
    const next = entry.stderr + chunk
    entry.stderr = next.length > STDERR_MAX ? next.slice(next.length - STDERR_MAX) : next
  }

  function errorText(entry: Entry, code: number | null, signal: NodeJS.Signals | null): string {
    const text = entry.stderr.trim()
    if (text) return text
    if (signal) return `ssh terminated by signal ${signal}`
    return `ssh exited with code ${code ?? 'unknown'}`
  }

  function ensureEntry(id: string): Entry {
    let entry = entries.get(id)
    if (!entry) {
      entry = {
        state: stoppedState(id),
        stderr: '',
        stopping: false,
        settled: false,
        wasRunning: false,
        reconnectAttempt: 0
      }
      entries.set(id, entry)
    }
    return entry
  }

  function clearReconnect(entry: Entry): void {
    if (entry.reconnectTimer) {
      clearTimeout(entry.reconnectTimer)
      entry.reconnectTimer = undefined
    }
  }

  function cleanupEntry(entry: Entry): void {
    if (entry.killTimer) {
      clearTimeout(entry.killTimer)
      entry.killTimer = undefined
    }
    entry.child = undefined
    entry.marker = undefined
  }

  const RECONNECT_DELAYS = [1000, 2000, 5000]

  function reconnectDelay(attempt: number): number {
    return attempt < RECONNECT_DELAYS.length ? RECONNECT_DELAYS[attempt] : 15_000
  }

  /** 重试也不会成功的失败:认证、主机密钥、找不到 ssh、规则不合法、服务器拒绝转发 */
  function isFatalForwardError(error: string): boolean {
    if (error.startsWith('ERR_INVALID')) return true
    const lower = error.toLowerCase()
    if (lower.includes('enoent') || lower.includes('spawn ssh')) return true
    const category = classifySshFailure(error)
    return (
      category === 'auth' ||
      category === 'hostkey-unknown' ||
      category === 'hostkey-changed' ||
      category === 'ssh-missing' ||
      category === 'remote-forward'
    )
  }

  function shouldReconnect(rule: PortForwardRule | undefined, entry: Entry, error: string): boolean {
    if (!rule?.reconnect || disposed || entry.stopping) return false
    if (isFatalForwardError(error)) return false
    if (entry.wasRunning) return true
    if (error.startsWith('ERR_PORT_IN_USE')) return true
    const category = classifySshFailure(error)
    return category === 'network' || category === 'timeout' || category === 'port-in-use'
  }

  function scheduleReconnect(entry: Entry, error: string, exitCode: number | null): void {
    const id = entry.state.ruleId
    clearReconnect(entry)
    const delay = reconnectDelay(entry.reconnectAttempt)
    entry.reconnectAttempt += 1
    entry.state = {
      ruleId: id,
      status: 'reconnecting',
      pid: null,
      startedAt: entry.state.startedAt,
      error,
      exitCode
    }
    entry.reconnectTimer = setTimeout(() => {
      entry.reconnectTimer = undefined
      if (disposed || entry.stopping || entry.state.status !== 'reconnecting') return
      start(id)
    }, delay)
    entry.reconnectTimer.unref?.()
  }

  function finish(entry: Entry, code: number | null, signal: NodeJS.Signals | null, failure: boolean): void {
    if (entry.settled) return
    entry.settled = true
    const id = entry.state.ruleId
    cleanupEntry(entry)
    ledgerRemove(id)
    if (entry.stopping || !failure) {
      clearReconnect(entry)
      entry.wasRunning = false
      entry.reconnectAttempt = 0
      entry.state = stoppedState(id)
    } else {
      const error = errorText(entry, code, signal)
      const rule = rules().find((r) => r.id === id)
      if (shouldReconnect(rule, entry, error)) {
        scheduleReconnect(entry, error, code)
      } else {
        clearReconnect(entry)
        entry.state = {
          ...entry.state,
          status: 'error',
          pid: null,
          error,
          exitCode: code
        }
      }
    }
    entry.stopping = false
    entry.resolveStop?.()
    entry.resolveStop = undefined
    emit()
  }

  function findConflict(rule: PortForwardRule, runningIds: Set<string>): string | null {
    const rs = rules()
    for (const other of rs) {
      if (other.id === rule.id || !runningIds.has(other.id)) continue
      if (rule.kind !== 'remote' && other.kind !== 'remote') {
        // 本机监听端口:0.0.0.0 与任何地址冲突,同地址之间冲突
        if (
          rule.localPort === other.localPort &&
          (rule.bindAddress === other.bindAddress || rule.bindAddress === '0.0.0.0' || other.bindAddress === '0.0.0.0')
        ) {
          return other.id
        }
      } else if (rule.kind === 'remote' && other.kind === 'remote') {
        // 远端监听端口:同一台服务器上才算冲突
        if (
          rule.sshHost === other.sshHost &&
          rule.remotePort === other.remotePort &&
          (rule.remoteBindAddress === other.remoteBindAddress ||
            rule.remoteBindAddress === '0.0.0.0' ||
            other.remoteBindAddress === '0.0.0.0')
        ) {
          return other.id
        }
      }
    }
    return null
  }

  function runningIds(): Set<string> {
    const set = new Set<string>()
    for (const [id, entry] of entries) {
      if (
        entry.state.status === 'starting' ||
        entry.state.status === 'running' ||
        entry.state.status === 'reconnecting'
      ) {
        set.add(id)
      }
    }
    return set
  }

  function start(id: string): ForwardsPayload {
    const rule = rules().find((r) => r.id === id)
    if (!rule) return snapshot()
    const existing = entries.get(id)
    if (existing && (existing.state.status === 'starting' || existing.state.status === 'running')) return snapshot()

    const entry = ensureEntry(id)
    clearReconnect(entry)
    entry.stderr = ''
    entry.stopping = false
    entry.settled = false
    entry.marker = markerFor(id)
    if (entry.state.status !== 'reconnecting') {
      entry.wasRunning = false
      entry.reconnectAttempt = 0
    }

    const invalid = forwardRuleErrors(rule)
    if (invalid.length > 0) {
      const error = `ERR_INVALID:${invalid.join(',')}`
      if (shouldReconnect(rule, entry, error)) scheduleReconnect(entry, error, null)
      else entry.state = { ...stoppedState(id), status: 'error', error }
      emit()
      return snapshot()
    }
    const conflict = findConflict(rule, runningIds())
    if (conflict) {
      const error = `ERR_PORT_IN_USE:${conflict}`
      if (shouldReconnect(rule, entry, error)) scheduleReconnect(entry, error, null)
      else entry.state = { ...stoppedState(id), status: 'error', error }
      emit()
      return snapshot()
    }

    const args = buildSshArgs(rule, { controlPath: entry.marker })
    entry.argsSignature = args.join('\u0000')
    const sshPath = resolveSsh()
    entry.state = { ruleId: id, status: 'starting', pid: null, startedAt: null, error: null, exitCode: null }

    let child: ForwardChild
    try {
      child = spawnImpl(sshPath, args, {
        detached: true,
        stdio: ['ignore', 'ignore', 'pipe'],
        env: buildEnv(sshPath)
      })
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      if (shouldReconnect(rule, entry, error)) scheduleReconnect(entry, error, null)
      else entry.state = { ...stoppedState(id), status: 'error', error }
      emit()
      return snapshot()
    }
    entry.child = child

    const onSpawn = (): void => {
      if (entry.settled || entry.child !== child) return
      const pid = child.pid ?? null
      if (entry.stopping) return
      entry.wasRunning = true
      entry.reconnectAttempt = 0
      entry.state = {
        ruleId: id,
        status: 'running',
        pid,
        startedAt: now(),
        error: null,
        exitCode: null
      }
      if (pid !== null && entry.marker) ledgerAdd(id, pid, entry.marker, entry.state.startedAt ?? now())
      emit()
    }
    const onError = (err: Error): void => {
      if (entry.child !== child) return
      entry.stderr = `${entry.stderr}${entry.stderr ? '\n' : ''}${err.message}`
      finish(entry, null, null, true)
    }
    const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (entry.child !== child) return
      finish(entry, code, signal, !entry.stopping)
    }
    child.on('spawn', onSpawn)
    child.on('error', onError)
    child.on('exit', onExit)

    if (child.stderr) {
      child.stderr.setEncoding?.('utf8')
      child.stderr.on('data', (chunk: string) => appendStderr(entry, String(chunk)))
    }
    // spawn 返回时 pid 已经可用;先记账,避免 spawn 事件前崩溃留下无法识别的子进程
    if (child.pid && entry.marker) ledgerAdd(id, child.pid, entry.marker, now())
    emit()
    return snapshot()
  }

  function startAuto(): ForwardsPayload {
    for (const rule of rules()) {
      if (!rule.autoStart) continue
      const bind = rule.kind === 'remote' ? rule.remoteBindAddress : rule.bindAddress
      // 0.0.0.0 会暴露到局域网/远端网络,必须由用户手动确认后启动
      if (bind === '0.0.0.0') continue
      start(rule.id)
    }
    return snapshot()
  }

  async function stop(id: string): Promise<ForwardsPayload> {
    const entry = entries.get(id)
    if (!entry) return snapshot()
    if (entry.state.status === 'reconnecting') {
      clearReconnect(entry)
      entry.stopping = false
      entry.wasRunning = false
      entry.reconnectAttempt = 0
      entry.state = stoppedState(id)
      emit()
      return snapshot()
    }
    const child = entry.child
    if (!child || entry.settled) {
      if (entry.state.status !== 'stopped') {
        entry.state = stoppedState(id)
        emit()
      }
      return snapshot()
    }
    if (entry.stopping) {
      await new Promise<void>((resolve) => {
        const prev = entry.resolveStop
        entry.resolveStop = (): void => {
          prev?.()
          resolve()
        }
      })
      return snapshot()
    }
    entry.stopping = true
    const pid = child.pid ?? entry.state.pid
    const done = new Promise<void>((resolve) => {
      entry.resolveStop = resolve
    })
    if (pid) signalGroup(pid, 'SIGTERM', killImpl)
    else {
      try {
        child.kill('SIGTERM')
      } catch {
        /* ignore */
      }
    }
    entry.killTimer = setTimeout(() => {
      if (entry.settled) return
      if (pid) signalGroup(pid, 'SIGKILL', killImpl)
      else {
        try {
          child.kill('SIGKILL')
        } catch {
          /* ignore */
        }
      }
    }, killGraceMs)
    entry.killTimer.unref?.()
    await done
    return snapshot()
  }

  function add(rule: Omit<PortForwardRule, 'id'>): ForwardsPayload {
    const rs = rules()
    if (rs.length >= PORT_FORWARD_MAX) throw new Error(`FORWARD_LIMIT:${PORT_FORWARD_MAX}`)
    const candidate: PortForwardRule = { ...(rule as PortForwardRule), id: generateId() }
    if (!isValidForwardRule(candidate)) throw new Error(`FORWARD_INVALID:${forwardRuleErrors(candidate).join(',')}`)
    deps.saveRules([...rs, { ...candidate, label: candidate.label.trim() }])
    emit()
    return snapshot()
  }

  function update(rule: PortForwardRule): ForwardsPayload {
    const rs = rules()
    const prev = rs.find((r) => r.id === rule.id)
    if (!prev) throw new Error('FORWARD_NOT_FOUND')
    const entry = entries.get(rule.id)
    if (
      entry &&
      (entry.state.status === 'starting' || entry.state.status === 'running' || entry.state.status === 'reconnecting')
    ) {
      throw new Error('FORWARD_RUNNING')
    }
    if (!isValidForwardRule(rule)) throw new Error(`FORWARD_INVALID:${forwardRuleErrors(rule).join(',')}`)
    deps.saveRules(rs.map((r) => (r.id === rule.id ? { ...rule, label: rule.label.trim() } : r)))
    // 失败态在规则被改后清回 stopped(旧错误不再适用)
    if (entry && entry.state.status === 'error') entries.delete(rule.id)
    emit()
    return snapshot()
  }

  function remove(id: string): ForwardsPayload {
    const rs = rules()
    if (!rs.some((r) => r.id === id)) return snapshot()
    const entry = entries.get(id)
    if (
      entry &&
      (entry.state.status === 'starting' || entry.state.status === 'running' || entry.state.status === 'reconnecting')
    ) {
      throw new Error('FORWARD_RUNNING')
    }
    if (entry) clearReconnect(entry)
    deps.saveRules(rs.filter((r) => r.id !== id))
    entries.delete(id)
    emit()
    return snapshot()
  }

  function reconcile(): void {
    const rs = rules()
    const byId = new Map(rs.map((r) => [r.id, r]))
    for (const [id, entry] of entries) {
      const rule = byId.get(id)
      if (!entry.child) {
        if (!rule) {
          clearReconnect(entry)
          entries.delete(id)
        } else if (entry.state.status === 'reconnecting') {
          const signature = buildSshArgs(rule, { controlPath: markerFor(id) }).join('\u0000')
          // 重连等待期间规则被改掉:取消重连,回到已停止,避免按旧参数再拉起来
          if (entry.argsSignature && signature !== entry.argsSignature) {
            clearReconnect(entry)
            entry.wasRunning = false
            entry.reconnectAttempt = 0
            entry.state = stoppedState(id)
            emit()
          }
        }
        continue
      }
      const argsSignature = rule && entry.marker ? buildSshArgs(rule, { controlPath: entry.marker }).join('\u0000') : null
      // 规则被删或内容变了(比如设置被外部修改/重置):停掉旧隧道,免得它脱离界面继续跑
      if (argsSignature === null || argsSignature !== entry.argsSignature) void stop(id)
    }
  }

  function dispose(): void {
    disposed = true
    for (const entry of entries.values()) {
      clearReconnect(entry)
      if (entry.killTimer) clearTimeout(entry.killTimer)
      const child = entry.child
      const pid = child?.pid ?? entry.state.pid
      if (pid) signalGroup(pid, 'SIGTERM', killImpl)
      else if (child) {
        try {
          child.kill('SIGTERM')
        } catch {
          /* ignore */
        }
      }
    }
    try {
      rmSync(ledgerPath, { force: true })
    } catch {
      /* ignore */
    }
  }

  return {
    snapshot,
    list: snapshot,
    add,
    update,
    remove,
    start,
    startAuto,
    stop,
    reconcile,
    dispose
  }
}

export function buildEnv(sshPath: string): NodeJS.ProcessEnv {
  const extra = sshPath.includes('/') ? dirname(sshPath) : ''
  const path = [extra, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', process.env['PATH'] ?? '']
    .filter(Boolean)
    .join(':')
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: path }
  // 清理可能来自第三方工具、会干扰 ssh 的变量?保持原样,只确保 HOME 存在
  return env
}

function defaultProcessCommand(pid: number): string | null {
  try {
    const out = execFileSync('/bin/ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' })
    return out.trim() || null
  } catch {
    return null
  }
}

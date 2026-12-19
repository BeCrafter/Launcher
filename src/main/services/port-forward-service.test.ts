import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createForwardRule, type PortForwardRule } from '../../shared/forwards'
import {
  createPortForwardService,
  resolveSshPath,
  type ForwardChild,
  type PortForwardService
} from './port-forward-service'

class FakeChild extends EventEmitter {
  pid: number
  stderr = new PassThrough()
  exitCode: number | null = null
  constructor(pid: number) {
    super()
    this.pid = pid
  }
  kill(): boolean {
    return true
  }
}

interface Harness {
  dir: string
  rules: PortForwardRule[]
  spawnCalls: { file: string; args: string[] }[]
  children: FakeChild[]
  kills: { pid: number; sig: string }[]
  service: PortForwardService
  updates: number
}

function makeHarness(dir: string, opts: { processCommand?: (pid: number) => string | null; killGraceMs?: number } = {}): Harness {
  const rules: PortForwardRule[] = []
  const spawnCalls: { file: string; args: string[] }[] = []
  const children: FakeChild[] = []
  const kills: { pid: number; sig: string }[] = []
  let nextPid = 5000
  const h: Harness = {
    dir,
    rules,
    spawnCalls,
    children,
    kills,
    updates: 0,
    service: undefined as unknown as PortForwardService
  }
  h.service = createPortForwardService({
    userDataDir: dir,
    getRules: () => h.rules,
    saveRules: (rs) => {
      h.rules = rs
    },
    onUpdate: () => {
      h.updates += 1
    },
    spawnImpl: (file, args) => {
      spawnCalls.push({ file, args })
      const child = new FakeChild(nextPid++)
      children.push(child)
      return child as unknown as ForwardChild
    },
    resolveSsh: () => '/usr/bin/ssh',
    killImpl: (pid, sig) => {
      kills.push({ pid, sig })
    },
    processCommand: opts.processCommand ?? (() => null),
    killGraceMs: opts.killGraceMs
  })
  return h
}

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'launcher-pf-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function addRule(h: Harness, patch: Partial<PortForwardRule>): PortForwardRule {
  const input = createForwardRule(patch.kind ?? 'local')
  const candidate = { ...input, ...patch }
  const errors = ((): boolean => {
    try {
      h.service.add(candidate)
      return true
    } catch {
      return false
    }
  })()
  expect(errors).toBe(true)
  return h.rules[h.rules.length - 1]
}

describe('端口转发服务', () => {
  it('resolveSshPath 优先系统 ssh,最后回退 PATH', () => {
    expect(resolveSshPath((p) => p === '/opt/homebrew/bin/ssh')).toBe('/opt/homebrew/bin/ssh')
    expect(resolveSshPath((p) => p === '/usr/bin/ssh')).toBe('/usr/bin/ssh')
    expect(resolveSshPath(() => false)).toBe('ssh')
  })

  it('构造时不自动启动任何 ssh', () => {
    const h = makeHarness(dir)
    addRule(h, { id: 'r1', sshHost: 'host' })
    expect(h.spawnCalls).toHaveLength(0)
    expect(h.service.snapshot().states[0].status).toBe('stopped')
  })

  it('启动→running;记录账本;启动参数带 -L 与标记', () => {
    const h = makeHarness(dir)
    const r = addRule(h, { sshHost: 'prod-db', localPort: 15432, remotePort: 5432 })
    h.service.start(r.id)
    expect(h.spawnCalls).toHaveLength(1)
    expect(h.spawnCalls[0].file).toBe('/usr/bin/ssh')
    const args = h.spawnCalls[0].args
    expect(args).toContain('-L')
    expect(args).toContain('127.0.0.1:15432:127.0.0.1:5432')
    const controlPath = args.find((a) => a.startsWith('ControlPath='))?.slice('ControlPath='.length) ?? ''
    expect(controlPath.startsWith('/tmp/launcher-pf-')).toBe(true)
    expect(controlPath.length).toBeLessThan(104)
    expect(controlPath).not.toContain(' ')

    const child = h.children[0]
    child.emit('spawn')
    expect(h.service.snapshot().states[0]).toMatchObject({ status: 'running', pid: child.pid })
    const ledger = JSON.parse(readFileSync(join(dir, 'port-forwards.json'), 'utf8')) as { pid: number }[]
    expect(ledger.some((e) => e.pid === child.pid)).toBe(true)
  })

  it('ssh 异常退出 → error 并带 stderr;主动停止 → stopped', async () => {
    const h = makeHarness(dir)
    const r = addRule(h, { sshHost: 'host' })
    h.service.start(r.id)
    const child = h.children[0]
    child.emit('spawn')
    child.stderr.write('bind [127.0.0.1]:15432: Address already in use\n')
    await new Promise((res) => setImmediate(res))
    child.emit('exit', 255, null)
    const st = h.service.snapshot().states[0]
    expect(st.status).toBe('error')
    expect(st.error).toContain('Address already in use')
    expect(st.exitCode).toBe(255)

    // 再次启动,然后主动停止
    h.service.start(r.id)
    const second = h.children[1]
    second.emit('spawn')
    const p = h.service.stop(r.id)
    expect(h.kills.some((k) => k.pid === -second.pid && k.sig === 'SIGTERM')).toBe(true)
    second.emit('exit', 0, 'SIGTERM')
    await p
    expect(h.service.snapshot().states[0].status).toBe('stopped')
  })

  it('停止时 SIGTERM 超时后升级到 SIGKILL', async () => {
    const h = makeHarness(dir, { killGraceMs: 15 })
    const r = addRule(h, { sshHost: 'host' })
    h.service.start(r.id)
    const child = h.children[0]
    child.emit('spawn')
    const p = h.service.stop(r.id)
    await new Promise((res) => setTimeout(res, 40))
    expect(h.kills.some((k) => k.pid === -child.pid && k.sig === 'SIGKILL')).toBe(true)
    child.emit('exit', null, 'SIGKILL')
    await p
  })

  it('同一本机端口已被运行中的规则占用时拒绝启动', () => {
    const h = makeHarness(dir)
    const a = addRule(h, { sshHost: 'a', localPort: 15432 })
    const b = addRule(h, { sshHost: 'b', localPort: 15432 })
    h.service.start(a.id)
    h.children[0].emit('spawn')
    h.service.start(b.id)
    const st = h.service.snapshot().states.find((s) => s.ruleId === b.id)
    expect(st?.status).toBe('error')
    expect(st?.error).toContain('ERR_PORT_IN_USE')
    expect(h.spawnCalls).toHaveLength(1)
  })

  it('非法规则不 spawn;运行中禁止修改/删除', () => {
    const h = makeHarness(dir)
    const r = addRule(h, { sshHost: 'host' })
    // 直接改内部规则制造非法状态(绕过 add 校验)
    h.rules = [{ ...r, localPort: 0 }]
    h.service.start(r.id)
    expect(h.spawnCalls).toHaveLength(0)
    expect(h.service.snapshot().states[0].error).toContain('ERR_INVALID')

    h.rules = [r]
    h.service.start(r.id)
    h.children[0].emit('spawn')
    expect(() => h.service.update({ ...r, label: 'x' })).toThrow('FORWARD_RUNNING')
    expect(() => h.service.remove(r.id)).toThrow('FORWARD_RUNNING')
  })

  it('退出时 dispose 终止全部进程组并清账本', () => {
    const h = makeHarness(dir)
    const r = addRule(h, { sshHost: 'host' })
    h.service.start(r.id)
    const child = h.children[0]
    child.emit('spawn')
    h.service.dispose()
    expect(h.kills.some((k) => k.pid === -child.pid && k.sig === 'SIGTERM')).toBe(true)
    expect(existsSync(join(dir, 'port-forwards.json'))).toBe(false)
  })

  it('启动时按 marker 回收上次残留,不误杀 PID 被复用的进程', () => {
    mkdirSync(join(dir, 'port-forwards'), { recursive: true })
    const markerOk = join(dir, 'port-forwards', 'old.sock')
    const markerGone = join(dir, 'port-forwards', 'other.sock')
    writeFileSync(
      join(dir, 'port-forwards.json'),
      JSON.stringify([
        { pid: 111, ruleId: 'old', marker: markerOk, startedAt: 1 },
        { pid: 222, ruleId: 'other', marker: markerGone, startedAt: 1 }
      ])
    )
    const calls: { pid: number; sig: string }[] = []
    createPortForwardService({
      userDataDir: dir,
      getRules: () => [],
      saveRules: () => {},
      onUpdate: () => {},
      killImpl: (pid, sig) => calls.push({ pid, sig }),
      processCommand: (pid) => {
        if (pid === 111) return `ssh -N -o ControlPath=${markerOk} host`
        if (pid === 222) return '/usr/bin/node something-else'
        return null
      }
    })
    expect(calls).toEqual([{ pid: -111, sig: 'SIGTERM' }])
    // 账本被清空,避免下次重复处理
    expect(JSON.parse(readFileSync(join(dir, 'port-forwards.json'), 'utf8'))).toEqual([])
  })

  it('startAuto 只启动勾选且监听回环的规则', () => {
    const h = makeHarness(dir)
    addRule(h, { sshHost: 'plain', localPort: 15432 })
    const auto = addRule(h, { sshHost: 'auto', localPort: 15433, autoStart: true })
    addRule(h, { sshHost: 'lan', localPort: 15434, autoStart: true, bindAddress: '0.0.0.0' })
    h.service.startAuto()
    expect(h.spawnCalls).toHaveLength(1)
    expect(h.spawnCalls[0].args.at(-1)).toBe('auto')
    expect(h.service.snapshot().states.find((s) => s.ruleId === auto.id)?.status).toBe('starting')
  })

  it('勾选恢复后意外退出会重连,手动停止后不再拉起', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    try {
      const h = makeHarness(dir)
      const r = addRule(h, { sshHost: 'host', reconnect: true })
      h.service.start(r.id)
      h.children[0].emit('spawn')
      h.children[0].stderr.write('Connection timed out\n')
      await new Promise((res) => setImmediate(res))
      h.children[0].emit('exit', 255, null)
      expect(h.service.snapshot().states[0].status).toBe('reconnecting')

      await vi.advanceTimersByTimeAsync(1000)
      expect(h.spawnCalls).toHaveLength(2)
      h.children[1].emit('spawn')
      expect(h.service.snapshot().states[0].status).toBe('running')

      const stopping = h.service.stop(r.id)
      h.children[1].emit('exit', 0, 'SIGTERM')
      await stopping
      expect(h.service.snapshot().states[0].status).toBe('stopped')
      await vi.advanceTimersByTimeAsync(20_000)
      expect(h.spawnCalls).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('认证失败不重连', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    try {
      const h = makeHarness(dir)
      const r = addRule(h, { sshHost: 'host', reconnect: true })
      h.service.start(r.id)
      h.children[0].emit('spawn')
      h.children[0].stderr.write('Permission denied (publickey).\n')
      await new Promise((res) => setImmediate(res))
      h.children[0].emit('exit', 255, null)
      expect(h.service.snapshot().states[0].status).toBe('error')
      await vi.advanceTimersByTimeAsync(20_000)
      expect(h.spawnCalls).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })
})

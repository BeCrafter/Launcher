import { describe, expect, it } from 'vitest'
import type { Agent, CronJob, PortService } from '@shared/models'
import {
  agentFenceBody,
  cronFenceBody,
  hasServiceFence,
  parseServiceFence,
  portFenceBody,
  resolveServiceCard,
  type ServiceCardContext
} from './service-card'

function svc(patch: Partial<PortService> = {}): PortService {
  return {
    id: '1234:8080',
    port: 8080,
    pid: 1234,
    name: 'node',
    command: 'node',
    user: 'tester',
    cmd: 'node server.js',
    status: 'running',
    addr: '*',
    proto: 'TCP',
    uptime: '2h',
    ...patch
  }
}

function agent(patch: Partial<Agent> & { id: string }): Agent {
  return {
    label: '',
    desc: '',
    status: 'stopped',
    pid: null,
    uptime: null,
    scope: 'user',
    tags: [],
    program: '',
    exitCode: null,
    restarts: 0,
    ...patch
  }
}

function cron(patch: Partial<CronJob> & { id: string }): CronJob {
  return { user: '', expr: '0 2 * * *', cmd: 'backup.sh', desc: '', enabled: true, ...patch }
}

function ctx(patch: Partial<ServiceCardContext> = {}): ServiceCardContext {
  return { services: [], agents: [], crons: [], overrides: {}, ...patch }
}

describe('parseServiceFence', () => {
  it('端口与可选 name', () => {
    expect(parseServiceFence('port: 8080')).toEqual({ kind: 'port', port: 8080, name: null })
    expect(parseServiceFence('# 注释\nport: 8080\nname: node')).toEqual({
      kind: 'port',
      port: 8080,
      name: 'node'
    })
  })

  it('agent / cron,以及 cron 的单行 cmd', () => {
    expect(parseServiceFence('agent: com.foo.bar')).toEqual({
      kind: 'agent',
      target: 'com.foo.bar',
      name: null
    })
    expect(parseServiceFence('cron: 0 2 * * *\ncmd: /bin/backup.sh')).toEqual({
      kind: 'cron',
      expr: '0 2 * * *',
      cmd: '/bin/backup.sh'
    })
    expect(parseServiceFence('cron: 0 2 * * * | /bin/backup.sh | tee log')).toEqual({
      kind: 'cron',
      expr: '0 2 * * *',
      cmd: '/bin/backup.sh | tee log'
    })
  })

  it('拒绝空围栏、多个目标、非法端口、重复键与无冒号的行', () => {
    expect(parseServiceFence('')).toBeNull()
    expect(parseServiceFence('port: 8080\nagent: foo')).toBeNull()
    expect(parseServiceFence('port: 0')).toBeNull()
    expect(parseServiceFence('port: 70000')).toBeNull()
    expect(parseServiceFence('port: abc')).toBeNull()
    expect(parseServiceFence('port: 8080\nport: 9090')).toBeNull()
    expect(parseServiceFence('just a line')).toBeNull()
    expect(parseServiceFence('cron: 0 2 * * *\nexpr: 0 3 * * *')).toBeNull()
  })
})

describe('resolveServiceCard', () => {
  it('端口:精确命中并给出展示名 / PID / URL / 跳转键', () => {
    const info = resolveServiceCard(
      { kind: 'port', port: 8080, name: null },
      ctx({ services: [svc()] })
    )
    expect(info.state).toBe('ok')
    expect(info.status).toBe('running')
    expect(info.title).toBe('node')
    expect(info.pid).toBe(1234)
    expect(info.port).toBe(8080)
    expect(info.url).toBe('http://127.0.0.1:8080')
    expect(info.target).toEqual({ kind: 'service', cardKey: '8080:node:*' })
  })

  it('端口:别名只影响展示名,匹配仍用真实字段', () => {
    const info = resolveServiceCard(
      { kind: 'port', port: 8080, name: null },
      ctx({
        services: [svc()],
        overrides: { '8080:node': { alias: '本地 API' } }
      })
    )
    expect(info.title).toBe('本地 API')
    expect(info.target).toEqual({ kind: 'service', cardKey: '8080:node:*' })
  })

  it('端口:IPv4 / IPv6 双记录按一张卡;不同程序同端口判模糊', () => {
    const both = resolveServiceCard(
      { kind: 'port', port: 8080, name: null },
      ctx({
        services: [
          svc({ addr: '127.0.0.1', id: '1:8080' }),
          svc({ addr: '::1', id: '2:8080' })
        ]
      })
    )
    expect(both.state).toBe('ok')
    expect(both.port).toBe(8080)

    const ambiguous = resolveServiceCard(
      { kind: 'port', port: 8080, name: null },
      ctx({
        services: [
          svc({ name: 'node', command: 'node', id: '1:8080' }),
          svc({ name: 'python', command: 'python3', cmd: 'python3 app.py', id: '2:8080' })
        ]
      })
    )
    expect(ambiguous.state).toBe('ambiguous')
    expect(ambiguous.target).toBeNull()
    expect(ambiguous.candidates.sort()).toEqual(['node', 'python'])
  })

  it('端口:name 收窄;找不到时是 missing 而不是随便挑一个', () => {
    const narrowed = resolveServiceCard(
      { kind: 'port', port: 8080, name: 'python' },
      ctx({
        services: [
          svc({ name: 'node', command: 'node', id: '1:8080' }),
          svc({ name: 'python', command: 'python3', cmd: 'python3 app.py', id: '2:8080' })
        ]
      })
    )
    expect(narrowed.state).toBe('ok')
    expect(narrowed.title).toBe('python')

    const missing = resolveServiceCard(
      { kind: 'port', port: 9999, name: null },
      ctx({ services: [svc()] })
    )
    expect(missing.state).toBe('missing')
    expect(missing.status).toBe('missing')
    expect(missing.port).toBe(9999)
    expect(missing.target).toBeNull()
  })

  it('LaunchAgent:label 命中,带状态 / PID / 退出码 / 跳转', () => {
    const a = agent({
      id: 'user:com.foo.bar',
      label: 'com.foo.bar',
      status: 'loaded',
      pid: 4821,
      uptime: '3h',
      exitCode: 1,
      program: '/usr/local/bin/foo'
    })
    const info = resolveServiceCard({ kind: 'agent', target: 'com.foo.bar', name: null }, ctx({ agents: [a] }))
    expect(info.state).toBe('ok')
    expect(info.status).toBe('loaded')
    expect(info.title).toBe('com.foo.bar')
    expect(info.pid).toBe(4821)
    expect(info.exitCode).toBe(1)
    expect(info.command).toBe('/usr/local/bin/foo')
    expect(info.target).toEqual({ kind: 'agent', id: 'user:com.foo.bar' })
  })

  it('LaunchAgent:id 精确优先于模糊重名', () => {
    const notes = [
      agent({ id: 'user:a.sync', label: 'a sync' }),
      agent({ id: 'system:a.sync', label: 'a sync' })
    ]
    const info = resolveServiceCard(
      { kind: 'agent', target: 'system:a.sync', name: null },
      ctx({ agents: notes })
    )
    expect(info.state).toBe('ok')
    expect(info.target).toEqual({ kind: 'agent', id: 'system:a.sync' })
  })

  it('cron:expr + cmd 收窄;启用状态来自 enabled', () => {
    const jobs = [
      cron({ id: 'a', expr: '0 2 * * *', cmd: 'backup.sh', desc: '备份' }),
      cron({ id: 'b', expr: '0 2 * * *', cmd: 'cleanup.sh', desc: '清理', enabled: false })
    ]
    const info = resolveServiceCard(
      { kind: 'cron', expr: '0 2 * * *', cmd: 'cleanup' },
      ctx({ crons: jobs })
    )
    expect(info.state).toBe('ok')
    expect(info.status).toBe('disabled')
    expect(info.title).toBe('清理')
    expect(info.command).toBe('0 2 * * * · cleanup.sh')
    expect(info.target).toEqual({ kind: 'cron', id: 'b' })
  })

  it('cron:同表达式多条且没给 cmd 时判模糊', () => {
    const info = resolveServiceCard(
      { kind: 'cron', expr: '0 2 * * *', cmd: null },
      ctx({ crons: [cron({ id: 'a' }), cron({ id: 'b', cmd: 'other.sh' })] })
    )
    expect(info.state).toBe('ambiguous')
    expect(info.candidates).toContain('backup.sh')
  })
})

describe('插入菜单的围栏正文', () => {
  it('三种目标都生成可被 parseServiceFence 读回的正文', () => {
    const portBody = portFenceBody(svc())
    expect(parseServiceFence(portBody)).toEqual({ kind: 'port', port: 8080, name: 'node' })
    const agentBody = agentFenceBody(agent({ id: 'u:com.foo', label: 'com.foo' }))
    expect(parseServiceFence(agentBody)).toEqual({ kind: 'agent', target: 'com.foo', name: null })
    const cronBody = cronFenceBody(cron({ id: 'a', expr: '0 2 * * *', cmd: 'backup.sh' }))
    expect(parseServiceFence(cronBody)).toEqual({
      kind: 'cron',
      expr: '0 2 * * *',
      cmd: 'backup.sh'
    })
  })

  it('换行压成空格,不把围栏撑破', () => {
    expect(parseServiceFence(portFenceBody(svc({ command: 'no\nde' })))).toEqual({
      kind: 'port',
      port: 8080,
      name: 'no de'
    })
  })
})

describe('hasServiceFence', () => {
  it('只认行首的 service 围栏', () => {
    expect(hasServiceFence('前言\n```service\nport: 3000\n```\n')).toBe(true)
    expect(hasServiceFence('~~~service\nport: 3000\n~~~')).toBe(true)
    expect(hasServiceFence('```service port: 3000')).toBe(false)
    expect(hasServiceFence('正文里的 ```service 不算')).toBe(false)
    expect(hasServiceFence('```servicer\nport: 3000\n```')).toBe(false)
  })
})

import { describe, expect, it } from 'vitest'
import {
  buildForwardSpec,
  forwardUsageScenarios,
  buildSshArgs,
  createForwardRule,
  forwardRuleErrors,
  normalizeForwardRule,
  normalizePortForwards,
  PORT_FORWARD_MAX,
  type PortForwardRule
} from './forwards'

function rule(patch: Partial<PortForwardRule> = {}): PortForwardRule {
  return { ...createForwardRule('local', { id: 'r1', sshHost: 'prod-db' }), ...patch }
}

describe('端口转发规则校验与 ssh 参数', () => {
  it('默认只监听回环:新规则 bind 都是 127.0.0.1', () => {
    for (const kind of ['local', 'socks', 'remote'] as const) {
      const r = createForwardRule(kind, { id: 'x', sshHost: 'host' })
      expect(r.bindAddress).toBe('127.0.0.1')
      expect(r.remoteBindAddress).toBe('127.0.0.1')
    }
  })

  it('local 拼出 -L 与 bind:local:remote:remote', () => {
    const r = rule({ localPort: 15432, remoteHost: '127.0.0.1', remotePort: 5432 })
    expect(buildForwardSpec(r)).toBe('127.0.0.1:15432:127.0.0.1:5432')
    const args = buildSshArgs(r, { controlPath: '/tmp/pf/r1.sock' })
    expect(args).toContain('-L')
    expect(args[args.indexOf('-L') + 1]).toBe('127.0.0.1:15432:127.0.0.1:5432')
    expect(args[args.length - 1]).toBe('prod-db')
  })

  it('socks 拼出 -D,remote 拼出 -R', () => {
    const socks = rule({ kind: 'socks', localPort: 1080, bindAddress: '127.0.0.1', remotePort: 0 })
    expect(buildForwardSpec(socks)).toBe('127.0.0.1:1080')
    expect(buildSshArgs(socks, { controlPath: '/tmp/r.sock' })).toContain('-D')

    const remote = rule({ kind: 'remote', localPort: 3000, remoteHost: '127.0.0.1', remotePort: 8080 })
    expect(buildForwardSpec(remote)).toBe('127.0.0.1:8080:127.0.0.1:3000')
    expect(buildSshArgs(remote, { controlPath: '/tmp/r.sock' })).toContain('-R')
  })

  it('ControlPath 含空格时按 ssh 配置语法加引号', () => {
    const args = buildSshArgs(rule(), { controlPath: '/Users/a b/Library/Application Support/r.sock' })
    expect(args).toContain('ControlPath="/Users/a b/Library/Application Support/r.sock"')
  })

  it('不关闭主机密钥校验,并带 ExitOnForwardFailure / BatchMode / 独立 ControlPath', () => {
    const args = buildSshArgs(rule(), { controlPath: '/tmp/pf/r1.sock' })
    expect(args.join(' ')).not.toContain('StrictHostKeyChecking=no')
    expect(args).not.toContain('StrictHostKeyChecking=no')
    expect(args).toContain('BatchMode=yes')
    expect(args).toContain('ExitOnForwardFailure=yes')
    expect(args).toContain('ControlMaster=no')
    expect(args).toContain('ControlPath=/tmp/pf/r1.sock')
    expect(args[0]).toBe('-N')
  })

  it('拒绝以 - 开头的 host、非法端口、白名单外的 bind', () => {
    expect(forwardRuleErrors(rule({ sshHost: '-oProxyCommand=evil' }))).toContain('sshHost')
    const evil = rule()
    evil.sshHost = ' -oProxyCommand=sh'
    expect(forwardRuleErrors(evil)).toContain('sshHost')
    expect(forwardRuleErrors(rule({ localPort: 0 }))).toContain('localPort')
    expect(forwardRuleErrors(rule({ localPort: 70000 }))).toContain('localPort')
    const badBind = rule()
    badBind.bindAddress = '192.168.1.5' as never
    expect(forwardRuleErrors(badBind)).toContain('bindAddress')
    expect(forwardRuleErrors(rule({ sshHost: 'a b' }))).toContain('sshHost')
  })

  it('socks 不要求远端端口;remote 使用远端监听端口', () => {
    const socks = rule({ kind: 'socks', remotePort: 0 })
    expect(forwardRuleErrors(socks)).not.toContain('remotePort')
    const remote = rule({ kind: 'remote', remotePort: 0 })
    expect(forwardRuleErrors(remote)).toContain('remotePort')
  })

  it('normalize 丢弃损坏条目、去重 id、截断上限', () => {
    const good = rule({ id: 'ok' })
    expect(normalizeForwardRule({ ...good, kind: 'nope' })).toBeNull()
    expect(normalizeForwardRule({ ...good, localPort: -1 })).toBeNull()
    const list = normalizePortForwards([good, { ...good }, { ...good, id: 'bad', localPort: 0 }])
    expect(list).toHaveLength(1)
    const many = Array.from({ length: PORT_FORWARD_MAX + 10 }, (_, i) => ({ ...good, id: `r${i}` }))
    expect(normalizePortForwards(many)).toHaveLength(PORT_FORWARD_MAX)
    expect(normalizePortForwards('nope')).toEqual([])
  })

  it('旧规则缺开关时默认关闭;显式 true 保留', () => {
    const legacy = normalizeForwardRule({
      id: 'old',
      label: '',
      kind: 'local',
      sshHost: 'prod-db',
      localPort: 15432,
      bindAddress: '127.0.0.1',
      remoteHost: '127.0.0.1',
      remotePort: 5432,
      remoteBindAddress: '127.0.0.1'
    })
    expect(legacy?.autoStart).toBe(false)
    expect(legacy?.reconnect).toBe(false)
    const kept = normalizeForwardRule({ ...legacy, autoStart: true, reconnect: true })
    expect(kept?.autoStart).toBe(true)
    expect(kept?.reconnect).toBe(true)
    expect(createForwardRule('socks').autoStart).toBe(false)
    expect(createForwardRule('socks').reconnect).toBe(false)
  })
})


describe('运行中规则的使用指南', () => {
  it('local 覆盖通用客户端 / HTTP / 常见数据库与缓存', () => {
    const scenes = forwardUsageScenarios(rule({ kind: 'local', localPort: 15432 }))
    const text = scenes.flatMap((s) => s.commands).join('\n')
    expect(scenes.map((s) => s.id)).toEqual([
      'local.client',
      'local.http',
      'local.postgres',
      'local.mysql',
      'local.redis'
    ])
    expect(text).toContain('127.0.0.1:15432')
    expect(text).toContain('curl http://127.0.0.1:15432/')
    expect(text).toContain('psql -h 127.0.0.1 -p 15432')
    expect(text).toContain('mysql -h 127.0.0.1 -P 15432')
    expect(text).toContain('redis-cli -h 127.0.0.1 -p 15432')
  })

  it('socks 覆盖 curl / 代理地址 / 环境变量 / 出口测试 / ProxyCommand', () => {
    const scenes = forwardUsageScenarios(rule({ kind: 'socks', localPort: 1080, remotePort: 0 }))
    const text = scenes.flatMap((s) => s.commands).join('\n')
    expect(text).toContain('curl --socks5-hostname 127.0.0.1:1080 https://example.com')
    expect(text).toContain('ALL_PROXY=socks5h://127.0.0.1:1080')
    expect(text).toContain('https://ifconfig.me')
    expect(text).toContain("ProxyCommand='nc -X 5 -x 127.0.0.1:1080 %h %p'")
  })

  it('remote 覆盖服务器侧、经 SSH 与本机目标地址', () => {
    const scenes = forwardUsageScenarios(
      rule({ kind: 'remote', sshHost: 'new-relay', localPort: 3000, remotePort: 8080 })
    )
    const text = scenes.flatMap((s) => s.commands).join('\n')
    expect(scenes.map((s) => s.id)).toEqual(['remote.server', 'remote.viaSsh', 'remote.client', 'remote.lan'])
    expect(text).toContain('curl http://127.0.0.1:8080/')
    expect(text).toContain("ssh new-relay 'curl http://127.0.0.1:8080/'")
    expect(text).toContain('http://<server-ip>:8080')
  })
})

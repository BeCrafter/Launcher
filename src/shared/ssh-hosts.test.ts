import { describe, expect, it } from 'vitest'
import { classifySshFailure, parseSshConfig, parseSshConfigHosts, parseSshGOutput } from './ssh-hosts'

describe('SSH 配置解析', () => {
  it('提取 Host 别名，忽略通配/否定模式与注释', () => {
    const text = `
Host prod-db web-db
  HostName 10.0.0.1
Host *.example.com
Host !bad good
Host=relay
# Host commented
`
    expect(parseSshConfigHosts(text)).toEqual(['prod-db', 'web-db', 'good', 'relay'])
  })

  it('收集 Include 参数（支持带引号与多个）', () => {
    const parsed = parseSshConfig(`Include ~/.ssh/config.d/* "my configs/inc"\nHost a\n`)
    expect(parsed.includes).toEqual(['~/.ssh/config.d/*', 'my configs/inc'])
    expect(parsed.hosts).toEqual(['a'])
  })
})

describe('ssh -G 输出解析', () => {
  it('读取地址、用户、端口、跳板、ProxyCommand 与多个私钥', () => {
    const out = `hostname 10.0.0.5
user deploy
port 2222
proxyjump bastion
proxycommand none
identityfile ~/.ssh/id_one
identityfile ~/.ssh/id_two
`
    expect(parseSshGOutput(out)).toEqual({
      hostname: '10.0.0.5',
      user: 'deploy',
      port: 2222,
      proxyJump: 'bastion',
      hasProxyCommand: false,
      identityFiles: ['~/.ssh/id_one', '~/.ssh/id_two']
    })
  })

  it('none 值与缺省端口', () => {
    const parsed = parseSshGOutput('hostname h\nuser u\nproxyjump none\nproxycommand nc %h %p\n')
    expect(parsed.port).toBe(22)
    expect(parsed.proxyJump).toBeNull()
    expect(parsed.hasProxyCommand).toBe(true)
  })
})

describe('ssh 失败分类', () => {
  it('主机密钥未知/变更、认证、网络、其他', () => {
    expect(classifySshFailure('The authenticity of host x can\'t be established.')).toBe('hostkey-unknown')
    expect(classifySshFailure('Host key verification failed.')).toBe('hostkey-unknown')
    expect(classifySshFailure('WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!')).toBe('hostkey-changed')
    expect(classifySshFailure('Permission denied (publickey).')).toBe('auth')
    expect(classifySshFailure('Connection timed out')).toBe('network')
    expect(classifySshFailure('bind [127.0.0.1]:15432: Address already in use')).toBe('port-in-use')
    expect(classifySshFailure('remote port forwarding failed for listen port 8080')).toBe('remote-forward')
    expect(classifySshFailure('boom')).toBe('other')
  })
})

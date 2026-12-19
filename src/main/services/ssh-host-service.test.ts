import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSshHostService } from './ssh-host-service'
import type { ShellRunResult } from './shell-runner'

function result(patch: Partial<ShellRunResult> = {}): ShellRunResult {
  return { code: 0, signal: null, stdout: '', stderr: '', timedOut: false, error: null, ...patch }
}

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'launcher-ssh-hosts-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('SSH 主机服务', () => {
  it('读取主配置与相对 Include（含 glob），去重', () => {
    const sshDir = join(dir, '.ssh')
    mkdirSync(join(sshDir, 'config.d'), { recursive: true })
    writeFileSync(join(sshDir, 'config'), 'Include config.d/*\nHost main aliases\nHost main\n')
    writeFileSync(join(sshDir, 'config.d', 'a'), 'Host included relay\nHost main\n')
    const service = createSshHostService({ homeDir: dir })
    expect(service.listHosts()).toEqual(['main', 'aliases', 'included', 'relay'])
  })

  it('resolveHost 用 ssh -G 解析，显式配置路径带 -F', async () => {
    const calls: { file: string; args: string[] }[] = []
    const run = vi.fn(async (file: string, args: string[]) => {
      calls.push({ file, args })
      return result({
        stdout: 'hostname 10.1.1.2\nuser deploy\nport 2200\nproxyjump none\nproxycommand none\n'
      })
    })
    const service = createSshHostService({
      homeDir: dir,
      sshConfigPath: join(dir, '.ssh', 'config'),
      resolveSsh: () => '/usr/bin/ssh',
      run
    })
    const info = await service.resolveHost('my-host')
    expect(info).toMatchObject({ hostname: '10.1.1.2', user: 'deploy', port: 2200 })
    expect(calls[0].file).toBe('/usr/bin/ssh')
    expect(calls[0].args).toEqual(['-F', join(dir, '.ssh', 'config'), '-G', 'my-host'])
    expect(await service.resolveHost('-bad')).toBeNull()
  })

  it('checkHost 成功附带 agent 密钥数；认证失败给出分类与 0 密钥', async () => {
    const run = vi.fn(async (_file: string, args: string[]) => {
      if (args.includes('-G')) return result()
      if (args[0] === '-l') return result({ stdout: '256 SHA256:abc key (ED25519)\n256 SHA256:def key2 (ED25519)\n' })
      return result()
    })
    const service = createSshHostService({ homeDir: dir, resolveSsh: () => '/usr/bin/ssh', run })
    const ok = await service.checkHost('my-host')
    expect(ok.ok).toBe(true)
    expect(ok.category).toBe('ok')
    expect(ok.agent).toEqual({ available: true, keys: 2 })

    const authRun = vi.fn(async (_file: string, args: string[]) => {
      if (args[0] === '-l') return result({ code: 1, stderr: 'The agent has no identities.' })
      return result({ code: 255, stderr: 'Permission denied (publickey).' })
    })
    const authService = createSshHostService({ homeDir: dir, resolveSsh: () => '/usr/bin/ssh', run: authRun })
    const auth = await authService.checkHost('my-host')
    expect(auth.ok).toBe(false)
    expect(auth.category).toBe('auth')
    expect(auth.agent).toEqual({ available: true, keys: 0 })
  })

  it('超时 / 找不到 ssh / 非交互参数', async () => {
    const seen: string[][] = []
    const timeoutService = createSshHostService({
      homeDir: dir,
      resolveSsh: () => '/usr/bin/ssh',
      run: async (_f, args) => {
        seen.push(args)
        if (args[0] === '-l') return result({ code: 2 })
        return result({ code: null, timedOut: true })
      }
    })
    const timedOut = await timeoutService.checkHost('my-host')
    expect(timedOut.category).toBe('timeout')
    expect(timedOut.agent).toEqual({ available: false, keys: null })
    expect(seen[0]).toContain('BatchMode=yes')
    expect(seen[0]).toContain('ConnectTimeout=8')

    const missingService = createSshHostService({
      homeDir: dir,
      resolveSsh: () => '/nope/ssh',
      run: async () => result({ code: null, error: 'spawn /nope/ssh ENOENT' })
    })
    const missing = await missingService.checkHost('my-host')
    expect(missing.category).toBe('ssh-missing')
  })
})

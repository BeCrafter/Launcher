import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { createForwardRule, type PortForwardRule } from '@shared/forwards'
import type { ForwardsPayload } from '@shared/ipc'
import { installLauncherStub } from '../../test/launcher-stub'
import { ForwardsPanel } from './ForwardsPanel'

function stubForwards(initial: ForwardsPayload): MockedForwards {
  const state = { payload: initial }
  const forwards = {
    list: vi.fn(async () => state.payload),
    add: vi.fn(async (rule: Omit<PortForwardRule, 'id'>): Promise<ForwardsPayload> => {
      state.payload = {
        rules: [...state.payload.rules, { ...rule, id: 'gen-1' }],
        states: [...state.payload.states, { ruleId: 'gen-1', status: 'stopped', pid: null, startedAt: null, error: null, exitCode: null }]
      }
      return state.payload
    }),
    update: vi.fn(async (rule: PortForwardRule) => {
      state.payload = { ...state.payload, rules: state.payload.rules.map((r) => (r.id === rule.id ? rule : r)) }
      return state.payload
    }),
    remove: vi.fn(async () => state.payload),
    start: vi.fn(async () => state.payload),
    stop: vi.fn(async () => state.payload),
    sshHosts: vi.fn(async () => []),
    resolveSshHost: vi.fn(async () => null),
    checkSshHost: vi.fn(async () => ({
      ok: true,
      category: 'ok' as const,
      stderr: '',
      sshPath: '/usr/bin/ssh',
      agent: { available: true, keys: 0 }
    }))
  }
  installLauncherStub({ forwards })
  return forwards as unknown as MockedForwards
}

type MockedForwards = ReturnType<typeof installLauncherStub>['forwards']

describe('ForwardsPanel', () => {
  it('空列表默认展开场景说明;点场景新建会预选对应类型和默认值', async () => {
    stubForwards({ rules: [], states: [] })
    render(<ForwardsPanel />)
    await waitFor(() => expect(document.querySelectorAll('.pf-guide-card')).toHaveLength(3))

    const btns = document.querySelectorAll<HTMLButtonElement>('.pf-guide-use')
    fireEvent.click(btns[1]) // 动态 SOCKS
    expect(document.querySelector('#pfEditModal .pf-kind-seg button.on')?.getAttribute('data-kind')).toBe('socks')
    expect(document.querySelector<HTMLInputElement>('#pfFieldLocalPort')?.value).toBe('1080')
  })

  it('缺 SSH 主机时就地报错;填好后保存并出现在列表里', async () => {
    const forwards = stubForwards({ rules: [], states: [] })
    render(<ForwardsPanel />)
    await waitFor(() => expect(document.querySelectorAll('.pf-guide-card')).toHaveLength(3))

    fireEvent.click(document.querySelectorAll<HTMLButtonElement>('.pf-guide-use')[0])
    fireEvent.click(screen.getByText('保存'))
    expect(document.querySelector('.pf-field-error')?.textContent).toContain('SSH 主机')
    expect(forwards.add).not.toHaveBeenCalled()

    const hostInput = document.querySelector<HTMLInputElement>('#pfFieldHost')!
    fireEvent.change(hostInput, { target: { value: 'prod-db' } })
    fireEvent.click(screen.getByText('保存'))
    await waitFor(() => expect(forwards.add).toHaveBeenCalled())
    expect(forwards.add.mock.calls[0][0]).toMatchObject({
      kind: 'local',
      sshHost: 'prod-db',
      localPort: 15432,
      remotePort: 5432,
      bindAddress: '127.0.0.1'
    })
    await waitFor(() => expect(document.querySelectorAll('.pf-card')).toHaveLength(1))
  })

  it('运行中卡片提供如何使用面板，覆盖多场景命令且支持复制反馈', async () => {
    const rule: PortForwardRule = {
      ...createForwardRule('local', { localPort: 15432, remotePort: 5432 }),
      id: 'r1',
      sshHost: 'prod-db',
      label: '数据库'
    }
    stubForwards({
      rules: [rule],
      states: [{ ruleId: 'r1', status: 'running', pid: 123, startedAt: 1, error: null, exitCode: null }]
    })
    render(<ForwardsPanel />)
    await waitFor(() => expect(document.querySelector('.pf-usage-trigger')).not.toBeNull())
    expect(document.querySelector('.pf-usage-panel')).toBeNull()
    fireEvent.click(document.querySelector('.pf-usage-trigger')!)
    await waitFor(() => expect(document.querySelector('.pf-usage-panel')).not.toBeNull())
    const panel = document.querySelector('.pf-usage-panel')!
    expect(panel.textContent).toContain('curl http://127.0.0.1:15432/')
    expect(panel.textContent).toContain('psql -h 127.0.0.1 -p 15432')
    expect(panel.textContent).toContain('mysql -h 127.0.0.1 -P 15432')
    expect(panel.textContent).toContain('redis-cli -h 127.0.0.1 -p 15432')
    const copyBtn = panel.querySelector<HTMLButtonElement>('.pf-usage-copy')!
    fireEvent.click(copyBtn)
    await waitFor(() => expect(document.querySelector('.pf-usage-cmd.copied')?.textContent).toContain('已复制'))
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(document.querySelector('.pf-usage-panel')).toBeNull())
    fireEvent.click(document.querySelector('.pf-usage-trigger')!)
    await waitFor(() => expect(document.querySelector('.pf-usage-panel')).not.toBeNull())
    fireEvent.mouseDown(document.body)
    await waitFor(() => expect(document.querySelector('.pf-usage-panel')).toBeNull())
  })

  it('错误态默认不展开详情;悬停提示图标才显示原因', async () => {
    const rule: PortForwardRule = { ...createForwardRule('local'), id: 'r1', sshHost: 'prod-db' }
    stubForwards({
      rules: [rule],
      states: [{ ruleId: 'r1', status: 'error', pid: null, startedAt: null, error: 'Permission denied (publickey)', exitCode: 255 }]
    })
    render(<ForwardsPanel />)
    await waitFor(() => expect(document.querySelectorAll('.pf-card')).toHaveLength(1))
    expect(document.querySelector('.pf-card')?.classList.contains('pf-status-error')).toBe(true)
    expect(document.querySelector('.pf-error-pop')).toBeNull()
    expect(document.querySelector('.pf-error-trigger')).not.toBeNull()
    expect(document.querySelector('.pf-usage-trigger')).toBeNull()
    const wrap = document.querySelector('.pf-error-wrap')!
    fireEvent.mouseEnter(wrap)
    await waitFor(() => expect(document.querySelector('.pf-error-pop')).not.toBeNull())
    const pop = document.querySelector('.pf-error-pop')!
    expect(pop.textContent).toContain('认证失败')
    expect(pop.querySelector('pre')?.textContent).toContain('Permission denied')
    fireEvent.mouseLeave(wrap)
    await waitFor(() => expect(document.querySelector('.pf-error-pop')).toBeNull())
    expect(document.querySelector('.pf-guide-card')).toBeNull() // 有规则时说明默认收起
  })

  it('表单按名称、主机、类型排列，勾选会写入规则', async () => {
    const forwards = stubForwards({ rules: [], states: [] })
    render(<ForwardsPanel />)
    await waitFor(() => expect(document.querySelectorAll('.pf-guide-card')).toHaveLength(3))
    fireEvent.click(document.querySelectorAll<HTMLButtonElement>('.pf-guide-use')[0])

    const fields = [...document.querySelectorAll('#pfEditModal .pf-field-label')].map((el) => el.textContent)
    expect(fields[0]).toContain('名称')
    expect(fields[1]).toContain('SSH 主机')
    expect(fields[1]).not.toContain('~/.ssh/config')
    expect(fields[2]).toBe('类型')
    fireEvent.click(document.querySelector('#pfEditModal .pf-kind-seg button[data-kind="remote"]')!)
    expect(document.querySelector('#pfFieldRemotePort')).not.toBeNull()
    fireEvent.click(document.querySelector('#pfEditModal .pf-kind-seg button[data-kind="local"]')!)

    fireEvent.change(document.querySelector('#pfFieldHost')!, { target: { value: 'prod-db' } })
    fireEvent.click(document.querySelector('#pfAutoStart')!)
    fireEvent.click(document.querySelector('#pfReconnect')!)
    fireEvent.click(screen.getByText('保存'))
    await waitFor(() => expect(forwards.add).toHaveBeenCalled())
    expect(forwards.add.mock.calls[0][0]).toMatchObject({ autoStart: true, reconnect: true, sshHost: 'prod-db' })
  })

  it('勾选说明默认收起，悬停或聚焦图标才出现，点图标不改勾选', async () => {
    stubForwards({ rules: [], states: [] })
    render(<ForwardsPanel />)
    await waitFor(() => expect(document.querySelectorAll('.pf-guide-card')).toHaveLength(3))
    fireEvent.click(document.querySelectorAll<HTMLButtonElement>('.pf-guide-use')[0])

    expect(document.querySelectorAll('.pf-check-options .pf-check-row')).toHaveLength(2)
    expect(document.querySelector('.pf-host-row #pfFieldHost')).not.toBeNull()
    expect(document.querySelector('.pf-host-row .pf-host-tools .d-btn')).not.toBeNull()
    expect(document.querySelector('.pf-host-label #pfHostHint')).not.toBeNull()
    expect(document.querySelector('.pf-host-row #pfHostHint')).toBeNull()
    expect(document.body.textContent).not.toContain('~/.ssh/config 的 Host 或 user@host')
    const hostHint = document.querySelector('#pfHostHint')!.closest('.pf-check-hint')!
    fireEvent.mouseEnter(hostHint)
    await waitFor(() => expect(document.querySelector('#pfHostHint-tip')?.textContent).toBe('~/.ssh/config 的 Host 或 user@host'))
    fireEvent.mouseLeave(hostHint)
    await waitFor(() => expect(document.querySelector('#pfHostHint-tip')).toBeNull())
    expect(document.querySelector('.pf-check-note')).toBeNull()
    expect(document.body.textContent).not.toContain('只在打开应用时生效')
    expect(document.body.textContent).not.toContain('只在这条规则已经启动')

    const hint = document.querySelector('#pfAutoStartHint')!.closest('.pf-check-hint')!
    fireEvent.mouseEnter(hint)
    await waitFor(() => expect(document.querySelector('#pfAutoStartHint-tip')?.textContent).toContain('只在打开应用时生效'))
    fireEvent.mouseLeave(hint)
    await waitFor(() => expect(document.querySelector('#pfAutoStartHint-tip')).toBeNull())

    fireEvent.focus(document.querySelector('#pfReconnectHint')!)
    await waitFor(() => expect(document.querySelector('#pfReconnectHint-tip')?.textContent).toContain('只在这条规则已经启动'))
    fireEvent.keyDown(document.querySelector('#pfReconnectHint')!, { key: 'Escape' })
    expect(document.querySelector('#pfReconnectHint-tip')).toBeNull()

    const box = document.querySelector<HTMLInputElement>('#pfAutoStart')!
    expect(box.checked).toBe(false)
    fireEvent.click(document.querySelector('#pfAutoStartHint')!)
    expect(box.checked).toBe(false)
    expect(document.querySelector('#pfAutoStartHint-tip')).not.toBeNull()
  })

  it('重连中的卡片显示停止，而不是启动', async () => {
    const rule: PortForwardRule = { ...createForwardRule('local'), id: 'r1', sshHost: 'prod-db' }
    stubForwards({
      rules: [rule],
      states: [{ ruleId: 'r1', status: 'reconnecting', pid: null, startedAt: 1, error: 'Connection timed out', exitCode: 255 }]
    })
    render(<ForwardsPanel />)
    await waitFor(() => expect(document.querySelector('.pf-card')).not.toBeNull())
    expect(document.querySelector('.pf-card')?.textContent).toContain('重连中')
    expect(document.querySelector('.pf-card .fa-stop')).not.toBeNull()
    expect(document.querySelector('.pf-card .fa-play')).toBeNull()
  })

  it('鼠标移进 tooltip 后不会关闭，可展开原始输出', async () => {
    const rule: PortForwardRule = { ...createForwardRule('local'), id: 'r1', sshHost: 'prod-db' }
    stubForwards({
      rules: [rule],
      states: [{ ruleId: 'r1', status: 'error', pid: null, startedAt: null, error: 'Permission denied (publickey)', exitCode: 255 }]
    })
    render(<ForwardsPanel />)
    await waitFor(() => expect(document.querySelector('.pf-error-trigger')).not.toBeNull())
    const wrap = document.querySelector('.pf-error-wrap')!
    fireEvent.mouseEnter(wrap)
    await waitFor(() => expect(document.querySelector('.pf-error-pop')).not.toBeNull())
    const pop = document.querySelector('.pf-error-pop')!
    fireEvent.mouseLeave(wrap)
    fireEvent.mouseEnter(pop)
    await new Promise((r) => setTimeout(r, 220))
    expect(document.querySelector('.pf-error-pop')).not.toBeNull()
    const details = pop.querySelector('details')
    expect(details).not.toBeNull()
    fireEvent.click(details!.querySelector('summary')!)
    expect(details!.hasAttribute('open')).toBe(true)
  })
})

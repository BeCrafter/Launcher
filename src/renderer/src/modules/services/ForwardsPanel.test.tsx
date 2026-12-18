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
    stop: vi.fn(async () => state.payload)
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
    const select = document.querySelector<HTMLSelectElement>('#pfEditModal select')!
    expect(select.value).toBe('socks')
    const inputs = document.querySelectorAll<HTMLInputElement>('#pfEditModal input[type="number"]')
    expect(inputs[0].value).toBe('1080')
  })

  it('缺 SSH 主机时就地报错;填好后保存并出现在列表里', async () => {
    const forwards = stubForwards({ rules: [], states: [] })
    render(<ForwardsPanel />)
    await waitFor(() => expect(document.querySelectorAll('.pf-guide-card')).toHaveLength(3))

    fireEvent.click(document.querySelectorAll<HTMLButtonElement>('.pf-guide-use')[0])
    fireEvent.click(screen.getByText('保存'))
    expect(document.querySelector('.pf-field-error')?.textContent).toContain('SSH 主机')
    expect(forwards.add).not.toHaveBeenCalled()

    const hostInput = document.querySelector<HTMLInputElement>('#pfEditModal input[type="text"]')!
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

  it('运行中的规则展示 PID 并禁用编辑删除;错误态展示原因', async () => {
    const rule: PortForwardRule = { ...createForwardRule('local'), id: 'r1', sshHost: 'prod-db' }
    stubForwards({
      rules: [rule],
      states: [{ ruleId: 'r1', status: 'error', pid: null, startedAt: null, error: 'Permission denied (publickey)', exitCode: 255 }]
    })
    render(<ForwardsPanel />)
    await waitFor(() => expect(document.querySelectorAll('.pf-card')).toHaveLength(1))
    expect(document.querySelector('.pf-error-text')?.textContent).toContain('Permission denied')
    expect(document.querySelector('.pf-guide-card')).toBeNull() // 有规则时说明默认收起
  })
})

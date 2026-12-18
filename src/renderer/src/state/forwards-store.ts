// 端口转发 store:规则 + 运行态。状态由 main 事件驱动,不轮询。
import { create } from 'zustand'
import type { ForwardsPayload, ForwardRuntimeState } from '@shared/ipc'
import type { ForwardKind, PortForwardRule } from '@shared/forwards'
import { dataSource } from '../data'

interface ForwardsState {
  rules: PortForwardRule[]
  states: ForwardRuntimeState[]
  loaded: boolean
  /** 端口服务页里的分栏。顶栏按钮要跟着换，不能只放在视图的 useState 里 */
  pane: 'ports' | 'forwards'
  /** 顶栏「新建规则」请求打开表单；面板消费后清回 null */
  composeKind: ForwardKind | null
  setPane(pane: 'ports' | 'forwards'): void
  requestCompose(kind: ForwardKind | null): void
  load(): Promise<void>
  applyPayload(p: ForwardsPayload): void
  add(rule: Omit<PortForwardRule, 'id'>): Promise<void>
  update(rule: PortForwardRule): Promise<void>
  remove(id: string): Promise<void>
  start(id: string): Promise<void>
  stop(id: string): Promise<void>
}

export const useForwardsStore = create<ForwardsState>((set) => ({
  rules: [],
  states: [],
  loaded: false,
  pane: 'ports',
  composeKind: null,

  setPane(pane) {
    set({ pane })
  },

  requestCompose(kind) {
    set({ composeKind: kind })
  },

  async load() {
    const p = await dataSource().forwards.list()
    set({ rules: p.rules, states: p.states, loaded: true })
  },

  applyPayload(p) {
    set({ rules: p.rules, states: p.states, loaded: true })
  },

  async add(rule) {
    const p = await dataSource().forwards.add(rule)
    set({ rules: p.rules, states: p.states, loaded: true })
  },

  async update(rule) {
    const p = await dataSource().forwards.update(rule)
    set({ rules: p.rules, states: p.states, loaded: true })
  },

  async remove(id) {
    const p = await dataSource().forwards.remove(id)
    set({ rules: p.rules, states: p.states, loaded: true })
  },

  async start(id) {
    const p = await dataSource().forwards.start(id)
    set({ rules: p.rules, states: p.states, loaded: true })
  },

  async stop(id) {
    const p = await dataSource().forwards.stop(id)
    set({ rules: p.rules, states: p.states, loaded: true })
  }
}))

export function forwardStateOf(states: ForwardRuntimeState[], id: string): ForwardRuntimeState {
  return (
    states.find((s) => s.ruleId === id) ?? {
      ruleId: id,
      status: 'stopped',
      pid: null,
      startedAt: null,
      error: null,
      exitCode: null
    }
  )
}

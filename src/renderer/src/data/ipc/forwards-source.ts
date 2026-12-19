// ForwardsRepository 的 IPC 实现(SSH 隧道规则与运行态,逻辑全在 main)
import type { ForwardsRepository } from '../ports'

export function createIpcForwardsRepo(): ForwardsRepository {
  return {
    list: () => window.launcher.forwards.list(),
    add: (rule) => window.launcher.forwards.add(rule),
    update: (rule) => window.launcher.forwards.update(rule),
    remove: (id) => window.launcher.forwards.remove(id),
    start: (id) => window.launcher.forwards.start(id),
    stop: (id) => window.launcher.forwards.stop(id),
    sshHosts: () => window.launcher.forwards.sshHosts(),
    resolveSshHost: (host) => window.launcher.forwards.resolveSshHost(host),
    checkSshHost: (host) => window.launcher.forwards.checkSshHost(host)
  }
}

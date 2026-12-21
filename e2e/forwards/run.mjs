#!/usr/bin/env node
// 端口转发端到端运行器。
//
//   node e2e/forwards/run.mjs              # 跑全部
//   node e2e/forwards/run.mjs --list       # 列出用例
//   node e2e/forwards/run.mjs --filter ... # 按 id / 标题过滤
//   node e2e/forwards/run.mjs --keep       # 保留临时 profile
//
// 前置:先 `npm run build`（`npm run test:e2e:forwards` 会自动构建）。
// 使用隔离 profile 启动真实 Electron；ssh 走 e2e/forwards/fake-ssh.mjs（真实监听端口并转发 TCP），
// 验证 UI → IPC → 规则持久化 → 子进程生命周期 → 实际流量。

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync, cpSync, chmodSync } from 'node:fs'
import { createServer as createHttpServer, get as httpGetRaw } from 'node:http'
import { connect as netConnect } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchApp, freePort } from '../notes/lib/app.mjs'
import { sleep } from '../notes/lib/cdp.mjs'
import { CaseFailure, ok, eq, includes, excludes } from '../notes/lib/assert.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../..')
const fakeSsh = join(here, 'fake-ssh.mjs')
const tmpDir = join(here, '.tmp')

function parseArgs(argv) {
  const options = { list: false, keep: false, filter: null }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--list') options.list = true
    else if (arg === '--keep') options.keep = true
    else if (arg === '--filter') options.filter = argv[++i] ?? ''
    else if (arg.startsWith('--filter=')) options.filter = arg.slice('--filter='.length)
    else {
      console.error(`未知参数:${arg}`)
      process.exit(2)
    }
  }
  return options
}

function isAlive(pid) {
  if (!pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function readJsonl(path) {
  if (!existsSync(path)) return []
  const out = []
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      out.push(JSON.parse(trimmed))
    } catch {
      /* 忽略半行 */
    }
  }
  return out
}

async function waitUntil(fn, message, timeout = 8000, interval = 80) {
  const started = Date.now()
  let lastError = null
  while (Date.now() - started < timeout) {
    try {
      if (await fn()) return
    } catch (err) {
      lastError = err
    }
    await sleep(interval)
  }
  throw new CaseFailure(`等待超时:${message}${lastError ? `（最后错误:${lastError.message}）` : ''}`)
}

function canConnect(port) {
  return new Promise((resolve) => {
    const socket = netConnect({ host: '127.0.0.1', port })
    const done = (value) => {
      socket.destroy()
      resolve(value)
    }
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
    socket.setTimeout(500, () => done(false))
  })
}

async function startTarget() {
  const server = createHttpServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end('target-ok')
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  return {
    port,
    close: () => new Promise((resolve) => server.close(() => resolve()))
  }
}

function httpGet(port, path = '/') {
  return new Promise((resolve, reject) => {
    const req = httpGetRaw({ host: '127.0.0.1', port, path, timeout: 1500 }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => {
        body += chunk
      })
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
    })
    req.on('timeout', () => req.destroy(new Error('http timeout')))
    req.on('error', reject)
  })
}

function socksHttpGet(proxyPort, targetHost, targetPort) {
  return new Promise((resolve, reject) => {
    const socket = netConnect({ host: '127.0.0.1', port: proxyPort })
    let phase = 'greet'
    let buf = Buffer.alloc(0)
    let response = ''
    const timer = setTimeout(() => {
      socket.destroy()
      reject(new Error('socks timeout'))
    }, 4000)
    const finish = (err, value) => {
      clearTimeout(timer)
      socket.destroy()
      if (err) reject(err)
      else resolve(value)
    }
    socket.on('connect', () => socket.write(Buffer.from([5, 1, 0])))
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk])
      if (phase === 'greet') {
        if (buf.length < 2) return
        buf = buf.subarray(2)
        phase = 'reply'
        const host = Buffer.from(targetHost)
        const req = Buffer.concat([
          Buffer.from([5, 1, 0, 3, host.length]),
          host,
          Buffer.from([targetPort >> 8, targetPort & 0xff])
        ])
        socket.write(req)
      } else if (phase === 'reply') {
        if (buf.length < 10) return
        buf = buf.subarray(10)
        phase = 'http'
        socket.write(`GET / HTTP/1.1\r\nHost: ${targetHost}\r\nConnection: close\r\n\r\n`)
      } else {
        response += buf.toString('utf8')
        buf = Buffer.alloc(0)
      }
    })
    socket.on('end', () => finish(null, response))
    socket.on('error', (err) => finish(err))
  })
}

class Ctx {
  constructor({ profileDir, sshLog, env }) {
    this.profileDir = profileDir
    this.sshConfig = join(profileDir, '.ssh', 'config')
    this.sshLog = sshLog
    this.env = env
    this.app = null
  }

  get cdp() {
    return this.app.cdp
  }

  async launch() {
    this.app = await launchApp({ root, profileDir: this.profileDir, quiet: true, env: this.env })
    await this.boot()
  }

  async restart() {
    await this.app.stop()
    await this.launch()
  }

  async boot() {
    await this.cdp.waitFor(`document.readyState === 'complete'`, { timeout: 20_000, message: '页面加载完成' })
    await this.cdp.waitFor(`document.querySelectorAll('.nav-item').length >= 5`, {
      timeout: 20_000,
      message: '侧边栏导航出现'
    })
    await this.gotoForwards()
  }

  async gotoForwards() {
    await this.cdp.eval(`document.querySelectorAll('.nav-item')[2].click()`)
    await this.cdp.waitFor(`document.querySelector('#view-services') !== null`, {
      timeout: 10_000,
      message: '端口服务视图挂载'
    })
    await this.cdp.eval(`document.querySelectorAll('.svc-page-tabs [role="tab"]')[1].click()`)
    await this.cdp.waitFor(`document.querySelector('#forwardsPanel') !== null`, {
      timeout: 10_000,
      message: '端口转发面板挂载'
    })
  }

  async forwards() {
    const raw = await this.cdp.eval(`(async () => JSON.stringify(await window.launcher.forwards.list()))()`)
    return JSON.parse(raw)
  }

  sshEvents() {
    return readJsonl(this.sshLog)
  }

  async waitSsh(predicate, message, timeout = 8000) {
    await waitUntil(async () => this.sshEvents().some(predicate), message, timeout)
  }

  async waitState(id, statuses, timeout = 8000) {
    let last = null
    await waitUntil(
      async () => {
        const list = await this.forwards()
        const state = list.states.find((s) => s.ruleId === id)
        last = state ?? null
        return state !== undefined && statuses.includes(state.status)
      },
      `规则 ${id} 状态变为 ${statuses.join('/')}（当前 ${JSON.stringify(last)}）`,
      timeout
    )
  }

  async setField(selector, index, value) {
    const okSet = await this.cdp.eval(`(() => {
      const el = document.querySelectorAll(${JSON.stringify(selector)})[${index}];
      if (!el) return false;
      const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(String(value))});
      el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
      return true;
    })()`)
    ok(okSet, `找不到表单字段 ${selector}[${index}]`)
  }

  async createRule(fields) {
    const before = (await this.forwards()).rules.length
    await this.cdp.eval(`document.querySelector('#pfNewBtn').click()`)
    await this.cdp.waitFor(`document.querySelector('#pfEditModal .pf-form-box') !== null`, {
      timeout: 5000,
      message: '新建规则弹窗出现'
    })
    const kind = fields.kind ?? 'local'
    if (kind !== 'local') {
      const switched = await this.cdp.eval(`(() => {
        const btn = document.querySelector('#pfEditModal .pf-kind-seg button[data-kind=${JSON.stringify(kind)}]');
        if (!btn) return false;
        btn.click();
        return true;
      })()`)
      ok(switched, `切换转发类型 ${kind}`)
      await sleep(80)
    }
    if (fields.label) await this.setField('#pfFieldLabel', 0, fields.label)
    await this.setField('#pfFieldHost', 0, fields.sshHost)
    if (kind === 'local') {
      if (fields.bindAddress) await this.setField('#pfFieldBind', 0, fields.bindAddress)
      await this.setField('#pfFieldLocalPort', 0, fields.localPort)
      if (fields.remoteHost) await this.setField('#pfFieldRemoteHost', 0, fields.remoteHost)
      if (fields.remotePort !== undefined) await this.setField('#pfFieldRemotePort', 0, fields.remotePort)
    } else if (kind === 'socks') {
      if (fields.bindAddress) await this.setField('#pfFieldBind', 0, fields.bindAddress)
      await this.setField('#pfFieldLocalPort', 0, fields.localPort)
    } else {
      if (fields.remoteBindAddress) await this.setField('#pfFieldBind', 0, fields.remoteBindAddress)
      await this.setField('#pfFieldRemotePort', 0, fields.remotePort)
      if (fields.remoteHost) await this.setField('#pfFieldRemoteHost', 0, fields.remoteHost)
      await this.setField('#pfFieldLocalPort', 0, fields.localPort)
    }
    if (fields.autoStart) {
      await this.cdp.eval(`document.querySelector('#pfAutoStart').click()`)
    }
    if (fields.reconnect) {
      await this.cdp.eval(`document.querySelector('#pfReconnect').click()`)
    }
    await this.cdp.eval(`document.querySelector('#pfSaveBtn').click()`)
    await this.cdp.waitFor(`document.querySelector('#pfEditModal .pf-form-box') === null`, {
      timeout: 5000,
      message: '保存后弹窗关闭'
    })
    let created = null
    await waitUntil(
      async () => {
        const list = await this.forwards()
        if (list.rules.length > before) {
          created = list.rules[list.rules.length - 1]
          return true
        }
        return false
      },
      '新规则写入列表'
    )
    return created
  }

  async clickCardAction(id, iconClass) {
    const clicked = await this.cdp.eval(`(() => {
      const card = document.querySelector('.pf-card[data-forward-id=${JSON.stringify(id)}]');
      const icon = card?.querySelector('.row-actions .${iconClass}');
      const btn = icon?.closest('button');
      if (!btn) return false;
      btn.click();
      return true;
    })()`)
    ok(clicked, `卡片 ${id} 找不到操作按钮 .${iconClass}`)
  }

  async hover(selector) {
    const point = await this.cdp.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`)
    ok(point, `找不到可悬停的元素 ${selector}`)
    await this.cdp.mouse('mouseMoved', point.x, point.y)
  }

  async moveAway() {
    await this.cdp.mouse('mouseMoved', 2, 2)
  }

  async startRule(id) {
    await this.clickCardAction(id, 'fa-play')
  }

  async stopRule(id) {
    await this.clickCardAction(id, 'fa-stop')
  }

  async reset() {
    if (!this.app) return
    const list = await this.forwards()
    for (const state of list.states) {
      if (state.status === 'running' || state.status === 'starting' || state.status === 'reconnecting') {
        await this.cdp.eval(`window.launcher.forwards.stop(${JSON.stringify(state.ruleId)})`)
      }
    }
    const afterStop = await this.forwards()
    for (const rule of afterStop.rules) {
      await this.cdp.eval(`window.launcher.forwards.remove(${JSON.stringify(rule.id)})`)
    }
    writeFileSync(this.sshLog, '')
    await this.cdp.eval(`location.reload()`)
    await sleep(350)
    await this.boot()
  }
}

// ── 用例 ────────────────────────────────────────────────────────────────

const CASES = [
  {
    id: 'forwards/ui-create-rule-persist-and-guide',
    title: '界面新建规则并写入配置；使用说明浮层；未勾选自动启动时重启后保持停止',
    async run(ctx) {
      const localPort = await freePort()
      const rule = await ctx.createRule({
        kind: 'local',
        sshHost: 'ok-host',
        label: '数据库',
        localPort,
        remoteHost: '127.0.0.1',
        remotePort: 5432
      })
      ok(rule && rule.id, '新建规则后返回了 id')
      await ctx.cdp.waitFor(`document.querySelectorAll('.pf-card').length === 1`, {
        message: '列表出现一张规则卡'
      })
      const config = JSON.parse(readFileSync(join(ctx.profileDir, 'config.json'), 'utf8'))
      const saved = config.portForwards.find((r) => r.id === rule.id)
      ok(saved !== undefined, 'config.json 写入了规则')
      eq(saved.sshHost, 'ok-host', '写入的 sshHost')
      eq(saved.localPort, localPort, '写入的 localPort')

      ok(
        await ctx.cdp.eval(`document.querySelector('.svc-page-tabs .pf-guide-toggle') !== null`),
        '有规则后右上角出现使用说明按钮'
      )
      await ctx.cdp.eval(`document.querySelector('.svc-page-tabs .pf-guide-toggle').click()`)
      await ctx.cdp.waitFor(`document.querySelector('#pfGuidePopover') !== null`, {
        message: '说明浮层打开'
      })
      eq(
        await ctx.cdp.eval(`document.querySelectorAll('#pfGuidePopover .pf-guide-card').length`),
        3,
        '浮层里有三张场景卡'
      )
      await ctx.cdp.eval(`document.querySelector('.pf-guide-scrim').click()`)
      await ctx.cdp.waitFor(`document.querySelector('#pfGuidePopover') === null`, {
        message: '点遮罩关闭说明浮层'
      })

      await ctx.restart()
      const list = await ctx.forwards()
      eq(list.rules.length, 1, '重启后规则仍在')
      eq(list.rules[0].sshHost, 'ok-host', '重启后 Host 一致')
      eq(list.states[0].status, 'stopped', '重启后规则保持已停止')
      eq(
        ctx.sshEvents().filter((e) => e.event === 'spawn').length,
        0,
        '重启后不应自动启动 ssh'
      )
    }
  },
  {
    id: 'forwards/local-traffic',
    title: '本地转发：启动后参数正确、端口真实转发、停止后端口与进程回收',
    async run(ctx) {
      const target = await startTarget()
      try {
        const localPort = await freePort()
        const rule = await ctx.createRule({
          kind: 'local',
          sshHost: 'ok-host',
          localPort,
          remoteHost: '127.0.0.1',
          remotePort: target.port
        })
        await ctx.startRule(rule.id)
        await ctx.waitState(rule.id, ['running'])
        await ctx.waitSsh((e) => e.event === 'spawn', '假 ssh 被启动')
        const spawnEvent = ctx.sshEvents().find((e) => e.event === 'spawn')
        const argvText = spawnEvent.argv.join(' ')
        includes(argvText, `-L 127.0.0.1:${localPort}:127.0.0.1:${target.port}`, '转发参数正确')
        includes(argvText, 'BatchMode=yes', '使用 BatchMode')
        includes(argvText, 'ExitOnForwardFailure=yes', '使用 ExitOnForwardFailure')
        includes(argvText, 'ControlMaster=no', '禁用连接复用')
        excludes(argvText, 'StrictHostKeyChecking=no', '没有关闭主机密钥校验')

        await waitUntil(
          async () => (await httpGet(localPort)).body.includes('target-ok'),
          '经本地转发访问目标服务'
        )
        await ctx.cdp.waitFor(
          `document.querySelector('.pf-card[data-forward-id=${JSON.stringify(rule.id)}]')?.classList.contains('pf-status-running') === true`,
          { message: '卡片进入运行中样式' }
        )
        await ctx.cdp.waitFor(
          `document.querySelector('.pf-card[data-forward-id=${JSON.stringify(rule.id)}]')?.textContent.includes('运行中') === true`,
          { message: '卡片显示运行中' }
        )
        await ctx.cdp.waitFor(
          `document.querySelector('.launch-statusbar')?.textContent.includes('运行中') === true`,
          { message: '状态栏显示运行中' }
        )
        await ctx.cdp.waitFor(
          `document.querySelector('.pf-card[data-forward-id=${JSON.stringify(rule.id)}] .pf-usage-trigger') !== null`,
          { message: '运行中出现如何使用入口' }
        )
        await ctx.cdp.eval(
          `document.querySelector('.pf-card[data-forward-id=${JSON.stringify(rule.id)}] .pf-usage-trigger').click()`
        )
        await ctx.cdp.waitFor(`document.querySelector('.pf-usage-panel') !== null`, {
          message: '如何使用面板打开'
        })
        const usageText = await ctx.cdp.eval(`document.querySelector('.pf-usage-panel')?.textContent ?? ''`)
        includes(usageText, `curl http://127.0.0.1:${localPort}/`, '提供 curl 示例')
        includes(usageText, `psql -h 127.0.0.1 -p ${localPort}`, '提供 PostgreSQL 示例')
        includes(usageText, `mysql -h 127.0.0.1 -P ${localPort}`, '提供 MySQL 示例')
        includes(usageText, `redis-cli -h 127.0.0.1 -p ${localPort}`, '提供 Redis 示例')
        await ctx.cdp.eval(`document.querySelector('.pf-usage-panel .pf-usage-copy').click()`)
        await ctx.cdp.waitFor(
          `document.querySelector('.pf-usage-cmd.copied')?.textContent.includes('已复制') === true`,
          { timeout: 3000, message: '复制命令后出现已复制反馈' }
        )
        await ctx.cdp.eval(
          `document.querySelector('.pf-card[data-forward-id=${JSON.stringify(rule.id)}] .pf-usage-trigger').click()`
        )
        await ctx.cdp.waitFor(`document.querySelector('.pf-usage-panel') === null`, {
          message: '再次点击关闭使用面板'
        })

        const pid = spawnEvent.pid
        await ctx.stopRule(rule.id)
        await ctx.waitState(rule.id, ['stopped'])
        ok(
          await ctx.cdp.eval(
            `document.querySelector('.pf-card[data-forward-id=${JSON.stringify(rule.id)}] .pf-usage-trigger') === null`
          ),
          '停止后如何使用入口消失'
        )
        await waitUntil(async () => !(await canConnect(localPort)), '停止后本地端口关闭')
        await waitUntil(() => !isAlive(pid), '停止后 ssh 进程退出')
      } finally {
        await target.close()
      }
    }
  },
  {
    id: 'forwards/socks-traffic',
    title: '动态 SOCKS：-D 监听并可通过 SOCKS5 访问目标',
    async run(ctx) {
      const target = await startTarget()
      try {
        const localPort = await freePort()
        const rule = await ctx.createRule({ kind: 'socks', sshHost: 'ok-host', localPort })
        await ctx.startRule(rule.id)
        await ctx.waitState(rule.id, ['running'])
        await ctx.waitSsh((e) => e.event === 'spawn' && e.flag === '-D', 'SOCKS ssh 被启动')
        includes(ctx.sshEvents().find((e) => e.event === 'spawn').argv.join(' '), `-D 127.0.0.1:${localPort}`, '参数为 -D')
        await waitUntil(
          async () => (await socksHttpGet(localPort, '127.0.0.1', target.port)).includes('target-ok'),
          '经 SOCKS5 访问目标服务'
        )
        await ctx.cdp.waitFor(
          `document.querySelector('.pf-card[data-forward-id=${JSON.stringify(rule.id)}] .pf-usage-trigger') !== null`,
          { message: '运行中出现如何使用入口' }
        )
        await ctx.cdp.eval(
          `document.querySelector('.pf-card[data-forward-id=${JSON.stringify(rule.id)}] .pf-usage-trigger').click()`
        )
        await ctx.cdp.waitFor(`document.querySelector('.pf-usage-panel') !== null`, { message: 'SOCKS 使用面板打开' })
        const socksUsage = await ctx.cdp.eval(`document.querySelector('.pf-usage-panel')?.textContent ?? ''`)
        includes(socksUsage, `--socks5-hostname 127.0.0.1:${localPort}`, '提供 socks5 代理示例')
        includes(socksUsage, `ALL_PROXY=socks5h://127.0.0.1:${localPort}`, '提供环境变量示例')
        includes(socksUsage, 'ProxyCommand=', '提供经代理 SSH 示例')
        includes(socksUsage, 'ifconfig.me', '提供出口测试示例')
        await ctx.cdp.eval(`document.querySelector('.pf-usage-panel .modal-close').click()`)
        await ctx.stopRule(rule.id)
        await ctx.waitState(rule.id, ['stopped'])
      } finally {
        await target.close()
      }
    }
  },
  {
    id: 'forwards/remote-traffic',
    title: '远程转发：-R 监听端口并把连接转回本机服务',
    async run(ctx) {
      const target = await startTarget()
      try {
        const remotePort = await freePort()
        const rule = await ctx.createRule({
          kind: 'remote',
          sshHost: 'ok-host',
          remoteBindAddress: '127.0.0.1',
          remotePort,
          remoteHost: '127.0.0.1',
          localPort: target.port
        })
        await ctx.startRule(rule.id)
        await ctx.waitState(rule.id, ['running'])
        await ctx.waitSsh((e) => e.event === 'spawn' && e.flag === '-R', '远程转发 ssh 被启动')
        includes(
          ctx.sshEvents().find((e) => e.event === 'spawn').argv.join(' '),
          `-R 127.0.0.1:${remotePort}:127.0.0.1:${target.port}`,
          '参数为 -R'
        )
        await waitUntil(
          async () => (await httpGet(remotePort)).body.includes('target-ok'),
          '访问远端监听端口能到达本机服务'
        )
        await ctx.cdp.waitFor(
          `document.querySelector('.pf-card[data-forward-id=${JSON.stringify(rule.id)}] .pf-usage-trigger') !== null`,
          { message: '运行中出现如何使用入口' }
        )
        await ctx.cdp.eval(
          `document.querySelector('.pf-card[data-forward-id=${JSON.stringify(rule.id)}] .pf-usage-trigger').click()`
        )
        await ctx.cdp.waitFor(`document.querySelector('.pf-usage-panel') !== null`, { message: '远程转发使用面板打开' })
        const remoteUsage = await ctx.cdp.eval(`document.querySelector('.pf-usage-panel')?.textContent ?? ''`)
        includes(remoteUsage, `curl http://127.0.0.1:${remotePort}/`, '提供服务器侧 curl 示例')
        includes(remoteUsage, `ssh ok-host 'curl http://127.0.0.1:${remotePort}/'`, '提供经 SSH 执行示例')
        includes(remoteUsage, `http://<server-ip>:${remotePort}`, '提供远端网络访问说明')
        await ctx.cdp.eval(`document.querySelector('.pf-usage-panel .modal-close').click()`)
        await ctx.stopRule(rule.id)
        await ctx.waitState(rule.id, ['stopped'])
      } finally {
        await target.close()
      }
    }
  },
  {
    id: 'forwards/error-host-and-port-conflict',
    title: 'ssh 认证失败展示 stderr；重复端口启动被拒绝且不重复 spawn',
    async run(ctx) {
      const badPort = await freePort()
      const bad = await ctx.createRule({
        kind: 'local',
        sshHost: 'fail-host',
        localPort: badPort,
        remoteHost: '127.0.0.1',
        remotePort: 5432
      })
      await ctx.startRule(bad.id)
      await ctx.waitState(bad.id, ['error'])
      await ctx.waitSsh((e) => e.event === 'rejected', '假 ssh 返回认证失败')
      ok(
        await ctx.cdp.eval(
          `document.querySelector('.pf-card[data-forward-id=${JSON.stringify(bad.id)}]')?.classList.contains('pf-status-error') === true`
        ),
        '失败卡片带错误态样式'
      )
      ok(await ctx.cdp.eval(`document.querySelector('.pf-error-pop') === null`), '默认不展开错误详情')
      await ctx.hover(`.pf-card[data-forward-id=${JSON.stringify(bad.id)}] .pf-error-trigger`)
      await ctx.cdp.waitFor(`document.querySelector('.pf-error-pop') !== null`, {
        timeout: 3000,
        message: '悬停提示图标浮出错误详情'
      })
      const errorText = await ctx.cdp.eval(`document.querySelector('.pf-error-pop')?.textContent ?? ''`)
      includes(errorText, '认证失败', '展示分类标题')
      includes(errorText, 'Permission denied', '展示 stderr 失败原因')
      await ctx.moveAway()
      await ctx.cdp.waitFor(`document.querySelector('.pf-error-pop') === null`, {
        timeout: 3000,
        message: '移开鼠标后错误浮层消失'
      })

      const sharedPort = await freePort()
      const first = await ctx.createRule({
        kind: 'local',
        sshHost: 'ok-host',
        localPort: sharedPort,
        remoteHost: '127.0.0.1',
        remotePort: 5432
      })
      const second = await ctx.createRule({
        kind: 'local',
        sshHost: 'ok-host',
        localPort: sharedPort,
        remoteHost: '127.0.0.1',
        remotePort: 5432
      })
      await ctx.startRule(first.id)
      await ctx.waitState(first.id, ['running'])
      await ctx.waitSsh(
        (e) => e.event === 'spawn' && e.argv.join(' ').includes(`-L 127.0.0.1:${sharedPort}:`),
        '第一条规则启动 ssh'
      )
      await ctx.startRule(second.id)
      await ctx.waitState(second.id, ['error'])
      await ctx.hover(`.pf-card[data-forward-id=${JSON.stringify(second.id)}] .pf-error-trigger`)
      await ctx.cdp.waitFor(`document.querySelector('.pf-error-pop') !== null`, {
        timeout: 3000,
        message: '端口冲突时悬停显示错误详情'
      })
      const conflictText = await ctx.cdp.eval(`document.querySelector('.pf-error-pop')?.textContent ?? ''`)
      includes(conflictText, '占用', '展示端口占用错误')
      await ctx.moveAway()
      eq(
        ctx.sshEvents().filter((e) => e.event === 'spawn' && e.argv.join(' ').includes(`:${sharedPort}:`)).length,
        1,
        '重复端口没有再次 spawn'
      )
      await ctx.stopRule(first.id)
      await ctx.waitState(first.id, ['stopped'])
    }
  },
  {
    id: 'forwards/non-loopback-confirm-and-validation',
    title: '0.0.0.0 绑定需确认；表单空字段就地报错',
    async run(ctx) {
      await ctx.cdp.eval(`document.querySelector('#pfNewBtn').click()`)
      await ctx.cdp.waitFor(`document.querySelector('#pfEditModal .pf-form-box') !== null`)
      await ctx.cdp.eval(`document.querySelector('#pfSaveBtn').click()`)
      ok(
        await ctx.cdp.eval(`document.querySelector('#pfEditModal .pf-field-error') !== null`),
        '空字段保存时就地报错'
      )
      ok(
        await ctx.cdp.eval(`document.querySelector('#pfEditModal .pf-form-box') !== null`),
        '报错时弹窗保持打开'
      )
      await ctx.cdp.eval(`document.querySelector('#pfEditModal .modal-close').click()`)
      await ctx.cdp.waitFor(`document.querySelector('#pfEditModal .pf-form-box') === null`)

      const localPort = await freePort()
      const rule = await ctx.createRule({
        kind: 'local',
        sshHost: 'ok-host',
        localPort,
        bindAddress: '0.0.0.0',
        remoteHost: '127.0.0.1',
        remotePort: 5432
      })
      await ctx.startRule(rule.id)
      await ctx.cdp.waitFor(`document.querySelector('#dangerModal.open') !== null`, {
        message: '监听 0.0.0.0 时弹出确认'
      })
      await ctx.cdp.eval(
        `[...document.querySelectorAll('#dangerModal button')].find((b) => b.textContent?.includes('取消'))?.click()`
      )
      await ctx.cdp.waitFor(`document.querySelector('#dangerModal.open') === null`)
      eq((await ctx.forwards()).states.find((s) => s.ruleId === rule.id)?.status, 'stopped', '取消后不启动')
      await ctx.startRule(rule.id)
      await ctx.cdp.waitFor(`document.querySelector('#dangerModal.open') !== null`)
      await ctx.cdp.eval(`document.querySelector('#dangerModal .d-btn.red').click()`)
      await ctx.waitState(rule.id, ['running'])
      await ctx.stopRule(rule.id)
      await ctx.waitState(rule.id, ['stopped'])
    }
  },
  {
    id: 'forwards/quit-releases-and-orphan-cleanup',
    title: '退出应用终止隧道；重启时清理带本应用标记的残留 ssh',
    async run(ctx) {
      const localPort = await freePort()
      const rule = await ctx.createRule({
        kind: 'local',
        sshHost: 'ok-host',
        localPort,
        remoteHost: '127.0.0.1',
        remotePort: 5432
      })
      await ctx.startRule(rule.id)
      await ctx.waitState(rule.id, ['running'])
      await ctx.waitSsh((e) => e.event === 'spawn')
      const spawnCountBeforeRestart = ctx.sshEvents().filter((e) => e.event === 'spawn').length
      const pid = ctx.sshEvents().find((e) => e.event === 'spawn').pid
      await ctx.restart()
      await waitUntil(() => !isAlive(pid), '退出应用后 ssh 子进程被终止')
      eq(
        ctx.sshEvents().filter((e) => e.event === 'spawn').length,
        spawnCountBeforeRestart,
        '重启不自动启动 ssh'
      )

      // 模拟崩溃残留：停掉应用，手工拉起一个带本应用 marker 的 fake ssh 并写账本，再启动应用回收
      await ctx.app.stop()
      const marker = join(ctx.profileDir, 'port-forwards', 'orphan.sock')
      mkdirSync(dirname(marker), { recursive: true })
      const orphan = spawn(fakeSsh, ['-N', '-o', 'ControlPath=' + marker, '-L', `127.0.0.1:${localPort}:127.0.0.1:5432`, 'ok-host'], {
        env: { ...process.env, LAUNCHER_E2E_SSH_LOG: ctx.sshLog },
        stdio: 'ignore'
      })
      await waitUntil(() => isAlive(orphan.pid), '残留 ssh 启动')
      writeFileSync(
        join(ctx.profileDir, 'port-forwards.json'),
        JSON.stringify([{ pid: orphan.pid, ruleId: 'orphan', marker, startedAt: Date.now() }])
      )
      await ctx.launch()
      await waitUntil(() => !isAlive(orphan.pid), '启动时回收带 marker 的残留进程')
    }
  },
  {
    id: 'forwards/ssh-host-helper',
    title: 'SSH 主机候选来自隔离 ssh_config；解析摘要；测试连接成功/失败分类',
    async run(ctx) {
      await ctx.cdp.eval(`document.querySelector('#pfNewBtn').click()`)
      await ctx.cdp.waitFor(`document.querySelector('#pfEditModal .pf-form-box') !== null`, {
        message: '新建规则弹窗出现'
      })
      await ctx.cdp.waitFor(`document.querySelectorAll('#pfSshHostOptions option').length >= 3`, {
        message: 'Host 候选来自隔离的 ~/.ssh/config'
      })
      const options = await ctx.cdp.eval(
        `[...document.querySelectorAll('#pfSshHostOptions option')].map((o) => o.value)`
      )
      ok(options.includes('ok-host') && options.includes('fail-host') && options.includes('hostkey-fail'), '候选列表完整')
      ok(
        await ctx.cdp.eval(`(() => {
          const input = document.querySelector('#pfFieldHost').getBoundingClientRect();
          const btn = document.querySelector('#pfEditModal .pf-host-tools .d-btn').getBoundingClientRect();
          const row = document.querySelector('.pf-host-row').getBoundingClientRect();
          return Math.abs(input.top - btn.top) < 8 && btn.left > input.right && Math.abs(btn.right - row.right) < 2;
        })()`),
        '主机输入和测试连接在同一行，按钮在最右侧'
      )
      ok(
        await ctx.cdp.eval(`document.querySelector('.pf-host-label #pfHostHint') !== null && document.querySelector('.pf-host-row #pfHostHint') === null && !document.querySelector('.pf-host-label').textContent.includes('~/.ssh/config')`),
        '说明图标在标题后面，标题不再带括号'
      )
      ok(
        await ctx.cdp.eval(`document.querySelector('#pfHostHint-tip') === null && !document.querySelector('#pfEditModal').textContent.includes('~/.ssh/config 的 Host 或 user@host') && !document.querySelector('#pfEditModal').textContent.includes('可直接选择或手输')`),
        '主机说明默认不展开，旧的候选说明已去掉'
      )
      await ctx.hover('#pfHostHint')
      await ctx.cdp.waitFor(`document.querySelector('#pfHostHint-tip') !== null`, { message: '悬停后出现主机说明' })
      eq(await ctx.cdp.eval(`document.querySelector('#pfHostHint-tip').textContent`), '~/.ssh/config 的 Host 或 user@host', '主机说明只保留原来括号里的内容')
      await ctx.moveAway()
      await ctx.cdp.waitFor(`document.querySelector('#pfHostHint-tip') === null`, { message: '移开后主机说明收起' })

      // 认证失败路径
      await ctx.setField('#pfFieldHost', 0, 'fail-host')
      await ctx.cdp.waitFor(`document.querySelector('.pf-host-summary')?.textContent?.includes('nobody@fail.example:22') === true`, {
        message: '解析摘要展示 user@host:port'
      })
      await ctx.cdp.eval(`document.querySelector('#pfEditModal .pf-host-tools .d-btn').click()`)
      await ctx.cdp.waitFor(`document.querySelector('.pf-ssh-check.fail') !== null`, {
        timeout: 10_000,
        message: '测试连接显示失败'
      })
      const failText = await ctx.cdp.eval(`document.querySelector('.pf-ssh-check.fail').textContent`)
      includes(failText, '认证失败', '失败分类为认证失败')
      includes(failText, 'Permission denied', '展示 stderr')
      const getEvents = ctx.sshEvents().filter((e) => e.event === 'get')
      ok(getEvents.some((e) => e.argv.includes('-F') && e.argv.includes(ctx.sshConfig)), '解析使用隔离配置 -F')
      ok(
        ctx.sshEvents().some((e) => e.event === 'check' && e.host === 'fail-host' && e.argv.includes(ctx.sshConfig)),
        '连接检测使用隔离配置并命中 fail-host'
      )

      // 成功路径
      await ctx.setField('#pfFieldHost', 0, 'ok-host')
      await ctx.cdp.waitFor(`document.querySelector('.pf-host-summary')?.textContent?.includes('deploy@192.0.2.10:2222') === true`, {
        message: '切换 Host 后解析摘要更新'
      })
      await ctx.cdp.eval(`document.querySelector('#pfEditModal .pf-host-tools .d-btn').click()`)
      await ctx.cdp.waitFor(`document.querySelector('.pf-ssh-check.ok') !== null`, {
        timeout: 10_000,
        message: '测试连接显示成功'
      })
      includes(await ctx.cdp.eval(`document.querySelector('.pf-ssh-check.ok').textContent`), '连接正常', '成功文案')
      ok(ctx.sshEvents().some((e) => e.event === 'check-ok' && e.host === 'ok-host'), '记录成功检测')
    }
  },
  {
    id: 'forwards/form-options-autostart-reconnect',
    title: '表单可勾选自动启动与断线恢复；回环规则重启后自动拉起；断线后重连，手动停止后不再拉起',
    async run(ctx) {
      await ctx.cdp.eval(`document.querySelector('#pfNewBtn').click()`)
      await ctx.cdp.waitFor(`document.querySelector('#pfEditModal .pf-form-box') !== null`)
      eq(await ctx.cdp.eval(`document.querySelectorAll('#pfEditModal .pf-kind-seg button').length`), 3, '类型是三段选择')
      ok(await ctx.cdp.eval(`document.querySelector('#pfAutoStart') !== null && document.querySelector('#pfReconnect') !== null`), '表单有两个勾选')
      ok(
        await ctx.cdp.eval(`(() => {
          const a = document.querySelector('#pfAutoStart').getBoundingClientRect();
          const b = document.querySelector('#pfReconnect').getBoundingClientRect();
          return Math.abs(a.top - b.top) < 4 && b.left > a.right;
        })()`),
        '两个勾选在同一行'
      )
      ok(
        await ctx.cdp.eval(`(() => {
          const box = document.querySelector('.pf-check-options').getBoundingClientRect();
          const rows = [...document.querySelectorAll('.pf-check-options .pf-check-row')].map((el) => el.getBoundingClientRect());
          const half = box.width / 2;
          return rows.length === 2 && rows.every((r) => Math.abs(r.width - half) < 16) && rows[1].left >= rows[0].right - 1;
        })()`),
        '两个勾选各占一半宽度'
      )
      ok(
        await ctx.cdp.eval(`document.querySelector('#pfAutoStartHint-tip') === null && document.querySelector('#pfReconnectHint-tip') === null && !document.querySelector('#pfEditModal').textContent.includes('只在打开应用时生效')`),
        '勾选说明默认不展开'
      )
      await ctx.cdp.eval(`document.querySelector('#pfAutoStartHint').scrollIntoView({ block: 'nearest' })`)
      await ctx.hover('#pfAutoStartHint')
      await ctx.cdp.waitFor(`document.querySelector('#pfAutoStartHint-tip') !== null`, { message: '悬停后出现自动启动说明' })
      includes(await ctx.cdp.eval(`document.querySelector('#pfAutoStartHint-tip').textContent`), '只在打开应用时生效', '自动启动说明内容')
      await ctx.moveAway()
      await ctx.cdp.waitFor(`document.querySelector('#pfAutoStartHint-tip') === null`, { message: '移开后说明收起' })
      await ctx.hover('#pfReconnectHint')
      await ctx.cdp.waitFor(`document.querySelector('#pfReconnectHint-tip') !== null`, { message: '悬停后出现断线恢复说明' })
      ok(
        await ctx.cdp.eval(`(() => {
          const tip = document.querySelector('#pfReconnectHint-tip').getBoundingClientRect();
          const box = document.querySelector('#pfEditModal .pf-form-box').getBoundingClientRect();
          return tip.left >= box.left && tip.right <= box.right && tip.top >= box.top;
        })()`),
        '断线恢复说明没有伸出弹窗'
      )
      await ctx.moveAway()
      await ctx.cdp.waitFor(`document.querySelector('#pfReconnectHint-tip') === null`, { message: '移开后断线恢复说明收起' })
      const hintPoint = await ctx.cdp.eval(`(() => {
        const r = document.querySelector('#pfAutoStartHint').getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`)
      await ctx.cdp.click(hintPoint.x, hintPoint.y)
      eq(await ctx.cdp.eval(`document.querySelector('#pfAutoStart').checked`), false, '点说明图标不会勾选')
      await ctx.cdp.waitFor(`document.querySelector('#pfAutoStartHint-tip') !== null`, { message: '点击图标后说明仍可见' })
      await ctx.moveAway()
      await ctx.cdp.eval(`document.querySelector('#pfEditModal .modal-close').click()`)
      await ctx.cdp.waitFor(`document.querySelector('#pfEditModal .pf-form-box') === null`)

      const target = await startTarget()
      try {
        const localPort = await freePort()
        const rule = await ctx.createRule({
          kind: 'local',
          sshHost: 'ok-host',
          label: '自动',
          localPort,
          remoteHost: '127.0.0.1',
          remotePort: target.port,
          autoStart: true,
          reconnect: true
        })
        const saved = JSON.parse(readFileSync(join(ctx.profileDir, 'config.json'), 'utf8')).portForwards.find(
          (r) => r.id === rule.id
        )
        eq(saved.autoStart, true, '保存了自动启动')
        eq(saved.reconnect, true, '保存了断线恢复')
        eq((await ctx.forwards()).states.find((s) => s.ruleId === rule.id)?.status, 'stopped', '保存当下不启动')

        await ctx.restart()
        await ctx.waitState(rule.id, ['running'], 12_000)
        await waitUntil(async () => (await httpGet(localPort)).body.includes('target-ok'), '自动启动后端口可访问')

        const pid = ctx.sshEvents().filter((e) => e.event === 'spawn').at(-1)?.pid
        ok(pid, '自动启动产生了 ssh 进程')
        process.kill(pid, 'SIGKILL')
        await ctx.waitState(rule.id, ['reconnecting', 'starting', 'running'], 4000)
        await ctx.waitState(rule.id, ['running'], 12_000)
        await waitUntil(async () => (await httpGet(localPort)).body.includes('target-ok'), '断线重连后端口再次可访问')

        const spawnsBeforeStop = ctx.sshEvents().filter((e) => e.event === 'spawn').length
        await ctx.stopRule(rule.id)
        await ctx.waitState(rule.id, ['stopped'])
        await sleep(1600)
        eq(ctx.sshEvents().filter((e) => e.event === 'spawn').length, spawnsBeforeStop, '手动停止后不再重连')
      } finally {
        target.close()
      }
    }
  }
]

function selectedCases(filter) {
  if (!filter) return CASES
  const needles = filter
    .toLowerCase()
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  return CASES.filter((c) => `${c.id} ${c.title}`.toLowerCase().includes(needles[0]))
}

function timestamp() {
  const d = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  const cases = selectedCases(options.filter)
  if (cases.length === 0) {
    console.error(`没有匹配的用例:${options.filter}`)
    process.exit(2)
  }
  if (options.list) {
    for (const c of cases) console.log(`  - ${c.id} — ${c.title}`)
    return
  }
  if (!existsSync(join(root, 'out/main/index.js'))) {
    console.error('缺少 out/ 构建产物。先运行 `npm run build`。')
    process.exit(2)
  }
  chmodSync(fakeSsh, 0o755)

  const runDir = join(tmpDir, `run-${timestamp()}`)
  const profileDir = join(runDir, 'profile')
  const failuresDir = join(runDir, 'failures')
  const sshLog = join(runDir, 'ssh.jsonl')
  mkdirSync(profileDir, { recursive: true })
  mkdirSync(failuresDir, { recursive: true })
  writeFileSync(sshLog, '')
  // 隔离的 ssh_config：主机助手只应读它（E2E 下 main 用 -F 指向这里）
  mkdirSync(join(profileDir, '.ssh'), { recursive: true })
  const isolatedConfig = join(profileDir, '.ssh', 'config')
  writeFileSync(
    isolatedConfig,
    'Host ok-host\n  HostName 192.0.2.10\n  User deploy\n  Port 2222\nHost fail-host\n  HostName fail.example\n  User nobody\nHost hostkey-fail\n  HostName key.example\n  User nobody\n'
  )

  const ctx = new Ctx({
    profileDir,
    sshLog,
    env: {
      LAUNCHER_E2E_FORWARD_SSH: fakeSsh,
      LAUNCHER_E2E_SSH_LOG: sshLog
    }
  })

  console.log(`启动隔离实例…（profile: ${profileDir}）`)
  await ctx.launch()

  const results = []
  try {
    for (const testCase of cases) {
      const started = Date.now()
      process.stdout.write(`  ${testCase.id} — ${testCase.title} … `)
      try {
        await ctx.reset()
        await testCase.run(ctx)
        const duration = Date.now() - started
        results.push({ id: testCase.id, title: testCase.title, ok: true, duration })
        console.log(`PASS (${duration}ms)`)
      } catch (error) {
        const duration = Date.now() - started
        const message = error instanceof CaseFailure ? error.message : (error?.stack ?? String(error))
        results.push({ id: testCase.id, title: testCase.title, ok: false, duration, error: message })
        console.log(`FAIL (${duration}ms)`)
        console.log(message.split('\n').map((l) => `      ${l}`).join('\n'))
        try {
          const shot = join(failuresDir, `${testCase.id.replace(/[^a-z0-9-]+/gi, '_')}.png`)
          await ctx.cdp.screenshot(shot)
          console.log(`      截图:${shot}`)
        } catch {
          /* ignore */
        }
      }
    }
  } finally {
    try {
      await ctx.app?.stop()
    } catch {
      /* ignore */
    }
  }

  const failed = results.filter((r) => !r.ok)
  console.log(`\n结果:${results.length - failed.length} 通过 / ${failed.length} 失败 / ${results.length} 总计`)
  for (const r of failed) console.log(`  - ${r.id}: ${r.title}`)
  const reportPath = join(runDir, 'report.json')
  writeFileSync(reportPath, JSON.stringify(results, null, 2))
  cpSync(reportPath, join(tmpDir, 'last-report.json'))
  if (failed.length > 0 || options.keep) {
    console.log(`\n现场保留:${runDir}`)
  } else {
    rmSync(runDir, { recursive: true, force: true })
  }
  if (failed.length > 0) process.exitCode = 1
}

main().catch((error) => {
  console.error(error?.stack ?? String(error))
  process.exitCode = 1
})

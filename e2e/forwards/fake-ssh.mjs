#!/usr/bin/env node
// 端口转发 E2E 的假 ssh：真实监听端口并转发 TCP，验证主进程→ssh 参数→流量全链路。
// 支持 -L/-D/-R；把收到的完整 argv 追加写入 LAUNCHER_E2E_SSH_LOG 供用例断言。
// 约定：主机名含 fail -> 模拟认证失败；含 hostkey -> 模拟主机密钥失败。

import { appendFileSync } from 'node:fs'
import net from 'node:net'

const argv = process.argv.slice(2)
const logFile = process.env.LAUNCHER_E2E_SSH_LOG

function log(event, extra = {}) {
  if (!logFile) return
  try {
    appendFileSync(logFile, `${JSON.stringify({ ts: Date.now(), pid: process.pid, event, argv, ...extra })}\n`)
  } catch {
    /* 日志失败不影响转发 */
  }
}

let flag = ''
let spec = ''
let host = ''
for (let i = 0; i < argv.length; i += 1) {
  const arg = argv[i]
  if (arg === '-L' || arg === '-D' || arg === '-R') {
    flag = arg
    spec = argv[i + 1] ?? ''
    i += 1
    continue
  }
  if (arg === '-o' || arg === '-F') {
    i += 1
    continue
  }
  if (arg.startsWith('-')) continue
  host = arg
  break
}

if (!flag) {
  if (argv.includes('-G')) {
    log('get', { host })
    const info =
      host === 'ok-host'
        ? 'hostname 192.0.2.10\nuser deploy\nport 2222\n'
        : host === 'fail-host'
          ? 'hostname fail.example\nuser nobody\nport 22\n'
          : host === 'hostkey-fail'
            ? 'hostname key.example\nuser nobody\nport 22\n'
            : `hostname ${host}\nuser user\nport 22\n`
    process.stdout.write(`${info}proxyjump none\nproxycommand none\nidentityfile ~/.ssh/id_test\n`)
    process.exit(0)
  }
  log('check', { host })
  if (host.includes('fail')) {
    const msg = host.includes('hostkey') ? 'Host key verification failed.' : 'Permission denied (publickey).'
    process.stderr.write(`${msg}\n`)
    log('rejected', { msg })
    process.exit(255)
  }
  log('check-ok', { host })
  process.exit(0)
}

log('spawn', { flag, spec, host })

if (host.includes('fail')) {
  const msg = host.includes('hostkey') ? 'Host key verification failed.' : 'Permission denied (publickey).'
  process.stderr.write(`${msg}\n`)
  log('rejected', { msg })
  process.exit(255)
}

const parts = spec.split(':')
const bind = parts[0] || '127.0.0.1'
const listenPort = Number(parts[1])
const targetHost = parts[2] || '127.0.0.1'
const targetPort = Number(parts[3] || 0)

const sockets = new Set()
function track(socket) {
  sockets.add(socket)
  socket.on('close', () => sockets.delete(socket))
  socket.on('error', () => {})
}

function pipePair(client, hostName, port) {
  const upstream = net.connect({ host: hostName, port })
  track(client)
  track(upstream)
  client.on('close', () => upstream.destroy())
  upstream.on('close', () => client.destroy())
  client.on('error', () => upstream.destroy())
  upstream.on('error', () => client.destroy())
  client.pipe(upstream)
  upstream.pipe(client)
}

function handleSocks(client) {
  track(client)
  let buf = Buffer.alloc(0)
  let stage = 0 // 0 greeting, 1 request, 2 connecting, 3 piping
  let upstream = null

  const abort = () => {
    try {
      client.write(Buffer.from([5, 5, 0, 1, 0, 0, 0, 0, 0, 0]))
    } catch {
      /* ignore */
    }
    client.destroy()
    upstream?.destroy()
  }

  const onData = (chunk) => {
    if (stage === 3) return
    buf = Buffer.concat([buf, chunk])
    if (stage === 0) {
      if (buf.length < 2) return
      const n = buf[1]
      if (buf.length < 2 + n) return
      buf = buf.subarray(2 + n)
      client.write(Buffer.from([5, 0]))
      stage = 1
    }
    if (stage === 1) {
      if (buf.length < 4) return
      if (buf[0] !== 5 || buf[1] !== 1) return abort()
      const atyp = buf[3]
      let hostName = ''
      let port = 0
      let restOffset = 0
      if (atyp === 1) {
        if (buf.length < 10) return
        hostName = `${buf[4]}.${buf[5]}.${buf[6]}.${buf[7]}`
        port = buf.readUInt16BE(8)
        restOffset = 10
      } else if (atyp === 3) {
        if (buf.length < 5) return
        const len = buf[4]
        if (buf.length < 5 + len + 2) return
        hostName = buf.subarray(5, 5 + len).toString('utf8')
        port = buf.readUInt16BE(5 + len)
        restOffset = 5 + len + 2
      } else {
        return abort()
      }
      const extra = buf.subarray(restOffset)
      stage = 2
      upstream = net.connect({ host: hostName, port })
      track(upstream)
      upstream.once('connect', () => {
        stage = 3
        client.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]))
        if (extra.length > 0) upstream.write(extra)
        client.removeListener('data', onData)
        client.pipe(upstream)
        upstream.pipe(client)
      })
      upstream.once('error', abort)
      upstream.on('close', () => client.destroy())
      client.on('close', () => upstream?.destroy())
    }
  }
  client.on('data', onData)
  client.once('close', () => upstream?.destroy())
}

const server = net.createServer((client) => {
  track(client)
  if (flag === '-D') {
    handleSocks(client)
  } else {
    pipePair(client, targetHost, targetPort)
  }
})

server.on('error', (error) => {
  process.stderr.write(`${error.message}\n`)
  log('listen-error', { message: error.message })
  process.exit(255)
})

server.listen(listenPort, bind, () => {
  log('listening', { bind, listenPort })
})

function shutdown() {
  for (const socket of sockets) socket.destroy()
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 200).unref()
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)

// 服务实时卡片:```` ```service ```` 围栏嵌入端口服务,只读展示实时状态。
//
// 用测试进程自己起一个临时 TCP 监听,让主进程的 lsof 真正扫到它;
// 比在页面里伪造 store 数据更接近用户路径(数据确实来自主进程推送)。
// 每个用例自己监听、自己关掉,端口由系统分配,不依赖固定端口。

import { createServer } from 'node:net'
import { existsSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { eq, includes, ok } from '../lib/assert.mjs'

async function startListener() {
  const server = createServer((socket) => {
    socket.on('error', () => {})
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  if (port === 0) throw new Error('临时监听没有拿到端口')
  return {
    port,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve())
      })
  }
}

function cardOf(ctx) {
  return ctx.cdp.json(`(() => {
    const el = document.querySelector('[data-service-card]')
    if (el === null) return null
    return {
      kind: el.getAttribute('data-kind') ?? '',
      state: el.getAttribute('data-state') ?? '',
      status: el.getAttribute('data-status') ?? '',
      port: el.getAttribute('data-svc-port') ?? '',
      pid: el.getAttribute('data-svc-pid') ?? '',
      statusText: el.querySelector('.note-svc-status')?.textContent ?? '',
      title: el.querySelector('.note-svc-title')?.textContent ?? '',
      kindText: el.querySelector('.note-svc-kind')?.textContent ?? '',
      meta: [...el.querySelectorAll('[data-svc-meta]')].map((node) => node.textContent ?? ''),
      hint: el.querySelector('[data-svc-hint]')?.textContent ?? '',
      openUrl: el.querySelector('[data-svc-open-url]') !== null,
      openModule: el.querySelector('[data-svc-open-module]') !== null
    }
  })()`)
}

async function waitRunning(ctx, port) {
  await ctx.cdp.waitFor(
    `document.querySelector('[data-service-card][data-state="ok"][data-svc-port="${port}"]') !== null`,
    { timeout: 20_000, message: `端口 ${port} 的服务卡片进入运行态` }
  )
}

async function backToNotes(ctx) {
  await ctx.cdp.eval(
    `[...document.querySelectorAll('.nav-item')].find((el) => el.querySelector('.fa-pen-to-square'))?.click()`
  )
  await ctx.cdp.waitFor(`document.querySelector('.notes-rail') !== null`, {
    timeout: 10_000,
    message: '回到笔记模块'
  })
  await ctx.ensureMainNote()
}

export default [
  {
    id: 'service/running-card-and-open',
    area: 'service-card',
    title:
      '```service 围栏按端口显示运行状态 / PID / 端口与「打开」「在服务页打开」;卡片只读,点按钮进入服务页',
    tags: ['service-card', 'fence'],
    async run(ctx) {
      const listener = await startListener()
      try {
        await ctx.reset(
          ['# 服务卡片', '', '发布前看一眼:', '', '```service', `port: ${listener.port}`, '```', ''].join('\n')
        )
        await waitRunning(ctx, listener.port)
        const card = await cardOf(ctx)
        ok(card !== null, '预览里出现服务卡片')
        eq(card.kind, 'port', '识别为端口服务')
        eq(card.state, 'ok', '卡片状态 ok')
        eq(card.status, 'running', '状态点取运行中')
        eq(card.port, String(listener.port), '端口来自实扫')
        eq(card.pid, String(process.pid), 'PID 是真实监听进程')
        ok(card.meta.some((text) => text === `:${listener.port}`), '元信息里有端口')
        ok(card.meta.some((text) => text.includes(`PID ${process.pid}`)), '元信息里有 PID')
        ok(card.openUrl === true, '运行中的端口有「打开」')
        ok(card.openModule === true, '有「在服务页打开」')

        await ctx.cdp.eval(`document.querySelector('[data-svc-open-module]')?.click()`)
        await ctx.cdp.waitFor(`document.querySelector('#view-services') !== null`, {
          timeout: 10_000,
          message: '进入服务页'
        })
        await ctx.cdp.waitFor(
          `[...document.querySelectorAll('.svc-col-card')].some((el) => el.textContent?.includes(':${listener.port}'))`,
          { timeout: 15_000, message: '服务页列出刚插入的端口' }
        )
        await backToNotes(ctx)
      } finally {
        await listener.close()
      }
    }
  },

  {
    id: 'service/live-stop',
    area: 'service-card',
    title: '监听进程退出后,卡片随主进程轮询从运行中变成未找到并给出提示;围栏源码保持不变',
    tags: ['service-card', 'live'],
    async run(ctx) {
      const listener = await startListener()
      try {
        await ctx.reset(
          ['# 服务掉线', '', '```service', `port: ${listener.port}`, '```', ''].join('\n')
        )
        await waitRunning(ctx, listener.port)
      } finally {
        await listener.close()
      }

      await ctx.cdp.waitFor(
        `document.querySelector('[data-service-card][data-state="missing"]') !== null`,
        { timeout: 25_000, message: '监听关闭后卡片变为未找到' }
      )
      const card = await cardOf(ctx)
      eq(card.status, 'missing', '状态词换成未找到')
      includes(card.hint, String(listener.port), '提示里指明端口')
      eq(card.openUrl, false, '未找到时不再给「打开」')
      eq(card.openModule, false, '未找到时不再给跳转')
      includes(await ctx.body(), `port: ${listener.port}`, '卡片状态变化不改正文')

      // 让后续用例从干净的状态开始:删掉围栏后轮询随之关闭
      await ctx.reset('# 服务卡片用例结束\n')
    }
  },

  {
    id: 'service/insert-from-menu',
    area: 'service-card',
    title:
      '块菜单「插入到下方」→ 服务卡片:列表来自实扫,选中后插入独立 ```service 围栏并立即渲染卡片',
    tags: ['service-card', 'menu'],
    fixture: ['# 第一节 甲', '', '第一节第一段。', '', '第一节第二段。', '', '## 一小节 甲一', '', '甲一正文。'].join('\n'),
    async run(ctx) {
      const listener = await startListener()
      try {
        await ctx.openBlockMenu('第一节第二段。')
        await ctx.clickBlockMenuItem(0)
        await ctx.cdp.waitFor(`document.querySelector('.notes-insert-menu') !== null`, {
          message: '插入菜单打开'
        })
        const last = await ctx.cdp.json(`(() => {
          const button = document.querySelector('.notes-insert-grid button:last-child')
          return button === null ? null : {
            text: button.textContent?.trim() ?? '',
            server: button.querySelector('.fa-server') !== null
          }
        })()`)
        eq(last?.server, true, '最后一项是服务卡片(server 图标)')
        await ctx.cdp.eval(`document.querySelector('.notes-insert-grid button:last-child')?.click()`)
        await ctx.cdp.waitFor(`document.querySelector('[data-service-picker]') !== null`, {
          message: '服务卡片选择器打开'
        })
        await ctx.cdp.waitFor(`document.querySelector('[data-svc-pick-port="${listener.port}"]') !== null`, {
          timeout: 15_000,
          message: '选择器列出临时监听端口'
        })
        await ctx.cdp.eval(`document.querySelector('[data-svc-pick-port="${listener.port}"]')?.click()`)
        await ctx.cdp.waitFor(
          `document.querySelector('.notes-editor-pane .cm-content')?.cmTile?.root?.view?.state.doc.toString().includes('port: ${listener.port}') === true`,
          { timeout: 10_000, message: '正文写入 service 围栏' }
        )
        await ctx.waitSaved()
        const body = await ctx.body()
        includes(body, '```service', '插入围栏开头')
        includes(body, `port: ${listener.port}`, '围栏带端口')
        includes(body, '```\n## 一小节 甲一', '围栏独立成块,没有粘住下一个标题')
        ok(
          body.indexOf('```service') > body.indexOf('第一节第二段。'),
          '插在来源块之后'
        )
        await waitRunning(ctx, listener.port)
        eq(
          await ctx.cdp.eval(`document.querySelector('[data-service-picker]') === null`),
          true,
          '选完后选择器关闭'
        )
      } finally {
        await listener.close()
      }
    }
  },

  {
    id: 'service/quick-note-card',
    area: 'service-card',
    title: '便签小窗里的 ```service 围栏也渲染实时卡片,且小窗自己保持端口扫描',
    tags: ['service-card', 'capture'],
    async run(ctx) {
      const listener = await startListener()
      try {
        await ctx.openQuickNote()
        const page = await ctx.quickNoteWindow()
        await ctx.quickNoteType(
          ['服务便签', '', '```service', `port: ${listener.port}`, '```'].join('\n')
        )
        await page.waitFor(
          `document.querySelector('[data-service-card][data-state="ok"]') !== null`,
          { timeout: 20_000, message: '便签小窗出现运行中的服务卡片' }
        )
        eq(
          await page.eval(
            `document.querySelector('[data-service-card]')?.getAttribute('data-svc-port')`
          ),
          String(listener.port),
          '便签卡片端口来自实扫'
        )
        eq(
          await page.eval(`document.querySelector('[data-svc-open-url]') !== null`),
          true,
          '便签卡片保留「打开」'
        )
        eq(
          await page.eval(`document.querySelector('[data-svc-open-module]') === null`),
          true,
          '便签小窗没有应用导航,不显示点不动的模块跳转'
        )
      } finally {
        await listener.close()
        await ctx.closeQuickNote()
        // 自动保存进了「便签/」:清掉,别把文件留给后面的用例
        const dir = join(ctx.profileDir, 'notes', '便签')
        if (existsSync(dir)) {
          for (const name of readdirSync(dir)) {
            if (name.endsWith('.md')) rmSync(join(dir, name), { force: true })
          }
        }
      }
    }
  },

  {
    id: 'service/scan-survives-quick-note-close',
    area: 'service-card',
    title: '主窗口与便签小窗同时有服务卡片时,关掉小窗不会停掉主窗口的端口扫描',
    tags: ['service-card', 'capture', 'live'],
    async run(ctx) {
      const listener = await startListener()
      try {
        await ctx.reset(
          ['# 主窗卡片', '', '```service', `port: ${listener.port}`, '```', ''].join('\n')
        )
        await waitRunning(ctx, listener.port)

        await ctx.openQuickNote()
        const page = await ctx.quickNoteWindow()
        await ctx.quickNoteType(
          ['服务便签', '', '```service', `port: ${listener.port}`, '```'].join('\n')
        )
        await page.waitFor(
          `document.querySelector('[data-service-card][data-state="ok"]') !== null`,
          { timeout: 20_000, message: '便签小窗也出现卡片' }
        )
        await ctx.closeQuickNote()

        // 小窗退出时只会撤掉它自己那份;主窗口仍在看这篇,扫描必须还活着
        await listener.close()
        await ctx.cdp.waitFor(
          `document.querySelector('[data-service-card][data-state="missing"]') !== null`,
          { timeout: 25_000, message: '关掉小窗后主窗口卡片仍随扫描变成未找到' }
        )
      } finally {
        await listener.close()
        await ctx.closeQuickNote()
        const dir = join(ctx.profileDir, 'notes', '便签')
        if (existsSync(dir)) {
          for (const name of readdirSync(dir)) {
            if (name.endsWith('.md')) rmSync(join(dir, name), { force: true })
          }
        }
      }
    }
  },

  {
    id: 'service/invalid-fence-falls-back',
    area: 'service-card',
    title: '写错 / 带未知键的 ```service 围栏退回普通代码块,不出现卡片也不改源码',
    tags: ['service-card', 'fence'],
    fixture: ['# 坏卡片', '', '```service', 'port: 0', 'oops: 1', '```', ''].join('\n'),
    async run(ctx) {
      await ctx.cdp.waitFor(`document.querySelector('.notes-preview-body pre.md-code') !== null`, {
        message: '非法 service 围栏按代码块渲染'
      })
      eq(
        await ctx.cdp.eval(`document.querySelector('[data-service-card]') === null`),
        true,
        '非法围栏不出现卡片'
      )
      includes(
        await ctx.cdp.eval(`document.querySelector('.notes-preview-body pre.md-code')?.textContent ?? ''`),
        'oops: 1',
        '代码块里能看到原文'
      )
      includes(await ctx.body(), 'port: 0', '正文保持用户写的内容')
    }
  },

  {
    id: 'service/live-mode-card',
    area: 'service-card',
    title: '实时模式下 ```service 围栏同样渲染成实时卡片,不再以代码块占位',
    tags: ['service-card', 'live'],
    async run(ctx) {
      const listener = await startListener()
      try {
        await ctx.reset(
          ['# 实时服务', '', '```service', `port: ${listener.port}`, '```', ''].join('\n')
        )
        await ctx.setMode('live')
        // 实时档现在是 Milkdown(.notes-milk),不再是 .note-editor-host.md-live。
        await ctx.cdp.waitFor(
          `document.querySelector('.notes-milk [data-service-card][data-state="ok"]') !== null`,
          { timeout: 20_000, message: '实时模式出现运行中的服务卡片' }
        )
        eq(
          await ctx.cdp.eval(
            `document.querySelector('.notes-milk [data-service-card]')?.getAttribute('data-svc-port')`
          ),
          String(listener.port),
          '实时卡片端口来自实扫'
        )
        eq(
          await ctx.cdp.eval(`document.querySelector('.notes-milk pre.md-code') === null`),
          true,
          '实时档不再用代码块占位'
        )
      } finally {
        await listener.close()
        await ctx.setMode('split')
      }
    }
  }
]


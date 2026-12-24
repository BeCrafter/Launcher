#!/usr/bin/env node
// 笔记编辑器端到端用例运行器。
//
//   node e2e/notes/run.mjs                        # 跑全部（加载 out/ 产物）
//   node e2e/notes/run.mjs --list                 # 只列出用例
//   node e2e/notes/run.mjs --filter a,b,c         # 按 id / 标题 / 标签过滤（逗号分隔一次启动多条）
//   node e2e/notes/run.mjs --vite --filter a,b    # 渲染层快跑：起独立随机端口 Vite，免 76s 全量 build
//   node e2e/notes/run.mjs --keep                 # 保留临时 profile 方便排查
//   node e2e/notes/run.mjs --visible              # 取消静默,窗口回到前台(会挡住用户)
//
// 迭代改动仅在 src/renderer/ 时用 `--vite` 秒级验证；终验、CI 或改了 src/main / src/preload 时
// 仍先 `npm run build` 再跑默认模式（测真实 out/ 产物）。

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { freePort, launchApp, seedNotes } from './lib/app.mjs'
import { createUpdateStub } from './lib/update-stub.mjs'
import { NoteE2EContext } from './lib/ctx.mjs'
import { CaseFailure } from './lib/assert.mjs'
import { CASES, AREA_TITLES } from './manifest.mjs'
import { LINK_NOTE, MAIN_NOTE, BASIC } from './lib/fixtures.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../..')
const tmpDir = join(here, '.tmp')
/** .tmp 下最多保留最近 N 份失败/保留的 run-* 现场，防止 Chromium 缓存无限堆积拖慢搜索和占满磁盘。 */
const MAX_KEPT_RUNS = 8

function parseArgs(argv) {
  const options = { list: false, keep: false, filter: null, visible: false, vite: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--list') options.list = true
    else if (arg === '--keep') options.keep = true
    else if (arg === '--vite') options.vite = true
    // 默认静默。--visible 把窗口拉回当前桌面并抢焦点,会挡住正在使用的机器;
    // 只有用户明确要求看窗口时才加。见仓库根 CLAUDE.md。
    else if (arg === '--visible') options.visible = true
    else if (arg === '--filter') options.filter = argv[++index] ?? ''
    else if (arg.startsWith('--filter=')) options.filter = arg.slice('--filter='.length)
    else {
      console.error(`未知参数:${arg}`)
      process.exit(2)
    }
  }
  return options
}

function newestMtimeMs(dir) {
  if (!existsSync(dir)) return 0
  let newest = 0
  const stack = [dir]
  while (stack.length > 0) {
    const current = stack.pop()
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name)
      if (entry.isDirectory()) stack.push(full)
      else if (entry.isFile()) {
        const mtime = statSync(full).mtimeMs
        if (mtime > newest) newest = mtime
      }
    }
  }
  return newest
}

function warnIfMainStale() {
  const outMain = join(root, 'out/main/index.js')
  if (!existsSync(outMain)) return
  const outMtime = statSync(outMain).mtimeMs
  const srcMtime = Math.max(
    newestMtimeMs(join(root, 'src/main')),
    newestMtimeMs(join(root, 'src/preload')),
    newestMtimeMs(join(root, 'src/shared'))
  )
  if (srcMtime > outMtime) {
    console.log('⚠ 提示: --vite 只实时加载渲染层(src/renderer)；检测到 src/main / preload / shared 比 out/main 更新，验证主进程改动请先 npm run build。')
  }
}

/**
 * 为 E2E 起一台独立随机端口、关闭 watcher/HMR 的 Vite 渲染服务器。
 * 缓存放在 .tmp/vite-cache，与用户正在跑的 `npm run dev`（:5173 与 node_modules/.vite）彻底隔离。
 */
async function startRendererServer() {
  const { resolveConfig } = await import('electron-vite')
  const { createServer } = await import('vite')
  const resolved = await resolveConfig({}, 'serve', 'development')
  const renderer = resolved.config?.renderer ?? {}
  const port = await freePort()
  const cacheDir = join(tmpDir, 'vite-cache')
  mkdirSync(cacheDir, { recursive: true })
  const server = await createServer({
    ...renderer,
    configFile: false,
    cacheDir,
    logLevel: 'error',
    server: {
      ...(renderer.server ?? {}),
      host: '127.0.0.1',
      port,
      strictPort: true,
      watch: null,
      hmr: false
    }
  })
  await server.listen()
  const url = `http://127.0.0.1:${port}`
  return {
    url,
    close: () => server.close()
  }
}

function pruneOldRuns(limit = MAX_KEPT_RUNS) {
  if (!existsSync(tmpDir)) return
  const dirs = readdirSync(tmpDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith('run-'))
    .map((entry) => entry.name)
    .sort()
  if (dirs.length <= limit) return
  for (const name of dirs.slice(0, dirs.length - limit)) {
    try {
      rmSync(join(tmpDir, name), { recursive: true, force: true })
    } catch {
      // 忽略正在被外部占用的旧目录
    }
  }
}

function checkCases() {
  const seen = new Set()
  for (const testCase of CASES) {
    if (typeof testCase.id !== 'string' || testCase.id === '') throw new Error('用例缺少 id')
    if (seen.has(testCase.id)) throw new Error(`重复的用例 id:${testCase.id}`)
    seen.add(testCase.id)
    if (typeof testCase.run !== 'function') throw new Error(`用例 ${testCase.id} 缺少 run`)
  }
}

function selectedCases(filter) {
  if (filter === null || filter === '') return CASES
  const needles = filter
    .toLowerCase()
    .split(',')
    .map((needle) => needle.trim())
    .filter((needle) => needle !== '')
  return CASES.filter((testCase) => {
    const haystack = `${testCase.id} ${testCase.area} ${testCase.title} ${(testCase.tags ?? []).join(' ')}`.toLowerCase()
    return needles.some((needle) => haystack.includes(needle))
  })
}

function printList(cases) {
  const groups = new Map()
  for (const testCase of cases) {
    if (!groups.has(testCase.area)) groups.set(testCase.area, [])
    groups.get(testCase.area).push(testCase)
  }
  console.log(`共 ${cases.length} 条端到端用例\n`)
  for (const [area, items] of groups) {
    console.log(`## ${area} · ${AREA_TITLES[area] ?? ''}（${items.length}）`)
    for (const item of items) {
      console.log(`  - ${item.id} — ${item.title}`)
    }
    console.log('')
  }
}

function timestamp() {
  const date = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(
    date.getHours()
  )}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

function indent(text, spaces) {
  const pad = ' '.repeat(spaces)
  return String(text)
    .split('\n')
    .map((line) => pad + line)
    .join('\n')
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  checkCases()
  const cases = selectedCases(options.filter)
  if (cases.length === 0) {
    console.error(`没有匹配的用例:${options.filter}`)
    process.exit(2)
  }
  if (options.list) {
    printList(cases)
    return
  }

  if (!existsSync(join(root, 'out/main/index.js'))) {
    console.error('缺少 out/ 构建产物。先运行 `npm run build`,或直接 `npm run test:e2e:notes`。')
    process.exit(2)
  }

  const runDir = join(tmpDir, `run-${timestamp()}`)
  const profileDir = join(runDir, 'profile')
  const failuresDir = join(runDir, 'failures')
  // 导出走这个目录而不是原生保存框(dialog 在 E2E 里没人点)
  const exportsDir = join(runDir, 'exports')
  mkdirSync(profileDir, { recursive: true })
  mkdirSync(failuresDir, { recursive: true })
  mkdirSync(exportsDir, { recursive: true })
  seedNotes(profileDir, [MAIN_NOTE, LINK_NOTE])

  console.log(`启动隔离实例…（profile: ${profileDir}）`)
  // 更新检查指向本地桩:默认最新版 = 当前构建版本,其余用例永远 upToDate。
  // 自动检查间隔缩到 1.5s,update 用例才能在几秒内观察到「发现新版本」。
  const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
  const updateStub = createUpdateStub({ version })
  let rendererServer = null
  if (options.vite) {
    warnIfMainStale()
    rendererServer = await startRendererServer()
    console.log(`渲染层直连独立 Vite：${rendererServer.url}（跳过 out/renderer 构建）`)
  }
  if (options.visible) {
    console.log('前台模式:窗口会出现在当前桌面并抢焦点。默认不要加 --visible。')
  }
  const app = await launchApp({
    root,
    profileDir,
    quiet: !options.visible,
    rendererUrl: rendererServer?.url ?? null,
    env: {
      LAUNCHER_R2_BASE: await updateStub.url(),
      LAUNCHER_E2E_UPDATE_MODE: 'self',
      LAUNCHER_UPDATE_CHECK_FIRST_MS: '500',
      LAUNCHER_UPDATE_CHECK_INTERVAL_MS: '1500',
      LAUNCHER_E2E_EXPORT_DIR: exportsDir
    }
  })
  const ctx = new NoteE2EContext({
    cdp: app.cdp,
    profileDir,
    exportsDir,
    noteFile: MAIN_NOTE.file,
    noteTitle: MAIN_NOTE.title,
    logs: app.logs,
    updateStub,
    connectPage: app.connectPage,
    listPages: app.listPages
  })

  let stopped = false
  const stop = async () => {
    if (stopped) return
    stopped = true
    await app.stop()
    await updateStub.close()
    if (rendererServer !== null) await rendererServer.close()
  }
  const onInterrupt = async () => {
    console.log('\n收到中断,关闭实例…')
    await stop()
    process.exit(130)
  }
  process.once('SIGINT', onInterrupt)
  process.once('SIGTERM', onInterrupt)

  const results = []
  try {
    await ctx.boot()
    console.log(`开始执行 ${cases.length} 条用例\n`)
    for (const testCase of cases) {
      const started = Date.now()
      const label = `${testCase.id} — ${testCase.title}`
      process.stdout.write(`  ${label} … `)
      try {
        await ctx.reset(testCase.fixture ?? BASIC)
        await testCase.run(ctx)
        const duration = Date.now() - started
        results.push({ id: testCase.id, area: testCase.area, title: testCase.title, ok: true, duration })
        console.log(`PASS (${duration}ms)`)
      } catch (error) {
        const duration = Date.now() - started
        const message = error instanceof CaseFailure ? error.message : (error?.stack ?? String(error))
        results.push({
          id: testCase.id,
          area: testCase.area,
          title: testCase.title,
          ok: false,
          duration,
          error: message
        })
        console.log(`FAIL (${duration}ms)`)
        console.log(indent(message, 6))
        const shot = join(failuresDir, `${testCase.id.replace(/[^a-z0-9-]+/gi, '_')}.png`)
        try {
          await app.cdp.screenshot(shot)
          console.log(`      截图:${shot}`)
        } catch {
          // 页面已经崩了就没法截图
        }
      }
    }
  } finally {
    await stop()
  }

  const failed = results.filter((result) => !result.ok)
  const passed = results.length - failed.length
  console.log(`\n结果:${passed} 通过 / ${failed.length} 失败 / ${results.length} 总计`)
  if (failed.length > 0) {
    console.log('\n失败用例:')
    for (const result of failed) console.log(`  - ${result.id}: ${result.title}`)
    console.log(`\n应用日志（最后 20 行）:\n${app.logs.slice(-20).join('\n')}`)
  }

  const report = { startedAt: new Date().toISOString(), results }
  const reportPath = join(runDir, 'report.json')
  writeFileSync(reportPath, JSON.stringify(report, null, 2))
  cpSync(reportPath, join(tmpDir, 'last-report.json'))

  const keepScene = options.keep || failed.length > 0
  if (keepScene) {
    console.log(`\n现场保留:${runDir}`)
  } else {
    rmSync(runDir, { recursive: true, force: true })
    console.log(`\n报告:${join(tmpDir, 'last-report.json')}`)
  }
  pruneOldRuns()

  if (failed.length > 0) process.exitCode = 1
}

main().catch((error) => {
  console.error('\n运行器异常:')
  console.error(error?.stack ?? String(error))
  process.exitCode = 1
})

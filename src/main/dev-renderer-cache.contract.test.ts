// 开发态渲染页必须先清 HTTP 缓存再加载。
//
// Vite 给预构建依赖的响应是 Cache-Control: immutable。重新预构建时 chunk 文件名会变，
// 查询串 ?v= 却可能保持不变。Electron 若继续用旧缓存，旧 chunk 和新 chunk 会一起执行，
// prosemirror-tables 第二次 Selection.jsonID('cell') 抛错，界面挂不上。
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const MAIN = readFileSync(join(ROOT, 'src/main/index.ts'), 'utf8')

describe('开发态渲染缓存', () => {
  it('清掉默认会话缓存之后才加载开发地址', () => {
    expect(MAIN).toContain('session.defaultSession.clearCache()')
    const start = MAIN.indexOf("const devUrl = process.env['ELECTRON_RENDERER_URL']")
    expect(start).toBeGreaterThan(-1)
    const block = MAIN.slice(start, MAIN.indexOf('mainWindow.loadFile', start))
    const clearAt = block.indexOf('ensureDevRendererCacheCleared()')
    const loadAt = block.indexOf('mainWindow.loadURL(devUrl)')
    expect(clearAt).toBeGreaterThan(-1)
    expect(loadAt).toBeGreaterThan(clearAt)
  })

  it('开发缓存清完才建窗，避免看门狗在页面画出来之前掀开窗口', () => {
    const start = MAIN.indexOf('async function startApp')
    expect(start).toBeGreaterThan(-1)
    const block = MAIN.slice(start, MAIN.indexOf('createWindow()', start))
    expect(block).toContain('await ensureDevRendererCacheCleared()')
  })

  it('打包后的本地页面不走这步清缓存', () => {
    const packed = MAIN.slice(MAIN.indexOf('mainWindow.loadFile'))
    expect(packed.startsWith('mainWindow.loadFile')).toBe(true)
    expect(packed.slice(0, 180)).not.toContain('clearCache')
  })
})

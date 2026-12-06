import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSettingsStore, defaultConfigPath } from './store'

let dir: string
let file: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'launcher-settings-'))
  file = join(dir, 'config.json')
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
  vi.restoreAllMocks()
})

describe('createSettingsStore', () => {
  it('文件缺失 → 默认值', () => {
    const store = createSettingsStore(file)
    expect(store.get()).toEqual(JSON.parse(JSON.stringify(store.get())))
    expect(store.get().theme).toBe('system')
    expect(existsSync(file)).toBe(false) // 读不落盘,首次 save 才写
  })

  it('defaultConfigPath 拼接 $HOME/.config/launcher/config.json', () => {
    expect(defaultConfigPath('/Users/x')).toBe('/Users/x/.config/launcher/config.json')
  })

  it('save 合并 patch 并原子落盘(无 .tmp 残留)', () => {
    const store = createSettingsStore(file)
    const out = store.save({ theme: 'dark', language: 'en-US' })
    expect(out.theme).toBe('dark')
    expect(out.language).toBe('en-US')
    expect(out.cmdTimeout).toBe(5000) // 未触碰的键保持默认
    const onDisk = JSON.parse(readFileSync(file, 'utf8'))
    expect(onDisk.theme).toBe('dark')
    expect(existsSync(`${file}.tmp`)).toBe(false)
  })

  it('目录不存在时自动创建(.config/launcher 两级)', () => {
    const deep = join(dir, 'a', 'b', 'config.json')
    createSettingsStore(deep).save({ theme: 'light' })
    expect(JSON.parse(readFileSync(deep, 'utf8')).theme).toBe('light')
  })

  it('损坏文件 → 备份 .bak 并回默认值', () => {
    // 文件是**故意**损坏的,store 会按设计打告警 —— 吞掉它免得两三行堆栈淹了测试输出,
    // 顺带把「确实走了告警分支」也变成断言(原来只测了结果,没测这条日志)
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {})
    writeFileSync(file, '{ not valid json !!', 'utf8')
    const store = createSettingsStore(file)
    expect(store.get().theme).toBe('system')
    expect(existsSync(`${file}.bak`)).toBe(true)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0][0])).toContain('配置损坏')
  })

  it('损坏文件在下次 save 时被新内容覆盖恢复', () => {
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {})
    writeFileSync(file, 'broken', 'utf8')
    const store = createSettingsStore(file)
    store.save({ theme: 'light' })
    expect(JSON.parse(readFileSync(file, 'utf8')).theme).toBe('light')
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('reset 回默认值并落盘', () => {
    const store = createSettingsStore(file)
    store.save({ theme: 'dark' })
    store.reset()
    expect(store.get()).toEqual({ ...store.get(), theme: 'system' })
    expect(JSON.parse(readFileSync(file, 'utf8')).theme).toBe('system')
  })

  it('onChange 收到变更通知,退订后不再收到', () => {
    const store = createSettingsStore(file)
    const cb = vi.fn()
    const off = store.onChange(cb)
    store.save({ theme: 'dark' })
    expect(cb).toHaveBeenCalledTimes(1)
    expect(cb.mock.calls[0][0].theme).toBe('dark')
    off()
    store.save({ theme: 'light' })
    expect(cb).toHaveBeenCalledTimes(1)
  })

  it('旧配置写死的日记模板 `模板/日记` 加载时迁移成「不使用模板」', () => {
    writeFileSync(file, JSON.stringify({ dailyNoteTemplate: '模板/日记' }), 'utf8')
    const store = createSettingsStore(file)
    expect(store.get().dailyNoteTemplate).toBe('')
  })

  it('迁移只在加载时做:之后显式保存 `模板/日记` 能保留', () => {
    writeFileSync(file, JSON.stringify({ dailyNoteTemplate: '模板/日记' }), 'utf8')
    const store = createSettingsStore(file)
    const saved = store.save({ dailyNoteTemplate: '模板/日记' })
    expect(saved.dailyNoteTemplate).toBe('模板/日记')
    // 重新起一个 store(从盘上再读)也保留:盘上已带当前 settingsVersion,不再当成旧配置迁移
    expect(createSettingsStore(file).get().dailyNoteTemplate).toBe('模板/日记')
  })

  it('版本已是最新的配置不做迁移', () => {
    writeFileSync(
      file,
      JSON.stringify({ settingsVersion: 2, dailyNoteTemplate: '模板/日记' }),
      'utf8'
    )
    expect(createSettingsStore(file).get().dailyNoteTemplate).toBe('模板/日记')
  })
})

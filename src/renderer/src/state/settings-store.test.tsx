import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type LauncherSettings } from '@shared/settings'
import { accentTokens } from '@shared/accent-theme'
import { initSettingsFromMain, useSettingsStore } from './settings-store'

describe('settings-store 主题与主强调色副作用', () => {
  afterEach(() => {
    document.body.className = ''
    document.body.removeAttribute('style')
    document.documentElement.removeAttribute('style')
    useSettingsStore.setState({ settings: null })
  })

  it('切浅色/深色主题会立即切换 body.light-theme，并在浅色下仍把主强调色写到 body（不被 body.light-theme 覆盖）', () => {
    const setSettings = vi.fn(async (patch: Partial<LauncherSettings>) => ({ ...DEFAULT_SETTINGS, ...patch }))
    const launcher = {
      initialSettings: { ...DEFAULT_SETTINGS, theme: 'dark' as const, accentColor: 'sky' as const },
      setSettings,
      resetSettings: vi.fn(async () => ({ ...DEFAULT_SETTINGS })),
      onEvent: vi.fn(() => () => {})
    }
    ;(window as unknown as { launcher: typeof launcher }).launcher = launcher

    initSettingsFromMain()
    expect(document.body.classList.contains('light-theme')).toBe(false)
    expect(document.body.style.getPropertyValue('--accent')).toBe(accentTokens('sky', 'dark').accent)

    // 切浅色模式
    useSettingsStore.getState().set({ theme: 'light' })
    expect(document.body.classList.contains('light-theme')).toBe(true)
    expect(document.body.style.getPropertyValue('--accent')).toBe(accentTokens('sky', 'light').accent)

    // 浅色下切换主题色系为 teal，不仅强调色，画布 --bg 和字色 --text 也必须成套落到 document.body.style
    useSettingsStore.getState().set({ accentColor: 'teal' })
    expect(document.body.style.getPropertyValue('--accent')).toBe(accentTokens('teal', 'light').accent)
    expect(document.body.style.getPropertyValue('--accent-rgb')).toBe(accentTokens('teal', 'light').accentRgb)
    expect(document.body.style.getPropertyValue('--bg')).toBe(accentTokens('teal', 'light').bg)
    expect(document.body.style.getPropertyValue('--text')).toBe(accentTokens('teal', 'light').text)
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(document.documentElement.dataset.accent).toBe('teal')

    // 再切回深色模式，保留 teal 并自动切到深色档整套色值
    useSettingsStore.getState().set({ theme: 'dark' })
    expect(document.body.classList.contains('light-theme')).toBe(false)
    expect(document.body.style.getPropertyValue('--accent')).toBe(accentTokens('teal', 'dark').accent)
    expect(document.body.style.getPropertyValue('--bg')).toBe(accentTokens('teal', 'dark').bg)
    expect(document.body.style.getPropertyValue('--text')).toBe(accentTokens('teal', 'dark').text)
    expect(document.documentElement.dataset.theme).toBe('dark')
  })

  it('本地 settings 为 null（如 HMR 重载后）调 set 也不会静默丢弃，仍会落盘并切换主题', async () => {
    const saved: LauncherSettings = { ...DEFAULT_SETTINGS, theme: 'light', accentColor: 'azure' }
    const setSettings = vi.fn(async () => saved)
    ;(window as unknown as { launcher: unknown }).launcher = {
      initialSettings: DEFAULT_SETTINGS,
      setSettings,
      resetSettings: vi.fn(async () => DEFAULT_SETTINGS),
      onEvent: vi.fn(() => () => {})
    }

    useSettingsStore.setState({ settings: null })
    useSettingsStore.getState().set({ theme: 'light', accentColor: 'azure' })
    expect(setSettings).toHaveBeenCalledWith({ theme: 'light', accentColor: 'azure' })

    await vi.waitFor(() => {
      expect(document.body.classList.contains('light-theme')).toBe(true)
      expect(document.body.style.getPropertyValue('--accent')).toBe(accentTokens('azure', 'light').accent)
    })
  })
})

import { afterEach, describe, expect, it } from 'vitest'
import { applyQuietViewport, e2eQuiet, revealWithoutFocus, type QuietContents, type QuietWindow } from './e2e-quiet'

describe('端到端静默跑法', () => {
  const previous = process.env['LAUNCHER_E2E_QUIET']
  afterEach(() => {
    if (previous === undefined) delete process.env['LAUNCHER_E2E_QUIET']
    else process.env['LAUNCHER_E2E_QUIET'] = previous
  })

  it('只有精确的 1 才算静默', () => {
    delete process.env['LAUNCHER_E2E_QUIET']
    expect(e2eQuiet()).toBe(false)
    process.env['LAUNCHER_E2E_QUIET'] = '0'
    expect(e2eQuiet()).toBe(false)
    process.env['LAUNCHER_E2E_QUIET'] = '1'
    expect(e2eQuiet()).toBe(true)
  })

  it('露出时缩到 1×1、去阴影、全透明、点击穿透、不可聚焦,且不 focus', () => {
    const calls: string[] = []
    const target = fakeWindow(calls)
    revealWithoutFocus(target)
    expect(calls).toEqual([
      'min:1x1',
      'bounds:{"x":10,"y":20,"width":1,"height":1}',
      'shadow:false',
      'opacity:0',
      'ignore:true',
      'focusable:false',
      'showInactive'
    ])
    expect(calls).not.toContain('show')
    expect(calls).not.toContain('focus')
  })

  it('折叠和拖边按内容尺寸改布局视口,不改外框', async () => {
    const sent: { method: string; params?: object }[] = []
    const contents: QuietContents = {
      isDestroyed: () => false,
      debugger: {
        isAttached: () => false,
        attach: (protocol) => sent.push({ method: `attach:${protocol}` }),
        sendCommand: async (method, params) => {
          sent.push({ method, params })
        }
      }
    }
    await applyQuietViewport(contents, 420.4, 31.6)
    expect(sent).toEqual([
      { method: 'attach:1.3' },
      {
        method: 'Emulation.setDeviceMetricsOverride',
        params: { width: 420, height: 32, deviceScaleFactor: 1, mobile: false }
      }
    ])
  })

  it('已销毁的窗口什么都不做', () => {
    const target = fakeWindow([])
    target.isDestroyed = () => true
    expect(() => revealWithoutFocus(target)).not.toThrow()
  })
})

function fakeWindow(calls: string[]): QuietWindow & {
  isDestroyed: QuietWindow['isDestroyed']
} {
  return {
    isDestroyed: () => false,
    getBounds: () => ({ x: 10, y: 20, width: 1200, height: 800 }),
    setMinimumSize: (width, height) => calls.push(`min:${width}x${height}`),
    setBounds: (bounds) => calls.push(`bounds:${JSON.stringify(bounds)}`),
    setHasShadow: (hasShadow) => calls.push(`shadow:${hasShadow}`),
    setOpacity: (opacity) => calls.push(`opacity:${opacity}`),
    setIgnoreMouseEvents: (ignore) => calls.push(`ignore:${ignore}`),
    setFocusable: (focusable) => calls.push(`focusable:${focusable}`),
    showInactive: () => calls.push('showInactive')
  }
}

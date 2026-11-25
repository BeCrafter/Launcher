import { fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installLauncherStub, mockLauncher } from '../../test/launcher-stub'
import { QuickNoteOpacitySlider } from './QuickNoteOpacitySlider'

// rAF 由测试手动推进,才能断言「同一帧只发一条」和「pointerup 早于帧」
let frames: FrameRequestCallback[] = []

beforeEach(() => {
  frames = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    frames.push(cb)
    return frames.length
  })
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function runFrame(): void {
  const queued = frames
  frames = []
  for (const cb of queued) cb(0)
}

function setup(value = 1) {
  installLauncherStub({ quickNote: { setChrome: vi.fn() } })
  const onPreview = vi.fn()
  const onCommit = vi.fn()
  const view = render(<QuickNoteOpacitySlider value={value} onPreview={onPreview} onCommit={onCommit} />)
  const input = view.container.querySelector('input') as HTMLInputElement
  return { onPreview, onCommit, view, input }
}

function chrome(): ReturnType<typeof vi.fn> {
  return mockLauncher().quickNote.setChrome as unknown as ReturnType<typeof vi.fn>
}

describe('QuickNoteOpacitySlider', () => {
  it('拖动事件本身不发消息,合到下一帧才发一次', () => {
    const { onPreview, onCommit, input } = setup()
    expect(input.getAttribute('step')).toBe('0.01')

    fireEvent.input(input, { target: { value: '0.8' } })
    expect(chrome()).not.toHaveBeenCalled()

    runFrame()
    expect(chrome()).toHaveBeenCalledTimes(1)
    expect(chrome()).toHaveBeenCalledWith({ opacity: 0.8 })
    expect(onPreview).toHaveBeenCalledWith(0.8)
    expect(onCommit).not.toHaveBeenCalled()
  })

  it('同一帧多个 input 只发最后一个,并按两位小数取整', () => {
    const { input } = setup()

    fireEvent.input(input, { target: { value: '0.7' } })
    fireEvent.input(input, { target: { value: '0.53' } })
    fireEvent.input(input, { target: { value: '0.505' } })
    runFrame()

    expect(chrome()).toHaveBeenCalledTimes(1)
    expect(chrome()).toHaveBeenCalledWith({ opacity: 0.51 })
  })

  it('pointerup 早于 rAF:同步补发最后一帧,只提交一次', () => {
    const { onCommit, input } = setup()

    fireEvent.input(input, { target: { value: '0.47' } })
    fireEvent.pointerUp(input)

    expect(chrome()).toHaveBeenCalledWith({ opacity: 0.47 })
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(onCommit).toHaveBeenCalledWith(0.47)

    runFrame()
    fireEvent.blur(input)
    expect(onCommit).toHaveBeenCalledTimes(1)
  })

  it('面板关掉导致卸载时,未提交的拖动补发并提交', () => {
    const { view, onCommit, input } = setup()

    fireEvent.input(input, { target: { value: '0.49' } })
    view.unmount()

    expect(chrome()).toHaveBeenCalledWith({ opacity: 0.49 })
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(onCommit).toHaveBeenCalledWith(0.49)
  })

  it('没有值变化时 keyup 不提交', () => {
    const { onCommit, input } = setup()

    fireEvent.keyUp(input)
    expect(onCommit).not.toHaveBeenCalled()

    fireEvent.input(input, { target: { value: '0.6' } })
    fireEvent.keyUp(input)
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(onCommit).toHaveBeenCalledWith(0.6)
  })

  it('空闲时外部值同步到滑块,拖动中不抢', () => {
    installLauncherStub({ quickNote: { setChrome: vi.fn() } })
    const onPreview = vi.fn()
    const onCommit = vi.fn()
    const view = render(<QuickNoteOpacitySlider value={1} onPreview={onPreview} onCommit={onCommit} />)
    const input = view.container.querySelector('input') as HTMLInputElement

    view.rerender(<QuickNoteOpacitySlider value={0.8} onPreview={onPreview} onCommit={onCommit} />)
    expect(input.value).toBe('0.8')

    fireEvent.input(input, { target: { value: '0.6' } })
    view.rerender(<QuickNoteOpacitySlider value={0.9} onPreview={onPreview} onCommit={onCommit} />)
    expect(input.value).toBe('0.6')
  })
})

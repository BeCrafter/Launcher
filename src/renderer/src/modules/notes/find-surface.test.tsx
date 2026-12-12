import { describe, expect, it, vi } from 'vitest'
import { createRef } from 'react'
import { DEFAULT_FIND_OPTIONS, findMatches } from '../../lib/note-find'
import { createFindSurface, sanitizeRenderedSelection, type FindSurface } from './find-surface'
import type { NoteEditorHandle } from './NoteEditor'
import type { MilkdownHost } from './milkdown/host'

function fakeHandle(): NoteEditorHandle {
  return {
    selectionText: () => '选中',
    selectionOffset: () => 4,
    currentBody: () => 'alpha beta',
    setFindHighlights: vi.fn(),
    revealFindMatch: vi.fn(),
    clearFindMatches: vi.fn(),
    replaceFindMatch: vi.fn(),
    replaceFindAll: vi.fn()
  } as unknown as NoteEditorHandle
}

function mount(html: string): HTMLElement {
  document.body.innerHTML = html
  return document.body.firstElementChild as HTMLElement
}

class MemoryHighlight {
  readonly ranges: Range[]
  constructor(...ranges: Range[]) {
    this.ranges = ranges
  }
  get size(): number {
    return this.ranges.length
  }
}

describe('sanitizeRenderedSelection', () => {
  it('去掉哨兵和紧贴的槽位号', () => {
    expect(sanitizeRenderedSelection('粗m0体')).toBe('粗体')
    expect(sanitizeRenderedSelection('')).toBe('')
  })
})

describe('编辑 / 分栏', () => {
  it('show、reveal、clear、替换和 flush 都落到编辑器句柄', async () => {
    const handle = fakeHandle()
    const handleRef = createRef<NoteEditorHandle | null>()
    handleRef.current = handle
    const surface = createFindSurface({
      mode: 'edit',
      handleRef,
      root: () => null,
      host: () => null
    })
    surface.show('alpha', [{ from: 0, to: 5 }], 0, 'alpha', DEFAULT_FIND_OPTIONS)
    expect(handle.setFindHighlights).toHaveBeenCalledWith([{ from: 0, to: 5 }], 0)
    surface.reveal('alpha', { from: 0, to: 5 })
    expect(handle.revealFindMatch).toHaveBeenCalledWith(0, 5)
    surface.replaceOne(0, 5, 'beta', { from: 6, to: 10 })
    expect(handle.replaceFindMatch).toHaveBeenCalledWith(0, 5, 'beta', { from: 6, to: 10 })
    surface.replaceAll([{ from: 0, to: 5, insert: 'beta' }])
    expect(handle.replaceFindAll).toHaveBeenCalledWith([{ from: 0, to: 5, insert: 'beta' }])
    surface.clear()
    expect(handle.clearFindMatches).toHaveBeenCalledOnce()
    await expect(surface.flush()).resolves.toBe('alpha beta')
    expect(surface.selectionText()).toBe('选中')
    expect(surface.selectionOffset()).toBe(4)
  })
})

describe('预览', () => {
  it('show 注册配对的 Range,reveal 滚动,clear 两边都清', async () => {
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      frames.push(cb)
      return frames.length
    })
    const root = mount('<div class="notes-preview-body"><p data-line="0">alpha</p><p data-line="1">beta</p></div>')
    const scrolled: Element[] = []
    for (const node of root.querySelectorAll('p')) node.scrollIntoView = vi.fn(() => scrolled.push(node))
    const store = new Map<string, MemoryHighlight>()
    const highlights = {
      ctor: MemoryHighlight,
      registry: {
        set: (name: string, highlight: { size: number }) => store.set(name, highlight as MemoryHighlight),
        delete: (name: string) => store.delete(name)
      }
    }
    const handle = fakeHandle()
    const handleRef = createRef<NoteEditorHandle | null>()
    handleRef.current = handle
    const surface = createFindSurface({
      mode: 'preview',
      handleRef,
      root: () => root,
      host: () => null,
      highlights
    })
    const body = 'alpha\nbeta'
    const options = { ...DEFAULT_FIND_OPTIONS, regex: false }
    const matches = findMatches(body, 'a', options).matches
    const inBeta = matches.findIndex((match) => match.from >= body.indexOf('beta'))
    surface.show(body, matches, inBeta, 'a', options)
    for (const frame of frames) frame(0)
    expect(store.get('notes-find-match')?.ranges.map((range) => range.toString())).toEqual(['a', 'a', 'a'])
    expect(store.get('notes-find-active')?.ranges.map((range) => range.toString())).toEqual(['a'])

    const beta = matches[inBeta]
    if (beta === undefined) throw new Error('beta 里应该有一处 a')
    surface.reveal(body, beta)
    expect(scrolled.map((node) => node.textContent)).toEqual(['beta'])

    surface.clear()
    expect(store.size).toBe(0)
    expect(handle.clearFindMatches).toHaveBeenCalledOnce()
  })

  it('选区里的哨兵不算查询词', () => {
    const root = mount('<div class="notes-preview-body"><p data-line="0">m0</p></div>')
    const text = root.querySelector('p')?.firstChild
    expect(text).toBeInstanceOf(Text)
    const range = document.createRange()
    range.setStart(text as Text, 0)
    range.setEnd(text as Text, (text as Text).data.length)
    const selection = document.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    const handleRef = createRef<NoteEditorHandle | null>()
    const surface: FindSurface = createFindSurface({
      mode: 'preview',
      handleRef,
      root: () => root,
      host: () => null
    })
    expect(surface.selectionText()).toBe('')
  })
})

describe('实时', () => {
  it('没有编辑器时 reveal 不抛,flush 等写回落定', async () => {
    const root = mount('<div class="ProseMirror"><p>alpha</p></div>')
    const handle = fakeHandle()
    const handleRef = createRef<NoteEditorHandle | null>()
    handleRef.current = handle
    let pending = true
    const gate: { release: (() => void) | null } = { release: null }
    const host = {
      pendingWrite: () => pending,
      whenIdle: () =>
        new Promise<void>((resolve) => {
          gate.release = () => {
            pending = false
            resolve()
          }
        }),
      revealSourceLine: vi.fn()
    } as unknown as MilkdownHost
    const surface = createFindSurface({
      mode: 'live',
      handleRef,
      root: () => root,
      host: () => host
    })
    expect(() => surface.reveal('alpha', { from: 0, to: 5 })).not.toThrow()
    const flushed = surface.flush()
    gate.release?.()
    await expect(flushed).resolves.toBe('alpha beta')
  })
})

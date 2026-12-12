// 查找面板对谁说话。
//
// 编辑 / 分栏把高亮画在 CodeMirror 上，和以前一样。
// 预览 / 实时的源码区是藏起来的：匹配和替换仍走那份源文，
// 底色铺在排好版的正文上。面板本身不关心是哪一档。

import type { RefObject } from 'react'
import {
  alignByLine,
  clearHighlights,
  collectGroups,
  lineOfOffset,
  paintHighlights,
  renderedMatches,
  revealRange,
  revealSourceLine,
  type HighlightCtor,
  type HighlightRegistry,
  type RenderedGroup,
  type RenderedMatch
} from '../../lib/dom-find'
import type { FindMatch, FindOptions } from '../../lib/note-find'
import type { NoteEditorHandle } from './NoteEditor'
import type { MilkdownHost } from './milkdown/host'
import { sourceLineAt } from './milkdown/source-edit'
import { editorViewCtx } from '@milkdown/kit/core'

export interface FindSurface {
  /** 单行、非空、不太长的选区；没有就返回空串，面板沿用上一次的查询词。 */
  selectionText(): string
  /** 打开时从哪一处匹配开始。预览 / 实时没有可见选区时返回 0。 */
  selectionOffset(): number
  show(body: string, matches: readonly FindMatch[], active: number, query: string, options: FindOptions): void
  reveal(body: string, match: FindMatch): void
  clear(): void
  /** 实时档先等未落地的写回，再返回隐藏编辑器的当前正文。 */
  flush(): Promise<string>
  replaceOne(from: number, to: number, insert: string, next: FindMatch | undefined): void
  replaceAll(changes: readonly { from: number; to: number; insert: string }[]): void
}

export interface FindSurfaceOptions {
  mode: 'split' | 'edit' | 'preview' | 'live'
  handleRef: RefObject<NoteEditorHandle | null>
  /** 排好版的正文根。编辑 / 分栏用不到。 */
  root: () => HTMLElement | null
  host: () => MilkdownHost | null
  /** 测试注入。缺省时用浏览器的 CSS Custom Highlight。 */
  highlights?: { registry: HighlightRegistry; ctor: HighlightCtor } | null
}

const SOURCE_MARK = ''

/** 去掉实时档藏在字形两侧的哨兵和槽位号。 */
export function sanitizeRenderedSelection(text: string): string {
  return text.replace(new RegExp(`${SOURCE_MARK}m?\\d*`, 'g'), '')
}

function browserHighlight(): { registry: HighlightRegistry; ctor: HighlightCtor } | null {
  const css = (globalThis as { CSS?: { highlights?: HighlightRegistry } }).CSS
  const ctor = (globalThis as { Highlight?: HighlightCtor }).Highlight
  if (css?.highlights === undefined || ctor === undefined) return null
  return { registry: css.highlights, ctor }
}

/** 编辑 / 分栏：全部转给现有的编辑器句柄。 */
function editorSurface(handleRef: RefObject<NoteEditorHandle | null>): FindSurface {
  return {
    selectionText: () => handleRef.current?.selectionText() ?? '',
    selectionOffset: () => handleRef.current?.selectionOffset() ?? 0,
    show: (_body, matches, active) => handleRef.current?.setFindHighlights(matches, active),
    reveal: (_body, match) => handleRef.current?.revealFindMatch(match.from, match.to),
    clear: () => handleRef.current?.clearFindMatches(),
    flush: () => Promise.resolve(handleRef.current?.currentBody() ?? ''),
    replaceOne: (from, to, insert, next) => handleRef.current?.replaceFindMatch(from, to, insert, next),
    replaceAll: (changes) => handleRef.current?.replaceFindAll(changes)
  }
}

interface Paint {
  body: string
  matches: readonly FindMatch[]
  active: number
  query: string
  options: FindOptions
}

/** 预览 / 实时：替换走隐藏的 CodeMirror，底色铺在渲染根上。 */
function renderedSurface(options: FindSurfaceOptions): FindSurface {
  let groups: RenderedGroup[] | null = null
  let groupedFor: { root: HTMLElement; body: string } | null = null
  let paired: (RenderedMatch | null)[] = []
  let frame = 0
  let pending: Paint | null = null

  const lineOfNode = (node: Node): number | null => {
    if (options.mode !== 'live') return null
    const host = options.host()
    if (host === null) return null
    try {
      return host.editor().action((ctx) => {
        const view = ctx.get(editorViewCtx)
        const pos = view.posAtDOM(node, 0)
        const body = options.handleRef.current?.currentBody() ?? ''
        return sourceLineAt(view.state.doc, body.split('\n'), pos)
      })
    } catch {
      return null
    }
  }

  const groupsOf = (root: HTMLElement, body: string): RenderedGroup[] => {
    if (groups !== null && groupedFor?.root === root && groupedFor.body === body) return groups
    groups = collectGroups(root, options.mode === 'live' ? lineOfNode : undefined)
    groupedFor = { root, body }
    return groups
  }

  const paintNow = (paint: Paint): void => {
    const root = options.root()
    const api = options.highlights === undefined ? browserHighlight() : options.highlights
    if (root === null || paint.query === '') {
      paired = []
      clearHighlights(api?.registry ?? null)
      return
    }
    const found = renderedMatches(groupsOf(root, paint.body), paint.query, paint.options)
    paired = alignByLine(paint.body, paint.matches, found)
    paintHighlights(paired, paint.active, api?.registry ?? null, api?.ctor ?? null)
  }

  const schedule = (paint: Paint): void => {
    pending = paint
    const ticket = ++frame
    requestAnimationFrame(() => {
      if (ticket !== frame || pending === null) return
      const next = pending
      pending = null
      paintNow(next)
    })
  }

  const selection = (): { text: string; node: Node } | null => {
    const root = options.root()
    const doc = root?.ownerDocument
    const picked = doc?.getSelection() ?? null
    if (root === null || picked === null || picked.isCollapsed || picked.rangeCount === 0) return null
    const range = picked.getRangeAt(0)
    if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null
    const text = sanitizeRenderedSelection(picked.toString())
    if (text === '' || text.includes('\n') || text.length > 200) return null
    return { text, node: range.startContainer }
  }

  return {
    selectionText: () => selection()?.text ?? '',
    selectionOffset: () => {
      const picked = selection()
      const root = options.root()
      if (picked === null || root === null) return 0
      const body = options.handleRef.current?.currentBody() ?? ''
      const host = picked.node instanceof Element ? picked.node : picked.node.parentElement
      const anchored = host?.closest('[data-line]')
      const raw = anchored instanceof HTMLElement ? anchored.getAttribute('data-line') : null
      const parsed = raw === null ? NaN : Number(raw)
      const line = Number.isInteger(parsed) ? parsed : lineOfNode(host ?? picked.node)
      if (line === null) return 0
      let offset = 0
      for (let i = 0; i < line && offset < body.length; i += 1) {
        const next = body.indexOf('\n', offset)
        if (next === -1) return 0
        offset = next + 1
      }
      return offset
    },
    show: (body, matches, active, query, optionsOf) => {
      schedule({ body, matches, active, query, options: optionsOf })
    },
    reveal: (body, match) => {
      const line = lineOfOffset(body, match.from)
      const index = paired.findIndex(
        (item) => item !== null && item.line === line && item.text === body.slice(match.from, match.to)
      )
      if (revealRange(index === -1 ? null : paired[index]?.range ?? null)) return
      const root = options.root()
      if (options.mode === 'live') {
        const host = options.host()
        if (host !== null) {
          host.revealSourceLine(line)
          return
        }
      }
      if (root !== null) revealSourceLine(root, line)
    },
    clear: () => {
      frame += 1
      pending = null
      paired = []
      groups = null
      groupedFor = null
      const api = options.highlights === undefined ? browserHighlight() : options.highlights
      clearHighlights(api?.registry ?? null)
      options.handleRef.current?.clearFindMatches()
    },
    flush: async () => {
      if (options.mode === 'live') await options.host()?.whenIdle()
      return options.handleRef.current?.currentBody() ?? ''
    },
    replaceOne: (from, to, insert, next) => {
      groups = null
      options.handleRef.current?.replaceFindMatch(from, to, insert, next)
    },
    replaceAll: (changes) => {
      groups = null
      options.handleRef.current?.replaceFindAll(changes)
    }
  }
}

export function createFindSurface(options: FindSurfaceOptions): FindSurface {
  if (options.mode === 'edit' || options.mode === 'split') return editorSurface(options.handleRef)
  return renderedSurface(options)
}

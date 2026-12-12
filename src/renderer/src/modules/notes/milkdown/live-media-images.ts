// 实时档里的行内图片也要能和预览一样拖角柄改宽。
//
// 预览把每张图包在 `.md-media-box` 里（带描边和右下角柄），但实时档此前只有
// 「整段只有一张图」的段落会换成预览 widget；图夹在文字、列表或标题里时，
// 直接就是一颗 `<img>`，没有媒体盒子，也就没有角柄。
//
// 这里给 image 节点挂一个节点视图：盒子、角柄、拖拽都复用预览那套 CSS 和
// 尺寸算法，拖完把 `|宽` 写回节点 alt，再经 Milkdown 的整篇写回落进源码。

import type { Node as ProseNode } from '@milkdown/prose/model'
import type { EditorView, NodeView } from '@milkdown/prose/view'
import {
  clampMediaSize,
  joinMediaSize,
  mediaStyle,
  splitMediaSize
} from '../../../lib/note-media-size'

export function createMediaImageView(
  node: ProseNode,
  view: EditorView,
  getPos: () => number | undefined,
  resolveImage?: (src: string) => string | null
): NodeView {
  return new MediaImageView(node, view, getPos, resolveImage)
}

class MediaImageView implements NodeView {
  readonly dom: HTMLSpanElement
  private node: ProseNode
  private readonly view: EditorView
  private readonly getPos: () => number | undefined
  private readonly resolveImage?: (src: string) => string | null
  private readonly img: HTMLImageElement
  private readonly handle: HTMLSpanElement
  private cleanupDrag: (() => void) | null = null

  constructor(
    node: ProseNode,
    view: EditorView,
    getPos: () => number | undefined,
    resolveImage?: (src: string) => string | null
  ) {
    this.node = node
    this.view = view
    this.getPos = getPos
    this.resolveImage = resolveImage

    this.dom = document.createElement('span')
    this.dom.className = 'md-media-box resizable'
    this.dom.dataset.kind = 'image'
    // 图片节点在 schema 里是 draggable 的，ProseMirror 会把 draggable="true" 安到
    // 节点视图的外层 span 上。浏览器一按就想开始 HTML5 拖拽，正在拖的角柄会被
    // 这次原生拖拽打断 —— 表现是「拖的时候图缩了，一松手又弹回去」。
    this.dom.draggable = false

    this.img = document.createElement('img')
    this.img.className = 'md-img'
    this.img.referrerPolicy = 'no-referrer'
    this.img.draggable = false

    this.handle = document.createElement('span')
    this.handle.className = 'md-resize-handle'
    this.handle.setAttribute('role', 'slider')
    this.handle.setAttribute('aria-label', '调整大小')
    this.handle.addEventListener('pointerdown', this.startDrag)

    this.dom.append(this.img, this.handle)
    this.render()
  }

  update(node: ProseNode): boolean {
    if (node.type !== this.node.type) return false
    this.node = node
    this.render()
    return true
  }

  // 角柄和图片都归这个视图管：不让 ProseMirror 把点击、拖拽再处理一遍。
  // 图片的点击仍会被笔记视图的捕获监听接住，照常打开全屏查看。
  stopEvent(): boolean {
    return true
  }

  ignoreMutation(): boolean {
    return true
  }

  destroy(): void {
    this.cleanupDrag?.()
    this.handle.removeEventListener('pointerdown', this.startDrag)
  }

  private sizeOf(): { alt: string; width: number | null; height: number | null } {
    return splitMediaSize(String(this.node.attrs.alt ?? ''))
  }

  private render(): void {
    const src = String(this.node.attrs.src ?? '')
    const parsed = this.sizeOf()
    const resolved = this.resolveImage?.(src) ?? null
    if (resolved !== null) this.img.src = resolved
    else this.img.src = src
    this.img.alt = parsed.alt
    const title = String(this.node.attrs.title ?? '')
    if (title !== '') this.img.title = title
    else this.img.removeAttribute('title')

    const style = mediaStyle({ width: parsed.width, height: parsed.height })
    this.img.style.width = style?.width ?? ''
    this.img.style.height = style?.height ?? ''
    this.img.style.maxWidth = style?.maxWidth ?? ''
    this.dom.classList.toggle('sized', style !== undefined)
  }

  private commit(width: number, height: number | null): void {
    const pos = this.getPos()
    if (pos === undefined) return
    const parsed = this.sizeOf()
    this.view.dispatch(
      this.view.state.tr.setNodeMarkup(pos, undefined, {
        ...this.node.attrs,
        alt: joinMediaSize(parsed.alt, { width, height })
      })
    )
    this.view.focus()
  }

  private readonly startDrag = (event: PointerEvent): void => {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    this.cleanupDrag?.()

    const parsed = this.sizeOf()
    const rect = this.img.getBoundingClientRect()
    const startW = rect.width
    const startH = rect.height
    if (startW <= 0) return

    const startX = event.clientX
    let moved = false
    let lastDx = 0
    this.dom.classList.add('dragging')

    const onMove = (ev: PointerEvent): void => {
      lastDx = ev.clientX - startX
      if (Math.abs(lastDx) > 3) moved = true
      const width = clampMediaSize(startW + lastDx)
      // 有固有宽高比：只改宽，高按比例跟着；源码里本来就写了高就一起改。
      const height =
        parsed.height !== null && startW > 0
          ? clampMediaSize((startH * width) / startW)
          : null
      this.img.style.width = `${width}px`
      this.img.style.maxWidth = 'none'
      this.img.style.height = height === null ? '' : `${height}px`
    }

    const cleanup = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      this.cleanupDrag = null
    }

    const onUp = (): void => {
      cleanup()
      this.dom.classList.remove('dragging')
      if (!moved) return
      const width = clampMediaSize(startW + lastDx)
      const height =
        parsed.height !== null && startW > 0
          ? clampMediaSize((startH * width) / startW)
          : null
      this.commit(width, height)
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    this.cleanupDrag = () => {
      cleanup()
      this.dom.classList.remove('dragging')
    }
  }
}

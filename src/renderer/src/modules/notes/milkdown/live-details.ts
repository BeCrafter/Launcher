// 折叠块在实时档里是真正可编辑的节点：标题是一行输入框，正文是节点的
// ProseMirror 内容。以前它整段交给预览画成只读块，标题选不中、正文也改不了。
//
// 源码里的 `<details>` / `<summary>` 在解析前收成一个 `details_block` mdast 节点
// （见 source-schema.ts 的 remark 插件），写回时再由同名处理器摊回 HTML。
// 折叠状态（`<details open>`）存在节点属性上，点标题前的三角会写回源码。

import type { Ctx } from '@milkdown/kit/ctx'
import type { Editor } from '@milkdown/kit/core'
import { editorViewCtx } from '@milkdown/kit/core'
import { $nodeSchema, $prose } from '@milkdown/kit/utils'
import { Plugin } from '@milkdown/prose/state'
import { Selection, TextSelection } from '@milkdown/prose/state'
import type { Node as ProseNode } from '@milkdown/prose/model'
import type { EditorView, NodeView } from '@milkdown/prose/view'
import { t } from '../../../i18n'
import { createMediaImageView } from './live-media-images'

export const DETAILS_BLOCK = 'details_block'
/** mdast 里的节点名。解析 / 写回两侧都用它对齐。 */
export const DETAILS_MARKDOWN = 'detailsBlock'

/**
 * 折叠块。正文是任意块（`block+`），标题存在属性上 —— 标题不是块内容，
 * 放进文档里会让「第几块、块内第几个字」的源码映射多出一行。
 */
export const detailsSchema = $nodeSchema(DETAILS_BLOCK, (_ctx: Ctx) => ({
  content: 'block+',
  group: 'block',
  defining: true,
  attrs: {
    summary: { default: '' },
    open: { default: false }
  },
  parseDOM: [{ tag: 'div.md-live-details' }],
  toDOM: (node: ProseNode) => [
    'div',
    { class: 'md-details md-live-details', 'data-open': node.attrs.open ? 'true' : 'false' },
    0
  ],
  parseMarkdown: {
    match: (node: { type: string }) => node.type === DETAILS_MARKDOWN,
    runner: (state, node, type) => {
      const data = node as unknown as { summary?: unknown; open?: unknown; children?: unknown[] }
      const children = data.children ?? []
      state
        .openNode(type, {
          summary: typeof data.summary === 'string' ? data.summary : '',
          open: data.open === true
        })
        .next(
          (children.length > 0
            ? children
            : [{ type: 'paragraph', children: [] }]) as Parameters<typeof state.next>[0]
        )
        .closeNode()
    }
  },
  toMarkdown: {
    match: (node) => node.type.name === DETAILS_BLOCK,
    runner: (state, node) => {
      state
        .openNode(DETAILS_MARKDOWN, undefined, {
          summary: String(node.attrs.summary ?? ''),
          open: node.attrs.open === true
        })
        .next(node.content)
        .closeNode()
    }
  }
}))

/**
 * 节点视图。标题是自己的一行 `<input>`：点击就能框选、打字、整行替换 ——
 * 以前用选区守卫拦着只读块，标题根本选不中。
 *
 * `stopEvent` / `ignoreMutation` 把标题这一层从 ProseMirror 手里拿走，
 * 正文的 `contentDOM` 仍交给编辑器，回车、换行、块插入都是原生行为。
 */
class DetailsView implements NodeView {
  dom: HTMLElement
  contentDOM: HTMLElement
  private node: ProseNode
  private readonly view: EditorView
  private readonly getPos: () => number | undefined
  private readonly head: HTMLElement
  private readonly title: HTMLInputElement

  constructor(node: ProseNode, view: EditorView, getPos: () => number | undefined) {
    this.node = node
    this.view = view
    this.getPos = getPos

    this.dom = document.createElement('div')
    this.dom.className = 'md-details md-live-details'
    this.dom.dataset.liveDetails = ''

    this.head = document.createElement('div')
    this.head.className = 'md-summary md-live-details-head'
    this.head.contentEditable = 'false'

    this.title = document.createElement('input')
    this.title.type = 'text'
    this.title.className = 'md-live-details-title'
    this.title.spellcheck = false
    this.title.value = String(node.attrs.summary ?? '')
    this.title.placeholder = t('notes.details.title')
    this.title.setAttribute('aria-label', t('notes.details.title'))
    this.title.addEventListener('input', () => this.commitTitle())
    this.title.addEventListener('keydown', (event) => this.onTitleKey(event))

    this.head.append(this.title)
    this.head.addEventListener('click', (event) => {
      // 点标题是编辑，点标题前后的三角才是折叠。
      if (event.target === this.title) return
      this.setOpen(!this.isOpen())
    })

    this.contentDOM = document.createElement('div')
    this.contentDOM.className = 'md-details-body md-live-details-body'

    this.dom.append(this.head, this.contentDOM)
    this.syncOpen()
  }

  update(node: ProseNode): boolean {
    if (node.type !== this.node.type) return false
    this.node = node
    const summary = String(node.attrs.summary ?? '')
    // 正在标题里打字时不要把属性回写进输入框 —— 那会把光标推到行首。
    if (this.title.ownerDocument.activeElement !== this.title && this.title.value !== summary) {
      this.title.value = summary
    }
    this.syncOpen()
    return true
  }

  stopEvent(event: Event): boolean {
    const target = event.target
    return !(target instanceof Node && this.contentDOM.contains(target))
  }

  ignoreMutation(mutation: { target: Node }): boolean {
    return !this.contentDOM.contains(mutation.target)
  }

  destroy(): void {
    this.head.replaceChildren()
  }

  selectNode(): void {
    this.dom.classList.add('md-live-details-selected')
  }

  deselectNode(): void {
    this.dom.classList.remove('md-live-details-selected')
  }

  private isOpen(): boolean {
    return this.node.attrs.open === true
  }

  private syncOpen(): void {
    const open = this.isOpen()
    if (open) this.dom.setAttribute('open', '')
    else this.dom.removeAttribute('open')
    this.head.setAttribute('aria-expanded', open ? 'true' : 'false')
    this.title.placeholder = t('notes.details.title')
  }

  private setOpen(open: boolean): void {
    if (open === this.isOpen()) return
    const pos = this.getPos()
    if (pos === undefined) return
    let tr = this.view.state.tr.setNodeMarkup(pos, undefined, { ...this.node.attrs, open })
    if (!open) {
      const { from, to } = this.view.state.selection
      const end = pos + this.node.nodeSize
      // 收起来后正文被 display:none 藏住，光标不能留在里面。
      if (from >= pos && to <= end) {
        tr = tr.setSelection(TextSelection.near(tr.doc.resolve(end)))
      }
    }
    this.view.dispatch(tr)
    this.syncOpen()
  }

  private commitTitle(): void {
    const pos = this.getPos()
    if (pos === undefined) return
    const summary = this.title.value
    if (summary === String(this.node.attrs.summary ?? '')) return
    this.view.dispatch(
      this.view.state.tr.setNodeMarkup(pos, undefined, { ...this.node.attrs, summary })
    )
  }

  /** 标题里按回车 / 下箭头去正文；Esc 回到正文开头，不困在标题里。 */
  private onTitleKey(event: KeyboardEvent): void {
    if (event.key !== 'Enter' && event.key !== 'ArrowDown' && event.key !== 'Escape') return
    const pos = this.getPos()
    if (pos === undefined) return
    event.preventDefault()
    const inside = Selection.near(this.view.state.doc.resolve(pos + 1), 1)
    this.view.dispatch(this.view.state.tr.setSelection(inside))
    this.view.focus()
  }
}

/** 把节点视图挂到 schema 上。图片顺便换成可缩放的媒体盒子。 */
export function detailsViewPlugin(
  resolveImage?: (src: string) => string | null
): ReturnType<typeof $prose> {
  return $prose(
    () =>
      new Plugin({
        props: {
          nodeViews: {
            [DETAILS_BLOCK]: (node, view, getPos) => new DetailsView(node, view, getPos),
            image: (node, view, getPos) =>
              createMediaImageView(node, view, getPos, resolveImage)
          }
        }
      })
  )
}

/**
 * 底栏「折叠块」：插一个空的折叠块，光标停在标题上。
 *
 * 从前插的是带「标题 / 内容」的整段文字，用户得先把预置文字删掉；
 * 现在标题和正文都是空的，写什么就是什么。
 */
export function insertDetails(editor: Editor | null): boolean {
  if (editor === null) return false
  return editor.action((ctx) => {
    const view = ctx.get(editorViewCtx)
    const type = view.state.schema.nodes[DETAILS_BLOCK]
    const paragraph = view.state.schema.nodes.paragraph
    if (type === undefined || paragraph === undefined) return false
    const node = type.create({ summary: '', open: true }, paragraph.create())
    const { from } = view.state.selection
    const $from = view.state.doc.resolve(from)
    // 插在当前块后面，而不是当前顶层块后面：光标在折叠块 / 引用 / 列表里时，
    // after(1) 是顶层那一块之后，会把新的折叠块甩到容器外面。
    const at = $from.depth > 0 ? $from.after($from.depth) : from
    const tr = view.state.tr.insert(at, node)
    view.dispatch(tr.scrollIntoView())
    // 插完立刻能写标题；标题为空时「插入即输入」。
    requestAnimationFrame(() => {
      try {
        if (!view.dom.isConnected) return
        if (view.state.doc.nodeAt(at)?.type.name !== DETAILS_BLOCK) return
        const dom = view.nodeDOM(at)
        const input =
          dom instanceof HTMLElement ? dom.querySelector<HTMLInputElement>('.md-live-details-title') : null
        if (input !== null) {
          input.focus()
          input.select()
        }
      } catch {
        // 编辑器已经拆了，或者文档被别处替换过；没有标题可聚焦。
      }
    })
    return true
  })
}

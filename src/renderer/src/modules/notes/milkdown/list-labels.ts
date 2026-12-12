// 有序列表的标记层：数字按源码里的写法（十进制 / 字母 / 罗马），
// 写回后源码重排，这里再按新源码重算 —— 和预览、源码档是同一套解析。
//
// Crepe 自带的 `syncListOrderPlugin` 只写 `1. 2. 3.`，看不到层级，
// 嵌套的有序列表在实时档里会和预览对不上。这里把它换掉（host.ts 里 remove）。
// 标记只存在 attrs.label，不写进 Markdown。
//
// 源码里的列表项与文档里的 list_item 按深度优先顺序一一对应，源码标记决定
// 这一项画成什么（预览就是这么读的）。数量对不上（编辑器里刚拆过块、源码还没
// 写回）时，退回按有序上级个数推算，等写回后那次重算再对齐。
//
// 节点的 update 只在内容或类型变化时才把 attrs 重新绑给标签组件，
// 只改 attrs.label 时组件不会重画。所以写 attrs 之后再直接改一次
// 已经排好的 `.md-list-num` 文字（只改已有节点里的字，不添 DOM）。

import { Plugin, type Transaction } from '@milkdown/prose/state'
import type { EditorView } from '@milkdown/prose/view'
import { $prose } from '@milkdown/kit/utils'
import type { Node as ProseNode } from '@milkdown/prose/model'
import { sourceListSyntaxes } from '../../../lib/list-markers'
import { formatOrderedToken, type ListLineSyntax } from '../../../lib/md-list-syntax'
import { splitNote } from './frontmatter'

interface Flags {
  changed: boolean
}

interface ListItemInfo {
  pos: number
  ordered: boolean
  order: number
  index: number
  tier: number
}

function labelFor(index: number, order: number, tier: number): string {
  return `${formatOrderedToken(order + index, tier % 3)}.`
}

/** 文档里的列表项按深度优先排开；有序项带上它自己那一层的序号与档位。 */
function listItemsOf(doc: ProseNode): ListItemInfo[] {
  const items: ListItemInfo[] = []
  const walk = (node: ProseNode, pos: number, tier: number): void => {
    const name = node.type.name
    if (name === 'bullet_list') {
      node.forEach((item, offset) => {
        const at = pos + 1 + offset
        items.push({ pos: at, ordered: false, order: 1, index: 0, tier })
        walk(item, at, tier)
      })
      return
    }
    if (name === 'ordered_list') {
      const order = Number(node.attrs.order) || 1
      let index = 0
      node.forEach((item, offset) => {
        const at = pos + 1 + offset
        items.push({ pos: at, ordered: true, order, index, tier })
        walk(item, at, tier + 1)
        index += 1
      })
      return
    }
    node.forEach((child, offset) => walk(child, pos + 1 + offset, tier))
  }
  doc.forEach((child, offset) => walk(child, offset, 0))
  return items
}

/** 这一项该写的文字：源码认得出就跟源码，认不出按层级推。 */
function labelOf(item: ListItemInfo, source: ListLineSyntax | undefined): string {
  if (source !== undefined && source.ordered && source.number !== null && source.style !== null) {
    return `${formatOrderedToken(source.number, source.style)}.`
  }
  return labelFor(item.index, item.order, item.tier)
}

/** 已排好的有序标记文字按文档顺序重写。节点视图不跟着 attrs 变时靠这一步。 */
function paintLabels(view: EditorView, labels: readonly string[]): void {
  const nodes = view.dom.querySelectorAll('.milkdown-list-item-block .md-list-num')
  if (nodes.length !== labels.length) return
  nodes.forEach((node, index) => {
    const label = labels[index]
    if (node.textContent !== label) node.textContent = label
  })
}

function syncLabels(view: EditorView, readSource?: () => string): void {
  const items = listItemsOf(view.state.doc)
  let sources: ListLineSyntax[] | null = null
  if (readSource !== undefined) {
    try {
      sources = sourceListSyntaxes(splitNote(readSource()).body)
    } catch {
      sources = null
    }
  }
  const aligned = sources !== null && sources.length === items.length
  const tr = view.state.tr
  const flags: Flags = { changed: false }
  const labels: string[] = []
  items.forEach((item, itemIndex) => {
    if (!item.ordered) return
    const label = labelOf(item, aligned ? sources?.[itemIndex] : undefined)
    labels.push(label)
    const node = view.state.doc.nodeAt(item.pos)
    if (node === null) return
    if (node.attrs.label !== label || node.attrs.listType !== 'ordered') {
      tr.setNodeMarkup(item.pos, undefined, { ...node.attrs, label, listType: 'ordered' })
      flags.changed = true
    }
  })
  if (flags.changed) view.dispatch(tr.setMeta('addToHistory', false))
  paintLabels(view, labels)
}

/** 按源码写 `a.` / `i.` 之类的列表标记。 */
export const listLabelPlugin = (readSource?: () => string) =>
  $prose(() => {
    return new Plugin({
      view: (view) => {
        syncLabels(view, readSource)
        return {
          // 文档没变、只是源码写回来了（meta 'live-source'）也要重算一遍。
          update: (current) => {
            syncLabels(current, readSource)
          }
        }
      }
    })
  })

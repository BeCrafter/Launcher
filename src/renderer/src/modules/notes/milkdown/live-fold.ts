// 实时档的标题折叠。
// 折叠状态只用装饰表达：给标题挂 data-folded，把后面的块挂上 md-fold-hidden。
// 标题前不再画预览档那枚 H 层级标 —— 实时档的折叠入口在块手柄右侧
// （live-chrome.ts 的折叠三角），两者共用同一份 foldedKeys。

import { Plugin, type EditorState } from '@milkdown/prose/state'
import { Decoration, DecorationSet } from '@milkdown/prose/view'
import type { Node as ProseNode } from '@milkdown/prose/model'
import type { PreviewHeading } from '../../../lib/preview-outline'

export interface LiveFold {
  headings: readonly PreviewHeading[]
  folded: ReadonlySet<string>
  onToggle(key: string): void
}

interface BlockSpan {
  from: number
  to: number
  line: number
  kind: string
  level: number
  text: string
}

/** 折叠状态在 React 里。文档或折叠变了，装饰按最新的那份重算。 */
export function liveFoldPlugin(read: () => LiveFold | null): Plugin {
  return new Plugin({
    props: {
      decorations(state) {
        const fold = read()
        if (fold === null) return DecorationSet.empty
        return DecorationSet.create(state.doc, decorationsFor(state, fold))
      }
    }
  })
}

function decorationsFor(state: EditorState, fold: LiveFold): Decoration[] {
  const blocks = spansOf(state.doc)
  const marks: Decoration[] = []
  blocks.forEach((block, index) => {
    if (block.kind !== 'heading') return
    const heading = headingFor(block, fold.headings)
    if (heading === undefined) return
    const folded = fold.folded.has(heading.key)
    marks.push(
      Decoration.node(block.from, block.to, {
        'data-folded': folded ? 'true' : 'false',
        'data-fold-key': heading.key
      })
    )
    if (!folded) return
    for (let next = index + 1; next < blocks.length; next += 1) {
      const sibling = blocks[next]
      if (sibling.kind === 'heading' && sibling.level <= heading.level) break
      marks.push(Decoration.node(sibling.from, sibling.to, { class: 'md-fold-hidden' }))
    }
  })
  return marks
}

function spansOf(doc: ProseNode): BlockSpan[] {
  // 和标题行号同一套：每块按自己的文字占行，块后空一行。
  const out: BlockSpan[] = []
  let line = 0
  doc.forEach((node, pos) => {
    const text = node.textContent
    out.push({
      from: pos,
      to: pos + node.nodeSize,
      line,
      kind: node.type.name,
      level: Number(node.attrs.level ?? 0),
      text
    })
    const span = node.type.name === 'heading' || text === '' ? 1 : text.split('\n').length
    line += span + 1
  })
  return out
}

/**
 * 先按源码行对。行对不上时（前言占了行、或表格把行号算偏）
 * 按标题文字和层级再对一次，同名标题按出现顺序各对各的。
 */
function headingFor(block: BlockSpan, headings: readonly PreviewHeading[]): PreviewHeading | undefined {
  const byLine = headings.find((heading) => heading.line === block.line)
  if (byLine !== undefined) return byLine
  const title = block.text.trim()
  if (title === '') return undefined
  const same = headings.filter((heading) => heading.level === block.level && heading.title === title)
  if (same.length === 0) return undefined
  const earlier = headings.filter(
    (heading) => heading.line < block.line && heading.level === block.level && heading.title === title
  ).length
  return same[Math.min(earlier, same.length - 1)]
}

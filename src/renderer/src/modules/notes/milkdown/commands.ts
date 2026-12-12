// 实时档底栏。按钮作用在 Milkdown 的选区上，不再改隐藏源码区里停着的光标。
// 高亮 / 上下标还没有节点，先插原来的记号，源码档认这些记号。
// 提示块也还没有节点：先包成普通引用，不把源码插进引用正文。

import type { Editor } from '@milkdown/kit/core'
import { editorViewCtx } from '@milkdown/kit/core'
import { toggleMark } from '@milkdown/kit/prose/commands'
import { TextSelection } from '@milkdown/kit/prose/state'
import type { CalloutKind } from '../../../lib/markdown'
import type { HeadingLevel, ListMarker } from '../NoteEditor'
import { applySourceEdit, insertImage } from './source-edit'
import { insertDetails } from './live-details'
import { docSlotsOf, slotAround } from './source-slots'
import { selectionInReadonly } from './live-selection-owner'
import { tableSkeleton } from '../../../lib/note-table'

export type MilkAction =
  | { kind: 'mark'; name: 'bold' | 'italic' | 'code' | 'strike' }
  | { kind: 'link' }
  | { kind: 'heading'; level: HeadingLevel }
  | { kind: 'list'; marker: ListMarker }
  | { kind: 'indent'; dir: 'in' | 'out' }
  | { kind: 'quote'; callout: CalloutKind | null }
  | { kind: 'codeBlock' }
  /** 图片地址:笔记目录里的相对路径(`assets/…`)或 http(s) 链接。 */
  | { kind: 'image'; url: string }
  | { kind: 'rule' }
  | { kind: 'table'; rows: number; cols: number; colName: (index: number) => string }
  | { kind: 'align'; dir: 'left' | 'center' | 'right' }
  | { kind: 'wrap'; before: string; after?: string }
  | { kind: 'clear' }
  | { kind: 'fence'; lang: string; body: string }
  | { kind: 'details' }

const MARKS: Record<'bold' | 'italic' | 'code' | 'strike', string> = {
  bold: 'strong',
  italic: 'emphasis',
  code: 'inlineCode',
  strike: 'strike_through'
}

/** 没有选区时先放的占位词。空的 `====` / `~~` 会被写坏,放个字选中再输入才顺。 */
const EMPTY_TEXT: Record<string, string> = {
  '==': '高亮',
  '~': '下标',
  '^': '上标'
}

/**
 * 粗体 / 斜体 / 行内代码 / 删除线。空选区时给接下来输入的字挂上记号；
 * 有选区时就是 Milkdown 的 toggle：已经全是这种记号就去掉，否则加上。
 *
 * 选区落在 `^…^` 这类源码占位里时，把记号落到**整段占位**（含两侧藏起来的
 * 记号）上 —— 写回才会是 `**^文字^**`。只包内层文字会写成 `^**文字**^`，
 * 实时档会把 raw 里的 `**` 当上标文字原样画出来。
 */
function toggleMarkAt(editor: Editor, name: keyof typeof MARKS): boolean {
  return editor.action((ctx) => {
    const view = ctx.get(editorViewCtx)
    // 选区在只读渲染区里：别把记号落到正文的旧选区上。
    if (selectionInReadonly(view.dom.ownerDocument, view.dom)) return false
    const type = view.state.schema.marks[MARKS[name]]
    if (type === undefined) return false
    const { from, to } = view.state.selection
    if (from === to) return toggleMark(type)(view.state, view.dispatch)
    const slot = slotAround(docSlotsOf(view.state.doc), from, to)
    const state =
      slot === null
        ? view.state
        : view.state.apply(
            view.state.tr.setSelection(TextSelection.create(view.state.doc, slot.docFrom, slot.docTo))
          )
    return toggleMark(type)(state, view.dispatch)
  })
}

/** 在当前选区执行一条底栏动作。结果与源码档同一套改写。编辑器还没建好时返回 false。 */
export function runMilkAction(editor: Editor | null, action: MilkAction): boolean {
  if (editor === null) return false
  switch (action.kind) {
    case 'mark':
      return toggleMarkAt(editor, action.name)
    case 'link':
      return applySourceEdit(editor, { kind: 'wrap', before: '[', after: '](https://)', emptyText: '链接' })
    case 'heading':
      return applySourceEdit(editor, { kind: 'heading', level: action.level })
    case 'list':
      return applySourceEdit(editor, { kind: 'list', marker: action.marker })
    case 'indent':
      return applySourceEdit(editor, { kind: 'indent', dir: action.dir })
    case 'quote':
      return applySourceEdit(editor, { kind: 'quote', callout: action.callout })
    case 'codeBlock':
      return applySourceEdit(editor, { kind: 'block', text: '```\n\n```', place: { kind: 'child-start' } })
    case 'image':
      return insertImage(editor, action.url)
    case 'rule':
      return applySourceEdit(editor, { kind: 'block', text: '---', place: { kind: 'after' } })
    case 'table':
      return applySourceEdit(editor, {
        kind: 'block',
        text: tableSkeleton(action.rows, action.cols, action.colName).trim(),
        // 实时档的表格是预览画的只读块,光标放到表格后面继续写。
        place: { kind: 'after' }
      })
    case 'align':
      return applySourceEdit(editor, { kind: 'align', dir: action.dir })
    case 'wrap':
      return applySourceEdit(editor, {
        kind: 'wrap',
        before: action.before,
        after: action.after,
        emptyText: EMPTY_TEXT[action.before]
      })
    case 'clear':
      return applySourceEdit(editor, { kind: 'clear' })
    case 'fence':
      return applySourceEdit(editor, {
        kind: 'block',
        text: `\`\`\`${action.lang}\n${action.body.trim()}\n\`\`\``,
        place: { kind: 'after' }
      })
    case 'details':
      // 折叠块现在是真节点：从空标题、空正文开始，光标直接落在标题上。
      return insertDetails(editor)
  }
}

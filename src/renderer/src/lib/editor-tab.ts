// Tab / Shift+Tab 的缩进。主编辑器和便签共用这一份:
// 列表和代码块整行增减一级(无序标记跟上一级),普通段落只改光标处的空格。
// 按键始终消费,焦点不该被移出编辑器。

import { completionStatus } from '@codemirror/autocomplete'
import { EditorSelection, type Text } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { inCodeBlock } from './editor-code-block'
import { indentMarkdownLines, listSyntaxAt } from './md-list-syntax'
import { minimalTextChange, type TextChange } from './text-change'

function docLines(doc: Text): string[] {
  const lines: string[] = []
  for (let n = 1; n <= doc.lines; n += 1) lines.push(doc.line(n).text)
  return lines
}

/**
 * 缩进一批行:每行做「整行纯函数 → 新行」,但只替换真正变化的那一段。
 * 整行替换会把行内光标映射到行首;最小 diff 让它留在原来的文字上。
 * 无序标记由**上一级列表项**决定(见 `indentMarkdownLines`);
 * 围栏 / 缩进代码块里的列表样文本只缩进、不换标记(那是代码,不是列表)。
 * 一次 dispatch:撤销只记一步,自动保存只触发一次。
 */
export function applyIndent(view: EditorView, lineNumbers: Iterable<number>, dir: 'in' | 'out'): void {
  const doc = view.state.doc
  const lines = docLines(doc)

  // 调用方给的是 1-based 文档行号;代码块里的目标行只缩进、不换标记
  const targets = [...new Set(lineNumbers)].filter((n) => n >= 1 && n <= doc.lines)
  const skipMarker = new Set<number>()
  for (const n of targets) if (inCodeBlock(view, doc.line(n).from)) skipMarker.add(n - 1)

  const next = indentMarkdownLines(lines, targets.map((n) => n - 1), dir, 2, { skipMarker })
  if (next === null) return
  const changes: TextChange[] = []
  for (const [index, text] of next) {
    const line = doc.line(index + 1)
    const change = minimalTextChange(line.text, text, line.from)
    if (change !== null) changes.push(change)
  }
  if (changes.length > 0) view.dispatch({ changes, userEvent: 'input' })
}

/** 有选区(单行或多行)就整批增减一级缩进;始终消费按键。 */
export function indentSelection(view: EditorView, dir: 'in' | 'out'): boolean {
  const { doc, selection } = view.state
  // 多光标时把每个光标覆盖的行并起来,同一行只改一次
  const lineNumbers = new Set<number>()
  for (const range of selection.ranges) {
    const first = doc.lineAt(range.from).number
    const last = doc.lineAt(range.to).number
    for (let n = first; n <= last; n += 1) lineNumbers.add(n)
  }
  applyIndent(view, lineNumbers, dir)
  return true
}

/** 普通段落:Tab 在光标处插入一级空格。 */
export function insertSpacesAtCursor(view: EditorView, width: number): boolean {
  view.dispatch(view.state.replaceSelection(' '.repeat(width)), { userEvent: 'input' })
  return true
}

/** 普通段落:Shift+Tab 删掉光标前最多一级的空格(或一个 Tab)。 */
export function removeSpacesBeforeCursor(view: EditorView, width: number): boolean {
  let changed = false
  const state = view.state
  const tr = state.changeByRange((range) => {
    if (!range.empty) return { range }
    const before = state.sliceDoc(Math.max(0, range.head - width), range.head)
    const match = /(?:\t| +)$/.exec(before)
    if (match === null) return { range }
    changed = true
    const from = range.head - match[0].length
    return {
      changes: { from, to: range.head, insert: '' },
      range: EditorSelection.cursor(from)
    }
  })
  if (changed) view.dispatch({ ...tr, userEvent: 'input' })
  return true
}

/**
 * Tab / Shift+Tab:编辑器内**始终消费**,焦点不再被移出到工具栏。
 * 列表项与代码块整行增减缩进(无序标记跟随上一级);普通段落改光标处的空格。
 * 输入法组合中与补全弹窗打开时不接管,避免抢掉它们的按键。
 */
export function handleTab(view: EditorView, dir: 'in' | 'out'): boolean {
  if (view.composing) return false
  if (completionStatus(view.state) === 'active') return false
  const { doc, selection } = view.state
  if (selection.ranges.some((range) => !range.empty)) return indentSelection(view, dir)
  const head = selection.main.head
  const headLine = doc.lineAt(head)
  // 顶格的 `a. 注意` 不是列表,Tab 插空格;缩进在字母档里的 `a.` 仍整行缩进
  if (inCodeBlock(view, head) || listSyntaxAt(docLines(doc), headLine.number - 1) !== null) {
    return indentSelection(view, dir)
  }
  return dir === 'in' ? insertSpacesAtCursor(view, 2) : removeSpacesBeforeCursor(view, 2)
}

/**
 * Escape 会让 CodeMirror 进入 2 秒「Tab 交给浏览器」的无障碍模式;它在 keymap
 * **之前**就 return,于是列表里的 Tab 不缩进、焦点反而跑出编辑器。
 * 挂在编辑器 DOM(不是 contentDOM)的 capture 阶段,让最高优先级的 Tab keymap
 * 拿到同一个事件。输入法组合中与补全弹窗打开时不干预。
 */
export function installTabFocusGuard(view: EditorView): () => void {
  const onTabKeyDownCapture = (event: KeyboardEvent): void => {
    if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return
    if (view.composing || completionStatus(view.state) === 'active') return
    view.setTabFocusMode(false)
  }
  view.dom.addEventListener('keydown', onTabKeyDownCapture, true)
  return () => view.dom.removeEventListener('keydown', onTabKeyDownCapture, true)
}

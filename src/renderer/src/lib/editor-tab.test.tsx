import { markdown } from '@codemirror/lang-markdown'
import { EditorSelection, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { afterEach, describe, expect, it } from 'vitest'
import { handleTab } from './editor-tab'

function mount(doc: string, head: number): EditorView {
  const view = new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc,
      selection: EditorSelection.cursor(head),
      extensions: [markdown(), EditorView.lineWrapping]
    })
  })
  return view
}

describe('编辑器 Tab', () => {
  const views: EditorView[] = []
  afterEach(() => {
    for (const view of views) view.destroy()
    views.length = 0
  })

  it('列表项 Tab 整行缩进,无序标记跟上一级,光标留在文字上', () => {
    const doc = '- 外层\n  - 内层'
    const view = mount(doc, doc.length)
    views.push(view)
    expect(handleTab(view, 'in')).toBe(true)
    expect(view.state.doc.toString()).toBe('- 外层\n    + 内层')
    const line = view.state.doc.line(2)
    expect(view.state.selection.main.head).toBe(line.to)
  })

  it('普通段落 Tab 只在光标处插入两格,Shift+Tab 删掉这两格', () => {
    const view = mount('你好世界', 2)
    views.push(view)
    expect(handleTab(view, 'in')).toBe(true)
    expect(view.state.doc.toString()).toBe('你好  世界')
    expect(view.state.selection.main.head).toBe(4)
    expect(handleTab(view, 'out')).toBe(true)
    expect(view.state.doc.toString()).toBe('你好世界')
    expect(view.state.selection.main.head).toBe(2)
  })

  it('有选区时整行缩进,而不是只在光标处插空格', () => {
    const view = mount('一段话', 0)
    views.push(view)
    view.dispatch({ selection: EditorSelection.range(0, 3) })
    expect(handleTab(view, 'in')).toBe(true)
    expect(view.state.doc.toString()).toBe('  一段话')
  })
})

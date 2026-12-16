import { markdown } from '@codemirror/lang-markdown'
import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { looseTaskEditExtension } from './loose-task-edit'

function editor(doc: string): EditorState {
  return EditorState.create({
    doc,
    extensions: [markdown(), looseTaskEditExtension()]
  })
}

describe('宽松任务随手收成标准前缀', () => {
  it('写完正文的同一笔里把 `-[]` 收成 `- [ ] `', () => {
    const next = editor('-[]').update({
      changes: { from: 3, insert: '甲' },
      selection: { anchor: 4 },
      userEvent: 'input.type'
    }).state
    expect(next.doc.toString()).toBe('- [ ] 甲')
    expect(next.selection.main.head).toBe(next.doc.length)
  })

  it('空记号还在行尾时不改，接着打 `(` 仍是链接', () => {
    const marked = editor('- [x]').update({
      changes: { from: 5, insert: '(' },
      selection: { anchor: 6 },
      userEvent: 'input.type'
    }).state
    expect(marked.doc.toString()).toBe('- [x](')
  })

  it('光标落进行尾已有正文的宽松任务时就收', () => {
    const start = editor('# 标题\n-[] 甲')
    const next = start.update({ selection: { anchor: start.doc.line(1).to } }).state
    const placed = next.update({ selection: { anchor: next.doc.line(2).to } }).state
    expect(placed.doc.toString()).toBe('# 标题\n- [ ] 甲')
    expect(placed.doc.lineAt(placed.selection.main.head).number).toBe(2)
  })

  it('光标离开空的 `-[]` 后补上标准空格', () => {
    let state = editor('-[]\n下')
    state = state.update({ selection: { anchor: 3 } }).state
    expect(state.doc.toString()).toBe('-[]\n下')
    state = state.update({ selection: { anchor: 4 } }).state
    expect(state.doc.toString()).toBe('- [ ] \n下')
    expect(state.doc.sliceString(state.selection.main.head, state.selection.main.head + 1)).toBe('下')
  })

  it('整篇替换和撤销不改已有的宽松写法', () => {
    const replaced = editor('').update({
      changes: { from: 0, insert: '-[] 甲' }
    }).state
    expect(replaced.doc.toString()).toBe('-[] 甲')
    const undone = editor('- [ ] 甲').update({
      changes: { from: 0, to: 6, insert: '-[] ' },
      userEvent: 'undo'
    }).state
    expect(undone.doc.toString()).toBe('-[] 甲')
  })

  it('围栏里的字不改', () => {
    const doc = '```\n-[] 代码\n```\n'
    const at = doc.indexOf('代')
    const next = editor(doc).update({
      changes: { from: at, insert: 'x' },
      selection: { anchor: at + 1 },
      userEvent: 'input.type'
    }).state
    expect(next.doc.toString()).toBe('```\n-[] x代码\n```\n')
  })
})

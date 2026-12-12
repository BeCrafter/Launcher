import { afterEach, describe, expect, it } from 'vitest'
import { editorViewCtx } from '@milkdown/kit/core'
import { TextSelection } from '@milkdown/prose/state'
import type { EditorView } from '@milkdown/prose/view'
import { mountMilkdown, type MilkdownHost } from './host'

const mounted: { host: MilkdownHost; root: HTMLElement }[] = []

afterEach(async () => {
  while (mounted.length > 0) {
    const item = mounted.pop()!
    await item.host.destroy()
    item.root.remove()
  }
})

async function mount(markdown: string): Promise<{ host: MilkdownHost; view: EditorView }> {
  const root = document.createElement('div')
  document.body.append(root)
  const host = await mountMilkdown({ root, markdown, onChange: () => {} })
  mounted.push({ host, root })
  const view = host.editor().action((ctx) => ctx.get(editorViewCtx))
  return { host, view }
}

function textPos(view: EditorView, needle: string, offset = 0): number {
  let found = -1
  view.state.doc.descendants((node, pos) => {
    if (found !== -1) return false
    if (node.isText && typeof node.text === 'string' && node.text.includes(needle)) {
      found = pos + node.text.indexOf(needle) + offset
      return false
    }
    return undefined
  })
  if (found < 0) throw new Error(`text not found: ${needle}`)
  return found
}

function caret(view: EditorView, needle: string, offset = 0): void {
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, textPos(view, needle, offset))))
}

function select(view: EditorView, needle: string, start: number, end: number): void {
  const at = textPos(view, needle)
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at + start, at + end)))
}

function key(view: EditorView, name: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key: name,
    code: name,
    bubbles: true,
    cancelable: true,
    ...init
  })
  view.dom.dispatchEvent(event)
  return event
}

function selected(view: EditorView): string {
  return view.state.doc.textBetween(view.state.selection.from, view.state.selection.to, '\n')
}

describe('实时档折叠块键盘', () => {
  it('折叠块正文里连按回车,空段和之后输入的字都留在块里', async () => {
    const { host, view } = await mount(
      '<details open>\n<summary>标题</summary>\n\n第一行。\n\n</details>\n\n后面。\n'
    )
    caret(view, '第一行。', '第一行。'.length)
    for (let i = 0; i < 3; i += 1) {
      key(view, 'Enter')
      const $from = view.state.selection.$from
      let inside = false
      for (let depth = $from.depth; depth > 0; depth -= 1) {
        if ($from.node(depth).type.name === 'details_block') inside = true
      }
      expect(inside).toBe(true)
    }
    view.dispatch(view.state.tr.insertText('尾巴'))
    const markdown = host.getMarkdown() ?? ''
    expect((markdown.match(/<details\b/g) ?? []).length).toBe(1)
    expect((markdown.match(/<\/details>/g) ?? []).length).toBe(1)
    const body = markdown.slice(markdown.indexOf('<details'), markdown.indexOf('</details>'))
    expect(body).toContain('尾巴')
  })
})

describe('实时档引用键盘', () => {
  it('引用里回车另起一段仍留在引用里,空段落上回车才离开', async () => {
    const { host, view } = await mount('> 引用第一行\n>\n> 引用第二行\n\n后面。\n')
    caret(view, '引用第一行', '引用第一行'.length)
    key(view, 'Enter')
    const chainOf = (): string[] => {
      const chain: string[] = []
      const $from = view.state.selection.$from
      for (let depth = 0; depth <= $from.depth; depth += 1) chain.push($from.node(depth).type.name)
      return chain
    }
    expect(chainOf()).toContain('blockquote')
    view.dispatch(view.state.tr.insertText('新行'))
    expect(host.getMarkdown()).toContain('> 新行')

    // 新行末尾回车得到引用里的空段落；再按一次回车就退出引用。
    key(view, 'Enter')
    expect(chainOf()).toContain('blockquote')
    key(view, 'Enter')
    expect(chainOf()).not.toContain('blockquote')
  })
})

describe('实时档提示块键盘', () => {
  const CALLOUT = ['> [!TIP] 卡片里', '>', '> 正文。', '', '后面。', ''].join('\n')

  const chainOf = (view: EditorView): string[] => {
    const chain: string[] = []
    const $from = view.state.selection.$from
    for (let depth = 0; depth <= $from.depth; depth += 1) chain.push($from.node(depth).type.name)
    return chain
  }

  it('提示块里连按回车仍留在卡片里', async () => {
    const { host, view } = await mount(CALLOUT)
    caret(view, '卡片里', '卡片里'.length)
    key(view, 'Enter')
    expect(chainOf(view)).toContain('blockquote')
    // 第二次回车得到空段落：普通引用会在这里抬出去，提示块要留在卡片里。
    key(view, 'Enter')
    expect(chainOf(view)).toContain('blockquote')
    view.dispatch(view.state.tr.insertText('新行'))
    expect(host.getMarkdown()).toContain('> 新行')
  })

  it('提示块头部回车两次后加任务列表,任务项仍在卡片里', async () => {
    const { host, view } = await mount(CALLOUT)
    caret(view, '卡片里', '卡片里'.length)
    key(view, 'Enter')
    key(view, 'Enter')
    expect(chainOf(view)).toContain('blockquote')
    expect(host.run({ kind: 'list', marker: '- [ ] ' })).toBe(true)
    const markdown = host.getMarkdown() ?? ''
    // 提示块只有一张卡片：标题行和正文都还带引用前缀。
    expect((markdown.match(/\[!TIP\]/g) ?? []).length).toBe(1)
    expect(markdown).toContain('> - [ ]')
    expect(markdown).toContain('> 正文。')
  })

  it('列表 / 标题 / 引用改写落在提示块标题行上时不破坏卡片', async () => {
    const { host, view } = await mount(CALLOUT)
    const before = host.getMarkdown()
    caret(view, '卡片里', '卡片里'.length)
    expect(host.run({ kind: 'list', marker: '- [ ] ' })).toBe(false)
    expect(host.run({ kind: 'heading', level: 2 })).toBe(false)
    expect(host.run({ kind: 'quote', callout: null })).toBe(false)
    expect(host.getMarkdown()).toBe(before)
  })
})

describe('实时档列表键盘', () => {
  it('Tab 缩进保留选中的文字', async () => {
    const { host, view } = await mount('# 缩进\n\n- 第一行甲\n- 第二行乙\n')
    select(view, '第二行乙', 0, 4)
    expect(key(view, 'Tab').defaultPrevented).toBe(true)
    expect(host.getMarkdown()).toBe('# 缩进\n\n- 第一行甲\n  * 第二行乙\n')
    expect(selected(view)).toBe('第二行乙')
  })

  it('跨两项选中后 Tab,两项一起缩进,选区不塌', async () => {
    const { host, view } = await mount('# 多选\n\n- 甲\n- 乙\n- 丙\n')
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, textPos(view, '乙'), textPos(view, '丙', 1))
      )
    )
    key(view, 'Tab')
    expect(host.getMarkdown()).toBe('# 多选\n\n- 甲\n  * 乙\n  * 丙\n')
    expect(selected(view)).toContain('乙')
    expect(selected(view)).toContain('丙')
  })

  it('Shift+Tab 反缩进也保留选中的文字', async () => {
    const { host, view } = await mount('- 甲\n  * 乙\n')
    select(view, '乙', 0, 1)
    key(view, 'Tab', { shiftKey: true })
    expect(host.getMarkdown()).toBe('- 甲\n- 乙\n')
    expect(selected(view)).toBe('乙')
  })

  it('有序列表 Tab 用 3 空格,层级换成 a.', async () => {
    const { host, view } = await mount('# 有序\n\n1. 甲\n2. 乙\n3. 丙\n')
    caret(view, '乙', 0)
    key(view, 'Tab')
    expect(host.getMarkdown()).toBe('# 有序\n\n1. 甲\n   a. 乙\n2. 丙\n')
    expect(selected(view)).toBe('')
  })

  it('第二项开头退格:和上一项接字,不再拆成两项两段', async () => {
    const { host, view } = await mount('- 甲项\n- 乙项\n')
    caret(view, '乙项', 0)
    key(view, 'Backspace')
    expect(host.getMarkdown()).toBe('- 甲项乙项\n')
    expect(view.state.selection.from).toBe(textPos(view, '甲项乙项', 2))
  })

  it('第一项末尾 Delete:和下一项接字', async () => {
    const { host, view } = await mount('- 甲项\n- 乙项\n')
    caret(view, '甲项', 2)
    key(view, 'Delete')
    expect(host.getMarkdown()).toBe('- 甲项乙项\n')
  })

  it('引用下的第一项开头退格:拆出列表,不并进引用', async () => {
    const { host, view } = await mount('> 引用内容\n\n- 第一项\n- 第二项\n')
    caret(view, '第一项', 0)
    key(view, 'Backspace')
    expect(host.getMarkdown()).toBe('> 引用内容\n\n第一项\n\n- 第二项\n')
  })

  it('引用下的第一项开头 Delete:只删一个字,不 joinBackward', async () => {
    const { host, view } = await mount('> 引用内容\n\n- 甲乙\n')
    caret(view, '甲乙', 0)
    key(view, 'Delete')
    expect(host.getMarkdown()).toBe('> 引用内容\n\n- 乙\n')
  })

  it('嵌套第一项开头退格:减一级', async () => {
    const { host, view } = await mount('- 甲\n  * 乙\n')
    caret(view, '乙', 0)
    key(view, 'Backspace')
    expect(host.getMarkdown()).toBe('- 甲\n- 乙\n')
  })

  it('空项回车退出列表,继续输入落在普通段落里', async () => {
    const { host, view } = await mount('- 甲\n- 乙\n')
    caret(view, '乙', 1)
    key(view, 'Enter')
    key(view, 'Enter')
    view.dispatch(view.state.tr.insertText('丙'))
    // 第二下回车新起的那一段还空着,按新的写回规则留一个零宽空行。
    expect(host.getMarkdown()).toBe('- 甲\n- 乙\n\n丙\n\n​\n')
  })

  it('勾选的任务项回车,新任务默认未勾选', async () => {
    const { host, view } = await mount('- [ ] 甲任务\n- [x] 乙任务\n')
    caret(view, '乙任务', 3)
    key(view, 'Enter')
    view.dispatch(view.state.tr.insertText('丙任务'))
    expect(host.getMarkdown()).toBe('- [ ] 甲任务\n- [x] 乙任务\n- [ ] 丙任务\n')
  })

  it('最后一项末尾 Delete:下一段并进这一项,不另起一项', async () => {
    const { host, view } = await mount('- 甲项\n\n普通段落\n')
    caret(view, '甲项', 2)
    key(view, 'Delete')
    expect(host.getMarkdown()).toBe('- 甲项普通段落\n')
  })

  it('连续两次 Shift+Enter 是两个软换行,不是新段落', async () => {
    const { host, view } = await mount('甲\n')
    caret(view, '甲', 1)
    key(view, 'Enter', { shiftKey: true })
    key(view, 'Enter', { shiftKey: true })
    view.dispatch(view.state.tr.insertText('乙'))
    expect(host.getMarkdown()).toBe('甲\\\n\\\n乙\n')
  })

  it('选中文字上标后,选区落在新记号里的文字上', async () => {
    const { host, view } = await mount('的ab的\n')
    select(view, '的ab的', 3, 4)
    host.run({ kind: 'wrap', before: '^' })
    expect(host.getMarkdown()).toBe('的ab^的^\n')
    expect(selected(view)).toBe('的')
    // 选区在占位记号之后，而不是前面那个「的」。
    expect(view.state.selection.from).toBeGreaterThan(textPos(view, 'b') + 3)
  })

  it('选中上标文字后直接回车:连记号一起删,不留半截', async () => {
    const { host, view } = await mount('的ab的\n')
    select(view, '的ab的', 3, 4)
    host.run({ kind: 'wrap', before: '^' })
    key(view, 'Enter')
    const markdown = host.getMarkdown()
    expect(markdown).not.toContain('')
    // 段尾回车新起的一段是空段落,写成一个零宽空行。
    expect(markdown).toBe('的ab\n\n​\n')
  })

  it('上标后输入内容再回车,记号不会被劈开', async () => {
    const { host, view } = await mount('是的是的\n')
    caret(view, '是的是的', 4)
    host.run({ kind: 'wrap', before: '^' })
    view.dispatch(view.state.tr.insertText('p1'))
    key(view, 'Enter')
    const markdown = host.getMarkdown()
    expect(markdown).not.toContain('')
    // 段尾回车新起的一段是空段落,写成一个零宽空行。
    expect(markdown).toBe('是的是的^p1^\n\n​\n')
  })

  it('上标后 Shift+Enter,记号不会被劈开', async () => {
    const { host, view } = await mount('甲\n')
    caret(view, '甲', 1)
    host.run({ kind: 'wrap', before: '^' })
    view.dispatch(view.state.tr.insertText('x'))
    key(view, 'Enter', { shiftKey: true })
    view.dispatch(view.state.tr.insertText('乙'))
    const markdown = host.getMarkdown()
    expect(markdown).not.toContain('')
    expect(markdown).toBe('甲^x^\\\n乙\n')
  })

  it('光标在上标中间回车:整段记号留在前一段', async () => {
    const { host, view } = await mount('甲^x^乙\n')
    caret(view, 'x', 1)
    key(view, 'Enter')
    const markdown = host.getMarkdown()
    expect(markdown).not.toContain('')
    expect(markdown).toBe('甲^x^\n\n乙\n')
  })

  it('光标在上标闭合记号后按退格:删的是最后一个正文字', async () => {
    const { host, view } = await mount('甲^乙丙^\n')
    caret(view, '乙', 3)
    key(view, 'Backspace')
    const markdown = host.getMarkdown()
    expect(markdown).not.toContain('')
    expect(markdown).toBe('甲^乙^\n')
  })

  it('光标在上标开口记号前按 Delete:删的是第一个正文字', async () => {
    const { host, view } = await mount('甲^乙丙^\n')
    caret(view, '乙', -4)
    key(view, 'Delete')
    const markdown = host.getMarkdown()
    expect(markdown).not.toContain('')
    expect(markdown).toBe('甲^丙^\n')
  })

  it('光标在上标文字开头按退格:删的是记号前的字', async () => {
    const { host, view } = await mount('甲^乙丙^\n')
    caret(view, '乙', 0)
    key(view, 'Backspace')
    const markdown = host.getMarkdown()
    expect(markdown).not.toContain('')
    expect(markdown).toBe('^乙丙^\n')
  })

  it('光标在上标文字末尾按 Delete:删的是记号后的字', async () => {
    const { host, view } = await mount('甲^乙丙^丁\n')
    caret(view, '丙', 1)
    key(view, 'Delete')
    const markdown = host.getMarkdown()
    expect(markdown).not.toContain('')
    expect(markdown).toBe('甲^乙丙^\n')
  })

  it('上标在段首时退格:与上一段合并,记号不被删', async () => {
    const { host, view } = await mount('上一段\n\n^甲^乙\n')
    caret(view, '甲', 0)
    key(view, 'Backspace')
    const markdown = host.getMarkdown()
    expect(markdown).not.toContain('')
    expect(markdown).toBe('上一段^甲^乙\n')
  })

  it('上标在段尾时 Delete:与下一段合并,记号不被删', async () => {
    const { host, view } = await mount('甲^乙^\n\n下一段\n')
    caret(view, '乙', 1)
    key(view, 'Delete')
    const markdown = host.getMarkdown()
    expect(markdown).not.toContain('')
    expect(markdown).toBe('甲^乙^下一段\n')
  })

  it('软换行后点上标,源码里记号落在正确位置', async () => {
    const { host, view } = await mount('第一行\n')
    caret(view, '第一行', 3)
    key(view, 'Enter', { shiftKey: true })
    view.dispatch(view.state.tr.insertText('新内容'))
    host.run({ kind: 'wrap', before: '^' })
    expect(host.getMarkdown()).toBe('第一行\\\n新内容^上标^\n')
    expect(selected(view)).toBe('上标')
  })
})

describe('编辑器状态', () => {
  it('挂载后能取回正文', async () => {
    const { host } = await mount('# 标题\n\n正文\n')
    expect(host.getMarkdown()).toBe('# 标题\n\n正文\n')
  })
})

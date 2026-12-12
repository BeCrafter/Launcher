// 提示块在实时档的两条入口：字面自动收编 + `[` 联动菜单。

import { afterEach, describe, expect, it } from 'vitest'
import { editorViewCtx } from '@milkdown/kit/core'
import { TextSelection } from '@milkdown/prose/state'
import type { EditorView } from '@milkdown/prose/view'
import { mountMilkdown, type MilkdownHost } from './host'
import { calloutSlotText, parseCalloutLiteral } from './live-callout'

/** 逐字输入：先问输入规则插件，没人接才直接插入。 */
function type(view: EditorView, text: string) {
  for (const ch of text) {
    const { from, to } = view.state.selection
    const handled = view.someProp('handleTextInput', (handler) =>
      handler(view, from, to, ch, () => view.state.tr.insertText(ch, from, to))
    )
    if (!handled) view.dispatch(view.state.tr.insertText(ch, from, to))
  }
}

/** 一次提交整段（模拟输入法 / Input.insertText 的多字符事件）。 */
function typeOnce(view: EditorView, text: string) {
  const { from, to } = view.state.selection
  const handled = view.someProp('handleTextInput', (handler) =>
    handler(view, from, to, text, () => view.state.tr.insertText(text, from, to))
  )
  if (!handled) view.dispatch(view.state.tr.insertText(text, from, to))
}

describe('parseCalloutLiteral', () => {
  it('认正常写法，并保留标题', () => {
    expect(parseCalloutLiteral('[!note] 标题')).toEqual({
      kind: 'note',
      markerLength: 7,
      rest: ' 标题'
    })
    expect(parseCalloutLiteral('[!TIP]')).toEqual({ kind: 'tip', markerLength: 6, rest: '' })
  })

  it('认 `[` 后的空格和输入法全角写法', () => {
    expect(parseCalloutLiteral('[ !note]')?.kind).toBe('note')
    expect(parseCalloutLiteral('[ ! note ] 标题')?.rest).toBe(' 标题')
    expect(parseCalloutLiteral('［！tip］')?.kind).toBe('tip')
    expect(parseCalloutLiteral('【！warning】标题')?.rest).toBe('标题')
  })

  it('非段首 / 少了感叹号 / 未知种类 / 已是占位都不认', () => {
    expect(parseCalloutLiteral('x [!note]')).toBeNull()
    expect(parseCalloutLiteral('[note]')).toBeNull()
    expect(parseCalloutLiteral('[!summary]')).toBeNull()
    expect(parseCalloutLiteral('[!note')).toBeNull()
    expect(parseCalloutLiteral(calloutSlotText('note'))).toBeNull()
  })
})

describe('实时档提示块', () => {
  const hosts: MilkdownHost[] = []

  afterEach(() => {
    for (const host of hosts) host.destroy()
    hosts.length = 0
    document.body.innerHTML = ''
  })

  async function mount(markdown = '甲。') {
    const root = document.createElement('div')
    document.body.append(root)
    const host = await mountMilkdown({ root, markdown, onChange: () => {} })
    hosts.push(host)
    host.editor().action((ctx) => {
      const view = ctx.get(editorViewCtx)
      const pos = view.state.doc.content.size - 1
      view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(pos))))
    })
    return { root, host }
  }

  /** 在文末新起一个空段落，光标放进去。 */
  function newParagraph(host: MilkdownHost) {
    host.editor().action((ctx) => {
      const view = ctx.get(editorViewCtx)
      view.dispatch(view.state.tr.split(view.state.doc.content.size - 1))
      view.dispatch(
        view.state.tr.setSelection(
          TextSelection.create(view.state.doc, view.state.doc.content.size - 1)
        )
      )
    })
  }

  /** 造一个「字面」引用（不经过输入规则），光标放在引用段末尾。 */
  function literalQuote(host: MilkdownHost, text: string) {
    host.editor().action((ctx) => {
      const view = ctx.get(editorViewCtx)
      const { schema } = view.state
      const quote = schema.nodes.blockquote.create(
        null,
        schema.nodes.paragraph.create(null, schema.text(text))
      )
      view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, quote))
      const inner = quote.child(0).content.size
      view.dispatch(
        view.state.tr.setSelection(TextSelection.create(view.state.doc, 2 + inner))
      )
    })
  }

  function menu(root: HTMLElement): HTMLElement | null {
    const el = root.querySelector<HTMLElement>('.live-callout-menu')
    return el !== null && el.hidden === false ? el : null
  }

  it('`> [!note]` 逐字键入变成卡片', async () => {
    const { root, host } = await mount()
    newParagraph(host)
    host.editor().action((ctx) => type(ctx.get(editorViewCtx), '> [!note] 提示标题'))
    expect(root.querySelector('blockquote.md-callout')).not.toBeNull()
    expect(host.getMarkdown()).toContain('> [!NOTE] 提示标题')
  })

  it('标题行尾部有零宽光标锚点，标题为空 / 有标题都不影响写回', async () => {
    const { root, host } = await mount()
    newParagraph(host)
    host.editor().action((ctx) => type(ctx.get(editorViewCtx), '> [!note]'))
    const header = root.querySelector('.md-callout-hd')
    expect(header?.querySelector('.md-callout-placeholder')).toBeNull()
    expect(header?.querySelector('.md-callout-label')?.textContent).toBe('Note')
    // 零宽的 caret 锚点：让行尾选区映射到段落元素上，光标才有正常高度。
    expect(header?.querySelector('.md-callout-caret')).not.toBeNull()

    host.editor().action((ctx) => type(ctx.get(editorViewCtx), '标题'))
    expect(root.querySelector('.md-callout-hd')?.querySelector('.md-callout-caret')).not.toBeNull()
    expect(root.querySelector('.md-callout-hd')?.textContent).toContain('标题')
  })

  it('`[` 与 `!` 之间有空格也认（用户的实际输入）', async () => {
    const { root, host } = await mount()
    newParagraph(host)
    host.editor().action((ctx) => type(ctx.get(editorViewCtx), '> [ !note]'))
    expect(root.querySelector('blockquote.md-callout')).not.toBeNull()
    expect(host.getMarkdown()).toContain('> [!NOTE]')
  })

  it('输入法全角括号也收成卡片，源码规范成 ASCII', async () => {
    const { root, host } = await mount()
    newParagraph(host)
    host.editor().action((ctx) => type(ctx.get(editorViewCtx), '> ［！tip］'))
    expect(root.querySelector('blockquote.md-callout-tip')).not.toBeNull()
    expect(host.getMarkdown()).toContain('> [!TIP]')
  })

  it('一次提交整段（多字符）也收成卡片', async () => {
    const { root, host } = await mount()
    newParagraph(host)
    host.editor().action((ctx) => {
      const view = ctx.get(editorViewCtx)
      type(view, '> ')
      typeOnce(view, '[ !note] 标题')
    })
    expect(root.querySelector('blockquote.md-callout')).not.toBeNull()
    expect(host.getMarkdown()).toContain('> [!NOTE] 标题')
  })

  it('粘贴进来的字面提示块也收成卡片', async () => {
    const { root, host } = await mount()
    newParagraph(host)
    host.editor().action((ctx) => {
      const view = ctx.get(editorViewCtx)
      type(view, '> ')
      const { from } = view.state.selection
      view.dispatch(
        view.state.tr.insertText('[!note] 标题', from, from).setMeta('paste', true)
      )
    })
    expect(root.querySelector('blockquote.md-callout')).not.toBeNull()
    expect(host.getMarkdown()).toContain('> [!NOTE] 标题')
  })

  it('普通段落打 `[` 不弹提示块菜单', async () => {
    const { root, host } = await mount()
    newParagraph(host)
    host.editor().action((ctx) => type(ctx.get(editorViewCtx), '['))
    expect(menu(root)).toBeNull()
  })

  it('引用首段打 `[` 弹五种提示块，方向键 + 回车采用', async () => {
    const { root, host } = await mount()
    newParagraph(host)
    host.editor().action((ctx) => type(ctx.get(editorViewCtx), '> ['))
    const panel = menu(root)
    expect(panel).not.toBeNull()
    expect(panel?.querySelectorAll('.live-callout-item')).toHaveLength(5)

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(menu(root)).toBeNull()
    expect(root.querySelector('blockquote.md-callout-tip')).not.toBeNull()
    expect(host.getMarkdown()).toContain('> [!TIP]')
  })

  it('菜单按查询词过滤，Esc 关闭且保留已输入的字', async () => {
    const { root, host } = await mount()
    newParagraph(host)
    host.editor().action((ctx) => type(ctx.get(editorViewCtx), '> [w'))
    expect(menu(root)?.querySelectorAll('.live-callout-item')).toHaveLength(1)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(menu(root)).toBeNull()
    // 保留的是字面（序列化器把方括号转义成 \[），没有被吞掉。
    expect(host.getMarkdown()).toContain('\\[w')
  })

  it('菜单采用后占位在段落偏移 0，卡片能画出来', async () => {
    const { root, host } = await mount()
    newParagraph(host)
    host.editor().action((ctx) => type(ctx.get(editorViewCtx), '> [n'))
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(root.querySelector('blockquote.md-callout-note')).not.toBeNull()
    expect(host.getMarkdown()).toContain('> [!NOTE]')
  })

  it('标题里的高亮当场渲染成高亮，写回是 ==…==', async () => {
    const { root, host } = await mount('> [!TIP] 卡片里\n> 正文。')
    host.editor().action((ctx) => {
      const view = ctx.get(editorViewCtx)
      let end = 0
      view.state.doc.descendants((node, pos) => {
        if (end === 0 && node.type.name === 'paragraph') end = pos + node.content.size + 1
        return end === 0
      })
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end)))
    })
    host.editor().action((ctx) => type(ctx.get(editorViewCtx), '、==高亮=='))
    const header = root.querySelector('.md-callout-hd')
    expect(header?.querySelector('.md-hl')?.textContent).toBe('高亮')
    // 写回磁盘不能带任何占位（U+E000）。界面上占位仍留在 DOM 里，只靠装饰藏起来。
    expect(host.getMarkdown()).toContain('> [!TIP] 卡片里、==高亮==')
    expect(host.getMarkdown()).not.toContain('')
  })

  it('标题里已有高亮，再在末尾键入高亮不会串位', async () => {
    const { root, host } = await mount('> [!TIP] 卡片里、==代码块==、图片')
    host.editor().action((ctx) => {
      const view = ctx.get(editorViewCtx)
      let end = 0
      view.state.doc.descendants((node, pos) => {
        if (end === 0 && node.type.name === 'paragraph') end = pos + node.content.size + 1
        return end === 0
      })
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end)))
    })
    host.editor().action((ctx) => type(ctx.get(editorViewCtx), '、==高亮=='))
    expect(host.getMarkdown()).toContain('> [!TIP] 卡片里、==代码块==、图片、==高亮==')
    expect(root.querySelectorAll('.md-callout-hd .md-hl')).toHaveLength(2)
  })

  it('标题以高亮结尾时，末尾再键入高亮不会串位', async () => {
    const { root, host } = await mount('> [!TIP] 卡片里、==代码块==')
    host.editor().action((ctx) => {
      const view = ctx.get(editorViewCtx)
      let end = 0
      view.state.doc.descendants((node, pos) => {
        if (end === 0 && node.type.name === 'paragraph') end = pos + node.content.size + 1
        return end === 0
      })
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end)))
    })
    host.editor().action((ctx) => type(ctx.get(editorViewCtx), '、==高亮=='))
    expect(host.getMarkdown()).toContain('> [!TIP] 卡片里、==代码块==、==高亮==')
    expect(root.querySelectorAll('.md-callout-hd .md-hl')).toHaveLength(2)
  })

  it('光标被算到占位前面时，自动收到占位之后，卡片不会散', async () => {
    const { root, host } = await mount()
    newParagraph(host)
    host.editor().action((ctx) => type(ctx.get(editorViewCtx), '> [!note]'))
    let before = 0
    host.editor().action((ctx) => {
      const view = ctx.get(editorViewCtx)
      // 找到引用第一段的正文起点——点卡片空白处时浏览器给的就是这里。
      view.state.doc.descendants((node, pos) => {
        if (node.type.name === 'blockquote' && before === 0) before = pos + 2
        return true
      })
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, before)))
    })
    host.editor().action((ctx) => {
      const view = ctx.get(editorViewCtx)
      expect(view.state.selection.from).toBeGreaterThan(before)
    })
    host.editor().action((ctx) => type(ctx.get(editorViewCtx), '标题'))
    expect(root.querySelector('blockquote.md-callout-note')).not.toBeNull()
    expect(host.getMarkdown()).toContain('> [!NOTE]标题')
  })
})

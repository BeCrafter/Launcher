// 键入口诀：实时档里输入 Markdown 记号，要当场按记号显示。
// 这里只测本次补的规则（链接 / 高亮 / 下标 / 上标 / 删除线）；
// 常见的粗体、标题、列表等由 Milkdown 自带规则负责，见 host.test.tsx。

import { afterEach, describe, expect, it } from 'vitest'
import { editorViewCtx } from '@milkdown/kit/core'
import { TextSelection } from '@milkdown/prose/state'
import type { EditorView } from '@milkdown/prose/view'
import { mountMilkdown, type MilkdownHost } from './host'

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

describe('实时档键入 Markdown', () => {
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

  it('==高亮== 当场变高亮，源码写回原记号', async () => {
    const { root, host } = await mount()
    host.editor().action((ctx) => type(ctx.get(editorViewCtx), '==高亮字=='))
    expect(root.querySelector('.md-hl')?.textContent).toBe('高亮字')
    expect(root.textContent).not.toContain('==')
    expect(host.getMarkdown()).toContain('甲。==高亮字==')
  })

  it('~下标~ 是下标，不是删除线', async () => {
    const { root, host } = await mount()
    host.editor().action((ctx) => type(ctx.get(editorViewCtx), '~下标字~'))
    expect(root.querySelector('.md-sub')?.textContent).toBe('下标字')
    expect(root.querySelector('del')).toBeNull()
    expect(host.getMarkdown()).toContain('甲。~下标字~')
  })

  it('^上标^ 是上标', async () => {
    const { root, host } = await mount()
    host.editor().action((ctx) => type(ctx.get(editorViewCtx), '^上标字^'))
    expect(root.querySelector('.md-sup')?.textContent).toBe('上标字')
    expect(host.getMarkdown()).toContain('甲。^上标字^')
  })

  it('~~删除~~ 是删除线，写回双波浪线', async () => {
    const { root, host } = await mount()
    host.editor().action((ctx) => type(ctx.get(editorViewCtx), '~~删除字~~'))
    expect(root.querySelector('del')?.textContent).toBe('删除字')
    expect(host.getMarkdown()).toContain('甲。~~删除字~~')
  })

  it('[文字](地址) 变链接', async () => {
    const { root, host } = await mount()
    host.editor().action((ctx) => type(ctx.get(editorViewCtx), '[链接字](https://example.com)'))
    const anchor = root.querySelector('a')
    expect(anchor?.textContent).toBe('链接字')
    expect(anchor?.getAttribute('href')).toBe('https://example.com')
    expect(host.getMarkdown()).toContain('[链接字](https://example.com)')
  })

  it('<https://…> 变自动链接', async () => {
    const { root, host } = await mount()
    host.editor().action((ctx) => type(ctx.get(editorViewCtx), '<https://example.com>'))
    const anchor = root.querySelector('a')
    expect(anchor?.textContent).toBe('https://example.com')
    expect(anchor?.getAttribute('href')).toBe('https://example.com')
  })

  it('输入到一半的记号不动', async () => {
    const { root, host } = await mount()
    host.editor().action((ctx) => type(ctx.get(editorViewCtx), '==没闭合'))
    expect(root.querySelector('.md-hl')).toBeNull()
    expect(host.getMarkdown()).toContain('==没闭合')
  })

  it('几种记号连在一段里也各自对上', async () => {
    const { root, host } = await mount()
    host.editor().action((ctx) =>
      type(
        ctx.get(editorViewCtx),
        ' ==高亮字== ~下标字~ ^上标字^ ~~删除字~~ [链接字](https://example.com)'
      )
    )
    expect(root.querySelector('.md-hl')?.textContent).toBe('高亮字')
    expect(root.querySelector('.md-sub')?.textContent).toBe('下标字')
    expect(root.querySelector('.md-sup')?.textContent).toBe('上标字')
    expect(root.querySelector('del')?.textContent).toBe('删除字')
    expect(root.querySelector('a')?.textContent).toBe('链接字')
  })

  it('先打两个反引号、再在中间输入，也变行内代码', async () => {
    const { root, host } = await mount()
    host.editor().action((ctx) => {
      const view = ctx.get(editorViewCtx)
      type(view, '``')
      // 光标挪到两个反引号中间：正文末尾前移一格。
      const pos = view.state.doc.content.size - 2
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos)))
    })
    host.editor().action((ctx) => type(ctx.get(editorViewCtx), '内容'))
    expect(root.querySelector('code')?.textContent).toBe('内容')
    expect(host.getMarkdown()).toContain('甲。`内容`')
  })

  it('行内代码转出来后按回车，新一段的字不算码', async () => {
    const { root, host } = await mount()
    host.editor().action((ctx) => {
      const view = ctx.get(editorViewCtx)
      type(view, '``')
      const pos = view.state.doc.content.size - 2
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos)))
    })
    host.editor().action((ctx) => type(ctx.get(editorViewCtx), '码'))
    // 在码尾回车另起一段，接着输入的字应该落在普通段落里。
    host.editor().action((ctx) => {
      const view = ctx.get(editorViewCtx)
      view.dispatch(view.state.tr.split(view.state.selection.from))
    })
    host.editor().action((ctx) => type(ctx.get(editorViewCtx), '新段'))
    expect([...root.querySelectorAll('code')].map((el) => el.textContent)).toEqual(['码'])
    expect(root.querySelector('p:last-child')?.textContent).toBe('新段')
    expect(host.getMarkdown()).toContain('甲。`码`\n\n新段')
  })

  function newParagraph(host: MilkdownHost) {
    host.editor().action((ctx) => {
      const view = ctx.get(editorViewCtx)
      // 新起一段空段落，光标放进去
      view.dispatch(view.state.tr.split(view.state.doc.content.size - 1))
      view.dispatch(
        view.state.tr.setSelection(
          TextSelection.create(view.state.doc, view.state.doc.content.size - 1)
        )
      )
    })
  }

  it('> [!note] 在引用第一段变成提示卡片', async () => {
    const { root, host } = await mount()
    newParagraph(host)
    host.editor().action((ctx) => type(ctx.get(editorViewCtx), '> [!note] 提示标题'))
    expect(root.querySelector('blockquote.md-callout')).not.toBeNull()
    expect(root.querySelector('.md-callout-hd')?.textContent).toContain('提示标题')
    expect(host.getMarkdown()).toContain('> [!NOTE] 提示标题')
    expect(host.getMarkdown()).not.toContain('!NOTE]  ')
  })

  it('> [!note] 不带尾随空格也当场变成提示卡片', async () => {
    const { root, host } = await mount()
    newParagraph(host)
    host.editor().action((ctx) => type(ctx.get(editorViewCtx), '> [!note]'))
    expect(root.querySelector('blockquote.md-callout')).not.toBeNull()
    expect(host.getMarkdown()).toContain('> [!NOTE]')
  })

  it('引用里已经写着 [!note] 时，接着输入的字不会丢', async () => {
    const { root, host } = await mount()
    host.editor().action((ctx) => {
      const view = ctx.get(editorViewCtx)
      // 造成「字面」的引用（粘贴进来、没经过输入规则的样子）
      const { schema } = view.state
      const quote = schema.nodes.blockquote.create(
        null,
        schema.nodes.paragraph.create(null, schema.text('[!note]'))
      )
      view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, quote))
      // 文档里后面还挂着一个空段落（trailing paragraph），要把光标放进引用里的
      // 那一段末尾：引用从 0 开始，段落节点在 1，段落正文从 2 开始。
      const inner = quote.child(0).content.size
      view.dispatch(
        view.state.tr.setSelection(TextSelection.create(view.state.doc, 2 + inner))
      )
    })
    host.editor().action((ctx) => type(ctx.get(editorViewCtx), '题'))
    expect(root.querySelector('blockquote.md-callout')).not.toBeNull()
    expect(host.getMarkdown()).toContain('> [!NOTE]题')
  })

})

import { afterEach, describe, expect, it } from 'vitest'
import { editorViewCtx } from '@milkdown/kit/core'
import { TextSelection } from '@milkdown/prose/state'
import type { EditorView } from '@milkdown/prose/view'
import { mountMilkdown, type MilkdownHost } from './host'

function heading(key: string, level: number, title: string, line: number) {
  return {
    key,
    level,
    title,
    line,
    endLine: line + 4,
    parentKey: null,
    childKeys: [],
    depth: level - 1,
    foldable: true
  }
}

function viewOf(host: MilkdownHost): EditorView {
  return host.editor().action((ctx) => ctx.get(editorViewCtx))
}

/** 换成一段空正文，光标留在里面。键入测试从这里开始，避免粘在已有正文后面。 */
function clearFirstParagraph(view: EditorView): void {
  const paragraph = view.state.schema.nodes.paragraph.create()
  view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, paragraph))
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)))
}

/** 逐字走输入规则，和用户敲键盘同一条路。 */
function typeChars(view: EditorView, text: string): void {
  for (const ch of text) {
    const { from, to } = view.state.selection
    const handled = view.someProp('handleTextInput', (fn) =>
      fn(view, from, to, ch, () => view.state.tr.insertText(ch, from, to))
    )
    if (handled) continue
    view.dispatch(view.state.tr.insertText(ch, from, to))
  }
}

function listItems(view: EditorView): { checked: unknown; text: string }[] {
  const items: { checked: unknown; text: string }[] = []
  view.state.doc.descendants((node) => {
    if (node.type.name === 'list_item') {
      items.push({ checked: node.attrs.checked, text: node.textContent })
    }
    return true
  })
  return items
}

describe('mountMilkdown', () => {
  const hosts: MilkdownHost[] = []

  afterEach(() => {
    for (const host of hosts) host.destroy()
    hosts.length = 0
    document.body.innerHTML = ''
  })

  it('挂上之后能改字，并交回 Markdown', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    let latest = ''
    const host = await mountMilkdown({
      root,
      markdown: '# 标题\n\n第一段。',
      onChange: (markdown) => {
        latest = markdown
      }
    })
    hosts.push(host)
    expect(host.getMarkdown()).toContain('第一段')
    const prose = root.querySelector('.ProseMirror')
    expect(prose).not.toBeNull()
    const paragraph = root.querySelector('p')
    expect(paragraph?.textContent).toContain('第一段')
    host.editor().action((ctx) => {
      const view = ctx.get(editorViewCtx)
      const pos = view.state.doc.content.size - 1
      view.dispatch(view.state.tr.insertText('改', pos))
    })
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(latest).toContain('改')
  })

  it('段尾回车新起的空段落写回零宽空行，空行能存下来', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    let latest = ''
    const host = await mountMilkdown({
      root,
      markdown: '第一段。\n\n第二段。',
      onChange: (markdown) => {
        latest = markdown
      }
    })
    hosts.push(host)
    host.editor().action((ctx) => {
      const view = ctx.get(editorViewCtx)
      // 第一段正文的末尾:内容起点 1 加上文字长度
      const pos = 1 + (view.state.doc.firstChild?.content.size ?? 0)
      view.dispatch(view.state.tr.split(pos))
    })
    await new Promise((resolve) => setTimeout(resolve, 300))
    // 编辑器里确实拆出了一段空段落
    expect(root.querySelectorAll('.ProseMirror > p').length).toBe(3)
    expect(latest).not.toContain('<br')
    // 空段落写成一个零宽空行（`LIVE_GAP`），源码里真的多出一段；
    // 预览、源码档和重新打开都按空段落排出来，不再是「按回车没反应」。
    expect(host.getMarkdown()).toBe('第一段。\n\n​\n\n第二段。\n')
    // 再解析回来还是原来那段空段落，零宽字符不会进文档。
    expect(host.normalize(host.getMarkdown() ?? '')).toBe('第一段。\n\n​\n\n第二段。\n')
  })

  it('标题后面新起的空段落也写回零宽空行', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const host = await mountMilkdown({
      root,
      markdown: '# 标题',
      onChange: () => undefined
    })
    hosts.push(host)
    host.editor().action((ctx) => {
      const view = ctx.get(editorViewCtx)
      view.dispatch(
        view.state.tr.insert(
          view.state.doc.content.size,
          view.state.schema.nodes.paragraph.create()
        )
      )
    })
    expect(host.getMarkdown()).toBe('# 标题\n\n​\n')
  })

  it('代码块后面由编辑器补的收尾空段落不写进源码', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const host = await mountMilkdown({
      root,
      markdown: '前言\n\n```\ncode\n```',
      onChange: () => undefined
    })
    hosts.push(host)
    host.editor().action((ctx) => {
      const view = ctx.get(editorViewCtx)
      view.dispatch(
        view.state.tr.insert(
          view.state.doc.content.size,
          view.state.schema.nodes.paragraph.create()
        )
      )
    })
    expect(host.getMarkdown()).not.toContain('​')
    expect(host.getMarkdown()).toBe('前言\n\n```\ncode\n```\n')
  })

  it('任务项的勾选框挂上时不丢，勾选后写回 - [x]', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    let latest = ''
    const host = await mountMilkdown({
      root,
      markdown: '- [ ] 待办一项',
      onChange: (markdown) => {
        latest = markdown
      }
    })
    hosts.push(host)
    // 勾选框是 GFM paragraph 处理器补的；写回规则不能把它丢掉。
    expect(host.getMarkdown()).toContain('- [ ]')
    let pos = 0
    host.editor().action((ctx) => {
      const view = ctx.get(editorViewCtx)
      view.state.doc.descendants((node, where) => {
        if (node.type.name === 'list_item') pos = where
        return true
      })
    })
    host.editor().action((ctx) => {
      const view = ctx.get(editorViewCtx)
      view.dispatch(view.state.tr.setNodeAttribute(pos, 'checked', true))
    })
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(latest).toContain('- [x] 待办一项')
    expect(host.getMarkdown()).toContain('- [x] 待办一项')
  })

  it('只有勾选框的空任务项：重新打开仍是任务项，写回不塞 <br />', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const host = await mountMilkdown({
      root,
      markdown: '- [ ]\n- [x]\n',
      onChange: () => {}
    })
    hosts.push(host)
    const items: { checked: unknown; text: string }[] = []
    host.editor().action((ctx) => {
      const view = ctx.get(editorViewCtx)
      view.state.doc.descendants((node) => {
        if (node.type.name === 'list_item') {
          items.push({ checked: node.attrs.checked, text: node.textContent })
        }
        return undefined
      })
    })
    // GFM 的记号化要求 `]` 后面还有字，裸 `- [ ]` 本来会落成文字 `[ ]` 的普通列表项。
    expect(items).toEqual([
      { checked: false, text: '' },
      { checked: true, text: '' }
    ])
    expect([...root.querySelectorAll('.md-task-box')].map((box) => box.getAttribute('aria-checked'))).toEqual([
      'false',
      'true'
    ])
    const markdown = host.getMarkdown() ?? ''
    expect(markdown).not.toContain('<br')
    expect(markdown).toContain('- [ ] ')
    expect(markdown).toContain('- [x] ')
  })

  it('正文里夹着的 <br> 不当作空段落', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const host = await mountMilkdown({
      root,
      markdown: '第一行<br />第二行',
      onChange: () => {}
    })
    hosts.push(host)
    expect(host.getMarkdown()).toContain('<br />')
    expect(host.getMarkdown()).toContain('第一行')
    expect(host.getMarkdown()).toContain('第二行')
  })

  it('关掉自带的工具栏和块手柄', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const host = await mountMilkdown({
      root,
      markdown: '一段。',
      onChange: () => {}
    })
    hosts.push(host)
    expect(root.querySelector('.milkdown-toolbar')).toBeNull()
    expect(root.querySelector('.milkdown-block-handle')).toBeNull()
  })

  it('底栏加粗作用在当前选区，并交回带记号的正文', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    let latest = ''
    const host = await mountMilkdown({
      root,
      markdown: '第一段。',
      onChange: (markdown) => {
        latest = markdown
      }
    })
    hosts.push(host)
    host.editor().action((ctx) => {
      const view = ctx.get(editorViewCtx)
      const start = 1
      const end = start + '第一'.length
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, start, end)))
    })
    expect(host.run({ kind: 'mark', name: 'bold' })).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(host.getMarkdown()).toContain('**第一**段。')
  })

  it('图片插在光标处，单独成段，光标停到下一段', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const host = await mountMilkdown({ root, markdown: '前面。\n\n后面。', onChange: () => {} })
    hosts.push(host)
    host.editor().action((ctx) => {
      const view = ctx.get(editorViewCtx)
      // 第一段段尾：内容起点 1 + 三个字
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)))
    })
    expect(host.run({ kind: 'image', url: 'assets/a b.png' })).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 300))
    // 相对路径里的空格按 CommonMark 编码。图片单独成段：预览才会包成
    // 带缩放角柄的媒体盒子（段落里夹着文字时预览按行内排，没有角柄）。
    expect(host.getMarkdown()).toContain('前面。\n\n![](assets/a%20b.png)')
    const state = host.editor().action((ctx) => {
      const view = ctx.get(editorViewCtx)
      const imageParagraph = view.state.doc.child(1)
      return {
        from: view.state.selection.from,
        empty: view.state.selection.empty,
        image: imageParagraph.firstChild?.type.name,
        imageOnly: imageParagraph.childCount === 1
      }
    })
    expect(state.image).toBe('image')
    expect(state.imageOnly).toBe(true)
    // 段后另起一段：光标在那里，接着输入的字不会和图片挤进同一段。
    expect(state.from).toBe(9)
    expect(state.empty).toBe(true)
  })

  it('图片按钮有选区时把选中的字当别名', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const host = await mountMilkdown({ root, markdown: '第一段。', onChange: () => {} })
    hosts.push(host)
    host.editor().action((ctx) => {
      const view = ctx.get(editorViewCtx)
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 3)))
    })
    expect(host.run({ kind: 'image', url: 'https://example.com/a.png' })).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 300))
    // 外部链接原样写，不做百分号编码；选中的文字变成别名；图片独占一段。
    expect(host.getMarkdown()).toContain('![第一](https://example.com/a.png)\n\n段。')
  })

  it('夹在文字里的图片也包成媒体盒子，带缩放角柄', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const host = await mountMilkdown({
      root,
      markdown: '前面![](assets/a.png)后面',
      onChange: () => {}
    })
    hosts.push(host)
    // 以前只有「整段只有一张图」才换成预览 widget；行内图是一颗裸 <img>，
    // 没有媒体盒子也就没有角柄。现在图片节点自带节点视图。
    const box = root.querySelector('p.md-p > .md-media-box[data-kind="image"]')
    expect(box).not.toBeNull()
    expect(box?.querySelector('img.md-img')?.getAttribute('alt')).toBe('')
    expect(box?.querySelector('.md-resize-handle')).not.toBeNull()
    // 段落文字还在图片两侧，没有被拆成三段。
    expect(root.querySelector('p.md-p')?.textContent).toBe('前面后面')
  })

  it('写回还没落定时说自己有未写回的改动；整篇替换不算', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const host = await mountMilkdown({ root, markdown: '# 标题\n\n一段。', onChange: () => {} })
    hosts.push(host)
    // 挂载 / 规范化自己那一轮写回先落定。
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(host.pendingWrite()).toBe(false)

    host.editor().action((ctx) => {
      const view = ctx.get(editorViewCtx)
      view.dispatch(view.state.tr.insertText('改', view.state.doc.content.size - 1))
    })
    // markdownUpdated 有 200ms 防抖：这期间编辑器比源码新，不能被外部正文反推覆盖。
    expect(host.pendingWrite()).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 350))
    expect(host.pendingWrite()).toBe(false)

    // 外部推过来的整篇替换是「源码 → 编辑器」，不改源码，不算待写回。
    host.setMarkdown('# 标题\n\n两段。')
    expect(host.pendingWrite()).toBe(false)
  })

  it('表格整篇替换补的空段不算待写回，也不会在防抖之后改源码', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const seen: string[] = []
    const host = await mountMilkdown({
      root,
      markdown: '一段。',
      onChange: (markdown) => {
        seen.push(markdown)
      }
    })
    hosts.push(host)
    await new Promise((resolve) => setTimeout(resolve, 300))
    seen.length = 0
    // 表格不是段落。替换之后编辑器会在文末补一个空段。这不是用户改的：
    // 算成待写回的话，接下来的撤销推不进编辑器，防抖到点还会把旧表格写回源码。
    host.setMarkdown('| 列 | 值 |\n| --- | --- |\n| cat | dog |\n')
    expect(host.pendingWrite()).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 350))
    expect(seen).toEqual([])
    expect(host.pendingWrite()).toBe(false)
  })

  it('折叠块解析成可编辑节点：标题是输入框，正文跟着节点写回', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const host = await mountMilkdown({
      root,
      markdown: '<details>\n<summary>折叠</summary>\n\n正文。\n\n- 列表\n\n</details>',
      onChange: () => {}
    })
    hosts.push(host)
    const view = root.querySelector<HTMLInputElement>('.md-live-details-title')
    expect(view).not.toBeNull()
    expect(view?.value).toBe('折叠')
    // 正文是编辑器的内容，不是预览画出来的只读块。
    expect(root.querySelector('.md-live-details .md-live-details-body p')?.textContent).toBe('正文。')
    expect(root.querySelector('.md-live-details .md-live-details-body li')?.textContent).toBe('列表')

    view!.value = '新标题'
    view!.dispatchEvent(new window.Event('input', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 100))
    const markdown = host.getMarkdown() ?? ''
    expect(markdown).toContain('<summary>新标题</summary>')
    expect(markdown).toContain('正文。')
    expect(markdown).toContain('- 列表')
  })

  it('折叠块插入时是空的：标题和正文都从无到有', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const host = await mountMilkdown({ root, markdown: '前面。', onChange: () => {} })
    hosts.push(host)
    expect(host.run({ kind: 'details' })).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 300))
    const markdown = host.getMarkdown() ?? ''
    expect(markdown).toContain('<details open>')
    expect(markdown).toContain('<summary></summary>')
    expect(markdown).not.toContain('标题')
    expect(markdown).not.toContain('内容')
    const input = root.querySelector<HTMLInputElement>('.md-live-details-title')
    expect(input?.value).toBe('')
    expect(root.querySelector('.md-live-details-title')?.getAttribute('placeholder')).toBe('标题')
    const body = root.querySelector('.md-live-details .md-live-details-body')
    expect(body?.textContent).toBe('')
  })

  it('七级标题按七个 # 写回', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const host = await mountMilkdown({ root, markdown: '第七节', onChange: () => {} })
    hosts.push(host)
    expect(host.run({ kind: 'heading', level: 7 })).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(host.getMarkdown()).toContain('####### 第七节')
  })

  it('提示块写成独占一行的标记', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const host = await mountMilkdown({ root, markdown: '注意这里', onChange: () => {} })
    hosts.push(host)
    expect(host.run({ kind: 'quote', callout: 'note' })).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(host.getMarkdown()).toContain('> [!NOTE]')
    expect(host.getMarkdown()).toContain('> 注意这里')
  })

  it('标题带上源码行号，目录才能跳过去', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const host = await mountMilkdown({
      root,
      markdown: '# 甲\n\n甲正文。\n\n## 乙',
      onChange: () => {}
    })
    hosts.push(host)
    await new Promise((resolve) => setTimeout(resolve, 50))
    const headings = [...root.querySelectorAll('h1, h2')]
    expect(headings.map((node) => node.getAttribute('data-line'))).toEqual(['0', '4'])

    const nested = document.createElement('div')
    document.body.append(nested)
    const nestedHost = await mountMilkdown({
      root: nested,
      markdown: '# 第一节\n\n第一节正文。\n\n## 第二节\n\n第二节正文。',
      onChange: () => {}
    })
    hosts.push(nestedHost)
    await new Promise((resolve) => setTimeout(resolve, 50))
    const lines = [...nested.querySelectorAll('h1, h2')].map((node) => node.getAttribute('data-line'))
    expect(lines).toEqual(['0', '4'])

    const folded = document.createElement('div')
    document.body.append(folded)
    const foldHost = await mountMilkdown({
      root: folded,
      markdown: '# 第一节\n\n第一节正文。\n\n## 第二节\n\n第二节正文。',
      onChange: () => {},
      readFold: () => ({
        headings: [
          heading('di-yi-jie', 1, '第一节', 0),
          heading('di-er-jie', 2, '第二节', 4)
        ],
        folded: new Set(),
        onToggle: () => {}
      })
    })
    hosts.push(foldHost)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(folded.querySelectorAll('[data-fold-key]').length).toBe(2)
    // 实时档不再往标题前塞预览档那枚 H 层级标 / 折叠箭头。
    expect(folded.querySelectorAll('.md-h-fold-btn, .md-h-level').length).toBe(0)
  })

  it('行号对不上时，按标题文字补折叠装饰', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const host = await mountMilkdown({
      root,
      markdown: '# 第一节\n\n第一节正文。\n\n## 第二节\n\n第二节正文。',
      onChange: () => {},
      readFold: () => ({
        headings: [
          heading('di-yi-jie', 1, '第一节', 6),
          heading('di-er-jie', 2, '第二节', 10)
        ],
        folded: new Set(),
        onToggle: () => {}
      })
    })
    hosts.push(host)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(root.querySelectorAll('[data-fold-key]').length).toBe(2)
    expect(host.getMarkdown()).not.toContain('H1')
  })

  it('底栏按下时按页面选区记范围', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const host = await mountMilkdown({
      root,
      markdown: '第一段。',
      onChange: () => {}
    })
    hosts.push(host)
    const paragraph = root.querySelector('p')
    const node = paragraph?.firstChild
    expect(node).not.toBeNull()
    const range = document.createRange()
    range.setStart(node as Text, 0)
    range.setEnd(node as Text, 2)
    const selection = document.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    host.keepSelection()
    expect(host.run({ kind: 'mark', name: 'italic' })).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(host.getMarkdown()).toContain('*第一*段。')
  })

  it('折叠装饰不写进标题正文', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const host = await mountMilkdown({
      root,
      markdown: '# 甲\n\n甲正文。',
      onChange: () => {},
      readFold: () => ({
        headings: [
          {
            key: 'jia',
            level: 1,
            title: '甲',
            line: 0,
            endLine: 4,
            parentKey: null,
            childKeys: [],
            depth: 0,
            foldable: true
          }
        ],
        folded: new Set(),
        onToggle: () => {}
      })
    })
    hosts.push(host)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(root.querySelectorAll('[data-fold-key]').length).toBe(1)
    expect(root.querySelectorAll('.md-h-fold-btn').length).toBe(0)
    expect(host.getMarkdown()).toContain('# 甲')
    expect(host.getMarkdown()).not.toContain('H1')
  })

  it('折叠只藏起标题后面的块，标题本身还在', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const host = await mountMilkdown({
      root,
      markdown: '# 第一节\n\n第一节正文。\n\n## 第二节\n\n第二节正文。',
      onChange: () => {},
      readFold: () => ({
        headings: [
          heading('di-yi-jie', 1, '第一节', 0),
          heading('di-er-jie', 2, '第二节', 4)
        ],
        folded: new Set(['di-er-jie']),
        onToggle: () => {}
      })
    })
    hosts.push(host)
    await new Promise((resolve) => setTimeout(resolve, 50))
    const hidden = [...root.querySelectorAll('.md-fold-hidden')].map((node) => node.textContent)
    expect(hidden).toEqual(['第二节正文。'])
    expect(root.textContent).toContain('第一节正文。')
    expect(root.querySelectorAll('[data-folded="true"]').length).toBe(1)
  })

  it('块上带着预览用的 class，边距才能对上', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const host = await mountMilkdown({
      root,
      markdown: '# 甲\n\n一段。\n\n> 引用。\n\n- 一项\n\n---\n\n![封面](a.png)',
      onChange: () => {}
    })
    hosts.push(host)
    expect(root.querySelector('h1')?.className).toContain('md-h1')
    expect(root.querySelector('p')?.classList.contains('md-p')).toBe(true)
    expect(root.querySelector('blockquote')?.classList.contains('md-quote')).toBe(true)
    expect(root.querySelector('hr')?.classList.contains('md-hr')).toBe(true)
    const img = [...root.querySelectorAll('img')].find((node) => node.getAttribute('alt') === '封面')
    expect(img?.classList.contains('md-img')).toBe(true)
  })

  it('图片不走懒加载', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const host = await mountMilkdown({
      root,
      markdown: '![封面](a.png)',
      onChange: () => {}
    })
    hosts.push(host)
    const img = [...root.querySelectorAll('img')].find((node) => node.getAttribute('alt') === '封面')
    expect(img?.getAttribute('src')).toBe('a.png')
    expect(img?.getAttribute('loading')).toBeNull()
  })

  it('公式围栏画成预览，不留成源码块', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const host = await mountMilkdown({
      root,
      markdown: '```math\nE=mc^2\n```',
      onChange: () => {},
      preview: {
        body: () => '```math\nE=mc^2\n```',
        prefixLines: () => 0,
        replaceBody: () => {},
        resolveImage: () => null,
        renderDiagram: () => null,
        renderMath: (tex) => tex,
        highlight: (code) => code,
        copyCodeLabel: '复制',
        tableLabels: {
          addRow: '',
          addColumn: '',
          delRow: '',
          delColumn: '',
          editHint: '',
          resizeColumn: '',
          resizeRow: '',
          rowHandle: '',
          colHandle: '',
          headerLocked: '',
          insertRowAbove: '',
          insertRowBelow: '',
          insertColumnLeft: '',
          insertColumnRight: '',
          colAlign: '',
          alignDefault: '',
          alignLeft: '',
          alignCenter: '',
          alignRight: ''
        },
        resolveWiki: () => null,
        onWikiClick: () => {},
        wikiLabels: { create: (name) => name, missing: (name) => name, unsupportedEmbed: (name) => name }
      }
    })
    hosts.push(host)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(root.querySelector('.md-math-block')?.textContent).toContain('E=mc^2')
  })

  it('Setext / 引用定义 / 脚注写回后不堆反斜杠，再挂一次还是同一份正文', async () => {
    const doc = [
      '# 写回',
      '',
      '标题行',
      '===',
      '',
      '裸 https://example.com 与 [参考][ref]。',
      '',
      '[ref]: https://example.com',
      '',
      '脚注[^1]。',
      '',
      '[^1]: 说明',
      '',
      'www.example.com 与 user@example.com。'
    ].join('\n')
    const root = document.createElement('div')
    document.body.append(root)
    const host = await mountMilkdown({ root, markdown: doc, onChange: () => {} })
    hosts.push(host)
    const written = host.getMarkdown() ?? ''
    // Setext 的 `===` 原样留下；标题本身不能被吞成 H1/H2。
    expect(written).toContain('标题行\n===')
    expect(root.querySelector('h1')?.textContent).toBe('写回')
    // remark 会给裸网址加 `https\://`，那是源码里的转义，编辑器画出来不该有反斜杠。
    expect(root.textContent).toContain('https://example.com')
    expect(root.textContent).toContain('www.example.com')
    expect(root.textContent).toContain('user@example.com')
    expect(root.textContent).not.toContain('\\')
    // 写回结果再挂一次，输出不再变化：不会每次编辑都多一层转义。
    const again = document.createElement('div')
    document.body.append(again)
    const second = await mountMilkdown({ root: again, markdown: written, onChange: () => {} })
    hosts.push(second)
    expect(second.getMarkdown()).toBe(written)
  })

  it('硬换行画成 <br>,写回改用反斜杠换行,再挂一次不变', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const host = await mountMilkdown({ root, markdown: '第一行  \n第二行', onChange: () => {} })
    hosts.push(host)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(root.querySelectorAll('br').length).toBe(1)
    const written = host.getMarkdown() ?? ''
    // remark 的 break 节点写回是「反斜杠 + 换行」；语义与两空格相同。
    expect(written).toContain('第一行\\\n第二行')
    const again = document.createElement('div')
    document.body.append(again)
    const second = await mountMilkdown({ root: again, markdown: written, onChange: () => {} })
    hosts.push(second)
    expect(second.getMarkdown()).toBe(written)
  })

  it('软换行画成 <br>(预览靠 pre-wrap 换行),写回仍是普通换行', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const host = await mountMilkdown({ root, markdown: '第一行\n第二行', onChange: () => {} })
    hosts.push(host)
    await new Promise((resolve) => setTimeout(resolve, 50))
    // ProseMirror 里换行就是 break 节点；不能再叠一个源码里的 `\n`，否则会空一行。
    expect(root.querySelectorAll('br').length).toBe(1)
    expect(root.querySelector('p')?.textContent).toBe('第一行第二行')
    expect(host.getMarkdown()).toContain('第一行\n第二行')
  })

  it('尖括号邮箱按原文文字排,不画成 mailto 链接', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const host = await mountMilkdown({ root, markdown: '<user@example.com>', onChange: () => {} })
    hosts.push(host)
    await new Promise((resolve) => setTimeout(resolve, 50))
    // 预览只认 `<https://…>` 的尖括号自动链接;邮箱按文字排,这里保持同一口径。
    expect(root.querySelector('a')).toBeNull()
    expect(root.querySelector('.ProseMirror')?.textContent).toContain('<user@example.com>')
    expect(host.getMarkdown()).toContain('user')
  })

  it('normalize 把源码走一遍和挂载后的 getMarkdown 一致', async () => {
    const doc = [
      '# 列表',
      '',
      '- 甲',
      '  - 甲一',
      '    - 甲一一',
      '- 乙',
      '',
      '标题行',
      '===',
      '',
      '裸 https://example.com 与 [参考][ref]。',
      '',
      '[ref]: https://example.com'
    ].join('\n')
    const root = document.createElement('div')
    document.body.append(root)
    const host = await mountMilkdown({ root, markdown: doc, onChange: () => {} })
    hosts.push(host)
    // MilkNote 靠这个等式判断「文档变了只是重排了源码」，切视图才不改源码。
    expect(host.normalize(doc)).toBe(host.getMarkdown())
  })

  it('没有选区时，高亮先放占位词并选中，接着输入就是高亮', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const host = await mountMilkdown({
      root,
      markdown: '第一段。',
      onChange: () => {}
    })
    hosts.push(host)
    expect(host.run({ kind: 'wrap', before: '==' })).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(host.getMarkdown()).toContain('==高亮==')
    host.editor().action((ctx) => {
      const view = ctx.get(editorViewCtx)
      view.dispatch(view.state.tr.insertText('重点'))
    })
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(host.getMarkdown()).toContain('==重点==')
  })

  it('键入 -[] 和 - [] 当场变成任务项，光标留在正文后面', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const host = await mountMilkdown({ root, markdown: '甲', onChange: () => {} })
    hosts.push(host)
    const view = viewOf(host)
    clearFirstParagraph(view)

    typeChars(view, '-[]')
    expect(listItems(view)).toEqual([])
    expect(view.state.doc.textContent).toBe('-[]')

    typeChars(view, ' SSS')
    expect(listItems(view)).toEqual([{ checked: false, text: 'SSS' }])
    expect(view.state.selection.$head.parentOffset).toBe('SSS'.length)
    expect(host.getMarkdown()).toContain('- [ ] SSS')
    expect(root.querySelectorAll('.md-task-box').length).toBe(1)

    const entered = view.someProp('handleKeyDown', (fn) =>
      fn(view, new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter' }))
    )
    expect(entered).toBe(true)
    typeChars(view, '- [] xxx')
    expect(listItems(view)).toEqual([
      { checked: false, text: 'SSS' },
      { checked: false, text: 'xxx' }
    ])
    expect(host.getMarkdown()).toContain('- [ ] xxx')
    expect(host.getMarkdown()).not.toContain('-[]')
    expect(host.getMarkdown()).not.toContain('- []')
  })

  it('键入 -[x] 收成已勾选，- [x] 仍走自带规则', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const host = await mountMilkdown({ root, markdown: '甲', onChange: () => {} })
    hosts.push(host)
    const view = viewOf(host)
    clearFirstParagraph(view)
    typeChars(view, '-[x] 已做')
    expect(listItems(view)).toEqual([{ checked: true, text: '已做' }])
    expect(host.getMarkdown()).toContain('- [x] 已做')

    clearFirstParagraph(view)
    typeChars(view, '- [x] 标准')
    expect(listItems(view)).toEqual([{ checked: true, text: '标准' }])
    expect(host.getMarkdown()).toContain('- [x] 标准')
  })

  it('一次插入整段宽松任务也收成复选框，有序记号留在有序列表里', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const host = await mountMilkdown({ root, markdown: '甲', onChange: () => {} })
    hosts.push(host)
    const view = viewOf(host)
    clearFirstParagraph(view)
    // 插在光标处，光标落到正文末尾，和粘贴同一条路。输入规则不跑。
    view.dispatch(view.state.tr.insertText('-[] SSS'))
    expect(listItems(view)).toEqual([{ checked: false, text: 'SSS' }])

    clearFirstParagraph(view)
    view.dispatch(view.state.tr.insertText('1. [] 第一'))
    expect(listItems(view)).toEqual([{ checked: false, text: '第一' }])
    expect(view.state.doc.firstChild?.type.name).toBe('ordered_list')
    expect(host.getMarkdown()).toContain('1. [ ] 第一')
  })

  it('- [x](url) 不是任务，围栏和撤销替换也不收', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const host = await mountMilkdown({ root, markdown: '甲', onChange: () => {} })
    hosts.push(host)
    const view = viewOf(host)
    clearFirstParagraph(view)
    typeChars(view, '- [x](https://x.test/a)')
    expect(listItems(view).every((item) => item.checked == null)).toBe(true)
    expect(root.querySelector('.md-task-box')).toBeNull()
    expect(host.getMarkdown()).toContain('https://x.test/a')

    const fenced = document.createElement('div')
    document.body.append(fenced)
    const codeHost = await mountMilkdown({ root: fenced, markdown: '```\ncode\n```\n', onChange: () => {} })
    hosts.push(codeHost)
    const codeView = viewOf(codeHost)
    let inside = -1
    codeView.state.doc.descendants((node, pos) => {
      if (node.type.name === 'code_block') {
        inside = pos + 1
        return false
      }
      return true
    })
    expect(inside).toBeGreaterThan(0)
    codeView.dispatch(codeView.state.tr.setSelection(TextSelection.create(codeView.state.doc, inside)))
    typeChars(codeView, '-[] SSS')
    expect(listItems(codeView)).toEqual([])
    expect(codeHost.getMarkdown()).toContain('-[] SSS')

    clearFirstParagraph(view)
    const loose = view.state.tr.insertText('-[] 甲', 1, 1)
    view.dispatch(loose.setMeta('history', { redo: false }))
    expect(view.state.doc.textContent).toBe('-[] 甲')
    expect(listItems(view)).toEqual([])
  })

  it('光标离开空的 -[] 后收成空任务项', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const host = await mountMilkdown({ root, markdown: '甲\n\n乙', onChange: () => {} })
    hosts.push(host)
    const view = viewOf(host)
    let from = -1
    view.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === '乙') from = pos
      return true
    })
    expect(from).toBeGreaterThan(0)
    view.dispatch(view.state.tr.insertText('-[]', from, from + 1))
    let end = -1
    view.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === '-[]') end = pos + node.text.length
      return true
    })
    expect(end).toBeGreaterThan(0)
    // 光标还在空记号上时不改。
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end)))
    expect(listItems(view)).toEqual([])
    // 离开这一行才收成空任务项。
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)))
    expect(listItems(view)).toEqual([{ checked: false, text: '' }])
    expect(host.getMarkdown()).toContain('- [ ]')
  })
})

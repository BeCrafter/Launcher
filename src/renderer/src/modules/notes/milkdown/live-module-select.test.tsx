import { afterEach, describe, expect, it } from 'vitest'
import { editorViewCtx } from '@milkdown/kit/core'
import { TextSelection } from '@milkdown/prose/state'
import type { EditorView } from '@milkdown/prose/view'
import { mountMilkdown, type MilkdownHost } from './host'
import type { PreviewSurfaceHandlers } from './preview-surface'

const mounted: { host: MilkdownHost; root: HTMLElement }[] = []

afterEach(async () => {
  while (mounted.length > 0) {
    const item = mounted.pop()!
    await item.host.destroy()
    item.root.remove()
  }
})

function previewOf(body: () => string): PreviewSurfaceHandlers {
  return {
    body,
    prefixLines: () => 0,
    replaceBody: () => {},
    resolveImage: (src: string) => src,
    renderDiagram: () => null,
    renderMath: () => null,
    highlight: (code: string) => code,
    copyCodeLabel: 'Copy',
    tableLabels: {
      addRow: 'add row',
      addColumn: 'add column',
      delRow: 'delete row',
      delColumn: 'delete column',
      editHint: 'edit',
      resizeColumn: 'resize column',
      resizeRow: 'resize row',
      rowHandle: 'row',
      colHandle: 'column',
      headerLocked: 'header',
      insertRowAbove: 'above',
      insertRowBelow: 'below',
      insertColumnLeft: 'left',
      insertColumnRight: 'right',
      colAlign: 'align',
      alignDefault: 'default',
      alignLeft: 'left',
      alignCenter: 'center',
      alignRight: 'right'
    },
    resolveWiki: () => null,
    onWikiClick: () => {},
    wikiLabels: {
      create: (target: string) => target,
      missing: (target: string) => target,
      unsupportedEmbed: (target: string) => target
    }
  }
}

interface Mounted {
  host: MilkdownHost
  view: EditorView
  root: HTMLElement
  layer: HTMLElement
  replaced: () => string | null
}

/** 预览外壳里的表格 / 媒体 / 围栏已经画出内容。没有这类外壳时立刻返回。 */
async function widgetsPainted(root: HTMLElement): Promise<void> {
  const deadline = Date.now() + 1000
  for (;;) {
    if (widgetsReady(root)) return
    if (Date.now() >= deadline) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

function widgetsReady(root: HTMLElement): boolean {
  for (const host of root.querySelectorAll('[data-live-table]')) {
    if (host.querySelector('.md-table') === null) return false
  }
  for (const host of root.querySelectorAll('[data-live-media]')) {
    if (host.querySelector('.md-media-box') === null) return false
  }
  for (const host of root.querySelectorAll('[data-live-fence], [data-live-html]')) {
    if (host.childElementCount === 0) return false
  }
  return true
}

async function mount(markdown: string): Promise<Mounted> {
  const root = document.createElement('div')
  root.className = 'notes-milk notes-preview-body'
  document.body.append(root)
  let current = markdown
  let replaced: string | null = null
  const preview = previewOf(() => current)
  preview.replaceBody = (next) => {
    replaced = next
    current = next
  }
  const host = await mountMilkdown({
    root,
    markdown,
    preview,
    onChange: (next) => {
      current = next
    }
  })
  mounted.push({ host, root })
  // 壳是同步挂上的，里面的 React 树要再等一拍。固定 20ms 在整套测试把机器
  // 占满时会赶在提交之前查 DOM（外壳在，.md-table 还没有）。
  await widgetsPainted(root)
  const view = host.editor().action((ctx) => ctx.get(editorViewCtx))
  const layer = root.querySelector<HTMLElement>('.live-module-layer')
  expect(layer).not.toBeNull()
  expect(root.dataset.liveModules).toBe('')
  return { host, view, root, layer: layer!, replaced: () => replaced }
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
  view.dispatch(
    view.state.tr.setSelection(TextSelection.create(view.state.doc, textPos(view, needle, offset)))
  )
}

function key(view: EditorView, name: string): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key: name,
    code: name,
    bubbles: true,
    cancelable: true
  })
  view.dom.dispatchEvent(event)
  return event
}

function mouse(
  target: Element,
  type: 'mousedown' | 'click' | 'pointerdown' | 'pointermove',
  init: MouseEventInit = {}
): void {
  target.dispatchEvent(
    new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      button: 0,
      detail: 1,
      ...init
    })
  )
}

function clickModule(target: Element): void {
  mouse(target, 'mousedown')
  mouse(target, 'click')
}

/** 单击格子：先按下（onPointerDown 记落点）再 click。 */
function clickCell(target: Element): void {
  mouse(target, 'pointerdown')
  mouse(target, 'click')
}

function hoverModule(target: Element): void {
  mouse(target, 'pointermove')
}

function query<T extends Element>(root: HTMLElement, selector: string): T {
  const found = root.querySelector<T>(selector)
  if (found === null) throw new Error(`missing ${selector}`)
  return found
}

function selectedKind(layer: HTMLElement): string | null {
  return layer.getAttribute('data-selected')
}

/** jsdom 没有布局，给外框一个正尺寸，角标才会显示。 */
function sized(element: Element): void {
  sizedAt(element, 10, 20, 180, 90)
}

/** 指定位置的尺寸：同一页里有多个模块时，用来分辨浮层画在谁身上。 */
function sizedAt(
  element: Element,
  left: number,
  top: number,
  width: number,
  height: number
): void {
  const rect = {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({})
  } as DOMRect
  element.getBoundingClientRect = () => rect
  for (const inner of Array.from(
    element.querySelectorAll(
      '.md-media-box, .md-table, .md-align, .md-diagram, .md-embed, .md-math-block, .md-code-block'
    )
  )) {
    inner.getBoundingClientRect = () => rect
  }
}

function deleteBadge(root: HTMLElement): HTMLButtonElement {
  return query<HTMLButtonElement>(root, '.live-module-delete')
}

async function settled(host: MilkdownHost): Promise<string> {
  await new Promise((resolve) => setTimeout(resolve, 30))
  return host.getMarkdown() ?? ''
}

describe('实时档模块选中与删除', () => {
  it('独占图片段落：单击选中，Delete 删掉整段', async () => {
    const { host, view, root, layer } = await mount('前面。\n\n![图](a.png)\n\n后面。\n')
    const widget = query(root, '[data-live-media]')
    clickModule(widget)
    expect(selectedKind(layer)).toBe('media')
    key(view, 'Delete')
    const markdown = await settled(host)
    expect(markdown).not.toContain('![图]')
    expect(markdown).toContain('前面。')
    expect(markdown).toContain('后面。')
    expect(selectedKind(layer)).toBeNull()
  })

  it('表格连同表头上方的样式注释一起删除', async () => {
    const { host, view, root, layer } = await mount(
      '<!-- table: border -->\n\n| 甲 | 乙 |\n| --- | --- |\n| 1 | 2 |\n\n后面。\n'
    )
    const widget = query(root, '[data-live-table]')
    clickModule(widget)
    expect(selectedKind(layer)).toBe('table')
    key(view, 'Delete')
    const markdown = await settled(host)
    expect(markdown).not.toContain('| 甲 |')
    expect(markdown).not.toContain('table: border')
    expect(markdown).toContain('后面。')
  })

  it('表格选行 / 悬停行手柄时，外框与删除角标和原生表格框一起收起', async () => {
    const { root } = await mount('| 甲 | 乙 |\n| --- | --- |\n| 1 | 2 |\n\n后面。\n')
    const table = query(root, '[data-live-table]')
    const ring = query<HTMLElement>(root, '.live-module-ring')
    sized(table)
    // 悬停只认组件盒：外层包裹 div 的空白不算。
    hoverModule(query(root, '[data-live-table] .md-table'))
    expect(deleteBadge(root).hidden).toBe(false)
    expect(ring.hidden).toBe(false)

    // 行 / 列选中、悬停手柄、拖动排序都会在表格块上写 data-active。
    const block = query(root, '[data-live-table] .md-table-block')
    block.setAttribute('data-active', '')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(ring.hidden).toBe(true)
    expect(deleteBadge(root).hidden).toBe(true)

    // 行操作结束，原生表格框恢复，浮层也要恢复。
    block.removeAttribute('data-active')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(ring.hidden).toBe(false)
    expect(deleteBadge(root).hidden).toBe(false)

    // 指针直接落在行手柄上时，也立刻让位（不依赖 React 下一次渲染）。
    hoverModule(query(root, '[data-live-table] .md-table-row-handle:not(.locked)'))
    expect(ring.hidden).toBe(true)
    expect(deleteBadge(root).hidden).toBe(true)
  })

  it('格子编辑中指针落在输入框上：外框与删除角标继续跟着表格', async () => {
    const { root } = await mount('| 甲 | 乙 |\n| --- | --- |\n| 1 | 2 |\n')
    const ring = query<HTMLElement>(root, '.live-module-ring')
    sized(query(root, '[data-live-table] .md-table'))
    hoverModule(query(root, '[data-live-table] .md-table'))
    expect(ring.hidden).toBe(false)

    // 单击格子打开行内输入框；指针这时落在 textarea 上（不会额外产生 pointermove）。
    clickCell(query(root, '[data-live-table] td.md-cell-host'))
    await new Promise((resolve) => setTimeout(resolve, 20))
    const input = query<HTMLTextAreaElement>(root, '.md-cell-input')
    sized(query(root, '[data-live-table] .md-table'))

    // 输入框属于正文内容，不是表格的操作面：外框和角标不能因此收起，
    // 否则表格的 :hover 角柄还在、外框没了，就是「有角柄、没有外框」。
    hoverModule(input)
    expect(ring.hidden).toBe(false)
    expect(deleteBadge(root).hidden).toBe(false)
  })

  it('正文变化时悬停不丢：外框与删除角标继续留在原模块上', async () => {
    const { view, root } = await mount('| 甲 | 乙 |\n| --- | --- |\n| 1 | 2 |\n\n后面。\n')
    const ring = query<HTMLElement>(root, '.live-module-ring')
    sized(query(root, '[data-live-table] .md-table'))
    hoverModule(query(root, '[data-live-table] .md-table'))
    expect(ring.hidden).toBe(false)

    // 指针没动、正文变了（比如提交格子编辑后写回）：角柄仍是 :hover 亮着，
    // 外框不能先收起，否则同样是「有角柄、没有外框」。
    view.dispatch(view.state.tr.insertText('X', textPos(view, '后面。')))
    await new Promise((resolve) => setTimeout(resolve, 20))
    sized(query(root, '[data-live-table] .md-table'))
    expect(ring.hidden).toBe(false)
    expect(deleteBadge(root).hidden).toBe(false)
  })

  it('图片包裹层的空白不触发悬停，组件盒才出外框', async () => {
    const { root } = await mount('前面。\n\n![图](a.png)\n\n后面。\n')
    const widget = query(root, '[data-live-media]')
    const box = query(root, '[data-live-media] .md-media-box')
    const ring = query<HTMLElement>(root, '.live-module-ring')
    sized(widget)

    // 预览 widget 是整宽包裹 div：旁边的空白不算「悬停到组件上」。
    hoverModule(widget)
    expect(ring.hidden).toBe(true)
    expect(deleteBadge(root).hidden).toBe(true)

    // 组件盒本身才出框，与缩放柄的 :hover 一致。
    hoverModule(box)
    expect(ring.hidden).toBe(false)
    expect(deleteBadge(root).hidden).toBe(false)

    // 离开组件盒后按原宽限期（360ms）收起。
    hoverModule(widget)
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(ring.hidden).toBe(true)
    expect(deleteBadge(root).hidden).toBe(true)
  })

  it('选中一个表格后悬停另一个：同时只高亮指针所在的那块', async () => {
    const { root, layer } = await mount(
      '| 甲 | 乙 |\n| --- | --- |\n| 1 | 2 |\n\n中间。\n\n| 丙 | 丁 |\n| --- | --- |\n| 3 | 4 |\n'
    )
    const widgets = Array.from(root.querySelectorAll<HTMLElement>('[data-live-table]'))
    expect(widgets).toHaveLength(2)
    const frames = widgets.map((widget) => query<HTMLElement>(widget, '.md-table'))
    sizedAt(frames[0]!, 10, 20, 180, 90)
    sizedAt(frames[1]!, 210, 20, 120, 60)
    const ring = query<HTMLElement>(root, '.live-module-ring')

    // 在第一张表里点一下：光标落进格子，同时选中外层表格模块。
    clickModule(frames[0]!)
    expect(selectedKind(layer)).toBe('table')
    expect(ring.hidden).toBe(false)
    expect(ring.style.left).toBe('10px')
    expect(ring.style.width).toBe('180px')

    // 指针挪到第二张表的组件盒：外框和角标只跟着它，第一张表先收起。
    hoverModule(frames[1]!)
    expect(ring.hidden).toBe(false)
    expect(ring.style.left).toBe('210px')
    expect(ring.style.width).toBe('120px')
    expect(deleteBadge(root).hidden).toBe(false)
    expect(selectedKind(layer)).toBe('table')

    // 指针离开组件盒：外框和角标和缩放柄一起收起；选中状态本身还在。
    hoverModule(root)
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(ring.hidden).toBe(true)
    expect(deleteBadge(root).hidden).toBe(true)
    expect(selectedKind(layer)).toBe('table')
  })

  it('表格右下角柄算组件本身：角柄亮着时外框和角标也在', async () => {
    const { root } = await mount('| 甲 | 乙 |\n| --- | --- |\n| 1 | 2 |\n\n后面。\n')
    const widget = query(root, '[data-live-table]')
    const handle = query(root, '[data-live-table] .md-table-block > .md-resize-handle')
    const ring = query<HTMLElement>(root, '.live-module-ring')
    sized(widget)

    hoverModule(handle)
    expect(ring.hidden).toBe(false)
    expect(deleteBadge(root).hidden).toBe(false)

    hoverModule(widget)
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(ring.hidden).toBe(true)
    expect(deleteBadge(root).hidden).toBe(true)
  })

  it('图表围栏：单击选中，Delete 删整个围栏', async () => {
    const { host, view, root, layer } = await mount(
      '```mermaid\ngraph TD\nA-->B\n```\n\n后面。\n'
    )
    const widget = query(root, '[data-live-fence]')
    clickModule(widget)
    expect(selectedKind(layer)).toBe('diagram')
    key(view, 'Delete')
    const markdown = await settled(host)
    expect(markdown).not.toContain('mermaid')
    expect(markdown).not.toContain('graph TD')
    expect(markdown).toContain('后面。')
  })

  it('普通代码块：悬停出外框和角标，点角标删整块', async () => {
    const { host, root } = await mount('```bash\necho hi\n```\n\n后面。\n')
    const block = query(root, '.milkdown-code-block, .md-code-block')
    sized(block)
    hoverModule(block)
    const badge = deleteBadge(root)
    expect(badge.hidden).toBe(false)
    expect(root.querySelector('.live-module-chip')).toBeNull()
    badge.click()
    const markdown = await settled(host)
    expect(markdown).not.toContain('echo hi')
    expect(markdown).toContain('后面。')
  })

  it('折叠块：悬停出角标，点角标删整块', async () => {
    const { host, root, layer } = await mount(
      '<details open>\n<summary>标题</summary>\n\n正文。\n</details>\n\n后面。\n'
    )
    const details = query(root, '.md-live-details')
    sized(details)
    hoverModule(details)
    const badge = deleteBadge(root)
    expect(badge.hidden).toBe(false)
    badge.click()
    const markdown = await settled(host)
    expect(markdown).not.toContain('<details')
    expect(markdown).toContain('后面。')
    expect(selectedKind(layer)).toBeNull()
  })

  it('引用块：悬停出外框和角标，点角标删整块', async () => {
    const { host, root, layer } = await mount('> 引用正文。\n\n后面。\n')
    const quote = query(root, 'blockquote.md-quote')
    sized(quote)
    hoverModule(quote)
    const badge = deleteBadge(root)
    expect(badge.hidden).toBe(false)
    badge.click()
    const markdown = await settled(host)
    expect(markdown).not.toContain('引用正文')
    expect(markdown).toContain('后面。')
    expect(selectedKind(layer)).toBeNull()
  })

  it('行内图片：单击选中，Delete 只删图片节点', async () => {
    const { host, view, root, layer } = await mount('前面 ![图](a.png) 后面\n')
    const box = query(root, '.md-media-box')
    clickModule(box)
    expect(selectedKind(layer)).toBe('image')
    key(view, 'Delete')
    const markdown = await settled(host)
    expect(markdown).not.toContain('![图]')
    expect(markdown).toContain('前面')
    expect(markdown).toContain('后面')
  })

  it('模块后一段开头退格：删掉前一块，段落文字还在', async () => {
    const { host, view } = await mount('前面。\n\n![图](a.png)\n\n后面。\n')
    caret(view, '后面。', 0)
    key(view, 'Backspace')
    const markdown = await settled(host)
    expect(markdown).not.toContain('![图]')
    expect(markdown).toContain('前面。')
    expect(markdown).toContain('后面。')
  })

  it('模块前一段末尾 Delete：删掉后一块，段落文字还在', async () => {
    const { host, view } = await mount('前面。\n\n![图](a.png)\n\n后面。\n')
    caret(view, '前面。', '前面。'.length)
    key(view, 'Delete')
    const markdown = await settled(host)
    expect(markdown).not.toContain('![图]')
    expect(markdown).toContain('前面。')
    expect(markdown).toContain('后面。')
  })

  it('展开的折叠块不参与相邻退格', async () => {
    const { host, view } = await mount(
      '<details open>\n<summary>标题</summary>\n\n正文。\n</details>\n\n后面。\n'
    )
    caret(view, '后面。', 0)
    key(view, 'Backspace')
    const markdown = await settled(host)
    expect(markdown).toContain('<details')
    expect(markdown).toContain('正文。')
  })

  it('焦点在输入框里时 Delete 不删选中的模块', async () => {
    const { host, view, root, layer } = await mount(
      '```mermaid\ngraph TD\nA-->B\n```\n\n后面。\n'
    )
    clickModule(query(root, '[data-live-fence]'))
    expect(selectedKind(layer)).toBe('diagram')
    const input = document.createElement('input')
    root.append(input)
    input.focus()
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Delete', code: 'Delete', bubbles: true, cancelable: true })
    )
    const markdown = await settled(host)
    expect(markdown).toContain('graph TD')
    expect(selectedKind(layer)).toBeNull()
    expect(view.state.doc.textContent).toContain('后面。')
  })

  it('Esc 和点正文空白都会取消选中，但不改正文', async () => {
    const { host, view, root, layer } = await mount('前面。\n\n![图](a.png)\n\n后面。\n')
    const before = host.getMarkdown()

    clickModule(query(root, '[data-live-media]'))
    expect(selectedKind(layer)).toBe('media')
    key(view, 'Escape')
    expect(selectedKind(layer)).toBeNull()

    clickModule(query(root, '[data-live-media]'))
    expect(selectedKind(layer)).toBe('media')
    mouse(root, 'mousedown')
    expect(selectedKind(layer)).toBeNull()
    expect(host.getMarkdown()).toBe(before)
  })

  it('选中模块后焦点在 [data-live-selectable] 里也能 Delete', async () => {
    const { host, view, root } = await mount('```mermaid\ngraph TD\nA-->B\n```\n')
    clickModule(query(root, '[data-live-fence]'))
    const selectable = document.createElement('div')
    selectable.dataset.liveSelectable = ''
    root.append(selectable)
    const event = new KeyboardEvent('keydown', {
      key: 'Delete',
      code: 'Delete',
      bubbles: true,
      cancelable: true
    })
    selectable.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    const markdown = await settled(host)
    expect(markdown).not.toContain('graph TD')
    expect(view.state.doc.textContent).not.toContain('graph TD')
  })
})

describe('表格源文配对', () => {
  it('缩进伪表格后面的真表格不会串到伪表格的源码', async () => {
    const { root } = await mount(
      [
        '    | 伪 | 表 |',
        '    | --- | --- |',
        '    | 1 | 2 |',
        '',
        '| 真 | 表 |',
        '| --- | --- |',
        '| 3 | 4 |',
        '',
        '后面。',
        ''
      ].join('\n')
    )
    const live = Array.from(root.querySelectorAll<HTMLElement>('[data-live-table]'))
    expect(live).toHaveLength(1)
    expect(live[0]!.textContent).toContain('真')
    expect(live[0]!.textContent).not.toContain('伪')
  })

  it('表头带图片和加粗的 layout 表格仍配对到自己的源码', async () => {
    const { root } = await mount(
      [
        '<!-- table: layout cols=120,auto rows=120 -->',
        '| ![](assets/sample.png) | **端口排查**<br>先看谁占着 8080。 |',
        '|---|---|',
        ''
      ].join('\n')
    )
    const live = query<HTMLElement>(root, '[data-live-table]')
    expect(live.textContent).toContain('端口排查')
    expect(live.textContent).toContain('先看谁占着 8080。')
  })
})

describe('表格格子里的模块（静态片段）', () => {
  it('嵌套表格：单击选内层，删掉整格内容，外层表格还在', async () => {
    const { root, layer, replaced } = await mount(
      '| 甲 | 乙 |\n| --- | --- |\n| \\| a \\| b \\|<br>\\|---\\|---\\|<br>\\| 1 \\| 2 \\| | 保留 |\n\n后面。\n'
    )
    const nested = query(root, '[data-live-table] .md-table-block .md-table-block')
    clickModule(nested)
    expect(selectedKind(layer)).toBe('table')
    deleteBadge(root).click()
    const next = replaced()
    expect(next).not.toBeNull()
    expect(next).not.toContain('a')
    expect(next).not.toContain('1')
    expect(next).toContain('甲')
    expect(next).toContain('保留')
    expect(next).toContain('后面。')
  })

  it('格子里的 mermaid：内层优先，只删这一格', async () => {
    const { root, layer, replaced } = await mount(
      '| 图 | 保留 |\n| --- | --- |\n| ```mermaid<br>flowchart LR<br>A --> B<br>``` | x |\n'
    )
    const diagram = query(root, '[data-live-table] .md-diagram')
    clickModule(diagram)
    expect(selectedKind(layer)).toBe('diagram')
    deleteBadge(root).click()
    const next = replaced()
    expect(next).not.toBeNull()
    expect(next).not.toContain('flowchart')
    expect(next).not.toContain('A --> B')
    expect(next).toContain('图')
    expect(next).toContain('x')
  })

  it('格子里的代码块：点角标只删代码那一段', async () => {
    const { root, replaced } = await mount(
      '| 说明 | 保留 |\n| --- | --- |\n| 前文<br>```bash<br>echo hi<br>```<br>后文 | x |\n'
    )
    const code = query(root, '[data-live-table] .md-code-block')
    sized(code)
    hoverModule(code)
    deleteBadge(root).click()
    const next = replaced()
    expect(next).not.toBeNull()
    expect(next).not.toContain('echo hi')
    expect(next).toContain('前文')
    expect(next).toContain('后文')
    expect(next).toContain('说明')
  })

  it('格子里的图片：按物理行删 token，其它格子不变', async () => {
    const { root, layer, replaced } = await mount(
      '| 图 | 保留 |\n| --- | --- |\n| ![图](a.png) | x |\n'
    )
    const box = query(root, '[data-live-table] .md-media-box')
    clickModule(box)
    expect(selectedKind(layer)).toBe('image')
    deleteBadge(root).click()
    const next = replaced()
    expect(next).not.toBeNull()
    expect(next).not.toContain('![图]')
    expect(next).toContain('x')
    expect(next).toContain('图')
  })

  it('外层表格靠边框 / 留白选中，不被格子里的内层模块抢走', async () => {
    const { root, layer } = await mount(
      '| 图 | 保留 |\n| --- | --- |\n| ```mermaid<br>flowchart LR<br>A --> B<br>``` | x |\n'
    )
    clickModule(query(root, '[data-live-table] .md-table-block'))
    expect(selectedKind(layer)).toBe('table')
  })

  it('实时档单击可编辑格子：让给格子编辑，不选中整表', async () => {
    const { root, layer } = await mount('| 甲 | 乙 |\n| --- | --- |\n| 1 | 2 |\n')
    const cell = query(root, '[data-live-table] td.md-cell-host')
    clickCell(cell)
    // 捕获阶段的模块选择必须让路，否则这次点击根本到不了格子的 onClick
    expect(selectedKind(layer)).toBeNull()
    // React 的离散事件在事件末尾刷新，等一拍再查 DOM
    await new Promise((resolve) => setTimeout(resolve, 20))
    const input = root.querySelector<HTMLTextAreaElement>('.md-cell-input')
    expect(input).not.toBeNull()
    expect(input!.value).toBe('1')
  })

  it('实时档单击格子：光标落在点到的位置，不总是末尾', async () => {
    const { root } = await mount('| 甲 | 乙 |\n| --- | --- |\n| 12 | 2 |\n')
    const cell = query(root, '[data-live-table] td.md-cell-host')
    // jsdom 没有布局：让点坐标解析成「输入框第 1 个字之前」。
    document.caretPositionFromPoint = () =>
      ({
        offsetNode: root.querySelector('textarea.md-cell-input')!,
        offset: 1,
        getClientRect: () => null
      }) as CaretPosition
    clickCell(cell)
    await new Promise((resolve) => setTimeout(resolve, 20))
    const input = query<HTMLTextAreaElement>(root, '.md-cell-input')
    expect(input.value).toBe('12')
    // 修复前固定放到末尾（2）；现在应落在落点（1）。
    expect(input.selectionStart).toBe(1)
    delete (document as { caretPositionFromPoint?: unknown }).caretPositionFromPoint
  })
})

describe('对齐块里的模块（整行片段）', () => {
  it('对齐块里的表格：删表格，<div align> 与正文都还在', async () => {
    const { root, replaced } = await mount(
      '<div align="center">\n\n| 甲 | 乙 |\n| --- | --- |\n| 1 | 2 |\n\n</div>\n\n后面。\n'
    )
    const table = query(root, '[data-live-html] .md-table-block')
    clickModule(table)
    deleteBadge(root).click()
    const next = replaced()
    expect(next).not.toBeNull()
    expect(next).not.toContain('| 甲 |')
    expect(next).toContain('<div align="center">')
    expect(next).toContain('</div>')
    expect(next).toContain('后面。')
  })
})

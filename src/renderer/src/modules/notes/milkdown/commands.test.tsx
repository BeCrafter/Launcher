import { afterEach, describe, expect, it } from 'vitest'
import { editorViewCtx } from '@milkdown/kit/core'
import { TextSelection } from '@milkdown/prose/state'
import { mountMilkdown, type MilkdownHost } from './host'

interface Info {
  markdown: string
  from: number
  to: number
  selected: string
  parent: string
  blocks: string[]
  marks: string[]
}

describe('底栏插入', () => {
  const hosts: MilkdownHost[] = []

  afterEach(() => {
    for (const host of hosts) host.destroy()
    hosts.length = 0
    document.body.innerHTML = ''
  })

  async function mount(markdown: string): Promise<MilkdownHost> {
    const root = document.createElement('div')
    document.body.append(root)
    const host = await mountMilkdown({ root, markdown, onChange: () => undefined })
    hosts.push(host)
    return host
  }

  function caretAt(host: MilkdownHost, pick: (text: string) => 'end' | number): void {
    host.editor().action((ctx) => {
      const view = ctx.get(editorViewCtx)
      let target = 1
      view.state.doc.descendants((node, pos) => {
        if (!node.isTextblock) return
        const inside = pick(node.textContent)
        target = pos + 1 + (inside === 'end' ? node.content.size : inside)
        return false
      })
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, target)))
    })
  }

  function info(host: MilkdownHost): Info {
    return host.editor().action((ctx) => {
      const view = ctx.get(editorViewCtx)
      const { from, to } = view.state.selection
      const blocks: string[] = []
      view.state.doc.forEach((node) => blocks.push(node.type.name))
      return {
        markdown: host.getMarkdown() ?? '',
        from,
        to,
        selected: view.state.doc.textBetween(from, to, '\n'),
        parent: view.state.selection.$from.parent.type.name,
        blocks,
        marks: (view.state.storedMarks ?? []).map((mark) => mark.type.name)
      }
    })
  }

  function chainOf(host: MilkdownHost): string[] {
    return host.editor().action((ctx) => {
      const view = ctx.get(editorViewCtx)
      const chain: string[] = []
      const $from = view.state.selection.$from
      for (let depth = 0; depth <= $from.depth; depth += 1) chain.push($from.node(depth).type.name)
      return chain
    })
  }

  it('段尾插代码块:落在这一段之后,光标在空围栏里', async () => {
    const host = await mount('# 工具栏插入\n\n光标放在这里。')
    caretAt(host, (text) => (text.includes('光标') ? 'end' : 0))
    expect(host.run({ kind: 'codeBlock' })).toBe(true)
    const after = info(host)
    expect(after.blocks).toEqual(['heading', 'paragraph', 'code_block', 'paragraph'])
    expect(after.markdown).toContain('光标放在这里。\n\n```\n```')
    expect(after.parent).toBe('code_block')
    expect(after.from).toBe(after.to)
  })

  it('段尾插代码块:段落里有粗体记号也落在这一段之后', async () => {
    const host = await mount('前面 **粗体** 后面。')
    caretAt(host, () => 'end')
    expect(host.run({ kind: 'codeBlock' })).toBe(true)
    const after = info(host)
    expect(after.blocks).toEqual(['paragraph', 'code_block', 'paragraph'])
    expect(after.markdown).toContain('前面 **粗体** 后面。\n\n```\n```')
  })

  it('段中插代码块:把这一段拆成前后两段', async () => {
    const host = await mount('前半句和后半句。')
    caretAt(host, () => 3)
    expect(host.run({ kind: 'codeBlock' })).toBe(true)
    const after = info(host)
    expect(after.blocks).toEqual(['paragraph', 'code_block', 'paragraph'])
    expect(after.markdown).toBe('前半句\n\n```\n```\n\n和后半句。\n')
    expect(after.parent).toBe('code_block')
  })

  it('空文档插代码块:成为第一块', async () => {
    const host = await mount('')
    expect(host.run({ kind: 'codeBlock' })).toBe(true)
    const after = info(host)
    expect(after.blocks[0]).toBe('code_block')
    expect(after.markdown.trim()).toBe('```\n```')
    expect(after.parent).toBe('code_block')
  })

  it('分隔线独立成块,光标落到下一段开头', async () => {
    const host = await mount('第一段。\n\n第二段。')
    caretAt(host, (text) => (text === '第一段。' ? 'end' : 0))
    expect(host.run({ kind: 'rule' })).toBe(true)
    const after = info(host)
    expect(after.blocks).toEqual(['paragraph', 'hr', 'paragraph'])
    // 写回按编辑器的写法,分隔线是 `***`
    expect(after.markdown).toContain('第一段。\n\n***\n\n第二段。')
    expect(after.parent).toBe('paragraph')
    expect(after.selected).toBe('')
  })

  it('插表格:表格单独一块,光标落到表格后面', async () => {
    const host = await mount('前面的一段。')
    caretAt(host, () => 'end')
    expect(host.run({ kind: 'table', rows: 1, cols: 6, colName: (i) => `列 ${i}` })).toBe(true)
    const after = info(host)
    expect(after.blocks).toEqual(['paragraph', 'table', 'paragraph'])
    expect(after.markdown).toContain('| 列 1 | 列 2 |')
    expect(after.parent).toBe('paragraph')
    expect(after.selected).toBe('')
  })

  it('插折叠块:从空标题、空正文开始,光标落到标题上', async () => {
    const host = await mount('前面的一段。')
    caretAt(host, () => 'end')
    expect(host.run({ kind: 'details' })).toBe(true)
    const after = info(host)
    expect(after.blocks).toEqual(['paragraph', 'details_block', 'paragraph'])
    expect(after.markdown).toContain('<details open>')
    expect(after.markdown).toContain('<summary></summary>')
    // 不再预置「标题 / 内容」：写什么就是什么。
    expect(after.markdown).not.toContain('标题')
    expect(after.markdown).not.toContain('内容')
    const input = document.querySelector<HTMLInputElement>('.md-live-details-title')
    expect(input?.value).toBe('')
  })

  it('没有选区时加粗:挂上记号,接着输入就是粗体', async () => {
    const host = await mount('一段文字。')
    caretAt(host, () => 'end')
    expect(host.run({ kind: 'mark', name: 'bold' })).toBe(true)
    const after = info(host)
    expect(after.marks).toContain('strong')
    // 源码这一轮不动:还没打字,没有要写回的
    expect(after.markdown).toBe('一段文字。\n')
    expect(after.parent).toBe('paragraph')
  })

  it('选中的文字加粗:写回后仍选中这段文字', async () => {
    const host = await mount('一段文字。')
    host.editor().action((ctx) => {
      const view = ctx.get(editorViewCtx)
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 3)))
    })
    expect(host.run({ kind: 'mark', name: 'bold' })).toBe(true)
    const after = info(host)
    expect(after.markdown).toContain('**一段**文字。')
    expect(after.selected).toBe('一段')
  })

  /** 选中文档文字里第一次出现的 `needle`。 */
  function selectText(host: MilkdownHost, needle: string): void {
    host.editor().action((ctx) => {
      const view = ctx.get(editorViewCtx)
      let from = 0
      view.state.doc.descendants((node, pos) => {
        if (!node.isText) return
        const index = (node.text ?? '').indexOf(needle)
        if (index >= 0) from = pos + index
      })
      view.dispatch(
        view.state.tr.setSelection(TextSelection.create(view.state.doc, from, from + needle.length))
      )
    })
  }

  it('上标选中改为下标:整对记号换掉,不叠成 ^~文字~^', async () => {
    const host = await mount('这是 ^上标字^ 的段落。')
    selectText(host, '上标字')
    expect(host.run({ kind: 'wrap', before: '~' })).toBe(true)
    const markdown = host.getMarkdown() ?? ''
    expect(markdown).toContain('~上标字~')
    expect(markdown).not.toContain('^~')
    expect(markdown).not.toContain('~^')
  })

  it('上标再点一次上标:同一种记号直接取消', async () => {
    const host = await mount('这是 ^上标字^ 的段落。')
    selectText(host, '上标字')
    expect(host.run({ kind: 'wrap', before: '^' })).toBe(true)
    const markdown = host.getMarkdown() ?? ''
    expect(markdown).not.toContain('^上标字^')
    expect(markdown).toContain('这是 上标字 的段落。')
  })

  it('段首的上标改为下标:开记号在块首也算对,不吃掉上一段的换行', async () => {
    const host = await mount('上一段。\n\n^上标字^ 的段落。')
    selectText(host, '上标字')
    expect(host.run({ kind: 'wrap', before: '~' })).toBe(true)
    const markdown = host.getMarkdown() ?? ''
    expect(markdown).toContain('上一段。\n\n~上标字~ 的段落。')
    expect(markdown).not.toContain('^上标字^')
    expect(markdown).not.toContain('上一段。~')
  })

  it('段首的上标再点一次:整对记号去掉,段落不并到上一段', async () => {
    const host = await mount('上一段。\n\n^上标字^ 的段落。')
    selectText(host, '上标字')
    expect(host.run({ kind: 'wrap', before: '^' })).toBe(true)
    const markdown = host.getMarkdown() ?? ''
    expect(markdown).toContain('上一段。\n\n上标字 的段落。')
    expect(markdown).not.toContain('上一段。上标字')
  })

  it('段首的高亮改为下标:两个字符的开记号也按同一处算', async () => {
    const host = await mount('上一段。\n\n==高亮字== 的段落。')
    selectText(host, '高亮字')
    expect(host.run({ kind: 'wrap', before: '~' })).toBe(true)
    const markdown = host.getMarkdown() ?? ''
    expect(markdown).toContain('上一段。\n\n~高亮字~ 的段落。')
    expect(markdown).not.toContain('==高亮字==')
  })

  it('上标里加粗:粗体记号落在占位外侧，实时档才看得见', async () => {
    const host = await mount('这是 ^上标字^ 的段落。')
    selectText(host, '上标字')
    expect(host.run({ kind: 'mark', name: 'bold' })).toBe(true)
    const markdown = host.getMarkdown() ?? ''
    expect(markdown).toContain('**^上标字^**')
    expect(markdown).not.toContain('^**上标字**^')
    // 同样的选区再点一次加粗就取消，不留 `**`。
    selectText(host, '上标字')
    expect(host.run({ kind: 'mark', name: 'bold' })).toBe(true)
    expect(host.getMarkdown()).not.toContain('**')
  })

  it('任务列表:普通段落变成 `- [ ] `', async () => {
    const host = await mount('待办一件。')
    caretAt(host, () => 2)
    expect(host.run({ kind: 'list', marker: '- [ ] ' })).toBe(true)
    const after = info(host)
    expect(after.markdown).toContain('- [ ] 待办一件。')
  })

  describe('折叠块空段落上的列表', () => {
    const DETAILS = '<details open>\n<summary>工具栏</summary>\n\n待办一\n\n待办二\n\n</details>\n'
    const enter = (host: MilkdownHost): void => {
      host.editor().action((ctx) => {
        const view = ctx.get(editorViewCtx)
        view.dom.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true })
        )
      })
    }
    /** 段尾落光标。`caretAt` 会被后面的块覆盖，这里找到第一处就不再往下走。 */
    const caretIn = (host: MilkdownHost, needle: string): void => {
      host.editor().action((ctx) => {
        const view = ctx.get(editorViewCtx)
        let target = -1
        view.state.doc.descendants((node, pos) => {
          if (target >= 0) return false
          if (node.isTextblock && node.textContent.includes(needle)) {
            target = pos + 1 + node.content.size
            return false
          }
          return undefined
        })
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, target)))
      })
    }

    it('有序列表:写出 1.，光标落在新列表项里', async () => {
      const host = await mount(DETAILS)
      caretIn(host, '待办一')
      enter(host)
      expect(host.run({ kind: 'list', marker: '1. ' })).toBe(true)
      const after = info(host)
      // 空列表项里的空段落写零宽记号（见 `paragraphLine`），所以是 `1. ​`；
      // 只有一个裸 `1.` 的话，项里就再撑不住后面接的块。
      expect(after.markdown.split('\n')).toContain('1. ​')
      expect(after.markdown).not.toContain('<br')
      expect(chainOf(host)).toEqual(['doc', 'details_block', 'ordered_list', 'list_item', 'paragraph'])
      expect(after.parent).toBe('paragraph')
      expect(after.from).toBe(after.to)
      expect(document.querySelectorAll('ol').length).toBeGreaterThan(0)
    })

    it('任务列表:写出 - [ ]，是未勾选的空任务项', async () => {
      const host = await mount(DETAILS)
      caretIn(host, '待办一')
      enter(host)
      expect(host.run({ kind: 'list', marker: '- [ ] ' })).toBe(true)
      const after = info(host)
      expect(after.markdown).toContain('- [ ] ')
      expect(after.markdown).not.toContain('<br')
      expect(chainOf(host)).toEqual(['doc', 'details_block', 'bullet_list', 'list_item', 'paragraph'])
      expect(after.parent).toBe('paragraph')
      // 源码 `- [ ] ` 解析回来必须还是任务项，而不是文字 `[ ]` 的普通列表项。
      const checked = host.editor().action((ctx) => {
        const view = ctx.get(editorViewCtx)
        return view.state.selection.$from.node(3).attrs.checked
      })
      expect(checked).toBe(false)
      const boxes = [...document.querySelectorAll('.md-task-box')]
      expect(boxes.map((box) => box.getAttribute('aria-checked'))).toContain('false')
      expect(after.markdown).not.toContain('[ ] <br')
    })
  })

  it('插入图表围栏:围栏独立成块,光标落到下一段', async () => {
    const host = await mount('前段。\n\n后段。')
    caretAt(host, (text) => (text === '前段。' ? 'end' : 0))
    expect(host.run({ kind: 'fence', lang: 'mermaid', body: 'graph TD\nA-->B' })).toBe(true)
    const after = info(host)
    expect(after.blocks).toEqual(['paragraph', 'code_block', 'paragraph'])
    expect(after.markdown).toContain('```mermaid\ngraph TD\nA-->B\n```')
    expect(after.parent).toBe('paragraph')
    expect(after.selected).toBe('')
  })

  it('空选区高亮:放占位词选中,接着输入就是高亮', async () => {
    const host = await mount('一段文字。')
    caretAt(host, () => 'end')
    expect(host.run({ kind: 'wrap', before: '==' })).toBe(true)
    const after = info(host)
    expect(after.markdown).toContain('==高亮==')
    expect(after.parent).toBe('paragraph')
    expect(after.selected).toBe('高亮')
    host.editor().action((ctx) => {
      const view = ctx.get(editorViewCtx)
      view.dispatch(view.state.tr.insertText('重'))
    })
    await new Promise((resolve) => setTimeout(resolve, 100))
    // 选中占位词,打字覆盖它:结果是预览认的 `==重==`
    expect(host.getMarkdown()).toContain('==重==')
  })

  it('空选区链接:放占位文字选中', async () => {
    const host = await mount('一段文字。')
    caretAt(host, () => 'end')
    expect(host.run({ kind: 'link' })).toBe(true)
    const after = info(host)
    expect(after.markdown).toContain('[链接](https://)')
    expect(after.parent).toBe('paragraph')
    expect(after.selected).toBe('链接')
  })

  it('已对齐的块再点对齐:改方向而不是套娃', async () => {
    const host = await mount('<div align="center">\n\n普通文字。\n\n</div>')
    // 实时档里对齐块是预览画的节点：点它的正文时选区往往跨过标签之间那几行。
    host.editor().action((ctx) => {
      const view = ctx.get(editorViewCtx)
      view.dispatch(
        view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, view.state.doc.content.size - 1))
      )
    })
    expect(host.run({ kind: 'align', dir: 'right' })).toBe(true)
    const after = info(host)
    expect(after.markdown).toContain('<div align="right">')
    expect(after.markdown).not.toContain('<div align="center">')
    expect((after.markdown.match(/<div align=/g) ?? []).length).toBe(1)
  })

  describe('引用里的底栏插入', () => {
    const QUOTE = '> 引用第一行\n>\n> 引用第二行\n\n后面。'
    const caretInQuote = (host: MilkdownHost): void =>
      host.editor().action((ctx) => {
        const view = ctx.get(editorViewCtx)
        let target = -1
        view.state.doc.descendants((node, pos) => {
          if (target >= 0) return false
          if (node.isTextblock && node.textContent.includes('引用第一行')) {
            target = pos + 1 + node.content.size
            return false
          }
          return undefined
        })
        view.dispatch(
          view.state.tr.setSelection(TextSelection.create(view.state.doc, target))
        )
      })

    it('标题:井号写在 > 后面,光标还在引用里', async () => {
      const host = await mount(QUOTE)
      caretInQuote(host)
      expect(host.run({ kind: 'heading', level: 2 })).toBe(true)
      expect(info(host).markdown).toContain('> ## 引用第一行')
      expect(info(host).markdown).not.toContain('## >')
      expect(chainOf(host)).toEqual(['doc', 'blockquote', 'heading'])
    })

    it('无序 / 有序 / 任务列表:记号接在引用前缀后面', async () => {
      for (const [marker, expected] of [
        ['- ', '> - 引用第一行'],
        ['1. ', '> 1. 引用第一行'],
        ['- [ ] ', '> - [ ] 引用第一行']
      ] as const) {
        const host = await mount(QUOTE)
        caretInQuote(host)
        expect(host.run({ kind: 'list', marker })).toBe(true)
        expect(info(host).markdown).toContain(expected)
        expect(chainOf(host)).toContain('blockquote')
      }
    })

    it('引用里的空段落:有序 / 任务列表写回带 > 前缀，任务项仍是任务项', async () => {
      const enter = (host: MilkdownHost): void => {
        host.editor().action((ctx) => {
          const view = ctx.get(editorViewCtx)
          view.dom.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true })
          )
        })
      }
      for (const [marker, expected] of [
        ['1. ', '> 1.'],
        ['- [ ] ', '> - [ ] ']
      ] as const) {
        const host = await mount(QUOTE)
        caretInQuote(host)
        // 回车在引用里新起一个空段落，此时源码里只是一行空的 `>`。
        enter(host)
        expect(host.run({ kind: 'list', marker })).toBe(true)
        const after = info(host)
        expect(after.markdown).toContain(expected)
        expect(after.markdown).not.toContain('<br')
        expect(chainOf(host)).toContain('blockquote')
        if (marker === '- [ ] ') {
          const checked = host.editor().action((ctx) => {
            const view = ctx.get(editorViewCtx)
            const $from = view.state.selection.$from
            for (let depth = $from.depth; depth >= 0; depth -= 1) {
              if ($from.node(depth).type.name === 'list_item') return $from.node(depth).attrs.checked
            }
            return undefined
          })
          expect(checked).toBe(false)
        }
      }
    })

    it('代码块:围栏每一行都带 >,光标落在引用里的代码块中', async () => {
      const host = await mount(QUOTE)
      caretInQuote(host)
      expect(host.run({ kind: 'codeBlock' })).toBe(true)
      const after = info(host)
      expect(after.markdown).toContain('> ```')
      expect(after.markdown).toContain('> ```\n>')
      expect(chainOf(host)).toEqual(['doc', 'blockquote', 'code_block'])
    })

    it('表格与分隔线:留在引用里,光标不甩出去', async () => {
      const table = await mount(QUOTE)
      caretInQuote(table)
      expect(table.run({ kind: 'table', rows: 1, cols: 2, colName: (i) => `列 ${i}` })).toBe(true)
      expect(info(table).markdown).toContain('> | 列 1 | 列 2 |')
      expect(chainOf(table)).toContain('blockquote')

      const rule = await mount(QUOTE)
      caretInQuote(rule)
      expect(rule.run({ kind: 'rule' })).toBe(true)
      expect(info(rule).markdown).toMatch(/^> (\*\*\*|---)$/m)
      expect(chainOf(rule)).toContain('blockquote')
    })

    it('图片和折叠块:插在引用里面', async () => {
      const image = await mount(QUOTE)
      caretInQuote(image)
      expect(image.run({ kind: 'image', url: 'https://example.com/q.png' })).toBe(true)
      expect(info(image).markdown).toContain('> ![](https://example.com/q.png)')
      expect(chainOf(image)).toContain('blockquote')

      const details = await mount(QUOTE)
      caretInQuote(details)
      expect(details.run({ kind: 'details' })).toBe(true)
      expect(info(details).markdown).toContain('> <details')
      expect(chainOf(details)).toContain('blockquote')
    })

    it('提示块:标签行在引用里,原来的文字不丢', async () => {
      const host = await mount(QUOTE)
      caretInQuote(host)
      expect(host.run({ kind: 'quote', callout: 'note' })).toBe(true)
      const markdown = info(host).markdown
      expect(markdown).toContain('> [!NOTE]')
      expect(markdown).toContain('> 引用第一行')
      expect(markdown).toContain('> 引用第二行')
    })

    it('对齐:包裹行带 > 前缀,引用不被截断,换方向不套娃', async () => {
      const host = await mount(QUOTE)
      caretInQuote(host)
      expect(host.run({ kind: 'align', dir: 'center' })).toBe(true)
      let markdown = info(host).markdown
      expect(markdown).toContain('> <div align="center">')
      expect(markdown).toContain('> </div>')
      expect(markdown).toContain('> 引用第二行')
      expect(chainOf(host)).toContain('blockquote')
      // 再次点右对齐:旧包裹要认得出,不能变成两个 div
      caretInQuote(host)
      expect(host.run({ kind: 'align', dir: 'right' })).toBe(true)
      markdown = info(host).markdown
      expect(markdown.match(/<div align=/g)?.length).toBe(1)
      expect(markdown).toContain('> <div align="right">')
      expect(markdown).toContain('> 引用第二行')
    })
  })
})

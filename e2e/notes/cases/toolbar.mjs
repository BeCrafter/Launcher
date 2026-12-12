import { eq, includes, ok } from '../lib/assert.mjs'
import { sleep } from '../lib/cdp.mjs'

const PLAIN = '# 选区工具条\n\n普通文字。'
const STYLED = '# 清除格式\n\n**加粗**普通'
const MULTI = '# 多行列表\n\n第一行文字\n第二行文字'
const FENCE = ['# 代码块', '', '```', '代码里的文字', '```', ''].join('\n')

export default [
  {
    id: 'toolbar/bubble-actions-plain',
    area: 'toolbar',
    title: '选中普通文字:浮条出现,显示套格式动作、隐藏「清除格式」',
    tags: ['selection'],
    fixture: PLAIN,
    async run(ctx, t) {
      await ctx.selectRange('普通文字。', 0, 2)
      const actions = await ctx.waitBubble()
      includes(actions, 'bold', '有加粗')
      includes(actions, 'italic', '有斜体')
      includes(actions, 'highlight', '有高亮')
      includes(actions, 'link', '有链接')
      ok(!actions.includes('clear'), '没有可清格式时不显示「清除格式」')
    }
  },

  {
    id: 'toolbar/bubble-bold-wraps',
    area: 'toolbar',
    title: '浮条加粗:给选区套 ** 并在预览里生效',
    tags: ['selection', 'format'],
    fixture: PLAIN,
    async run(ctx, t) {
      await ctx.selectRange('普通文字。', 0, 2)
      await ctx.waitBubble()
      await ctx.clickBubble('bold')
      includes(await ctx.body(), '**普通**文字。', '正文套上 **')
      includes(await ctx.previewHtml(), '<strong>普通</strong>', '预览渲染为加粗')
    }
  },

  {
    id: 'toolbar/bubble-highlight-wraps',
    area: 'toolbar',
    title: '浮条高亮:套 == 并渲染为 mark',
    tags: ['selection', 'format'],
    fixture: PLAIN,
    async run(ctx, t) {
      await ctx.selectRange('普通文字。', 0, 2)
      await ctx.waitBubble()
      await ctx.clickBubble('highlight')
      includes(await ctx.body(), '==普通==文字。', '正文套上 ==')
      includes(await ctx.previewHtml(), '<mark class="md-hl">普通</mark>', '预览渲染为高亮')
    }
  },

  {
    id: 'toolbar/bubble-clear-removes-marks',
    area: 'toolbar',
    title: '清除格式:去掉包住选区的一对标记,文本保留',
    tags: ['selection', 'format'],
    fixture: STYLED,
    async run(ctx, t) {
      await ctx.selectRange('**加粗**普通', 2, 4)
      const actions = await ctx.waitBubble()
      includes(actions, 'clear', '有可清内容时出现「清除格式」')
      await ctx.clickBubble('clear')
      const line = (await ctx.lines()).find((text) => text.includes('普通'))
      eq(line, '加粗普通', '标记被去掉,文本保留')
    }
  },

  {
    id: 'toolbar/bubble-inline-code-only-clear',
    area: 'toolbar',
    title: '选中行内代码:浮条只保留「清除格式」',
    tags: ['selection', 'format'],
    fixture: ['# 行内代码', '', '前 `代码` 后'].join('\n'),
    async run(ctx, t) {
      await ctx.selectRange('前 `代码` 后', 3, 5)
      const actions = await ctx.waitBubble()
      eq(actions, ['clear'], '只剩清除格式')
    }
  },

  {
    id: 'toolbar/bubble-hidden-in-code-fence',
    area: 'toolbar',
    title: '选中围栏代码块里的文字:不弹浮条',
    tags: ['selection', 'code'],
    fixture: FENCE,
    async run(ctx, t) {
      await ctx.selectRange('代码里的文字', 0, 3)
      await sleep(250)
      ok(!(await ctx.bubbleVisible()), '代码块里不出现浮条')
    }
  },

  {
    id: 'toolbar/heading-picker-h10',
    area: 'toolbar',
    title: '工具栏标题选择器:H10 作用于当前行',
    tags: ['toolbar', 'heading'],
    fixture: PLAIN,
    async run(ctx, t) {
      await ctx.setCursor('普通文字。', 0)
      await ctx.toolbarGroup(0)
      await ctx.cdp.waitFor(`document.querySelector('.notes-heading-picker') !== null`, {
        message: '标题选择器打开'
      })
      await ctx.cdp.eval(`document.querySelectorAll('.notes-heading-picker button')[9]?.click()`)
      await sleep(200)
      includes(await ctx.body(), '########## 普通文字。', '当前行变成 H10')
      ok(
        await ctx.cdp.eval(`document.querySelector('.notes-preview-body .md-h10') !== null`),
        '预览渲染为 md-h10'
      )
    }
  },

  {
    id: 'toolbar/list-picker-multi-line',
    area: 'toolbar',
    title: '工具栏列表选择器:选中多行时一次改成有序列表',
    tags: ['toolbar', 'list'],
    fixture: MULTI,
    async run(ctx, t) {
      await ctx.selectLines('第一行文字', '第二行文字')
      await ctx.toolbarGroup(1)
      await ctx.cdp.waitFor(`document.querySelector('.notes-list-picker') !== null`, {
        message: '列表选择器打开'
      })
      await ctx.cdp.eval(`document.querySelectorAll('.notes-list-picker button')[1]?.click()`)
      await sleep(250)
      const lines = await ctx.lines()
      ok(lines.includes('1. 第一行文字'), '第一行成为有序列表')
      ok(lines.includes('1. 第二行文字'), '第二行也成为有序列表')
    }
  },

  {
    id: 'toolbar/list-picker-ordered-and-task',
    area: 'toolbar',
    title: '工具栏列表选择器:有序 / 任务列表都能加到当前行,预览分别是 ol 与勾选框',
    tags: ['toolbar', 'list', 'task'],
    fixture: PLAIN,
    async run(ctx, t) {
      // 有序列表
      await ctx.setCursor('普通文字。', 0)
      await ctx.toolbarGroup(1)
      await ctx.cdp.waitFor(`document.querySelector('.notes-list-picker') !== null`, {
        message: '列表选择器打开'
      })
      await ctx.cdp.eval(`document.querySelectorAll('.notes-list-picker button')[1]?.click()`)
      await sleep(250)
      includes(await ctx.body(), '1. 普通文字。', '当前行写成有序列表')
      ok(
        await ctx.cdp.eval(
          `document.querySelector('.notes-preview-body ol.md-list') !== null || document.querySelector('.notes-preview-body ol') !== null`
        ),
        '预览渲染为有序列表'
      )

      // 任务列表
      await ctx.setCursor('1. 普通文字。', 3)
      await ctx.toolbarGroup(1)
      await ctx.cdp.waitFor(`document.querySelector('.notes-list-picker') !== null`, {
        message: '列表选择器再次打开'
      })
      await ctx.cdp.eval(`document.querySelectorAll('.notes-list-picker button')[2]?.click()`)
      await sleep(250)
      includes(await ctx.body(), '- [ ] 普通文字。', '当前行写成任务列表')
      ok(
        await ctx.cdp.eval(`document.querySelector('.notes-preview-body input.md-task-box') !== null`),
        '预览渲染为任务勾选框'
      )
    }
  },

  {
    id: 'toolbar/quote-picker',
    area: 'toolbar',
    title: '工具栏引用选择器:当前行变成普通引用',
    tags: ['toolbar', 'quote'],
    fixture: PLAIN,
    async run(ctx, t) {
      await ctx.setCursor('普通文字。', 0)
      // 分组顺序:标题 0、列表 1、图片 2、引用 3、表格 4(图片按钮也带浮层,单独成组)
      await ctx.toolbarGroup(3)
      await ctx.cdp.waitFor(`document.querySelector('.notes-quote-picker') !== null`, {
        message: '引用选择器打开'
      })
      await ctx.cdp.eval(`document.querySelectorAll('.notes-quote-picker button')[0]?.click()`)
      await sleep(250)
      includes(await ctx.body(), '> 普通文字。', '当前行变成引用')
      ok(await ctx.cdp.eval(`document.querySelector('.notes-preview-body .md-quote') !== null`), '预览渲染引用')
    }
  },

  {
    id: 'toolbar/table-picker',
    area: 'toolbar',
    title: '工具栏表格选择器:插入 3×3 表格骨架并在预览渲染',
    tags: ['toolbar', 'table'],
    fixture: PLAIN,
    async run(ctx, t) {
      await ctx.setCursor('普通文字。', '普通文字。'.length)
      await ctx.toolbarGroup(4)
      await ctx.cdp.waitFor(`document.querySelector('.notes-table-picker') !== null`, {
        message: '表格选择器打开'
      })
      await ctx.cdp.eval(`document.querySelector('.notes-table-cell[aria-label="3 × 3"]')?.click()`)
      await sleep(350)
      const body = await ctx.body()
      includes(body, '| --- |', '插入分隔行')
      const tableLines = body.split('\n').filter((line) => line.trim().startsWith('|'))
      eq(tableLines.length, 4, '3×3 表格 = 表头 + 分隔 + 2 行(表头占掉一行)')
      ok(await ctx.cdp.eval(`document.querySelector('.notes-preview-body table.md-table') !== null`), '预览渲染表格')
    }
  },

  {
    id: 'toolbar/source-every-button',
    area: 'toolbar',
    title: '源码档底栏逐颗点一遍:加粗 / 斜体 / 行内代码 / 高亮 / 链接 / 上下标 / 缩进 / 代码块 / 分隔线 / 三种对齐 / 图片 / 五种提示块 / 嵌入与图表入口都落到位',
    tags: ['toolbar', 'format', 'block', 'media', 'callout'],
    fixture: '# 逐颗工具栏\n\n普通文字。\n\n- 列表一项\n',
    async run(ctx, t) {
      const DOC = '# 逐颗工具栏\n\n普通文字。\n\n- 列表一项\n'
      const setup = async () => {
        await ctx.reset(DOC)
        await ctx.setMode('split')
        await sleep(150)
      }
      const click = async (label) => {
        const found = await ctx.cdp.eval(`(() => {
          const btn = [...document.querySelectorAll('.notes-toolbar button')]
            .find((el) => (el.getAttribute('aria-label') ?? '').startsWith(${JSON.stringify(label)}))
          if (!btn) return false
          btn.click()
          return true
        })()`)
        ok(found === true, `底栏有「${label}」`)
        await sleep(250)
      }

      // 行内记号：加粗 / 斜体 / 行内代码 / 高亮 / 链接 / 下标 / 上标。
      for (const [label, needle, previewNeedle] of [
        ['加粗', '**普通**文字。', '<strong>普通</strong>'],
        ['斜体', '*普通*文字。', '<em>普通</em>'],
        ['行内代码', '`普通`文字。', '<code class="md-code-inline">普通</code>'],
        ['高亮', '==普通==文字。', '<mark class="md-hl">普通</mark>'],
        ['链接', '[普通](https://)文字。', '<a '],
        ['下标', '~普通~文字。', '<sub>普通</sub>'],
        ['上标', '^普通^文字。', '<sup>普通</sup>']
      ]) {
        await setup()
        await ctx.selectRange('普通文字。', 0, 2)
        await click(label)
        includes(await ctx.body(), needle, `${label}写回源码`)
        includes(await ctx.previewHtml(), previewNeedle, `${label}在预览里生效`)
      }

      // 缩进：列表项增加一级，再减回去。
      await setup()
      await ctx.setCursor('- 列表一项', 3)
      await click('增加缩进')
      ok(/^\s+[-*+] 列表一项/m.test(await ctx.body()), '列表项增加一级缩进')
      await click('减少缩进')
      ok(/^[-*+] 列表一项/m.test(await ctx.body()), '再减少缩进回到顶层')

      // 代码块：当前行后面插一个空围栏，预览画成代码块。
      await setup()
      await ctx.setCursor('普通文字。', '普通文字。'.length)
      await click('代码块')
      includes(await ctx.body(), '```', '代码块围栏写进源码')
      ok(await ctx.cdp.eval(`document.querySelector('.notes-preview-body pre.md-code') !== null`), '预览渲染代码块')

      // 分隔线。
      await setup()
      await ctx.setCursor('普通文字。', '普通文字。'.length)
      await click('分隔线')
      includes(await ctx.body(), '\n---\n', '分隔线写进源码')
      ok(await ctx.cdp.eval(`document.querySelector('.notes-preview-body .md-hr') !== null`), '预览渲染分隔线')

      // 三种对齐：居中 / 右对齐各包一层 div，左对齐再把包裹去掉。
      await setup()
      await ctx.setCursor('普通文字。', 0)
      await click('居中对齐')
      includes(await ctx.body(), '<div align="center">', '居中对齐写回 div')
      ok(await ctx.cdp.eval(`document.querySelector('.notes-preview-body .md-align') !== null`), '预览渲染对齐块')
      // 对齐会把光标送回文首，下一次点之前要重新放进这一段。
      await ctx.setCursor('普通文字。', 0)
      await click('右对齐')
      includes(await ctx.body(), '<div align="right">', '右对齐改写标签')
      await ctx.setCursor('普通文字。', 0)
      await click('左对齐')
      ok(!(await ctx.body()).includes('<div align='), '左对齐去掉包裹，回到普通段落')

      // 图片：浮层里贴链接再插入。
      await setup()
      await ctx.setCursor('普通文字。', '普通文字。'.length)
      await ctx.toolbarGroup(2)
      await ctx.cdp.waitFor(`document.querySelector('.notes-image-picker') !== null`, {
        message: '图片浮层打开'
      })
      await ctx.cdp.eval(`document.querySelector('.notes-image-picker input[type="url"]')?.focus()`)
      await ctx.cdp.type('https://example.com/tool.png')
      await ctx.cdp.eval(`document.querySelector('.notes-image-insert')?.click()`)
      await sleep(400)
      includes(await ctx.body(), '![](https://example.com/tool.png)', '图片链接写进源码')
      ok(
        await ctx.cdp.eval(
          `document.querySelector('.notes-preview-body img[src="https://example.com/tool.png"]') !== null`
        ),
        '预览渲染图片'
      )

      // 引用选择器：普通引用 + 五种提示块。
      for (const [index, callout] of [
        [1, 'NOTE'],
        [2, 'TIP'],
        [3, 'IMPORTANT'],
        [4, 'WARNING'],
        [5, 'CAUTION']
      ]) {
        await setup()
        await ctx.setCursor('普通文字。', 0)
        await ctx.toolbarGroup(3)
        await ctx.cdp.waitFor(`document.querySelector('.notes-quote-picker') !== null`, {
          message: '引用选择器打开'
        })
        await ctx.cdp.eval(`document.querySelectorAll('.notes-quote-picker button')[${index}]?.click()`)
        await sleep(250)
        includes(await ctx.body(), `> [!${callout}]`, `${callout} 写进源码`)
        ok(
          await ctx.cdp.eval(
            `document.querySelector('.notes-preview-body .md-callout-${callout.toLowerCase()}') !== null`
          ),
          `预览渲染 ${callout} 卡片`
        )
      }

      // 嵌入网页 / 图表：按钮打开对话框，不直接改正文。
      await setup()
      await click('嵌入网页')
      await ctx.cdp.waitFor(`document.querySelector('#embedDialog.open') !== null`, {
        message: '嵌入对话框打开'
      })
      eq(await ctx.body(), DOC, '打开嵌入对话框不改正文')
      await ctx.cdp.eval(`document.querySelector('#embedDialog .modal-close')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('#embedDialog.open') === null`, {
        message: '嵌入对话框关闭'
      })
      await click('插入图表')
      await ctx.cdp.waitFor(`document.querySelector('#diagramDialog.open') !== null`, {
        message: '图表对话框打开'
      })
      eq(await ctx.body(), DOC, '打开图表对话框不改正文')
      await ctx.cdp.eval(`document.querySelector('#diagramDialog .modal-close')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('#diagramDialog.open') === null`, {
        message: '图表对话框关闭'
      })
    }
  }
]

// 实时档:Milkdown 排好的正文，源码仍写回隐藏的 CodeMirror。
// 旧的三档按钮下标不变，这一档加在最后。
// 不再点 .md-live：那是旧的一块一块 contentEditable。

import { readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { eq, includes, ok } from '../lib/assert.mjs'
import { sleep } from '../lib/cdp.mjs'
import { rgbDiff } from '../lib/png.mjs'
import { BASIC, LINK_NOTE, MAIN_NOTE, PARITY } from '../lib/fixtures.mjs'
import { CORPUS } from '../lib/corpus.mjs'
import { compareSnapshots, snapshotScript } from '../lib/parity.mjs'
import { dragHandle, geometry, moveToHandle, parkPointer, reveal } from './resize.mjs'

const TASK = ['# 实时标题', '', '第一段正文。', '', '- [ ] 待办一项'].join('\n')

const CHROME_DOC = [
  '# 浮层',
  '',
  '第一段正文。',
  '',
  '第二段正文。',
  '',
  '- 列表一项',
  '- 列表二项',
  '',
  '| 列一 | 列二 |',
  '| --- | --- |',
  '| 甲 | 乙 |',
  '| 丙 | 丁 |',
  '',
  '带 [示例链接](https://example.com) 的段落。',
  ''
].join('\n')

const MARK_DOC = [
  '# 行内记号',
  '',
  '这是 ^上标字^ 和 ==高亮字== 的段落。',
  ''
].join('\n')

/** 单字上下标：字形只有约 5px 宽，拖选位移远小于 8px。 */
const SCRIPT_DRAG_DOC = [
  '# 上下标选择',
  '',
  '渲染成 x^2^ 和 H~2~O 的行。',
  '',
  '混合 ^x^$a$后。',
  ''
].join('\n')

/** 上下标与高亮各一个单字：从字形左沿按下时，锚点会落进零宽的藏记号。 */
const SCRIPT_EDGE_DOC = [
  '# 浮条选中态',
  '',
  '行内 x^2^ 与 H~2~O 和 ==高==。',
  ''
].join('\n')

const CALLOUT_ENTER_DOC = [
  '# 提示块回车',
  '',
  '> [!TIP] 卡片里',
  '>',
  '> 正文一。',
  '',
  '后面。',
  ''
].join('\n')

/** 旧版实时档写坏的标题：占位残片 `m0` + 私有区哨兵（U+E000）。 */
const CALLOUT_BROKEN_DOC = [
  '# 提示块自愈',
  '',
  '> [!TIP] 卡片里、m0代码块、图片',
  '>',
  '> 正文一。',
  ''
].join('\n')

const DRAG_TABLE_DOC = [
  '# 拖动表格',
  '',
  '| 列一 | 列二 |',
  '| --- | --- |',
  '| 第一 | 一 |',
  '| 第二 | 二 |',
  '',
  '表格下面的段落。',
  ''
].join('\n')

/** 把一段文字的前两个字框选起来，等 ProseMirror 把 DOM 选区同步进来。 */
async function selectWords(ctx, needle) {
  const point = await ctx.cdp.json(clickScript('p', needle))
  ok(point !== null, `量到「${needle}」`)
  await ctx.cdp.click(point.x, point.y)
  await ctx.cdp.eval(`(() => {
    const p = [...document.querySelectorAll('.notes-milk .ProseMirror p')]
      .find((node) => (node.textContent ?? '').includes(${JSON.stringify(needle)}))
    if (!p) return
    // 段落里可能已经套了链接 / 粗体，第一块不再是纯文字；按文字节点累计前两个字。
    const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT)
    let start = null
    let end = null
    let left = 2
    let node = walker.nextNode()
    while (node !== null && left > 0) {
      const text = node.textContent ?? ''
      if (text.length > 0) {
        if (start === null) start = { node, offset: 0 }
        const take = Math.min(left, text.length)
        end = { node, offset: take }
        left -= take
      }
      node = walker.nextNode()
    }
    if (start === null || end === null) return
    const range = document.createRange()
    range.setStart(start.node, start.offset)
    range.setEnd(end.node, end.offset)
    const sel = document.getSelection()
    sel.removeAllRanges()
    sel.addRange(range)
  })()`)
  const expected = needle.slice(0, 2)
  await ctx.cdp.waitFor(`document.getSelection()?.toString() === ${JSON.stringify(expected)}`, {
    message: `选区「${expected}」就位`
  })
  await new Promise((resolve) => setTimeout(resolve, 200))
}

/** 把段落里某个行内元素（`sup` / `mark` 之类）里的前两个字框选起来。 */
async function selectInside(ctx, needle, selector) {
  const point = await ctx.cdp.json(clickScript('p', needle))
  ok(point !== null, `量到「${needle}」`)
  await ctx.cdp.click(point.x, point.y)
  await ctx.cdp.eval(`(() => {
    const p = [...document.querySelectorAll('.notes-milk .ProseMirror p')]
      .find((node) => (node.textContent ?? '').includes(${JSON.stringify(needle)}))
    if (!p) return
    const root = [...p.querySelectorAll(${JSON.stringify(selector)})]
      .find((el) => (el.textContent ?? '').includes(${JSON.stringify(needle)})) ?? p
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    let start = null
    let end = null
    let left = 2
    let node = walker.nextNode()
    while (node !== null && left > 0) {
      const text = node.textContent ?? ''
      if (text.length > 0) {
        if (start === null) start = { node, offset: 0 }
        const take = Math.min(left, text.length)
        end = { node, offset: take }
        left -= take
      }
      node = walker.nextNode()
    }
    if (start === null || end === null) return
    const range = document.createRange()
    range.setStart(start.node, start.offset)
    range.setEnd(end.node, end.offset)
    const sel = document.getSelection()
    sel.removeAllRanges()
    sel.addRange(range)
  })()`)
  const expected = needle.slice(0, 2)
  await ctx.cdp.waitFor(`document.getSelection()?.toString() === ${JSON.stringify(expected)}`, {
    message: `选区「${expected}」就位`
  })
  await new Promise((resolve) => setTimeout(resolve, 200))
}

/** 点实时档浮条上的一个按钮（标题是中文 aria-label）。 */
async function clickBubble(ctx, title) {
  const rect = await ctx.cdp.json(`(() => {
    const btn = [...document.querySelectorAll('.notes-live-chrome .cm-selection-bubble button')]
      .find((el) => el.title === ${JSON.stringify(title)} || el.title.startsWith(${JSON.stringify(title)}))
    if (!btn) return null
    const r = btn.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  })()`)
  ok(rect !== null, `浮条上有「${title}」`)
  await ctx.cdp.mouse('mousePressed', rect.x, rect.y, { buttons: 1, clickCount: 1 })
  await ctx.cdp.mouse('mouseReleased', rect.x, rect.y, { buttons: 0, clickCount: 1 })
  await new Promise((resolve) => setTimeout(resolve, 160))
}



const DETAILS_DOC = [
  '# 折叠',
  '',
  '<details>',
  '<summary>展开我</summary>',
  '',
  '折叠正文。',
  '',
  '</details>',
  '',
  '折叠后的段落。'
].join('\n')

const DETAILS_EDIT_DOC = ['# 折叠编辑', '', '开头一段。', ''].join('\n')

const DETAILS_TOOLS_DOC = [
  '# 折叠工具',
  '',
  '<details open>',
  '<summary>工具栏</summary>',
  '',
  '待办一',
  '',
  '</details>',
  '',
  '后面的段落。'
].join('\n')

const DETAILS_BLOCKS_DOC = [
  '# 折叠工具',
  '',
  '<details open>',
  '<summary>工具栏</summary>',
  '',
  '甲项',
  '',
  '乙项',
  '',
  '</details>',
  '',
  '尾巴段落。'
].join('\n')

const DETAILS_LIST_DOC = [
  '# 折叠工具',
  '',
  '<details open>',
  '<summary>工具栏</summary>',
  '',
  '- 甲项',
  '- 乙项',
  '',
  '</details>',
  '',
  '尾巴段落。'
].join('\n')

const ALIGN_DOC = [
  '# 对齐',
  '',
  '<div align="center">',
  '',
  '居中的一段。',
  '',
  '</div>',
  '',
  '普通的一段。'
].join('\n')

/** 嵌套引用:外层有底色,里层只留一条更淡的竖条,和阅读档一致。 */
const NESTED_QUOTE_DOC = [
  '# 引用',
  '',
  '> 外面一层。',
  '>',
  '> > 里面一层。',
  '',
  '引用后的段落。'
].join('\n')

/**
 * 标题前面垫上围栏、多行样式注释、表格与折叠块。
 * data-line 必须按真源码算:按节点文字估行号会从这里开始越偏越多,
 * 目录点哪一节都跳不动。
 */
const OUTLINE_DRIFT_DOC = (() => {
  const lines = [
    '# 目录开头',
    '',
    '开场段落。',
    '',
    '```bash',
    'lsof -i :8080',
    '```',
    '',
    '<!-- table:',
    '  border=thin',
    '-->',
    '| 甲 | 乙 |',
    '|---|---|',
    '| 1 | 2 |',
    '',
    '<details>',
    '<summary>点</summary>',
    '',
    '折叠里的正文。',
    '',
    '</details>',
    ''
  ]
  for (let section = 1; section <= 10; section += 1) {
    lines.push(`## 第${section}节`, '')
    for (let paragraph = 1; paragraph <= 6; paragraph += 1) {
      lines.push(`第${section}节第${paragraph}段。这是一段用来撑长度的正文。`)
    }
    lines.push('')
  }
  return lines.join('\n')
})()

/** 预览认字面、Milkdown 容易改写的几种写法，编辑一次后源码不该堆反斜杠。 */
const SOURCE_DOC = [
  '# 转义写回',
  '',
  '编辑我这一段。',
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
  '[^1]: 说明'
].join('\n')

const IMAGE_DOC = ['# 图片', '', '![示意图](assets/sample.png)', '', '图片下面的段落。'].join('\n')

/** 媒体 / 表格 / 图表三种预览 widget 依次排开，用来验证整块选中与删除。 */
const MODULE_STACK_DOC = [
  '# 模块删除',
  '',
  '![示意图](assets/sample.png)',
  '',
  '| 甲 | 乙 |',
  '| --- | --- |',
  '| 1 | 2 |',
  '',
  '```mermaid',
  'graph TD',
  'A-->B',
  '```',
  '',
  '模块后面的段落。'
].join('\n')

/** 悬停出外框后点角标删除的三种模块：引用块、折叠块、普通代码块。 */
const MODULE_HOVER_DOC = [
  '# 模块 chip',
  '',
  '> 引用正文。',
  '',
  '<details open>',
  '<summary>折叠标题</summary>',
  '',
  '折叠正文。',
  '',
  '</details>',
  '',
  '```bash',
  'echo chip',
  '```',
  '',
  '后面。'
].join('\n')

/** 夹在文字里的行内图片：单击选中，双击查看。 */
const MODULE_INLINE_DOC = [
  '# 行内图片',
  '',
  '前面 ![示意图](assets/sample.png) 后面。',
  ''
].join('\n')

/** 表格格子里再放表格 / 图表 / 代码 / 图片：每一层都要能单独选中删除。 */
const MODULE_NESTED_DOC = [
  '# 嵌套模块',
  '',
  '| 类型 | 内容 |',
  '| --- | --- |',
  '| 嵌套表格 | \\| 唯一内表 \\| b \\|<br>\\|---\\|---\\|<br>\\| 内值 \\| 2 \\| |',
  '| 图表 | ```mermaid<br>flowchart LR<br>NESTED --> INNER<br>``` |',
  '| 代码 | ```bash<br>echo nested<br>``` |',
  '| 图片 | ![](assets/sample.png) |',
  '',
  '保留段落。'
].join('\n')

/** 对齐块里放表格 / 图表：删内层，`<div align>` 还在。 */
const MODULE_ALIGN_DOC = [
  '# 对齐块嵌套',
  '',
  '<div align="center">',
  '',
  '| 对齐表 | 值 |',
  '| --- | --- |',
  '| 对齐唯一 | 1 |',
  '',
  '```mermaid',
  'flowchart LR',
  '  ALIGN --> INNER',
  '```',
  '',
  '</div>',
  '',
  '保留段落。'
].join('\n')

const TABLE_DOC = [
  '# 表格',
  '',
  '| 列一 | 列二 |',
  '| --- | --- |',
  '| 甲 | 乙 |',
  '',
  '表格下面的段落。'
].join('\n')

/** 多字格子：用来验点开编辑时光标落在点到的字旁边，而不是固定末尾。 */
const CARET_TABLE_DOC = [
  '# 光标落点',
  '',
  '| 列一 | 列二 |',
  '| --- | --- |',
  '| 甲乙丙丁 | 戊 |',
  '| 后面 | 段落 |'
].join('\n')

/** 窄的 auto 布局表：列宽（约 140px）小于编辑框默认的 20 列固有宽度，用来验进编辑不撑宽列。 */
const NARROW_TABLE_DOC = [
  '# 窄表格',
  '',
  '<!-- table: width=280 -->',
  '| 状态 | 说明 |',
  '| --- | --- |',
  '| 甲 | 乙 |',
  '',
  '表格下面的段落。'
].join('\n')

/** 格子里放内层模块：单击它们仍选内层，不能打开外层格子的编辑器。 */
const TABLE_GUARD_DOC = [
  '# 格子里的模块',
  '',
  '| 类型 | 内容 |',
  '| --- | --- |',
  '| 代码 | 前文<br>```bash<br>echo guard<br>```<br>后文 |',
  '| 图表 | ```mermaid<br>flowchart LR<br>GUARD --> INNER<br>``` |',
  '| 嵌套 | \\| a \\| b \\|<br>\\|---\\|---\\|<br>\\| 1 \\| 2 \\| |',
  '',
  '后面。'
].join('\n')

/**
 * 表格放进各种容器：正文 / 引用 / 提示块 / 折叠块 / 对齐块 / 列表 / 表格格子里。
 * 格子输入框的键盘事件必须在每个容器里都一样能换行 —— 外层套的块不同，
 * 事件传到编辑器的路径也不同，任何一条漏了都会表现为「能打字但回车没反应」。
 */
const CELL_BLOCKS_DOC = [
  '# 多容器表格',
  '',
  '## 正文',
  '',
  '| 甲 | 乙 |',
  '| --- | --- |',
  '| 1 | 2 |',
  '',
  '## 引用',
  '',
  '> | 甲 | 乙 |',
  '> | --- | --- |',
  '> | 3 | 4 |',
  '',
  '## 提示块',
  '',
  '> [!TIP] 卡片里',
  '> | 甲 | 乙 |',
  '> | --- | --- |',
  '> | 5 | 6 |',
  '',
  '## 折叠块',
  '',
  '<details open>',
  '<summary>点开</summary>',
  '',
  '| 甲 | 乙 |',
  '| --- | --- |',
  '| 7 | 8 |',
  '',
  '</details>',
  '',
  '## 对齐块',
  '',
  '<div align="center">',
  '',
  '| 甲 | 乙 |',
  '| --- | --- |',
  '| 9 | 10 |',
  '',
  '</div>',
  '',
  '## 列表里',
  '',
  '- 列表项',
  '',
  '  | 甲 | 乙 |',
  '  | --- | --- |',
  '  | 11 | 12 |',
  '',
  '## 嵌套引用',
  '',
  '> 外面一层',
  '>',
  '> > | 甲 | 乙 |',
  '> > | --- | --- |',
  '> > | 13 | 14 |',
  '',
  '## 嵌套表格',
  '',
  '| 外层 | 说明 |',
  '| --- | --- |',
  '| 内层 | \\| a \\| b \\|<br>\\|---\\|---\\|<br>\\| 1 \\| 2 \\| |',
  ''
].join('\n')

/** 定宽的图片 / PDF：包裹层比组件盒宽，用来验证悬停只认组件盒。 */
const MODULE_HOVER_AREA_DOC = [
  '# 悬停边界',
  '',
  '![|120](assets/sample.png)',
  '',
  '![|120](assets/sample.pdf)',
  '',
  '| 甲 | 乙 |',
  '| --- | --- |',
  '| 1 | 2 |',
  '',
  '> 引用正文。',
  '',
  '后面。'
].join('\n')

/** 两张相邻表格：在第一张里落光标（选中模块）后，悬停另一张验证不双高亮。 */
const MODULE_TWO_TABLE_DOC = [
  '# 表格高亮',
  '',
  '| 甲 | 乙 |',
  '| --- | --- |',
  '| 1 | 2 |',
  '',
  '两张表之间的段落。',
  '',
  '| 丙 | 丁 |',
  '| --- | --- |',
  '| 3 | 4 |',
  '',
  '后面。'
].join('\n')

/**
 * 左右两张图，再加一段里套着代码块的引用：外框要横着滑，也要在外层和里层之间缩放。
 * 定宽图的 `.md-media-box.sized` 是 block，写在同一段里也会上下堆；alt 里的 `|宽` 又会拆开表格。
 * 两列各放一张不定宽的图，盒子才是左右并排。
 * 两段代码围栏中间隔一行正文：外框收起之后，再进下一段仍要从上一段滑过去。
 */
const MODULE_RING_GLIDE_DOC = [
  '# 外框滑动',
  '',
  '| ![](assets/sample.png) | ![](assets/sample.png) |',
  '| --- | --- |',
  '',
  '> 引用里的一行字。',
  '>',
  '> ```bash',
  '> echo inside',
  '> ```',
  '',
  '```bash',
  'echo one',
  '```',
  '',
  '两段围栏之间的正文。',
  '',
  '```json',
  '{ "n": 2 }',
  '```',
  ''
].join('\n')

const CELL_TABLE_DOC = [
  '# 表格里的块',
  '',
  '改我这一段。',
  '',
  '| 类型 | 内容 |',
  '|---|---|',
  '| 代码块 | ```bash<br>lsof -i :8080<br>``` |',
  '| 流程图 | ```mermaid<br>flowchart LR<br> A --> B<br>``` |',
  '',
  '表格下面的段落。'
].join('\n')

const FENCED_TABLE_DOC = [
  '# 表格样式',
  '',
  '<!-- table:',
  '  border=thin',
  '-->',
  '| 列一 | 列二 |',
  '| --- | --- |',
  '| 甲 | 乙 |',
  '',
  '表格后面的段落。'
].join('\n')

/** 实时档写回会在注释和表格之间补一个空行；阅读档、实时档都要继续认这段样式。 */
const GAPPED_TABLE_DOC = [
  '# 表格样式（隔空行）',
  '',
  '<!-- table: border=thick color=#8b5cf6 -->',
  '',
  '| 列一 | 列二 |',
  '| --- | --- |',
  '| 甲 | 乙 |',
  '',
  '普通 HTML 注释不该露字：',
  '',
  '<!-- 普通注释 -->',
  '',
  '表格后面的段落。'
].join('\n')

/** 行尾上标后回车：占位记号不能露出来，写回仍是完整的 `^…^`。 */
const SUP_DOC = ['# 上标', '', '是的是的', '', '后面的段落。'].join('\n')

/** 源码里的软换行在实时档是一段里的 hardbreak；在换行处回车拆段不能写出 `&#xA;`。 */
const SOFT_BREAK_DOC = [
  '# 换行输入',
  '',
  '第一行内容比较长，一直写到这一行的末尾。',
  '第二行内容，从源码的下一行开始。',
  '',
  '结尾段落。'
].join('\n')

const FENCED_DIAGRAM_DOC = [
  '# 图表',
  '',
  '```mermaid',
  'flowchart LR',
  '  A --> B',
  '```',
  '',
  '图表后面的段落。'
].join('\n')

const EMBED_DOC = [
  '# 嵌入',
  '',
  '```embed',
  'assets/sample-page.html',
  'height: 200',
  '```',
  '',
  '嵌入后面的段落。'
].join('\n')

/** 远程地址:地址栏上「在浏览器打开」与「编辑嵌入」两个按钮同时在。 */
const EMBED_LINKS_DOC = [
  '# 嵌入',
  '',
  '```embed',
  'https://example.com',
  'height: 200',
  '```',
  '',
  '嵌入后面的段落。'
].join('\n')

const MATH_DOC = [
  '# 公式',
  '',
  '```math',
  'E = mc^2',
  '```',
  '',
  '$$',
  '\\int_0^1 x^2 dx',
  '$$',
  '',
  '公式后面的段落。'
].join('\n')

/** 点进 ProseMirror 里包含这段文字的节点。 */
function clickScript(selector, text) {
  // 点在最后一个可见字的中心。段落是整行宽，点盒子右缘会落到字的外面，另开一段。
  // 源码记号被装饰藏起来时，末尾还有零尺寸的文字节点；跳过它们，别把点算到外面。
  return `(() => {
    const root = document.querySelector('.notes-milk .ProseMirror')
    const el = [...(root?.querySelectorAll(${JSON.stringify(selector)}) ?? [])]
      .find((node) => (node.textContent ?? '').includes(${JSON.stringify(text)}))
    if (!el) return null
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    let best = null
    let node = walker.nextNode()
    while (node !== null) {
      const value = node.textContent ?? ''
      if (value.trim() !== '') {
        const range = document.createRange()
        const len = value.length
        range.setStart(node, Math.max(0, len - 1))
        range.setEnd(node, len)
        const r = range.getBoundingClientRect()
        if (r.width !== 0 || r.height !== 0) {
          best = { x: r.left + Math.max(1, r.width / 2), y: r.top + r.height / 2 }
        }
      }
      node = walker.nextNode()
    }
    return best
  })()`
}

/** 元素中心点；量不到（隐藏 / 零尺寸）就报错。 */
async function centerOf(ctx, selector) {
  const point = await ctx.cdp.json(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)})
    if (!(el instanceof Element)) return null
    const r = el.getBoundingClientRect()
    if (r.width === 0 && r.height === 0) return null
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  })()`)
  ok(point !== null, `量到 ${selector}`)
  return point
}

/**
 * 表格「框边留白」上的一点：实时档单击格子是进编辑，选中整表要点表格外框的
 * padding（右侧新增条 / 顶部列手柄一带）。优先右上、右下角，那里通常没有手柄。
 *
 * `tableSelector` 指向 `.md-table`。会先用 elementFromPoint 验一遍：
 * 命中点必须在同一个 `.md-table-block` 里，且不在表格 / 手柄 / 新增条 / 控件上。
 */
async function tableFramePoint(ctx, tableSelector, { scroll = true } = {}) {
  const point = await ctx.cdp.json(`(() => {
    const table = document.querySelector(${JSON.stringify(tableSelector)})
    if (!(table instanceof Element)) return null
    if (${scroll ? 'true' : 'false'}) table.scrollIntoView({ block: 'center' })
    const block = table.closest('.md-table-block') ?? table.parentElement
    if (!(block instanceof Element)) return null
    const b = block.getBoundingClientRect()
    const t = table.getBoundingClientRect()
    const rightX = b.right - 6
    const candidates = [
      { x: rightX, y: b.top + 6 },
      { x: rightX, y: b.bottom - 6 },
      { x: rightX, y: t.top - 6 },
      { x: rightX, y: t.bottom + 6 },
      { x: b.left + (t.left - b.left) / 2, y: t.top - 6 }
    ]
    const bad =
      'table, button, input, textarea, a, .md-table-row-handle, .md-table-col-handle, ' +
      '.md-table-add-col, .md-table-add-row, .md-resize-handle, .md-table-selection-menu, .live-module-delete'
    for (const c of candidates) {
      if (c.x < b.left || c.x > b.right || c.y < b.top || c.y > b.bottom) continue
      // 表格自身范围内不算留白
      if (c.x > t.left && c.x < t.right && c.y > t.top && c.y < t.bottom) continue
      const hit = document.elementFromPoint(c.x, c.y)
      if (!(hit instanceof Element) || !block.contains(hit)) continue
      if (hit.closest(bad) !== null) continue
      return { x: Math.round(c.x), y: Math.round(c.y) }
    }
    return null
  })()`)
  ok(point !== null, `量到 ${tableSelector} 的框边留白`)
  return point
}

/**
 * 量一段真实字形的 Range 矩形（上标 / 下标 / 普通字都行）。
 * 只用来取坐标和检查尺寸；选不选得中由真实鼠标事件决定，不在这里设选区。
 */
async function glyphRect(ctx, selector, text) {
  const rect = await ctx.cdp.json(`(() => {
    const root = document.querySelector('.notes-milk .ProseMirror')
    const el = [...(root?.querySelectorAll(${JSON.stringify(selector)}) ?? [])]
      .find((node) => (node.textContent ?? '').includes(${JSON.stringify(text)}))
    if (!el) return null
    el.scrollIntoView({ block: 'center' })
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    let node = walker.nextNode()
    while (node !== null) {
      const value = node.textContent ?? ''
      const at = value.indexOf(${JSON.stringify(text)})
      if (at >= 0) {
        const range = document.createRange()
        range.setStart(node, at)
        range.setEnd(node, at + ${JSON.stringify(text)}.length)
        const r = range.getBoundingClientRect()
        if (r.width > 0 || r.height > 0) {
          return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }
        }
      }
      node = walker.nextNode()
    }
    return null
  })()`)
  ok(rect !== null, `量到 ${selector} 里的「${text}」`)
  return rect
}

/**
 * 在字形内部按住拖动：起落点都在字形里，位移只有几像素。
 * 返回松手坐标；移动和松手之间由调用方读选区。
 */
async function dragInsideGlyph(ctx, rect, direction = 'forward', steps = 4) {
  const y = rect.top + rect.height / 2
  const inset = Math.min(1, rect.width / 6)
  const startX = direction === 'forward' ? rect.left + inset : rect.right - inset
  const endX = direction === 'forward' ? rect.right - inset : rect.left + inset
  await ctx.cdp.mouse('mousePressed', startX, y, { buttons: 1 })
  for (let i = 1; i <= steps; i += 1) {
    const x = startX + ((endX - startX) * i) / steps
    await ctx.cdp.mouse('mouseMoved', x, y, { buttons: 1 })
    await sleep(25)
  }
  return { x: endX, y }
}

/**
 * 贴着字形左右两沿拖过整段（不向内缩）。从零宽记号围着的字形左沿按下时，
 * 浏览器给 ProseMirror 的锚点会落在藏起来的开记号里，而不是内层文字。
 */
async function dragAcrossGlyph(ctx, rect, direction = 'forward', steps = 3) {
  const y = rect.top + rect.height / 2
  const startX = direction === 'forward' ? rect.left : rect.right
  const endX = direction === 'forward' ? rect.right : rect.left
  await ctx.cdp.mouse('mousePressed', startX, y, { buttons: 1 })
  for (let i = 1; i <= steps; i += 1) {
    await ctx.cdp.mouse('mouseMoved', startX + ((endX - startX) * i) / steps, y, { buttons: 1 })
    await sleep(25)
  }
  await ctx.cdp.mouse('mouseReleased', endX, y, { buttons: 0 })
  await sleep(200)
}

/** 记下外框每一帧的矩形。直接改坐标不会出现介于两块之间的一帧。 */
async function watchRing(ctx) {
  await ctx.cdp.eval(`(() => {
    window.__ringSamples = []
    if (window.__ringRaf) cancelAnimationFrame(window.__ringRaf)
    const tick = () => {
      const ring = document.querySelector('.live-module-ring')
      if (ring instanceof HTMLElement && !ring.hidden) {
        const r = ring.getBoundingClientRect()
        window.__ringSamples.push({ left: r.left, top: r.top, width: r.width, height: r.height })
      }
      window.__ringRaf = requestAnimationFrame(tick)
    }
    window.__ringRaf = requestAnimationFrame(tick)
    return true
  })()`)
}

async function stopRingWatch(ctx) {
  await ctx.cdp.eval(`(() => {
    if (window.__ringRaf) cancelAnimationFrame(window.__ringRaf)
    window.__ringRaf = 0
    return true
  })()`)
}

/** 悬停模块 → 出外框和右上角删除角标。折叠块 / 普通代码块只能这样整块删。 */
async function hoverModule(ctx, selector) {
  const point = await centerOf(ctx, selector)
  await ctx.cdp.mouse('mouseMoved', point.x, point.y, {
    button: 'none',
    buttons: 0,
    clickCount: 0
  })
  await ctx.cdp.waitFor(
    `document.querySelector('.live-module-delete')?.hidden === false &&
     document.querySelector('.live-module-ring')?.hidden === false`,
    { message: '模块外框与删除角标出现' }
  )
}

async function clickModuleBadge(ctx) {
  const badge = await centerOf(ctx, '.live-module-delete')
  // 指针移到角标上时浮层要保留当前悬停目标，点得下去。
  await ctx.cdp.mouse('mouseMoved', badge.x, badge.y, {
    button: 'none',
    buttons: 0,
    clickCount: 0
  })
  await ctx.cdp.click(badge.x, badge.y)
}

/** 写回有大约 200ms 的延迟。读早了，源码里还是旧的。 */
async function untilBody(ctx, needle) {  let source = ''
  for (let i = 0; i < 40; i += 1) {
    source = await ctx.body()
    if (source.includes(needle)) return source
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return source
}

/** 等源码满足一个正则（尺寸写回要等 markdownUpdated 抖完）。 */
async function untilBodyWhere(ctx, test) {
  let source = ''
  for (let i = 0; i < 40; i += 1) {
    source = await ctx.body()
    if (test(source)) return source
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return source
}

/** 点底栏上一个按钮（按 aria-label 前缀找）。 */
async function clickToolbar(ctx, label) {
  const found = await ctx.cdp.eval(`(() => {
    const btn = [...document.querySelectorAll('.notes-toolbar button')]
      .find((el) => (el.getAttribute('aria-label') ?? '').startsWith(${JSON.stringify(label)}))
    if (!btn) return false
    btn.click()
    return true
  })()`)
  ok(found === true, `底栏有「${label}」`)
  await new Promise((resolve) => setTimeout(resolve, 200))
}

/** 在实时档下点另一篇笔记。换笔记会拆掉再建一次编辑器，这里等它换完。 */
async function openNote(ctx, title) {
  await ctx.cdp.eval(
    `[...document.querySelectorAll('.notes-row-main')].find((el) => el.textContent?.includes(${JSON.stringify(
      title
    )}))?.click()`
  )
  await ctx.cdp.waitFor(`document.querySelector('.notes-title')?.value === ${JSON.stringify(title)}`, {
    timeout: 10_000,
    message: `打开「${title}」`
  })
  await ctx.cdp.waitFor(`document.querySelector('.notes-milk .ProseMirror') !== null`, {
    timeout: 10_000,
    message: `实时编辑器换到「${title}」`
  })
  await new Promise((resolve) => setTimeout(resolve, 400))
}

/** 实时档排好的正文（隐藏的源码节点不参与 textContent 之外的判断，这里只读文字）。 */
function liveText(ctx) {
  return ctx.cdp.eval(`document.querySelector('.notes-milk')?.textContent ?? ''`)
}

/** 等图、公式、图片都画完；两档各等一次再量。 */
async function waitDrawn(ctx, selector) {
  await ctx.cdp.waitFor(
    `(() => {
      const root = document.querySelector(${JSON.stringify(selector)})
      if (root === null) return false
      for (const el of root.querySelectorAll('.md-mermaid, .md-diagram')) {
        if (el.querySelector('svg') === null && el.querySelector('.md-mermaid-error') === null) return false
      }
      for (const img of root.querySelectorAll('img')) {
        if (!img.complete) return false
      }
      return true
    })()`,
    { timeout: 15_000, message: '图表与图片画好' }
  )
  await new Promise((resolve) => setTimeout(resolve, 250))
}

/**
 * 只读排版只在分栏右栏。对拍前先把左栏和分隔条藏起来，让右栏占满和实时档一样的栏宽，
 * 否则半栏换行会让高度和左缘对不上。量完拆掉这段样式。
 */
async function withFullWidthPreview(ctx, run) {
  await ctx.cdp.eval(`(() => {
    const style = document.createElement('style')
    style.id = 'e2e-preview-full'
    style.textContent = '.notes-editor-pane, .notes-divider { display: none !important; } .notes-preview-pane { flex: 1 1 auto !important; }'
    document.head.appendChild(style)
  })()`)
  try {
    return await run()
  } finally {
    await ctx.cdp.eval(`document.getElementById('e2e-preview-full')?.remove()`)
  }
}

/** 语料对拍：分栏右栏的只读排版量一份，切到实时档再量一份，逐块比结构与几何。 */
function corpusCase(entry) {
  return {
    id: `live/corpus-${entry.id}`,
    area: 'live',
    title: `实时档:语料「${entry.id}」与只读排版逐块对位（文字 / 结构 / 几何误差都在 1px 内）`,
    tags: ['live', 'parity', 'corpus'],
    fixture: entry.fixture,
    async run(ctx) {
      await ctx.setMode('split')
      const preview = await withFullWidthPreview(ctx, async () => {
        await waitDrawn(ctx, '.notes-preview-body')
        return ctx.cdp.json(snapshotScript('.notes-preview-body'))
      })

      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .ProseMirror') !== null`, {
        timeout: 10_000,
        message: '实时档编辑器挂上'
      })
      await waitDrawn(ctx, '.notes-milk .ProseMirror')
      // CodeMirror 围栏进视口才建。屏幕外的围栏只剩占位图（高度、语言都和预览不同），
      // 所以先把正文从头滚到底，让每个围栏都初始化，再滚回顶部量。
      await ctx.cdp.eval(`(async () => {
        const root = document.querySelector('.notes-milk .ProseMirror')
        if (root === null) return false
        let scroller = root.closest('.notes-preview')
        while (scroller !== null && scroller.scrollHeight <= scroller.clientHeight + 4) {
          scroller = scroller.parentElement
        }
        if (scroller === null) return true
        const step = Math.max(200, scroller.clientHeight - 160)
        for (let y = 0; y <= scroller.scrollHeight; y += step) {
          scroller.scrollTop = y
          await new Promise((resolve) => setTimeout(resolve, 80))
        }
        scroller.scrollTop = 0
        const started = Date.now()
        while (
          document.querySelector('.milkdown-code-block-placeholder') !== null &&
          Date.now() - started < 4000
        ) {
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
        return true
      })()`)
      const live = await ctx.cdp.json(snapshotScript('.notes-milk .ProseMirror'))

      writeFileSync(
        join(ctx.profileDir, '..', `corpus-${entry.id}.json`),
        JSON.stringify({ preview, live }, null, 2)
      )
      const failures = compareSnapshots(preview, live)
      ok(
        failures.length === 0,
        `语料「${entry.id}」两边一致${failures.length === 0 ? '' : `\n- ${failures.join('\n- ')}`}`
      )
    }
  }
}

/**
 * 量正文根的可见顶层块。
 *
 * 实时档的源码节点藏起来了（带 `md-live-*-src`），画好的图 / 公式 / 折叠块是
 * ProseMirror 的 widget；预览档那边则是一整段排好的 HTML。两边都应只剩可见块。
 * 预览的 `milkdown-` 前缀换成 `md-`，好和预览的 class 对上。
 */
function kidsScript(selector) {
  return `(() => {
    const root = document.querySelector(${JSON.stringify(selector)})
    if (!(root instanceof Element)) return { ok: false, kids: [] }
    const hiddenSource = (el) => /(^|\\s)md-live-(fence|html|media|table)-src(\\s|$)/.test(el.getAttribute('class') ?? '')
    const kids = [...root.children]
      .filter((el) => {
        if (hiddenSource(el)) return false
        const cs = getComputedStyle(el)
        if (cs.display === 'none' || cs.visibility === 'hidden') return false
        // 实时档文末常补一个空段落给 ProseMirror 落光标（折叠块结尾尤其明显），
        // 预览不会排这种空段，不算一块。
        if (
          el.tagName === 'P' &&
          el.querySelector('img, video, audio, iframe, embed, object, .md-media-box') === null &&
          (el.textContent ?? '').trim() === ''
        ) {
          return false
        }
        const r = el.getBoundingClientRect()
        return r.width > 0 || r.height > 0
      })
      .map((el) => {
        // 实时档的表格也是预览渲染出来的 widget：外面套一层 .md-live-table，
        // 真正要对位的是里面那张表块，和预览档顶层直接放的 .md-table-block 同形。
        const target =
          el.classList.contains('md-live-table')
            ? (el.querySelector('.md-table-block') ?? el.firstElementChild ?? el)
            : el
        const r = target.getBoundingClientRect()
        const cls = [...target.classList].map((c) => c.replace(/^milkdown-/, 'md-'))
        const kind = (() => {
          // 独占一段的图片：预览那边是 p.md-p 里包着媒体盒子。
          if (el.classList.contains('md-live-media')) return 'md-p'
          // 对拍夹具里被整段接管的 HTML 就是折叠块。
          if (el.classList.contains('md-live-html')) return 'md-details'
          if (el.classList.contains('md-live-fence')) {
            if (target.querySelector('.md-diagram') !== null) return 'md-diagram'
            if (target.querySelector('.md-math-block') !== null) return 'md-math-block'
            if (target.querySelector('.md-code-block') !== null) return 'md-code-block'
            return 'md-fence'
          }
          if (target.tagName === 'HR') return 'hr'
          if (target.tagName === 'UL' || target.tagName === 'OL') return 'md-list'
          if (cls.includes('md-callout')) return 'md-callout'
          const found = cls.find((c) =>
            /^md-(h\\d?|p|quote|code-block|table-block|diagram|math-block|details|hr)$/.test(c)
          )
          return found ?? target.tagName.toLowerCase()
        })()
        return { kind, x: r.x, y: r.y, w: r.width, h: r.height }
      })
    return { ok: true, kids }
  })()`
}

export default [
  {
    id: 'live/renders-like-preview',
    area: 'live',
    title: '实时档:源码区隐藏,标题是排好的标题而不是以 # 开头的源码行',
    tags: ['live', 'smoke'],
    fixture: BASIC,
    async run(ctx) {
      await ctx.setMode('live')
      ok(!(await ctx.editorVisible()), '实时档:源码区隐藏')
      ok(await ctx.previewVisible(), '实时档:预览可见')
      const text = await ctx.previewText()
      includes(text, '第一节 甲', '标题按排版显示')
      ok(!text.split('\n').some((line) => line.startsWith('# ')), '预览里没有以 # 开头的源码行')
      // 顶上只剩一枚切换按钮,写的是切过去的名字:实时档里它叫「源码」,没有 aria-pressed。
      // 分栏在底栏,实时档里不出现。期望跟着现在的视图切换改,不再要求两枚并排按钮。
      eq(
        await ctx.cdp.eval(`document.querySelector('.notes-mode-btn')?.getAttribute('aria-label')`),
        '源码',
        '实时档那一枚按钮写的是源码'
      )
      eq(
        await ctx.cdp.eval(`document.querySelectorAll('.notes-mode-btn').length`),
        1,
        '实时档只有这一枚视图按钮'
      )
      eq(
        await ctx.cdp.eval(`document.querySelector('.notes-layout-btn[aria-label="分栏对照"]') === null`),
        true,
        '实时档不出现分栏按钮'
      )
      const klass = await ctx.cdp.json(
        `document.querySelector('.notes-milk .ProseMirror > h1')?.className ?? ''`
      )
      ok(String(klass).includes('md-h1'), '标题带着预览的层级 class')
    }
  },

  {
    id: 'live/typed-markdown',
    area: 'live',
    title: '实时档:直接键入 Markdown 语法(行内记号 / 标题 / 列表)就按语法显示',
    tags: ['live'],
    fixture: BASIC,
    async run(ctx) {
      await ctx.setMode('live')
      const point = await ctx.cdp.json(clickScript('p', '第一节第一段。'))
      ok(point !== null, '量到第一段的位置')
      await ctx.cdp.click(point.x, point.y)
      await ctx.cdp.waitFor(`document.activeElement?.closest('.ProseMirror') !== null`, {
        message: '段落进入编辑'
      })
      await ctx.press('End')
      await ctx.typeText(' **加粗字** 和 *斜体字* 和 `行内代码`')
      await sleep(400)
      const html = await ctx.cdp.eval(
        `document.querySelector('.notes-milk .ProseMirror')?.innerHTML ?? ''`
      )
      console.log('INLINE HTML:', String(html).slice(0, 500))
      ok(/<strong>加粗字<\/strong>/.test(String(html)), '键入 **…** 显示成粗体')
      ok(/<em>斜体字<\/em>/.test(String(html)), '键入 *…* 显示成斜体')
      ok(/<code[^>]*>行内代码<\/code>/.test(String(html)), '键入 `…` 显示成行内代码')

      // 新起一段，在段首键入标题语法
      const last = await ctx.cdp.json(clickScript('p', '第二节第二段。'))
      await ctx.cdp.click(last.x, last.y)
      await ctx.press('End')
      await ctx.press('Enter')
      await ctx.typeText('# 键入的新标题')
      await sleep(400)
      const html2 = await ctx.cdp.eval(
        `document.querySelector('.notes-milk .ProseMirror')?.innerHTML ?? ''`
      )
      console.log('BLOCK HTML:', String(html2).slice(-500))
      ok(/<h1[^>]*>键入的新标题<\/h1>/.test(String(html2)), '键入 # … 显示成一级标题')
      const body = await untilBody(ctx, '键入的新标题')
      ok(/# 键入的新标题/.test(body), '源码里是 # 开头的一行')
    }
  },

  {
    id: 'live/typed-inline-code-backticks-first',
    area: 'live',
    title: '实时档:先打两个反引号、再回中间填字,也显示成行内代码并写回 `…`',
    tags: ['live'],
    fixture: BASIC,
    async run(ctx) {
      await ctx.setMode('live')
      const pm = await ctx.cdp.json(clickScript('p', '第一节第一段。'))
      ok(pm !== null, '量到第一段的位置')
      await ctx.cdp.click(pm.x, pm.y)
      await ctx.cdp.waitFor(`document.activeElement?.closest('.ProseMirror') !== null`, {
        message: '段落进入编辑'
      })
      await ctx.press('End')
      // 两个反引号先落下，光标再退回到中间，然后往中间填字。
      await ctx.typeText('``')
      await ctx.press('ArrowLeft')
      await ctx.typeText('行内码')
      await sleep(400)
      const code = await ctx.cdp.eval(
        `document.querySelector('.notes-milk .ProseMirror code')?.textContent ?? ''`
      )
      eq(code, '行内码', '两个反引号中间填的字整体显示成行内代码')
      const text = String(
        await ctx.cdp.eval(`document.querySelector('.notes-milk .ProseMirror')?.textContent ?? ''`)
      )
      ok(!text.includes('``'), '屏幕上不再留有字面的反引号')
      const body = await untilBody(ctx, '行内码')
      ok(body.includes('`行内码`'), '源码写回行内代码的 `…` 写法')
      ok(!body.includes('``'), '源码里没有成对的反引号残留')
    }
  },

  {
    id: 'live/typed-markdown-more',
    area: 'live',
    title: '实时档:键入高亮 / 下标 / 上标 / 删除线 / 链接 / 提示块也按语法显示,且写回原记号',
    tags: ['live'],
    fixture: BASIC,
    async run(ctx) {
      await ctx.setMode('live')
      const pm = await ctx.cdp.json(clickScript('p', '第一节第一段。'))
      await ctx.cdp.click(pm.x, pm.y)
      await ctx.cdp.waitFor(`document.activeElement?.closest('.ProseMirror') !== null`, {
        message: '段落进入编辑'
      })
      await ctx.press('End')
      await ctx.typeText(
        ' ==高亮字== ~下标字~ ^上标字^ ~~删除字~~ [链接字](https://example.com)'
      )
      await sleep(500)
      const html = String(
        await ctx.cdp.eval(`document.querySelector('.notes-milk .ProseMirror')?.innerHTML ?? ''`)
      )
      ok(/<span[^>]*class="[^"]*md-hl[^"]*"[^>]*>高亮字<\/span>/.test(html), '键入 ==…== 显示成高亮')
      ok(/<span[^>]*class="[^"]*md-sub[^"]*"[^>]*>下标字<\/span>/.test(html), '键入 ~…~ 显示成下标')
      ok(/<span[^>]*class="[^"]*md-sup[^"]*"[^>]*>上标字<\/span>/.test(html), '键入 ^…^ 显示成上标')
      ok(/<del[^>]*>删除字<\/del>/.test(html), '键入 ~~…~~ 显示成删除线')
      ok(/<a[^>]*href="https:\/\/example\.com"[^>]*>链接字<\/a>/.test(html), '键入 [文字](地址) 显示成链接')
      // 自动链接：<https://…>
      await ctx.typeText(' <https://example.org>')
      await sleep(400)
      const auto = await ctx.cdp.eval(
        `document.querySelectorAll('.notes-milk .ProseMirror a[href="https://example.org"]').length`
      )
      eq(auto, 1, '键入 <https://…> 显示成自动链接')
      const text = String(
        await ctx.cdp.eval(`document.querySelector('.notes-milk .ProseMirror')?.textContent ?? ''`)
      )
      ok(!text.includes('==高亮字=='), '屏幕上不再显示高亮记号')
      ok(!text.includes('~下标字~'), '屏幕上不再显示下标记号')
      ok(!text.includes('^上标字^'), '屏幕上不再显示上标记号')
      ok(!text.includes('](https://example.com)'), '屏幕上不再显示链接地址')

      // 写回源码时还原成原来的 Markdown 记号。
      const body = await untilBody(ctx, '==高亮字==')
      includes(body, 'https://example.org', '自动链接写回源码')
      for (const raw of ['==高亮字==', '~下标字~', '^上标字^', '~~删除字~~', '[链接字](https://example.com)']) {
        includes(body, raw, `源码里保留 ${raw}`)
      }

      // 提示块：新起一段，键入 `> [!tip] 标题`
      await ctx.press('Enter')
      await ctx.typeText('> [!tip] 提示标题')
      await sleep(600)
      const callout = String(
        await ctx.cdp.eval(`(() => {
          const el = document.querySelector('.notes-milk .ProseMirror blockquote.md-callout')
          return el ? el.className + '|' + el.textContent : ''
        })()`)
      )
      ok(callout.includes('md-callout-tip'), '键入 > [!tip] 变成提示卡片')
      ok(callout.includes('提示标题'), '提示标题就在卡片里')
      includes(await untilBody(ctx, '> [!TIP] 提示标题'), '> [!TIP] 提示标题', '源码里是提示块记号')
    }
  },

  {
    id: 'live/typed-callout',
    area: 'live',
    title: '实时档:键入 > [!note]（不带尾随空格）当场变成提示卡片,回车后在卡片里写正文',
    tags: ['live'],
    fixture: BASIC,
    async run(ctx) {
      await ctx.setMode('live')
      const pm = await ctx.cdp.json(clickScript('p', '第一节第一段。'))
      await ctx.cdp.click(pm.x, pm.y)
      await ctx.cdp.waitFor(`document.activeElement?.closest('.ProseMirror') !== null`, {
        message: '段落进入编辑'
      })
      await ctx.press('End')
      await ctx.press('Enter')
      await ctx.typeText('> [!note]')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-milk .ProseMirror blockquote.md-callout-note') !== null`,
        { message: '键入 > [!note] 后出现提示卡片' }
      )
      includes(await untilBody(ctx, '> [!NOTE]'), '> [!NOTE]', '源码里是提示块记号')

      // 卡片里回车写正文，仍在引用里
      await ctx.press('Enter')
      await ctx.typeText('正文内容')
      const html = String(
        await ctx.cdp.eval(`document.querySelector('.notes-milk .ProseMirror')?.innerHTML ?? ''`)
      )
      ok(/blockquote[^>]*md-callout-note/.test(html), '正文段落仍在提示卡片里')
      ok(html.includes('正文内容'), '正文写进了卡片')
      const body = await untilBody(ctx, '> 正文内容')
      includes(body, '正文内容', '正文写回引用行')
    }
  },

  {
    id: 'live/typed-callout-spaced',
    area: 'live',
    title: '实时档:引用里键入带空格的 [ !note] 也当场变成提示卡片',
    tags: ['live'],
    fixture: BASIC,
    async run(ctx) {
      await ctx.setMode('live')
      const pm = await ctx.cdp.json(clickScript('p', '第一节第一段。'))
      await ctx.cdp.click(pm.x, pm.y)
      await ctx.cdp.waitFor(`document.activeElement?.closest('.ProseMirror') !== null`, {
        message: '段落进入编辑'
      })
      await ctx.press('End')
      await ctx.press('Enter')
      await ctx.typeText('> [ !note]')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-milk .ProseMirror blockquote.md-callout-note') !== null`,
        { message: '键入 > [ !note] 后出现提示卡片' }
      )
      includes(await untilBody(ctx, '> [!NOTE]'), '> [!NOTE]', '源码规范成 > [!NOTE]')
    }
  },

  {
    id: 'live/typed-callout-fullwidth',
    area: 'live',
    title: '实时档:输入法全角括号 ［！tip］ 也收成提示卡片,源码规范成 ASCII',
    tags: ['live'],
    fixture: BASIC,
    async run(ctx) {
      await ctx.setMode('live')
      const pm = await ctx.cdp.json(clickScript('p', '第一节第一段。'))
      await ctx.cdp.click(pm.x, pm.y)
      await ctx.cdp.waitFor(`document.activeElement?.closest('.ProseMirror') !== null`, {
        message: '段落进入编辑'
      })
      await ctx.press('End')
      await ctx.press('Enter')
      await ctx.typeText('> ［！tip］')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-milk .ProseMirror blockquote.md-callout-tip') !== null`,
        { message: '键入全角 ［！tip］ 后出现提示卡片' }
      )
      includes(await untilBody(ctx, '> [!TIP]'), '> [!TIP]', '源码规范成 > [!TIP]')
    }
  },

  {
    id: 'live/typed-callout-real-keys',
    area: 'live',
    title: '实时档:真实按键逐字键入 > [!note] 也当场变成提示卡片',
    tags: ['live'],
    fixture: BASIC,
    async run(ctx) {
      await ctx.setMode('live')
      const pm = await ctx.cdp.json(clickScript('p', '第一节第一段。'))
      await ctx.cdp.click(pm.x, pm.y)
      await ctx.cdp.waitFor(`document.activeElement?.closest('.ProseMirror') !== null`, {
        message: '段落进入编辑'
      })
      await ctx.press('End')
      await ctx.press('Enter')
      await ctx.typeReal('> [!note]')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-milk .ProseMirror blockquote.md-callout-note') !== null`,
        { message: '真实按键键入 > [!note] 后出现提示卡片' }
      )
      includes(await untilBody(ctx, '> [!NOTE]'), '> [!NOTE]', '源码里是提示块记号')
    }
  },

  {
    id: 'live/typed-callout-multichar',
    area: 'live',
    title: '实时档:一次提交整段 [!note]（输入法 / 粘贴形态）也当场变成提示卡片',
    tags: ['live'],
    fixture: BASIC,
    async run(ctx) {
      await ctx.setMode('live')
      const pm = await ctx.cdp.json(clickScript('p', '第一节第一段。'))
      await ctx.cdp.click(pm.x, pm.y)
      await ctx.cdp.waitFor(`document.activeElement?.closest('.ProseMirror') !== null`, {
        message: '段落进入编辑'
      })
      await ctx.press('End')
      await ctx.press('Enter')
      await ctx.typeText('> ')
      await ctx.cdp.type('[ !note] 标题')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-milk .ProseMirror blockquote.md-callout-note') !== null`,
        { message: '一次提交整段后出现提示卡片' }
      )
      includes(
        await untilBody(ctx, '> [!NOTE] 标题'),
        '> [!NOTE] 标题',
        '源码里保留了标题'
      )
    }
  },

  {
    id: 'live/callout-menu',
    area: 'live',
    title: '实时档:引用里打 [ 弹出提示块菜单，方向键 + 回车采用',
    tags: ['live'],
    fixture: BASIC,
    async run(ctx) {
      await ctx.setMode('live')
      const pm = await ctx.cdp.json(clickScript('p', '第一节第一段。'))
      await ctx.cdp.click(pm.x, pm.y)
      await ctx.cdp.waitFor(`document.activeElement?.closest('.ProseMirror') !== null`, {
        message: '段落进入编辑'
      })
      await ctx.press('End')
      await ctx.press('Enter')
      await ctx.typeText('> [')
      await ctx.cdp.waitFor(
        `(() => {
          const el = document.querySelector('.live-callout-menu')
          return el !== null && !el.hidden && el.querySelectorAll('.live-callout-item').length === 5
        })()`,
        { message: '引用里打 [ 弹出五种提示块' }
      )
      await ctx.press('ArrowDown')
      await ctx.press('Enter')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-milk .ProseMirror blockquote.md-callout-tip') !== null`,
        { message: '菜单里选提示后出现提示卡片' }
      )
      includes(await untilBody(ctx, '> [!TIP]'), '> [!TIP]', '源码里是 > [!TIP]')
    }
  },

  {
    id: 'live/callout-menu-click',
    area: 'live',
    title: '实时档:提示块菜单可以用鼠标点选，焦点留在正文',
    tags: ['live'],
    fixture: BASIC,
    async run(ctx) {
      await ctx.setMode('live')
      const pm = await ctx.cdp.json(clickScript('p', '第一节第一段。'))
      await ctx.cdp.click(pm.x, pm.y)
      await ctx.cdp.waitFor(`document.activeElement?.closest('.ProseMirror') !== null`, {
        message: '段落进入编辑'
      })
      await ctx.press('End')
      await ctx.press('Enter')
      await ctx.typeText('> [')
      const rect = await ctx.elementRect('.live-callout-item[data-kind="warning"]')
      await ctx.cdp.click(rect.x + rect.width / 2, rect.y + rect.height / 2)
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-milk .ProseMirror blockquote.md-callout-warning') !== null`,
        { message: '鼠标点选后出现警告卡片' }
      )
      const focused = await ctx.cdp.eval(
        `document.activeElement?.closest('.ProseMirror') !== null`
      )
      eq(focused, true, '采用后焦点仍在正文')
      // 采用后要能直接写标题；回车后正文仍在这个提示块里。
      await ctx.typeText(' 警告标题')
      await ctx.press('Enter')
      await ctx.typeText('警告正文')
      await sleep(500)
      const card = String(
        await ctx.cdp.eval(`(() => {
          const el = document.querySelector('.notes-milk .ProseMirror blockquote.md-callout-warning')
          return el ? el.textContent : ''
        })()`)
      )
      ok(card.includes('警告标题'), '采用后能接着写标题')
      ok(card.includes('警告正文'), '回车后正文仍写在提示块里')
      const body = await untilBody(ctx, '> [!WARNING] 警告标题')
      includes(body, '> [!WARNING] 警告标题', '标题写回源码')
      includes(body, '> 警告正文', '正文写回引用行')
    }
  },

  {
    id: 'live/callout-click-edit',
    area: 'live',
    title: '实时档:点在提示块卡片的空白处不会把占位写坏,能接着写标题和换行',
    tags: ['live'],
    fixture: BASIC,
    async run(ctx) {
      await ctx.setMode('live')
      const pm = await ctx.cdp.json(clickScript('p', '第一节第一段。'))
      await ctx.cdp.click(pm.x, pm.y)
      await ctx.cdp.waitFor(`document.activeElement?.closest('.ProseMirror') !== null`, {
        message: '段落进入编辑'
      })
      await ctx.press('End')
      await ctx.press('Enter')
      await ctx.typeText('> [!note]')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-milk .ProseMirror blockquote.md-callout-note') !== null`,
        { message: '提示卡片出现' }
      )
      // 标题行退格不能把隐藏的占位记号删掉。
      await ctx.press('Backspace')
      await sleep(300)
      const survived = await ctx.cdp.eval(
        `document.querySelector('.notes-milk .ProseMirror blockquote.md-callout-note') !== null`
      )
      eq(survived, true, '标题行退格后卡片还在')
      const rect = await ctx.elementRect('.notes-milk .ProseMirror blockquote.md-callout-note')
      // 点标题行右侧的空白处：光标不能落到隐藏的 [!NOTE] 占位前面。
      await ctx.cdp.click(rect.x + rect.width - 40, rect.y + 14)
      await ctx.typeText(' 标题')
      await sleep(400)
      const card = String(
        await ctx.cdp.eval(`(() => {
          const el = document.querySelector('.notes-milk .ProseMirror blockquote.md-callout-note')
          return el ? el.textContent : ''
        })()`)
      )
      ok(card !== '', '点卡片空白处后卡片还在')
      ok(card.includes('标题'), '点在卡片里能接着写标题')

      // 回车换行，正文仍留在卡片里。
      await ctx.press('Enter')
      await ctx.typeText('正文内容')
      await sleep(500)
      const body = String(
        await ctx.cdp.eval(`(() => {
          const el = document.querySelector('.notes-milk .ProseMirror blockquote.md-callout-note')
          return el ? el.textContent : ''
        })()`)
      )
      ok(body.includes('正文内容'), '回车换行后正文仍在卡片里')
      const source = await untilBody(ctx, '> [!NOTE] 标题')
      includes(source, '> [!NOTE] 标题', '标题写回源码')
      includes(source, '> 正文内容', '正文写回引用行')
    }
  },

  {
    id: 'live/callout-caret-edit',
    area: 'live',
    title: '实时档:空提示块标题行不塞提示文字,点标签/空白立刻出现光标,可直接写标题',
    tags: ['live'],
    fixture: BASIC,
    async run(ctx) {
      await ctx.setMode('live')
      const pm = await ctx.cdp.json(clickScript('p', '第一节第一段。'))
      await ctx.cdp.click(pm.x, pm.y)
      await ctx.cdp.waitFor(`document.activeElement?.closest('.ProseMirror') !== null`, {
        message: '段落进入编辑'
      })
      await ctx.press('End')
      await ctx.press('Enter')
      await ctx.typeText('> [!note]')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-milk .ProseMirror blockquote.md-callout-note') !== null`,
        { message: '提示卡片出现' }
      )
      eq(
        await ctx.cdp.eval(
          `document.querySelector('.md-callout-hd .md-callout-placeholder') === null`
        ),
        true,
        '标题行没有提示文字'
      )
      eq(
        await ctx.cdp.eval(
          `getComputedStyle(document.querySelector('.md-callout-hd')).cursor === 'text'`
        ),
        true,
        '悬停标题行是文本光标'
      )

      // 标签是 contenteditable=false 的装饰，点它也应该立刻把光标收进标题行。
      const rect = await ctx.elementRect('.md-callout-hd .md-callout-label')
      await ctx.cdp.click(rect.x + rect.width / 2, rect.y + rect.height / 2)
      await sleep(150)
      const caret = await ctx.cdp.json(`(() => {
        if (document.activeElement?.closest('.ProseMirror') === null) return null
        const sel = window.getSelection()
        if (sel === null || !sel.isCollapsed || sel.anchorNode === null) return null
        const el = sel.anchorNode.nodeType === 1
          ? sel.anchorNode
          : sel.anchorNode.parentElement
        if (el === null || el.closest('.md-callout-hd') === null) return null
        return { inHidden: el.closest('.md-src-hidden') !== null }
      })()`)
      eq(caret?.inHidden, false, '光标落在标题行上，不在隐藏占位里（那里高度为 0，看不见）')

      await ctx.typeText('标题')
      await sleep(400)
      const card = String(
        await ctx.cdp.eval(`(() => {
          const el = document.querySelector('.notes-milk .ProseMirror blockquote.md-callout-note')
          return el ? el.textContent : ''
        })()`)
      )
      ok(card.includes('标题'), '有光标后直接写标题')
      const source = await untilBody(ctx, '> [!NOTE]标题')
      includes(source, '> [!NOTE]标题', '标题写回源码')

      // 源码里写好的标题（标题在占位 raw 内部）：点标题中间要落在点的地方，
      // 不能被拽到行尾的隐藏记号里（那里 font-size 为 0，光标看不见）。
      // 首行必须是预览里也按原样出现的普通段落：ctx.reset 用首行确认预览已换新，
      // 提示块的 `> [!NOTE]` 语法在预览里会被渲染掉。
      await ctx.reset('前言\n\n> [!NOTE] 固定标题文字\n> 正文\n')
      await ctx.setMode('live')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-milk .ProseMirror blockquote.md-callout-note .md-callout-hd') !== null`,
        { message: '源码里的提示卡片出现' }
      )
      const titlePoint = await ctx.cdp.json(`(() => {
        const hd = document.querySelector('.notes-milk .ProseMirror blockquote.md-callout-note .md-callout-hd')
        const node = [...hd.childNodes].find((n) => n.nodeType === 3 && n.textContent.includes('固定标题'))
        if (!node) return null
        const i = node.textContent.indexOf('标题')
        const r = document.createRange()
        r.setStart(node, i)
        r.setEnd(node, i + 1)
        const b = r.getBoundingClientRect()
        return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
      })()`)
      ok(titlePoint !== null, '量到标题文字的位置')
      await ctx.cdp.click(titlePoint.x, titlePoint.y)
      await sleep(150)
      const mid = await ctx.cdp.json(`(() => {
        const sel = window.getSelection()
        if (sel === null || !sel.isCollapsed || sel.anchorNode === null) return null
        const node = sel.anchorNode
        const el = node.nodeType === 1 ? node : node.parentElement
        return {
          text: node.nodeType === 3 ? node.textContent : '',
          offset: sel.anchorOffset,
          inHidden: el !== null && el.closest('.md-src-hidden') !== null
        }
      })()`)
      eq(mid?.inHidden, false, '点标题中间的光标不在隐藏占位里')
      ok(
        mid !== null && mid.text.includes('固定标题') && mid.offset > 0 && mid.offset < mid.text.length,
        '光标停在点击的标题文字中间，而不是被拽到行尾'
      )
    }
  },

  {
    id: 'live/edit-paragraph',
    area: 'live',
    title: '实时档:点进段落输入后写回源码,撤销恢复,切回编辑档能看到源码',
    tags: ['live'],
    fixture: BASIC,
    async run(ctx) {
      await ctx.setMode('live')
      const point = await ctx.cdp.json(clickScript('p', '第一节第一段。'))
      ok(point !== null, '量到第一段的位置')
      await ctx.cdp.click(point.x, point.y)
      await ctx.cdp.waitFor(
        `document.activeElement?.closest('.ProseMirror') !== null`,
        { message: '段落进入编辑' }
      )
      await ctx.typeText('改')
      await ctx.typeText('完')
      includes(await untilBody(ctx, '第一节第一段改完'), '第一节第一段改完', '连续输入写回源码')
      await ctx.press('Enter')
      includes(await untilBody(ctx, '第一节第一段改完\n'), '第一节第一段改完\n', '回车拆出下一段')
      await ctx.pressLetter('z', 4)
      const undone = await untilBody(ctx, '第一节第一段')
      ok(!undone.includes('改完'), '撤销后恢复')
      await ctx.setMode('edit')
      includes(await ctx.body(), '第一节第一段', '切回编辑档看到的是源码')
    }
  },

  {
    id: 'live/enter-at-soft-break',
    area: 'live',
    title: '实时档:在源码软换行处回车拆段,写回正常空行而不是 HTML 换行符 &#xA;',
    tags: ['live'],
    fixture: SOFT_BREAK_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      // 点到第一行文字的末尾(正好停在软换行拆出来的 hardbreak 前面)
      const point = await ctx.cdp.json(`(() => {
        const p = [...document.querySelectorAll('.notes-milk .ProseMirror p')]
          .find((el) => (el.textContent ?? '').includes('第二行内容'))
        const text = p?.firstChild
        if (!text) return null
        const range = document.createRange()
        range.setStart(text, text.textContent.length)
        range.setEnd(text, text.textContent.length)
        const r = range.getBoundingClientRect()
        return { x: r.left, y: r.top + r.height / 2 }
      })()`)
      ok(point !== null, '量到软换行的位置')
      await ctx.cdp.click(point.x, point.y)
      await ctx.cdp.waitFor(`document.activeElement?.closest('.ProseMirror') !== null`, {
        message: '段落进入编辑'
      })
      await ctx.press('Enter')
      const source = await untilBodyWhere(
        ctx,
        (body) => /第一行内容[\s\S]*?\n\n第二行内容/.test(body) || body.includes('&#xA;')
      )
      ok(!source.includes('&#xA;'), `源码里不应出现 HTML 换行符，实际正文:\n${source}`)
      ok(/第一行内容.*\n\n第二行内容/.test(source), `回车应拆成两个正常段落，实际正文:\n${source}`)
      includes(source, '结尾段落。', '后面的段落还在')
    }
  },

  {
    id: 'live/blank-line-persists',
    area: 'live',
    title: '实时档:段尾回车新起空行写回源码,切到预览 / 回到实时档空行都还在',
    tags: ['live'],
    fixture: ['# 空行', '', '第一段。', '', '第二段。', ''].join('\n'),
    async run(ctx) {
      await ctx.setMode('live')
      const point = await ctx.cdp.json(clickScript('p', '第二段。'))
      ok(point !== null, '量到最后一段的位置')
      await ctx.cdp.click(point.x, point.y)
      await ctx.cdp.waitFor(`document.activeElement?.closest('.ProseMirror') !== null`, {
        message: '段落进入编辑'
      })
      // 点到行尾再回车:新起的一段落在整篇末尾,这正是以前会被吞掉的位置。
      await ctx.press('End')
      await ctx.press('Enter')
      const source = await untilBodyWhere(ctx, (body) => body.includes('\u200b'))
      ok(/第二段。\n\n\u200b/.test(source), `空段落应写成一个零宽空行，实际正文:\n${source}`)
      eq(source.split('\n').filter((line) => line === '\u200b').length, 1, '源码里正好多一行空行')

      // 切到预览:空行按一个空段落排出来,不是消失。
      await ctx.setMode('preview')
      const preview = await ctx.cdp.json(`(() => {
        const ps = [...document.querySelectorAll('.notes-preview-body > p')]
        const at = ps.findIndex((p) => (p.textContent ?? '').includes('第二段。'))
        const next = at >= 0 ? ps[at + 1] : null
        return next === null || next === undefined
          ? null
          : { text: (next.textContent ?? '').replace(/\u200b/g, '') }
      })()`)
      ok(preview !== null, '预览里第二段后面还有一段')
      eq(preview.text, '', '第二段后面那一段是空段落')

      // 回到实时档:空段落还在编辑器里,能接着放光标。
      await ctx.setMode('live')
      const empty = await ctx.cdp.json(`(() => {
        const ps = [...document.querySelectorAll('.notes-milk .ProseMirror > p')]
        return ps.filter((p) => (p.textContent ?? '').replace(/\u200b/g, '') === '').length
      })()`)
      ok(empty >= 1, '实时档里空段落还在')
    }
  },

  {
    id: 'live/callout-list-tab',
    area: 'live',
    title: '实时档:提示块里空列表项后的段落按 Tab,仍留在提示块里',
    tags: ['live'],
    fixture: [
      '# sdsd',
      '',
      '> [!IMPORTANT]sdsd',
      '>',
      '> sdsd',
      '>',
      '> sdsd',
      '>',
      '> - sdsd',
      '>   * sdsd',
      '>     + sdsd',
      '> - \u200b',
      '>',
      '> sdsd',
      ''
    ].join('\n'),
    async run(ctx) {
      await ctx.setMode('live')
      await sleep(500)
      const settle = async () => {
        let prev = ''
        let cur = await ctx.body()
        for (let i = 0; i < 20 && cur !== prev; i += 1) {
          prev = cur
          await sleep(100)
          cur = await ctx.body()
        }
        return cur
      }
      // Tab 前:最后一段在提示块里、列表外,贴着引用前缀没有额外缩进。
      const before = await settle()
      includes(before, '> - \u200b', '提示块末尾的空列表项还在')
      ok(/^> sdsd$/m.test(before), `最后一段 Tab 前贴着引用前缀,实际:\n${before}`)
      const point = await ctx.cdp.json(`(() => {
        const ps = [...document.querySelectorAll('.notes-milk .ProseMirror p')]
          .filter((el) => (el.textContent ?? '').includes('sdsd'))
        const p = ps[ps.length - 1]
        if (!p) return null
        const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT)
        let node = walker.nextNode()
        while (node !== null && (node.textContent ?? '').trim() === '') node = walker.nextNode()
        if (node === null) return null
        const range = document.createRange()
        range.setStart(node, 0)
        range.setEnd(node, 0)
        const r = range.getBoundingClientRect()
        return { x: r.left + 1, y: r.top + r.height / 2 }
      })()`)
      ok(point !== null, '量到最后一段的位置')
      await ctx.cdp.click(point.x, point.y)
      await ctx.cdp.waitFor(`document.activeElement?.closest('.ProseMirror') !== null`, {
        message: '最后一段进入编辑'
      })
      await sleep(200)
      await ctx.press('Tab')
      await sleep(400)
      const after = await settle()
      // 按空列表项的内容列缩进 2 格,写回后这一段成了这一项的正文,仍在提示块里。
      ok(/^> {3,}sdsd$/m.test(after), `Tab 后最后一段缩进进了空列表项,实际:\n${after}`)
      ok(!/^(?:sdsd|-|## sdsd)$/m.test(after), `最后一段没有掉出提示块,实际:\n${after}`)
      ok(!after.includes('&#x20;'), `源码里没有转义空格,实际:\n${after}`)
      includes(after, '[!IMPORTANT]', '提示块标题还在')
      const dom = await ctx.cdp.json(`(() => {
        const ps = [...document.querySelectorAll('.notes-milk .ProseMirror p')]
          .filter((el) => (el.textContent ?? '').includes('sdsd'))
        const p = ps[ps.length - 1]
        const callout = document.querySelector('.notes-milk .ProseMirror .md-callout')
        return {
          inCallout: callout !== null && p?.closest('.md-callout') === callout,
          inItem: p?.closest('li') !== null && p?.closest('li') !== undefined,
          headings: callout === null ? -1 : callout.querySelectorAll('h2').length,
          cards: document.querySelectorAll('.notes-milk .ProseMirror .md-callout').length
        }
      })()`)
      ok(dom.cards === 1, `提示卡片还在一张,实际 ${dom.cards}`)
      ok(dom.inCallout, '最后一段仍渲染在提示卡片里')
      ok(dom.inItem, '最后一段缩进后落在列表项里')
      ok(dom.headings === 0, `卡片里没有被撑出的标题,实际 ${dom.headings}`)
    }
  },

  {
    id: 'live/sup-enter',
    area: 'live',
    title: '实时档:行尾上标后输入内容再回车,源码写回完整 ^…^,不露占位符',
    tags: ['live'],
    fixture: SUP_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      // 点到最后一段文字的末尾，再点底栏的上标。
      const point = await ctx.cdp.json(`(() => {
        const p = [...document.querySelectorAll('.notes-milk .ProseMirror p')]
          .find((el) => (el.textContent ?? '').includes('是的是的'))
        const text = p?.firstChild
        if (!text) return null
        const range = document.createRange()
        range.setStart(text, text.textContent.length)
        range.setEnd(text, text.textContent.length)
        const r = range.getBoundingClientRect()
        return { x: r.left, y: r.top + r.height / 2 }
      })()`)
      ok(point !== null, '量到行尾的位置')
      await ctx.cdp.click(point.x, point.y)
      await ctx.cdp.waitFor(`document.activeElement?.closest('.ProseMirror') !== null`, {
        message: '段落进入编辑'
      })
      const button = await ctx.cdp.json(`(() => {
        const el = [...document.querySelectorAll('.notes-toolbar-fmt .notes-fmt-btn, .notes-toolbar-fmt button')]
          .find((node) => (node.getAttribute('aria-label') ?? '').startsWith('上标'))
        if (!el) return null
        const r = el.getBoundingClientRect()
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }
      })()`)
      ok(button !== null, '找到上标按钮')
      await ctx.cdp.click(button.x, button.y)
      await ctx.typeText('p1')
      await ctx.press('Enter')
      const source = await untilBodyWhere(ctx, (body) => body.includes('^p1^'))
      ok(!source.includes('\uE000'), `源码里不应出现占位符，实际正文:\n${source}`)
      includes(source, '是的是的^p1^', '上标记号完整写回')
      includes(source, '后面的段落。', '后面的段落还在')
    }
  },

  {
    id: 'live/source-escapes',
    area: 'live',
    title: '实时档:Setext / 裸网址 / 引用定义 / 脚注写回后,预览里不露反斜杠',
    tags: ['live'],
    fixture: SOURCE_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      const point = await ctx.cdp.json(clickScript('p', '编辑我这一段。'))
      ok(point !== null, '量到要改的那一段')
      await ctx.cdp.click(point.x, point.y)
      await ctx.cdp.waitFor(`document.activeElement?.closest('.ProseMirror') !== null`, {
        message: '段落进入编辑'
      })
      await ctx.typeText('改')
      const source = await untilBody(ctx, '编辑我这一段改')
      includes(source, '标题行\n===', 'Setext 的 `===` 原样写回')
      ok(!source.includes('\\\\:'), '写回的源码里没有双重转义')
      // 先看实时档自己：画出来的就是网址本身，不是带反斜杠的文字。
      const shown = await liveText(ctx)
      includes(shown, 'https://example.com', '实时档显示裸网址原文')
      ok(!shown.includes('\\'), '实时档里没有可见的反斜杠')

      await ctx.setMode('preview')
      await ctx.cdp.waitFor(`document.querySelector('.notes-preview-body') !== null`, {
        message: '预览画好'
      })
      const preview = await ctx.previewText()
      includes(preview, 'https://example.com', '预览显示裸网址原文')
      includes(preview, '[参考][ref]', '引用式链接保持字面')
      ok(!preview.includes('\\'), '预览里没有可见的反斜杠')
    }
  },

  {
    id: 'live/caret-at-click',
    area: 'live',
    title: '实时档:点在一段文字中间,光标落在点中的那个字,而不是这一段的末尾',
    tags: ['live'],
    fixture: BASIC,
    async run(ctx) {
      await ctx.setMode('live')
      const point = await ctx.cdp.json(`(() => {
        const el = [...document.querySelectorAll('.notes-milk .ProseMirror p')]
          .find((node) => (node.textContent ?? '').includes('第一节第一段。'))
        const node = el?.firstChild
        if (!node) return null
        const range = document.createRange()
        range.setStart(node, 3)
        range.setEnd(node, 3)
        const r = range.getBoundingClientRect()
        return { x: r.left, y: r.top + r.height / 2 }
      })()`)
      ok(point !== null, '量到段落第三个字的位置')
      await ctx.cdp.click(point.x, point.y)
      const offset = await ctx.cdp.json(`document.getSelection()?.anchorOffset ?? -1`)
      eq(offset, 3, '光标落在点中的第三个字')
    }
  },

  {
    id: 'live/task-checkbox',
    area: 'live',
    title: '实时档:任务项勾选仍写回源码',
    tags: ['live'],
    fixture: TASK,
    async run(ctx) {
      await ctx.setMode('live')
      const point = await ctx.cdp.json(`(() => {
        const box = document.querySelector('.notes-milk .label.unchecked, .notes-milk .md-task-box')
        const r = box?.getBoundingClientRect()
        return r && r.width > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null
      })()`)
      ok(point !== null, '量到任务复选框')
      await ctx.cdp.click(point.x, point.y)
      includes(await untilBody(ctx, '- [x] 待办一项'), '- [x] 待办一项', '勾选写回源码')
    }
  },

  {
    id: 'live/loose-task',
    area: 'live',
    title: '实时档:宽松任务写出复选框，并收成标准写法',
    tags: ['live', 'task'],
    fixture: ['# 宽松任务', '', '- [ ] xxx', '- [] xxxx', '-[] xsss'].join('\n'),
    async run(ctx) {
      // 能画出来就改源码。只打开、还没勾时，三行都收成 `- [ ] `，正文留着。
      await ctx.setMode('live')
      const settled = await untilBody(ctx, '- [ ] xsss')
      ok(settled.includes('- [ ] xxx'), '标准行保持原样')
      ok(settled.includes('- [ ] xxxx'), '- [] 收成标准空格写法')
      ok(settled.includes('- [ ] xsss'), '-[] 收成标准空格写法')
      ok(!settled.includes('-[]'), '源码里不再留下贴着的括号')
      const boxes = await ctx.cdp.json(`(() => {
        const nodes = [...document.querySelectorAll('.notes-milk .md-task-box')]
        return nodes.map((box) => ({
          checked: box.getAttribute('aria-checked'),
          text: box.closest('li')?.textContent?.trim() ?? ''
        }))
      })()`)
      eq(boxes.length, 3, '三行宽松写法都是任务项')
      eq(boxes.map((box) => box.checked).join(','), 'false,false,false', '三行都还没勾')
      eq(boxes.map((box) => box.text).join(','), 'xxx,xxxx,xsss', '括号后面的字留在任务项里')
      const point = await ctx.cdp.json(`(() => {
        const box = [...document.querySelectorAll('.notes-milk .md-task-box')]
          .find((node) => (node.closest('li')?.textContent ?? '').includes('xxxx'))
        const r = box?.getBoundingClientRect()
        return r && r.width > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null
      })()`)
      ok(point !== null, '量到第二行的复选框')
      await ctx.cdp.click(point.x, point.y)
      const body = await untilBody(ctx, '- [x] xxxx')
      includes(body, '- [x] xxxx', '勾选只改这一行的括号')
      ok(body.includes('- [ ] xsss'), '没勾的那一行留着标准写法')
    }
  },

  {
    id: 'live/loose-task-typed',
    area: 'live',
    title: '实时档:键入 -[] 和 - [] 当场变成复选框，并收成标准写法',
    tags: ['live', 'task'],
    fixture: ['# 键入任务', '', '第一段。'].join('\n'),
    async run(ctx) {
      await ctx.setMode('live')
      const point = await ctx.cdp.json(clickScript('p', '第一段。'))
      ok(point !== null, '量到第一段')
      await ctx.cdp.click(point.x, point.y)
      await ctx.cdp.waitFor(`document.activeElement?.closest('.ProseMirror') !== null`, {
        message: '段落进入编辑'
      })
      await ctx.press('End')
      await ctx.press('Enter')
      await ctx.typeText('-[] SSS')
      const first = await untilBody(ctx, '- [ ] SSS')
      ok(first.includes('- [ ] SSS'), '键入 -[] 收成标准写法')
      ok(!first.includes('-[]'), '源码里不再留下贴着的括号')

      await ctx.press('Enter')
      await ctx.typeText('- [] xxx')
      const second = await untilBody(ctx, '- [ ] xxx')
      ok(second.includes('- [ ] xxx'), '键入 - [] 收成标准写法')
      ok(!second.includes('- []'), '圆点那一行也不再留下空括号')

      const boxes = await ctx.cdp.json(`(() => {
        const nodes = [...document.querySelectorAll('.notes-milk .md-task-box')]
        return nodes.map((box) => ({
          checked: box.getAttribute('aria-checked'),
          text: box.closest('li')?.textContent?.trim() ?? ''
        }))
      })()`)
      eq(boxes.length, 2, '两行键入都是任务项')
      eq(boxes.map((box) => box.checked).join(','), 'false,false', '两行都还没勾')
      eq(boxes.map((box) => box.text).join(','), 'SSS,xxx', '括号后面的字留在任务项里')

      // 空任务项再回车才退出列表。链接写法不能被收成勾选框。
      await ctx.press('Enter')
      await ctx.press('Enter')
      await ctx.typeText('- [x](https://x.test/a)')
      await sleep(400)
      const linked = await ctx.body()
      ok(linked.includes('https://x.test/a'), '链接地址还在')
      const after = await ctx.cdp.json(
        `document.querySelectorAll('.notes-milk .md-task-box').length`
      )
      eq(after, 2, '- [x](url) 没有多出一个复选框')
    }
  },

  {
    id: 'live/quote-edit',
    area: 'live',
    title: '实时档:引用里的一段能直接改,加粗只作用在选中的字上',
    tags: ['live'],
    fixture: ['# 引用', '', '> 引用第一段。', '>', '> 引用第二段。'].join('\n'),
    async run(ctx) {
      await ctx.setMode('live')
      const point = await ctx.cdp.json(clickScript('.md-quote p', '引用第一段。'))
      ok(point !== null, '量到引用第一段')
      await ctx.cdp.click(point.x, point.y)
      await ctx.typeText('改')
      includes(await untilBody(ctx, '> 引用第一段改'), '> 引用第一段改', '引用里的输入写回时仍带着 >')
      ok(!(await ctx.body()).includes('> 引用第二段。改'), '没有把下一行引用一起改掉')
    }
  },

  {
    id: 'live/quote-multi-format',
    area: 'live',
    title: '实时档:引用里能加标题 / 三种列表 / 代码块 / 表格 / 分隔线 / 对齐 / 图片 / 折叠块 / 提示块,都留在引用里',
    tags: ['live', 'quote', 'format', 'block'],
    fixture: ['# 引用多格式', '', '> 引用第一行', '>', '> 引用第二行', '', '后面。'].join('\n'),
    async run(ctx) {
      const DOC = ['# 引用多格式', '', '> 引用第一行', '>', '> 引用第二行', '', '后面。'].join(
        '\n'
      )
      const openQuote = async () => {
        await ctx.reset(DOC)
        await ctx.setMode('live')
        await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-quote p') !== null`, {
          message: '实时档挂上引用'
        })
        const point = await ctx.cdp.json(clickScript('.md-quote p', '引用第一行'))
        ok(point !== null, '量到引用第一行')
        await ctx.cdp.click(point.x, point.y)
        await ctx.press('End')
        await sleep(120)
      }
      const clickToolbar = async (label) => {
        const found = await ctx.cdp.eval(`(() => {
          const btn = [...document.querySelectorAll('.notes-toolbar button')]
            .find((el) => (el.getAttribute('aria-label') ?? '').startsWith(${JSON.stringify(label)}))
          if (!btn) return false
          btn.click()
          return true
        })()`)
        ok(found === true, `底栏有「${label}」`)
        await sleep(220)
      }

      // 标题：点「标题级别」再选 H2，井号要落在引用前缀后面。
      await openQuote()
      await ctx.toolbarGroup(0)
      await ctx.cdp.waitFor(`document.querySelector('.notes-heading-picker') !== null`, {
        message: '标题选择器打开'
      })
      await ctx.cdp.eval(`document.querySelectorAll('.notes-heading-picker button')[1]?.click()`)
      await sleep(300)
      includes(await untilBody(ctx, '> ## 引用第一行'), '> ## 引用第一行', '引用里写回二级标题')
      ok(
        await ctx.cdp.eval(`document.querySelector('.notes-milk blockquote.md-quote h2') !== null`),
        '实时档里标题画在引用里'
      )

      // 三种列表：无序 / 有序 / 任务。
      for (const [index, needle, label] of [
        [0, '> - 引用第一行', '无序'],
        [1, '> 1. 引用第一行', '有序'],
        [2, '> - [ ] 引用第一行', '任务']
      ]) {
        await openQuote()
        await ctx.toolbarGroup(1)
        await ctx.cdp.waitFor(`document.querySelector('.notes-list-picker') !== null`, {
          message: `${label}列表选择器打开`
        })
        await ctx.cdp.eval(`document.querySelectorAll('.notes-list-picker button')[${index}]?.click()`)
        await sleep(300)
        includes(await untilBody(ctx, needle), needle, `引用里写回${label}列表`)
      }

      // 代码块。
      await openQuote()
      await clickToolbar('代码块')
      const fenced = await untilBodyWhere(ctx, (source) => /^> ```/m.test(source))
      ok(/^> ```/m.test(fenced), `引用里写回围栏\n${fenced}`)
      ok(
        await ctx.cdp.eval(
          `document.querySelector('.notes-milk blockquote.md-quote .milkdown-code-block') !== null`
        ),
        '实时档里代码块画在引用里'
      )

      // 表格。
      await openQuote()
      await ctx.toolbarGroup(4)
      await ctx.cdp.waitFor(`document.querySelector('.notes-table-picker') !== null`, {
        message: '表格选择器打开'
      })
      await ctx.cdp.eval(`document.querySelector('.notes-table-cell[aria-label="3 × 3"]')?.click()`)
      const table = await untilBodyWhere(ctx, (source) => /^> \| --- \|/m.test(source))
      ok(/^> \| --- \|/m.test(table), `引用里写回表格\n${table}`)

      // 分隔线。
      await openQuote()
      await clickToolbar('分隔线')
      const rule = await untilBodyWhere(ctx, (source) => /^> (\*\*\*|---)$/m.test(source))
      ok(/^> (\*\*\*|---)$/m.test(rule), `引用里写回分隔线\n${rule}`)

      // 对齐：包裹行和空行都带引用前缀，换成右对齐时不套娃。
      await openQuote()
      await clickToolbar('居中对齐')
      const centered = await untilBodyWhere(ctx, (source) => source.includes('> <div align="center">'))
      includes(centered, '> <div align="center">', '对齐包裹行留在引用里')
      includes(centered, '> </div>', '对齐闭合行留在引用里')
      includes(centered, '> 引用第二行', '对齐没有截断引用')
      await clickToolbar('右对齐')
      const right = await untilBodyWhere(ctx, (source) => source.includes('> <div align="right">'))
      eq((right.match(/<div align=/g) ?? []).length, 1, '换对齐方向不套娃')
      includes(right, '> 引用第一行', '换向后的正文还在引用里')

      // 图片。
      await openQuote()
      await ctx.toolbarGroup(2)
      await ctx.cdp.waitFor(`document.querySelector('.notes-image-picker') !== null`, {
        message: '图片浮层打开'
      })
      await ctx.cdp.eval(`document.querySelector('.notes-image-picker input[type="url"]')?.focus()`)
      await ctx.cdp.type('https://example.com/q.png')
      await ctx.cdp.eval(`document.querySelector('.notes-image-insert')?.click()`)
      const image = await untilBody(ctx, 'q.png')
      includes(image, '> ![](https://example.com/q.png)', '引用里写回图片')

      // 折叠块。
      await openQuote()
      await clickToolbar('折叠块')
      const details = await untilBody(ctx, '<details')
      ok(details.includes('> <details'), `折叠块写进引用\n${details}`)
      eq((details.match(/<details\b/g) ?? []).length, 1, '只多出一个折叠块')
      eq((details.match(/<\/details>/g) ?? []).length, 1, '只多出一个闭合标签')
      ok(
        await ctx.cdp.eval(
          `document.querySelector('.notes-milk blockquote.md-quote .md-live-details') !== null`
        ),
        '实时档里折叠块画在引用里'
      )

      // 提示块：标签行落在引用里，原来的文字不丢。
      await openQuote()
      await ctx.toolbarGroup(3)
      await ctx.cdp.waitFor(`document.querySelector('.notes-quote-picker') !== null`, {
        message: '引用选择器打开'
      })
      await ctx.cdp.eval(`document.querySelectorAll('.notes-quote-picker button')[1]?.click()`)
      const callout = await untilBody(ctx, '> [!NOTE]')
      includes(callout, '> [!NOTE]', '引用里写回提示块标签')
      includes(callout, '> 引用第一行', '提示块里保留原来的文字')
      includes(callout, '> 引用第二行', '提示块里保留第二段文字')
    }
  },

  {
    id: 'live/quote-enter-multi-paragraph',
    area: 'live',
    title: '实时档:引用里回车另起一段仍留在引用里,空段落再回车才退出引用',
    tags: ['live', 'quote', 'enter'],
    fixture: ['# 引用回车', '', '> 引用第一行', '>', '> 引用第二行', '', '后面。'].join('\n'),
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-quote p') !== null`, {
        message: '实时档挂上引用'
      })
      const point = await ctx.cdp.json(clickScript('.md-quote p', '引用第一行'))
      ok(point !== null, '量到引用第一行')
      await ctx.cdp.click(point.x, point.y)
      await ctx.press('End')

      await ctx.press('Enter')
      await ctx.typeText('新行')
      const body = await untilBody(ctx, '新行')
      includes(body, '> 新行', '回车后的新段仍在引用里')

      // 空段落上回车：退出引用，接着输入的字不带引用前缀。
      await ctx.press('Enter')
      await sleep(150)
      await ctx.press('Enter')
      await sleep(150)
      await ctx.typeText('出去')
      const after = await untilBody(ctx, '出去')
      const line = after.split('\n').find((text) => text.includes('出去')) ?? ''
      ok(line.trim() !== '' && !line.trimStart().startsWith('>'), `出去的字在引用外\n${after}`)
      includes(after, '> 引用第二行', '后面的引用没被吃掉')
      ok(!after.includes('<details'), '没有多出折叠块')
    }
  },

  {
    id: 'live/callout-enter-list',
    area: 'live',
    title: '实时档:提示块里连按回车仍在卡片内,新行加任务列表也留在提示块里',
    tags: ['live', 'callout', 'enter', 'toolbar', 'task'],
    fixture: CALLOUT_ENTER_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-callout-hd') !== null`, {
        message: '实时档挂上提示块'
      })
      const point = await ctx.cdp.json(clickScript('.md-callout-hd', '卡片里'))
      ok(point !== null, '量到提示块标题')
      await ctx.cdp.click(point.x, point.y)
      await ctx.press('End')
      // 第一下回车先得一个空段落，第二下仍应留在卡片里（普通引用这时会抬出去）。
      await ctx.press('Enter')
      await sleep(150)
      await ctx.press('Enter')
      await sleep(300)

      await ctx.toolbarGroup(1)
      await ctx.cdp.waitFor(`document.querySelector('.notes-list-picker') !== null`, {
        message: '列表选择器打开'
      })
      await ctx.cdp.eval(`document.querySelectorAll('.notes-list-picker button')[2]?.click()`)
      await sleep(800)

      const body = await untilBody(ctx, '- [ ]')
      const line = body.split('\n').find((text) => text.includes('- [ ] ')) ?? ''
      ok(/^>\s*-\s*\[ \]/.test(line), `任务行带引用前缀，留在提示块里（实际:${line}）`)
      eq((body.match(/\[!TIP\]/g) ?? []).length, 1, '提示块标题只出现一次')
      includes(body, '> [!TIP] 卡片里', '提示块标题没被改写')
      includes(body, '> 正文一。', '提示块正文还在卡片里')
      includes(body, '后面。', '卡片后面的段落还在')
      ok(!body.includes('<br'), '写回的源码里没有 <br /> 占位')

      // 实时档自己也要把任务行画在提示块里面，而不是另起一张卡片。
      const dom = await ctx.cdp.json(`(() => {
        const cards = [...document.querySelectorAll('.notes-milk .md-callout')]
        return {
          cards: cards.length,
          tasks: cards.map((el) => el.querySelectorAll('.md-task-box').length),
          text: cards.map((el) => el.textContent ?? '')
        }
      })()`)
      eq(dom.cards, 1, '提示块仍是一张卡片')
      eq(dom.tasks[0], 1, '任务框在提示块里')
      ok(dom.text[0].includes('正文一。'), '正文还在同一张卡片里')
    }
  },

  {
    id: 'live/callout-header-command',
    area: 'live',
    title: '实时档:列表 / 标题 / 引用改写落在提示块标题行上时不破坏卡片',
    tags: ['live', 'callout', 'toolbar', 'list'],
    fixture: CALLOUT_ENTER_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-callout-hd') !== null`, {
        message: '实时档挂上提示块'
      })
      const point = await ctx.cdp.json(clickScript('.md-callout-hd', '卡片里'))
      ok(point !== null, '量到提示块标题')
      await ctx.cdp.click(point.x, point.y)
      await ctx.press('End')

      await ctx.toolbarGroup(1)
      await ctx.cdp.waitFor(`document.querySelector('.notes-list-picker') !== null`, {
        message: '列表选择器打开'
      })
      await ctx.cdp.eval(`document.querySelectorAll('.notes-list-picker button')[2]?.click()`)
      await sleep(800)

      const body = await ctx.body()
      includes(body, '> [!TIP] 卡片里', '标题行原样保留')
      ok(!body.includes('\\[!TIP]'), '标题没有退化成字面文字')
      ok(!/\n>\s*-\s*\[ \]/.test(body), '标题行没有被改成列表项')
      eq((body.match(/\[!TIP\]/g) ?? []).length, 1, '提示块仍是一张卡片')
      ok(
        (await ctx.cdp.eval(`document.querySelector('.notes-milk .md-callout') !== null`)),
        '实时档里提示块还在'
      )
    }
  },

  {
    id: 'live/callout-title-inline-marks',
    area: 'live',
    title: '实时档:提示块标题里键入 ==高亮== 当场渲染,写回原文记号,预览也一致',
    tags: ['live', 'callout', 'highlight', 'preview', 'regression'],
    fixture: CALLOUT_ENTER_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-callout-hd') !== null`, {
        message: '实时档挂上提示块'
      })
      const point = await ctx.cdp.json(clickScript('.md-callout-hd', '卡片里'))
      ok(point !== null, '量到提示块标题')
      await ctx.cdp.click(point.x, point.y)
      await ctx.press('End')
      await ctx.typeText('、==高亮==')
      await sleep(600)

      const header = await ctx.cdp.json(`(() => {
        const hd = document.querySelector('.notes-milk .md-callout-hd')
        if (hd === null) return null
        // 占位字符仍留在 ProseMirror 的 DOM 里，只是被 .md-src-hidden 藏掉；
        // 去掉这层装饰再看用户真正看得见的字。
        const clone = hd.cloneNode(true)
        clone.querySelectorAll('.md-src-hidden').forEach((el) => el.remove())
        return {
          mark: hd.querySelector('.md-hl')?.textContent ?? null,
          visible: clone.textContent ?? ''
        }
      })()`)
      ok(header !== null, '标题行还在')
      eq(header.mark, '高亮', '标题里的 ==高亮== 渲染成高亮')
      ok(!header.visible.includes('m0'), `标题可见文字里没有 m0\n${header.visible}`)
      ok(!header.visible.includes('\uE000'), '标题可见文字里没有私有区方块')
      includes(header.visible, '卡片里、高亮', '标题其余文字照常显示')

      const body = await untilBody(ctx, '==高亮==')
      includes(body, '> [!TIP] 卡片里、==高亮==', '标题写回原文记号')
      ok(!body.includes('\uE000'), '源码里没有私有区哨兵')
      ok(!body.includes('m0'), '源码里没有占位编号')

      await ctx.setMode('preview')
      await ctx.cdp.waitFor(`document.querySelector('.notes-preview-body .md-callout-hd') !== null`, {
        message: '预览里出现提示块'
      })
      const preview = await ctx.cdp.json(`(() => {
        const mark = document.querySelector('.notes-preview-body .md-callout-hd mark.md-hl')
        return mark?.textContent ?? null
      })()`)
      eq(preview, '高亮', '预览的提示块标题也渲染成高亮')
    }
  },

  {
    id: 'live/callout-title-highlight-tool',
    area: 'live',
    title: '实时档:选中提示块标题里的字点浮条高亮,当场高亮且写回 ==…==',
    tags: ['live', 'callout', 'highlight', 'selection', 'regression'],
    fixture: CALLOUT_ENTER_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-callout-hd') !== null`, {
        message: '实时档挂上提示块'
      })
      const point = await ctx.cdp.json(clickScript('.md-callout-hd', '卡片里'))
      ok(point !== null, '量到提示块标题')
      await ctx.cdp.click(point.x, point.y)
      const selected = await ctx.cdp.eval(`(() => {
        const hd = document.querySelector('.notes-milk .md-callout-hd')
        const walker = document.createTreeWalker(hd, NodeFilter.SHOW_TEXT)
        let node = walker.nextNode()
        while (node && !(node.textContent ?? '').includes('卡片里')) node = walker.nextNode()
        if (!node) return false
        const at = node.textContent.indexOf('卡片里')
        const range = document.createRange()
        range.setStart(node, at)
        range.setEnd(node, at + 3)
        const sel = document.getSelection()
        sel.removeAllRanges()
        sel.addRange(range)
        return true
      })()`)
      ok(selected === true, '选中标题里的「卡片里」')
      await ctx.cdp.waitFor(`document.getSelection()?.toString() === '卡片里'`, {
        message: '选区就位'
      })
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-live-chrome .cm-selection-bubble:not([hidden])') !== null`,
        { message: '浮条出现' }
      )
      await clickBubble(ctx, '高亮')
      await ctx.cdp.waitFor(
        `(() => {
          const hd = document.querySelector('.notes-milk .md-callout-hd')
          if (hd === null) return false
          return [...hd.querySelectorAll('.md-hl')].some((el) => (el.textContent ?? '') === '卡片里')
        })()`,
        { message: '标题里的选中字当场变成高亮' }
      )
      const body = await untilBody(ctx, '==卡片里==')
      includes(body, '> [!TIP] ==卡片里==', '标题里写回高亮记号')
      ok(!body.includes('\uE000'), '源码里没有私有区哨兵')
      ok(!body.includes('m0'), '源码里没有占位编号')
    }
  },

  {
    id: 'live/callout-title-leaked-repair',
    area: 'live',
    title: '实时档:已写坏的提示块标题(占位残片 + 私有区方块)打开即自愈,写回变成正常高亮',
    tags: ['live', 'callout', 'highlight', 'repair', 'regression'],
    fixture: CALLOUT_BROKEN_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-callout-hd') !== null`, {
        message: '实时档挂上提示块'
      })
      const point = await ctx.cdp.json(clickScript('.md-callout-hd', '卡片里'))
      ok(point !== null, '量到提示块标题')
      await ctx.cdp.click(point.x, point.y)
      await ctx.press('End')
      await ctx.typeText('！')
      await sleep(600)

      const header = await ctx.cdp.json(`(() => {
        const hd = document.querySelector('.notes-milk .md-callout-hd')
        if (hd === null) return null
        const clone = hd.cloneNode(true)
        clone.querySelectorAll('.md-src-hidden').forEach((el) => el.remove())
        return {
          mark: hd.querySelector('.md-hl')?.textContent ?? null,
          visible: clone.textContent ?? ''
        }
      })()`)
      ok(header !== null, '标题行还在')
      eq(header.mark, '代码块', '坏标题里的残片恢复成高亮')
      includes(header.visible, '卡片里、代码块、图片', '可见文字里只剩原字')
      ok(!header.visible.includes('m0'), `可见文字里没有 m0\n${header.visible}`)
      ok(!header.visible.includes('\uE000'), '可见文字里没有私有区方块')

      const body = await untilBody(ctx, '==代码块==')
      includes(body, '> [!TIP] 卡片里、==代码块==、图片！', '写回的源码是正常的高亮记号')
      ok(!body.includes('\uE000'), '写回的源码里没有私有区哨兵')
      ok(!body.includes('m0'), '写回的源码里没有占位编号')

      await ctx.setMode('preview')
      await ctx.cdp.waitFor(`document.querySelector('.notes-preview-body .md-callout-hd') !== null`, {
        message: '预览里出现提示块'
      })
      const preview = await ctx.cdp.json(`(() => {
        const hd = document.querySelector('.notes-preview-body .md-callout-hd')
        if (hd === null) return null
        return {
          mark: hd.querySelector('mark.md-hl')?.textContent ?? null,
          text: hd.textContent ?? ''
        }
      })()`)
      ok(preview !== null, '预览里出现标题行')
      eq(preview.mark, '代码块', '预览的标题也渲染成高亮')
      ok(!preview.text.includes('\uE000'), '预览里没有私有区方块')
    }
  },

  {
    id: 'live/quote-nested-style',
    area: 'live',
    title: '实时档:引用样式与阅读档一致,嵌套引用只留淡竖条、不再叠一层底色',
    tags: ['live', 'quote', 'parity'],
    fixture: NESTED_QUOTE_DOC,
    async run(ctx) {
      const styleOf = (outer) => `(() => {
        const outer = document.querySelector(${JSON.stringify(outer)})
        const inner = outer?.querySelector(':scope > .md-quote')
        const read = (el) => {
          if (!el) return null
          const cs = getComputedStyle(el)
          return {
            bg: cs.backgroundColor,
            border: cs.borderLeftColor,
            radius: cs.borderRadius,
            color: cs.color,
            font: cs.fontSize,
            padding: cs.padding,
            margin: cs.margin,
            /* Crepe 的 blockquote::before 还会画一条 4px 竖条,不能多出这一条 */
            before: getComputedStyle(el, '::before').content
          }
        }
        return { outer: read(outer), inner: read(inner) }
      })()`

      await ctx.setMode('preview')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-preview-body > .md-quote > .md-quote') !== null`,
        { message: '阅读档画出嵌套引用' }
      )
      const preview = await ctx.cdp.json(styleOf('.notes-preview-body > .md-quote'))

      await ctx.setMode('live')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-milk .ProseMirror blockquote.md-quote blockquote.md-quote') !== null`,
        { message: '实时档画出嵌套引用' }
      )
      const live = await ctx.cdp.json(styleOf('.notes-milk .ProseMirror > blockquote.md-quote'))

      ok(preview.outer !== null && live.outer !== null, '两边都量到外层引用')
      eq(live.outer, preview.outer, '外层引用的底色 / 竖条 / 字号与阅读档一致')
      ok(preview.inner !== null && live.inner !== null, '两边都量到嵌套引用')
      eq(live.inner, preview.inner, '嵌套引用的底色 / 竖条 / 字号与阅读档一致')
    }
  },

  {
    id: 'live/fence-edit',
    area: 'live',
    title: '实时档:代码块正文能改,围栏和语言标记不动',
    tags: ['live'],
    fixture: ['# 代码', '', '```ts', 'const a = 1', '```', '', '代码后的段落。'].join('\n'),
    async run(ctx) {
      await ctx.setMode('live')
      const point = await ctx.cdp.json(clickScript('.cm-line', 'const a = 1'))
      ok(point !== null, '量到代码行')
      await ctx.cdp.click(point.x, point.y)
      await ctx.cdp.waitFor(
        `document.activeElement?.closest('.cm-content') !== null`,
        { message: '代码块进入编辑' }
      )
      // 点在最后一个字的中间，光标落在它前面。移到行尾再写，注解才接在数字后面。
      await ctx.press('End')
      await ctx.typeText(' // 改')
      const body = await untilBody(ctx, 'const a = 1 // 改')
      includes(body, '```ts', '语言标记还在')
      includes(body, 'const a = 1 // 改', '代码正文写回围栏里面')
    }
  },

  {
    id: 'live/code-copy',
    area: 'live',
    // 绿底绿勾和旁边的灰角标、紫删除钮不协调。现在只把勾换成紫色,底色仍是灰,不写字。
    title: '实时档:代码块复制成功后图标换成紫色的勾,源码不动',
    tags: ['live', 'code'],
    fixture: ['# 复制反馈', '', '```text', 'echo copied', '```', '', '块外的一段。'].join('\n'),
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.milkdown-code-block .copy-button') !== null`, {
        message: '代码块复制按钮出现'
      })
      const point = await ctx.cdp.json(`(() => {
        const btn = document.querySelector('.milkdown-code-block .copy-button')
        if (btn === null) return null
        const r = btn.getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
      })()`)
      ok(point !== null, '复制按钮有位置')
      await ctx.cdp.click(point.x, point.y)
      await ctx.cdp.waitFor(
        `(() => {
          const btn = document.querySelector('.milkdown-code-block .copy-button')
          if (btn === null || btn.classList.contains('done') !== true) return false
          const shown = getComputedStyle(btn, '::after').content
          const probe = document.createElement('i')
          probe.style.color = 'var(--accent2)'
          probe.style.background = 'var(--code-bar)'
          btn.parentElement?.appendChild(probe)
          const want = getComputedStyle(probe)
          const style = getComputedStyle(btn)
          const purple = style.color === want.color && style.backgroundColor === want.backgroundColor && style.boxShadow === 'none'
          probe.remove()
          return shown.includes(String.fromCharCode(0xf00c)) && !shown.includes('已复制') && purple
        })()`,
        { message: '复制按钮换成紫色的勾,底色仍是灰' }
      )
      const body = await ctx.body()
      includes(body, '```text', '语言标记还在')
      includes(body, 'echo copied', '代码原文还在')
      includes(body, '块外的一段。', '块外的段落还在')
    }
  },

  {
    id: 'live/code-language',
    area: 'live',
    // Crepe 的语言列表固定 410px，主题色又没接上，底是透明的。
    // 为什么期望变了：此前短代码块会把菜单整块挪到代码块底边下面，导致菜单离右上角
    // 语言按钮隔出一大截空白、还会落在下一块代码上像从下一块弹出来。现在统一紧贴语言按钮
    // 正下方展开、右缘与按钮对齐（不挡旁边的复制按钮），下方可视区放不下才翻到按钮正上方；
    // 面板带实色底和更高层级（z-index:80），可直接压过代码框底边、选中框与悬停底色。
    title: '实时档:代码块语言菜单紧贴语言按钮展开，压过选中框与悬停底色，搜 text 可选纯文本，选中后写回围栏',
    tags: ['live', 'code', 'regression'],
    fixture: [
      '# 语言',
      '',
      '```markdown',
      '第一行',
      '第二行',
      '第三行',
      '第四行',
      '```',
      '',
      '块外的一段。'
    ].join('\n'),
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.milkdown-code-block .language-button') !== null`, {
        message: '代码块语言按钮出现'
      })
      const open = async (index = 0) => {
        const point = await ctx.cdp.json(`(() => {
          const btn = document.querySelectorAll('.milkdown-code-block .language-button')[${index}]
          if (btn === undefined) return null
          const r = btn.getBoundingClientRect()
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
        })()`)
        ok(point !== null, '语言按钮有位置')
        // 上一块的选中框可能还在。先把指针移到按钮上，删除角标才不会挡住这一下。
        await ctx.cdp.mouse('mouseMoved', point.x, point.y, { buttons: 0 })
        await ctx.cdp.click(point.x, point.y)
        await ctx.cdp.waitFor(`document.querySelector('.milkdown-code-block .language-list') !== null`, {
          message: '语言菜单打开'
        })
        // 菜单先按 Crepe 的位置展开，下一帧再由 fitLanguageMenu 贴齐语言按钮并收高度。
        await ctx.cdp.waitFor(`(() => {
          const panel = document.querySelector('.milkdown-code-block .list-wrapper')
          const list = document.querySelector('.milkdown-code-block .language-list')
          if (panel === null || list === null) return false
          const box = panel.getBoundingClientRect()
          return box.height > 40 && list.clientHeight > 0 && list.style.maxHeight !== ''
        })()`, { message: '语言菜单按可用高度收好' })
      }
      const menuBox = () =>
        ctx.cdp.json(`(() => {
          const panel = document.querySelector('.milkdown-code-block .list-wrapper')
          const blockEl = panel?.closest('.milkdown-code-block') ?? document.querySelector('.milkdown-code-block')
          const block = blockEl?.querySelector('.cm-editor') ?? null
          const button = blockEl?.querySelector('.language-button') ?? null
          const copyBtn = blockEl?.querySelector('.copy-button') ?? null
          const list = blockEl?.querySelector('.language-list') ?? null
          const ring = document.querySelector('.live-module-ring')
          const tools = blockEl?.querySelector('.tools') ?? null
          const scroller = panel?.closest('.notes-preview') ?? null
          if (block === null || button === null || panel === null || list === null || tools === null) return null
          const blockBox = block.getBoundingClientRect()
          const buttonBox = button.getBoundingClientRect()
          const copyBox = copyBtn === null ? null : copyBtn.getBoundingClientRect()
          const panelBox = panel.getBoundingClientRect()
          const scrollerBox = scroller === null ? null : scroller.getBoundingClientRect()
          const ringBox = ring === null || ring.hidden ? null : ring.getBoundingClientRect()
          const ringShown = ringBox !== null && ringBox.width > 0 && ringBox.height > 0
          const ringCrosses = ringShown &&
            ringBox.left < panelBox.right - 1 && ringBox.right > panelBox.left + 1 &&
            ringBox.top < panelBox.bottom - 1 && ringBox.bottom > panelBox.top + 1 &&
            Number(getComputedStyle(tools).zIndex) <= Number(getComputedStyle(ring.parentElement).zIndex)
          const bg = getComputedStyle(panel).backgroundColor
          const alpha = (() => {
            const m = bg.match(/rgba?\\(([^)]+)\\)/)
            if (m === null) return 0
            const parts = m[1].split(',').map((part) => Number(part.trim()))
            return parts.length < 4 ? 1 : parts[3]
          })()
          return {
            alpha,
            panelTop: Math.round(panelBox.top),
            panelBottom: Math.round(panelBox.bottom),
            panelLeft: Math.round(panelBox.left),
            panelRight: Math.round(panelBox.right),
            buttonTop: Math.round(buttonBox.top),
            buttonBottom: Math.round(buttonBox.bottom),
            buttonLeft: Math.round(buttonBox.left),
            buttonRight: Math.round(buttonBox.right),
            copyLeft: copyBox === null ? null : Math.round(copyBox.left),
            blockTop: Math.round(blockBox.top),
            blockBottom: Math.round(blockBox.bottom),
            viewTop: Math.round(Math.max(0, scrollerBox?.top ?? 0)),
            viewBottom: Math.round(Math.min(window.innerHeight, scrollerBox?.bottom ?? window.innerHeight)),
            viewLeft: Math.round(Math.max(0, scrollerBox?.left ?? 0)),
            viewRight: Math.round(Math.min(window.innerWidth, scrollerBox?.right ?? window.innerWidth)),
            listScroll: list.scrollHeight > list.clientHeight + 1,
            ringShown,
            ringCrosses,
            toolsZ: Number(getComputedStyle(tools).zIndex)
          }
        })()`)

      const waitAnchored = async (side = 'below') => {
        await ctx.cdp.waitFor(`(() => {
          const panel = document.querySelector('.milkdown-code-block .list-wrapper')
          const btn = panel?.closest('.milkdown-code-block')?.querySelector('.language-button')
          if (panel === null || btn === null || btn === undefined) return false
          const p = panel.getBoundingClientRect()
          const b = btn.getBoundingClientRect()
          const rightOk = Math.abs(p.right - b.right) <= 2
          const vertOk = ${side === 'below'}
            ? Math.abs(p.top - (b.bottom + 4)) <= 2
            : Math.abs(p.bottom - (b.top - 4)) <= 2
          return rightOk && vertOk
        })()`, { message: side === 'below' ? '语言菜单紧贴语言按钮正下方且右缘对齐' : '语言菜单翻到语言按钮正上方且右缘对齐' })
      }

      const assertAnchored = (box, label, side = 'below') => {
        ok(box !== null, `量到${label}的语言菜单`)
        ok(box.alpha >= 0.95, `${label}的菜单有实底，实际透明度 ${box.alpha}`)
        if (side === 'below') {
          ok(
            Math.abs(box.panelTop - (box.buttonBottom + 4)) <= 2,
            `${label}的菜单顶(${box.panelTop})紧贴语言按钮底(${box.buttonBottom})下方 4px`
          )
        } else {
          ok(
            Math.abs(box.panelBottom - (box.buttonTop - 4)) <= 2,
            `${label}的菜单底(${box.panelBottom})紧贴语言按钮顶(${box.buttonTop})上方 4px`
          )
        }
        ok(
          Math.abs(box.panelRight - box.buttonRight) <= 2,
          `${label}的菜单右缘(${box.panelRight})与语言按钮右缘(${box.buttonRight})对齐`
        )
        if (box.copyLeft !== null) {
          ok(
            box.panelRight <= box.copyLeft + 1,
            `${label}的菜单右缘(${box.panelRight})不遮挡复制按钮(${box.copyLeft})`
          )
        }
        ok(
          box.panelTop >= box.viewTop - 1 &&
            box.panelBottom <= box.viewBottom + 1 &&
            box.panelLeft >= box.viewLeft - 1 &&
            box.panelRight <= box.viewRight + 1,
          `${label}的菜单(${box.panelLeft}-${box.panelRight}, ${box.panelTop}-${box.panelBottom})留在可视预览区内(${box.viewLeft}-${box.viewRight}, ${box.viewTop}-${box.viewBottom})`
        )
      }

      // 选中框只在指针停在代码块上时出现。点开菜单后把指针移回块里，再看框会不会穿进菜单。
      const showRing = async () => {
        const spot = await ctx.cdp.json(`(() => {
          const block = document.querySelector('.milkdown-code-block .cm-editor')
          if (block === null) return null
          const r = block.getBoundingClientRect()
          return { x: r.left + 28, y: r.top + Math.min(28, r.height / 2) }
        })()`)
        ok(spot !== null, '代码块有位置，可以把指针移回去')
        await ctx.cdp.mouse('mouseMoved', spot.x, spot.y, { buttons: 0 })
        await ctx.cdp.waitFor(`(() => {
          const ring = document.querySelector('.live-module-ring')
          return ring !== null && !ring.hidden && ring.getBoundingClientRect().width > 0
        })()`, { message: '指针回到代码块后选中框出现' })
      }
      const closeMenu = async () => {
        const openNow = await ctx.cdp.eval(`document.querySelector('.milkdown-code-block .language-list') !== null`)
        if (openNow !== true) return
        const point = await ctx.cdp.json(`(() => {
          const panel = document.querySelector('.milkdown-code-block .list-wrapper')
          const btn = panel?.closest('.milkdown-code-block')?.querySelector('.language-button')
            ?? document.querySelector('.milkdown-code-block .language-button')
          if (btn === null) return null
          const r = btn.getBoundingClientRect()
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
        })()`)
        ok(point !== null, '收起菜单时语言按钮还在')
        await ctx.cdp.click(point.x, point.y)
        await ctx.cdp.waitFor(`document.querySelector('.milkdown-code-block .language-list') === null`, {
          message: '再点一次语言按钮后菜单收起'
        })
      }

      await open()
      await waitAnchored('below')
      await showRing()
      const four = await menuBox()
      assertAnchored(four, '四行代码块', 'below')
      ok(four.listScroll, '语言很多时列表在菜单里滚动')
      ok(four.ringShown, '打开语言菜单时代码块处于选中，选中框在')
      ok(four.toolsZ > 50, `语言菜单所在的工具条高于选中框与表格手柄，实际层级 ${four.toolsZ}`)
      ok(four.ringCrosses !== true, `选中框没有从语言菜单上穿过去，工具条层级 ${four.toolsZ}`)

      const search = await ctx.cdp.json(`(() => {
        const input = document.querySelector('.milkdown-code-block .search-input')
        if (input === null) return null
        const r = input.getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
      })()`)
      ok(search !== null, '搜索框有位置')
      await ctx.cdp.click(search.x, search.y)
      await ctx.typeText('sql')
      await ctx.cdp.waitFor(
        `[...document.querySelectorAll('.milkdown-code-block .language-list-item')].some((item) => (item.textContent ?? '').trim() === 'sql')`,
        { message: '搜索后出现 sql' }
      )
      const sql = await ctx.cdp.json(`(() => {
        const item = [...document.querySelectorAll('.milkdown-code-block .language-list-item')]
          .find((node) => (node.textContent ?? '').trim() === 'sql')
        if (!item) return null
        const r = item.getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
      })()`)
      ok(sql !== null, 'sql 这一项有位置')
      await ctx.cdp.click(sql.x, sql.y)
      await ctx.cdp.waitFor(`document.querySelector('.milkdown-code-block .language-list') === null`, {
        message: '选中后菜单收起'
      })
      const body = await untilBody(ctx, '```sql')
      includes(body, '```sql', '选中的语言写回围栏')
      includes(body, '第一行', '代码正文还在')
      includes(body, '块外的一段。', '块外的段落还在')

      // 一行代码的短块：菜单同样紧贴语言按钮正下方浮起，不跳到远处；搜索 text 可选回纯文本。
      await closeMenu()
      await ctx.replaceBody(['```js', 'const a = 1', '```', '', '短块后面。'].join('\n'))
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.milkdown-code-block .language-button') !== null`, {
        message: '短代码块的语言按钮出现'
      })
      await open()
      await waitAnchored('below')
      await showRing()
      const short = await menuBox()
      assertAnchored(short, '短代码块', 'below')
      ok(short.ringCrosses !== true, `短块的选中框没有从语言菜单上穿过去，工具条层级 ${short.toolsZ}`)
      const shortList = await ctx.cdp.eval(
        `document.querySelector('.milkdown-code-block .language-list')?.getBoundingClientRect().height ?? 0`
      )
      ok(shortList >= 72, `短块上的列表仍能看见几项，实际高度 ${shortList}`)

      const shortSearch = await ctx.cdp.json(`(() => {
        const input = document.querySelector('.milkdown-code-block .search-input')
        if (input === null) return null
        const r = input.getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
      })()`)
      ok(shortSearch !== null, '短块菜单的搜索框有位置')
      await ctx.cdp.click(shortSearch.x, shortSearch.y)
      await ctx.typeText('text')
      await ctx.cdp.waitFor(`(() => {
        const items = [...document.querySelectorAll('.milkdown-code-block .language-list-item')]
        return items.length > 0 && items.every((item) => (item.textContent ?? '').trim() !== '')
      })()`, { message: '搜索 text 后列表收成结果' })
      await waitAnchored('below')
      const searched = await menuBox()
      assertAnchored(searched, '搜索后缩矮的短块', 'below')
      const textHit = await ctx.cdp.json(`(() => {
        const items = [...document.querySelectorAll('.milkdown-code-block .language-list-item')]
          .map((item) => (item.textContent ?? '').trim())
        const row = document.querySelector('.milkdown-code-block .language-list-item')
        const panel = document.querySelector('.milkdown-code-block .list-wrapper')
        const input = document.querySelector('.milkdown-code-block .search-input')
        if (row === null || panel === null || input === null) return null
        const rowBox = row.getBoundingClientRect()
        const panelBox = panel.getBoundingClientRect()
        const inputStyle = getComputedStyle(input)
        const rowStyle = getComputedStyle(row)
        return {
          items,
          panelWidth: Math.round(panelBox.width),
          rowAlign: rowStyle.textAlign,
          rowJustify: rowStyle.justifyContent,
          inputAlign: inputStyle.textAlign,
          rowLeft: Math.round(rowBox.left - panelBox.left)
        }
      })()`)
      ok(textHit !== null, '量到搜索 text 后的菜单')
      ok(textHit.items.includes('text'), `搜索 text 能找到纯文本，实际结果 ${textHit.items.join(', ')}`)
      ok(textHit.panelWidth <= 176, `语言菜单收窄到搜索框够用的宽度，实际 ${textHit.panelWidth}`)
      const placeholderFits = await ctx.cdp.eval(`(() => {
        const input = document.querySelector('.milkdown-code-block .search-input')
        if (!(input instanceof HTMLInputElement)) return false
        const style = getComputedStyle(input)
        const canvas = document.createElement('canvas')
        const ctx2d = canvas.getContext('2d')
        if (ctx2d === null) return false
        ctx2d.font = style.font
        return ctx2d.measureText(input.placeholder).width <= input.clientWidth + 1
      })()`)
      ok(placeholderFits === true, '收窄后的搜索框仍放得下占位文字')
      ok(
        textHit.inputAlign === 'left' || textHit.inputAlign === 'start',
        `搜索文字居左，实际 ${textHit.inputAlign}`
      )
      ok(
        (textHit.rowAlign === 'left' || textHit.rowAlign === 'start') &&
          (textHit.rowJustify === 'normal' || textHit.rowJustify === 'flex-start' || textHit.rowJustify === 'start'),
        `语言名和搜索文字同一侧居左，实际对齐 ${textHit.rowAlign} / ${textHit.rowJustify}`
      )
      ok(textHit.rowLeft <= 16, `语言名靠菜单左侧，左边距 ${textHit.rowLeft}`)
      const textItem = await ctx.cdp.json(`(() => {
        const item = [...document.querySelectorAll('.milkdown-code-block .language-list-item')]
          .find((node) => (node.textContent ?? '').trim() === 'text')
        if (!item) return null
        const r = item.getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
      })()`)
      ok(textItem !== null, 'text 这一项有位置')
      await ctx.cdp.click(textItem.x, textItem.y)
      await ctx.cdp.waitFor(`document.querySelector('.milkdown-code-block .language-list') === null`, {
        message: '选中 text 后菜单收起'
      })
      const plain = await untilBody(ctx, '```text')
      includes(plain, '```text', '选中纯文本写回围栏')
      includes(plain, 'const a = 1', '改成纯文本后代码还在')

      // 按钮靠近预览底缘放不下时，整块翻到语言按钮正上方，搜索缩矮后底缘仍紧贴按钮上方。
      await closeMenu()
      await ctx.replaceBody([
        ...Array.from({ length: 24 }, (_, idx) => `第 ${idx + 1} 段占位正文。`),
        '```js',
        'const bottom = true',
        '```'
      ].join('\n\n'))
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.milkdown-code-block .language-button') !== null`, {
        message: '底部代码块出现'
      })
      await ctx.cdp.eval(`(() => {
        const scroller = document.querySelector('.notes-preview')
        const btn = document.querySelector('.milkdown-code-block .language-button')
        if (scroller === null || btn === null) return
        const s = scroller.getBoundingClientRect()
        const b = btn.getBoundingClientRect()
        // 把语言按钮滚到离预览底缘约 48px，下方放不下菜单，必须翻到按钮正上方
        scroller.scrollTop += b.bottom - (s.bottom - 48)
      })()`)
      await open()
      await waitAnchored('above')
      const flipped = await menuBox()
      assertAnchored(flipped, '靠近底缘的代码块', 'above')
      ok(flipped.listScroll, '翻到上方时列表仍在菜单里滚动')
      const flipSearch = await ctx.cdp.json(`(() => {
        const input = document.querySelector('.milkdown-code-block .search-input')
        if (input === null) return null
        const r = input.getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
      })()`)
      await ctx.cdp.click(flipSearch.x, flipSearch.y)
      await ctx.typeText('text')
      await ctx.cdp.waitFor(
        `document.querySelectorAll('.milkdown-code-block .language-list-item').length <= 3`,
        { message: '上方菜单搜索后收成少量项' }
      )
      await waitAnchored('above')
      const flippedShort = await menuBox()
      assertAnchored(flippedShort, '上方菜单搜索缩矮后', 'above')
      await closeMenu()

      // 回归：代码块的语言菜单跨过悬停区块底色（.md-block-wash）下沿，同时下方紧接第二块代码时，
      // 菜单紧贴第一块的语言按钮正下方展开，压在底色里的上半截和底色外的下半截必须保持同一种实色底，
      // 且指针在菜单内移动不扰动底层悬停底色。
      await ctx.replaceBody([
        '## 悬停底色回归',
        '',
        '```text',
        '第一行',
        '第二行',
        '第三行',
        '第四行',
        '```',
        '',
        '```text',
        '第二块代码',
        '```'
      ].join('\n'))
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelectorAll('.milkdown-code-block .language-button').length === 2`, {
        message: '连续两块代码块出现'
      })
      await open(0)
      await waitAnchored('below')

      const headingPt = await ctx.cdp.json(clickScript('h2', '悬停底色回归'))
      ok(headingPt !== null, '量到标题坐标')
      await ctx.cdp.mouse('mouseMoved', headingPt.x, headingPt.y)
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-live-wash .md-block-wash') !== null`,
        { message: '悬停标题后整节铺上底色' }
      )

      const hadLight = await ctx.cdp.eval(`document.body.classList.contains('light-theme')`)
      try {
        for (const theme of ['dark', 'light']) {
          await ctx.cdp.eval(`document.body.classList.toggle('light-theme', ${theme === 'light'})`)
          await sleep(60)
          const pts = await ctx.cdp.json(`(() => {
            const wash = document.querySelector('.notes-live-wash .md-block-wash')
            const list = document.querySelector('.milkdown-code-block .language-list')
            const panel = document.querySelector('.milkdown-code-block .list-wrapper')
            if (wash === null || list === null || panel === null) return null
            const w = wash.getBoundingClientRect()
            const l = list.getBoundingClientRect()
            const p = panel.getBoundingClientRect()
            const menuX = p.right - 16
            const pageX = Math.max(w.left + 16, p.left - 80)
            return {
              washBottom: w.bottom,
              listTop: l.top,
              listBottom: l.bottom,
              menuOverWash: { x: menuX, y: Math.min(w.bottom - 8, l.top + 14) },
              menuBelowWash: { x: menuX, y: Math.min(l.bottom - 10, w.bottom + 24) },
              pageInWash: { x: pageX, y: w.bottom - 8 },
              pageBelowWash: { x: pageX, y: w.bottom + 24 }
            }
          })()`)
          ok(pts !== null, `${theme} 主题下量到菜单和底色区域`)
          ok(
            pts.menuOverWash.y > pts.listTop &&
              pts.menuOverWash.y < pts.washBottom - 2 &&
              pts.menuBelowWash.y > pts.washBottom + 6 &&
              pts.menuBelowWash.y < pts.listBottom,
            `${theme} 主题下语言菜单确实跨过悬停底色下沿（list ${pts.listTop.toFixed(0)}-${pts.listBottom.toFixed(0)}，wash 底 ${pts.washBottom.toFixed(0)}）`
          )
          const px = await ctx.cdp.samplePixels({
            menuOver: pts.menuOverWash,
            menuBelow: pts.menuBelowWash,
            pageIn: pts.pageInWash,
            pageBelow: pts.pageBelowWash
          })
          ok(
            rgbDiff(px.pageIn, px.pageBelow) >= 4,
            `${theme} 主题下悬停底色在正文背景上仍然可见（底色内 ${px.pageIn.join(',')}，底色外 ${px.pageBelow.join(',')}）`
          )
          ok(
            rgbDiff(px.menuOver, px.menuBelow) <= 2,
            `${theme} 主题下语言菜单不受悬停底色影响（压在底色上 ${px.menuOver.join(',')}，底色外 ${px.menuBelow.join(',')}）`
          )
        }

        // 指针在打开的语言菜单里移动时，不能把下面的悬停底色 / 块手柄带走。
        const washBefore = await ctx.cdp.eval(`document.querySelectorAll('.notes-live-wash .md-block-wash').length`)
        const menuItemPt = await ctx.cdp.json(`(() => {
          const item = document.querySelector('.milkdown-code-block .language-list-item')
          if (item === null) return null
          const r = item.getBoundingClientRect()
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
        })()`)
        ok(menuItemPt !== null, '量到语言菜单里的列表项')
        await ctx.cdp.mouse('mouseMoved', menuItemPt.x, menuItemPt.y)
        await sleep(80)
        eq(
          await ctx.cdp.eval(`document.querySelectorAll('.notes-live-wash .md-block-wash').length`),
          washBefore,
          '指针滑进语言菜单时不扰动底层悬停底色'
        )
      } finally {
        await ctx.cdp.eval(`document.body.classList.toggle('light-theme', ${hadLight === true})`)
      }
      await closeMenu()
    }
  },

  {
    id: 'live/toolbar',
    area: 'live',
    title: '实时档:斜体只包住选区，标题和列表作用在当前这一块',
    tags: ['live'],
    fixture: ['第一段。', '', '第二段。'].join('\n'),
    async run(ctx) {
      await ctx.setMode('live')
      const point = await ctx.cdp.json(clickScript('p', '第一段。'))
      ok(point !== null, '量到第一段')
      await ctx.cdp.click(point.x, point.y)
      await ctx.cdp.eval(`(() => {
        const p = [...document.querySelectorAll('.notes-milk .ProseMirror p')].find((node) => (node.textContent ?? '').includes('第一段'))
        const node = p?.firstChild
        if (!node) return
        const range = document.createRange()
        range.setStart(node, 0)
        range.setEnd(node, 2)
        const sel = document.getSelection()
        sel.removeAllRanges()
        sel.addRange(range)
      })()`)
      // 选区先交给浏览器，ProseMirror 要等下一次 selectionchange 才把它同步进编辑器状态。
      // 立刻点按钮会在旧的光标位置上执行（出现字面的 `**`）。
      await ctx.cdp.waitFor(`document.getSelection()?.toString() === '第一'`, {
        message: '选区就位'
      })
      await new Promise((resolve) => setTimeout(resolve, 150))
      await ctx.cdp.eval(`(() => {
        const btn = [...document.querySelectorAll('.notes-toolbar button')].find((el) => (el.getAttribute('aria-label') ?? '') === '斜体')
        btn?.click()
      })()`)
      includes(await untilBody(ctx, '*第一*'), '*第一*段。', '斜体只包住选中的两个字')
      includes(await ctx.body(), '第二段。', '下一段还在')
    }
  },

  {
    id: 'live/toolbar-every-button',
    area: 'live',
    title: '实时档底栏逐颗点一遍:加粗 / 斜体 / 行内代码 / 高亮 / 链接 / 上下标 / 缩进 / 代码块 / 分隔线 / 三种对齐 / 五种提示块 / 嵌入与图表入口都作用到正文',
    tags: ['live', 'toolbar', 'format', 'block', 'callout'],
    fixture: '# 逐颗实时\n\n普通文字。\n\n- 列表一项\n',
    async run(ctx) {
      const DOC = '# 逐颗实时\n\n普通文字。\n\n- 列表一项\n'
      const setup = async () => {
        await ctx.reset(DOC)
        await ctx.setMode('live')
        await ctx.cdp.waitFor(`document.querySelector('.notes-milk .ProseMirror') !== null`, {
          message: '实时档挂上'
        })
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
      const hit = async (label) => {
        const found = await ctx.cdp.eval(`(() => {
          const btn = [...document.querySelectorAll('.notes-toolbar button')]
            .find((el) => (el.getAttribute('aria-label') ?? '').startsWith(${JSON.stringify(label)}))
          if (!btn) return false
          btn.click()
          return true
        })()`)
        ok(found === true, `底栏有「${label}」`)
        await new Promise((resolve) => setTimeout(resolve, 250))
      }

      // 行内记号：加粗 / 斜体 / 行内代码 / 高亮 / 链接 / 下标 / 上标。
      for (const [label, needle, dom] of [
        ['加粗', '**普通**文字。', 'strong'],
        ['斜体', '*普通*文字。', 'em'],
        ['行内代码', '`普通`文字。', 'code'],
        ['高亮', '==普通==文字。', '.md-hl'],
        ['链接', '[普通](https://)文字。', 'a[href="https://"]'],
        ['下标', '~普通~文字。', '.md-sub'],
        ['上标', '^普通^文字。', '.md-sup']
      ]) {
        await setup()
        await selectWords(ctx, '普通文字。')
        await hit(label)
        includes(await untilBody(ctx, needle), needle, `${label}写回源码`)
        await ctx.cdp.waitFor(`document.querySelector('.notes-milk .ProseMirror ${dom}') !== null`, {
          timeout: 5_000,
          message: `实时档画成 ${dom}`
        })
      }

      // 缩进：列表项增加一级，再减回去。
      await setup()
      const item = await ctx.cdp.json(clickScript('li', '列表一项'))
      ok(item !== null, '量到列表项')
      await ctx.cdp.click(item.x, item.y)
      await ctx.press('End')
      await hit('增加缩进')
      const indented = await untilBodyWhere(ctx, (body) => /^\s+[-*+] 列表一项/m.test(body))
      ok(/^\s+[-*+] 列表一项/m.test(indented), `列表项增加一级缩进 ${JSON.stringify(indented)}`)
      await hit('减少缩进')
      const outdented = await untilBodyWhere(ctx, (body) => /^[-*+] 列表一项/m.test(body))
      ok(/^[-*+] 列表一项/m.test(outdented), `再减少缩进回到顶层 ${JSON.stringify(outdented)}`)

      // 代码块。
      await setup()
      const para = await ctx.cdp.json(clickScript('p', '普通文字。'))
      ok(para !== null, '量到普通段')
      await ctx.cdp.click(para.x, para.y)
      await ctx.press('End')
      await hit('代码块')
      includes(await untilBody(ctx, '```'), '```', '代码块围栏写进源码')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .ProseMirror .milkdown-code-block') !== null`, {
        timeout: 5_000,
        message: '实时档画出代码块'
      })

      // 分隔线。
      await setup()
      const para2 = await ctx.cdp.json(clickScript('p', '普通文字。'))
      await ctx.cdp.click(para2.x, para2.y)
      await ctx.press('End')
      await hit('分隔线')
      const ruled = await untilBodyWhere(ctx, (body) => /(^|\n)(---|\*\*\*)(\n|$)/.test(body))
      ok(/(^|\n)(---|\*\*\*)(\n|$)/.test(ruled), '分隔线写进源码')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .ProseMirror hr') !== null`, {
        timeout: 5_000,
        message: '实时档画出分隔线'
      })

      // 三种对齐：每个方向各从普通段落开始点一次。
      for (const [label, expect] of [
        ['居中对齐', '<div align="center">'],
        ['右对齐', '<div align="right">']
      ]) {
        await setup()
        const p = await ctx.cdp.json(clickScript('p', '普通文字。'))
        ok(p !== null, `量到普通段（${label}）`)
        await ctx.cdp.click(p.x, p.y)
        await ctx.press('End')
        await hit(label)
        includes(await untilBody(ctx, expect), expect, `${label}写回 div`)
        await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-live-html .md-align') !== null`, {
          timeout: 5_000,
          message: `实时档画出${label}块`
        })
      }
      // 左对齐就是去掉包裹：普通段落本来就左对齐，点完正文不变。
      await setup()
      const paraLeft = await ctx.cdp.json(clickScript('p', '普通文字。'))
      ok(paraLeft !== null, '量到普通段（左对齐）')
      await ctx.cdp.click(paraLeft.x, paraLeft.y)
      await ctx.press('End')
      await hit('左对齐')
      const untouched = await ctx.body()
      ok(!untouched.includes('<div align='), '左对齐不套包裹，普通段落保持不变')

      // 五种提示块。
      for (const [index, callout] of [
        [1, 'NOTE'],
        [2, 'TIP'],
        [3, 'IMPORTANT'],
        [4, 'WARNING'],
        [5, 'CAUTION']
      ]) {
        await setup()
        const p = await ctx.cdp.json(clickScript('p', '普通文字。'))
        await ctx.cdp.click(p.x, p.y)
        await ctx.press('End')
        await ctx.toolbarGroup(3)
        await ctx.cdp.waitFor(`document.querySelector('.notes-quote-picker') !== null`, {
          message: '引用选择器打开'
        })
        await ctx.cdp.eval(`document.querySelectorAll('.notes-quote-picker button')[${index}]?.click()`)
        includes(await untilBody(ctx, `> [!${callout}]`), `> [!${callout}]`, `${callout} 写进源码`)
        await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-callout-${callout.toLowerCase()}') !== null`, {
          timeout: 5_000,
          message: `实时档画出 ${callout} 卡片`
        })
      }

      // 嵌入网页 / 图表：按钮打开对话框，不直接改正文。
      await setup()
      await hit('嵌入网页')
      await ctx.cdp.waitFor(`document.querySelector('#embedDialog.open') !== null`, {
        message: '嵌入对话框打开'
      })
      eq(await ctx.body(), DOC, '打开嵌入对话框不改正文')
      await ctx.cdp.eval(`document.querySelector('#embedDialog .modal-close')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('#embedDialog.open') === null`, {
        message: '嵌入对话框关闭'
      })
      await hit('插入图表')
      await ctx.cdp.waitFor(`document.querySelector('#diagramDialog.open') !== null`, {
        message: '图表对话框打开'
      })
      eq(await ctx.body(), DOC, '打开图表对话框不改正文')
      await ctx.cdp.eval(`document.querySelector('#diagramDialog .modal-close')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('#diagramDialog.open') === null`, {
        message: '图表对话框关闭'
      })
    }
  },

  {
    id: 'live/image-insert',
    area: 'live',
    title: '实时档:图片按钮开浮层,贴链接 / 粘贴图片都写入 assets/',
    tags: ['live', 'media', 'image'],
    fixture: ['# 图片入口', '', '正文。'].join('\n') + '\n',
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .ProseMirror') !== null`, {
        message: '实时档挂上'
      })
      // 光标放进正文段尾。
      const point = await ctx.cdp.json(clickScript('p', '正文。'))
      ok(point !== null, '量到正文段落')
      await ctx.cdp.click(point.x, point.y)
      await ctx.press('End')

      // 打开图片浮层:这一步不能往正文里写任何东西(以前会直接插 `![](assets/)`)。
      await ctx.cdp.eval(`(() => {
        const btn = [...document.querySelectorAll('.notes-toolbar button')]
          .find((el) => (el.getAttribute('aria-label') ?? '') === '图片')
        btn?.click()
      })()`)
      await ctx.cdp.waitFor(`document.querySelector('.notes-image-picker') !== null`, {
        message: '图片浮层打开'
      })
      ok(!(await ctx.body()).includes('assets/'), '打开浮层不插空图片地址')

      // 方式一:贴一个图片链接,回车插入。
      await ctx.cdp.eval(`document.querySelector('.notes-image-picker input[type="url"]')?.focus()`)
      await ctx.typeText('https://example.com/pic.png')
      await ctx.press('Enter')
      let body = await untilBody(ctx, 'https://example.com/pic.png')
      includes(body, '![](https://example.com/pic.png)', '链接写成图片')
      ok((await ctx.cdp.eval(`document.querySelector('.notes-image-picker') === null`)) === true, '插入后浮层收起')
      // 图片单独成段：预览把它包成媒体盒子，悬停有缩放角柄（改宽高用）。
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-milk .md-live-media .md-resize-handle') !== null`,
        { timeout: 15_000, message: '插入的图片带缩放角柄' }
      )

      // 方式二:在编辑器里直接粘贴一张图片(模拟剪贴板里的 image/png)。
      await ctx.cdp.eval(`(async () => {
        const root = document.querySelector('.notes-milk .ProseMirror')
        if (root === null) return false
        const bytes = Uint8Array.from(
          atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='),
          (c) => c.charCodeAt(0)
        )
        const file = new File([bytes], 'paste-check.png', { type: 'image/png' })
        const dt = new DataTransfer()
        dt.items.add(file)
        const event = new Event('paste', { bubbles: true, cancelable: true })
        Object.defineProperty(event, 'clipboardData', { value: dt })
        root.dispatchEvent(event)
        return true
      })()`)
      body = await untilBody(ctx, '](assets/Pasted%20image')
      const saved = readdirSync(join(ctx.profileDir, 'notes', 'assets')).filter((name) =>
        name.startsWith('Pasted image')
      )
      ok(saved.length > 0, `粘贴的图片落盘在笔记库 assets/,实际:\n${saved.join('\n')}`)

      // 关掉浮层后继续输入：图片单独成段，光标在图片下面那一段，
      // 字接在新段落里而不是和图片挤回同一段（那样角柄就没了）。
      await ctx.typeText('尾巴')
      body = await untilBody(ctx, '尾巴')
      ok(
        /Pasted%20image[^)\n]*\)(\n\s*)+尾巴/.test(body),
        `图片下方续写,光标没有跳走,实际正文:\n${body}`
      )

      // 方式三:浮层里直接 ⌘V 贴图片 —— 焦点在链接输入框,事件冒泡到面板。
      const pasteBytes = `Uint8Array.from(
        atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='),
        (c) => c.charCodeAt(0)
      )`
      await ctx.cdp.eval(`(() => {
        const btn = [...document.querySelectorAll('.notes-toolbar button')]
          .find((el) => (el.getAttribute('aria-label') ?? '') === '图片')
        btn?.click()
      })()`)
      await ctx.cdp.waitFor(`document.querySelector('.notes-image-picker') !== null`, {
        message: '再次打开图片浮层'
      })
      await ctx.cdp.eval(`(async () => {
        const input = document.querySelector('.notes-image-picker input[type="url"]')
        if (input === null) return false
        input.focus()
        const bytes = ${pasteBytes}
        const file = new File([bytes], 'from-panel.png', { type: 'image/png' })
        const dt = new DataTransfer()
        dt.items.add(file)
        const event = new Event('paste', { bubbles: true, cancelable: true })
        Object.defineProperty(event, 'clipboardData', { value: dt })
        input.dispatchEvent(event)
        return true
      })()`)
      body = await untilBodyWhere(ctx, (source) => (source.match(/Pasted%20image/g) ?? []).length > 1)
      ok(
        (body.match(/Pasted%20image/g) ?? []).length > 1,
        `浮层里的粘贴也存进 assets/,实际正文:\n${body}`
      )
      await ctx.cdp.waitFor(`document.querySelector('.notes-image-picker') === null`, {
        message: '贴图后浮层收起'
      })

      await ctx.waitSaved()
      const persisted = await ctx.savedBody()
      includes(persisted, '](assets/Pasted%20image', '图片引用保存进笔记文件')
      includes(persisted, '尾巴', '续写的文字也保存了')
    }
  },

  {
    id: 'live/table-edit',
    area: 'live',
    title: '实时档:表格双击格子能改,写回仍是 GFM 表格',
    tags: ['live'],
    fixture: TABLE_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      // 普通 GFM 表也交给预览排(带不带样式注释都是同一棵树),所以是双击进格子
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-live-table td') !== null`, {
        message: '表格按预览画出来'
      })
      await ctx.doubleClick('.notes-milk .md-live-table td')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-live-table textarea.md-cell-input') !== null`, {
        message: '格子进入编辑'
      })
      await ctx.cdp.waitFor(`document.activeElement?.classList.contains('md-cell-input') === true`, {
        message: '格子编辑器拿到焦点'
      })
      await ctx.typeText('改')
      // ⌘↵ 提交(回车在格子里是换行)
      await ctx.press('Enter', 4)
      const body = await untilBody(ctx, '甲改')
      ok(/\|\s*列一\s*\|\s*列二\s*\|/.test(body), '表头还在')
      // Milkdown 会按自己的写法重排分隔行与单元格留白（`--` / 对齐空格），
      // 断言只看格子的内容与表格形状，不锁字面间距。
      // 点中的是最后一个字：光标可能落在它前面（替换）或后面（追加），两种都算改到了。
      ok(/^\|\s*(甲?改)\s*\|\s*乙\s*\|$/m.test(body), `改过的格子写回表格，实际正文:\n${body}`)
      includes(body, '表格下面的段落。', '表格后面的段落还在')
    }
  },

  {
    id: 'live/table-cell-newline',
    area: 'live',
    title: '实时档:格子输入框里回车换行、退格能删,换行提交后写回 <br>',
    tags: ['live', 'table', 'cell', 'keyboard', 'regression'],
    fixture: TABLE_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-live-table tbody td') !== null`, {
        message: '表格按预览画出来'
      })
      await ctx.doubleClick('.notes-milk .md-live-table tbody td')
      await ctx.cdp.waitFor(`document.activeElement?.classList.contains('md-cell-input') === true`, {
        message: '格子编辑器拿到焦点'
      })
      // 单行短格子：光标按落点放，本用例验回车 / 退格，先把光标钉到末尾。
      await ctx.press('End')
      const value = () => ctx.cdp.eval(`document.querySelector('.md-cell-input')?.value ?? null`)
      // CDP 的 press('Enter') 不带 text，浏览器不会真的往输入框里插换行；
      // 这里按物理键盘补上 `text: '\r'`，量到的才是用户按回车的效果。
      const pressEnter = async () => {
        const base = {
          key: 'Enter',
          code: 'Enter',
          windowsVirtualKeyCode: 13,
          nativeVirtualKeyCode: 13
        }
        await ctx.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base, text: '\r' })
        await ctx.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
        await sleep(120)
      }

      // 回车必须是 textarea 自己的换行：以前事件冒泡到编辑器，被 keymap
      // preventDefault 掉，表现为「能打字，但回车不换行、退格删不掉」。
      await pressEnter()
      await ctx.typeText('第二行')
      const typed = await value()
      includes(typed, '\n', `回车在格子里插入换行，实际值:${JSON.stringify(typed)}`)

      await ctx.press('Backspace')
      const deleted = await value()
      ok(
        typeof deleted === 'string' && typeof typed === 'string' && deleted.length === typed.length - 1,
        `退格能删掉字，实际值:${JSON.stringify(deleted)}`
      )
      await ctx.typeText('行')

      // ⌘↵ 提交：换行写回成 <br>，表格仍是 GFM 表格。
      await ctx.press('Enter', 4)
      const body = await untilBodyWhere(ctx, (source) => source.includes('第二行'))
      ok(/甲<br>第二行/.test(body), `换行写回 <br>，实际正文:\n${body}`)
      ok(/\|\s*列一\s*\|\s*列二\s*\|/.test(body), '表头还在')
      includes(body, '表格下面的段落。', '表格后面的段落还在')
    }
  },

  {
    id: 'live/table-cell-newline-blocks',
    area: 'live',
    title: '实时档:表格在引用 / 嵌套引用 / 提示块 / 折叠块 / 对齐块 / 列表 / 嵌套格子里,回车换行、退格、提交都正常',
    tags: ['live', 'table', 'cell', 'keyboard', 'quote', 'callout', 'details', 'align', 'list', 'regression'],
    fixture: CELL_BLOCKS_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(
        `document.querySelectorAll('.notes-milk .md-live-table, .notes-milk .md-live-html .md-table').length >= 8`,
        { timeout: 15_000, message: '八种容器里的表格都画出来' }
      )

      const pressEnter = async () => {
        const base = {
          key: 'Enter',
          code: 'Enter',
          windowsVirtualKeyCode: 13,
          nativeVirtualKeyCode: 13
        }
        await ctx.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base, text: '\r' })
        await ctx.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
        await sleep(120)
      }
      const value = () => ctx.cdp.eval(`document.querySelector('.md-cell-input')?.value ?? null`)

      // DOM 顺序与 fixture 一致：正文 / 引用 / 提示块 / 折叠块 / 对齐块 / 列表 / 嵌套引用 / 嵌套表格。
      // 每一格都以「cell-开始值」为内容，回车换行、退格、提交后断言写回源码带正确前缀。
      const contexts = [
        { label: '正文', prefix: /^\| 1C0<br>D0 \|/m },
        { label: '引用', prefix: /^> \| 3C1<br>D1 \|/m },
        { label: '提示块', prefix: /^> \| 5C2<br>D2 \|/m },
        { label: '折叠块', prefix: /^\| 7C3<br>D3 \|/m },
        { label: '对齐块', prefix: /^\| 9C4<br>D4 \|/m },
        { label: '列表', prefix: /^ {2}\| 11C5<br>D5 \|/m },
        { label: '嵌套引用', prefix: /^> > \| 13C6<br>D6 \|/m },
        { label: '嵌套表格', prefix: /^\| 内层C7<br>D7 \|/m }
      ]

      for (let i = 0; i < contexts.length; i += 1) {
        const info = contexts[i]
        const geo = await ctx.cdp.json(`(() => {
          const all = Array.from(document.querySelectorAll('.notes-milk .md-live-table, .notes-milk .md-live-html .md-table'))
          const table = all[${i}]
          if (!table) return null
          table.scrollIntoView({ block: 'center' })
          const cell = table.querySelector('tbody td') ?? table.querySelector('th')
          if (!cell) return null
          const r = cell.getBoundingClientRect()
          return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }
        })()`)
        ok(geo !== null, `${info.label}里的表格量得到格子`)
        await ctx.cdp.mouse('mousePressed', geo.x, geo.y, { buttons: 1, clickCount: 1 })
        await ctx.cdp.mouse('mouseReleased', geo.x, geo.y, { buttons: 0, clickCount: 1 })
        await ctx.cdp.mouse('mousePressed', geo.x, geo.y, { buttons: 1, clickCount: 2 })
        await ctx.cdp.mouse('mouseReleased', geo.x, geo.y, { buttons: 0, clickCount: 2 })
        await ctx.cdp.waitFor(`document.activeElement?.classList.contains('md-cell-input') === true`, {
          message: `${info.label}里的格子编辑器拿到焦点`
        })
        // 单行短格子：先把光标钉到末尾，验的是回车 / 退格 / 写回。
        await ctx.press('End')

        await ctx.typeText(`C${i}`)
        await pressEnter()
        await ctx.typeText(`D${i}`)
        const typed = await value()
        includes(typed, `C${i}\nD${i}`, `${info.label}里回车插入换行，实际值:${JSON.stringify(typed)}`)

        await ctx.press('Backspace')
        const deleted = await value()
        ok(
          typeof deleted === 'string' && deleted.endsWith(`C${i}\nD${i}`.slice(0, -1)),
          `${info.label}里退格能删掉字，实际值:${JSON.stringify(deleted)}`
        )
        await ctx.typeText(`${i}`)

        await ctx.press('Enter', 4)
        const body = await untilBody(ctx, `C${i}<br>`)
        ok(info.prefix.test(body), `${info.label}里换行写回 <br>，实际正文:\n${body}`)
        includes(body, '## 引用', '其它容器还在')
        includes(body, '## 嵌套表格', '嵌套表格段落还在')
      }

      /*
       * 物理键盘的回车是 keydown → keypress 两个事件。只拦 keydown 时，keypress
       * 仍会冒到 ProseMirror；它在「选区不是普通文本选区」时会 preventDefault，
       * 把 textarea 的换行默认行为吃掉 —— 表现就是回车不换行，而模拟按键不总能
       * 复现（CDP 的 keydown 有时不跟 keypress）。这里在 PM 根上装一个同样的
       * 监听：新的格子必须让 keypress 在输入框自身就被截住，回车照常换行。
       */
      const geo0 = await ctx.cdp.json(`(() => {
        const table = document.querySelector('.notes-milk .md-live-table, .notes-milk .md-live-html .md-table')
        table.scrollIntoView({ block: 'center' })
        const cell = table.querySelector('tbody td') ?? table.querySelector('th')
        const r = cell.getBoundingClientRect()
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }
      })()`)
      await ctx.cdp.mouse('mousePressed', geo0.x, geo0.y, { buttons: 1, clickCount: 1 })
      await ctx.cdp.mouse('mouseReleased', geo0.x, geo0.y, { buttons: 0, clickCount: 1 })
      await ctx.cdp.mouse('mousePressed', geo0.x, geo0.y, { buttons: 1, clickCount: 2 })
      await ctx.cdp.mouse('mouseReleased', geo0.x, geo0.y, { buttons: 0, clickCount: 2 })
      await ctx.cdp.waitFor(`document.activeElement?.classList.contains('md-cell-input') === true`, {
        message: '回车回归用例里格子编辑器拿到焦点'
      })
      // 这一格的值里已经有一行（`1C0\nD0`）；End 只会到当前视觉行末尾，
      // 直接在 test 侧把光标钉到值的末尾（本用例验的是 keypress 拦截，不是落点）。
      await ctx.cdp.eval(`(() => {
        const el = document.querySelector('.md-cell-input')
        if (el !== null) el.setSelectionRange(el.value.length, el.value.length)
        return true
      })()`)
      await ctx.cdp.eval(`(() => {
        const pm = document.querySelector('.notes-milk .ProseMirror')
        window.__pmKeypressCaught = false
        window.__pmKeypressProbe = (event) => {
          window.__pmKeypressCaught = true
          event.preventDefault()
        }
        pm.addEventListener('keypress', window.__pmKeypressProbe)
        return true
      })()`)
      const before = await value()
      await pressEnter()
      const after = await value()
      includes(
        after,
        `${before}\n`,
        `PM 的 keypress 抢先 preventDefault 时回车仍然换行，实际值:${JSON.stringify(after)}`
      )
      ok(
        (await ctx.cdp.eval(`window.__pmKeypressCaught === false`)) === true,
        '格子里的 keypress 不会冒到 ProseMirror'
      )
      await ctx.cdp.eval(
        `(() => { document.querySelector('.notes-milk .ProseMirror').removeEventListener('keypress', window.__pmKeypressProbe); return true })()`
      )
      await ctx.press('Escape')
    }
  },

  {
    id: 'live/table-single-click-edit',
    area: 'live',
    title: '实时档:单击格子直接进编辑,回车换行,⌘↵ 提交;整表改成点框边留白选中;拖选文字不编辑',
    tags: ['live', 'table', 'cell', 'click', 'keyboard', 'select', 'regression'],
    fixture: TABLE_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-live-table tbody td') !== null`, {
        message: '表格按预览画出来'
      })
      const cellPoint = async (index, where = 'center') => {
        const point = await ctx.cdp.json(`(() => {
          const cells = Array.from(document.querySelectorAll('.notes-milk .md-live-table tbody td'))
          const cell = cells[${index}]
          if (!cell) return null
          cell.scrollIntoView({ block: 'center' })
          const r = cell.getBoundingClientRect()
          const x = ${JSON.stringify(where)} === 'right' ? r.right - 8 : r.left + r.width / 2
          return { x: Math.round(x), y: Math.round(r.top + r.height / 2) }
        })()`)
        ok(point !== null, `量到第 ${index} 个格子`)
        return point
      }
      const value = () => ctx.cdp.eval(`document.querySelector('.md-cell-input')?.value ?? null`)
      const selected = () =>
        ctx.cdp.eval(`document.querySelector('.live-module-layer')?.dataset.selected ?? null`)
      const pressEnter = async () => {
        const base = {
          key: 'Enter',
          code: 'Enter',
          windowsVirtualKeyCode: 13,
          nativeVirtualKeyCode: 13
        }
        await ctx.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base, text: '\r' })
        await ctx.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
        await sleep(120)
      }

      // 1) 单击格子的右侧空白：编辑器出现且拿到焦点，光标在末尾；整表没有被选中。
      // （点在文字旁边时光标会落在字旁 —— 那是 live/table-cell-caret-at-click 的范围。）
      const first = await cellPoint(0, 'right')
      await ctx.cdp.click(first.x, first.y)
      await ctx.cdp.waitFor(`document.activeElement?.classList.contains('md-cell-input') === true`, {
        message: '单击后格子编辑器拿到焦点'
      })
      eq(await selected(), null, '单击格子不再选中整表')
      eq(await value(), '甲', '编辑器里是这一格的内容')
      eq(
        await ctx.cdp.eval(
          `(() => { const el = document.querySelector('.md-cell-input'); return el.selectionStart === el.value.length && el.selectionEnd === el.value.length })()`
        ),
        true,
        '点在格子空白处,光标落在内容末尾'
      )

      // 2) 输入 + 回车换行；⌘↵ 提交，换行写回 <br>。
      await ctx.typeText('C')
      await pressEnter()
      await ctx.typeText('D')
      const typed = await value()
      includes(typed, '甲C\nD', `回车在格子里插入换行，实际值:${JSON.stringify(typed)}`)
      await ctx.press('Enter', 4)
      const body = await untilBody(ctx, 'C<br>D')
      ok(/^\|\s*甲C<br>D\s*\|\s*乙\s*\|$/m.test(body), `换行写回表格，实际正文:\n${body}`)
      includes(body, '表格下面的段落。', '表格后面的段落还在')

      // 3) 单击另一格：编辑器切过去，前一格已经提交。
      const second = await cellPoint(1)
      await ctx.cdp.click(second.x, second.y)
      await ctx.cdp.waitFor(`document.querySelector('.md-cell-input')?.value === '乙'`, {
        message: '编辑器切换到第二格'
      })
      eq(await selected(), null, '切换格子时整表仍未被选中')
      includes(await ctx.body(), '甲C<br>D', '前一格在失焦时已提交')
      await ctx.press('Escape')
      await sleep(150)

      // 4) 点表格框边留白 → 选中整张表，没有格子编辑器。
      const frame = await tableFramePoint(ctx, '.notes-milk .md-live-table .md-table')
      await ctx.cdp.click(frame.x, frame.y)
      await ctx.cdp.waitFor(
        `document.querySelector('.live-module-layer')?.dataset.selected === 'table' &&
         document.querySelector('.live-module-ring')?.hidden === false`,
        { message: '点框边留白选中整表并出外框' }
      )
      eq(
        await ctx.cdp.eval(`document.querySelector('.md-cell-input') === null`),
        true,
        '选中整表时没有格子编辑器'
      )
      await ctx.press('Escape')
      await sleep(150)

      // 5) 拖选格子文字：只产生选区，不进编辑，正文不变。
      const beforeDrag = await ctx.body()
      const glyph = await glyphRect(ctx, '.notes-milk .md-live-table tbody td', '甲C')
      await dragAcrossGlyph(ctx, glyph)
      eq(
        await ctx.cdp.eval(`document.querySelector('.md-cell-input') === null`),
        true,
        '拖选文字不进入编辑'
      )
      ok(
        (await ctx.cdp.eval(
          `(window.getSelection()?.isCollapsed === false)`
        )) === true,
        '拖选后留着非折叠选区'
      )
      eq(await ctx.body(), beforeDrag, '拖选没有改动正文')
    }
  },

  {
    id: 'live/table-cell-caret-at-click',
    area: 'live',
    title: '实时档:单击格子时光标落在点到的字旁边,点空白处才到末尾;预览双击同样按落点放光标',
    tags: ['live', 'table', 'cell', 'click', 'caret', 'preview', 'regression'],
    fixture: CARET_TABLE_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-milk .md-live-table tbody td') !== null`,
        { message: '表格按预览画出来' }
      )
      const caret = () =>
        ctx.cdp.json(`(() => {
          const el = document.querySelector('.md-cell-input')
          if (el === null || el === undefined) return null
          return {
            start: el.selectionStart,
            end: el.selectionEnd,
            len: el.value.length,
            value: el.value
          }
        })()`)
      const focused = () =>
        ctx.cdp.waitFor(`document.activeElement?.classList.contains('md-cell-input') === true`, {
          message: '格子编辑器拿到焦点'
        })
      const rightOfCell = () =>
        ctx.cdp.json(`(() => {
          const cell = document.querySelector('.notes-milk .md-live-table tbody td')
          if (cell === null || cell === undefined) return null
          cell.scrollIntoView({ block: 'center' })
          const r = cell.getBoundingClientRect()
          return { x: Math.round(r.right - 8), y: Math.round(r.top + r.height / 2) }
        })()`)

      // 1) 点在「丙」上：折叠光标落在「丙」前后，不再是末尾。
      const glyph = await glyphRect(ctx, '.notes-milk .md-live-table tbody td', '丙')
      await ctx.cdp.click(glyph.left + glyph.width / 2, glyph.top + glyph.height / 2)
      await focused()
      const first = await caret()
      ok(first !== null, '量到格子里的光标')
      eq(first.value, '甲乙丙丁', '编辑器里是这一格的内容')
      eq(first.start, first.end, '光标是折叠的,没有选中整词')
      ok(first.start >= 2 && first.start <= 3, `光标落在点到的「丙」旁边(实际 ${first.start})`)
      ok(first.start !== first.len, `光标不再固定到末尾(实际 ${first.start}/${first.len})`)

      // 2) 输入的字插在点到的字旁边，原文顺序不变；Esc 取消不改正文。
      await ctx.typeText('X')
      const typed = await caret()
      ok(typed !== null, '量到输入后的光标')
      ok(
        typed.value.replace('X', '') === '甲乙丙丁',
        `原文四个字都还在,实际值:${JSON.stringify(typed.value)}`
      )
      const inserted = typed.value.indexOf('X')
      ok(inserted >= 2 && inserted <= 3, `X 插在点到的字旁边(实际下标 ${inserted})`)
      await ctx.press('Escape')
      await sleep(150)
      eq(
        await ctx.cdp.eval(`document.querySelector('.md-cell-input') === null`),
        true,
        'Esc 收起编辑框'
      )

      // 3) 点格子的右侧空白：仍是旧行为，光标在末尾。
      const right = await rightOfCell()
      ok(right !== null, '量到格子右侧空白')
      await ctx.cdp.click(right.x, right.y)
      await focused()
      const atEnd = await caret()
      ok(atEnd !== null, '量到点空白后的光标')
      eq(atEnd.value, '甲乙丙丁', '内容没被改')
      eq(atEnd.start, atEnd.len, '点在格子空白处,光标落在末尾')
      await ctx.press('Escape')
      await sleep(150)

      // 4) 预览档要双击才进编辑：同样落在点到的字旁边。
      await ctx.setMode('preview')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-preview-body .md-table tbody td.md-cell-host') !== null`,
        { message: '预览把表格画出来' }
      )
      const preview = await ctx.cdp.json(`(() => {
        const cell = document.querySelector('.notes-preview-body .md-table tbody td.md-cell-host')
        if (cell === null || cell === undefined) return null
        cell.scrollIntoView({ block: 'center' })
        const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT)
        let node = walker.nextNode()
        while (node !== null) {
          const value = node.textContent ?? ''
          const at = value.indexOf('丙')
          if (at >= 0) {
            const range = document.createRange()
            range.setStart(node, at)
            range.setEnd(node, at + 1)
            const r = range.getBoundingClientRect()
            if (r.width > 0 || r.height > 0) {
              return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
            }
          }
          node = walker.nextNode()
        }
        return null
      })()`)
      ok(preview !== null, '量到预览格子里的「丙」')
      await ctx.doubleClickAt(preview.x, preview.y)
      await focused()
      const dbl = await caret()
      ok(dbl !== null, '量到预览双击后的光标')
      eq(dbl.value, '甲乙丙丁', '预览编辑器里是这一格的内容')
      eq(dbl.start, dbl.end, '预览双击的光标也是折叠的')
      ok(dbl.start >= 2 && dbl.start <= 3, `预览双击也落在点到的「丙」旁边(实际 ${dbl.start})`)
      ok(dbl.start !== dbl.len, `预览双击的光标不再是末尾(实际 ${dbl.start}/${dbl.len})`)
      await ctx.press('Escape')
      includes(await ctx.body(), '| 甲乙丙丁 | 戊 |', '整轮只是查看 / 取消,正文没有改动')
    }
  },

  {
    id: 'live/table-frame-follows-edit',
    area: 'live',
    title: '实时档:格子里回车换行变高时,模块外框与删除角标实时跟着表格长高',
    tags: ['live', 'table', 'cell', 'keyboard', 'module', 'resize', 'regression'],
    fixture: TABLE_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-live-table tbody td') !== null`, {
        message: '表格按预览画出来'
      })

      const measure = () =>
        ctx.cdp.json(`(() => {
          const table = document.querySelector('.notes-milk .md-live-table .md-table')
          const input = document.querySelector('.md-cell-input')
          const cell = input === null ? null : input.closest('td, th')
          const ring = document.querySelector('.live-module-ring')
          const badge = document.querySelector('.live-module-delete')
          if (!table || !input || !cell || !ring || !badge) return null
          const t = table.getBoundingClientRect()
          const i = input.getBoundingClientRect()
          const c = cell.getBoundingClientRect()
          const r = ring.getBoundingClientRect()
          const b = badge.getBoundingClientRect()
          const round = (value) => Math.round(value * 10) / 10
          return {
            tableH: round(t.height),
            tableTop: round(t.top),
            inputH: round(i.height),
            cellH: round(c.height),
            ringHidden: ring.hidden,
            ringH: round(r.height),
            ringTop: round(r.top),
            badgeTop: round(b.top + b.height / 2)
          }
        })()`)

      // 单击一格进编辑（实时档单击直接编辑）。
      const point = await ctx.cdp.json(`(() => {
        const cell = document.querySelector('.notes-milk .md-live-table tbody td')
        cell.scrollIntoView({ block: 'center' })
        const r = cell.getBoundingClientRect()
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }
      })()`)
      await ctx.cdp.click(point.x, point.y)
      await ctx.cdp.waitFor(`document.activeElement?.classList.contains('md-cell-input') === true`, {
        message: '格子编辑器拿到焦点'
      })
      const base = await measure()
      ok(base !== null, '量到表格 / 输入框 / 外框')

      // 指针停在表头上（不在 textarea 上）：模块悬停外框出现。
      const header = await ctx.cdp.json(`(() => {
        const th = document.querySelector('.notes-milk .md-live-table .md-table th')
        if (!th) return null
        const r = th.getBoundingClientRect()
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }
      })()`)
      ok(header !== null, '量到表头')
      await ctx.cdp.mouse('mouseMoved', header.x, header.y, { buttons: 0 })
      await ctx.cdp.waitFor(
        `(() => {
          const ring = document.querySelector('.live-module-ring')
          return ring !== null && ring.hidden === false
        })()`,
        { message: '指针停在表头,模块外框出现' }
      )
      const framed = await measure()
      ok(
        framed !== null && Math.abs(framed.ringH - framed.tableH) <= 2,
        `外框初始高度贴合表格，外框:${framed?.ringH} 表格:${framed?.tableH}`
      )

      // 物理回车才有真正的换行：CDP 的 press('Enter') 不带 text。
      const pressEnter = async () => {
        const key = {
          key: 'Enter',
          code: 'Enter',
          windowsVirtualKeyCode: 13,
          nativeVirtualKeyCode: 13
        }
        await ctx.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...key, text: '\r' })
        await ctx.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key })
        await sleep(120)
      }
      await pressEnter()
      await pressEnter()
      await pressEnter()

      await ctx.cdp.waitFor(
        `(() => {
          const table = document.querySelector('.notes-milk .md-live-table .md-table')
          return table !== null && table.getBoundingClientRect().height > ${base.tableH + 20}
        })()`,
        { message: '回车后表格长高' }
      )
      const grown = await measure()
      ok(grown !== null, '长高后再量一次')
      ok(grown.inputH > base.inputH + 20, `输入框跟着长高，原:${base.inputH} 现:${grown.inputH}`)
      ok(grown.cellH > base.cellH + 20, `单元格跟着长高，原:${base.cellH} 现:${grown.cellH}`)
      ok(
        Math.abs(grown.ringH - grown.tableH) <= 2,
        `外框实时跟到新高度，外框:${grown.ringH} 表格:${grown.tableH}`
      )
      ok(grown.ringHidden === false, '长高后外框仍然可见')
      ok(
        Math.abs(grown.ringTop - framed.ringTop) <= 1.5,
        `外框顶边没动，原:${framed.ringTop} 现:${grown.ringTop}`
      )
      ok(
        Math.abs(grown.badgeTop - grown.ringTop) <= 1.5,
        `删除角标贴在外框顶边，角标:${grown.badgeTop} 外框:${grown.ringTop}`
      )

      await ctx.press('Escape')
      await sleep(150)
    }
  },

  {
    id: 'live/table-cell-edit-keeps-width',
    area: 'live',
    title: '实时档:单击进编辑不改变格子宽度和行高,输入只在格内换行;回车变高但宽度不变',
    tags: ['live', 'table', 'cell', 'click', 'resize', 'regression'],
    fixture: NARROW_TABLE_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-live-table tbody td') !== null`, {
        message: '表格按预览画出来'
      })
      await sleep(350)

      // 表格宽 / 各列宽 / 首行高：进编辑前后、输入前后都必须一样（容差 2px，border-collapse 取整）。
      const measure = () =>
        ctx.cdp.json(`(() => {
          const table = document.querySelector('.notes-milk .md-live-table .md-table')
          if (!table) return null
          const cells = Array.from(table.querySelectorAll('tbody tr:first-child td'))
          const row = table.querySelector('tbody tr')
          const round = (v) => Math.round(v * 10) / 10
          return {
            tableW: round(table.getBoundingClientRect().width),
            cells: cells.map((c) => round(c.getBoundingClientRect().width)),
            rowH: round(row.getBoundingClientRect().height)
          }
        })()`)
      const assertWidths = (got, base, label) => {
        ok(got !== null && base !== null, `${label}:量到表格`)
        ok(
          Math.abs(got.tableW - base.tableW) <= 2,
          `${label}:表格宽度不变（原 ${base.tableW} / 现 ${got.tableW}）`
        )
        eq(got.cells.length, base.cells.length, `${label}:列数不变`)
        base.cells.forEach((w, i) =>
          ok(
            Math.abs(got.cells[i] - w) <= 2,
            `${label}:第 ${i + 1} 列宽度不变（原 ${w} / 现 ${got.cells[i]}）`
          )
        )
      }

      const before = await measure()
      ok(before !== null, '量到点开之前的列宽')
      const bodyBefore = await ctx.body()
      const point = await ctx.cdp.json(`(() => {
        const cell = document.querySelector('.notes-milk .md-live-table tbody td')
        cell.scrollIntoView({ block: 'center' })
        const r = cell.getBoundingClientRect()
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }
      })()`)
      await ctx.cdp.click(point.x, point.y)
      await ctx.cdp.waitFor(`document.activeElement?.classList.contains('md-cell-input') === true`, {
        message: '单击后格子编辑器拿到焦点'
      })
      await sleep(150)

      const editing = await measure()
      assertWidths(editing, before, '点开编辑')
      ok(
        Math.abs(editing.rowH - before.rowH) <= 2,
        `点开编辑行高不变（原 ${before.rowH} / 现 ${editing.rowH}）`
      )

      // 输入远超过列宽的文字：只在格内换行，列宽不动。
      await ctx.typeText('这一格写一段比较长的说明文字，用来检查输入的时候会不会把列撑宽。')
      await sleep(200)
      const typed = await measure()
      assertWidths(typed, before, '输入长文')
      ok(typed.rowH >= before.rowH, `输入长文后行高只增不减（原 ${before.rowH} / 现 ${typed.rowH}）`)

      // 物理回车换行：宽度仍不变，高度继续长。
      const pressEnter = async () => {
        const key = {
          key: 'Enter',
          code: 'Enter',
          windowsVirtualKeyCode: 13,
          nativeVirtualKeyCode: 13
        }
        await ctx.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...key, text: '\r' })
        await ctx.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key })
        await sleep(120)
      }
      await pressEnter()
      await pressEnter()
      await ctx.cdp.waitFor(
        `document.querySelector('.md-cell-input')?.value.split('\\n').length >= 3`,
        { message: '回车在编辑框里插入换行' }
      )
      const entered = await measure()
      assertWidths(entered, before, '回车换行')

      // Escape 丢弃草稿：宽度与行高回到点开前。
      await ctx.press('Escape')
      await sleep(200)
      const after = await measure()
      eq(
        await ctx.cdp.eval(`document.querySelector('.md-cell-input') === null`),
        true,
        'Escape 收起编辑框'
      )
      assertWidths(after, before, '取消编辑')
      ok(
        Math.abs(after.rowH - before.rowH) <= 2,
        `取消编辑行高复原（原 ${before.rowH} / 现 ${after.rowH}）`
      )
      eq(await ctx.body(), bodyBefore, '取消编辑没有改动正文')
    }
  },

  {
    id: 'live/table-click-edit-guards',
    area: 'live',
    title: '实时档:格子里点代码 / 图表 / 嵌套表仍选内层模块,不打开外层格子;预览档单击不编辑、双击仍可编辑',
    tags: ['live', 'table', 'cell', 'click', 'nested', 'preview', 'regression'],
    fixture: TABLE_GUARD_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-live-table .md-code-block') !== null`, {
        timeout: 10_000,
        message: '格子里的代码块画出来'
      })
      const selected = () =>
        ctx.cdp.eval(`document.querySelector('.live-module-layer')?.dataset.selected ?? null`)
      const noEditor = () =>
        ctx.cdp.eval(`document.querySelector('.md-cell-input') === null`)

      // 代码块：选内层代码，不开外层格子。
      const code = await centerOf(ctx, '.notes-milk .md-live-table .md-code-block')
      await ctx.cdp.click(code.x, code.y)
      await ctx.cdp.waitFor(`document.querySelector('.live-module-layer')?.dataset.selected === 'code'`, {
        message: '格子里的代码块被选中'
      })
      eq(await noEditor(), true, '点代码块不打开格子编辑')
      await ctx.press('Escape')
      await sleep(120)

      // 图表：选内层图表，不开外层格子。
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-live-table .md-diagram') !== null`, {
        timeout: 15_000,
        message: '格子里的图表画出来'
      })
      const diagram = await centerOf(ctx, '.notes-milk .md-live-table .md-diagram')
      await ctx.cdp.click(diagram.x, diagram.y)
      await ctx.cdp.waitFor(
        `document.querySelector('.live-module-layer')?.dataset.selected === 'diagram'`,
        { message: '格子里的图表被选中' }
      )
      eq(await noEditor(), true, '点图表不打开格子编辑')
      await ctx.press('Escape')
      await sleep(120)

      // 嵌套表：选内层表格，不开外层格子。
      const nested = await centerOf(ctx, '.notes-milk .md-live-table .md-table-block .md-table-block')
      await ctx.cdp.click(nested.x, nested.y)
      await ctx.cdp.waitFor(`document.querySelector('.live-module-layer')?.dataset.selected === 'table'`, {
        message: '嵌套表格被选中'
      })
      eq(await noEditor(), true, '点嵌套表不打开外层格子编辑')
      await ctx.press('Escape')
      await sleep(120)

      // 预览档：单击不编辑，双击仍编辑（singleClickTableEdit 只在 live widget 里打开）。
      await ctx.setMode('preview')
      await ctx.cdp.waitFor(`document.querySelector('.notes-preview-body .md-table td') !== null`, {
        message: '预览里的表格画出来'
      })
      const previewCell = await centerOf(ctx, '.notes-preview-body .md-table td')
      await ctx.cdp.click(previewCell.x, previewCell.y)
      await sleep(250)
      eq(await noEditor(), true, '预览档单击格子不进入编辑')
      await ctx.doubleClick('.notes-preview-body .md-table td')
      await ctx.cdp.waitFor(`document.querySelector('.md-cell-input') !== null`, {
        message: '预览档双击仍能编辑'
      })
      await ctx.press('Escape')
    }
  },

  {
    id: 'live/table-column-align',
    area: 'live',
    title: '实时档:选中一列后按列改对齐,只动这一列的分隔行',
    tags: ['live', 'table'],
    fixture: TABLE_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(
        `document.querySelectorAll('.notes-milk .md-live-table .md-table-col-handle').length >= 2`,
        { message: '表格按预览画出来' }
      )
      // 点第二列的列手柄 → 选中这一列,弹出菜单
      const rect = await ctx.cdp.json(`(() => {
        const hs = document.querySelectorAll('.notes-milk .md-live-table .md-table-col-handle')
        const r = hs[1].getBoundingClientRect()
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
      })()`)
      ok(rect !== null, '量到第二列的列手柄')
      await ctx.cdp.mouse('mousePressed', rect.x, rect.y, { buttons: 1 })
      await ctx.cdp.mouse('mouseReleased', rect.x, rect.y)
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-table-selection-menu') !== null`, {
        message: '列菜单出现'
      })
      await ctx.cdp.waitFor(
        `document.querySelectorAll('.notes-milk .md-table-selection-menu .md-table-align-row button').length === 4`,
        { message: '菜单里有按列对齐' }
      )
      // 第 3 个按钮 = 居中
      await ctx.cdp.eval(
        `document.querySelectorAll('.notes-milk .md-table-selection-menu .md-table-align-row button')[2]?.click()`
      )
      const body = await untilBodyWhere(ctx, (source) =>
        source.split('\n').some((line) => /^\|\s*-+\s*\|\s*:-+:\s*\|$/.test(line.trim()))
      )
      ok(/\|\s*列一\s*\|\s*列二\s*\|/.test(body), '表头还在')
      // 只动了第二列:第一列仍是默认的分隔
      const sepLine = body
        .split('\n')
        .find((line) => /^\|\s*:?-+:?\s*\|\s*:?-+:?\s*\|$/.test(line.trim()))
      ok(sepLine !== undefined, '分隔行还在')
      const sepCells = sepLine
        .split('|')
        .map((cell) => cell.trim())
        .filter((cell) => cell !== '')
      ok(
        sepCells.length === 2 && !sepCells[0].includes(':') && /^:-+:$/.test(sepCells[1]),
        `只改了第二列：${sepLine}`
      )
      includes(body, '表格下面的段落。', '表格后面的段落还在')
      const align = await ctx.cdp.eval(`(() => {
        const cells = document.querySelectorAll('.notes-milk .md-live-table tbody td')
        return cells.length > 1 ? getComputedStyle(cells[1]).textAlign : null
      })()`)
      ok(align === 'center', `第二列按居中排（实际 ${align}）`)
    }
  },

  {
    id: 'live/table-row-plus',
    area: 'live',
    title: '实时档:表格横线上不再出现 +,加行只用表格下方的「加一行」按钮',
    tags: ['live', 'table'],
    fixture: TABLE_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-live-table thead th') !== null`, {
        message: '表格按预览画出来'
      })
      // 移到头下那一条横线上:以前会亮出线条上的 +,现在不该有。
      const line = await ctx.cdp.json(`(() => {
        const table = document.querySelector('.notes-milk .md-live-table .md-table')
        const head = table.querySelector('thead th')
        const r = head.getBoundingClientRect()
        return { x: r.x + 80, y: r.bottom }
      })()`)
      ok(line !== null, '量到表头下面的横线')
      await ctx.cdp.mouse('mouseMoved', line.x, line.y)
      await new Promise((resolve) => setTimeout(resolve, 300))
      eq(
        await ctx.cdp.eval(`document.querySelectorAll('.md-table-add-row-at').length`),
        0,
        '横线上的加号已经移除'
      )

      // 表格下方的「加一行」仍然可用。
      await ctx.cdp.eval(`document.querySelector('.notes-milk .md-live-table .md-table-add-row')?.click()`)
      const body = await untilBodyWhere(
        ctx,
        (source) => source.split('\n').filter((l) => l.trim().startsWith('|')).length >= 4
      )
      const pipeLines = body.split('\n').filter((l) => l.trim().startsWith('|'))
      const emptyAt = pipeLines.findIndex((l) => /^\|\s*\|\s*\|$/.test(l.trim()))
      const jiaAt = pipeLines.findIndex((l) => /甲/.test(l))
      ok(emptyAt > jiaAt, `新行追加在甲那一行下面：\n${body}`)
      ok(/\|\s*列一\s*\|\s*列二\s*\|/.test(body), '表头还在')
      ok(/\|\s*甲\s*\|\s*乙\s*\|/.test(body), '甲那一行还在')
      includes(body, '表格下面的段落。', '表格后面的段落还在')
    }
  },

  {
    id: 'live/table-add-strip-look',
    area: 'live',
    title: '实时档:加行 / 加列条的外框与表格外框同宽同色、严丝合缝,外侧两角收圆、内侧直线相接',
    tags: ['live', 'table'],
    fixture: TABLE_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-milk .md-live-table .md-table-add-col') !== null &&
         document.querySelector('.notes-milk .md-live-table .md-table-add-row') !== null`,
        { message: '表格与新增条画出来' }
      )

      // 先悬停表格正文：模块外框正常出现。
      const cell = await centerOf(ctx, '.notes-milk .md-live-table .md-table td')
      await ctx.cdp.mouse('mouseMoved', cell.x, cell.y, {
        button: 'none',
        buttons: 0,
        clickCount: 0
      })
      await ctx.cdp.waitFor(`document.querySelector('.live-module-ring')?.hidden === false`, {
        message: '表格外框先出现'
      })

      // 移到「加一列」条上：外框与删除角标收起，只看这条自己的外框。
      const colAdd = await centerOf(ctx, '.notes-milk .md-live-table .md-table-add-col')
      await ctx.cdp.mouse('mouseMoved', colAdd.x, colAdd.y, {
        button: 'none',
        buttons: 0,
        clickCount: 0
      })
      await ctx.cdp.waitFor(
        `document.querySelector('.live-module-ring')?.hidden === true &&
         document.querySelector('.live-module-delete')?.hidden === true`,
        { message: '悬停新增列条时外框与角标收起' }
      )
      await sleep(200)
      const addStyle = await ctx.cdp.json(`(() => {
        const el = document.querySelector('.notes-milk .md-live-table .md-table-add-col')
        const cs = getComputedStyle(el)
        const ps = getComputedStyle(el, '::before')
        const table = el.closest('.md-table-block')?.querySelector('.md-table')
        const cell = table?.querySelector('th, td')
        const cellCs = cell ? getComputedStyle(cell) : null
        const t = table?.getBoundingClientRect() ?? null
        const b = el.getBoundingClientRect()
        return {
          widths: [ps.borderTopWidth, ps.borderRightWidth, ps.borderBottomWidth, ps.borderLeftWidth],
          style: ps.borderTopStyle,
          color: ps.borderTopColor,
          tableColor: cellCs?.borderTopColor ?? null,
          tableWidth: cellCs?.borderTopWidth ?? null,
          radius: [
            ps.borderTopLeftRadius,
            ps.borderTopRightRadius,
            ps.borderBottomRightRadius,
            ps.borderBottomLeftRadius
          ],
          opacity: cs.opacity,
          bg: ps.backgroundColor,
          buttonBg: cs.backgroundColor,
          align:
            t === null
              ? null
              : {
                  top: Math.abs(b.top - t.top),
                  bottom: Math.abs(b.bottom - t.bottom),
                  left: Math.abs(b.left - t.right)
                },
          outline: table === null || table === undefined ? null : getComputedStyle(table).outlineStyle
        }
      })()`)
      eq(
        addStyle.widths,
        [addStyle.tableWidth, addStyle.tableWidth, addStyle.tableWidth, '0px'],
        '新增列条外框与表格线同宽,贴着表格的一边不画线'
      )
      eq(addStyle.style, 'solid', '新增列条外框是实线,不是虚线')
      eq(addStyle.color, addStyle.tableColor, '外框颜色与表格外框完全一致')
      eq(
        addStyle.radius,
        ['0px', '6px', '6px', '0px'],
        '右侧两角收圆,贴着表格的两角保持直角'
      )
      ok(
        addStyle.align !== null &&
          addStyle.align.top <= 0.5 &&
          addStyle.align.bottom <= 0.5 &&
          addStyle.align.left <= 1,
        `新增列条与表格上下边缘、右边框对齐：${JSON.stringify(addStyle.align)}`
      )
      eq(addStyle.opacity, '1', '悬停时新增列条显形')
      ok(addStyle.bg !== 'rgba(0, 0, 0, 0)', `新增列条铺了底色（${addStyle.bg}）`)
      eq(
        addStyle.buttonBg,
        'rgba(0, 0, 0, 0)',
        '底色铺在带圆角的外框里,不铺到直角按钮盒上（否则会盖出圆角）'
      )
      eq(addStyle.outline, 'none', '悬停新增列条时表格不再套外框')

      // 悬停底色与选中行 / 列的整块底色一致：选中一行后比颜色。
      const rowHandle = await centerOf(
        ctx,
        '.notes-milk .md-live-table .md-table-row-handle:not(.locked)'
      )
      await ctx.cdp.click(rowHandle.x, rowHandle.y)
      await ctx.cdp.waitFor(`document.querySelector('.md-table-selection-menu') !== null`, {
        message: '行选中菜单出现'
      })
      // 指针停在手柄上时选中底色会被悬停框顶掉，移回正文再看。
      await ctx.cdp.mouse('mouseMoved', cell.x, cell.y, {
        button: 'none',
        buttons: 0,
        clickCount: 0
      })
      await ctx.cdp.waitFor(`document.querySelector('.md-table-selection-band') !== null`, {
        message: '行选中底色出现'
      })
      const bandBg = await ctx.cdp.eval(
        `getComputedStyle(document.querySelector('.md-table-selection-band')).backgroundColor`
      )
      eq(addStyle.bg, bandBg, '新增条悬停底色就是选中行 / 列那条淡强调色')
      await ctx.press('Escape')

      // 预览档看「加一行」：外框同样与表格线同宽、下两角收圆、上边直线相接。
      await ctx.setMode('preview')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk') === null`, {
        message: '实时档已卸载'
      })
      await ctx.cdp.waitFor(`document.querySelector('.notes-preview .md-table-add-row') !== null`, {
        message: '预览里的新增行条画出来'
      })
      const rowAdd = await centerOf(ctx, '.notes-preview .md-table-add-row')
      await ctx.cdp.mouse('mouseMoved', rowAdd.x, rowAdd.y, {
        button: 'none',
        buttons: 0,
        clickCount: 0
      })
      await sleep(300)
      const previewStyle = await ctx.cdp.json(`(() => {
        const add = document.querySelector('.notes-preview .md-table-add-row')
        const cs = getComputedStyle(add)
        const ps = getComputedStyle(add, '::before')
        const table = add.closest('.md-table-block')?.querySelector('.md-table')
        const cell = table?.querySelector('th, td')
        const cellCs = cell ? getComputedStyle(cell) : null
        const t = table?.getBoundingClientRect() ?? null
        const b = add.getBoundingClientRect()
        return {
          widths: [ps.borderTopWidth, ps.borderRightWidth, ps.borderBottomWidth, ps.borderLeftWidth],
          style: ps.borderBottomStyle,
          color: ps.borderBottomColor,
          tableColor: cellCs?.borderTopColor ?? null,
          tableWidth: cellCs?.borderTopWidth ?? null,
          radius: [
            ps.borderTopLeftRadius,
            ps.borderTopRightRadius,
            ps.borderBottomRightRadius,
            ps.borderBottomLeftRadius
          ],
          align:
            t === null
              ? null
              : {
                  top: Math.abs(b.top - t.bottom),
                  left: Math.abs(b.left - t.left),
                  right: Math.abs(b.right - t.right)
                },
          outline: table === null || table === undefined ? null : getComputedStyle(table).outlineStyle,
          opacity: cs.opacity,
          bg: ps.backgroundColor,
          buttonBg: cs.backgroundColor
        }
      })()`)
      eq(
        previewStyle.widths,
        ['0px', previewStyle.tableWidth, previewStyle.tableWidth, previewStyle.tableWidth],
        '预览新增行条外框与表格线同宽,贴着表格的一边不画线'
      )
      eq(previewStyle.style, 'solid', '预览新增行条外框是实线')
      eq(previewStyle.color, previewStyle.tableColor, '预览外框颜色与表格外框一致')
      eq(
        previewStyle.radius,
        ['0px', '0px', '6px', '6px'],
        '底部两角收圆,贴着表格的两角保持直角'
      )
      ok(
        previewStyle.align !== null &&
          previewStyle.align.top <= 0.5 &&
          previewStyle.align.left <= 1 &&
          previewStyle.align.right <= 1,
        `新增行条与表格左右边缘、下边框对齐：${JSON.stringify(previewStyle.align)}`
      )
      eq(previewStyle.outline, 'none', '预览里悬停新增行条时表格也不套外框')
      eq(previewStyle.opacity, '1', '预览里悬停时新增行条显形')
      ok(previewStyle.bg !== 'rgba(0, 0, 0, 0)', `预览新增行条铺了底色（${previewStyle.bg}）`)
      eq(previewStyle.buttonBg, 'rgba(0, 0, 0, 0)', '预览里底色同样收在圆角外框内')
      eq(addStyle.bg, previewStyle.bg, '预览与实时档的新增条悬停底色一致')
    }
  },

  {
    id: 'live/table-blocks-survive-edit',
    area: 'live',
    title: '实时档:改别处之后整篇写回，表格格子里的围栏 / 图表仍原样保留并继续渲染',
    tags: ['live'],
    fixture: CELL_TABLE_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(
        `(() => {
          const w = document.querySelector('.notes-milk .md-live-table')
          return w !== null && w.querySelector('.md-diagram svg') !== null && w.querySelector('.md-code-block') !== null
        })()`,
        { timeout: 15_000, message: '格子里的图表与代码块画好' }
      )
      const point = await ctx.cdp.json(clickScript('p', '改我这一段。'))
      ok(point !== null, '量到要改的那一段')
      await ctx.cdp.click(point.x, point.y)
      await ctx.cdp.waitFor(`document.activeElement?.closest('.ProseMirror') !== null`, {
        message: '段落进入编辑'
      })
      await ctx.typeText('改')
      await ctx.typeText('完')
      const body = await untilBody(ctx, '改我这一段改完')
      includes(body, '改我这一段改完', '段落改动写回源码')
      // 整篇重排时，格子里的围栏必须还是围栏 —— 不能被 remark 压成行内代码。
      includes(body, '```bash<br>lsof -i :8080<br>```', '格子里的代码围栏原样保留')
      includes(body, '```mermaid<br>flowchart LR<br>', '格子里的图表围栏原样保留')
      ok(!/(?:^|[^`])`bash<br>/m.test(body), '围栏没有变成行内代码')
      const still = await ctx.cdp.json(`(() => {
        const w = document.querySelector('.notes-milk .md-live-table')
        return w === null ? null : {
          diagram: w.querySelector('.md-diagram svg') !== null,
          code: w.querySelector('.md-code-block') !== null
        }
      })()`)
      ok(still !== null && still.diagram && still.code, '写回后格子里的图表 / 代码块仍在')
    }
  },

  {
    id: 'live/widget-text-select',
    area: 'live',
    title: '实时档:预览画出来的表格文字能框选复制，但框选后打字不会改源码',
    tags: ['live'],
    fixture: CELL_TABLE_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-live-table') !== null`, {
        timeout: 15_000,
        message: '表格由预览画出来'
      })
      const rect = await ctx.cdp.json(`(() => {
        const el = [...document.querySelectorAll('.notes-milk .md-live-table td .md-cell-body')].find(
          (e) => e.textContent.trim() === '流程图'
        )
        if (!el) return null
        el.scrollIntoView({ block: 'center' })
        const r = el.getBoundingClientRect()
        return { x: r.x, y: r.y, w: r.width, h: r.height }
      })()`)
      ok(rect !== null, '量到格子里的文字')
      const y = rect.y + rect.h / 2
      const x1 = rect.x + 2
      const x2 = rect.x + Math.min(rect.w - 2, 48)
      await ctx.cdp.mouse('mousePressed', x1, y, { buttons: 1 })
      for (let i = 1; i <= 6; i += 1) {
        await ctx.cdp.mouse('mouseMoved', x1 + ((x2 - x1) * i) / 6, y, { buttons: 1 })
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      await ctx.cdp.mouse('mouseReleased', x2, y)
      await new Promise((resolve) => setTimeout(resolve, 150))
      const selected = await ctx.cdp.eval(`String(getSelection()?.toString() ?? '')`)
      includes(selected, '流程图', '表格里的文字能框选')
      // Crepe 的 reset 用 --crepe-color-selected 画选区;这个变量没接上时选区是透明的,
      // 文字选得中、却看不出被选中。这里守住可见底色。
      const selBg = await ctx.cdp.eval(`(() => {
        const el = document.querySelector('.notes-milk .md-live-table .md-cell-body')
        return el === null ? null : getComputedStyle(el, '::selection').backgroundColor
      })()`)
      ok(selBg !== null && selBg !== 'transparent' && selBg !== 'rgba(0, 0, 0, 0)', `选区有可见底色（${selBg}）`)
      const before = await ctx.body()
      await ctx.typeText('Q')
      await new Promise((resolve) => setTimeout(resolve, 400))
      eq(await ctx.body(), before, '只读预览块里打字不改源码')
      const hasQ = await ctx.cdp.eval(`(() => {
        const w = document.querySelector('.notes-milk .md-live-table')
        return w === null ? false : w.textContent.includes('Q')
      })()`)
      ok(hasQ === false, '文字也没有真的插进只读块里')
    }
  },

  {
    id: 'live/parity',
    area: 'live',
    title: '实时档:与预览档逐块对位,块的数量、种类与几何(位置 / 宽高)误差都在 1px 内',
    tags: ['live', 'parity'],
    fixture: PARITY,
    async run(ctx) {
      await ctx.setMode('preview')
      // 只读排版在分栏右栏,半栏会换行。对拍前拉满,和实时档同一栏宽。
      const preview = await withFullWidthPreview(ctx, async () => {
        await ctx.cdp.waitFor(`document.querySelector('.notes-preview-body .md-details') !== null`, {
          message: '预览排好折叠块'
        })
        await ctx.cdp.waitFor(`document.querySelector('.notes-preview-body .md-mermaid svg') !== null`, {
          timeout: 15_000,
          message: '预览图表画好'
        })
        await new Promise((resolve) => setTimeout(resolve, 300))
        const measured = await ctx.cdp.json(kidsScript('.notes-preview-body'))
        await ctx.cdp.screenshot(join(ctx.profileDir, '..', 'parity-preview.png'))
        return measured
      })

      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .ProseMirror') !== null`, {
        message: '实时档编辑器挂上'
      })
      await ctx.cdp.waitFor(
        `(() => {
          const root = document.querySelector('.notes-milk .ProseMirror')
          return root !== null &&
            root.querySelectorAll('.md-live-fence').length === 2 &&
            root.querySelectorAll('.md-live-details').length === 1 &&
            root.querySelectorAll('.md-live-media').length === 1 &&
            root.querySelector('.md-mermaid svg') !== null
        })()`,
        { timeout: 15_000, message: '实时档绘制块画好' }
      )
      await new Promise((resolve) => setTimeout(resolve, 300))
      const live = await ctx.cdp.json(kidsScript('.notes-milk .ProseMirror'))
      await ctx.cdp.screenshot(join(ctx.profileDir, '..', 'parity-live.png'))
      writeFileSync(
        join(ctx.profileDir, '..', 'parity.json'),
        JSON.stringify({ preview, live }, null, 2)
      )

      ok(preview.ok && live.ok, '两边都量到正文')
      eq(
        live.kids.length,
        preview.kids.length,
        `可见顶层块数量一致(预览 ${preview.kids.length} / 实时 ${live.kids.length})`
      )
      // 纵向比相对位置:两档的滚动位置不必相同，块与块之间的距离必须相同。
      const origin = { preview: preview.kids[0]?.y ?? 0, live: live.kids[0]?.y ?? 0 }
      for (let i = 0; i < Math.min(preview.kids.length, live.kids.length); i += 1) {
        const a = preview.kids[i]
        const b = live.kids[i]
        eq(b.kind, a.kind, `第 ${i + 1} 块种类一致(${a.kind})`)
        ok(
          Math.abs(b.x - a.x) <= 1,
          `第 ${i + 1} 块左缘一致(预览 ${a.x.toFixed(1)} / 实时 ${b.x.toFixed(1)})`
        )
        ok(
          Math.abs(b.w - a.w) <= 1,
          `第 ${i + 1} 块宽度一致(预览 ${a.w.toFixed(1)} / 实时 ${b.w.toFixed(1)})`
        )
        ok(
          Math.abs(b.y - origin.live - (a.y - origin.preview)) <= 1,
          `第 ${i + 1} 块纵向位置一致(预览 ${(a.y - origin.preview).toFixed(1)} / 实时 ${(b.y - origin.live).toFixed(1)})`
        )
        ok(
          Math.abs(b.h - a.h) <= 1,
          `第 ${i + 1} 块高度一致(预览 ${a.h.toFixed(1)} / 实时 ${b.h.toFixed(1)})`
        )
      }
    }
  },

  {
    id: 'live/outline-jump',
    area: 'live',
    title: '实时档:目录按源码行定位,点哪一节滚到哪一节,滚动时当前项跟着变',
    tags: ['live', 'outline'],
    fixture: OUTLINE_DRIFT_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .ProseMirror') !== null`, {
        message: '实时档编辑器挂上'
      })
      await ctx.cdp.waitFor(
        `(() => {
          const heads = [...document.querySelectorAll('.notes-milk .ProseMirror > h2')]
          return heads.length === 10 && heads.every((el) => el.dataset.line != null)
        })()`,
        { message: '实时档标题都带上 data-line' }
      )

      const expected = OUTLINE_DRIFT_DOC.split('\n')
        .map((line, index) => (/^## /.test(line) ? index : -1))
        .filter((index) => index >= 0)
      const lines = await ctx.cdp.json(
        `[...document.querySelectorAll('.notes-milk .ProseMirror > h2')].map((el) => Number(el.dataset.line))`
      )
      eq(lines, expected, '标题的 data-line 与源码行完全一致,不被围栏 / 注释 / 折叠块带偏')

      await ctx.hoverPreviewOutline()
      await ctx.clickPreviewOutline('第4节')
      await ctx.waitForNode(async () => {
        const top = await ctx.previewHeadingTop('第4节')
        return top !== null && top >= -2 && top <= 40
      }, '点目录后第 4 节滚到实时档顶部附近')
      ok((await ctx.previewScrollTop()) > 0, '实时档确实发生了滚动')
      eq(await ctx.previewOutlineActive(), '第4节', '当前项同步高亮')

      await ctx.previewScrollTo(0)
      await ctx.waitForNode(async () => (await ctx.previewOutlineActive()) === '目录开头', '回到顶部后当前项恢复首节')
    }
  },

  {
    id: 'live/details-toggle',
    area: 'live',
    title: '实时档:折叠块是可编辑节点,标题能改,点三角展开 / 收起,正文仍在源码里',
    tags: ['live', 'details'],
    fixture: DETAILS_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-live-details') !== null`, {
        message: '实时档挂上折叠块'
      })
      const closed = await ctx.cdp.json(`(() => {
        const d = document.querySelector('.notes-milk .md-live-details')
        const r = d?.getBoundingClientRect()
        return {
          open: d?.hasAttribute('open') ?? null,
          height: r?.height ?? -1,
          title: d?.querySelector('.md-live-details-title')?.value ?? '',
          tags: d?.innerText ?? ''
        }
      })()`)
      eq(closed.open, false, '初始是收起的')
      eq(closed.title, '展开我', '标题在可编辑的输入框里')
      ok(!closed.tags.includes('<summary>'), '源码标签不露出来')
      // 收起时整块只有标题那一行高。
      ok(closed.height > 0 && closed.height < 60, `收起时只占标题高度(实际 ${closed.height})`)

      // 标题左边那枚三角负责折叠；标题本身是编辑用的输入框。
      const point = await ctx.cdp.json(`(() => {
        const head = document.querySelector('.notes-milk .md-live-details .md-live-details-head')
        if (!head) return null
        const r = head.getBoundingClientRect()
        return { x: r.left + 10, y: r.top + r.height / 2 }
      })()`)
      ok(point !== null, '量到折叠块的标题行')
      await ctx.cdp.click(point.x, point.y)
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-milk .md-live-details')?.hasAttribute('open') === true`,
        { message: '点三角展开' }
      )
      const opened = await ctx.cdp.json(`(() => {
        const d = document.querySelector('.notes-milk .md-live-details')
        const body = d?.querySelector('.md-live-details-body')
        return {
          height: d?.getBoundingClientRect().height ?? -1,
          text: body?.innerText ?? ''
        }
      })()`)
      ok(
        opened.height > closed.height + 10,
        `展开后整块变高(收起 ${closed.height} / 展开 ${opened.height})`
      )
      includes(opened.text, '折叠正文。', '展开后能看到正文')

      await ctx.cdp.click(point.x, point.y)
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-milk .md-live-details')?.hasAttribute('open') === false`,
        { message: '再点一次收起' }
      )
      const body = await ctx.body()
      // 折叠状态写回源码：`<details open>` 是文档的一部分，切回预览看到的也是同一状态。
      includes(body, '<summary>展开我</summary>', '标题仍在源码里')
      includes(body, '折叠正文。', '折叠块正文仍在源码里')
    }
  },

  {
    id: 'live/details-edit',
    area: 'live',
    title: '实时档:折叠块从空块插入,标题 / 正文 / 换行 / 组件都能逐项编辑',
    tags: ['live', 'details'],
    fixture: DETAILS_EDIT_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .ProseMirror') !== null`, {
        message: '实时档挂上'
      })
      const point = await ctx.cdp.json(clickScript('p', '开头一段。'))
      ok(point !== null, '量到开头段落')
      await ctx.cdp.click(point.x, point.y)
      await ctx.press('End')

      // 底栏插入折叠块：标题和正文都应是空的，光标直接落在标题上。
      const exist = await ctx.cdp.eval(`document.querySelector('.notes-milk .md-live-details') !== null`)
      eq(exist, false, '插入前没有折叠块')
      await clickToolbar(ctx, '折叠块')
      await ctx.cdp.waitFor(
        `(() => {
          const d = document.querySelector('.notes-milk .md-live-details')
          const input = d?.querySelector('.md-live-details-title')
          return d !== null && input !== null && document.activeElement === input
        })()`,
        { message: '折叠块从空块插入，标题获得焦点' }
      )
      const inserted = await ctx.cdp.json(`(() => {
        const d = document.querySelector('.notes-milk .md-live-details')
        const input = d?.querySelector('.md-live-details-title')
        return {
          title: input?.value ?? null,
          placeholder: input?.getAttribute('placeholder') ?? null,
          open: d?.hasAttribute('open') ?? null,
          body: d?.querySelector('.md-live-details-body')?.innerText ?? null,
          text: d?.innerText ?? ''
        }
      })()`)
      eq(inserted.title, '', '标题是空的，不是预置的「标题」')
      eq(inserted.placeholder, '标题', '空标题显示占位提示')
      eq(inserted.open, true, '新插入的折叠块展开着，能直接编辑')
      eq(inserted.body.trim(), '', '正文也是空的')
      const fresh = await untilBody(ctx, '<details')
      ok(!/标题|内容/.test(fresh.slice(fresh.indexOf('<details'))), '源码里没有预置文字')

      // 标题：直接打字，写回 summary。
      await ctx.typeText('端到端标题')
      let body = await untilBody(ctx, '<summary>端到端标题</summary>')
      includes(body, '<summary>端到端标题</summary>', '标题写进源码')

      // 回车进入正文，逐行输入；回车要能拆出新段落。
      await ctx.press('Enter')
      await ctx.typeText('第一行')
      body = await untilBody(ctx, '第一行')
      await ctx.press('Enter')
      await ctx.typeText('第二行')
      body = await untilBody(ctx, '第二行')
      const typed = await ctx.cdp.json(`(() => {
        const area = document.querySelector('.notes-milk .md-live-details .md-live-details-body')
        return area?.innerText ?? ''
      })()`)
      includes(typed, '第一行', '正文第一行显示出来')
      includes(typed, '第二行', '回车之后第二行显示出来')

      // 行内格式：选中正文里的字加粗（浮条走同一套命令）。
      await selectWords(ctx, '第二行')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-live-chrome .cm-selection-bubble:not([hidden])') !== null`,
        { message: '折叠块正文里选中文字也出浮条' }
      )
      await clickBubble(ctx, '加粗')
      body = await untilBody(ctx, '**第二**')
      let details = body.slice(body.indexOf('<details'), body.indexOf('</details>'))
      includes(details, '**第二**行', '加粗只作用在折叠块里的选区')

      // 块组件：光标回到正文段尾，插入代码块，围栏应落在 details 里面。
      await ctx.cdp.click(point.x, point.y)
      const tail = await ctx.cdp.json(clickScript('p', '第二行'))
      ok(tail !== null, '量到第二行')
      await ctx.cdp.click(tail.x, tail.y)
      await ctx.press('End')
      await clickToolbar(ctx, '代码块')
      body = await untilBody(ctx, '```')
      details = body.slice(body.indexOf('<details'), body.indexOf('</details>'))
      includes(details, '```', '代码块插进折叠块里面，而不是整段之后')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-milk .md-live-details .milkdown-code-block .cm-content') !== null`,
        { timeout: 15_000, message: '折叠块里画出代码块' }
      )
      const codePoint = await ctx.cdp.json(`(() => {
        const el = document.querySelector('.notes-milk .md-live-details .milkdown-code-block .cm-content')
        if (!el) return null
        const r = el.getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
      })()`)
      ok(codePoint !== null, '量到代码块编辑区')
      await ctx.cdp.click(codePoint.x, codePoint.y)
      await ctx.typeText('const x = 1')
      body = await untilBody(ctx, 'const x = 1')
      details = body.slice(body.indexOf('<details'), body.indexOf('</details>'))
      includes(details, 'const x = 1', '代码块里的文字写回 details 里面')

      // 预览档按源码同样画出这个折叠块，标题和正文都在。
      await ctx.setMode('preview')
      await ctx.cdp.waitFor(`document.querySelector('.notes-preview-body .md-details') !== null`, {
        message: '预览画出折叠块'
      })
      const preview = await ctx.cdp.json(`(() => {
        const d = document.querySelector('.notes-preview-body .md-details')
        return {
          title: d?.querySelector('.md-summary')?.innerText ?? '',
          text: d?.querySelector('.md-details-body')?.innerText ?? ''
        }
      })()`)
      includes(preview.title, '端到端标题', '预览里标题正确')
      includes(preview.text, '第一行', '预览里第一行还在')
      includes(preview.text, '第二行', '预览里第二行还在')
      includes(preview.text, 'const x = 1', '预览里代码块还在')

      // 切回实时档：标题还是可编辑的输入框。
      await ctx.setMode('live')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-milk .md-live-details-title')?.value === '端到端标题'`,
        { message: '切回来标题仍是那一行输入框' }
      )

      await ctx.waitSaved()
      const persisted = await ctx.savedBody()
      const span = persisted.slice(persisted.indexOf('<details'), persisted.indexOf('</details>'))
      includes(span, '<summary>端到端标题</summary>', '保存的文件里有标题')
      includes(span, '第一行', '保存的文件里有第一行')
      includes(span, '**第二**行', '保存的文件里有第二行')
      ok(
        span.indexOf('第一行') < span.indexOf('**第二**行') &&
          span.indexOf('**第二**行') < span.indexOf('```'),
        '保存的顺序还是先两行正文，再代码块'
      )
      includes(span, '```', '保存的文件里代码围栏在折叠块内')
      includes(span, 'const x = 1', '保存的文件里代码内容在折叠块内')
    }
  },

  {
    id: 'live/details-multi-enter',
    area: 'live',
    title: '实时档:折叠块正文里连按回车只加空段,不会多出新的折叠块',
    tags: ['live', 'details', 'enter'],
    fixture: ['# 折叠回车', '', '<details open>', '<summary>标题</summary>', '', '第一行。', '', '</details>', '', '后面。'].join(
      '\n'
    ),
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-live-details') !== null`, {
        message: '实时档挂上折叠块'
      })
      const point = await ctx.cdp.json(clickScript('p', '第一行。'))
      ok(point !== null, '量到折叠块正文')
      await ctx.cdp.click(point.x, point.y)
      await ctx.press('End')

      // 连按三次回车：应该得到三个空段，仍在这一个折叠块里面。
      for (let i = 0; i < 3; i += 1) {
        await ctx.press('Enter')
        await new Promise((resolve) => setTimeout(resolve, 120))
      }
      await ctx.typeText('尾巴')
      const body = await untilBody(ctx, '尾巴')
      const opens = body.match(/<details\b/g) ?? []
      const closes = body.match(/<\/details>/g) ?? []
      eq(opens.length, 1, `正文里只有一个 <details>\\n${body}`)
      eq(closes.length, 1, `正文里只有一个 </details>\\n${body}`)
      const span = body.slice(body.indexOf('<details'), body.indexOf('</details>'))
      includes(span, '第一行。', '原来的正文还在折叠块里')
      includes(span, '尾巴', `回车之后输入的字仍在折叠块里，实际正文:\n${body}`)
      const live = await ctx.cdp.eval(
        `document.querySelectorAll('.notes-milk .md-live-details').length`
      )
      eq(live, 1, '实时档里也只有一个折叠块')
    }
  },

  {
    id: 'live/details-toolbar-list',
    area: 'live',
    title: '实时档:折叠块正文里用底栏加列表能写回 details 里面,不是加不进去',
    tags: ['live', 'details', 'toolbar', 'list'],
    fixture: DETAILS_TOOLS_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-live-details') !== null`, {
        message: '实时档挂上折叠块'
      })
      const point = await ctx.cdp.json(clickScript('p', '待办一'))
      ok(point !== null, '量到折叠块正文')
      await ctx.cdp.click(point.x, point.y)
      await ctx.press('End')

      await ctx.toolbarGroup(1)
      await ctx.cdp.waitFor(`document.querySelector('.notes-list-picker') !== null`, {
        message: '列表选择器打开'
      })
      await ctx.cdp.eval(`document.querySelectorAll('.notes-list-picker button')[0]?.click()`)

      const body = await untilBody(ctx, '- 待办一')
      const details = body.slice(body.indexOf('<details'), body.indexOf('</details>'))
      includes(details, '- 待办一', '无序列表写进折叠块里面')

      // 再换成有序列表，仍应作用在同一行，而不是跑到 details 外面。
      await ctx.cdp.click(point.x, point.y)
      await ctx.press('End')
      await ctx.toolbarGroup(1)
      await ctx.cdp.waitFor(`document.querySelector('.notes-list-picker') !== null`, {
        message: '列表选择器再打开'
      })
      await ctx.cdp.eval(`document.querySelectorAll('.notes-list-picker button')[1]?.click()`)
      const ordered = await untilBody(ctx, '1. 待办一')
      const orderedDetails = ordered.slice(ordered.indexOf('<details'), ordered.indexOf('</details>'))
      includes(orderedDetails, '1. 待办一', '有序列表也写进折叠块里面')

      // 任务列表同样落在里面，不跑到 details 外面。
      await ctx.cdp.click(point.x, point.y)
      await ctx.press('End')
      await ctx.toolbarGroup(1)
      await ctx.cdp.waitFor(`document.querySelector('.notes-list-picker') !== null`, {
        message: '列表选择器第三次打开'
      })
      await ctx.cdp.eval(`document.querySelectorAll('.notes-list-picker button')[2]?.click()`)
      const task = await untilBody(ctx, '- [ ] 待办一')
      const taskDetails = task.slice(task.indexOf('<details'), task.indexOf('</details>'))
      includes(taskDetails, '- [ ] 待办一', '任务列表也写进折叠块里面')
    }
  },

  {
    id: 'live/toolbar-list-styles',
    area: 'live',
    title: '实时档底栏列表:无序 / 有序 / 任务三种样式都能加到当前行,画出来也是对应样子',
    tags: ['live', 'toolbar', 'list', 'task'],
    fixture: '# 列表样式\n\n普通文字。',
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .ProseMirror p') !== null`, {
        message: '实时档画好正文'
      })

      const pick = async (index) => {
        const point = await ctx.cdp.json(clickScript('p, li', '普通文字'))
        ok(point !== null, '量到当前行')
        await ctx.cdp.click(point.x, point.y)
        await ctx.press('End')
        await ctx.toolbarGroup(1)
        await ctx.cdp.waitFor(`document.querySelector('.notes-list-picker') !== null`, {
          message: '列表选择器打开'
        })
        // 用真鼠标点选项：mousedown 会先走 holdLive(保住选区)，和用户操作一致。
        const button = await ctx.cdp.json(`(() => {
          const el = document.querySelectorAll('.notes-list-picker button')[${index}]
          if (!el) return null
          const r = el.getBoundingClientRect()
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
        })()`)
        ok(button !== null, '量到列表样式按钮')
        await ctx.cdp.click(button.x, button.y)
      }

      // 无序
      await pick(0)
      let body = await untilBody(ctx, '- 普通文字。')
      includes(body, '- 普通文字。', '无序列表写回源码')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-milk .ProseMirror ul li .md-bullet') !== null ||
         document.querySelector('.notes-milk .ProseMirror ul li') !== null`,
        { timeout: 5_000, message: '实时档画成无序列表' }
      )

      // 有序
      await pick(1)
      body = await untilBody(ctx, '1. 普通文字。')
      includes(body, '1. 普通文字。', '有序列表写回源码')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .ProseMirror ol li') !== null`, {
        timeout: 5_000,
        message: '实时档画成有序列表'
      })

      // 任务
      await pick(2)
      body = await untilBody(ctx, '- [ ] 普通文字。')
      includes(body, '- [ ] 普通文字。', '任务列表写回源码')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .ProseMirror .md-task-box') !== null`, {
        timeout: 5_000,
        message: '实时档画出任务勾选框'
      })
    }
  },

  {
    id: 'live/details-toolbar-empty',
    area: 'live',
    title: '实时档:折叠块正文里新起一段就点列表,无序 / 有序 / 任务都能加到空段落上,不碰 details 标签',
    tags: ['live', 'details', 'toolbar', 'list', 'task'],
    fixture: DETAILS_TOOLS_DOC,
    async run(ctx) {
      const styles = [
        {
          index: 0,
          label: '无序',
          // 列表项里的空段落写零宽记号,这一项才算有内容,后面的块不会被空白行甩出去。
          line: /(^|\n)- \u200b(\n|$)/,
          dom: 'ul',
          want: '空段落变成一行 `- \u200b`'
        },
        {
          index: 1,
          label: '有序',
          line: /(^|\n)1\. \u200b(\n|$)/,
          dom: 'ol',
          want: '空段落变成一行 `1. \u200b`'
        },
        {
          index: 2,
          label: '任务',
          line: /(^|\n)-\s*\[ \]\s*(\n|$)/,
          dom: '.md-task-box',
          want: '空段落变成一行 `- [ ] `'
        }
      ]
      for (const style of styles) {
        await ctx.reset(DETAILS_TOOLS_DOC)
        await ctx.setMode('live')
        await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-live-details') !== null`, {
          message: `实时档挂上折叠块（${style.label}）`
        })
        const point = await ctx.cdp.json(clickScript('p', '待办一'))
        ok(point !== null, '量到折叠块正文')
        await ctx.cdp.click(point.x, point.y)
        await ctx.press('End')
        // 回车进新的一段，此时这一段在源码里还是一条空行。
        await ctx.press('Enter')

        await ctx.toolbarGroup(1)
        await ctx.cdp.waitFor(`document.querySelector('.notes-list-picker') !== null`, {
          message: '列表选择器打开'
        })
        await ctx.cdp.eval(
          `document.querySelectorAll('.notes-list-picker button')[${style.index}]?.click()`
        )
        await new Promise((resolve) => setTimeout(resolve, 600))

        const body = await ctx.body()
        includes(body, '<details open>', 'details 开标签还在')
        includes(body, '<summary>工具栏</summary>', 'summary 还在')
        includes(body, '</details>', 'details 闭标签还在')
        const details = body.slice(body.indexOf('<details'), body.indexOf('</details>'))
        ok(style.line.test(details), `${style.want}（实际 details:\n${details}）`)
        // 列表项应落在「待办一」之后，而不是跑到 details 外面或者 summary 前面。
        ok(
          details.indexOf('待办一') < details.search(style.line),
          `${style.label}的新行在正文里，不在 details 之外`
        )
        // `<br />` 是 Milkdown 空段落的占位，写进源码就成了字面 HTML。
        ok(!details.includes('<br'), `${style.label}写回的源码里没有 <br /> 占位`)

        // 实时档自己也要画成对应的样子，而不只是源码对。
        await ctx.cdp.waitFor(
          `(() => {
            const d = document.querySelector('.notes-milk .md-live-details')
            return d !== null && d.querySelector(${JSON.stringify(style.dom)}) !== null
          })()`,
          { timeout: 5_000, message: `实时档在折叠块里画出${style.label}列表` }
        )
        if (style.index === 2) {
          const checked = await ctx.cdp.eval(
            `document.querySelector('.notes-milk .md-live-details .md-task-box')?.getAttribute('aria-checked')`
          )
          eq(checked, 'false', '空任务项是未勾选状态')
        }
      }
    }
  },

  {
    id: 'live/details-toolbar-blocks',
    area: 'live',
    title: '实时档:折叠块正文里插代码块 / 分隔线 / 表格 / 嵌套折叠块都落在里面,光标也留在里面',
    tags: ['live', 'details', 'toolbar', 'block'],
    fixture: DETAILS_BLOCKS_DOC,
    async run(ctx) {
      const liveAt = async (text) => {
        await ctx.setMode('live')
        await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-live-details') !== null`, {
          message: '实时档挂上折叠块'
        })
        const point = await ctx.cdp.json(clickScript('p', text))
        ok(point !== null, `量到「${text}」`)
        await ctx.cdp.click(point.x, point.y)
        await ctx.press('End')
      }
      const detailsSpan = async () => {
        const body = await ctx.body()
        const from = body.indexOf('<details')
        return { body, span: body.slice(from, body.indexOf('</details>') + 10) }
      }
      // 源码里本来就有前言分隔线 `---`，不能拿整篇找。等 details 那一段里出现。
      const detailsUntil = async (needle) => {
        let span = ''
        for (let i = 0; i < 40; i += 1) {
          ;({ span } = await detailsSpan())
          if (span.includes(needle)) return span
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
        return span
      }

      // 代码块：围栏落在甲项和乙项之间；接着打字进代码块，不许跑到 details 外面。
      await liveAt('甲项')
      await clickToolbar(ctx, '代码块')
      await untilBody(ctx, '```')
      let { span } = await detailsSpan()
      ok(span.includes('```'), '代码围栏写进折叠块')
      ok(span.indexOf('甲项') < span.indexOf('```') && span.indexOf('```') < span.indexOf('乙项'), '围栏在甲项和乙项之间')
      // 代码块有自己的 CodeMirror，点进编辑区再打字（与源码档的点击一致）。
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-milk .md-live-details .milkdown-code-block .cm-content') !== null`,
        { timeout: 15_000, message: '折叠块里画出代码块' }
      )
      const codePoint = await ctx.cdp.json(`(() => {
        const el = document.querySelector('.notes-milk .md-live-details .milkdown-code-block .cm-content')
        if (!el) return null
        const r = el.getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
      })()`)
      ok(codePoint !== null, '量到代码块编辑区')
      await ctx.cdp.click(codePoint.x, codePoint.y)
      await ctx.typeText('const y = 2')
      await untilBody(ctx, 'const y = 2')
      ;({ span } = await detailsSpan())
      includes(span, 'const y = 2', '代码块里输入的字写回折叠块里面')

      // 分隔线：落在两块之间，光标留在 details 里面。
      await ctx.reset(DETAILS_BLOCKS_DOC)
      await liveAt('甲项')
      await clickToolbar(ctx, '分隔线')
      // Milkdown 序列化分隔线写成 `***`；两种都认。
      span = await detailsUntil('***')
      ok(span.includes('***') || span.includes('---'), '分隔线写进折叠块')
      const rule = span.includes('***') ? '***' : '---'
      ok(span.indexOf('甲项') < span.indexOf(rule) && span.indexOf(rule) < span.indexOf('乙项'), '分隔线在甲项和乙项之间')
      await ctx.typeText('续写')
      span = await detailsUntil('续写')
      includes(span, '续写', '分隔线之后输入的新段落仍在折叠块里面')

      // 表格：整张表落在 details 里面，光标之后接着能写。
      await ctx.reset(DETAILS_BLOCKS_DOC)
      await liveAt('甲项')
      await ctx.toolbarGroup(4)
      await ctx.cdp.waitFor(`document.querySelector('.notes-table-picker') !== null`, {
        message: '表格选择器打开'
      })
      await ctx.cdp.eval(`document.querySelector('.notes-table-cell[aria-label="3 × 3"]')?.click()`)
      span = await detailsUntil('| --- |')
      ok(span.includes('| --- |'), '表格写进折叠块')
      ok(span.indexOf('甲项') < span.indexOf('| --- |') && span.indexOf('| --- |') < span.indexOf('乙项'), '表格在甲项和乙项之间')
      await ctx.typeText('表后续写')
      span = await detailsUntil('表后续写')
      includes(span, '表后续写', '表格之后输入的新段落仍在折叠块里面')

      // 嵌套折叠块：从正文里再插一个，应该嵌在外层里面，而不是跑到外层后面。
      await ctx.reset(DETAILS_BLOCKS_DOC)
      await liveAt('甲项')
      await clickToolbar(ctx, '折叠块')
      await ctx.cdp.waitFor(
        `document.querySelectorAll('.notes-milk .md-live-details').length === 2`,
        { message: '第二个折叠块插进来' }
      )
      const nested = await ctx.cdp.json(`(() => {
        const outer = document.querySelector('.notes-milk .md-live-details')
        return { inside: outer?.querySelectorAll('.md-live-details').length ?? 0 }
      })()`)
      eq(nested.inside, 1, '第二个折叠块嵌在外层折叠块里面')
    }
  },

  {
    id: 'live/details-toolbar-format',
    area: 'live',
    title: '实时档:折叠块正文里逐颗验证底栏——标题 / 引用 / 高亮 / 上下标 / 链接 / 行内代码 / 缩进 / 图片 / 对齐',
    tags: ['live', 'details', 'toolbar'],
    fixture: DETAILS_BLOCKS_DOC,
    async run(ctx) {
      const setup = async () => {
        await ctx.reset(DETAILS_BLOCKS_DOC)
        await ctx.setMode('live')
        await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-live-details') !== null`, {
          message: '实时档挂上折叠块'
        })
        const point = await ctx.cdp.json(clickScript('p', '甲项'))
        ok(point !== null, '量到折叠块正文')
        await ctx.cdp.click(point.x, point.y)
        await ctx.press('End')
      }
      const details = async (test) => {
        const match = typeof test === 'function' ? test : (span) => span.includes(test)
        let span = ''
        for (let i = 0; i < 40; i += 1) {
          const body = await ctx.body()
          span = body.slice(body.indexOf('<details'), body.indexOf('</details>') + 10)
          if (match(span)) return span
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
        return span
      }

      // 标题
      await setup()
      await ctx.toolbarGroup(0)
      await ctx.cdp.waitFor(`document.querySelector('.notes-heading-picker') !== null`, {
        message: '标题选择器打开'
      })
      await ctx.cdp.eval(`document.querySelectorAll('.notes-heading-picker button')[1]?.click()`)
      includes(await details('## 甲项'), '## 甲项', 'H2 写在折叠块里面')

      // 普通引用
      await setup()
      await ctx.toolbarGroup(3)
      await ctx.cdp.waitFor(`document.querySelector('.notes-quote-picker') !== null`, {
        message: '引用选择器打开'
      })
      await ctx.cdp.eval(`document.querySelectorAll('.notes-quote-picker button')[0]?.click()`)
      includes(await details('> 甲项'), '> 甲项', '普通引用写在折叠块里面')

      // 提示块
      await setup()
      await ctx.toolbarGroup(3)
      await ctx.cdp.waitFor(`document.querySelector('.notes-quote-picker') !== null`, {
        message: '引用选择器打开'
      })
      await ctx.cdp.eval(`document.querySelectorAll('.notes-quote-picker button')[1]?.click()`)
      includes(await details('> [!NOTE]'), '> [!NOTE]', '提示块写在折叠块里面')

      // 高亮 / 下标 / 上标 / 链接 / 行内代码：都是对选区套记号。
      for (const [label, needle] of [
        ['高亮', '==甲'],
        ['下标', '~甲'],
        ['上标', '^甲'],
        ['链接', '[甲项](https://)'],
        ['行内代码', '`甲']
      ]) {
        await setup()
        await selectWords(ctx, '甲项')
        await clickToolbar(ctx, label)
        includes(await details(needle), needle, `${label}写在折叠块里面`)
      }

      // 缩进：折叠块里本来就有两项列表，把第二项缩进到第一项下面。
      await ctx.reset(DETAILS_LIST_DOC)
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-live-details') !== null`, {
        message: '实时档挂上折叠块'
      })
      const second = await ctx.cdp.json(clickScript('li', '乙项'))
      ok(second !== null, '量到列表第二项')
      await ctx.cdp.click(second.x, second.y)
      await ctx.press('End')
      await clickToolbar(ctx, '增加缩进')
      // 标记会按 Milkdown 的写法归一成 `*`，缩进层级才是要验的东西。
      const nested = await details((span) => /(^|\n)[ \t]+[-*+] 乙项/.test(span))
      ok(/(^|\n)[ \t]+[-*+] 乙项/.test(nested), `列表缩进写在折叠块里面 ${JSON.stringify(nested)}`)
      await clickToolbar(ctx, '减少缩进')
      const top = await details((span) => /(^|\n)[-*+] 乙项/.test(span))
      ok(/(^|\n)[-*+] 乙项/.test(top), `再减少缩进回到顶层 ${JSON.stringify(top)}`)

      // 图片：走图片浮层的链接输入。
      await setup()
      await ctx.toolbarGroup(2)
      await ctx.cdp.waitFor(`document.querySelector('.notes-image-picker') !== null`, {
        message: '图片浮层打开'
      })
      await ctx.typeText('https://example.com/details.png')
      await ctx.cdp.eval(`document.querySelector('.notes-image-insert')?.click()`)
      includes(
        await details('details.png'),
        'details.png',
        '图片写在折叠块里面'
      )

      // 对齐：居中包一层 div，左右标签都留在 details 里面。
      await setup()
      await ctx.cdp.eval(
        `[...document.querySelectorAll('.notes-toolbar button')].find((el) => (el.getAttribute('aria-label') ?? '').startsWith('居中对齐'))?.click()`
      )
      includes(await details('<div align="center">'), '<div align="center">', '居中对齐写在折叠块里面')
    }
  },

  {
    id: 'live/details-toolbar-embed',
    area: 'live',
    title: '实时档:折叠块正文里插入网页嵌入,并能就地点铅笔改地址',
    tags: ['live', 'details', 'toolbar', 'embed'],
    fixture: DETAILS_BLOCKS_DOC,
    async run(ctx) {
      const details = async (test) => {
        const match = typeof test === 'function' ? test : (span) => span.includes(test)
        let span = ''
        for (let i = 0; i < 40; i += 1) {
          const body = await ctx.body()
          span = body.slice(body.indexOf('<details'), body.indexOf('</details>') + 10)
          if (match(span)) return span
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
        return span
      }

      await ctx.reset(DETAILS_BLOCKS_DOC)
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-live-details') !== null`, {
        message: '实时档挂上折叠块'
      })
      const point = await ctx.cdp.json(clickScript('p', '甲项'))
      ok(point !== null, '量到折叠块正文')
      await ctx.cdp.click(point.x, point.y)
      await ctx.press('End')

      await clickToolbar(ctx, '嵌入网页')
      await ctx.cdp.waitFor(`document.querySelector('.embed-box') !== null`, {
        message: '嵌入对话框打开'
      })
      await ctx.cdp.eval(`document.querySelector('.embed-input')?.focus()`)
      await ctx.typeText('assets/inside-page.html')
      await ctx.cdp.eval(`document.querySelector('.embed-box .modal-footer .d-btn.accent')?.click()`)

      const inserted = await details(
        (span) => span.includes('assets/inside-page.html') && span.includes('```embed')
      )
      includes(inserted, 'assets/inside-page.html', '嵌入写在折叠块里面')
      includes(inserted, '乙项', '插入嵌入后折叠块里的其它段落还在')

      await ctx.cdp.waitFor(
        `document.querySelector('.notes-milk .md-live-details .md-embed-edit') !== null`,
        { timeout: 10_000, message: '折叠块里的嵌入画出来且可编辑' }
      )
      await ctx.cdp.eval(`document.querySelector('.notes-milk .md-live-details .md-embed-edit')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('.embed-box') !== null`, {
        message: '编辑嵌入对话框打开'
      })
      eq(
        await ctx.cdp.eval(`document.querySelector('.embed-input')?.value`),
        'assets/inside-page.html',
        '带回折叠块里那个嵌入的地址'
      )
      await ctx.cdp.eval(`(() => {
        const input = document.querySelector('.embed-input')
        input?.focus()
        input?.select()
      })()`)
      await ctx.typeText('assets/inside-edited.html')
      eq(
        await ctx.cdp.eval(`document.querySelector('.embed-input')?.value`),
        'assets/inside-edited.html',
        '输入框里是新地址'
      )
      await ctx.cdp.eval(`document.querySelector('.embed-box .modal-footer .d-btn.accent')?.click()`)

      const edited = await details((span) => span.includes('assets/inside-edited.html'))
      includes(edited, 'assets/inside-edited.html', '折叠块里的嵌入地址改成功')
      ok(!edited.includes('inside-page.html'), `旧地址不再出现:${JSON.stringify(edited)}`)
      includes(edited, '乙项', '改完嵌入后折叠块里的其它段落还在')
      includes(edited, '</details>', '折叠块闭合标签还在')
    }
  },

  {
    id: 'live/align-block',
    area: 'live',
    title: '实时档:对齐包裹块按预览的画法居中,标签行不露出来,几何与预览一致',
    tags: ['live', 'align'],
    fixture: ALIGN_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-live-html .md-align') !== null`, {
        message: '实时档画出对齐块'
      })
      const live = await ctx.cdp.json(`(() => {
        const align = document.querySelector('.notes-milk .md-live-html .md-align')
        const r = align?.getBoundingClientRect()
        const column = [...document.querySelectorAll('.notes-milk .ProseMirror > p.md-p')]
          .find((p) => (p.innerText ?? '').includes('普通的一段。'))
        return {
          exists: align !== null,
          align: align === null ? '' : getComputedStyle(align).textAlign,
          text: align?.innerText ?? '',
          visible: document.querySelector('.notes-milk .md-live-html')?.innerText ?? '',
          rect: r === null ? null : { x: r.x, w: r.width, h: r.height },
          columnWidth: column?.getBoundingClientRect().width ?? -1
        }
      })()`)
      ok(live.exists, '对齐块画出来了')
      eq(live.align, 'center', '按 align=center 居中')
      includes(live.text, '居中的一段。', '对齐块里是排好的正文')
      ok(!live.visible.includes('<div'), '对齐标签行不露出来')

      // 对齐块要和同一档里的普通段落同宽（撑满正文栏）。不跨档比宽度：
      // 短文档时预览可能没有滚动条、实时档有，栏宽会差一个滚动条。
      ok(
        Math.abs(live.columnWidth - live.rect.w) <= 1,
        `实时档对齐块与正文同宽(段落 ${live.columnWidth.toFixed(1)} / 对齐 ${live.rect.w.toFixed(1)})`
      )

      await ctx.setMode('preview')
      const preview = await ctx.cdp.json(`(() => {
        const align = document.querySelector('.notes-preview-body .md-align')
        const r = align?.getBoundingClientRect()
        const column = [...document.querySelectorAll('.notes-preview-body > p.md-p')]
          .find((p) => (p.innerText ?? '').includes('普通的一段。'))
        return {
          align: align === null ? '' : getComputedStyle(align).textAlign,
          rect: r === null ? null : { x: r.x, w: r.width, h: r.height },
          columnWidth: column?.getBoundingClientRect().width ?? -1
        }
      })()`)
      eq(preview.align, 'center', '预览也是居中')
      ok(preview.rect !== null && live.rect !== null, '两边都量到对齐块')
      ok(
        Math.abs(preview.columnWidth - preview.rect.w) <= 1,
        `预览对齐块与正文同宽(段落 ${preview.columnWidth.toFixed(1)} / 对齐 ${preview.rect.w.toFixed(1)})`
      )
      ok(
        Math.abs(preview.rect.h - live.rect.h) <= 1,
        `对齐块高度一致(预览 ${preview.rect.h.toFixed(1)} / 实时 ${live.rect.h.toFixed(1)})`
      )
    }
  },

  {
    id: 'live/align-edit',
    area: 'live',
    title: '实时档:对齐块右上角的铅笔能改里面的正文,开闭标签与方向保持不变',
    tags: ['live', 'align'],
    fixture: ALIGN_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-milk .md-live-html .md-align > .md-block-edit') !== null`,
        { timeout: 15_000, message: '对齐块画出来且可编辑' }
      )
      await ctx.cdp.eval(
        `document.querySelector('.notes-milk .md-live-html .md-align > .md-block-edit')?.click()`
      )
      await ctx.cdp.waitFor(`document.querySelector('#alignDialog.open') !== null`, {
        message: '对齐正文编辑框打开'
      })
      eq(
        await ctx.cdp.eval(`document.querySelector('.align-box .align-input')?.value`),
        '居中的一段。',
        '带回标签之间的正文'
      )
      await ctx.cdp.eval(`(() => {
        const area = document.querySelector('.align-box .align-input')
        area?.focus()
        area?.select()
      })()`)
      await ctx.typeText('改过之后的一段。')
      await ctx.cdp.eval(`document.querySelector('.align-box .modal-footer .d-btn.accent')?.click()`)

      const body = await untilBodyWhere(ctx, (source) => source.includes('改过之后的一段。'))
      includes(body, '<div align="center">', '开标签原样保留')
      includes(body, '</div>', '闭标签原样保留')
      ok(!body.includes('居中的一段。'), `旧正文不再出现:${body}`)
      includes(body, '普通的一段。', '对齐块之后的段落还在')

      await ctx.cdp.waitFor(
        `(document.querySelector('.notes-milk .md-live-html .md-align')?.innerText ?? '').includes('改过之后的一段。')`,
        { timeout: 5_000, message: '实时档重画成新正文' }
      )
    }
  },

  {
    id: 'live/image-lightbox',
    area: 'live',
    title: '实时档:双击图片打开全屏查看,标题用图片别名,Esc 关闭',
    tags: ['live', 'media', 'image'],
    fixture: IMAGE_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-milk .md-live-media img.md-img')?.complete === true`,
        { timeout: 10_000, message: '图片加载完成' }
      )
      // 单击现在是选中模块；查看大图改成双击。
      await ctx.doubleClick('.notes-milk .md-live-media img.md-img')
      await ctx.cdp.waitFor(`document.querySelector('.lightbox') !== null`, { message: '打开全屏查看' })
      const title = await ctx.cdp.eval(`document.querySelector('.lightbox .lightbox-title')?.textContent ?? ''`)
      includes(title, '示意图', '全屏标题用图片别名')
      ok(
        await ctx.cdp.eval(`document.querySelector('.lightbox img.lightbox-img') !== null`),
        '全屏里是这张图'
      )
      await ctx.press('Escape')
      await ctx.cdp.waitFor(`document.querySelector('.lightbox') === null`, { message: 'Esc 关闭' })
    }
  },

  {
    id: 'live/image-resize',
    area: 'live',
    title: '实时档:图片的缩放角柄和预览一样,拖它改宽后写回 alt',
    tags: ['live', 'media', 'image', 'resize'],
    fixture: IMAGE_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-milk .md-live-media img.md-img')?.complete === true`,
        { timeout: 10_000, message: '图片加载完成' }
      )
      const box = '.notes-milk .md-live-media .md-media-box[data-kind="image"]'
      await reveal(ctx, box)
      await parkPointer(ctx)
      const spec = { handleIn: box, anchor: box }
      const start = await geometry(ctx, spec)
      ok(start !== null, '找到实时档图片的缩放角柄')
      eq(start.opacity, '0', '未悬停时角柄不可见')

      const hovered = await moveToHandle(ctx, spec)
      ok(
        Math.abs(hovered.handle.right - (hovered.anchor.right + 10)) <= 2 &&
          Math.abs(hovered.handle.bottom - (hovered.anchor.bottom + 10)) <= 2,
        '角柄贴着图片右下角'
      )

      const before = await ctx.cdp.json(
        `document.querySelector(${JSON.stringify(box)}).getBoundingClientRect().width`
      )
      const { end } = await dragHandle(ctx, spec, -60, 0)
      ok(
        end.anchor.width < before - 30,
        `拖动后图片变窄:${before.toFixed(1)} → ${end.anchor.width.toFixed(1)}`
      )

      const body = await untilBodyWhere(ctx, (source) => /!\[示意图\|\d+\]\(assets\/sample\.png\)/.test(source))
      const m = /!\[示意图\|(\d+)\]\(assets\/sample\.png\)/.exec(body)
      ok(m !== null, `宽度应写回图片 alt,实际正文:\n${body}`)
      ok(
        Math.abs(Number(m[1]) - end.anchor.width) <= 2,
        `写回的宽度应与渲染宽度一致(写回 ${m[1]},渲染 ${end.anchor.width.toFixed(1)})`
      )
    }
  },

  {
    id: 'live/inline-image-resize',
    area: 'live',
    title: '实时档:夹在文字中间的图片也有媒体盒子和缩放角柄,拖完写回 alt',
    tags: ['live', 'media', 'image', 'resize'],
    fixture: ['# 行内图片', '', '文字后面紧随一张图。![](assets/sample.png)收尾。'].join('\n'),
    async run(ctx) {
      await ctx.setMode('live')
      // 图夹在段落文字里:以前只有「整段只是一张图」的段落才换成媒体盒子,
      // 行内图就是一颗裸 <img>,没有描边也没有角柄。
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-milk .ProseMirror p.md-p .md-media-box[data-kind="image"] img.md-img')?.complete === true`,
        { timeout: 10_000, message: '行内图片带着媒体盒子加载完成' }
      )
      ok(
        await ctx.cdp.eval(`(() => {
          const img = document.querySelector('.notes-milk .ProseMirror p.md-p .md-media-box[data-kind="image"] img.md-img')
          const p = img?.closest('p')
          return (p?.textContent ?? '').includes('文字后面紧随一张图。') &&
            (p?.textContent ?? '').includes('收尾。')
        })()`),
        '图片仍在原来的段落里,没有把整段拆成三块'
      )

      const box = '.notes-milk .ProseMirror p.md-p .md-media-box[data-kind="image"]'
      await reveal(ctx, box)
      await parkPointer(ctx)
      const spec = { handleIn: box, anchor: box }
      const start = await geometry(ctx, spec)
      ok(start !== null, '行内图片也有缩放角柄')
      eq(start.opacity, '0', '未悬停时角柄不可见')

      const hovered = await moveToHandle(ctx, spec)
      eq(hovered.opacity, '1', '悬停后角柄显形')

      const before = await ctx.cdp.json(
        `document.querySelector(${JSON.stringify(box)}).getBoundingClientRect().width`
      )
      const { end } = await dragHandle(ctx, spec, -60, 0)
      ok(
        end.anchor.width < before - 30,
        `拖动后行内图片变窄:${before.toFixed(1)} → ${end.anchor.width.toFixed(1)}`
      )

      const body = await untilBodyWhere(ctx, (source) =>
        /文字后面紧随一张图。!\[\|\d+\]\(assets\/sample\.png\)收尾。/.test(source)
      )
      const m = /文字后面紧随一张图。!\[\|(\d+)\]\(assets\/sample\.png\)收尾。/.exec(body)
      ok(m !== null, `宽度写回行内图片的 alt,文字原样留在两侧,实际正文:\n${body}`)
      ok(
        Math.abs(Number(m[1]) - end.anchor.width) <= 2,
        `写回宽度与渲染宽度一致(写回 ${m[1]},渲染 ${end.anchor.width.toFixed(1)})`
      )
    }
  },

  {
    id: 'live/styled-table',
    area: 'live',
    title: '实时档:带多行样式注释的表格按预览画出来,注释本身不露字,拖宽与双击改格子都只写回这一段,不吞掉整篇',
    tags: ['live', 'table'],
    fixture: FENCED_TABLE_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      const block = '.notes-milk .md-live-table .md-table-block'
      await ctx.cdp.waitFor(`document.querySelector('${block}') !== null`, {
        message: '实时档画出带样式的表格'
      })
      ok(
        await ctx.cdp.eval(
          `document.querySelector('.notes-milk .md-live-table .md-table-scope > .md-table-block') !== null`
        ),
        '样式注释生效:表格被 .md-table-scope 包着'
      )
      ok(
        !(await ctx.cdp.eval(`document.querySelector('.notes-milk .ProseMirror').innerText.includes('<!-- table:')`)),
        '样式注释本身不出现在正文里'
      )

      // 拖角柄改宽 → 写进表头上方的样式注释
      await reveal(ctx, block)
      await parkPointer(ctx)
      const spec = { handleIn: block, anchor: `${block} .md-table` }
      ok((await geometry(ctx, spec)) !== null, '找到表格的缩放角柄')
      const { end } = await dragHandle(ctx, spec, -60, 0)
      const resized = await untilBodyWhere(ctx, (source) => /^  width=\d+$/m.test(source))
      const mw = /^  width=(\d+)$/m.exec(resized)
      ok(mw !== null, `表格宽度应写回多行样式注释,实际正文:\n${resized}`)
      ok(
        Math.abs(Number(mw[1]) - end.anchor.width) <= 2,
        `写回的宽度应与渲染宽度一致(写回 ${mw[1]},渲染 ${end.anchor.width.toFixed(1)})`
      )
      includes(resized, '<!-- table:', '写完仍是多行注释开头')
      includes(resized, '  border=thin', '原有选项没被抹掉,也没被压回单行')
      includes(resized, '# 表格样式', '拖宽后标题还在')
      includes(resized, '表格后面的段落。', '拖宽后后面的段落还在')

      // 双击格子改内容 → 整段重排后换回同一位置
      await ctx.doubleClick(`${block} .md-table td`)
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-milk .md-live-table textarea.md-cell-input') !== null`,
        { message: '格子进入编辑' }
      )
      await ctx.cdp.waitFor(
        `document.activeElement?.classList.contains('md-cell-input') === true`,
        { message: '格子编辑器拿到焦点' }
      )
      // 光标现在按落点放；本用例只验写回，先把光标钉到单行内容的末尾再接着写。
      await ctx.press('End')
      await ctx.typeText('改')
      await ctx.press('Enter', 4)
      const edited = await untilBodyWhere(ctx, (source) => source.includes('甲改'))
      includes(edited, '甲改', '格子内容写回')
      ok(/^\|\s*甲改\s*\|\s*乙\s*\|$/m.test(edited), `改过的格子写回，另一格还在，实际正文:\n${edited}`)
      includes(edited, '# 表格样式', '改格子后标题还在')
      includes(edited, '表格后面的段落。', '改格子后后面的段落还在')
    }
  },

  {
    id: 'live/table-style-comment-gap',
    area: 'live',
    title: '实时档:注释和表头隔了空行,表格样式照样生效;样式注释与普通 HTML 注释都不露字(预览同口径)',
    tags: ['live', 'table'],
    fixture: GAPPED_TABLE_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-milk .md-live-table .md-table-scope > .md-table-block') !== null`,
        { message: '隔空行的样式注释也生效' }
      )
      const shown = await ctx.cdp.eval(
        `document.querySelector('.notes-milk .ProseMirror').innerText`
      )
      ok(!shown.includes('<!--'), `实时档不露 HTML 注释，实际正文:\n${shown}`)
      ok(!shown.includes('table:'), `实时档不露样式注释内容，实际正文:\n${shown}`)

      await ctx.setMode('preview')
      await ctx.cdp.waitFor(`document.querySelector('.notes-preview-body') !== null`, {
        message: '预览画好'
      })
      const preview = await ctx.previewText()
      ok(!preview.includes('<!--'), `预览不露 HTML 注释，实际正文:\n${preview}`)
      ok(!preview.includes('table:'), `预览不露样式注释内容，实际正文:\n${preview}`)
      eq(
        await ctx.cdp.eval(
          `document.querySelectorAll('.notes-preview-body .md-table-scope > .md-table-block').length`
        ),
        1,
        '预览也给隔空行的那张表套上了样式'
      )
      includes(preview, '表格后面的段落。', '注释后面的段落还在')
    }
  },

  {
    id: 'live/fenced-diagram',
    area: 'live',
    title: '实时档:图表围栏按预览画出来,拖角柄改宽写回围栏的 width=,不吞掉整篇',
    tags: ['live', 'diagram'],
    fixture: FENCED_DIAGRAM_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      const diagram = '.notes-milk .md-live-fence .md-diagram'
      await ctx.cdp.waitFor(`document.querySelector('${diagram}')?.querySelector('.md-mermaid svg') !== null`, {
        timeout: 15_000,
        message: '实时档图表渲染出 SVG'
      })
      await reveal(ctx, diagram)
      await parkPointer(ctx)
      const spec = { handleIn: diagram, anchor: diagram }
      ok((await geometry(ctx, spec)) !== null, '找到图表的缩放角柄')
      const { end } = await dragHandle(ctx, spec, -40, 0)
      const body = await untilBodyWhere(ctx, (source) => /^```mermaid width=\d+$/m.test(source))
      const m = /^```mermaid width=(\d+)$/m.exec(body)
      ok(m !== null, `图表宽度应写回围栏信息串,实际正文:\n${body}`)
      ok(
        Math.abs(Number(m[1]) - end.anchor.width) <= 2,
        `写回的宽度应与渲染宽度一致(写回 ${m[1]},渲染 ${end.anchor.width.toFixed(1)})`
      )
      includes(body, '# 图表', '拖宽后标题还在')
      includes(body, '图表后面的段落。', '拖宽后后面的段落还在')
    }
  },

  {
    id: 'live/diagram-edit',
    area: 'live',
    title: '实时档:图表右上角的铅笔能改 Mermaid 源码,写回同一段围栏',
    tags: ['live', 'diagram'],
    fixture: FENCED_DIAGRAM_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      const diagram = '.notes-milk .md-live-fence .md-diagram'
      await ctx.cdp.waitFor(`document.querySelector('${diagram}')?.querySelector('.md-mermaid svg') !== null`, {
        timeout: 15_000,
        message: '实时档图表渲染出 SVG'
      })
      await reveal(ctx, diagram)
      await parkPointer(ctx)
      const clicked = await ctx.cdp.eval(`(() => {
        const tools = document.querySelector('${diagram} .md-mermaid-tools')
        const button = tools?.lastElementChild
        if (button === undefined || button === null) return false
        button.click()
        return true
      })()`)
      ok(clicked, '图表工具条上有编辑按钮')
      await ctx.cdp.waitFor(`document.querySelector('#diagramDialog.open') !== null`, {
        message: '图表编辑框打开'
      })
      includes(
        await ctx.cdp.eval(`document.querySelector('#diagramDialog .diagram-src')?.value ?? ''`),
        'flowchart LR',
        '带回图表源码'
      )
      await ctx.cdp.eval(`(() => {
        const area = document.querySelector('#diagramDialog .diagram-src')
        area?.focus()
        area?.select()
      })()`)
      await ctx.typeText('flowchart TD\n  A --> C')
      await ctx.cdp.eval(`document.querySelector('#diagramDialog .diagram-box .modal-footer .d-btn.accent')?.click()`)

      const body = await untilBodyWhere(ctx, (source) => source.includes('A --> C'))
      includes(body, '```mermaid\nflowchart TD\n  A --> C\n```', '写回同一段围栏')
      includes(body, '# 图表', '改完标题还在')
      includes(body, '图表后面的段落。', '改完后面的段落还在')

      await ctx.cdp.waitFor(
        `document.querySelector('${diagram}')?.querySelector('.md-mermaid svg') !== null`,
        { timeout: 5_000, message: '实时档重画成新图表' }
      )
    }
  },

  {
    id: 'live/embed-resize',
    area: 'live',
    title: '实时档:网页嵌入按预览画出来,拖角柄改宽高写回围栏里的 width: / height: 行',
    tags: ['live', 'media', 'embed'],
    fixture: EMBED_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      const box = '.notes-milk .md-live-fence .md-media-box[data-kind="embed"]'
      const card = '.notes-milk .md-live-fence .md-embed'
      await ctx.cdp.waitFor(`document.querySelector('${box}')?.querySelector('iframe.md-embed-frame') !== null`, {
        timeout: 10_000,
        message: '实时档嵌入渲染'
      })
      await reveal(ctx, card)
      await parkPointer(ctx)
      const startBox = await geometry(ctx, { handleIn: box, anchor: box })
      ok(startBox !== null, '量到嵌入盒子')

      const spec = { handleIn: box, anchor: card }
      const { end } = await dragHandle(ctx, spec, -120, 40)
      ok(
        end.anchor.width < startBox.anchor.width - 60 && end.anchor.height > startBox.anchor.height + 20,
        `拖动后嵌入变窄变高:${startBox.anchor.width.toFixed(1)}×${startBox.anchor.height.toFixed(1)} → ${end.anchor.width.toFixed(1)}×${end.anchor.height.toFixed(1)}`
      )

      const body = await untilBodyWhere(
        ctx,
        (source) => /^width: \d+$/m.test(source) && /^height: \d+$/m.test(source)
      )
      const mw = /^width: (\d+)$/m.exec(body)
      const mh = /^height: (\d+)$/m.exec(body)
      ok(mw !== null && mh !== null, `宽高应写进围栏,实际正文:\n${body}`)
      ok(
        Math.abs(Number(mw[1]) - (startBox.anchor.width - 120)) <= 2,
        `写回的宽应等于拖后的宽(写回 ${mw[1]},期望 ${(startBox.anchor.width - 120).toFixed(1)})`
      )
      ok(
        Math.abs(Number(mh[1]) - (startBox.anchor.height + 40)) <= 2,
        `写回的高应等于拖后的高(写回 ${mh[1]},期望 ${(startBox.anchor.height + 40).toFixed(1)})`
      )
      includes(body, '# 嵌入', '拖完标题还在')
      includes(body, '嵌入后面的段落。', '拖完后面的段落还在')
    }
  },

  {
    id: 'live/embed-edit',
    area: 'live',
    title: '实时档:嵌入地址栏上的铅笔能改地址与高度,写回同一段围栏,前后内容不动',
    tags: ['live', 'media', 'embed'],
    fixture: EMBED_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      const edit = '.notes-milk .md-live-fence .md-embed-edit'
      await ctx.cdp.waitFor(`document.querySelector('${edit}') !== null`, {
        timeout: 10_000,
        message: '实时档嵌入有编辑按钮'
      })
      await ctx.cdp.eval(`document.querySelector('${edit}')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('.embed-box') !== null`, {
        message: '编辑嵌入对话框打开'
      })
      const initial = await ctx.cdp.json(`(() => {
        const box = document.querySelector('.embed-box')
        return {
          title: box?.querySelector('.modal-title')?.textContent ?? '',
          url: document.querySelector('.embed-input')?.value ?? '',
          active: [...(box?.querySelectorAll('.embed-height.active') ?? [])].map((b) => b.textContent ?? '')
        }
      })()`)
      includes(initial.title, '编辑嵌入网页', '对话框标题是编辑')
      eq(initial.url, 'assets/sample-page.html', '带回当前地址')
      ok(
        initial.active.some((text) => text.includes('200px')),
        `带回当前高度(实际 ${JSON.stringify(initial.active)})`
      )

      await ctx.cdp.eval(`(() => {
        const input = document.querySelector('.embed-input')
        input?.focus()
        input?.select()
      })()`)
      await ctx.typeText('assets/edited-page.html')
      await ctx.cdp.eval(`(() => {
        const btn = [...document.querySelectorAll('.embed-box .embed-height')]
          .find((el) => (el.textContent ?? '').includes('520px'))
        btn?.click()
      })()`)
      await ctx.cdp.eval(`document.querySelector('.embed-box .modal-footer .d-btn.accent')?.click()`)

      const body = await untilBodyWhere(
        ctx,
        (source) => source.includes('assets/edited-page.html') && /^height: 520$/m.test(source)
      )
      includes(body, '```embed\nassets/edited-page.html\nheight: 520\n```', '地址与高度写回同一段围栏')
      ok(!body.includes('assets/sample-page.html'), `旧地址不再出现:${body}`)
      includes(body, '# 嵌入', '改完标题还在')
      includes(body, '嵌入后面的段落。', '改完后面的段落还在')

      await ctx.cdp.waitFor(
        `(() => {
          const card = document.querySelector('.notes-milk .md-live-fence .md-embed-url')
          const frame = document.querySelector('.notes-milk .md-live-fence iframe.md-embed-frame')
          return (card?.textContent ?? '').includes('edited-page.html') && (frame?.getAttribute('src') ?? '').includes('edited-page.html')
        })()`,
        { timeout: 5_000, message: '实时档重画成新地址' }
      )
    }
  },

  {
    id: 'live/embed-bar-actions-look',
    area: 'live',
    title: '实时档:地址栏「在浏览器打开」「编辑嵌入」是两个小方块按钮 —— 有命中区、平时有底色,悬停提亮',
    tags: ['live', 'media', 'embed'],
    fixture: EMBED_LINKS_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      const open = '.notes-milk .md-live-fence .md-embed-open'
      const edit = '.notes-milk .md-live-fence .md-embed-edit'
      await ctx.cdp.waitFor(
        `document.querySelector('${open}') !== null && document.querySelector('${edit}') !== null`,
        { timeout: 10_000, message: '地址栏的两个按钮都画出来' }
      )
      await reveal(ctx, '.notes-milk .md-live-fence .md-embed')
      await parkPointer(ctx)
      const look = await ctx.cdp.json(`(() => {
        const read = (sel) => {
          const el = document.querySelector(sel)
          const cs = getComputedStyle(el)
          const r = el.getBoundingClientRect()
          return {
            inActions: el.parentElement?.classList.contains('md-embed-actions') === true,
            w: r.width,
            h: r.height,
            radius: cs.borderTopLeftRadius,
            bg: cs.backgroundColor,
            color: cs.color,
            cursor: cs.cursor
          }
        }
        return { open: read('${open}'), edit: read('${edit}') }
      })()`)
      for (const [name, info] of [
        ['打开', look.open],
        ['编辑', look.edit]
      ]) {
        ok(info.inActions, `${name}按钮在地址栏的动作组里`)
        eq([info.w, info.h], [22, 20], `${name}按钮的命中区是 22×20（不是一个字形大）`)
        eq(info.radius, '6px', `${name}按钮是小圆角方块`)
        ok(
          info.bg !== 'rgba(0, 0, 0, 0)',
          `${name}按钮平时就有底色,读得出是按钮（${info.bg}）`
        )
        eq(info.cursor, 'pointer', `${name}按钮是手型光标`)
      }
      // 悬停:底色提亮一档、图标提到正文色(Crepe 的 `button` reset 不能再把它压回裸图标)
      const center = await centerOf(ctx, edit)
      await ctx.cdp.mouse('mouseMoved', center.x, center.y, {
        button: 'none',
        buttons: 0,
        clickCount: 0
      })
      await sleep(250)
      const hovered = await ctx.cdp.json(`(() => {
        const cs = getComputedStyle(document.querySelector('${edit}'))
        return { bg: cs.backgroundColor, color: cs.color }
      })()`)
      ok(hovered.bg !== look.edit.bg, `悬停后底色更亮（${look.edit.bg} → ${hovered.bg}）`)
      ok(hovered.color !== look.edit.color, `悬停后图标提亮（${look.edit.color} → ${hovered.color}）`)
    }
  },

  {
    id: 'live/math-edit',
    area: 'live',
    title: '实时档:块级公式(```math 与 $$ 块)右上角的铅笔能改 TeX,写回同一段',
    tags: ['live', 'math'],
    fixture: MATH_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(
        `document.querySelectorAll('.notes-milk .md-live-fence .md-math-block .md-block-edit').length >= 2`,
        { timeout: 15_000, message: '两段公式都画出来且可编辑' }
      )

      // ```math 围栏
      await ctx.cdp.eval(
        `document.querySelectorAll('.notes-milk .md-live-fence .md-math-block .md-block-edit')[0]?.click()`
      )
      await ctx.cdp.waitFor(`document.querySelector('.math-box') !== null`, {
        message: '公式编辑框打开'
      })
      eq(
        await ctx.cdp.eval(`document.querySelector('.math-box .math-input')?.value`),
        'E = mc^2',
        '带回围栏里的 TeX'
      )
      await ctx.cdp.eval(`(() => {
        const area = document.querySelector('.math-box .math-input')
        area?.focus()
        area?.select()
      })()`)
      // 对话框自己还有一帧 rAF 做 focus+select；等它落定再打字，否则先打的字会被全选覆盖。
      await new Promise((resolve) => setTimeout(resolve, 120))
      await ctx.typeText('a^2 + b^2 = c^2')
      await ctx.cdp.eval(`document.querySelector('.math-box .modal-footer .d-btn.accent')?.click()`)

      let body = await untilBodyWhere(ctx, (source) => source.includes('a^2 + b^2 = c^2'))
      includes(body, '```math\na^2 + b^2 = c^2\n```', '围栏公式写回同一段')
      ok(!body.includes('E = mc^2'), `旧公式不再出现:${body}`)

      // $$ 块
      await ctx.cdp.waitFor(
        `document.querySelectorAll('.notes-milk .md-live-fence .md-math-block .md-block-edit').length >= 2`,
        { timeout: 10_000, message: '$$ 公式仍可编辑' }
      )
      await ctx.cdp.eval(
        `document.querySelectorAll('.notes-milk .md-live-fence .md-math-block .md-block-edit')[1]?.click()`
      )
      await ctx.cdp.waitFor(`document.querySelector('.math-box') !== null`, {
        message: '公式编辑框打开'
      })
      includes(
        await ctx.cdp.eval(`document.querySelector('.math-box .math-input')?.value ?? ''`),
        '\\int_0^1 x^2 dx',
        '带回 $$ 块里的 TeX'
      )
      await ctx.cdp.eval(`(() => {
        const area = document.querySelector('.math-box .math-input')
        area?.focus()
        area?.select()
      })()`)
      await new Promise((resolve) => setTimeout(resolve, 120))
      await ctx.typeText('x^3')
      await ctx.cdp.eval(`document.querySelector('.math-box .modal-footer .d-btn.accent')?.click()`)

      body = await untilBodyWhere(ctx, (source) => source.includes('x^3'))
      includes(body, '$$\nx^3\n$$', '$$ 块写回同一段')
      includes(body, '# 公式', '改完标题还在')
      includes(body, '公式后面的段落。', '改完后面的段落还在')
    }
  },

  {
    id: 'live/blank',
    area: 'live',
    title: '实时档:标题可以折叠',
    tags: ['live'],
    fixture: ['# 第一节', '', '第一节正文。', '', '## 第二节', '', '第二节正文。'].join('\n'),
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-milk .ProseMirror .md-h') !== null`,
        { message: '实时档标题画好' }
      )
      // 标题前不再画预览档那枚 H 层级标 / 折叠箭头:折叠入口只在块手柄右侧。
      eq(
        await ctx.cdp.eval(
          `document.querySelectorAll('.notes-milk .md-h-fold-btn, .notes-milk .md-h-level').length`
        ),
        0,
        '实时档标题前没有 H 层级标'
      )
      await ctx.clickLiveFold('第二节')
      const folded = await ctx.previewFoldState('第二节')
      eq(folded.folded, true, '实时档标题可以折叠')
      const shown = await ctx.cdp.eval(
        `[...document.querySelectorAll('.notes-milk .ProseMirror > *')].filter((node) => !node.classList.contains('md-fold-hidden') && getComputedStyle(node).display !== 'none').map((node) => node.innerText).join('\\n')`
      )
      ok(shown.includes('第一节正文'), '折叠子节时上一节还在')
      ok(!shown.includes('第二节正文'), '折叠后这一节的正文不显示')
      await ctx.clickLiveFold('第二节')
      const opened = await ctx.cdp.eval(
        `[...document.querySelectorAll('.notes-milk .ProseMirror > *')].filter((node) => !node.classList.contains('md-fold-hidden') && getComputedStyle(node).display !== 'none').map((node) => node.innerText).join('\\n')`
      )
      ok(opened.includes('第二节正文'), '再点一次展开')
    }
  },

  {
    id: 'live/switch-note',
    area: 'live',
    title: '实时档:在实时档下切到另一篇再切回来,编辑器不报错、正文跟着换,还能接着改',
    tags: ['live'],
    fixture: BASIC,
    async run(ctx) {
      await ctx.setMode('live')
      includes(await liveText(ctx), '第一节第一段。', '先看到主笔记正文')

      await openNote(ctx, LINK_NOTE.title)
      includes(await liveText(ctx), '这是被链接的笔记。', '换到链接笔记后正文跟着换')
      eq((await ctx.body()).trim(), LINK_NOTE.body.trim(), '源码也换成链接笔记')

      await openNote(ctx, MAIN_NOTE.title)
      includes(await liveText(ctx), '第一节第一段。', '切回来正文还在')
      eq((await ctx.body()).trim(), BASIC.trim(), '源码切回主笔记')
      ok(
        !(await ctx.cdp.eval(`(document.body.innerText ?? '').includes('界面出错了')`)),
        '没有落到错误页'
      )

      // 换回来以后编辑器还是活的，不是只剩一层 DOM。
      const point = await ctx.cdp.json(clickScript('p', '第一节第一段。'))
      ok(point !== null, '量到第一段的位置')
      await ctx.cdp.click(point.x, point.y)
      await ctx.cdp.waitFor(`document.activeElement?.closest('.ProseMirror') !== null`, {
        message: '段落进入编辑'
      })
      await ctx.typeText('回')
      includes(await untilBody(ctx, '第一节第一段回'), '第一节第一段回', '换回来后还能写回源码')
    }
  },

  {
    id: 'live/table-hover-handles',
    area: 'live',
    title: '实时档:行 / 列拖动手柄只在指针进入表格外侧留白时显形,指针在格子里时不出现',
    tags: ['live', 'table', 'drag', 'regression'],
    fixture: DRAG_TABLE_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-live-table td') !== null`, {
        message: '表格按预览画出来'
      })

      // 一、指针落在第 2 行第 1 格：两枚手柄都不许冒出来，行 / 列高亮框也不画。
      const cell = await ctx.cdp.json(`(() => {
        const rows = [...document.querySelectorAll('.notes-milk .md-live-table tbody tr')]
        const cell = rows[1]?.querySelector('td')
        if (!cell) return null
        const r = cell.getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
      })()`)
      ok(cell !== null, '量到第 2 行第 1 格')
      await ctx.cdp.mouse('mouseMoved', cell.x, cell.y)
      await sleep(250)
      eq(
        await ctx.cdp.json(`(() => {
          const rows = [...document.querySelectorAll('.notes-milk .md-live-table .md-table-row-handle:not(.locked)')]
          const cols = [...document.querySelectorAll('.notes-milk .md-live-table .md-table-col-handle')]
          const shown = (el) => getComputedStyle(el).opacity === '1'
          return {
            rows: rows.map(shown),
            cols: cols.map(shown),
            frame: document.querySelector('.notes-milk .md-table-hover-frame') !== null
          }
        })()`),
        { rows: [false, false], cols: [false, false], frame: false },
        '指针在格子里:两枚手柄与行 / 列高亮框都不出现'
      )

      // 二、指针移到第 2 行**左侧留白**（行手柄自己那块）：只亮这一行手柄，画行高亮框。
      const rowGutter = await ctx.cdp.json(`(() => {
        const handle = [...document.querySelectorAll('.notes-milk .md-live-table .md-table-row-handle:not(.locked)')][1]
        if (!handle) return null
        const r = handle.getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
      })()`)
      ok(rowGutter !== null, '量到第 2 行的行手柄')
      await ctx.cdp.mouse('mouseMoved', rowGutter.x, rowGutter.y)
      await ctx.cdp.waitFor(
        `(() => {
          const rows = [...document.querySelectorAll('.notes-milk .md-live-table .md-table-row-handle:not(.locked)')]
          const cols = [...document.querySelectorAll('.notes-milk .md-live-table .md-table-col-handle')]
          const shown = (el) => getComputedStyle(el).opacity === '1'
          return shown(rows[1]) && !shown(rows[0]) && cols.every((el) => !shown(el)) &&
            document.querySelector('.notes-milk .md-table-hover-frame') !== null
        })()`,
        { message: '移到左侧留白:只有第 2 行的手柄与高亮框出现' }
      )

      // 三、指针移到第 2 列**上方留白**（列手柄自己那块）：只亮这一列手柄，画列高亮框。
      const colGutter = await ctx.cdp.json(`(() => {
        const handle = [...document.querySelectorAll('.notes-milk .md-live-table .md-table-col-handle')][1]
        if (!handle) return null
        const r = handle.getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
      })()`)
      ok(colGutter !== null, '量到第 2 列的列手柄')
      await ctx.cdp.mouse('mouseMoved', colGutter.x, colGutter.y)
      await ctx.cdp.waitFor(
        `(() => {
          const rows = [...document.querySelectorAll('.notes-milk .md-live-table .md-table-row-handle:not(.locked)')]
          const cols = [...document.querySelectorAll('.notes-milk .md-live-table .md-table-col-handle')]
          const shown = (el) => getComputedStyle(el).opacity === '1'
          return shown(cols[1]) && !shown(cols[0]) && rows.every((el) => !shown(el)) &&
            document.querySelector('.notes-milk .md-table-hover-frame') !== null
        })()`,
        { message: '移到上方留白:只有第 2 列的手柄与高亮框出现' }
      )

      // 四、指针离开：全部收起。
      await ctx.cdp.mouse('mouseMoved', 4, 4)
      await ctx.cdp.waitFor(
        `(() => {
          const handles = [...document.querySelectorAll('.notes-milk .md-live-table .md-table-row-handle, .notes-milk .md-live-table .md-table-col-handle')]
          return handles.every((el) => getComputedStyle(el).opacity !== '1') &&
            document.querySelector('.notes-milk .md-table-hover-frame') === null
        })()`,
        { message: '离开后手柄与高亮框都收起' }
      )
    }
  },

  {
    id: 'live/table-drag-reorder',
    area: 'live',
    title: '实时档:拖动表格的行 / 列改顺序，写回源码（与 Milkdown 的表格拖动一致）',
    tags: ['live', 'table', 'drag'],
    fixture: DRAG_TABLE_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-live-table td') !== null`, {
        message: '表格按预览画出来'
      })
      // 列：把第 1 列拖到第 2 列右侧。
      const col = await ctx.cdp.json(`(() => {
        const handle = [...document.querySelectorAll('.notes-milk .md-live-table .md-table-col-handle')][0]
        const table = document.querySelector('.notes-milk .md-live-table .md-table')
        if (!handle || !table) return null
        const r = handle.getBoundingClientRect()
        const t = table.getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, right: t.right - 10, cy: r.top + r.height / 2 }
      })()`)
      ok(col !== null, '量到列手柄')
      await ctx.cdp.mouse('mouseMoved', col.x, col.y)
      await ctx.cdp.mouse('mousePressed', col.x, col.y, { buttons: 1, clickCount: 1 })
      for (let step = 1; step <= 6; step += 1) {
        const x = col.x + ((col.right - col.x) * step) / 6
        await ctx.cdp.mouse('mouseMoved', x, col.cy, { buttons: 1 })
      }
      await ctx.cdp.mouse('mouseReleased', col.right, col.cy, { buttons: 0, clickCount: 1 })
      const afterCol = await untilBodyWhere(
        ctx,
        (source) => {
          const head = source.split('\n').find((line) => line.startsWith('| 列'))
          return head !== undefined && head.indexOf('列二') < head.indexOf('列一')
        }
      )
      const headLine = afterCol.split('\n').find((line) => line.startsWith('| 列')) ?? ''
      ok(headLine.indexOf('列二') < headLine.indexOf('列一'), `列顺序写回源码：${headLine}`)

      // 行：把第 1 个正文行拖到第 2 个正文行下面。
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-live-table tbody tr') !== null`, {
        message: '拖列之后表格重新排好'
      })
      const row = await ctx.cdp.json(`(() => {
        const rows = [...document.querySelectorAll('.notes-milk .md-live-table tbody tr')]
        const handle = document.querySelector('.notes-milk .md-live-table .md-table-row-handle:not(.locked)')
        if (!handle || rows.length < 2) return null
        const r = handle.getBoundingClientRect()
        const next = rows[1].getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, toY: next.bottom - 3 }
      })()`)
      ok(row !== null, '量到行手柄与下一行')
      await ctx.cdp.mouse('mouseMoved', row.x, row.y)
      await ctx.cdp.mouse('mousePressed', row.x, row.y, { buttons: 1, clickCount: 1 })
      for (let step = 1; step <= 6; step += 1) {
        const y = row.y + ((row.toY - row.y) * step) / 6
        await ctx.cdp.mouse('mouseMoved', row.x, y, { buttons: 1 })
      }
      await ctx.cdp.mouse('mouseReleased', row.x, row.toY, { buttons: 0, clickCount: 1 })
      const afterRow = await untilBodyWhere(
        ctx,
        (source) => {
          const lines = source.split('\n')
          const first = lines.findIndex((line) => line.includes('第一'))
          const second = lines.findIndex((line) => line.includes('第二'))
          return first >= 0 && second >= 0 && second < first
        }
      )
      const lines = afterRow.split('\n')
      const first = lines.findIndex((line) => line.includes('第一'))
      const second = lines.findIndex((line) => line.includes('第二'))
      ok(second >= 0 && second < first, '行顺序写回源码：第二行排到了第一行前面')
      includes(afterRow, '表格下面的段落。', '表格后面的段落还在')
    }
  },

  {
    id: 'live/block-handle',
    area: 'live',
    title: '实时档:正文前出现源码档同款的块手柄；点它开块菜单，拖它移动整块',
    tags: ['live', 'chrome'],
    fixture: CHROME_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .ProseMirror p') !== null`, {
        message: '实时档正文画好'
      })
      const at = await ctx.cdp.json(clickScript('p', '第二段正文。'))
      ok(at !== null, '量到第二段')
      await ctx.cdp.mouse('mouseMoved', at.x, at.y)
      await ctx.cdp.waitFor(
        `(() => {
          const handle = document.querySelector('.notes-live-chrome .cm-block-handle')
          return handle !== null && !handle.classList.contains('cm-block-handle-hidden') &&
            (handle.querySelector('.cm-block-type')?.childElementCount ?? 0) > 0
        })()`,
        { message: '块手柄显形并带上类型图标' }
      )
      ok(
        (await ctx.cdp.eval(`document.querySelectorAll('.notes-live-wash .md-block-wash').length`)) > 0,
        '悬停的那一块铺了一层底色'
      )

      // 标题的块带着整节：底色要铺成一整片，而不是每行一个圆角小方块。
      // 整节左留 4px、右留 12px、上下各 8px、圆角 6px。左侧留窄，是因为折叠三角
      // 就在正文左边，再往左铺会把三角泡进底色。
      // 手柄有 90ms 的位移动画。等它停稳在第二段再往标题挪 —— 动画中的胶囊
      // 会挡住指针，pointermove 被手柄自己吃掉，悬停就停在原处（run 10 的偶发失败）。
      await ctx.cdp.waitFor(
        `(() => {
          const h = document.querySelector('.notes-live-chrome .cm-block-handle:not(.cm-block-handle-hidden)')
          if (h === null) return false
          return Math.abs(h.getBoundingClientRect().top + 13 - ${at.y}) <= 1
        })()`,
        { message: '手柄停在第二段' }
      )
      const head = await ctx.cdp.json(clickScript('h1', '浮层'))
      ok(head !== null, '量到标题')
      await ctx.cdp.mouse('mouseMoved', head.x, head.y)
      // 上一段已经有一片底色了，不能只等「有底色」；要等这片底色挪到标题上。
      // 整节底色比标题顶高出 8px，字和上沿之间才有空隙。
      await ctx.cdp.waitFor(
        `(() => {
          const h = document.querySelector('.notes-milk .ProseMirror h1')
          const w = document.querySelector('.notes-live-wash .md-block-wash')
          const c = document.querySelector('.notes-live-chrome .cm-block-caret')
          if (h === null || w === null || c === null) return false
          return Math.abs(w.getBoundingClientRect().top - (h.getBoundingClientRect().top - 8)) <= 2
        })()`,
        { message: '标题整节铺上底色并出现折叠标，且底色比字高出一圈' }
      )
      const wash = await ctx.cdp.json(`(() => {
        const list = [...document.querySelectorAll('.notes-live-wash .md-block-wash')]
        const pm = document.querySelector('.notes-milk .ProseMirror')
        if (list.length === 0 || pm === null) return null
        const w = list[0].getBoundingClientRect()
        const p = pm.getBoundingClientRect()
        const caret = document.querySelector('.notes-live-chrome .cm-block-caret')
        return {
          count: list.length,
          width: w.width,
          height: w.height,
          pmWidth: p.width,
          radius: getComputedStyle(list[0]).borderRadius,
          caretGap: caret === null ? null : w.left - caret.getBoundingClientRect().right
        }
      })()`)
      eq(wash.count, 1, '整节只铺一条底色，不是一行一条')
      ok(Math.abs(wash.width - (wash.pmWidth + 16)) <= 2, '底色比正文宽 16px，左留 4px、右留 12px')
      ok(wash.height > 150, '底色覆盖整节的纵向范围')
      eq(wash.radius, '6px', '整节底色是略圆的角，不是直角')
      ok(wash.caretGap !== null && wash.caretGap >= 1, `折叠标在底色左边，不泡在底色里（实际间距 ${wash.caretGap}）`)

      // 指针离开正文（这里移到窗口左上角）时手柄不收起，而是停在最后那一块上。
      // 先等 200ms 的位移动画停稳，不然量到的是上一次的高度。
      await ctx.cdp.waitFor(
        `(() => {
          const h = document.querySelector('.notes-live-chrome .cm-block-handle:not(.cm-block-handle-hidden)')
          if (h === null) return false
          return Math.abs(h.getBoundingClientRect().top + 13 - ${head.y}) <= 1
        })()`,
        { message: '手柄停在标题上' }
      )
      const beforeLeave = await ctx.cdp.json(`(() => {
        const h = document.querySelector('.notes-live-chrome .cm-block-handle')
        if (h === null) return null
        return { hidden: h.classList.contains('cm-block-handle-hidden'), top: h.getBoundingClientRect().top }
      })()`)
      ok(beforeLeave !== null && !beforeLeave.hidden, '手柄停在标题上')
      await ctx.cdp.mouse('mouseMoved', 4, 4)
      await sleep(260)
      const afterLeave = await ctx.cdp.json(`(() => {
        const h = document.querySelector('.notes-live-chrome .cm-block-handle')
        if (h === null) return null
        return { hidden: h.classList.contains('cm-block-handle-hidden'), top: h.getBoundingClientRect().top }
      })()`)
      ok(afterLeave !== null && !afterLeave.hidden, '指针离开正文后手柄没有消失')
      ok(
        afterLeave !== null && Math.abs(afterLeave.top - beforeLeave.top) <= 1,
        `指针离开后手柄停在原处（前 ${beforeLeave?.top?.toFixed(1)}，后 ${afterLeave?.top?.toFixed(1)}）`
      )

      // 手柄右侧的折叠按钮：只出现在标题首行，点一下折起整节，再点展开。
      await ctx.cdp.mouse('mouseMoved', head.x, head.y)
      await ctx.cdp.waitFor(
        `(() => {
          const h = document.querySelector('.notes-live-chrome .cm-block-handle:not(.cm-block-handle-hidden)')
          if (h === null) return false
          return Math.abs(h.getBoundingClientRect().top + 13 - ${head.y}) <= 1
        })()`,
        { message: '手柄回到标题上' }
      )
      const caret = await ctx.cdp.json(`(() => {
        const c = document.querySelector('.notes-live-chrome .cm-block-caret')
        if (c === null) return null
        return { expanded: c.getAttribute('aria-expanded'), title: c.title }
      })()`)
      ok(caret !== null, '标题的手柄上出现折叠按钮')
      eq(caret.expanded, 'true', '折叠按钮初始是「展开」态')
      await ctx.cdp.eval(`document.querySelector('.notes-live-chrome .cm-block-caret')?.click()`)
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-milk .ProseMirror h1[data-folded="true"]') !== null`,
        { message: '标题折起整节' }
      )
      ok(
        await ctx.cdp.eval(
          `document.querySelectorAll('.notes-milk .ProseMirror .md-fold-hidden').length > 0`
        ),
        '折叠后后面的块被藏起来'
      )
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-live-chrome .cm-block-caret')?.getAttribute('aria-expanded') === 'false'`,
        { message: '折叠按钮翻成「展开」态' }
      )
      await ctx.cdp.eval(`document.querySelector('.notes-live-chrome .cm-block-caret')?.click()`)
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-milk .ProseMirror h1[data-folded="false"]') !== null &&
          document.querySelectorAll('.notes-milk .ProseMirror .md-fold-hidden').length === 0`,
        { message: '再点一次展开整节' }
      )

      // 回到第二段，后面的菜单 / 拖动仍按原步骤。
      await ctx.cdp.mouse('mouseMoved', at.x, at.y)
      await ctx.cdp.waitFor(
        `(() => {
          const h = document.querySelector('.notes-live-chrome .cm-block-handle:not(.cm-block-handle-hidden)')
          if (h === null) return false
          return Math.abs(h.getBoundingClientRect().top + 13 - ${at.y}) <= 1
        })()`,
        { message: '回到第二段出手柄' }
      )

      // 点胶囊：开源码档那一个块菜单。
      const pill = await ctx.cdp.json(`(() => {
        const p = document.querySelector('.notes-live-chrome .cm-block-pill')
        const r = p.getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left }
      })()`)
      await ctx.cdp.mouse('mousePressed', pill.x, pill.y, { buttons: 1, clickCount: 1 })
      await ctx.cdp.mouse('mouseReleased', pill.x, pill.y, { buttons: 0, clickCount: 1 })
      await ctx.cdp.waitFor(`document.querySelector('.notes-block-menu') !== null`, {
        message: '点块手柄打开块菜单'
      })
      const menu = await ctx.cdp.eval(`document.querySelector('.notes-block-menu')?.innerText ?? ''`)
      includes(menu, '复制', '块菜单带源码档的操作')
      await ctx.press('Escape')
      await ctx.cdp.waitFor(`document.querySelector('.notes-block-menu') === null`, {
        message: 'Esc 收起块菜单'
      })

      // 拖胶囊：把第二段拖到第一段前面。
      await ctx.cdp.mouse('mouseMoved', at.x, at.y)
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-live-chrome .cm-block-handle:not(.cm-block-handle-hidden)') !== null`,
        { message: '再次悬停出手柄' }
      )
      const from = await ctx.cdp.json(`(() => {
        const p = document.querySelector('.notes-live-chrome .cm-block-pill')
        const r = p.getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
      })()`)
      const target = await ctx.cdp.json(`(() => {
        const p = [...document.querySelectorAll('.notes-milk .ProseMirror p')]
          .find((node) => (node.textContent ?? '').includes('第一段正文。'))
        const r = p.getBoundingClientRect()
        return { x: r.left + 20, y: r.top + 3 }
      })()`)
      await ctx.cdp.mouse('mousePressed', from.x, from.y, { buttons: 1, clickCount: 1 })
      for (let step = 1; step <= 8; step += 1) {
        const x = from.x + ((target.x - from.x) * step) / 8
        const y = from.y + ((target.y - from.y) * step) / 8
        await ctx.cdp.mouse('mouseMoved', x, y, { buttons: 1 })
      }
      await ctx.cdp.waitFor(`document.querySelector('.notes-live-chrome .cm-block-drop-line:not([hidden])') !== null`, {
        message: '拖动时出现落点线'
      })
      await ctx.cdp.mouse('mouseReleased', target.x, target.y, { buttons: 0, clickCount: 1 })
      const moved = await untilBodyWhere(ctx, (source) => {
        const a = source.indexOf('第一段正文。')
        const b = source.indexOf('第二段正文。')
        return a >= 0 && b >= 0 && b < a
      })
      const a = moved.indexOf('第一段正文。')
      const b = moved.indexOf('第二段正文。')
      ok(b >= 0 && b < a, '第二段整块搬到了第一段前面')
      includes(moved, '# 浮层', '标题没被搬走')
    }
  },

  {
    id: 'live/quote-hover-no-wash',
    area: 'live',
    // 引用自己已有底色。悬停再铺一层同色，会把卡片下面的空行也涂上，看起来比这一行字高出一截。
    // 段落和列表的悬停底要和字留空，但上下只能留 2px：列表项之间只有 3px，再多会涂到下一项。
    title: '实时档:卡片块悬停不再另铺底色；段落和列表的底色和字留空，不盖到下一块',
    tags: ['live', 'chrome', 'quote'],
    fixture: [
      '上面一段。',
      '',
      '> 引用这一行。',
      '>',
      '',
      '下面一段。',
      '',
      '- 第一项。',
      '- 第二项。',
      '',
      '- [ ] 待办一项。',
      '- [ ] 待办二项。'
    ].join('\n'),
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk blockquote.md-quote') !== null`, {
        message: '实时档画出引用'
      })
      const quote = await ctx.cdp.json(clickScript('.md-quote p', '引用这一行。'))
      ok(quote !== null, '量到引用文字')
      await ctx.cdp.mouse('mouseMoved', quote.x, quote.y)
      await ctx.cdp.waitFor(
        `(() => {
          const h = document.querySelector('.notes-live-chrome .cm-block-handle')
          return h !== null && !h.classList.contains('cm-block-handle-hidden') &&
            Math.abs(h.getBoundingClientRect().top + 13 - ${quote.y}) <= 8
        })()`,
        { message: '引用上仍出现块手柄' }
      )
      eq(
        await ctx.cdp.eval(`document.querySelectorAll('.notes-live-wash .md-block-wash').length`),
        0,
        '引用不再另铺一层悬停底色'
      )

      const para = await ctx.cdp.json(clickScript('p', '上面一段。'))
      ok(para !== null, '量到上面一段')
      await ctx.cdp.mouse('mouseMoved', para.x, para.y)
      // 段落左留 8px、右留 12px、上下各 2px。上下再多会涂进下面的引用卡片。
      await ctx.cdp.waitFor(
        `(() => {
          const p = [...document.querySelectorAll('.notes-milk .ProseMirror > p')]
            .find((node) => (node.textContent ?? '').includes('上面一段。'))
          const w = document.querySelector('.notes-live-wash .md-block-wash')
          if (p === null || w === null) return false
          const a = p.getBoundingClientRect()
          const b = w.getBoundingClientRect()
          const quote = document.querySelector('.notes-milk blockquote.md-quote')?.getBoundingClientRect()
          return Math.abs(b.left - (a.left - 8)) <= 2 && Math.abs(b.right - (a.right + 12)) <= 2 &&
            Math.abs(b.top - (a.top - 2)) <= 2 && Math.abs(b.bottom - (a.bottom + 2)) <= 2 &&
            quote !== undefined && b.bottom <= quote.top + 2
        })()`,
        { message: '普通段落的底色和字留空，不盖到下面的引用' }
      )

      const item = await ctx.cdp.json(clickScript('li.list-item', '第一项。'))
      ok(item !== null, '量到第一项')
      await ctx.cdp.mouse('mouseMoved', item.x, item.y)
      // 固定向左 6px 不是标记和文字的中点：勾选框比圆点宽，空隙不一样。
      // 左缘放在标记右缘和文字左缘的正中间，下沿不进入下一项。
      await ctx.cdp.waitFor(
        `(() => {
          const first = [...document.querySelectorAll('.notes-milk .ProseMirror li.list-item')]
            .find((node) => (node.textContent ?? '').includes('第一项。'))
          const second = [...document.querySelectorAll('.notes-milk .ProseMirror li.list-item')]
            .find((node) => (node.textContent ?? '').includes('第二项。'))
          const text = first?.querySelector('p')
          const bullet = first?.querySelector('.md-list-bullet')
          const next = second?.querySelector('p')
          const w = document.querySelector('.notes-live-wash .md-block-wash')
          if (text === null || text === undefined || bullet === null || bullet === undefined ||
              next === null || next === undefined || w === null) return false
          const a = text.getBoundingClientRect()
          const b = w.getBoundingClientRect()
          const dot = bullet.getBoundingClientRect()
          const mid = (a.left + dot.right) / 2
          return Math.abs(b.left - mid) <= 2 && Math.abs(b.right - (a.right + 12)) <= 2 &&
            dot.right <= b.left - 1 && b.bottom <= next.getBoundingClientRect().top + 2
        })()`,
        { message: '列表项的底色左缘在圆点和文字中间，不盖到下一项' }
      )

      const task = await ctx.cdp.json(clickScript('li.list-item', '待办一项。'))
      ok(task !== null, '量到待办一项')
      await ctx.cdp.mouse('mouseMoved', task.x, task.y)
      await ctx.cdp.waitFor(
        `(() => {
          const first = [...document.querySelectorAll('.notes-milk .ProseMirror li.list-item')]
            .find((node) => (node.textContent ?? '').includes('待办一项。'))
          const second = [...document.querySelectorAll('.notes-milk .ProseMirror li.list-item')]
            .find((node) => (node.textContent ?? '').includes('待办二项。'))
          const text = first?.querySelector('p')
          const box = first?.querySelector('.md-task-box')
          const next = second?.querySelector('p')
          const w = document.querySelector('.notes-live-wash .md-block-wash')
          if (text === null || text === undefined || box === null || box === undefined ||
              next === null || next === undefined || w === null) return false
          const a = text.getBoundingClientRect()
          const b = w.getBoundingClientRect()
          const mark = box.getBoundingClientRect()
          const mid = (a.left + mark.right) / 2
          return Math.abs(b.left - mid) <= 2 && mark.right <= b.left - 1 &&
            b.bottom <= next.getBoundingClientRect().top + 2
        })()`,
        { message: '任务项的底色左缘在勾选框和文字中间，勾选框在底色外' }
      )

      // 代码、公式、图表、嵌入、被替换的表格和媒体都会把源码行藏起来。行映射于是把
      // 卡片后面那条空行算进这块，悬停底就涂到卡片下面。这些块自己已经是卡片，不该再铺。
      // 同名节点可能有一份高度为 0 的（源码被藏起来）。只量看得见的那一个。
      const visibleCard = (selector) =>
        `[...document.querySelectorAll(${JSON.stringify(selector)})].find((node) => {
          const r = node.getBoundingClientRect()
          return r.width > 0 && r.height > 0
        })`
      const hoverCard = async (body, selector, label) => {
        await ctx.replaceBody(body)
        await ctx.cdp.waitFor(`(${visibleCard(selector)}) !== undefined`, {
          message: `${label}画出来`,
          timeout: 15000
        })
        const point = await ctx.cdp.json(`(() => {
          const el = ${visibleCard(selector)}
          if (el === undefined) return null
          const r = el.getBoundingClientRect()
          return { x: r.left + Math.min(48, r.width / 2), y: r.top + Math.min(20, r.height / 2) }
        })()`)
        ok(point !== null, `量到${label}`)
        await ctx.cdp.mouse('mouseMoved', point.x, point.y)
        await ctx.cdp.waitFor(
          `(() => {
            const card = ${visibleCard(selector)}
            const h = document.querySelector('.notes-live-chrome .cm-block-handle')
            if (card === undefined || h === null || h.classList.contains('cm-block-handle-hidden')) return false
            const a = card.getBoundingClientRect()
            const handle = h.getBoundingClientRect()
            const mid = handle.top + handle.height / 2
            return mid >= a.top - 16 && mid <= a.bottom + 16
          })()`,
          { message: `${label}上仍出现块手柄` }
        )
        eq(
          await ctx.cdp.eval(`document.querySelectorAll('.notes-live-wash .md-block-wash').length`),
          0,
          `${label}不再往卡片下面多涂一条悬停底色`
        )
      }
      await hoverCard(
        ['```bash', 'echo hi', '```', '', '代码后面。'].join('\n'),
        '.notes-milk .milkdown-code-block',
        '代码块'
      )
      await hoverCard(
        ['$$', 'e = mc^2', '$$', '', '公式后面。'].join('\n'),
        '.notes-milk .md-math-block',
        '公式块'
      )
      await hoverCard(
        ['```mermaid', 'flowchart LR', '  A --> B', '```', '', '图表后面。'].join('\n'),
        '.notes-milk .md-diagram, .notes-milk .md-mermaid',
        '图表块'
      )
      await hoverCard(
        ['```embed', 'https://example.com', '```', '', '嵌入后面。'].join('\n'),
        '.notes-milk .md-embed',
        '嵌入块'
      )
      await hoverCard(
        ['| a | b |', '| --- | --- |', '| 1 | 2 |', '', '表格后面。'].join('\n'),
        '.notes-milk .md-live-table',
        '表格'
      )
      await hoverCard(
        ['![示意图](assets/sample.png)', '', '图片后面。'].join('\n'),
        '.notes-milk .md-live-media, .notes-milk .md-media-box, .notes-milk img',
        '图片'
      )
      await hoverCard(
        ['> [!note]', '> 提示这一行。', '', '提示后面。'].join('\n'),
        '.notes-milk blockquote.md-callout',
        '提示块'
      )
      await hoverCard(
        ['<details>', '<summary>折叠标题</summary>', '', '里面一段。', '', '</details>', '', '折叠后面。'].join('\n'),
        '.notes-milk .md-live-details',
        '折叠块'
      )
      await hoverCard(
        ['<div align="center">', '', '居中的一段。', '', '</div>', '', '对齐后面。'].join('\n'),
        '.notes-milk .md-live-html .md-align',
        '对齐块'
      )
    }
  },

  {
    id: 'live/media-wash-fits-component',
    area: 'live',
    title: '实时档:悬停图片、视频、PDF 时底色只盖住这个组件，不涂整节',
    tags: ['live', 'chrome'],
    fixture: ['# 占位', ''].join('\n'),
    async run(ctx) {
      await ctx.setMode('live')
      // 图片段落没有文字，行映射会落到前面的空行，而空行只属于外层标题。
      // 修之前悬停图片会把标题和前后段落整节涂灰。视频 / PDF 同一条路径。
      const hoverMedia = async (body, label) => {
        await ctx.replaceBody(body)
        await ctx.cdp.waitFor(
          `(() => {
            const box = [...document.querySelectorAll('.notes-milk .md-media-box')].find((node) => {
              const r = node.getBoundingClientRect()
              return r.width > 0 && r.height > 0
            })
            return box !== undefined &&
              [...document.querySelectorAll('.notes-milk h2')].some((node) => node.textContent.includes('图片与媒体'))
          })()`,
          { message: `${label}画出来`, timeout: 15000 }
        )
        const point = await ctx.cdp.json(`(() => {
          const el = [...document.querySelectorAll('.notes-milk .md-media-box')].find((node) => {
            const r = node.getBoundingClientRect()
            return r.width > 0 && r.height > 0
          })
          if (el === undefined) return null
          const r = el.getBoundingClientRect()
          return { x: r.left + Math.min(48, r.width / 2), y: r.top + Math.min(24, r.height / 2) }
        })()`)
        ok(point !== null, `量到${label}`)
        await ctx.cdp.mouse('mouseMoved', point.x, point.y)
        // 先等悬停被认下（手柄出现），再量底色。底色可能本来就没有（媒体块自己不铺），
        // 不能把「还没画」当成「没涂到字上」。
        await ctx.cdp.waitFor(
          `(() => {
            const handle = document.querySelector('.notes-live-chrome .cm-block-handle')
            return handle !== null && !handle.classList.contains('cm-block-handle-hidden')
          })()`,
          { message: `${label}上悬停已生效` }
        )
        const fit = await ctx.cdp.json(`(() => {
          const covers = (wash, text) => {
            const r = wash.getBoundingClientRect()
            const t = text.getBoundingClientRect()
            const x = t.left + Math.min(12, t.width / 2)
            const y = t.top + Math.min(10, t.height / 2)
            return x > r.left && x < r.right && y > r.top && y < r.bottom
          }
          const box = [...document.querySelectorAll('.notes-milk .md-media-box')].find((node) => {
            const r = node.getBoundingClientRect()
            return r.width > 0 && r.height > 0
          })
          const texts = [
            ...document.querySelectorAll('.notes-milk h2, .notes-milk p, .notes-milk li')
          ].filter((node) => /图片与媒体|不该被涂上|后面这段|不写尺寸/.test(node.textContent ?? ''))
          if (box === undefined || texts.length < 3) return null
          const washes = [...document.querySelectorAll('.notes-live-wash .md-block-wash')]
          const spilled = texts.filter((text) => washes.some((wash) => covers(wash, text))).map((text) => text.textContent)
          const b = box.getBoundingClientRect()
          const fitted =
            washes.length === 0 ||
            (washes.length === 1 &&
              (() => {
                const r = washes[0].getBoundingClientRect()
                return r.top >= b.top - 8 && r.bottom <= b.bottom + 8 &&
                  r.left >= b.left - 8 && r.right <= b.right + 8
              })())
          return { spilled, fitted, count: washes.length }
        })()`)
        ok(fit !== null, `量到${label}周围的文字`)
        eq(fit.spilled.length, 0, `${label}的底色涂到了组件外面：${fit.spilled.join(' / ')}`)
        ok(fit.fitted, `${label}的底色没有收在组件盒里（${fit.count} 片）`)
      }
      const around = (line) =>
        ['## 图片与媒体', '', '一段说明，不该被涂上。', '', line, '', '后面这段也不该被涂上。'].join('\n')
      await hoverMedia(around('![示意图](assets/sample.png)'), '图片')
      await hoverMedia(around('![录像](assets/sample.mp4)'), '视频')
      await hoverMedia(around('![](assets/sample.pdf)'), 'PDF')
      // 图片写在列表项里时，底色也不能跟着条目文字一起铺开。
      await hoverMedia(
        [
          '## 图片与媒体',
          '',
          '一段说明，不该被涂上。',
          '',
          '1. 不写尺寸',
          '   ![示意图](assets/sample.png)',
          '',
          '后面这段也不该被涂上。'
        ].join('\n'),
        '列表里的图片'
      )
    }
  },

  {
    id: 'live/selection-bubble',
    area: 'live',
    title: '实时档:选中文字出现源码档同款浮条，加粗只作用在选中的字上',
    tags: ['live', 'chrome'],
    fixture: CHROME_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .ProseMirror p') !== null`, {
        message: '实时档正文画好'
      })
      await selectWords(ctx, '第一段正文。')
      await ctx.cdp.waitFor(
        `(() => {
          const bubble = document.querySelector('.notes-live-chrome .cm-selection-bubble')
          return bubble !== null && !bubble.hidden &&
            bubble.querySelectorAll('button').length === 9
        })()`,
        { message: '选中文字后浮条出现九个按钮（与源码档同序）' }
      )
      await clickBubble(ctx, '加粗')
      const body = await untilBody(ctx, '**第一**')
      includes(body, '**第一**段正文。', '加粗只包住选中的两个字')
      includes(body, '第二段正文。', '下一段没被改到')

      // 选区已经加粗：浮条上的「加粗」要亮着，再点一次就是去掉（Milkdown 的 toggle）。
      await selectWords(ctx, '第一段正文。')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-live-chrome .cm-selection-bubble:not([hidden])') !== null`,
        { message: '浮条在加粗的文字上再次出现' }
      )
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-live-chrome .cm-selection-bubble button[data-action="bold"]')
          ?.classList.contains('is-active') === true`,
        { message: '加粗按钮按当前选区高亮' }
      )
      await clickBubble(ctx, '加粗')
      const untoggled = await untilBodyWhere(ctx, (source) => !source.includes('**第一**'))
      ok(!untoggled.includes('**第一**'), '加粗按钮亮着时再点一次就取消加粗')
      includes(untoggled, '第一段正文。', '文字还在')

      // 再套一次，换成「清除格式」也应当清掉。
      await selectWords(ctx, '第一段正文。')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-live-chrome .cm-selection-bubble:not([hidden])') !== null`,
        { message: '浮条再次出现' }
      )
      await clickBubble(ctx, '加粗')
      await untilBody(ctx, '**第一**')
      await selectWords(ctx, '第一段正文。')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-live-chrome .cm-selection-bubble:not([hidden])') !== null`,
        { message: '浮条在加粗的文字上再次出现' }
      )
      await clickBubble(ctx, '清除格式')
      const cleared = await untilBodyWhere(ctx, (source) => !source.includes('**第一**'))
      ok(!cleared.includes('**第一**'), '清除格式去掉了加粗记号')
      includes(cleared, '第一段正文。', '文字还在')
    }
  },

  {
    id: 'live/link-edit',
    area: 'live',
    title: '实时档:浮条上的链接按 Milkdown 的方式编辑 —— 输入框回车确认、悬停看地址 / 移除、Esc 取消',
    tags: ['live', 'chrome', 'link'],
    fixture: CHROME_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .ProseMirror p') !== null`, {
        message: '实时档正文画好'
      })

      // 选区 → 链接 → 输入地址 → 回车。
      await selectWords(ctx, '第二段正文。')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-live-chrome .cm-selection-bubble:not([hidden])') !== null`,
        { message: '浮条出现' }
      )
      await clickBubble(ctx, '链接')
      await ctx.cdp.waitFor(
        `(() => {
          const edit = document.querySelector('.notes-live-chrome .live-link-edit')
          return edit !== null && !edit.hidden && document.activeElement?.classList.contains('live-link-input')
        })()`,
        { message: '链接编辑框出现并拿到焦点' }
      )
      await ctx.typeText('https://example.org')
      await ctx.press('Enter')
      const linked = await untilBodyWhere(
        ctx,
        (source) => /\[第二\]\(https:\/\/example\.org\)/.test(source)
      )
      ok(/\[第二\]\(https:\/\/example\.org\)/.test(linked), '链接写成 [第二](https://example.org)')
      includes(linked, '段正文。', '选区后面的字还在')

      // 悬停链接：地址浮层。
      const linkAt = await ctx.cdp.json(`(() => {
        const a = [...document.querySelectorAll('.notes-milk .ProseMirror a')]
          .find((el) => (el.textContent ?? '') === '第二')
        if (!a) return null
        const r = a.getBoundingClientRect()
        return { x: r.left + Math.min(4, r.width / 2), y: r.top + r.height / 2 }
      })()`)
      ok(linkAt !== null, '量到刚写好的链接')
      // 光标落进链接里（收起选区），悬停才会出地址浮层 —— 选区还在时浮条优先。
      await ctx.cdp.click(linkAt.x, linkAt.y)
      await ctx.cdp.mouse('mouseMoved', linkAt.x, linkAt.y)
      await ctx.cdp.waitFor(
        `(() => {
          const tip = document.querySelector('.notes-live-chrome .live-link-tip')
          return tip !== null && !tip.hidden &&
            tip.querySelector('.live-link-url')?.textContent === 'https://example.org'
        })()`,
        { message: '悬停链接出现地址浮层' }
      )
      const removeAt = await ctx.cdp.json(`(() => {
        const btn = document.querySelector('.notes-live-chrome .live-link-tip .live-link-remove-btn')
        const r = btn.getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
      })()`)
      await ctx.cdp.mouse('mousePressed', removeAt.x, removeAt.y, { buttons: 1, clickCount: 1 })
      await ctx.cdp.mouse('mouseReleased', removeAt.x, removeAt.y, { buttons: 0, clickCount: 1 })
      const removed = await untilBodyWhere(ctx, (source) => !source.includes('https://example.org'))
      ok(!removed.includes('https://example.org'), '移除链接后源码里没有地址')
      includes(removed, '第二段正文。', '链接文字还在')

      // 再选一段，点链接后按 Esc：源码一个字不改。
      const before = await ctx.body()
      await selectWords(ctx, '第一段正文。')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-live-chrome .cm-selection-bubble:not([hidden])') !== null`,
        { message: '浮条再次出现' }
      )
      await clickBubble(ctx, '链接')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-live-chrome .live-link-edit:not([hidden])') !== null`,
        { message: '链接编辑框再次出现' }
      )
      await ctx.press('Escape')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-live-chrome .live-link-edit[hidden]') !== null`,
        { message: 'Esc 收起链接编辑框' }
      )
      const after = await ctx.body()
      eq(after, before, 'Esc 取消后源码没有变')
      ok(!/\[第一\]\(/.test(after), '没有留下半截链接写法')

      // 已有链接的文字再点一次「链接」：按 Milkdown 的开关语义直接移除。
      await selectWords(ctx, '第一段正文。')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-live-chrome .cm-selection-bubble:not([hidden])') !== null`,
        { message: '浮条又出现' }
      )
      await clickBubble(ctx, '链接')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-live-chrome .live-link-edit:not([hidden])') !== null`,
        { message: '无链接时打开输入框' }
      )
      await ctx.typeText('https://example.net')
      await ctx.press('Enter')
      await untilBodyWhere(ctx, (source) => source.includes('https://example.net'))
      await selectWords(ctx, '第一段正文。')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-live-chrome .cm-selection-bubble:not([hidden])') !== null`,
        { message: '链接文字上再次出现浮条' }
      )
      await clickBubble(ctx, '链接')
      const toggled = await untilBodyWhere(ctx, (source) => !source.includes('https://example.net'))
      ok(!toggled.includes('https://example.net'), '已有链接再点一次即移除（与 Milkdown 的开关一致）')
      includes(toggled, '第一段正文。', '链接文字还在')
    }
  },

  {
    id: 'live/link-open',
    area: 'live',
    title: '实时档:外部链接能交给系统浏览器打开 —— 悬停浮层按钮与 ⌘ / Ctrl 点击两条路',
    tags: ['live', 'chrome', 'link'],
    fixture: CHROME_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .ProseMirror a[href="https://example.com"]') !== null`, {
        message: '实时档画出外部链接'
      })
      const point = await ctx.cdp.json(`(() => {
        const a = document.querySelector('.notes-milk .ProseMirror a[href="https://example.com"]')
        const r = a.getBoundingClientRect()
        return { x: r.left + Math.min(4, r.width / 2), y: r.top + r.height / 2 }
      })()`)
      ok(point !== null, '量到链接')

      // 悬停 → 浮层里「在浏览器打开」。
      await ctx.cdp.mouse('mouseMoved', point.x, point.y)
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-live-chrome .live-link-tip:not([hidden]) .live-link-open-btn') !== null`,
        { timeout: 5_000, message: '链接浮层出现「打开」按钮' }
      )
      await ctx.cdp.eval(
        `document.querySelector('.notes-live-chrome .live-link-tip .live-link-open-btn')?.click()`
      )
      await ctx.waitForLog('[ipc] openExternal https://example.com', '浮层按钮走系统浏览器')

      // ⌘ 点击链接同样的打开路径（Ctrl 在 Windows / Linux 上等价）。
      await ctx.cdp.mouse('mousePressed', point.x, point.y, { buttons: 1, modifiers: 4, clickCount: 1 })
      await ctx.cdp.mouse('mouseReleased', point.x, point.y, { buttons: 0, modifiers: 4, clickCount: 1 })
      const hits = ctx.logs.filter((line) => line.includes('[ipc] openExternal https://example.com')).length
      ok(hits >= 2, `⌘ 点击也触发 openExternal（日志命中 ${hits} 次）`)
    }
  },

  {
    id: 'live/source-mark-switch',
    area: 'live',
    title: '实时档:上下标 / 高亮互相切换时替换记号，正文里不露出 ^ / ~；同一种再点一次取消',
    tags: ['live', 'chrome'],
    fixture: MARK_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .ProseMirror .md-sup') !== null`, {
        message: '上标按预览的样式画出来'
      })

      // 选中上标里的字：浮条上「上标」亮着。
      await selectInside(ctx, '上标字', '.md-sup')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-live-chrome .cm-selection-bubble:not([hidden])') !== null`,
        { message: '浮条出现' }
      )
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-live-chrome .cm-selection-bubble button[data-action="sup"]')
          ?.classList.contains('is-active') === true`,
        { message: '上标按钮按当前选区高亮' }
      )
      const subActive = await ctx.cdp.eval(
        `document.querySelector('.notes-live-chrome .cm-selection-bubble button[data-action="sub"]')
          ?.classList.contains('is-active') === true`
      )
      ok(subActive === false, '下标按钮没有误亮')

      // 上标 → 下标：替换掉原来的记号，而不是写成 ^~文字~^。
      await clickBubble(ctx, '下标')
      const switched = await untilBodyWhere(ctx, (source) => source.includes('~上标字~'))
      ok(!switched.includes('^上标字^'), '上标记号被下标替换')
      ok(!switched.includes('~^') && !switched.includes('^~'), '没有叠出半截记号')
      await ctx.cdp.waitFor(
        `(() => {
          const sub = [...document.querySelectorAll('.notes-milk .ProseMirror .md-sub')]
            .find((el) => (el.textContent ?? '') === '上标字')
          return sub !== undefined
        })()`,
        { message: '切换后按下标画出来' }
      )
      const visible = await ctx.cdp.eval(`(() => {
        const p = [...document.querySelectorAll('.notes-milk .ProseMirror p')]
          .find((node) => (node.textContent ?? '').includes('上标字'))
        return p?.textContent ?? ''
      })()`)
      ok(!/[~^]/.test(visible), '正文里没有露出 ^ / ~ 字符')

      // 下标再点一次：同一种记号就取消。
      await selectInside(ctx, '上标字', '.md-sub')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-live-chrome .cm-selection-bubble button[data-action="sub"]')
          ?.classList.contains('is-active') === true`,
        { message: '下标按钮亮着' }
      )
      await clickBubble(ctx, '下标')
      const plain = await untilBodyWhere(
        ctx,
        (source) => !source.includes('~上标字~') && !source.includes('^上标字^')
      )
      ok(!plain.includes('~上标字~') && !plain.includes('^上标字^'), '同一种记号再点一次即取消')

      // 高亮 → 下标，同样只留一套记号。
      await selectInside(ctx, '高亮字', '.md-hl')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-live-chrome .cm-selection-bubble button[data-action="highlight"]')
          ?.classList.contains('is-active') === true`,
        { message: '高亮按钮按当前选区高亮' }
      )
      await clickBubble(ctx, '下标')
      const hl = await untilBodyWhere(ctx, (source) => source.includes('~高亮字~'))
      ok(!hl.includes('==高亮字=='), '高亮记号被下标替换')
    }
  },

  {
    id: 'live/script-short-drag',
    area: 'live',
    title: '实时档:单字上下标内部几像素的拖选在松手后仍保留，可以直接输入替换',
    tags: ['live', 'selection', 'mark', 'sup', 'sub', 'regression'],
    fixture: SCRIPT_DRAG_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .ProseMirror .md-sup') !== null`, {
        message: '上标按预览的样式画出来'
      })

      // 正向：从字形左缘拖到右缘，位移约 3px（远小于 ProseMirror 的 8px 单击阈值）。
      const sup = await glyphRect(ctx, '.md-sup', '2')
      ok(sup.width < 8, `单字上标足够窄（${sup.width.toFixed(2)}px）`)
      const supEnd = await dragInsideGlyph(ctx, sup, 'forward')
      await sleep(120)
      eq(
        await ctx.cdp.eval(`String(getSelection()?.toString() ?? '')`),
        '2',
        '上标里拖动时选区成立'
      )
      await ctx.cdp.mouse('mouseReleased', supEnd.x, supEnd.y, { buttons: 0 })
      await sleep(160)
      eq(
        await ctx.cdp.eval(`String(getSelection()?.toString() ?? '')`),
        '2',
        '松手后上标里的选区没有被收回'
      )
      // 真的替换得掉：说明 ProseMirror 的选区就是界面上看到的这一段。
      await ctx.typeText('Z')
      const replaced = await untilBodyWhere(ctx, (source) => source.includes('x^Z^'))
      includes(replaced, 'x^Z^', '在上标选区上输入直接替换原文')
      await ctx.pressLetter('z', 4)
      await untilBodyWhere(ctx, (source) => source.includes('x^2^'))

      // 反向：从右缘往左拖，方向不同也要保留。
      const supBack = await glyphRect(ctx, '.md-sup', '2')
      const backEnd = await dragInsideGlyph(ctx, supBack, 'backward')
      await sleep(120)
      eq(
        await ctx.cdp.eval(`String(getSelection()?.toString() ?? '')`),
        '2',
        '反向上标拖选成立'
      )
      await ctx.cdp.mouse('mouseReleased', backEnd.x, backEnd.y, { buttons: 0 })
      await sleep(160)
      eq(
        await ctx.cdp.eval(`String(getSelection()?.toString() ?? '')`),
        '2',
        '反向松手后选区仍在'
      )

      // 下标同一套边界。
      const sub = await glyphRect(ctx, '.md-sub', '2')
      ok(sub.width < 8, `单字下标足够窄（${sub.width.toFixed(2)}px）`)
      const subEnd = await dragInsideGlyph(ctx, sub, 'forward')
      await sleep(120)
      eq(
        await ctx.cdp.eval(`String(getSelection()?.toString() ?? '')`),
        '2',
        '下标里拖动时选区成立'
      )
      await ctx.cdp.mouse('mouseReleased', subEnd.x, subEnd.y, { buttons: 0 })
      await sleep(160)
      eq(
        await ctx.cdp.eval(`String(getSelection()?.toString() ?? '')`),
        '2',
        '松手后下标里的选区仍在'
      )
      const untouched = await ctx.body()
      includes(untouched, 'x^2^', '只框选时上标源码不变')
      includes(untouched, 'H~2~O', '只框选时下标源码不变')
    }
  },

  {
    id: 'live/bubble-active-slot-edges',
    area: 'live',
    title: '实时档:从上标 / 下标 / 高亮字形边缘拖选，浮条对应按钮亮起，换记号按整段占位替换',
    tags: ['live', 'chrome', 'selection', 'mark', 'sup', 'sub', 'regression'],
    fixture: SCRIPT_EDGE_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .ProseMirror .md-sup') !== null`, {
        message: '上标画出来'
      })

      // 真实鼠标贴着字形左右两沿拖过：锚点 / 焦点都可能停在零宽的藏记号里。
      const targets = [
        { selector: '.md-sup', text: '2', action: 'sup' },
        { selector: '.md-sub', text: '2', action: 'sub' },
        { selector: '.md-hl', text: '高', action: 'highlight' }
      ]
      for (const target of targets) {
        const rect = await glyphRect(ctx, target.selector, target.text)
        await dragAcrossGlyph(ctx, rect)
        await ctx.cdp.waitFor(
          `document.querySelector('.notes-live-chrome .cm-selection-bubble:not([hidden])') !== null`,
          { message: `选中 ${target.selector} 后浮条出现` }
        )
        await ctx.cdp.waitFor(
          `document.querySelector('.notes-live-chrome .cm-selection-bubble button[data-action="${target.action}"]')
            ?.getAttribute('aria-pressed') === 'true'`,
          { message: `${target.action} 按钮按当前选区亮起` }
        )
        const others = targets
          .filter((other) => other.action !== target.action)
          .map((other) => other.action)
        const pressed = await ctx.cdp.json(`(() => {
          const read = (id) => document
            .querySelector('.notes-live-chrome .cm-selection-bubble button[data-action="' + id + '"]')
            ?.getAttribute('aria-pressed')
          return Object.fromEntries(${JSON.stringify(others)}.map((id) => [id, read(id)]))
        })()`)
        for (const id of others) {
          eq(pressed[id], 'false', `${target.action} 选区里 ${id} 按钮没有误亮`)
        }
        await ctx.cdp.eval(`getSelection()?.removeAllRanges()`)
        await sleep(150)
      }

      // 像素命中把锚点放在哪一侧并不稳定；这里把 Range 起点明确放进开记号，
      // 复现「从字形左沿按下」时 ProseMirror 收下的那一种端点。
      const anchored = await ctx.cdp.json(`(() => {
        const root = document.querySelector('.notes-milk .ProseMirror')
        const el = [...(root?.querySelectorAll('.md-sup') ?? [])]
          .find((node) => (node.textContent ?? '').includes('2'))
        if (!el) return { ok: false, why: 'no-el' }
        // 上标前面还挨着一个零宽的边界光标锚点（空 span），要越过它找藏记号。
        let prev = el.previousSibling
        while (prev !== null && prev.textContent === '') prev = prev.previousSibling
        const startNode = prev === null ? null : prev.nodeType === 3 ? prev : prev.firstChild
        const textNode = el.firstChild
        if (startNode === null || textNode === null) {
          return { ok: false, why: 'no-node', prevNodeType: prev === null ? null : prev.nodeType }
        }
        const range = document.createRange()
        range.setStart(startNode, 0)
        range.setEnd(textNode, (textNode.textContent ?? '').length)
        const sel = document.getSelection()
        sel.removeAllRanges()
        sel.addRange(range)
        return { ok: true, prevClass: prev.nodeType === 3 ? null : (prev.className ?? null) }
      })()`)
      ok(anchored !== null && anchored.ok === true, `把选区起点放进上标记号（${JSON.stringify(anchored)}）`)
      includes(
        await ctx.cdp.eval(`String(getSelection()?.toString() ?? '')`),
        '\uE000',
        '选区端点确实落在零宽的私有区记号里'
      )
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-live-chrome .cm-selection-bubble button[data-action="sup"]')
          ?.getAttribute('aria-pressed') === 'true'`,
        { message: '端点在开记号里的选区也点亮上标按钮' }
      )

      // 换记号必须认这一整段占位：写成 `x~2~`，不能把私有区记号当普通文字包进去。
      await clickBubble(ctx, '下标')
      const switched = await untilBodyWhere(ctx, (source) => source.includes('x~2~'))
      ok(!switched.includes('x^2^'), '上标记号被下标整段替换')
      includes(switched, 'H~2~O', '同一段里另一个下标没被改到')
      ok(!switched.includes('\uE000'), '写回源码不带私有区占位')
    }
  },

  {
    id: 'live/slot-boundary-caret',
    area: 'live',
    title: '实时档:点上标右缘的光标不是零高隐藏记号，能直接接着输入且不写进私有区占位',
    tags: ['live', 'selection', 'mark', 'sup', 'caret', 'regression'],
    fixture: SCRIPT_DRAG_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .ProseMirror .md-sup') !== null`, {
        message: '上标画出来'
      })
      const sup = await glyphRect(ctx, '.md-sup', '2')
      const y = sup.top + sup.height / 2
      // 贴着字形右缘按一下：这里的插入点最容易落进零字号闭标记。
      await ctx.cdp.click(sup.right + 0.5, y)
      await ctx.cdp.waitFor(`document.activeElement?.closest('.ProseMirror') !== null`, {
        message: '点进编辑器'
      })
      const caret = await ctx.cdp.json(`(() => {
        const sel = document.getSelection()
        if (sel === null || !sel.isCollapsed || sel.anchorNode === null) return null
        const node = sel.anchorNode
        const el = node.nodeType === 1 ? node : node.parentElement
        const style = el === null ? null : getComputedStyle(el)
        const parentClass = el === null ? null : el.className
        const block = el === null ? null : el.closest('p')
        const blockStyle = block === null ? null : getComputedStyle(block)
        return {
          inHidden: el !== null && el.closest('.md-src-hidden') !== null,
          inSup: el !== null && el.closest('.md-sup') !== null,
          tag: node.nodeName,
          text: node.nodeType === 3 ? node.textContent : null,
          offset: sel.anchorOffset,
          parentClass,
          fontSize: style === null ? 0 : parseFloat(style.fontSize),
          lineHeight: style === null ? null : style.lineHeight,
          blockLineHeight: blockStyle === null ? null : blockStyle.lineHeight
        }
      })()`)
      ok(caret !== null, '点完有折叠光标')
      eq(caret.inHidden, false, `光标没有停在零字号隐藏记号里（${JSON.stringify(caret)}）`)
      ok(caret.fontSize > 0, `光标所在元素不是零字号（${caret.fontSize}px）`)
      ok(
        caret.lineHeight !== '0px',
        `光标所在行不是零行高（${JSON.stringify(caret)}）`
      )

      await ctx.typeText('X')
      const typed = await untilBodyWhere(
        ctx,
        (source) => /x\^2X\^|x\^2\^X/.test(source)
      )
      ok(/x\^2X\^|x\^2\^X/.test(typed), `输入的 X 落在上标记号外侧的合法位置，实际正文:\n${typed}`)
      ok(!typed.includes('\uE000'), '写回的 Markdown 里没有私有区占位符')
      // 其余记号原样保留。
      includes(typed, 'H~2~O', '同段的下标没有被连累')
      includes(typed, '混合 ^x^$a$后。', '行内公式及其相邻上标原样保留')
      await ctx.pressLetter('z', 4)
      const undone = await untilBodyWhere(
        ctx,
        (source) => !source.includes('x^2X^') && !source.includes('x^2^X')
      )
      includes(undone, 'x^2^', '撤销回到原始上标源码')
    }
  },

  {
    id: 'live/inline-atom-neighbors',
    area: 'live',
    title: '实时档:上标紧挨行内公式时，替换公式后面的字不会吞掉公式或上标',
    tags: ['live', 'selection', 'mark', 'sup', 'math', 'inline', 'regression'],
    fixture: SCRIPT_DRAG_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(
        `(() => {
          const p = [...document.querySelectorAll('.notes-milk .ProseMirror p')]
            .find((node) => (node.textContent ?? '').includes('混合'))
          return p !== null && p.querySelector('span[data-type="math_inline"]') !== null
        })()`,
        { timeout: 10_000, message: '行内公式按节点画出来' }
      )

      // 「后」是行内公式之后的第一段文字：拖选它再替换，端点映射跨过 atom 也不能错位。
      const hou = await glyphRect(ctx, 'p', '后')
      const end = await dragInsideGlyph(ctx, hou, 'forward')
      await sleep(120)
      eq(
        await ctx.cdp.eval(`String(getSelection()?.toString() ?? '')`),
        '后',
        '行内公式后面的字能拖选'
      )
      await ctx.cdp.mouse('mouseReleased', end.x, end.y, { buttons: 0 })
      await sleep(160)
      eq(
        await ctx.cdp.eval(`String(getSelection()?.toString() ?? '')`),
        '后',
        '松手后选区仍在'
      )
      await ctx.typeText('Q')
      const replaced = await untilBodyWhere(ctx, (source) => source.includes('$a$Q'))
      includes(replaced, '混合 ^x^$a$Q', '只替换了公式后面的字')
      includes(replaced, '$a$', '行内公式仍在')
      includes(replaced, '^x^', '紧挨着的上标仍在')
      ok(!replaced.includes('\uE000'), '写回的 Markdown 里没有私有区占位符')
      await ctx.pressLetter('z', 4)
      await untilBodyWhere(ctx, (source) => source.includes('$a$后'))
    }
  },

  {
    id: 'live/readonly-selection-ownership',
    area: 'live',
    title: '实时档:正文有旧选区时再框选表格里的只读文字，格式 / 剪切快捷键不会改动正文',
    tags: ['live', 'selection', 'table', 'readonly', 'regression'],
    fixture: CELL_TABLE_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-live-table') !== null`, {
        timeout: 15_000,
        message: '表格由预览画出来'
      })
      // 等挂载时可能发生的整篇替换 / 写回抖完，再取比较基线。
      await sleep(400)
      const before = await ctx.body()

      // 先在正文里拖出一个非空选区，让 ProseMirror 记住它。
      const words = await glyphRect(ctx, 'p', '改我')
      const wordsEnd = await dragInsideGlyph(ctx, words, 'forward')
      await ctx.cdp.mouse('mouseReleased', wordsEnd.x, wordsEnd.y, { buttons: 0 })
      await sleep(200)
      includes(
        await ctx.cdp.eval(`String(getSelection()?.toString() ?? '')`),
        '改',
        '正文选区成立'
      )
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-live-chrome .cm-selection-bubble:not([hidden])') !== null`,
        { message: '正文选区浮条出现' }
      )

      // 再去框选表格格子里的只读文字：DOM 选区换了归属，PM 选区故意留着旧的。
      const rect = await ctx.cdp.json(`(() => {
        const el = [...document.querySelectorAll('.notes-milk .md-live-table td .md-cell-body')].find(
          (e) => e.textContent.trim() === '流程图'
        )
        if (!el) return null
        el.scrollIntoView({ block: 'center' })
        const r = el.getBoundingClientRect()
        return { x: r.x, y: r.y, w: r.width, h: r.height }
      })()`)
      ok(rect !== null, '量到格子里的文字')
      const y = rect.y + rect.h / 2
      const x1 = rect.x + 2
      const x2 = rect.x + Math.min(rect.w - 2, 48)
      await ctx.cdp.mouse('mousePressed', x1, y, { buttons: 1 })
      for (let i = 1; i <= 6; i += 1) {
        await ctx.cdp.mouse('mouseMoved', x1 + ((x2 - x1) * i) / 6, y, { buttons: 1 })
        await sleep(25)
      }
      await ctx.cdp.mouse('mouseReleased', x2, y, { buttons: 0 })
      await sleep(160)
      includes(
        await ctx.cdp.eval(`String(getSelection()?.toString() ?? '')`),
        '流程图',
        '只读格子里的选区成立'
      )
      // 浮条只该在正文归属的选区上出现。
      eq(
        await ctx.cdp.eval(
          `document.querySelector('.notes-live-chrome .cm-selection-bubble:not([hidden])') === null`
        ),
        true,
        '只读选区上不显示正文格式浮条'
      )

      // 格式快捷键、剪切、退格都不能落到正文的旧选区上。
      await ctx.pressLetter('b', 4)
      await sleep(300)
      await ctx.pressLetter('x', 4)
      await sleep(300)
      await ctx.press('Backspace')
      await sleep(300)
      eq(await ctx.body(), before, '正文源码没有被只读选区的快捷键改动')
    }
  },

  {
    id: 'live/module-select-delete',
    area: 'live',
    title: '实时档:单击选中图片 / 表格 / 图表,Delete 删掉整块并写回源码',
    tags: ['live', 'module', 'media', 'table', 'diagram'],
    fixture: MODULE_STACK_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-milk .md-live-media img.md-img')?.complete === true`,
        { timeout: 10_000, message: '图片加载完成' }
      )

      const media = await centerOf(ctx, '.notes-milk .md-live-media')
      await ctx.cdp.click(media.x, media.y)
      await ctx.cdp.waitFor(
        `document.querySelector('.live-module-layer')?.dataset.selected === 'media'`,
        { message: '图片被选中' }
      )
      await ctx.cdp.waitFor(
        `document.querySelector('.live-module-ring')?.hidden === false`,
        { message: '选中描边出现' }
      )
      await ctx.press('Delete')
      const afterImage = await untilBodyWhere(ctx, (source) => !source.includes('![示意图]'))
      ok(!afterImage.includes('![示意图]'), '图片块从源码里删掉')

      // 实时档单击格子是进编辑 —— 选中整表要点表格外框的留白。
      const table = await tableFramePoint(ctx, '.notes-milk .md-live-table .md-table')
      await ctx.cdp.click(table.x, table.y)
      await ctx.cdp.waitFor(
        `document.querySelector('.live-module-layer')?.dataset.selected === 'table'`,
        { message: '表格被选中' }
      )
      await ctx.press('Delete')
      const afterTable = await untilBodyWhere(ctx, (source) => !source.includes('| 甲 |'))
      ok(!afterTable.includes('| 甲 |'), '表格从源码里删掉')

      const diagram = await centerOf(ctx, '.notes-milk .md-live-fence')
      await ctx.cdp.click(diagram.x, diagram.y)
      await ctx.cdp.waitFor(
        `document.querySelector('.live-module-layer')?.dataset.selected === 'diagram'`,
        { message: '图表被选中' }
      )
      await ctx.press('Delete')
      const afterDiagram = await untilBodyWhere(ctx, (source) => !source.includes('mermaid'))
      ok(!afterDiagram.includes('graph TD'), '图表围栏从源码里删掉')
      includes(afterDiagram, '模块后面的段落。', '后面的段落还在')
    }
  },

  {
    id: 'live/module-hover-delete',
    area: 'live',
    title: '实时档:引用块 / 折叠块 / 普通代码块悬停出外框与右上角角标,点角标整块删除',
    tags: ['live', 'module', 'quote', 'details', 'code'],
    fixture: MODULE_HOVER_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk blockquote.md-quote') !== null`, {
        message: '引用块画出来'
      })
      await hoverModule(ctx, '.notes-milk blockquote.md-quote')
      await clickModuleBadge(ctx)
      const afterQuote = await untilBodyWhere(ctx, (source) => !source.includes('引用正文'))
      ok(!afterQuote.includes('引用正文'), '引用块从源码里删掉')

      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-live-details') !== null`, {
        message: '折叠块画出来'
      })
      await hoverModule(ctx, '.notes-milk .md-live-details')
      await clickModuleBadge(ctx)
      const afterDetails = await untilBodyWhere(ctx, (source) => !source.includes('<details'))
      ok(!afterDetails.includes('折叠正文。'), '折叠块从源码里删掉')

      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .milkdown-code-block') !== null`, {
        message: '代码块还在'
      })
      await hoverModule(ctx, '.notes-milk .milkdown-code-block')
      await clickModuleBadge(ctx)
      const afterCode = await untilBodyWhere(ctx, (source) => !source.includes('echo chip'))
      ok(!afterCode.includes('echo chip'), '代码块从源码里删掉')
      includes(afterCode, '后面。', '代码块后面的段落还在')
    }
  },

  {
    id: 'live/module-hover-frame',
    area: 'live',
    title: '实时档:浮层外框与原生缩放框像素级重合,不再出现双描边',
    tags: ['live', 'module', 'table', 'frame', 'regression'],
    fixture: MODULE_STACK_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-milk .md-live-table .md-table') !== null`,
        { message: '表格画出来' }
      )
      const point = await centerOf(ctx, '.notes-milk .md-live-table .md-table')
      await ctx.cdp.mouse('mouseMoved', point.x, point.y, {
        button: 'none',
        buttons: 0,
        clickCount: 0
      })
      await ctx.cdp.waitFor(
        `document.querySelector('.live-module-ring')?.hidden === false &&
         document.querySelector('.live-module-delete')?.hidden === false`,
        { message: '外框与角标出现' }
      )
      eq(
        await ctx.cdp.eval(
          `document.querySelector('.notes-milk').hasAttribute('data-live-modules')`
        ),
        true,
        '根节点挂了浮层标记'
      )
      eq(
        await ctx.cdp.eval(
          `getComputedStyle(document.querySelector('.notes-milk .md-live-table .md-table')).outlineStyle`
        ),
        'none',
        '原生悬停描边被浮层接管'
      )
      eq(
        await ctx.cdp.eval(
          `getComputedStyle(document.querySelector('.live-module-ring')).outlineStyle`
        ),
        'solid',
        '浮层用同一圈描边'
      )
      eq(
        await ctx.cdp.eval(
          `(() => { const a = document.querySelector('.live-module-delete').getBoundingClientRect(); const b = document.querySelector('.notes-milk .md-live-table .md-resize-handle').getBoundingClientRect(); return Math.round(a.width) + 'x' + Math.round(a.height) + '/' + Math.round(b.width) + 'x' + Math.round(b.height) })()`
        ),
        '20x20/20x20',
        '删除角标与右下角缩放柄同尺寸'
      )
      eq(
        await ctx.cdp.eval(
          `Number(getComputedStyle(document.querySelector('.notes-milk .md-live-table .md-resize-handle')).zIndex) >
           Number(getComputedStyle(document.querySelector('.live-module-layer')).zIndex)`
        ),
        true,
        '缩放柄压在模块外框浮层之上,描边不会从按钮中间穿过去'
      )
    }
  },

  {
    id: 'live/module-hover-frame-only',
    area: 'live',
    title:
      '实时档:模块外框与删除角标只在指针落到组件盒时出现,图片 / PDF 包裹层的空白处不算',
    tags: ['live', 'module', 'media', 'pdf', 'hover', 'regression'],
    fixture: MODULE_HOVER_AREA_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-milk .md-live-media .md-media-box[data-kind="image"]') !== null &&
         document.querySelector('.notes-milk .md-live-media .md-media-box[data-kind="pdf"]') !== null`,
        { message: '图片与 PDF 都画出来' }
      )
      const move = (x, y) =>
        ctx.cdp.mouse('mouseMoved', Math.round(x), Math.round(y), {
          button: 'none',
          buttons: 0,
          clickCount: 0
        })
      const hoverHidden = () =>
        ctx.cdp.eval(
          `document.querySelector('.live-module-ring')?.hidden === true &&
           document.querySelector('.live-module-delete')?.hidden === true`
        )
      const hoverShown = () =>
        ctx.cdp.waitFor(
          `document.querySelector('.live-module-ring')?.hidden === false &&
           document.querySelector('.live-module-delete')?.hidden === false`,
          { message: '外框与角标出现' }
        )
      // 包裹层（.md-live-media）整宽，组件盒（.md-media-box）只有定宽。
      // 返回组件盒右侧到包裹层右缘之间的空白点，以及盒中心 / 缩放柄落点。
      const geometry = (kind) =>
        ctx.cdp.json(`(() => {
          const wrapper = Array.from(document.querySelectorAll('.notes-milk .md-live-media'))
            .find((el) => el.querySelector('.md-media-box[data-kind=${JSON.stringify(kind)}]') !== null)
          if (wrapper === undefined) return null
          wrapper.scrollIntoView({ block: 'center' })
          const box = wrapper.querySelector('.md-media-box[data-kind=${JSON.stringify(kind)}]')
          const w = wrapper.getBoundingClientRect()
          const b = box.getBoundingClientRect()
          const handle = box.querySelector('.md-resize-handle')
          const h = handle === null ? null : handle.getBoundingClientRect()
          return {
            gap: Math.round(w.right - b.right),
            box: { cx: Math.round(b.left + b.width / 2), cy: Math.round(b.top + b.height / 2) },
            blank: { x: Math.round((b.right + w.right) / 2), y: Math.round(b.top + b.height / 2) },
            handle: h === null ? null : { cx: Math.round(h.right - 3), cy: Math.round(h.bottom - 3) }
          }
        })()`)

      const image = await geometry('image')
      ok(image !== null, '找到图片的包裹层')
      ok(image.gap > 30, `图片包裹层右侧有空白（gap=${image.gap}）`)
      await move(image.blank.x, image.blank.y)
      await sleep(500)
      eq(await hoverHidden(), true, '指针在图片旁空白处停留后仍不出外框')
      await move(image.box.cx, image.box.cy)
      await hoverShown()
      await move(image.blank.x, image.blank.y)
      await ctx.cdp.waitFor(
        `document.querySelector('.live-module-ring')?.hidden === true &&
         document.querySelector('.live-module-delete')?.hidden === true`,
        { message: '离开图片组件盒后外框收起' }
      )

      const pdf = await geometry('pdf')
      ok(pdf !== null, '找到 PDF 的包裹层')
      ok(pdf.gap > 30, `PDF 包裹层右侧有空白（gap=${pdf.gap}）`)
      await move(pdf.blank.x, pdf.blank.y)
      await sleep(500)
      eq(await hoverHidden(), true, '指针在 PDF 旁空白处停留后仍不出外框')
      // iframe 内部吞掉父文档的 pointermove，PDF 靠常驻缩放柄触发（与缩放柄同一触发区）。
      ok(pdf.handle !== null, 'PDF 有缩放柄')
      await move(pdf.handle.cx, pdf.handle.cy)
      await hoverShown()
      await move(pdf.blank.x, pdf.blank.y)
      await ctx.cdp.waitFor(
        `document.querySelector('.live-module-ring')?.hidden === true &&
         document.querySelector('.live-module-delete')?.hidden === true`,
        { message: '离开 PDF 组件盒后外框收起' }
      )

      // 整块铺满的模块不受影响：表格 / 引用照旧悬停出框。
      const table = await centerOf(ctx, '.notes-milk .md-live-table .md-table')
      await move(table.x, table.y)
      await hoverShown()
      const quote = await centerOf(ctx, '.notes-milk blockquote.md-quote')
      await move(quote.x, quote.y)
      await hoverShown()
    }
  },

  {
    id: 'live/module-hover-while-selected',
    area: 'live',
    title:
      '实时档:在第一张表格里落光标后悬停另一张表格,同时只高亮指针所在的那块,外框与角标和缩放柄同进同出',
    tags: ['live', 'module', 'table', 'hover', 'select', 'regression'],
    fixture: MODULE_TWO_TABLE_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(
        `document.querySelectorAll('.notes-milk .md-live-table .md-table').length === 2`,
        { message: '两张表格都画出来' }
      )
      // 量两张表；把第二张滚到视口中间，第一张仍在视野里。
      const geometry = await ctx.cdp.json(`(() => {
        const frames = Array.from(document.querySelectorAll('.notes-milk .md-live-table .md-table'))
        const second = frames[1]
        second.scrollIntoView({ block: 'center' })
        const frame = (el) => {
          const r = el.getBoundingClientRect()
          return { cx: Math.round(r.left + r.width / 2), cy: Math.round(r.top + r.height / 2) }
        }
        return {
          a: frame(frames[0]),
          b: frame(frames[1]),
          heading: frame(document.querySelector('.notes-milk h1'))
        }
      })()`)
      const move = (x, y) =>
        ctx.cdp.mouse('mouseMoved', Math.round(x), Math.round(y), {
          button: 'none',
          buttons: 0,
          clickCount: 0
        })
      // 外框是否正压在第 idx 张表格的组件盒上（±2px）。
      const ringOn = (idx) =>
        ctx.cdp.eval(`(() => {
          const frames = Array.from(document.querySelectorAll('.notes-milk .md-live-table .md-table'))
          const ring = document.querySelector('.live-module-ring')
          if (frames.length < 2 || ring === null || ring.hidden) return false
          const f = frames[${idx}].getBoundingClientRect()
          const r = ring.getBoundingClientRect()
          return Math.abs(f.left - r.left) <= 2 && Math.abs(f.top - r.top) <= 2 &&
            Math.abs(f.width - r.width) <= 2 && Math.abs(f.height - r.height) <= 2
        })()`)
      const selectedKind = () =>
        ctx.cdp.eval(
          `document.querySelector('.live-module-layer')?.dataset.selected ?? null`
        )

      // 第一张表的框边留白点一下：选中外层表格模块（单击格子现在只进编辑）。
      const aFrame = await tableFramePoint(ctx, '.notes-milk .md-live-table .md-table', {
        scroll: false
      })
      await move(aFrame.x, aFrame.y)
      await ctx.cdp.click(aFrame.x, aFrame.y)
      await ctx.cdp.waitFor(
        `document.querySelector('.live-module-layer')?.dataset.selected === 'table' &&
         document.querySelector('.live-module-ring')?.hidden === false`,
        { message: '第一张表格选中并出外框' }
      )
      eq(await ringOn(0), true, '外框压在第一张表格上')

      // 悬停第二张表：外框从第一张滑过去。直接改坐标不会出现落在两张表之间的一帧。
      await watchRing(ctx)
      await move(geometry.b.cx, geometry.b.cy)
      await ctx.cdp.waitFor(
        `(() => {
          const frames = Array.from(document.querySelectorAll('.notes-milk .md-live-table .md-table'))
          if (frames.length < 2) return false
          const a = frames[0].getBoundingClientRect().top
          const b = frames[1].getBoundingClientRect().top
          return (window.__ringSamples ?? []).some((s) => s.top > a + 4 && s.top < b - 4)
        })()`,
        { message: '外框从第一张表格滑向第二张，中间有一帧' }
      )
      await stopRingWatch(ctx)
      await ctx.cdp.waitFor(`(() => {
        const frames = Array.from(document.querySelectorAll('.notes-milk .md-live-table .md-table'))
        const ring = document.querySelector('.live-module-ring')
        if (frames.length < 2 || ring === null || ring.hidden) return false
        const f = frames[1].getBoundingClientRect()
        const r = ring.getBoundingClientRect()
        return Math.abs(f.left - r.left) <= 2 && Math.abs(f.top - r.top) <= 2
      })()`, { message: '外框挪到第二张表格' })
      eq(await ringOn(1), true, '悬停时外框跟着第二张表格')
      eq(await ringOn(0), false, '第一张表格的外框已经收起')
      eq(
        await ctx.cdp.eval(
          `document.querySelector('.live-module-delete')?.hidden === false`
        ),
        true,
        '角标仍在（跟着外框）'
      )
      eq(await selectedKind(), 'table', '选中状态没有被悬停清掉')

      // 右下角缩放柄也属于组件本身：角柄亮着时外框 / 角标必须在，同一时机。
      const handle = await ctx.cdp.json(`(() => {
        const frames = Array.from(document.querySelectorAll('.notes-milk .md-live-table .md-table'))
        const block = frames[0].closest('.md-table-block')
        const el = block?.querySelector(':scope > .md-resize-handle')
        if (el === null || el === undefined) return null
        const r = el.getBoundingClientRect()
        return { cx: Math.round(r.left + r.width / 2), cy: Math.round(r.top + r.height / 2) }
      })()`)
      ok(handle !== null, '第一张表格有右下角缩放柄')
      await move(handle.cx, handle.cy)
      // 外框从第二张滑回第一张要 200ms。角柄一 hover 就亮，不能在滑到一半时量矩形。
      await ctx.cdp.waitFor(`(() => {
        const block = document.querySelectorAll('.notes-milk .md-live-table .md-table-block')[0]
        const h = block?.querySelector(':scope > .md-resize-handle')
        const frames = Array.from(document.querySelectorAll('.notes-milk .md-live-table .md-table'))
        const ring = document.querySelector('.live-module-ring')
        if (h === null || h === undefined || frames.length < 1 || ring === null || ring.hidden) return false
        if (!(Number(getComputedStyle(h).opacity) > 0.5)) return false
        const f = frames[0].getBoundingClientRect()
        const r = ring.getBoundingClientRect()
        return Math.abs(f.left - r.left) <= 2 && Math.abs(f.top - r.top) <= 2 &&
          Math.abs(f.width - r.width) <= 2 && Math.abs(f.height - r.height) <= 2
      })()`, { message: '角柄亮着，外框滑回第一张表格' })
      eq(await ringOn(0), true, '悬停缩放柄时外框仍压在第一张表格上')

      // 指针挪到标题（不是组件盒）：外框、角标和缩放柄一起收起，选中状态保留。
      await move(geometry.heading.cx, geometry.heading.cy)
      await ctx.cdp.waitFor(
        `document.querySelector('.live-module-ring')?.hidden === true &&
         document.querySelector('.live-module-delete')?.hidden === true`,
        { message: '指针离开组件后外框与角标收起' }
      )
      const handleOpacity = await ctx.cdp.eval(
        `(() => { const block = document.querySelectorAll('.notes-milk .md-live-table .md-table-block')[0]; const h = block?.querySelector(':scope > .md-resize-handle'); return h === null || h === undefined ? null : getComputedStyle(h).opacity })()`
      )
      eq(handleOpacity, '0', '缩放柄同步收起')
      eq(await selectedKind(), 'table', '选中状态一直保留')
    }
  },

  {
    id: 'live/module-ring-glides',
    area: 'live',
    title:
      '实时档:模块外框从一块滑到另一块，左右相邻、从引用缩进代码块再涨回去，以及隔着正文收起后再滑，都经过中间矩形',
    tags: ['live', 'module', 'hover', 'regression'],
    fixture: MODULE_RING_GLIDE_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(
        `document.querySelectorAll('.notes-milk .md-media-box').length >= 2 &&
         document.querySelector('.notes-milk blockquote.md-quote .milkdown-code-block') !== null`,
        { message: '两张图和引用里的代码块都画出来' }
      )
      const move = (x, y) =>
        ctx.cdp.mouse('mouseMoved', Math.round(x), Math.round(y), {
          button: 'none',
          buttons: 0,
          clickCount: 0
        })
      const ringMatches = (selector) =>
        ctx.cdp.eval(`(() => {
          const el = document.querySelector(${JSON.stringify(selector)})
          const ring = document.querySelector('.live-module-ring')
          if (!(el instanceof Element) || ring === null || ring.hidden) return false
          const f = el.getBoundingClientRect()
          const r = ring.getBoundingClientRect()
          return Math.abs(f.left - r.left) <= 2 && Math.abs(f.top - r.top) <= 2 &&
            Math.abs(f.width - r.width) <= 2 && Math.abs(f.height - r.height) <= 2
        })()`)

      const images = await ctx.cdp.json(`(() => {
        const imgs = Array.from(document.querySelectorAll('.notes-milk .md-media-box')).slice(0, 2)
        imgs[0].scrollIntoView({ block: 'center' })
        const box = (el) => {
          const r = el.getBoundingClientRect()
          return { left: r.left, top: r.top, width: r.width, cx: r.left + r.width / 2, cy: r.top + r.height / 2 }
        }
        return { a: box(imgs[0]), b: box(imgs[1]) }
      })()`)
      ok(
        images.b.left - images.a.left > 20,
        `两张图左右并排（左缘差 ${Math.round(images.b.left - images.a.left)}px）`
      )
      await move(images.a.cx, images.a.cy)
      await ctx.cdp.waitFor(
        `document.querySelector('.live-module-ring')?.hidden === false`,
        { message: '左边的图出外框' }
      )
      eq(await ringMatches('.notes-milk .md-media-box'), true, '外框先压在左边的图上')
      await watchRing(ctx)
      await move(images.b.cx, images.b.cy)
      await ctx.cdp.waitFor(
        `(() => {
          const imgs = Array.from(document.querySelectorAll('.notes-milk .md-media-box')).slice(0, 2)
          if (imgs.length < 2) return false
          const a = imgs[0].getBoundingClientRect().left
          const b = imgs[1].getBoundingClientRect().left
          return (window.__ringSamples ?? []).some((s) => s.left > a + 4 && s.left < b - 4)
        })()`,
        { message: '外框从左边的图滑向右边，中间有一帧' }
      )
      await stopRingWatch(ctx)
      await ctx.cdp.waitFor(
        `(() => {
          const img = document.querySelectorAll('.notes-milk .md-media-box')[1]
          const ring = document.querySelector('.live-module-ring')
          if (!(img instanceof Element) || ring === null || ring.hidden) return false
          const f = img.getBoundingClientRect()
          const r = ring.getBoundingClientRect()
          return Math.abs(f.left - r.left) <= 2 && Math.abs(f.top - r.top) <= 2 &&
            Math.abs(f.width - r.width) <= 2 && Math.abs(f.height - r.height) <= 2
        })()`,
        { message: '外框落在右边的图上' }
      )

      const points = await ctx.cdp.json(`(() => {
        const quote = document.querySelector('.notes-milk blockquote.md-quote')
        quote.scrollIntoView({ block: 'center' })
        const text = Array.from(quote.querySelectorAll('p')).find((p) =>
          (p.textContent ?? '').includes('引用里的一行字')
        )
        const code = quote.querySelector('.milkdown-code-block')
        const box = (el) => {
          const r = el.getBoundingClientRect()
          return { cx: r.left + r.width / 2, cy: r.top + r.height / 2 }
        }
        return { text: box(text), code: box(code) }
      })()`)
      await move(points.text.cx, points.text.cy)
      await ctx.cdp.waitFor(
        `(() => {
          const quote = document.querySelector('.notes-milk blockquote.md-quote')
          const ring = document.querySelector('.live-module-ring')
          if (!(quote instanceof Element) || ring === null || ring.hidden) return false
          const f = quote.getBoundingClientRect()
          const r = ring.getBoundingClientRect()
          return Math.abs(f.width - r.width) <= 2 && Math.abs(f.left - r.left) <= 2
        })()`,
        { message: '外框先压在引用上' }
      )
      await watchRing(ctx)
      await move(points.code.cx, points.code.cy)
      await ctx.cdp.waitFor(
        `(() => {
          const quote = document.querySelector('.notes-milk blockquote.md-quote')
          const code = quote?.querySelector('.milkdown-code-block')
          if (!(quote instanceof Element) || !(code instanceof Element)) return false
          const qw = quote.getBoundingClientRect().width
          const cw = code.getBoundingClientRect().width
          const lo = Math.min(qw, cw)
          const hi = Math.max(qw, cw)
          return (window.__ringSamples ?? []).some((s) => s.width > lo + 4 && s.width < hi - 4)
        })()`,
        { message: '外框从引用缩进代码块，中间有一帧' }
      )
      await stopRingWatch(ctx)
      // 中间帧一出现过渡还没走完，先等它落定再比 ±2px。
      await ctx.cdp.waitFor(
        `(() => {
          const el = document.querySelector('.notes-milk blockquote.md-quote .milkdown-code-block')
          const ring = document.querySelector('.live-module-ring')
          if (!(el instanceof Element) || ring === null || ring.hidden) return false
          const f = el.getBoundingClientRect()
          const r = ring.getBoundingClientRect()
          return Math.abs(f.left - r.left) <= 2 && Math.abs(f.top - r.top) <= 2 &&
            Math.abs(f.width - r.width) <= 2 && Math.abs(f.height - r.height) <= 2
        })()`,
        { message: '外框缩进引用里的代码块' }
      )
      eq(
        await ringMatches('.notes-milk blockquote.md-quote .milkdown-code-block'),
        true,
        '外框落在引用里的代码块上'
      )

      await watchRing(ctx)
      await move(points.text.cx, points.text.cy)
      await ctx.cdp.waitFor(
        `(() => {
          const quote = document.querySelector('.notes-milk blockquote.md-quote')
          const code = quote?.querySelector('.milkdown-code-block')
          if (!(quote instanceof Element) || !(code instanceof Element)) return false
          const qw = quote.getBoundingClientRect().width
          const cw = code.getBoundingClientRect().width
          const lo = Math.min(qw, cw)
          const hi = Math.max(qw, cw)
          return (window.__ringSamples ?? []).some((s) => s.width > lo + 4 && s.width < hi - 4)
        })()`,
        { message: '外框从代码块涨回引用，中间有一帧' }
      )
      await stopRingWatch(ctx)
      await ctx.cdp.waitFor(
        `(() => {
          const el = document.querySelector('.notes-milk blockquote.md-quote')
          const ring = document.querySelector('.live-module-ring')
          if (!(el instanceof Element) || ring === null || ring.hidden) return false
          const f = el.getBoundingClientRect()
          const r = ring.getBoundingClientRect()
          return Math.abs(f.left - r.left) <= 2 && Math.abs(f.top - r.top) <= 2 &&
            Math.abs(f.width - r.width) <= 2 && Math.abs(f.height - r.height) <= 2
        })()`,
        { message: '外框涨回引用' }
      )
      eq(await ringMatches('.notes-milk blockquote.md-quote'), true, '外框落回引用上')

      // 隔着一行字、并且外框已经收起：仍要从上一段滑到下一段。直接改坐标不会有中间那一帧。
      const fences = await ctx.cdp.json(`(() => {
        const blocks = Array.from(
          document.querySelectorAll('.notes-milk .ProseMirror > .milkdown-code-block')
        )
        const gap = Array.from(document.querySelectorAll('.notes-milk p')).find((p) =>
          (p.textContent ?? '').includes('两段围栏之间的正文')
        )
        if (blocks.length < 2 || !(gap instanceof Element)) return { count: blocks.length, a: null, b: null, gap: null }
        blocks[0].scrollIntoView({ block: 'center' })
        const box = (el) => {
          const r = el.getBoundingClientRect()
          return { top: r.top, cx: r.left + r.width / 2, cy: r.top + r.height / 2 }
        }
        return { a: box(blocks[0]), b: box(blocks[1]), gap: box(gap), count: blocks.length }
      })()`)
      ok(fences.a !== null && fences.gap !== null, '两段围栏和中间的正文都在')
      ok(fences.count >= 2, '两段上下堆着的代码围栏')
      ok(fences.b.top - fences.a.top > 8, '两段围栏上下分开')
      await move(fences.a.cx, fences.a.cy)
      await ctx.cdp.waitFor(
        `(() => {
          const el = document.querySelector('.notes-milk .ProseMirror > .milkdown-code-block')
          const ring = document.querySelector('.live-module-ring')
          if (!(el instanceof Element) || ring === null || ring.hidden) return false
          const f = el.getBoundingClientRect()
          const r = ring.getBoundingClientRect()
          return Math.abs(f.top - r.top) <= 2 && Math.abs(f.left - r.left) <= 2
        })()`,
        { message: '外框先压在第一段代码围栏上' }
      )
      await move(fences.gap.cx, fences.gap.cy)
      await ctx.cdp.waitFor(
        `document.querySelector('.live-module-ring')?.hidden === true`,
        { message: '指针停在两段围栏之间，外框收起' }
      )
      await watchRing(ctx)
      await move(fences.b.cx, fences.b.cy)
      await ctx.cdp.waitFor(
        `(() => {
          const blocks = Array.from(
            document.querySelectorAll('.notes-milk .ProseMirror > .milkdown-code-block')
          )
          if (blocks.length < 2) return false
          const a = blocks[0].getBoundingClientRect().top
          const b = blocks[1].getBoundingClientRect().top
          return (window.__ringSamples ?? []).some((s) => s.top > a + 4 && s.top < b - 4)
        })()`,
        { message: '外框收起后仍从第一段围栏滑向第二段，中间有一帧' }
      )
      await stopRingWatch(ctx)
      await ctx.cdp.waitFor(
        `(() => {
          const el = document.querySelectorAll('.notes-milk .ProseMirror > .milkdown-code-block')[1]
          const ring = document.querySelector('.live-module-ring')
          if (!(el instanceof Element) || ring === null || ring.hidden) return false
          const f = el.getBoundingClientRect()
          const r = ring.getBoundingClientRect()
          return Math.abs(f.left - r.left) <= 2 && Math.abs(f.top - r.top) <= 2 &&
            Math.abs(f.width - r.width) <= 2 && Math.abs(f.height - r.height) <= 2
        })()`,
        { message: '外框落在第二段代码围栏上' }
      )
    }
  },

  {
    id: 'live/chrome-stacking',
    area: 'live',
    title:
      '实时档:选中浮条 / 块手柄压过正文里所有定位控件(模块外框、缩放角柄、表格手柄、代码语言菜单);预览右缘的大纲又整层压过正文',
    tags: ['live', 'chrome', 'outline', 'stack', 'regression'],
    fixture: MODULE_STACK_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-milk .notes-live-chrome') !== null`,
        { message: '实时档浮层建好' }
      )
      const z = (selector) =>
        ctx.cdp.eval(
          `Number(getComputedStyle(document.querySelector(${JSON.stringify(selector)})).zIndex)`
        )

      eq(
        await ctx.cdp.eval(
          `getComputedStyle(document.querySelector('.notes-preview')).isolation`
        ),
        'isolate',
        '预览栏自成层叠上下文,正文里的 z-index 只在内部比较'
      )
      const chromeZ = await z('.notes-live-chrome')
      const washZ = await z('.notes-live-wash')
      ok(washZ < 0, `悬停底色层(${washZ})落在正文和所有控件下方，不盖到菜单`)
      ok(chromeZ > (await z('.live-module-layer')), `浮条层(${chromeZ})压过模块外框层`)
      ok(chromeZ > (await z('.live-callout-layer')), `浮条层(${chromeZ})压过提示块菜单层`)
      // 正文里除浮层自己之外最高的定位元素：缩放角柄 11、表格手柄 50、
      // 拖动预览 100、代码块语言菜单 999……浮条层必须比它们都高。
      const innerMax = await ctx.cdp.eval(`(() => {
        let max = 0
        for (const el of document.querySelectorAll('.notes-preview *')) {
          if (el.closest('.notes-live-chrome') !== null) continue
          const cs = getComputedStyle(el)
          if (cs.position === 'static') continue
          const value = Number(cs.zIndex)
          if (Number.isFinite(value)) max = Math.max(max, value)
        }
        return max
      })()`)
      ok(chromeZ > innerMax, `浮条层(${chromeZ})压过正文所有定位控件(${innerMax})`)
      ok((await z('.preview-outline')) > 0, '大纲挂在预览栏外，永远比整层正文高')

      // 行为上再验一次：在预览里放一块 z-index:999 的实心占位，展开右缘目录，
      // 卡片与它重叠的地方命中的必须是卡片 —— 只看计算样式证明不了「谁盖住谁」。
      await ctx.cdp.waitFor(`document.querySelector('.preview-outline-handle') !== null`, {
        message: '右缘大纲出现'
      })
      await ctx.hoverPreviewOutline()
      const covered = await ctx.cdp.eval(`(() => {
        const preview = document.querySelector('.notes-preview')
        const cardEl = document.querySelector('.preview-outline-card')
        const card = cardEl.getBoundingClientRect()
        const box = preview.getBoundingClientRect()
        const el = document.createElement('div')
        el.id = 'e2e-stack-probe'
        el.style.cssText =
          'position:absolute;pointer-events:auto;background:rgb(255,0,0);width:120px;' +
          'height:' + Math.max(16, Math.round(card.height - 8)) + 'px;z-index:999;' +
          'left:' + Math.round(card.left - box.left) + 'px;' +
          'top:' + Math.round(preview.scrollTop + card.top - box.top + 4) + 'px'
        preview.append(el)
        const x = Math.round(card.left + 30)
        const y = Math.round(card.top + Math.max(8, card.height / 2))
        const hit = document.elementFromPoint(x, y)
        const covered = cardEl.contains(hit)
        el.remove()
        return {
          covered,
          hit: hit === null ? 'null' : hit.tagName + '.' + (hit.className || '').toString().slice(0, 36),
          card: { left: Math.round(card.left), top: Math.round(card.top), h: Math.round(card.height) }
        }
      })()`)
      eq(
        covered.covered,
        true,
        `目录卡片盖住正文里 z-index:999 的控件（命中 ${covered.hit}，卡片 ${JSON.stringify(covered.card)}）`
      )
    }
  },

  {
    id: 'live/module-table-row-frame',
    area: 'live',
    title: '实时档:选中表格行 / 列时,模块外框与删除角标和原生表格框一起收起',
    tags: ['live', 'module', 'table', 'frame', 'regression'],
    fixture: MODULE_STACK_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-milk .md-live-table .md-table-row-handle:not(.locked)') !== null`,
        { message: '表格行手柄画出来' }
      )

      const table = await centerOf(ctx, '.notes-milk .md-live-table .md-table')
      await ctx.cdp.mouse('mouseMoved', table.x, table.y, {
        button: 'none',
        buttons: 0,
        clickCount: 0
      })
      await ctx.cdp.waitFor(
        `document.querySelector('.live-module-ring')?.hidden === false &&
         document.querySelector('.live-module-delete')?.hidden === false`,
        { message: '外框与删除角标先出现' }
      )

      // 指针移到行手柄：原生表格框让位，模块外框和角标也要同时收起。
      const handle = await centerOf(
        ctx,
        '.notes-milk .md-live-table .md-table-row-handle:not(.locked)'
      )
      await ctx.cdp.mouse('mouseMoved', handle.x, handle.y, {
        button: 'none',
        buttons: 0,
        clickCount: 0
      })
      await ctx.cdp.waitFor(
        `document.querySelector('.live-module-ring')?.hidden === true &&
         document.querySelector('.live-module-delete')?.hidden === true`,
        { message: '悬停行手柄时外框和角标收起' }
      )
      eq(
        await ctx.cdp.eval(
          `getComputedStyle(document.querySelector('.notes-milk .md-live-table .md-resize-handle')).pointerEvents`
        ),
        'none',
        '行 / 列操作期间收起的缩放柄也让出指针'
      )

      // 点一下选中整行：菜单出现，外框仍保持收起。
      await ctx.cdp.click(handle.x, handle.y)
      await ctx.cdp.waitFor(`document.querySelector('.md-table-selection-menu') !== null`, {
        message: '行选中菜单出现'
      })
      // 选中态的手柄会填强调色:填充的靠外两个角收圆,和手柄自己的描边对齐。
      const rowCorners = await ctx.cdp.json(`(() => {
        const h = document.querySelector('.notes-milk .md-live-table .md-table-row-handle.active')
        if (h === null) return null
        const cs = getComputedStyle(h)
        return { tl: cs.borderTopLeftRadius, bl: cs.borderBottomLeftRadius }
      })()`)
      ok(rowCorners !== null, '行手柄进入选中态')
      eq(rowCorners.tl, '4px', '选中行的手柄左上角收圆')
      eq(rowCorners.bl, '4px', '选中行的手柄左下角收圆')
      eq(
        await ctx.cdp.eval(`document.querySelector('.live-module-ring')?.hidden === true`),
        true,
        '选中行后外框仍收起'
      )
      eq(
        await ctx.cdp.eval(`document.querySelector('.live-module-delete')?.hidden === true`),
        true,
        '选中行后删除角标仍收起'
      )
      // 手柄是 120ms 淡出的：选中后先等过渡收完，再断言“不显示”。
      await ctx.cdp.waitFor(
        `[...document.querySelectorAll('.notes-milk .md-live-table .md-table-col-handle')].every(h => getComputedStyle(h).opacity === '0')`,
        { message: '选中行后列手柄淡出' }
      )
      eq(
        await ctx.cdp.eval(
          `[...document.querySelectorAll('.notes-milk .md-live-table .md-table-col-handle')].filter(h => getComputedStyle(h).opacity !== '0').length`
        ),
        0,
        '选中行时不显示列手柄'
      )

      // 指针移回表格正文，选中态还在时也不能冒出来。
      const cell = await centerOf(ctx, '.notes-milk .md-live-table .md-table td')
      await ctx.cdp.mouse('mouseMoved', cell.x, cell.y, {
        button: 'none',
        buttons: 0,
        clickCount: 0
      })
      await sleep(300)
      eq(
        await ctx.cdp.eval(`document.querySelector('.live-module-ring')?.hidden === true`),
        true,
        '行选中期间移到正文也不出外框'
      )
      eq(
        await ctx.cdp.eval(
          `[...document.querySelectorAll('.notes-milk .md-live-table .md-table-col-handle')].filter(h => getComputedStyle(h).opacity !== '0').length`
        ),
        0,
        '行选中期间移到正文也不显示列手柄'
      )

      // 列走的是同一条收起逻辑，再验一遍，免得只有行是对的。
      await ctx.press('Escape')
      await ctx.cdp.waitFor(`document.querySelector('.md-table-selection-menu') === null`, {
        message: 'Escape 收起行选中'
      })
      const header = await centerOf(ctx, '.notes-milk .md-live-table .md-table thead th')
      await ctx.cdp.mouse('mouseMoved', header.x, header.y, {
        button: 'none',
        buttons: 0,
        clickCount: 0
      })
      await ctx.cdp.waitFor(
        `document.querySelector('.live-module-ring')?.hidden === false &&
         document.querySelector('.live-module-delete')?.hidden === false`,
        { message: '行选中结束后外框与角标恢复' }
      )

      const colHandle = await centerOf(
        ctx,
        '.notes-milk .md-live-table .md-table-col-handle'
      )
      await ctx.cdp.mouse('mouseMoved', colHandle.x, colHandle.y, {
        button: 'none',
        buttons: 0,
        clickCount: 0
      })
      await ctx.cdp.waitFor(
        `document.querySelector('.live-module-ring')?.hidden === true &&
         document.querySelector('.live-module-delete')?.hidden === true`,
        { message: '悬停列手柄时外框和角标收起' }
      )

      await ctx.cdp.click(colHandle.x, colHandle.y)
      await ctx.cdp.waitFor(`document.querySelector('.md-table-selection-menu') !== null`, {
        message: '列选中菜单出现'
      })
      const colCorners = await ctx.cdp.json(`(() => {
        const h = document.querySelector('.notes-milk .md-live-table .md-table-col-handle.active')
        if (h === null) return null
        const cs = getComputedStyle(h)
        return { tl: cs.borderTopLeftRadius, tr: cs.borderTopRightRadius }
      })()`)
      ok(colCorners !== null, '列手柄进入选中态')
      eq(colCorners.tl, '5px', '选中列的手柄左上角收圆')
      eq(colCorners.tr, '5px', '选中列的手柄右上角收圆')
      eq(
        await ctx.cdp.eval(`document.querySelector('.live-module-ring')?.hidden === true`),
        true,
        '选中列后外框仍收起'
      )
      eq(
        await ctx.cdp.eval(`document.querySelector('.live-module-delete')?.hidden === true`),
        true,
        '选中列后删除角标仍收起'
      )
      // 同上：行手柄 120ms 淡出，等过渡收完再断言。
      await ctx.cdp.waitFor(
        `[...document.querySelectorAll('.notes-milk .md-live-table .md-table-row-handle:not(.locked)')].every(h => getComputedStyle(h).opacity === '0')`,
        { message: '选中列后行手柄淡出' }
      )
      eq(
        await ctx.cdp.eval(
          `[...document.querySelectorAll('.notes-milk .md-live-table .md-table-row-handle:not(.locked)')].filter(h => getComputedStyle(h).opacity !== '0').length`
        ),
        0,
        '选中列时不显示行手柄'
      )

      const cell2 = await centerOf(ctx, '.notes-milk .md-live-table .md-table td')
      await ctx.cdp.mouse('mouseMoved', cell2.x, cell2.y, {
        button: 'none',
        buttons: 0,
        clickCount: 0
      })
      await sleep(300)
      eq(
        await ctx.cdp.eval(
          `[...document.querySelectorAll('.notes-milk .md-live-table .md-table-row-handle:not(.locked)')].filter(h => getComputedStyle(h).opacity !== '0').length`
        ),
        0,
        '列选中期间移到正文也不显示行手柄'
      )
    }
  },

  {
    id: 'live/module-nested-cell',
    area: 'live',
    title: '实时档:表格格子里的嵌套表格 / 图表 / 代码 / 图片都能选中并只删自己',
    tags: ['live', 'module', 'table', 'nested'],
    fixture: MODULE_NESTED_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-live-table') !== null`, {
        message: '外层表格画出来'
      })

      // 格子里媒体自己带角柄时，外层表格的角柄要让位，不能叠成两个。
      const cellImage = await centerOf(ctx, '.notes-milk .md-live-table .md-media-box')
      await ctx.cdp.mouse('mouseMoved', cellImage.x, cellImage.y, {
        button: 'none',
        buttons: 0,
        clickCount: 0
      })
      await ctx.cdp.waitFor(
        `[...document.querySelectorAll('.md-resize-handle')].some(h => getComputedStyle(h).opacity !== '0')`,
        { message: '格子里的媒体角柄出现' }
      )
      eq(
        await ctx.cdp.eval(
          `[...document.querySelectorAll('.md-resize-handle')].filter(h => getComputedStyle(h).opacity !== '0').length`
        ),
        1,
        '格子里的媒体悬停时只有它自己的角柄'
      )

      const nested = await centerOf(
        ctx,
        '.notes-milk .md-live-table .md-table-block .md-table-block'
      )
      await ctx.cdp.click(nested.x, nested.y)
      await ctx.cdp.waitFor(
        `document.querySelector('.live-module-layer')?.dataset.selected === 'table'`,
        { message: '内层表格被选中' }
      )
      await ctx.press('Delete')
      const afterNested = await untilBodyWhere(ctx, (source) => !source.includes('唯一内表'))
      ok(!afterNested.includes('唯一内表'), '嵌套表格从源码里删掉')
      includes(afterNested, '嵌套表格', '外层表格这一行还在')

      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-live-table .md-diagram') !== null`, {
        message: '格子里的图表画出来'
      })
      const diagram = await centerOf(ctx, '.notes-milk .md-live-table .md-diagram')
      await ctx.cdp.click(diagram.x, diagram.y)
      await ctx.cdp.waitFor(
        `document.querySelector('.live-module-layer')?.dataset.selected === 'diagram'`,
        { message: '内层图表被选中' }
      )
      await ctx.press('Delete')
      const afterDiagram = await untilBodyWhere(ctx, (source) => !source.includes('NESTED --> INNER'))
      ok(!afterDiagram.includes('NESTED --> INNER'), '格子里的图表删掉')
      includes(afterDiagram, '图表', '外层表格的图表行还在')

      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-live-table .md-code-block') !== null`, {
        message: '格子里的代码块画出来'
      })
      const code = await centerOf(ctx, '.notes-milk .md-live-table .md-code-block')
      await ctx.cdp.click(code.x, code.y)
      await ctx.cdp.waitFor(
        `document.querySelector('.live-module-layer')?.dataset.selected === 'code'`,
        { message: '格子里的代码块被选中' }
      )
      await ctx.press('Delete')
      const afterCode = await untilBodyWhere(ctx, (source) => !source.includes('echo nested'))
      ok(!afterCode.includes('echo nested'), '格子里的代码删掉')

      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-live-table .md-media-box') !== null`, {
        message: '格子里的图片画出来'
      })
      const image = await centerOf(ctx, '.notes-milk .md-live-table .md-media-box')
      await ctx.cdp.click(image.x, image.y)
      await ctx.cdp.waitFor(
        `document.querySelector('.live-module-layer')?.dataset.selected === 'image'`,
        { message: '格子里的图片被选中' }
      )
      await ctx.press('Delete')
      const afterImage = await untilBodyWhere(ctx, (source) => !source.includes('assets/sample.png'))
      ok(!afterImage.includes('assets/sample.png'), '格子里的图片 token 删掉')
      includes(afterImage, '类型', '外层表格表头还在')
      includes(afterImage, '保留段落。', '表格后面的段落还在')
    }
  },

  {
    id: 'live/module-handle-needs-frame',
    area: 'live',
    title: '实时档:选中表格行后,格子里模块的缩放角柄和外框 / 删除角标一起收起,取消选中后一起恢复',
    tags: ['live', 'module', 'table', 'frame', 'resize', 'regression'],
    fixture: MODULE_NESTED_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(
        `(() => {
          const img = document.querySelector('.notes-milk .md-live-table .md-media-box img.md-img')
          return img !== null && img.complete === true
        })()`,
        { timeout: 10_000, message: '格子里的图片加载完成' }
      )

      const mediaPoint = () =>
        ctx.cdp.json(`(() => {
          const box = document.querySelector('.notes-milk .md-live-table .md-media-box')
          if (!box) return null
          box.scrollIntoView({ block: 'center' })
          const r = box.getBoundingClientRect()
          return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }
        })()`)
      const stateOf = () =>
        ctx.cdp.json(`(() => {
          const box = document.querySelector('.notes-milk .md-live-table .md-media-box')
          const handle = box === null ? null : box.querySelector('.md-resize-handle')
          const ring = document.querySelector('.live-module-ring')
          const badge = document.querySelector('.live-module-delete')
          const block = document.querySelector('.notes-milk .md-live-table .md-table-block')
          return {
            handleOpacity: handle === null ? null : getComputedStyle(handle).opacity,
            handlePe: handle === null ? null : getComputedStyle(handle).pointerEvents,
            boxHover: box === null ? null : box.matches(':hover'),
            dataActive: block === null ? null : block.hasAttribute('data-active'),
            ringHidden: ring === null ? null : ring.hidden,
            badgeHidden: badge === null ? null : badge.hidden
          }
        })()`)
      const hoverMedia = async () => {
        const media = await mediaPoint()
        ok(media !== null, '量到格子里的图片')
        await ctx.cdp.mouse('mouseMoved', media.x, media.y, {
          button: 'none',
          buttons: 0,
          clickCount: 0
        })
      }

      // 1) 正常情况下：角柄与外框同时出现。
      await hoverMedia()
      await ctx.cdp.waitFor(
        `(() => {
          const box = document.querySelector('.notes-milk .md-live-table .md-media-box')
          const h = box === null ? null : box.querySelector('.md-resize-handle')
          const ring = document.querySelector('.live-module-ring')
          return h !== null && getComputedStyle(h).opacity === '1' && ring !== null && ring.hidden === false
        })()`,
        { message: '悬停格子里的图片:角柄与外框同时出现' }
      )

      // 2) 选中图片所在行（点行手柄）：角柄、外框、删除角标必须一起收起。
      const rowHandle = await ctx.cdp.json(`(() => {
        const box = document.querySelector('.notes-milk .md-live-table .md-media-box')
        const row = box === null ? null : box.closest('tr')
        const h = row === null ? null : row.querySelector('.md-table-row-handle:not(.locked)')
        if (!h) return null
        h.scrollIntoView({ block: 'center' })
        const r = h.getBoundingClientRect()
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }
      })()`)
      ok(rowHandle !== null, '量到图片所在行的行手柄')
      await ctx.cdp.mouse('mouseMoved', rowHandle.x, rowHandle.y, {
        button: 'none',
        buttons: 0,
        clickCount: 0
      })
      await sleep(80)
      await ctx.cdp.click(rowHandle.x, rowHandle.y)
      await ctx.cdp.waitFor(`document.querySelector('.md-table-selection-menu') !== null`, {
        message: '选中图片所在行'
      })

      await hoverMedia()
      // 角柄是 120ms 淡出的，等过渡收完再断言。
      await sleep(300)
      const selected = await stateOf()
      ok(selected !== null, '量到行选中期间的状态')
      eq(selected.dataActive, true, '行选中期间表格处于 data-active')
      eq(selected.handleOpacity, '0', `行选中期间格内模块不出角柄（实际 ${selected.handleOpacity}）`)
      eq(selected.handlePe, 'none', '收起的角柄同时让出指针')
      eq(selected.ringHidden, true, '行选中期间模块外框同样收起')
      eq(selected.badgeHidden, true, '行选中期间删除角标同样收起')

      // 3) Escape 取消行选中：角柄与外框同时恢复。
      await ctx.press('Escape')
      await ctx.cdp.waitFor(
        `document.querySelector('.md-table-selection-menu') === null &&
         document.querySelector('.notes-milk .md-live-table .md-table-block[data-active]') === null`,
        { message: 'Escape 收起行选中' }
      )
      await ctx.cdp.mouse('mouseMoved', 4, 300, { button: 'none', buttons: 0, clickCount: 0 })
      await sleep(120)
      await hoverMedia()
      await ctx.cdp.waitFor(
        `(() => {
          const box = document.querySelector('.notes-milk .md-live-table .md-media-box')
          const h = box === null ? null : box.querySelector('.md-resize-handle')
          const ring = document.querySelector('.live-module-ring')
          return h !== null && getComputedStyle(h).opacity === '1' && ring !== null && ring.hidden === false
        })()`,
        { message: '取消选中后角柄与外框一起恢复' }
      )

      // 4) 预览档没有模块外框（描边是原生 outline）：行选中期间角柄不能被误收，
      //    「描边 + 角柄」仍然成对 —— 隐藏规则只属于实时档。
      await ctx.setMode('preview')
      await ctx.cdp.waitFor(
        `(() => {
          const img = document.querySelector('.notes-preview-body .md-table .md-media-box img.md-img')
          return img !== null && img.complete === true
        })()`,
        { timeout: 10_000, message: '预览里格子的图片加载完成' }
      )
      const previewMediaPoint = () =>
        ctx.cdp.json(`(() => {
          const box = document.querySelector('.notes-preview-body .md-table .md-media-box')
          if (!box) return null
          box.scrollIntoView({ block: 'center' })
          const r = box.getBoundingClientRect()
          return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }
        })()`)
      const previewRowHandle = await ctx.cdp.json(`(() => {
        const box = document.querySelector('.notes-preview-body .md-table .md-media-box')
        const row = box === null ? null : box.closest('tr')
        const h = row === null ? null : row.querySelector('.md-table-row-handle:not(.locked)')
        if (!h) return null
        h.scrollIntoView({ block: 'center' })
        const r = h.getBoundingClientRect()
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }
      })()`)
      ok(previewRowHandle !== null, '预览里量到图片所在行的行手柄')
      await ctx.cdp.mouse('mouseMoved', previewRowHandle.x, previewRowHandle.y, {
        button: 'none',
        buttons: 0,
        clickCount: 0
      })
      await sleep(80)
      await ctx.cdp.click(previewRowHandle.x, previewRowHandle.y)
      await ctx.cdp.waitFor(`document.querySelector('.md-table-selection-menu') !== null`, {
        message: '预览里选中图片所在行'
      })
      const previewMedia = await previewMediaPoint()
      ok(previewMedia !== null, '预览里量到图片')
      await ctx.cdp.mouse('mouseMoved', previewMedia.x, previewMedia.y, {
        button: 'none',
        buttons: 0,
        clickCount: 0
      })
      await sleep(200)
      const preview = await ctx.cdp.json(`(() => {
        const box = document.querySelector('.notes-preview-body .md-table .md-media-box')
        const h = box === null ? null : box.querySelector('.md-resize-handle')
        const cs = box === null ? null : getComputedStyle(box)
        const block = document.querySelector('.notes-preview-body .md-table-block')
        return {
          boxHover: box === null ? null : box.matches(':hover'),
          handleOpacity: h === null ? null : getComputedStyle(h).opacity,
          outlineStyle: cs === null ? null : cs.outlineStyle,
          outlineWidth: cs === null ? null : cs.outlineWidth,
          dataActive: block === null ? null : block.hasAttribute('data-active'),
          liveRing: document.querySelector('.live-module-ring') === null
        }
      })()`)
      ok(preview !== null, '量到预览里的行选中状态')
      eq(preview.liveRing, true, '预览档没有实时档的模块外框浮层')
      eq(preview.dataActive, true, '预览里行选中期间表格处于 data-active')
      eq(preview.boxHover, true, '指针落在预览里的图片盒上')
      eq(preview.handleOpacity, '1', '预览里行选中期间角柄仍然显示（与原生描边成对）')
      eq(preview.outlineStyle, 'solid', '预览里行选中期间图片仍有原生描边')
      eq(preview.outlineWidth, '2px', '原生描边宽度与角柄同一套观感')
      await ctx.press('Escape')
      await sleep(150)
    }
  },

  {
    id: 'live/table-cell-edit-handle-pairing',
    area: 'live',
    title:
      '实时档:格子编辑时表格外框 / 删除角标 / 缩放角柄始终一起在;指针移出一起收、移回一起回;⌘↵ 提交后不移动鼠标也不掉',
    tags: ['live', 'module', 'table', 'cell', 'frame', 'resize', 'regression'],
    fixture: TABLE_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-live-table tbody td') !== null`, {
        message: '表格按预览画出来'
      })

      const pointOf = (selector) =>
        ctx.cdp.json(`(() => {
          const el = document.querySelector(${JSON.stringify(selector)})
          if (!el) return null
          el.scrollIntoView({ block: 'center' })
          const r = el.getBoundingClientRect()
          return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }
        })()`)
      const move = (p) =>
        ctx.cdp.mouse('mouseMoved', p.x, p.y, { button: 'none', buttons: 0, clickCount: 0 })
      const state = () =>
        ctx.cdp.json(`(() => {
          const block = document.querySelector('.notes-milk .md-live-table .md-table-block')
          const handle = block?.querySelector(':scope > .md-resize-handle')
          const ring = document.querySelector('.live-module-ring')
          const badge = document.querySelector('.live-module-delete')
          const input = document.querySelector('.md-cell-input')
          return {
            handleOpacity: handle ? getComputedStyle(handle).opacity : null,
            handlePe: handle ? getComputedStyle(handle).pointerEvents : null,
            dataActive: block?.hasAttribute('data-active') ?? null,
            ringHidden: ring?.hidden ?? null,
            badgeHidden: badge?.hidden ?? null,
            inputHovered: input === null ? null : input.matches(':hover')
          }
        })()`)
      const paired = async (label) => {
        const s = await state()
        eq(s.ringHidden, false, `${label}:模块外框仍在`)
        eq(s.badgeHidden, false, `${label}:删除角标仍在`)
        eq(s.handleOpacity, '1', `${label}:表格缩放角柄仍在(实际 ${s.handleOpacity})`)
        eq(s.dataActive, false, `${label}:不是行 / 列操作`)
        return s
      }

      // 1) 基线：悬停格子，角柄与外框一起出现。
      const cell = await pointOf('.notes-milk .md-live-table tbody td')
      ok(cell !== null, '量到表格格子')
      await move(cell)
      await ctx.cdp.waitFor(
        `(() => {
          const block = document.querySelector('.notes-milk .md-live-table .md-table-block')
          const h = block?.querySelector(':scope > .md-resize-handle')
          const ring = document.querySelector('.live-module-ring')
          return h !== null && h !== undefined &&
            getComputedStyle(h).opacity === '1' && ring !== null && ring.hidden === false
        })()`,
        { message: '悬停格子时角柄与外框一起出现' }
      )

      // 2) 单击进编辑：指针没有移动，外框 / 角标 / 角柄也不能先掉一个。
      await ctx.cdp.click(cell.x, cell.y)
      await ctx.cdp.waitFor(
        `document.activeElement?.classList.contains('md-cell-input') === true`,
        { message: '单击格子进编辑' }
      )
      await paired('点开编辑后')

      // 3) 指针移进格内输入框：这是用户截图里的路径 —— 外框和角标要继续在。
      const input = await pointOf('.md-cell-input')
      ok(input !== null, '量到格内输入框')
      await move(input)
      await ctx.cdp.waitFor(`document.querySelector('.md-cell-input')?.matches(':hover') === true`, {
        message: '指针落在格内输入框上'
      })
      const onInput = await paired('指针在格内输入框上')
      eq(onInput.handlePe, 'auto', '格内输入框上角柄仍可拖动')

      // 4) 复刻用户操作：换行、退格、再在格内移动，三者仍然成对。
      await ctx.typeText('X')
      await ctx.press('Enter')
      await ctx.press('Backspace')
      const inputAfter = await pointOf('.md-cell-input')
      await move(inputAfter)
      await sleep(150)
      await paired('换行 / 删除后')

      // 4b) 格子编辑器还开着时把指针移出表格：三者一起收起；移回来又一起出现。
      //     用户反馈的「光标在单元格里，缩放角柄先消失、删除按钮和边框还挂着」
      //     就是这条路径，反向也要成对。
      const heading = await pointOf('.notes-milk h1')
      ok(heading !== null, '量到表格外的标题')
      await move(heading)
      await ctx.cdp.waitFor(
        `(() => {
          const block = document.querySelector('.notes-milk .md-live-table .md-table-block')
          const h = block?.querySelector(':scope > .md-resize-handle')
          const ring = document.querySelector('.live-module-ring')
          const badge = document.querySelector('.live-module-delete')
          return h !== null && h !== undefined && getComputedStyle(h).opacity === '0' &&
            ring?.hidden === true && badge?.hidden === true
        })()`,
        { message: '指针离开表格:外框 / 删除角标 / 缩放角柄一起收起' }
      )
      const away = await state()
      eq(away.ringHidden, true, '离开表格后模块外框收起')
      eq(away.badgeHidden, true, '离开表格后删除角标收起')
      eq(away.handleOpacity, '0', `离开表格后缩放角柄收起(实际 ${away.handleOpacity})`)

      const back = await pointOf('.md-cell-input')
      ok(back !== null, '量回格内输入框')
      await move(back)
      await paired('指针回到格内')

      // 5) ⌘↵ 提交：指针不动、正文变了（'甲' → '甲X'），外框不能先收起。
      await ctx.press('Enter', 4)
      await ctx.cdp.waitFor(`document.querySelector('.md-cell-input') === null`, {
        message: '⌘↵ 提交并关闭格子输入框'
      })
      await paired('提交后(指针未移动)')

      // 6) 移到表头：仍然成对。
      const th = await pointOf('.notes-milk .md-live-table thead th')
      ok(th !== null, '量到表头')
      await move(th)
      await sleep(150)
      await paired('移到表头')

      // 7) 预览档没有模块外框：双击编辑时原生描边与角柄继续成对，不能被收掉。
      await ctx.setMode('preview')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-preview-body:not(.notes-milk) .md-table tbody td') !== null`,
        { message: '预览档表格画出来' }
      )
      await ctx.doubleClick('.notes-preview-body:not(.notes-milk) .md-table tbody td')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-preview-body:not(.notes-milk) .md-cell-input') !== null`,
        { message: '双击格子进编辑' }
      )
      const previewInput = await pointOf('.notes-preview-body:not(.notes-milk) .md-cell-input')
      ok(previewInput !== null, '量到预览里的格内输入框')
      await move(previewInput)
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-preview-body:not(.notes-milk) .md-cell-input')?.matches(':hover') === true`,
        { message: '指针落在预览的格内输入框上' }
      )
      const preview = await ctx.cdp.json(`(() => {
        const block = document.querySelector('.notes-preview-body:not(.notes-milk) .md-table-block')
        const h = block?.querySelector(':scope > .md-resize-handle')
        const table = block?.querySelector('.md-table')
        return {
          handleOpacity: h ? getComputedStyle(h).opacity : null,
          outlineStyle: table ? getComputedStyle(table).outlineStyle : null
        }
      })()`)
      eq(preview.handleOpacity, '1', '预览档格子编辑时角柄仍亮着')
      eq(preview.outlineStyle, 'solid', '预览档格子编辑时原生描边仍是框')
      await ctx.press('Escape')
      await sleep(150)
    }
  },

  {
    id: 'live/module-align-inner',
    area: 'live',
    title: '实时档:对齐块里的表格 / 图表可选中删除,<div align> 包裹保留',
    tags: ['live', 'module', 'align', 'nested'],
    fixture: MODULE_ALIGN_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-align .md-table') !== null`, {
        message: '对齐块里的表格画出来'
      })
      // 对齐块里的表格也是「点框边留白」选中整表（单击格子只进编辑）。
      const table = await tableFramePoint(ctx, '.notes-milk .md-align .md-table')
      await ctx.cdp.click(table.x, table.y)
      await ctx.cdp.waitFor(
        `document.querySelector('.live-module-layer')?.dataset.selected === 'table'`,
        { message: '对齐块里的表格被选中' }
      )
      await ctx.press('Delete')
      const afterTable = await untilBodyWhere(ctx, (source) => !source.includes('对齐唯一'))
      ok(!afterTable.includes('对齐唯一'), '对齐块里的表格删掉')
      includes(afterTable, '<div align="center">', '对齐包裹还在')

      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .md-align .md-diagram') !== null`, {
        message: '对齐块里的图表还在'
      })
      const diagram = await centerOf(ctx, '.notes-milk .md-align .md-diagram')
      await ctx.cdp.click(diagram.x, diagram.y)
      await ctx.cdp.waitFor(
        `document.querySelector('.live-module-layer')?.dataset.selected === 'diagram'`,
        { message: '对齐块里的图表被选中' }
      )
      await ctx.press('Delete')
      const afterDiagram = await untilBodyWhere(ctx, (source) => !source.includes('ALIGN --> INNER'))
      ok(!afterDiagram.includes('ALIGN --> INNER'), '对齐块里的图表删掉')
      includes(afterDiagram, '<div align="center">', '对齐包裹仍在')
      includes(afterDiagram, '保留段落。', '后面的段落还在')
    }
  },

  {
    id: 'live/module-image-click',
    area: 'live',
    title: '实时档:行内图片单击只选中、不打开全屏;双击才查看',
    tags: ['live', 'module', 'image'],
    fixture: MODULE_INLINE_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-milk .md-media-box img.md-img')?.complete === true`,
        { timeout: 10_000, message: '行内图片加载完成' }
      )
      const point = await centerOf(ctx, '.notes-milk .md-media-box img.md-img')
      await ctx.cdp.click(point.x, point.y)
      await ctx.cdp.waitFor(
        `document.querySelector('.live-module-layer')?.dataset.selected === 'image'`,
        { message: '行内图片被选中' }
      )
      ok(
        await ctx.cdp.eval(`document.querySelector('.lightbox') === null`),
        '单击不打开全屏查看'
      )

      await ctx.doubleClick('.notes-milk .md-media-box img.md-img')
      await ctx.cdp.waitFor(`document.querySelector('.lightbox') !== null`, {
        message: '双击打开全屏查看'
      })
      await ctx.press('Escape')
      await ctx.cdp.waitFor(`document.querySelector('.lightbox') === null`, { message: 'Esc 关闭' })
    }
  },

  {
    id: 'live/module-adjacent-backspace',
    area: 'live',
    title: '实时档:图片后面一段的开头按退格,删掉整张图片,段落文字保留',
    tags: ['live', 'module', 'media'],
    fixture: IMAGE_DOC,
    async run(ctx) {
      await ctx.setMode('live')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-milk .md-live-media img.md-img')?.complete === true`,
        { timeout: 10_000, message: '图片加载完成' }
      )
      const point = await ctx.cdp.json(clickScript('p', '图片下面的段落。'))
      ok(point !== null, '量到图片下面的段落')
      await ctx.cdp.click(point.x, point.y)
      await ctx.press('Home')
      await ctx.press('Backspace')
      const body = await untilBodyWhere(ctx, (source) => !source.includes('![示意图]'))
      ok(!body.includes('![示意图]'), '相邻退格删掉图片块')
      includes(body, '图片下面的段落。', '段落文字没有被一起删掉')
    }
  },

  // 语料对拍：每种语法族一篇，切回预核算一份再切实时核一份。
  ...CORPUS.map(corpusCase)
]

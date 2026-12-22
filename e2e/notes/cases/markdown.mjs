import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { eq, includes, ok } from '../lib/assert.mjs'
import { sleep } from '../lib/cdp.mjs'

const HEADINGS = [
  '# 一级标题',
  '',
  '## 二级标题',
  '',
  '### 三级标题',
  '',
  '#### 四级标题',
  '',
  '##### 五级标题',
  '',
  '###### 六级标题',
  '',
  '####### 七级标题',
  '',
  '######## 八级标题',
  '',
  '######### 九级标题',
  '',
  '########## 十级标题'
].join('\n')

const INLINE = [
  '# 行内标记',
  '',
  '**加粗** *斜体* ~~删除~~ ==高亮== `代码` H~2~O x^2^',
  '',
  '[[E2E 链接目标]] 与 #e2e标签'
].join('\n')

const LINK = '# 链接\n\n[[E2E 链接目标]]\n'
const MISSING = '# 链接\n\n[[E2E 新建的笔记]]\n'
const MEDIA = ['# 媒体', '', '![[sample.png]]'].join('\n')
const TASKS = ['# 任务', '', '- [ ] 待办事项'].join('\n')
const CMD = 4
const NESTED_TASKS = [
  '# 嵌套任务',
  '',
  '- [ ] 父任务甲',
  '  - [ ] 子任务甲',
  '    - [ ] 孙任务甲',
  '  - [ ] 子任务乙',
  '- [ ] 父任务乙'
].join('\n')
// 符号只决定标记样式:同一缩进混用 - / + / * 仍是一个列表,且不产生额外缩进。
const LIST_GLYPHS = [
  '# 列表符号',
  '',
  '- 一级减号',
  '+ 一级加号',
  '* 一级星号',
  '- 父项',
  '  - 子减号',
  '  + 子加号',
  '  * 子星号',
  '- [ ] 任务项'
].join('\n')
// 空行在任意层级都透明:子项之间、父项与子项之间的空行都不打断嵌套;
// 子列表最后一项与下一个根层项之间的空行也不能把根层项吸进子列表。
const LOOSE_NESTED = [
  '# 松散嵌套',
  '',
  '- 父项甲',
  '  - 子项甲',
  '',
  '  - 子项乙',
  '',
  '- 父项乙'
].join('\n')
// 多个列表的分组:同缩进混符号合并;段落 / 空行 + 换种类才拆开。
const MULTIPLE_LISTS = [
  '# 多列表分组',
  '',
  '- 甲',
  '+ 乙',
  '* 丙',
  '',
  '段落把它们隔开。',
  '',
  '- 丁',
  '',
  '1. 一',
  '2. 二'
].join('\n')
// 嵌套只看最近的父项:4 空格子项后面跟 2 空格子项,两段都挂在同一个父项下;
// 3 空格子项跟在 4 空格子项后面时,归到最近的 2 空格父项,而不是掉到顶层。
const NORMALIZED_NESTING = [
  '# 嵌套归一',
  '',
  '- 父甲',
  '    - 子甲一',
  '  - 子甲二',
  '- 父乙',
  '  - 子乙一',
  '    - 孙乙一',
  '   - 子乙二',
  '- 父丙',
  '      - 深缩进子'
].join('\n')
// 1 个空行透明;连续 2 个空行结束所有未闭合层级,后面的列表另起一组。
const TWO_BLANK_SPLIT = [
  '# 空行分组',
  '',
  '- 单空甲',
  '',
  '- 单空乙',
  '',
  '  - 单空子',
  '',
  '- 单空丙',
  '',
  '',
  '  - 双空深缩进',
  '',
  '- 双空乙'
].join('\n')
const TABLE_IMAGE = [
  '# 表格图片',
  '',
  '| 图片 | 说明 |',
  '| --- | --- |',
  '| ![图](assets/sample.png) | 端口排查 先看谁占着 8080。 |'
].join('\n')
const TABLE = [
  '# 表格',
  '',
  '| 列一 | 列二 |',
  '| --- | --- |',
  '| 甲 | 乙 |',
  '',
  '```mermaid',
  'flowchart LR',
  '  A --> B',
  '```'
].join('\n')
const TABLE_CELL_EDIT = [
  '# 格子编辑',
  '',
  '<!-- table: cols=160 width=160 rows=auto,160 -->',
  '| 说明 |',
  '| --- |',
  '| 这一格里写了一段比较长的说明文字用来检查换行之后是不是都能看见 |'
].join('\n')
/** 窄的 auto 布局表：进编辑时列宽不能被编辑框的固有宽度重新分配。 */
const TABLE_CELL_EDIT_AUTO = [
  '# 格子宽度',
  '',
  '<!-- table: width=280 -->',
  '| 状态 | 说明 |',
  '| --- | --- |',
  '| 甲 | 乙 |'
].join('\n')

/** 表格样式注释:紧贴表头、与表头隔空行、以及一段与表格无关的普通 HTML 注释。 */
const TABLE_STYLE_COMMENTS = [
  '# 表格样式注释',
  '',
  '紧贴表头的样式注释:',
  '',
  '<!-- table: border=thick color=#8b5cf6 -->',
  '| 紧贴 | 紫色 |',
  '|---|---|',
  '| 甲 | 乙 |',
  '',
  '与表头隔一个空行的样式注释(实时档写回会补这个空行):',
  '',
  '<!-- table: width=320 -->',
  '',
  '| 空行 | 定宽 |',
  '|---|---|',
  '| 甲 | 乙 |',
  '',
  '普通 HTML 注释也不该露字:',
  '',
  '<!-- 普通注释 -->',
  '',
  '结束段落。'
].join('\n')

/** 嵌入文档滚动条用例:本地网页与多页 PDF 都由用例自己写进隔离的笔记 assets/ */
const EMBED_DOCS = [
  '# 嵌入滚动条',
  '',
  '网页:',
  '',
  '```embed',
  'assets/e2e-scroll-page.html',
  'height: 200',
  '```',
  '',
  'PDF:',
  '',
  '![](assets/e2e-scroll.pdf)'
].join('\n')

const TALL_PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><style>
body{margin:0;padding:20px;font:14px/1.7 -apple-system,sans-serif;color:#2a2f45;background:#f6f7fb}
p{margin:0 0 10px}
</style></head><body>${Array.from(
  { length: 30 },
  (_, i) => `<p>第 ${i + 1} 段:这是一段足够长的正文,用来把这个页面撑到需要滚动。</p>`
).join('')}</body></html>`

/** 最小的多页 PDF(不引依赖):PDF 阅读器必须真的能滚,滚动条才会出现 */
function multiPagePdf(pages) {
  const objs = []
  const pageIds = []
  for (let i = 0; i < pages; i += 1) pageIds.push(3 + i * 2)
  objs[1] = '<< /Type /Catalog /Pages 2 0 R >>'
  objs[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages} >>`
  for (let i = 0; i < pages; i += 1) {
    objs[3 + i * 2] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${
      4 + i * 2
    } 0 R /Resources << /Font << /F1 ${3 + pages * 2} 0 R >> >> >>`
    const text = `BT /F1 36 Tf 72 750 Td (Page ${i + 1} / ${pages}) Tj ET`
    objs[4 + i * 2] = `<< /Length ${text.length} >>\nstream\n${text}\nendstream`
  }
  objs[3 + pages * 2] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  let out = '%PDF-1.4\n'
  const offsets = [0]
  for (let i = 1; i < objs.length; i += 1) {
    offsets[i] = out.length
    out += `${i} 0 obj\n${objs[i]}\nendobj\n`
  }
  const xref = out.length
  out += `xref\n0 ${objs.length}\n0000000000 65535 f \n`
  for (let i = 1; i < objs.length; i += 1) out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`
  out += `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return out
}

export default [
  {
    id: 'markdown/headings-h1-h10',
    area: 'markdown',
    title: '标题:H1–H10 在预览中逐级变小变淡、各级前面有层级标,7 级以上在编辑器里也有着色',
    tags: ['render'],
    fixture: HEADINGS,
    async run(ctx, t) {
      // 期望改过:预览标题以前接近正文、H7–H10 完全一样。现在逐级拉开,并在前方标出 Hn。
      const sizes = [22, 18, 15.5, 14, 13.5, 13, 12.5, 12.5, 12, 12]
      const names = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十']
      for (let level = 1; level <= 10; level += 1) {
        const style = await ctx.cdp.json(`(() => {
          const el = document.querySelector('.notes-preview-body > .md-h${level}')
          if (el === null) return null
          const cs = getComputedStyle(el)
          const rule = getComputedStyle(el, '::after')
          return {
            size: Number.parseFloat(cs.fontSize),
            weight: cs.fontWeight,
            color: cs.color,
            rule: Number.parseFloat(rule.height) || 0,
            level: el.querySelector(':scope > .md-h-fold-btn .md-h-level')?.textContent ?? null
          }
        })()`)
        ok(style !== null, `预览存在 md-h${level}`)
        eq(style.size, sizes[level - 1], `H${level} 字号应为 ${sizes[level - 1]}px`)
        eq(style.level, `H${level}`, `「${names[level - 1]}级标题」前面是 H${level}`)
      }
      const weights = await ctx.cdp.json(`(() => {
        const of = (n) => getComputedStyle(document.querySelector('.notes-preview-body > .md-h' + n)).fontWeight
        const color = (n) => getComputedStyle(document.querySelector('.notes-preview-body > .md-h' + n)).color
        return { h1: of(1), h10: of(10), h4: color(4), h6: color(6) }
      })()`)
      eq(weights.h1, '700', 'H1 字重 700')
      eq(weights.h10, '500', 'H10 字重 500')
      ok(weights.h4 !== weights.h6, 'H6 颜色与 H4 不同')
      const rule = await ctx.cdp.json(
        `Number.parseFloat(getComputedStyle(document.querySelector('.notes-preview-body > .md-h1'), '::after').height) || 0`
      )
      eq(rule, 1, 'H1 底部有 1px 分割线')
      includes(await ctx.previewText(), '十级标题', '十级标题文本渲染')
      ok(
        (await ctx.cdp.eval(`document.querySelectorAll('.notes-editor-pane .tk-h4').length`)) >= 4,
        'H7–H10 在编辑器里共用 tk-h4 着色'
      )
    }
  },

  {
    id: 'markdown/inline-marks',
    area: 'markdown',
    title: '行内标记:加粗/斜体/删除线/高亮/代码/上下标预览正确,编辑器高亮有着色',
    tags: ['render'],
    fixture: INLINE,
    async run(ctx, t) {
      const html = await ctx.previewHtml()
      includes(html, '<strong>加粗</strong>', '加粗')
      includes(html, '<em>斜体</em>', '斜体')
      includes(html, '<del class="md-del">删除</del>', '删除线')
      includes(html, '<mark class="md-hl">高亮</mark>', '高亮')
      includes(html, '<code class="md-code-inline">代码</code>', '行内代码')
      includes(html, '<sub>2</sub>', '下标')
      includes(html, '<sup>2</sup>', '上标')
      ok(await ctx.cdp.eval(`document.querySelector('.notes-editor-pane .tk-hl') !== null`), '编辑器内 ==高亮== 有 tk-hl 着色')
      ok(await ctx.cdp.eval(`document.querySelector('.notes-editor-pane .tk-wikilink') !== null`), '编辑器内 wikilink 有着色')
      ok(
        await ctx.cdp.eval(`document.querySelector('.notes-editor-pane .tk-hashtag') === null`),
        '正文 #标签 在编辑器里不着色(标签只来自 frontmatter)'
      )
      ok(
        await ctx.cdp.eval(`document.querySelector('.notes-preview-body .md-tag') === null`),
        '正文 #标签 不渲染成标签 chip'
      )
      includes(await ctx.previewText(), '#e2e标签', '正文 #标签 仍是普通文本')
    }
  },

  {
    id: 'markdown/wikilink-resolved',
    area: 'markdown',
    title: '已解析 wikilink:预览可点击并打开目标笔记',
    tags: ['links'],
    fixture: LINK,
    async run(ctx, t) {
      ok(
        await ctx.cdp.eval(`document.querySelector('.notes-preview-body a.md-wikilink:not(.unresolved)') !== null`),
        '已解析链接不是 unresolved'
      )
      const fromTitle = await ctx.currentTitle()
      await ctx.cdp.eval(`document.querySelector('.notes-preview-body a.md-wikilink:not(.unresolved)')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('.notes-title')?.value === 'E2E 链接目标'`, {
        message: '跳转到链接目标'
      })
      await ctx.cdp.waitFor(
        `document.querySelector('[data-doc-back][data-doc-back-kind="note"]') !== null`,
        { timeout: 5000, message: '跳转后出现返回上一篇的 chip' }
      )
      const back = await ctx.cdp.json(`(() => {
        const el = document.querySelector('[data-doc-back]')
        return el === null
          ? null
          : {
              name: el.querySelector('.notes-doc-back-name')?.textContent?.trim() ?? '',
              title: el.getAttribute('title') ?? ''
            }
      })()`)
      eq(back?.name ?? '', fromTitle, 'chip 写的是跳转前那篇笔记')
      includes(back?.title ?? '', fromTitle, 'chip 提示里带上一篇标题')
      includes(back?.title ?? '', 'Esc', 'chip 提示里写了 Esc')
      await ctx.cdp.eval(`document.querySelector('[data-doc-back]')?.click()`)
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-title')?.value === ${JSON.stringify(fromTitle)}`,
        { timeout: 10_000, message: '点返回回到原笔记' }
      )
      await ctx.cdp.waitFor(`document.querySelector('[data-doc-back]') === null`, {
        message: '返回后 chip 消失'
      })
    }
  },

  {
    id: 'markdown/wikilink-unresolved-creates',
    area: 'markdown',
    title: '未解析 wikilink:点击新建同名笔记并打开',
    tags: ['links', 'create'],
    fixture: MISSING,
    async run(ctx, t) {
      ok(
        await ctx.cdp.eval(`document.querySelector('.notes-preview-body a.md-wikilink.unresolved') !== null`),
        '未解析链接带 unresolved'
      )
      await ctx.cdp.eval(`document.querySelector('.notes-preview-body a.md-wikilink.unresolved')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('.notes-title')?.value === 'E2E 新建的笔记'`, {
        timeout: 10_000,
        message: '新建并打开目标笔记'
      })
      const rows = await ctx.cdp.json(
        `[...document.querySelectorAll('.notes-row-main')].map((el) => el.textContent ?? '')`
      )
      ok(rows.some((row) => row.includes('E2E 新建的笔记')), '笔记列表出现新笔记')
    }
  },

  {
    id: 'markdown/tag-panel-filters-rail',
    area: 'markdown',
    title: '标签面板:frontmatter 标签可点选筛选列表,正文 #标签 不进面板',
    tags: ['tags'],
    fixture: INLINE,
    async run(ctx, t) {
      // 唯一入口:元数据行回车加标签(写 frontmatter)
      await ctx.cdp.eval(`document.querySelector('.notes-tag-input')?.focus()`)
      await ctx.cdp.type('e2e筛选标签')
      await ctx.press('Enter')
      await ctx.cdp.waitFor(`document.querySelector('.notes-tag-chip')?.textContent?.includes('e2e筛选标签')`, {
        message: '元数据行出现标签 chip'
      })
      // 面板的聚合来自保存后刷新的列表元数据
      await ctx.waitSaved()

      if (!(await ctx.cdp.eval(`document.querySelector('.notes-tag-list') !== null`))) {
        await ctx.cdp.eval(`document.querySelector('.notes-tag-panel-hd')?.click()`)
      }
      await ctx.cdp.waitFor(
        `[...document.querySelectorAll('.notes-tag-pill')].some((el) => (el.textContent ?? '').includes('e2e筛选标签'))`,
        { message: '标签面板出现 frontmatter 标签' }
      )
      // pill 里 `#` 与标签名是两个相邻文本节点,计数在 .notes-tag-count 里:克隆后摘掉计数再取文本
      const pills = await ctx.cdp.json(
        `[...document.querySelectorAll('.notes-tag-pill')].map((el) => {
          const c = el.cloneNode(true)
          c.querySelector('.notes-tag-count')?.remove()
          return (c.textContent ?? '').trim().toLowerCase()
        })`
      )
      ok(!pills.some((tag) => tag.includes('e2e标签')), `正文 #e2e标签 不进标签面板(实际 ${pills.join(', ')})`)

      // 点 pill 按 frontmatter 标签筛选
      await ctx.cdp.eval(
        `[...document.querySelectorAll('.notes-tag-pill')].find((el) => (el.textContent ?? '').includes('e2e筛选标签'))?.click()`
      )
      await ctx.cdp.waitFor(`document.querySelector('.notes-rail-active')?.textContent?.includes('e2e筛选标签')`, {
        message: '列表出现标签筛选 chip'
      })
      const rows = await ctx.cdp.json(
        `[...document.querySelectorAll('.notes-row-main')].map((el) => el.textContent ?? '')`
      )
      ok(rows.some((row) => row.includes('E2E 主笔记')), '主笔记仍在列表')
      ok(!rows.some((row) => row.includes('E2E 链接目标')), `不匹配的笔记被筛掉(实际 ${rows.join(' | ')})`)

      // 标签区不铺底色。列表离开顶部时,交界才出现渐变;滚回顶部就收起。
      // 渐变左右接到栏的两条竖线，颜色在前段就淡下去，不是一条硬边。
      const panelBg = await ctx.cdp.eval(
        `getComputedStyle(document.querySelector('.notes-tag-panel')).backgroundColor`
      )
      ok(panelBg === 'rgba(0, 0, 0, 0)', `标签区没有底色(实际 ${panelBg})`)
      await ctx.cdp.eval(`(() => {
        const list = document.querySelector('.notes-rail-list')
        list.dataset.e2ePad = list.style.paddingBottom
        list.style.paddingBottom = '2400px'
        list.scrollTop = 80
      })()`)
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-rail-listwrap')?.dataset.scrolled === 'true' && getComputedStyle(document.querySelector('.notes-rail-listwrap'), '::before').opacity === '1'`,
        { message: '列表离开顶部后交界渐变打开' }
      )
      const wasLight = await ctx.cdp.eval(`document.body.classList.contains('light-theme')`)
      const fadeOf = `(() => {
        const fade = getComputedStyle(document.querySelector('.notes-rail-listwrap'), '::before')
        return { height: fade.height, left: fade.left, right: fade.right, image: fade.backgroundImage }
      })()`
      try {
        for (const theme of ['dark', 'light']) {
          await ctx.cdp.eval(`document.body.classList.toggle('light-theme', ${theme === 'light'})`)
          const fade = await ctx.cdp.json(fadeOf)
          eq(fade?.height, '18px', `${theme} 交界渐变有一段可看出来的过渡`)
          eq(fade?.left, '0px', `${theme} 渐变贴上左竖线`)
          eq(fade?.right, '0px', `${theme} 渐变贴上右竖线`)
          ok(
            typeof fade?.image === 'string' && fade.image.includes('linear-gradient'),
            `${theme} 交界是渐变而不是和栏同色的实底`
          )
        }
      } finally {
        await ctx.cdp.eval(`document.body.classList.toggle('light-theme', ${wasLight === true})`)
      }
      await ctx.cdp.eval(`document.querySelector('.notes-rail-list').scrollTop = 0`)
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-rail-listwrap')?.dataset.scrolled !== 'true'`,
        { message: '滚回顶部后交界渐变收起' }
      )
      await ctx.cdp.eval(`(() => {
        const list = document.querySelector('.notes-rail-list')
        list.style.paddingBottom = list.dataset.e2ePad || ''
        delete list.dataset.e2ePad
      })()`)

      // 清理:取消筛选、删掉标签 chip、收起面板,别污染后续用例
      await ctx.cdp.eval(
        `[...document.querySelectorAll('.notes-tag-pill')].find((el) => (el.textContent ?? '').includes('e2e筛选标签'))?.click()`
      )
      await ctx.cdp.waitFor(`document.querySelector('.notes-rail-active') === null`, {
        message: '筛选已清除'
      })
      await ctx.cdp.eval(
        `[...document.querySelectorAll('.notes-tag-chip')].find((el) => (el.textContent ?? '').includes('e2e筛选标签'))?.querySelector('button')?.click()`
      )
      await ctx.cdp.waitFor(
        `![...document.querySelectorAll('.notes-tag-chip')].some((el) => (el.textContent ?? '').includes('e2e筛选标签'))`,
        { message: '标签已清理' }
      )
      await ctx.cdp.eval(`document.querySelector('.notes-tag-panel-hd')?.click()`)
    }
  },

  {
    id: 'markdown/media-embed-and-lightbox',
    area: 'markdown',
    title: '媒体嵌入:![[sample.png]] 渲染图片,点击打开全屏查看器',
    tags: ['media'],
    fixture: MEDIA,
    async run(ctx, t) {
      await ctx.cdp.waitFor(`document.querySelector('.notes-preview-body img.md-img')?.complete === true`, {
        timeout: 10_000,
        message: '图片加载完成'
      })
      await ctx.cdp.eval(`document.querySelector('.notes-preview-body img.md-img')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('.lightbox') !== null`, {
        message: '全屏查看器打开'
      })
      await ctx.press('Escape')
      await ctx.cdp.waitFor(`document.querySelector('.lightbox') === null`, {
        message: 'Escape 关闭全屏查看器'
      })
    }
  },

  {
    id: 'markdown/table-and-mermaid',
    area: 'markdown',
    title: '表格与图表:mermaid 渲染出 SVG,表格呈现为表格',
    tags: ['render'],
    fixture: TABLE,
    async run(ctx, t) {
      ok(await ctx.cdp.eval(`document.querySelector('.notes-preview-body table.md-table') !== null`), '渲染出表格')
      ok(
        (await ctx.cdp.json(`[...document.querySelectorAll('.notes-preview-body .md-table td')].map((el) => el.textContent)`)).includes('甲'),
        '表格单元格内容正确'
      )
      await ctx.cdp.waitFor(`document.querySelector('.notes-preview-body .md-mermaid svg') !== null`, {
        timeout: 15_000,
        message: 'mermaid 渲染出 SVG'
      })
    }
  },

  {
    id: 'markdown/table-style-comment-hidden',
    area: 'markdown',
    title: '表格样式注释按 HTML 注释处理:注释不露字,和表头隔了空行也照样生效',
    tags: ['render', 'table'],
    fixture: TABLE_STYLE_COMMENTS,
    async run(ctx) {
      const shown = await ctx.previewText()
      ok(!shown.includes('<!--'), '正文里不出现 HTML 注释的起始符')
      ok(!shown.includes('table:'), '正文里不出现样式注释内容')
      ok(!shown.includes('普通注释'), '与表格无关的普通 HTML 注释也不显示')
      eq(
        await ctx.cdp.eval(`document.querySelectorAll('.notes-preview-body .md-table-scope').length`),
        2,
        '紧贴和隔空行的两张表都套上了样式'
      )
      includes(shown, '紧贴', '第一张表的内容还在')
      includes(shown, '空行', '第二张表的内容还在')
      includes(shown, '结束段落。', '注释后面的段落还在')
    }
  },

  {
    id: 'markdown/table-cell-image-resize',
    area: 'markdown',
    title: '表格内嵌图片:悬停时缩放角柄贴着图片框右下角,不被表格的新增条留白推离;拖动角柄改宽并写回源码',
    tags: ['media', 'table'],
    fixture: TABLE_IMAGE,
    async run(ctx, t) {
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-preview-body td .md-media-box.resizable') !== null`,
        { message: '表格单元格里的图片可缩放' }
      )
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-preview-body td .md-media-box img.md-img')?.complete === true`,
        { timeout: 10_000, message: '图片加载完成' }
      )

      const handleOpacity = () =>
        ctx.cdp.eval(
          `getComputedStyle(document.querySelector('.notes-preview-body td .md-media-box .md-resize-handle')).opacity`
        )
      eq(await handleOpacity(), '0', '未悬停时图片角柄不可见')

      const imgCenter = await ctx.cdp.json(
        `(() => { const b = document.querySelector('.notes-preview-body td .md-media-box').getBoundingClientRect();
          return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) } })()`
      )
      await ctx.cdp.mouse('mouseMoved', imgCenter.x, imgCenter.y)
      await ctx.cdp.waitFor(
        `getComputedStyle(document.querySelector('.notes-preview-body td .md-media-box .md-resize-handle')).opacity === '1'`,
        { message: '悬停图片后角柄显形' }
      )

      // 角柄的 CSS 是 right/bottom:-10px,基准是图片的 .md-media-box。
      // 表格块给自家角柄让出的 24px 新增条留白**不能**套到格子里的媒体上。
      const geom = await ctx.cdp.json(`(() => {
        const box = document.querySelector('.notes-preview-body td .md-media-box')
        const h = box.querySelector('.md-resize-handle')
        const b = box.getBoundingClientRect()
        const r = h.getBoundingClientRect()
        return {
          boxRight: b.right, boxBottom: b.bottom,
          handleRight: r.right, handleBottom: r.bottom,
          handleX: Math.round(r.x + r.width / 2), handleY: Math.round(r.y + r.height / 2)
        }
      })()`)
      ok(
        Math.abs(geom.handleRight - (geom.boxRight + 10)) <= 2,
        `角柄右边应贴着图片框右缘外 10px:角柄 ${geom.handleRight.toFixed(1)} / 图片框 ${geom.boxRight.toFixed(1)}`
      )
      ok(
        Math.abs(geom.handleBottom - (geom.boxBottom + 10)) <= 2,
        `角柄下边应贴着图片框下缘外 10px:角柄 ${geom.handleBottom.toFixed(1)} / 图片框 ${geom.boxBottom.toFixed(1)}`
      )

      // 悬停表格右下角的新增条留白(不碰图片):图片角柄不能被表格级悬停带出来
      const tableCorner = await ctx.cdp.json(
        `(() => { const b = document.querySelector('.notes-preview-body .md-table-block').getBoundingClientRect();
          return { x: Math.round(b.right - 8), y: Math.round(b.bottom - 8) } })()`
      )
      await ctx.cdp.mouse('mouseMoved', tableCorner.x, tableCorner.y)
      await ctx.cdp.waitFor(
        `getComputedStyle(document.querySelector('.notes-preview-body td .md-media-box .md-resize-handle')).opacity === '0'`,
        { message: '悬停表格留白时,格子里图片的角柄保持隐藏' }
      )

      // 角柄真的能用:按住它往右拖 60px,图片变宽,尺寸写回这一行的源码
      await ctx.cdp.mouse('mouseMoved', geom.handleX, geom.handleY)
      await ctx.cdp.mouse('mousePressed', geom.handleX, geom.handleY, { buttons: 1 })
      await ctx.cdp.mouse('mouseMoved', geom.handleX + 60, geom.handleY, { buttons: 1 })
      await ctx.cdp.mouse('mouseReleased', geom.handleX + 60, geom.handleY, { buttons: 0 })
      await ctx.cdp.waitFor(
        `!document.querySelector('.notes-preview-body td .md-media-box').classList.contains('dragging')`,
        { message: '松开后结束拖拽' }
      )
      await ctx.waitSaved()
      const body = await ctx.savedBody()
      // 表格行里的 `|` 必须转义成 `\|`,否则会把单元格切断 —— 尺寸同样写在这一行的 alt 里
      ok(
        /!\s*\[图\\?\|\d+\]\(assets\/sample\.png\)/.test(body ?? ''),
        `拖动后图片宽度写回源码这一行,实际正文:\n${body}`
      )
    }
  },

  {
    id: 'markdown/table-cell-edit-fits',
    area: 'markdown',
    title: '预览里双击表格格子:输入框按列宽换行,并填满这一行的高度,文字不被裁掉',
    tags: ['render', 'table', 'regression'],
    fixture: TABLE_CELL_EDIT,
    async run(ctx, t) {
      await ctx.setMode('preview')
      // 光标现在按落点放：双击最后一个字的右沿，才是在原文字后面接着写。
      // （点格子中心会落在长文中间，后面的「都能看见补上」就不成立了。）
      const endPoint = await ctx.cdp.json(`(() => {
        const cell = document.querySelector('.notes-preview-body .md-table tbody td.md-cell-host')
        if (cell === null || cell === undefined) return null
        cell.scrollIntoView({ block: 'center' })
        const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT)
        let last = null
        let node = walker.nextNode()
        while (node !== null) {
          if ((node.textContent ?? '').trim() !== '') last = node
          node = walker.nextNode()
        }
        if (last === null) return null
        const len = (last.textContent ?? '').length
        const range = document.createRange()
        range.setStart(last, len - 1)
        range.setEnd(last, len)
        const r = range.getBoundingClientRect()
        if (r.width === 0 && r.height === 0) return null
        return { x: r.right - 1, y: r.top + r.height / 2 }
      })()`)
      ok(endPoint !== null, '量到格子最后一段文字的右沿')
      await ctx.doubleClickAt(endPoint.x, endPoint.y)
      await ctx.cdp.waitFor(
        `(() => {
          const input = document.querySelector('.notes-preview-body textarea.md-cell-input')
          return input !== null && input.getBoundingClientRect().height > 48
        })()`,
        { message: '编辑框按格子撑开' }
      )
      eq(
        await ctx.cdp.eval(
          `(() => {
            const el = document.querySelector('.notes-preview-body textarea.md-cell-input')
            return el !== null && el.selectionStart === el.value.length
          })()`
        ),
        true,
        '点在末字右沿,光标落在内容末尾'
      )
      const box = await ctx.cdp.json(
        `(() => {
          const cell = document.querySelector('.notes-preview-body .md-table tbody td.md-cell-host')
          const input = cell?.querySelector('textarea.md-cell-input')
          if (cell === null || cell === undefined || input === null || input === undefined) return null
          const cs = getComputedStyle(cell)
          const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0)
          const padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0)
          const ir = input.getBoundingClientRect()
          return {
            inputW: ir.width,
            inputH: ir.height,
            contentW: cell.clientWidth - padX,
            contentH: cell.clientHeight - padY,
            scrollH: input.scrollHeight,
            clientH: input.clientHeight
          }
        })()`
      )
      ok(box !== null, '量到编辑框和格子')
      ok(
        box.inputW <= box.contentW + 1 && box.inputW >= box.contentW - 2,
        `编辑框铺满列宽且不溢出(框 ${box.inputW} / 格 ${box.contentW})`
      )
      ok(box.inputH >= box.contentH - 2, `编辑框填满这一行(框 ${box.inputH} / 格 ${box.contentH})`)
      ok(box.inputH > 48, `不是一行字那么矮(实际 ${box.inputH})`)
      ok(
        box.scrollH <= box.clientH + 2,
        `换行后的文字都在框里(scroll ${box.scrollH} / client ${box.clientH})`
      )
      await ctx.typeText('补上')
      const beforeEnter = await ctx.cdp.json(`(() => {
        const input = document.querySelector('.notes-preview-body textarea.md-cell-input')
        const cell = input === null ? null : input.closest('td, th')
        if (!input || !cell) return null
        return {
          inputH: Math.round(input.getBoundingClientRect().height),
          cellH: Math.round(cell.getBoundingClientRect().height)
        }
      })()`)
      // 物理回车才有真正的换行：CDP 的 press('Enter') 不带 text。
      // 输入框默认填满这一行 160 的定高下限，要按到内容超过下限才看得出长高。
      const enter = {
        key: 'Enter',
        code: 'Enter',
        windowsVirtualKeyCode: 13,
        nativeVirtualKeyCode: 13
      }
      for (let i = 0; i < 6; i += 1) {
        await ctx.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...enter, text: '\r' })
        await ctx.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...enter })
      }
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-preview-body textarea.md-cell-input')?.value.split('\\n').length >= 7`,
        { message: '回车在编辑框里插入换行' }
      )
      const afterEnter = await ctx.cdp.json(`(() => {
        const input = document.querySelector('.notes-preview-body textarea.md-cell-input')
        const cell = input === null ? null : input.closest('td, th')
        if (!input || !cell) return null
        return {
          inputH: Math.round(input.getBoundingClientRect().height),
          cellH: Math.round(cell.getBoundingClientRect().height),
          scrollH: input.scrollHeight,
          clientH: input.clientHeight
        }
      })()`)
      ok(beforeEnter !== null && afterEnter !== null, '量到换行前后的编辑框和格子')
      ok(afterEnter.inputH > beforeEnter.inputH + 20, `换行后编辑框变高(原 ${beforeEnter.inputH} / 现 ${afterEnter.inputH})`)
      ok(afterEnter.cellH > beforeEnter.cellH + 20, `换行后格子跟着变高(原 ${beforeEnter.cellH} / 现 ${afterEnter.cellH})`)
      ok(
        afterEnter.scrollH <= afterEnter.clientH + 2,
        `换行后的文字仍在框里(scroll ${afterEnter.scrollH} / client ${afterEnter.clientH})`
      )
      await ctx.typeText('第二行')
      await ctx.press('Enter', 4)
      await ctx.waitForNode(async () => (await ctx.body()).includes('补上'), '⌘↵ 把字写回格子')
      includes(await ctx.body(), '都能看见补上', '写在原文字后面,没有另起一行')
      ok(/补上(<br>)+第二行/.test(await ctx.body()), '框里的换行写回 <br>')
    }
  },

  {
    id: 'markdown/table-cell-edit-keeps-width',
    area: 'markdown',
    title: '预览里双击窄表的格子:编辑期间列宽与行高保持双击前的自由态,输入只换行不把列撑宽',
    tags: ['render', 'table', 'regression'],
    fixture: TABLE_CELL_EDIT_AUTO,
    async run(ctx) {
      await ctx.setMode('preview')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-preview-body .md-table tbody td.md-cell-host') !== null`,
        { message: '表格画出来' }
      )
      await sleep(250)

      const measure = () =>
        ctx.cdp.json(`(() => {
          const table = document.querySelector('.notes-preview-body .md-table')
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
      ok(before !== null, '量到双击之前的列宽')
      await ctx.doubleClick('.notes-preview-body .md-table tbody td.md-cell-host')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-preview-body textarea.md-cell-input') !== null`,
        { message: '双击打开格子编辑器' }
      )
      await sleep(150)
      const editing = await measure()
      assertWidths(editing, before, '双击进编辑')
      ok(
        Math.abs(editing.rowH - before.rowH) <= 2,
        `进编辑行高不变（原 ${before.rowH} / 现 ${editing.rowH}）`
      )

      await ctx.typeText('这一格里写一段比较长的说明文字，用来检查输入的时候会不会把列撑宽。')
      await sleep(200)
      const typed = await measure()
      assertWidths(typed, before, '输入长文')
      ok(typed.rowH >= before.rowH, `输入长文后行高只增不减（原 ${before.rowH} / 现 ${typed.rowH}）`)

      await ctx.press('Escape')
      await sleep(200)
      const after = await measure()
      eq(
        await ctx.cdp.eval(`document.querySelector('.notes-preview-body textarea.md-cell-input') === null`),
        true,
        'Escape 收起编辑框'
      )
      assertWidths(after, before, '取消编辑')
      ok(
        Math.abs(after.rowH - before.rowH) <= 2,
        `取消编辑行高复原（原 ${before.rowH} / 现 ${after.rowH}）`
      )
    }
  },

  {
    id: 'markdown/embedded-doc-scrollbar',
    area: 'markdown',
    title: '嵌入的网页 / PDF:滚动条是应用的细条(10px 槽),平时透明、滚动时才显形',
    tags: ['media', 'embed', 'pdf'],
    async run(ctx) {
      // 夹具里的 assets 必须先在,否则 iframe 会先拿到 404;写完再重置一次正文
      const assetsDir = join(ctx.profileDir, 'notes', 'assets')
      mkdirSync(assetsDir, { recursive: true })
      writeFileSync(join(assetsDir, 'e2e-scroll-page.html'), TALL_PAGE)
      writeFileSync(join(assetsDir, 'e2e-scroll.pdf'), multiPagePdf(8))
      await ctx.reset(EMBED_DOCS)

      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
      const waitFrame = async (sessionId, expression, message, timeout = 8000) => {
        const started = Date.now()
        while (Date.now() - started < timeout) {
          if ((await ctx.cdp.evalIn(sessionId, expression)) === true) return
          await sleep(60)
        }
        throw new Error(message)
      }
      const thumb = (sessionId) =>
        ctx.cdp.evalIn(
          sessionId,
          `document.documentElement.style.getPropertyValue('--launcher-frame-thumb')`
        )

      // ── 本地网页嵌入 ──
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-preview-body iframe.md-embed-frame') !== null`,
        { message: '网页 iframe 渲染' }
      )
      // 网页嵌在正文下方,先把它滚进视口,滚轮的坐标才落在 iframe 上
      await ctx.cdp.eval(
        `document.querySelector('.notes-preview-body iframe.md-embed-frame')?.scrollIntoView({ block: 'center' })`
      )
      const pageFrames = await ctx.cdp.attachFrame('e2e-scroll-page.html')
      const page = pageFrames[0]
      await waitFrame(
        page.sessionId,
        `document.getElementById('launcher-frame-scrollbar') !== null`,
        '网页文档应被装上细滚动条样式'
      )
      eq(
        await ctx.cdp.evalIn(page.sessionId, `window.innerWidth - document.documentElement.clientWidth`),
        10,
        '网页滚动条槽宽应为 10px(注入前是系统风的 15px)'
      )
      eq(await thumb(page.sessionId), '', '网页还没滚动时滑块应完全透明')

      const pageBox = await ctx.cdp.json(
        `(() => { const f = document.querySelector('.notes-preview-body iframe.md-embed-frame');
          const b = f.getBoundingClientRect();
          return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) } })()`
      )
      await ctx.cdp.mouse('mouseMoved', pageBox.x, pageBox.y)
      await ctx.cdp.wheel(pageBox.x, pageBox.y, 160)
      await waitFrame(
        page.sessionId,
        `document.scrollingElement.scrollTop > 0`,
        '滚轮应能滚动网页文档'
      )
      await waitFrame(
        page.sessionId,
        `document.documentElement.style.getPropertyValue('--launcher-frame-thumb') !== ''`,
        '网页滚动时滑块应显形'
      )
      await waitFrame(
        page.sessionId,
        `document.documentElement.style.getPropertyValue('--launcher-frame-thumb') === ''`,
        '网页停下 900ms 后滑块应重新隐去',
        4000
      )

      // ── PDF(Chromium 阅读器包装页)──
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-preview-body iframe.md-media-pdf') !== null`,
        { message: 'PDF iframe 渲染' }
      )
      const pdfFrames = await ctx.cdp.attachFrame('e2e-scroll.pdf')
      let pdf = null
      for (const frame of pdfFrames) {
        if (
          (await ctx.cdp.evalIn(
            frame.sessionId,
            `document.scrollingElement !== null &&
             document.scrollingElement.scrollHeight > document.scrollingElement.clientHeight + 2`
          )) === true
        ) {
          pdf = frame
          break
        }
      }
      ok(
        pdf !== null,
        `PDF 里应有可滚动的文档帧,实际:${pdfFrames.map((frame) => frame.url).join(', ')}`
      )
      await waitFrame(
        pdf.sessionId,
        `document.getElementById('launcher-frame-scrollbar') !== null`,
        'PDF 文档应被装上细滚动条样式'
      )
      eq(
        await ctx.cdp.evalIn(pdf.sessionId, `window.innerWidth - document.documentElement.clientWidth`),
        10,
        'PDF 滚动条槽宽应为 10px(注入前是系统风的 15px)'
      )
      eq(await thumb(pdf.sessionId), '', 'PDF 还没滚动时滑块应完全透明')

      await ctx.cdp.eval(
        `document.querySelector('.notes-preview-body iframe.md-media-pdf')?.scrollIntoView({ block: 'center' })`
      )
      const pdfBox = await ctx.cdp.json(
        `(() => { const f = document.querySelector('.notes-preview-body iframe.md-media-pdf');
          const b = f.getBoundingClientRect();
          return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) } })()`
      )
      await ctx.cdp.mouse('mouseMoved', pdfBox.x, pdfBox.y)
      // Chromium 的 PDF 阅读器在滚动高度已经撑开之后,第一下滚轮仍可能被还没接上的
      // embed 吃掉,文档不动。再滚一下就会动。这里要的是滚轮能带动 PDF,不是第一下必须成功。
      const pdfWheelStarted = Date.now()
      let pdfScrolled = false
      while (Date.now() - pdfWheelStarted < 8000) {
        await ctx.cdp.wheel(pdfBox.x, pdfBox.y, 160)
        await sleep(200)
        if ((await ctx.cdp.evalIn(pdf.sessionId, `document.scrollingElement.scrollTop > 0`)) === true) {
          pdfScrolled = true
          break
        }
      }
      ok(pdfScrolled, '滚轮应能滚动 PDF')
      await waitFrame(
        pdf.sessionId,
        `document.documentElement.style.getPropertyValue('--launcher-frame-thumb') !== ''`,
        'PDF 滚动时滑块应显形'
      )
      await waitFrame(
        pdf.sessionId,
        `document.documentElement.style.getPropertyValue('--launcher-frame-thumb') === ''`,
        'PDF 停下 900ms 后滑块应重新隐去',
        4000
      )
    }
  },

  {
    id: 'markdown/mermaid-lightbox',
    area: 'markdown',
    title: '预览图表:点击图表画布打开全屏查看器,Escape 关闭',
    tags: ['render', 'diagram'],
    fixture: TABLE,
    async run(ctx, t) {
      await ctx.cdp.waitFor(`document.querySelector('.notes-preview-body .md-mermaid-canvas svg') !== null`, {
        timeout: 15_000,
        message: '图表渲染出 SVG'
      })
      await ctx.cdp.eval(`document.querySelector('.notes-preview-body .md-mermaid-canvas')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('.lightbox .lightbox-svg svg') !== null`, {
        message: '图表全屏查看器打开,且容器里是 SVG'
      })
      await ctx.cdp.key('Escape', 'Escape', 27)
      await ctx.cdp.waitFor(`document.querySelector('.lightbox') === null`, {
        message: 'Escape 关闭图表全屏查看器'
      })
      // 关掉后正文图表仍在,没有误删内容
      ok(
        await ctx.cdp.eval(`document.querySelector('.notes-preview-body .md-mermaid svg') !== null`),
        '关闭查看器后正文图表保留'
      )
    }
  },

  {
    // 复现:任务项整行是 flex,子列表若直接做它的孩子会被排到文字右边,
    // 预览看起来像「横排多列」。这里同时守结构和几何。
    id: 'markdown/nested-task-list-vertical',
    area: 'markdown',
    title: '嵌套任务清单:子项在父项下方缩进排列,不会被排成横向多列',
    tags: ['task', 'preview', 'list'],
    fixture: NESTED_TASKS,
    async run(ctx, t) {
      await ctx.cdp.waitFor(
        `document.querySelectorAll('.notes-preview-body li.md-task').length === 5`,
        { message: '预览渲染五个任务项' }
      )
      eq(
        await ctx.cdp.eval(
          `document.querySelectorAll('.notes-preview-body li.md-task > .md-list').length`
        ),
        0,
        '子列表不能直接挂在任务行下(那会变成 flex 的兄弟项)'
      )
      ok(
        await ctx.cdp.eval(
          `document.querySelector('.notes-preview-body li.md-task .md-task-body .md-list') !== null`
        ),
        '子列表在任务项的内容块里'
      )

      const rects = await ctx.cdp.json(`(() => {
        const pick = (text) => {
          const li = [...document.querySelectorAll('.notes-preview-body li.md-task')]
            .find((el) => el.textContent?.trim().startsWith(text))
          if (!li) return null
          const r = li.getBoundingClientRect()
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
        }
        const body = document.querySelector('.notes-preview-body')?.getBoundingClientRect()
        return {
          parentA: pick('父任务甲'),
          childA: pick('子任务甲'),
          grand: pick('孙任务甲'),
          childB: pick('子任务乙'),
          parentB: pick('父任务乙'),
          bodyRight: body?.right ?? 0
        }
      })()`)
      for (const [name, rect] of Object.entries(rects)) {
        if (name === 'bodyRight') continue
        ok(rect !== null, `找到任务项:${name}`)
      }

      ok(rects.childA.top > rects.parentA.top + 8, '子项在父项下方,而不是同一行右侧')
      ok(rects.childA.left > rects.parentA.left + 8, '子项相对父项缩进')
      ok(rects.grand.top > rects.childA.top + 8, '孙项在子项下方')
      ok(rects.grand.left > rects.childA.left + 8, '孙项继续缩进')
      ok(
        Math.abs(rects.childB.left - rects.childA.left) <= 1,
        `同级子项左对齐(实际 ${rects.childA.left} / ${rects.childB.left})`
      )
      ok(rects.childB.top > rects.childA.top + 8, '同级子项纵向排列')
      ok(rects.parentB.top > rects.childB.bottom - 1, '下一个父项排在整个子树下方')
      ok(rects.grand.right <= rects.bodyRight + 1, '嵌套内容不横向溢出预览区')
    }
  },

  {
    // 源码符号 → 标记样式:- ● / + ○ / * ▪。符号不参与分层,也不加缩进;
    // 同一缩进混用符号仍是一个列表,每项各显示各的标记。
    id: 'markdown/list-marker-glyphs',
    area: 'markdown',
    title: '无序标记按源码符号渲染:同缩进 - ● / + ▪ / * ○ 且不额外缩进,嵌套项也各用各的符号',
    tags: ['render', 'preview', 'list'],
    fixture: LIST_GLYPHS,
    async run(ctx, t) {
      await ctx.cdp.waitFor(`document.querySelectorAll('.notes-preview-body .md-list').length === 2`, {
        message: '预览渲染根层列表与一个子列表'
      })
      const out = await ctx.cdp.json(`(() => {
        const root = document.querySelector('.notes-preview-body > .md-list')
        if (root === null) return null
        const style = (el) => getComputedStyle(el).listStyleType
        const roots = [...root.querySelectorAll(':scope > li')]
        const nested = [...root.querySelectorAll(':scope > li > .md-list > li')]
        return {
          styles: roots.map(style),
          lefts: roots.map((el) => Math.round(el.getBoundingClientRect().left)),
          nested: nested.map((el) => ({
            style: style(el),
            left: Math.round(el.getBoundingClientRect().left)
          }))
        }
      })()`)
      ok(out !== null, '预览存在根层 .md-list')
      eq(out.styles.slice(0, 3), ['disc', 'square', 'circle'], '根层 - / + / * 依次为实心圆、方块、空心圆')
      eq(out.nested.map((n) => n.style), ['disc', 'square', 'circle'], '子列表三项各按自己的符号渲染')
      eq(out.styles[4], 'none', '任务项不显示列表标记')
      const rootLefts = out.lefts.slice(0, 3)
      ok(
        rootLefts.every((left) => Math.abs(left - rootLefts[0]) <= 1),
        `符号不产生额外缩进(根层左缘 ${rootLefts.join(' / ')})`
      )
      ok(
        out.nested.every((n) => n.left > out.lefts[0] + 8),
        '子项仍在父项右侧:层级由源码缩进决定'
      )
    }
  },

  {
    // 复现:带层级的列表中间出现空行后,后面的子项被渲染回一级。
    // 现在空行透明 —— 同层续接、更深缩进挂成子列表;跨不过去时空行留给后面的块。
    id: 'markdown/loose-nested-list-stays-nested',
    area: 'markdown',
    title: '空行不打断嵌套:子项之间、父项与子项之间的空行后仍留在原来的层级',
    tags: ['render', 'preview', 'list'],
    fixture: LOOSE_NESTED,
    async run(ctx, t) {
      await ctx.cdp.waitFor(`document.querySelectorAll('.notes-preview-body .md-list').length === 2`, {
        message: '根层列表 + 一个子列表'
      })
      const out = await ctx.cdp.json(`(() => {
        const root = document.querySelector('.notes-preview-body > .md-list')
        if (root === null) return null
        const own = (el) => {
          const first = el.firstChild
          return (first !== null && first.nodeType === 3 ? first.textContent : el.textContent ?? '').trim()
        }
        const all = [...root.querySelectorAll('li')]
        const info = (text) => {
          const el = all.find((li) => own(li) === text)
          if (el === undefined) return null
          const r = el.getBoundingClientRect()
          return {
            left: Math.round(r.left),
            top: Math.round(r.top),
            // 子项的列表挂在某一项 <li> 里;根层列表挂在预览正文下
            listOwner: el.parentElement?.parentElement?.tagName ?? ''
          }
        }
        return {
          rootItems: root.querySelectorAll(':scope > li').length,
          父项甲: info('父项甲'),
          子项甲: info('子项甲'),
          子项乙: info('子项乙'),
          父项乙: info('父项乙')
        }
      })()`)
      ok(out !== null, '预览存在根层 .md-list')
      eq(out.rootItems, 2, '根层只有两个父项')
      for (const name of ['父项甲', '子项甲', '子项乙', '父项乙']) ok(out[name] !== null, `找到 ${name}`)
      eq(out.子项乙.listOwner, 'LI', '空行后的子项乙仍是父项甲的子列表')
      ok(out.子项乙.left > out.父项甲.left + 8, '子项乙相对父项甲缩进,没有掉回根层')
      ok(
        Math.abs(out.子项乙.left - out.子项甲.left) <= 1,
        `子项甲乙左对齐(实际 ${out.子项甲.left} / ${out.子项乙.left})`
      )
      ok(out.子项乙.top > out.子项甲.top + 8, '子项乙排在子项甲下方')
      ok(out.父项乙.top > out.子项乙.top, '父项乙排在整个子树下方')
      ok(
        Math.abs(out.父项乙.left - out.父项甲.left) <= 1,
        `父项乙回到根层缩进(实际 ${out.父项甲.left} / ${out.父项乙.left})`
      )
    }
  },

  {
    // 分组规则:缩进相同 + 同种类(都无序)且只隔空行 → 合并成一组,符号不同也合并;
    // 中间隔着段落、或换成有序,才拆成独立的组,组与组之间按块间距上下分开。
    id: 'markdown/multiple-lists-grouping',
    area: 'markdown',
    title: '多个列表:同缩进混符号合并为一组;段落与有序种类各自分组,组间留出间距',
    tags: ['render', 'preview', 'list'],
    fixture: MULTIPLE_LISTS,
    async run(ctx, t) {
      await ctx.cdp.waitFor(`document.querySelectorAll('.notes-preview-body > .md-list').length === 3`, {
        message: '根层有三个独立的列表'
      })
      const out = await ctx.cdp.json(`(() => {
        const lists = [...document.querySelectorAll('.notes-preview-body > .md-list')]
        const info = (el) => {
          const lis = [...el.querySelectorAll(':scope > li')]
          const first = lis[0].getBoundingClientRect()
          const last = lis[lis.length - 1].getBoundingClientRect()
          return {
            tag: el.tagName,
            items: lis.length,
            styles: lis.map((li) => getComputedStyle(li).listStyleType),
            top: Math.round(first.top),
            bottom: Math.round(last.bottom),
            left: Math.round(first.left)
          }
        }
        const para = document.querySelector('.notes-preview-body .md-p')
        return {
          lists: lists.map(info),
          paraTop: para === null ? null : Math.round(para.getBoundingClientRect().top)
        }
      })()`)
      eq(out.lists.length, 3, '段落与有序种类把内容分成三组')
      eq(out.lists[0].items, 3, '第一组三项:符号不同仍是同一个无序列表')
      eq(out.lists[0].styles, ['disc', 'square', 'circle'], '组内逐项按源码符号显示')
      eq(out.lists[1].tag, 'UL', '段落之后另起一个无序列表')
      eq(out.lists[2].tag, 'OL', '有序列独立成组')
      eq(out.lists[2].styles[0], 'decimal', '有序组用数字标记')
      eq(out.lists[0].left, out.lists[1].left, '同层列表左缘一致,不因分组产生缩进')
      ok(out.paraTop !== null, '段落夹在两组之间')
      ok(out.paraTop > out.lists[0].bottom, '第一组在段落上方')
      ok(out.lists[1].top > out.paraTop, '第二组在段落下方')
      ok(out.lists[1].bottom < out.lists[2].top, '无序组与有序组上下分开,没有并成一行')
    }
  },

  {
    // 反缩进归一:缩进只表示「比最近的父项更深」,4 空格与 2 空格子项视觉同级;
    // 3 空格子项跟在 4 空格子项后面时,归到最近的 2 空格父项。
    id: 'markdown/normalized-nesting',
    area: 'markdown',
    title: '嵌套归一:4 / 2 空格子项都挂在同一父项下,反向缩进归到最近父项,不按绝对宽度分层',
    tags: ['render', 'preview', 'list', 'indent'],
    fixture: NORMALIZED_NESTING,
    async run(ctx, t) {
      await ctx.cdp.waitFor(`document.querySelector('.notes-preview-body > .md-list') !== null`, {
        message: '预览渲染列表'
      })
      const out = await ctx.cdp.json(`(() => {
        const body = document.querySelector('.notes-preview-body')
        if (body === null) return null
        const own = (el) => {
          for (const node of el.childNodes) {
            if (node.nodeType === 3 && (node.textContent ?? '').trim() !== '') return node.textContent.trim()
          }
          return ''
        }
        const root = body.querySelector(':scope > .md-list')
        if (root === null) return null
        const all = [...root.querySelectorAll('li')]
        const info = (text) => {
          const el = all.find((li) => own(li) === text)
          if (el === undefined) return null
          const r = el.getBoundingClientRect()
          return {
            left: Math.round(r.left),
            top: Math.round(r.top),
            right: Math.round(r.right),
            nested: el.querySelectorAll(':scope > .md-list').length
          }
        }
        return {
          rootLists: body.querySelectorAll(':scope > .md-list').length,
          rootItems: root.querySelectorAll(':scope > li').length,
          父甲: info('父甲'),
          子甲一: info('子甲一'),
          子甲二: info('子甲二'),
          父乙: info('父乙'),
          子乙一: info('子乙一'),
          孙乙一: info('孙乙一'),
          子乙二: info('子乙二'),
          父丙: info('父丙'),
          深缩进子: info('深缩进子'),
          bodyRight: Math.round(body.getBoundingClientRect().right)
        }
      })()`)
      ok(out !== null, '预览存在根层 .md-list')
      eq(out.rootLists, 1, '整棵树只有一个根列表')
      eq(out.rootItems, 3, '根层只有父甲、父乙、父丙三项')
      for (const name of ['父甲', '子甲一', '子甲二', '父乙', '子乙一', '孙乙一', '子乙二', '父丙', '深缩进子']) {
        ok(out[name] !== null, `找到 ${name}`)
      }
      eq(out.父甲.nested, 2, '父甲下有两段子列表:4 空格与 2 空格各一段')
      eq(out.父乙.nested, 1, '父乙下只有一段子列表')
      eq(out.子乙一.nested, 2, '子乙一下有两段子列表:孙乙一与 3 空格的子乙二')
      eq(out.父丙.nested, 1, '父丙下只有一段子列表')
      ok(
        Math.abs(out.子甲一.left - out.子甲二.left) <= 1 && out.子甲一.left > out.父甲.left + 8,
        `4 / 2 空格子项视觉同级且在父项右侧(子甲一 ${out.子甲一.left} / 子甲二 ${out.子甲二.left} / 父甲 ${out.父甲.left})`
      )
      ok(
        Math.abs(out.孙乙一.left - out.子乙二.left) <= 1 && out.孙乙一.left > out.子乙一.left + 8,
        `孙乙一与 3 空格的子乙二同级,归到最近父项(孙 ${out.孙乙一.left} / 子乙二 ${out.子乙二.left} / 子乙一 ${out.子乙一.left})`
      )
      ok(
        Math.abs(out.深缩进子.left - out.子甲一.left) <= 1 && out.深缩进子.left > out.父丙.left + 8,
        `6 空格子项没有中间项时只加一层(深缩进子 ${out.深缩进子.left} / 子甲一 ${out.子甲一.left} / 父丙 ${out.父丙.left})`
      )
      ok(out.子甲二.top > out.子甲一.top, '两段子列表按源码顺序纵向排列')
      ok(out.子乙二.top > out.孙乙一.top, '反向缩进的子乙二排在孙乙一之后')
      ok(out.父乙.top > out.子甲二.top, '父乙排在父甲整棵子树之后')
      ok(out.父丙.top > out.子乙二.top, '父丙排在父乙整棵子树之后')
      ok(out.子乙二.right <= out.bodyRight + 1, '嵌套内容不横向溢出预览区')
    }
  },

  {
    // 分组边界:1 个空行仍然透明;连续 2 个空行结束当前列表与所有未闭合层级。
    id: 'markdown/two-blank-lines-split-groups',
    area: 'markdown',
    title: '连续两个空行断组:单空行仍聚合,两空行后更深的行另起根组、不挂在上一个父项下',
    tags: ['render', 'preview', 'list', 'blank-line'],
    fixture: TWO_BLANK_SPLIT,
    async run(ctx, t) {
      await ctx.cdp.waitFor(`document.querySelectorAll('.notes-preview-body > .md-list').length === 3`, {
        message: '连续两个空行把列表分成三组'
      })
      const out = await ctx.cdp.json(`(() => {
        const body = document.querySelector('.notes-preview-body')
        if (body === null) return null
        const own = (el) => {
          for (const node of el.childNodes) {
            if (node.nodeType === 3 && (node.textContent ?? '').trim() !== '') return node.textContent.trim()
          }
          return ''
        }
        const lists = [...body.querySelectorAll(':scope > .md-list')]
        const info = (el) => {
          const lis = [...el.querySelectorAll(':scope > li')]
          const first = lis[0].getBoundingClientRect()
          const last = lis[lis.length - 1].getBoundingClientRect()
          return {
            tag: el.tagName,
            items: lis.map(own),
            nestedLists: el.querySelectorAll(':scope > li > .md-list').length,
            top: Math.round(first.top),
            bottom: Math.round(last.bottom),
            left: Math.round(first.left)
          }
        }
        const deep = [...body.querySelectorAll('li')].find((li) => own(li) === '双空深缩进')
        return {
          lists: lists.map(info),
          deepParentIsBody: deep !== undefined && deep.parentElement?.parentElement === body,
          deepTop: deep === undefined ? null : Math.round(deep.getBoundingClientRect().top),
          deepBottom: deep === undefined ? null : Math.round(deep.getBoundingClientRect().bottom)
        }
      })()`)
      eq(out.lists.length, 3, '三组:单空聚合组、两空行后的深缩进组、最后的根层组')
      eq(out.lists[0].items, ['单空甲', '单空乙', '单空丙'], '单个空行后的同层项仍在同一组')
      eq(out.lists[0].nestedLists, 1, '单空行后的子项仍挂在父项下')
      eq(out.lists[1].items, ['双空深缩进'], '连续两个空行后,更深的行另起一组')
      ok(out.deepParentIsBody, '深缩进项直接挂在预览正文下,没有挂进上一个父项')
      eq(out.lists[2].items, ['双空乙'], '两空行断组后回到根层的项单独成组')
      ok(
        out.lists[1].top > out.lists[0].bottom + 1,
        `第一组与两空行后的组上下分开(第一组底 ${out.lists[0].bottom} / 下一组顶 ${out.lists[1].top})`
      )
      ok(out.lists[2].top > out.lists[1].bottom + 1, '最后的根层组与前一组上下分开')
      const lefts = out.lists.map((list) => list.left)
      ok(
        lefts.every((left) => Math.abs(left - lefts[0]) <= 1),
        `各组根列表左缘一致(实际 ${lefts.join(' / ')})`
      )
      ok(out.lists[0].tag === 'UL' && out.lists[1].tag === 'UL', '两组都是无序列表')
    }
  },

  {
    id: 'markdown/preview-task-toggle',
    area: 'markdown',
    title: '预览勾选任务项:源码 - [ ] ↔ - [x] 双向同步',
    tags: ['task', 'preview'],
    fixture: TASKS,
    async run(ctx, t) {
      await ctx.cdp.waitFor(`document.querySelector('.notes-preview-body input.md-task-box') !== null`, {
        message: '预览渲染任务框'
      })
      await ctx.cdp.eval(`document.querySelector('.notes-preview-body input.md-task-box')?.click()`)
      await ctx.cdp.waitFor(`document.body.textContent.includes('- [x] 待办事项')`, {
        message: '勾选后源码变成 [x]'
      })
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-preview-body input.md-task-box')?.checked === true`,
        { message: '预览任务框同步为已勾选' }
      )
      await ctx.cdp.eval(`document.querySelector('.notes-preview-body input.md-task-box')?.click()`)
      await ctx.cdp.waitFor(`document.body.textContent.includes('- [ ] 待办事项')`, {
        message: '取消勾选后源码恢复 [ ]'
      })
    }
  },

  {
    id: 'markdown/preview-task-toggle-preview-only',
    area: 'markdown',
    title: '分栏右栏勾选任务项:只读排版上的勾选写回源码,焦点在复选框上时 ⌘Z 仍能撤销',
    tags: ['task', 'preview'],
    fixture: TASKS,
    async run(ctx, t) {
      await ctx.setMode('preview')
      await ctx.cdp.waitFor(`document.querySelector('.notes-preview-body input.md-task-box') !== null`, {
        message: '预览渲染任务框'
      })
      // 真实鼠标点复选框:点完焦点就落在 checkbox 上 —— ⌘Z 不能因为「焦点在 input 里」
      // 被当成文本输入的原生撤销而吞掉(复选框没有原生撤销)。
      const box = await ctx.cdp.json(`(() => {
        const el = document.querySelector('.notes-preview-body input.md-task-box')
        if (el === null) return null
        const r = el.getBoundingClientRect()
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
      })()`)
      ok(box !== null, '找到预览任务框')
      await ctx.cdp.mouse('mousePressed', box.x, box.y, { buttons: 1 })
      await ctx.cdp.mouse('mouseReleased', box.x, box.y, { buttons: 0 })
      await ctx.cdp.waitFor(`document.body.textContent.includes('- [x] 待办事项')`, {
        message: '只读排版上勾选也能写回源码'
      })
      eq(
        await ctx.cdp.eval(`document.activeElement?.matches('input.md-task-box') === true`),
        true,
        '真实点击后焦点在复选框上'
      )
      // setMode('preview') 现在打开的是分栏。焦点留在右栏复选框上,源码区不是焦点,
      // ⌘Z 要转到源码编辑器,否则右栏里改的东西一旦改错就没有键盘退路。
      await ctx.pressLetter('z', CMD)
      await ctx.waitForNode(
        async () => (await ctx.body()) === `${TASKS}\n`,
        '分栏右栏勾选后 ⌘Z 撤销'
      )
      await ctx.setMode('split')
    }
  },

  {
    id: 'markdown/preview-external-link-opens',
    area: 'markdown',
    title: '预览外链:点外部链接交给系统浏览器,不把预览窗导航走',
    tags: ['link', 'preview'],
    fixture: ['# 外链', '', '[示例网站](https://example.com)'].join('\n'),
    async run(ctx, t) {
      await ctx.setMode('preview')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-preview-body a[href="https://example.com"]') !== null`,
        { message: '预览画出外部链接' }
      )
      const point = await ctx.cdp.json(`(() => {
        const a = document.querySelector('.notes-preview-body a[href="https://example.com"]')
        const r = a.getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
      })()`)
      await ctx.cdp.click(point.x, point.y)
      await ctx.waitForLog('[ipc] openExternal https://example.com', '预览点外链走系统浏览器')
      ok(
        await ctx.cdp.eval(`document.querySelector('.notes-preview-body') !== null`),
        '预览本身没有被导航走'
      )
      await ctx.setMode('split')
    }
  },

  {
    id: 'markdown/math-preview',
    area: 'markdown',
    title: '公式:行内、块级与 math 围栏在预览里渲染,样式跟 notes.css 一致,切走再切回仍在',
    tags: ['render', 'math'],
    fixture: [
      '# 公式',
      '',
      '勾股 $a^2+b^2=c^2$ 定理',
      '',
      '$$',
      '\\frac{1}{2}',
      '$$',
      '',
      '```math',
      'x^2',
      '```'
    ].join('\n'),
    async run(ctx) {
      await ctx.cdp.waitFor(
        `document.querySelectorAll('.notes-preview-body .katex').length >= 3`,
        { timeout: 15_000, message: '行内、块级、math 围栏都渲染出 katex' }
      )
      const style = await ctx.cdp.json(`(() => {
        const block = document.querySelector('.notes-preview-body .md-math-block')
        const inline = document.querySelector('.notes-preview-body .md-math-inline')
        const katex = block?.querySelector('.katex') ?? null
        const math = block?.querySelector('.md-math') ?? null
        if (block === null || inline === null || katex === null || math === null) return null
        const b = getComputedStyle(block)
        const probe = document.createElement('i')
        probe.style.color = 'var(--text)'
        document.body.appendChild(probe)
        const textColor = getComputedStyle(probe).color
        probe.remove()
        const parentSize = parseFloat(getComputedStyle(katex.parentElement).fontSize)
        return {
          blocks: document.querySelectorAll('.notes-preview-body .md-math-block').length,
          inlines: document.querySelectorAll('.notes-preview-body .md-math-inline').length,
          align: b.textAlign,
          overflowX: b.overflowX,
          marginTop: parseFloat(b.marginTop),
          fontSize: parseFloat(b.fontSize),
          inlineDisplay: getComputedStyle(inline).display,
          inlineVAlign: getComputedStyle(inline).verticalAlign,
          ratio: parseFloat(getComputedStyle(katex).fontSize) / parentSize,
          mathColor: getComputedStyle(math).color,
          textColor
        }
      })()`)
      ok(style !== null, '预览里能量到公式样式')
      ok(style.blocks >= 2, `块级公式至少两块,实际 ${style.blocks}`)
      ok(style.inlines >= 1, '行内公式有 .md-math-inline')
      eq(style.align, 'center', '块级公式居中')
      eq(style.overflowX, 'auto', '块级公式超出可横向滚动')
      ok(
        Math.abs(style.marginTop - style.fontSize * 0.6) <= 1,
        `块级上边距是 0.6em(实际 ${style.marginTop}, 字号 ${style.fontSize})`
      )
      eq(style.inlineDisplay, 'inline-block', '行内公式是 inline-block')
      eq(style.inlineVAlign, 'middle', '行内公式与正文中线对齐')
      ok(Math.abs(style.ratio - 1.05) <= 0.02, `公式字号是正文的 1.05 倍(实际 ${style.ratio})`)
      eq(style.mathColor, style.textColor, '公式颜色跟正文 --text 一致')
      await ctx.setMode('edit')
      await ctx.cdp.waitFor(`document.querySelector('.notes-preview-body') === null`, {
        message: '纯编辑时预览收起'
      })
      await ctx.setMode('split')
      await ctx.cdp.waitFor(
        `document.querySelectorAll('.notes-preview-body .katex').length >= 3`,
        { timeout: 15_000, message: '切回分栏后公式仍在' }
      )
    }
  },

  {
    id: 'markdown/math-block-kind',
    area: 'markdown',
    title: '块手柄把 $$ 和 math 围栏认成公式,不是段落也不是代码块',
    tags: ['render', 'math', 'menu'],
    fixture: ['# 公式块', '', '$$', 'E = mc^2', '$$', '', '```math', 'y^2', '```'].join('\n'),
    async run(ctx) {
      await ctx.openBlockMenu('E = mc^2')
      eq(
        await ctx.cdp.eval(`document.querySelector('.notes-block-menu')?.dataset.blockKind ?? ''`),
        'math',
        '$$ 块的菜单类型是公式'
      )
      await ctx.cdp.eval(`document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))`)
      await ctx.cdp.waitFor(`document.querySelector('.notes-block-menu') === null`, {
        message: '关掉块菜单'
      })
      await ctx.openBlockMenu('y^2')
      eq(
        await ctx.cdp.eval(`document.querySelector('.notes-block-menu')?.dataset.blockKind ?? ''`),
        'math',
        'math 围栏的菜单类型是公式'
      )
    }
  },

  {
    id: 'markdown/math-code-stays-code',
    area: 'markdown',
    title: '代码里的 $ 不当公式:行内代码与代码块保持原样',
    tags: ['render', 'math'],
    fixture: ['# 代码里的美元', '', '价格 `$5` 不是公式', '', '```', '$a^2$', '```'].join('\n'),
    async run(ctx) {
      await ctx.cdp.waitFor(`document.querySelector('.notes-preview-body .md-code-inline') !== null`, {
        message: '行内代码渲染出来'
      })
      eq(
        await ctx.cdp.eval(`document.querySelector('.notes-preview-body .katex') === null`),
        true,
        '代码里的 $ 没有变成公式'
      )
      includes(
        await ctx.cdp.eval(`document.querySelector('.notes-preview-body .md-code-inline')?.textContent ?? ''`),
        '$5',
        '行内代码保留 $5'
      )
      includes(
        await ctx.cdp.eval(`document.querySelector('.notes-preview-body pre.md-code')?.textContent ?? ''`),
        '$a^2$',
        '代码块保留公式源码'
      )
    }
  },

  {
    id: 'markdown/math-invalid-shows-source',
    area: 'markdown',
    title: '非法公式:预览显示错误态和原文,不留空白',
    tags: ['render', 'math'],
    fixture: ['# 坏公式', '', '$$', '\\frac{', '$$'].join('\n'),
    async run(ctx) {
      await ctx.cdp.waitFor(`document.querySelector('.notes-preview-body .md-math-error') !== null`, {
        timeout: 15_000,
        message: '非法公式进入错误态'
      })
      includes(
        await ctx.cdp.eval(`document.querySelector('.notes-preview-body .md-math-error')?.textContent ?? ''`),
        '\\frac{',
        '错误态里能看到原文'
      )
      const err = await ctx.cdp.json(`(() => {
        const el = document.querySelector('.notes-preview-body .md-math-error')
        const cs = getComputedStyle(el)
        const probe = document.createElement('i')
        probe.style.color = 'var(--red)'
        document.body.appendChild(probe)
        const red = getComputedStyle(probe).color
        probe.remove()
        return { color: cs.color, red, align: cs.textAlign, display: cs.display }
      })()`)
      eq(err.color, err.red, '错误态用 --red')
      eq(err.align, 'left', '错误态左对齐,不跟成功公式一起居中')
      eq(err.display, 'block', '块级错误态独占一行')
    }
  },

  {
    id: 'markdown/math-insert-from-toolbar',
    area: 'markdown',
    title: '新建时就能插公式:底栏按钮写入 $$ 块,预览渲染出来',
    tags: ['render', 'math'],
    fixture: '# 空公式\n',
    async run(ctx) {
      await ctx.cdp.eval(
        `document.querySelector('.notes-toolbar button[aria-label="插入公式（$$…$$）"]')?.click()`
      )
      await ctx.cdp.waitFor(`document.body.textContent.includes('$$')`, {
        message: '底栏按钮写入公式块'
      })
      // 光标落在两个 $$ 之间,直接键入公式
      await ctx.typeText('a^2')
      await ctx.cdp.waitFor(`document.querySelector('.notes-preview-body .katex') !== null`, {
        timeout: 15_000,
        message: '键入后预览渲染出公式'
      })
    }
  }
]

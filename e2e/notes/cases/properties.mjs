// 文档属性(frontmatter):头部 chips + 弹层。
//
// 覆盖用户可见的完整路径:看到属性 → 改 / 加 / 删 → 落盘只动对应行 →
// 日期与文件名优先级的提示 → 校验失败的提示 → 从属性跳去表格筛选。
//
// 属性本身来自文件开头的 YAML,所以断言既看界面(chip / 弹层),也看原始文件字节。

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { eq, includes, ok } from '../lib/assert.mjs'
import { BASIC } from '../lib/fixtures.mjs'
import { sleep } from '../lib/cdp.mjs'

function notePath(ctx, id) {
  return join(ctx.profileDir, 'notes', `${id}.md`)
}

function writeNote(ctx, id, content) {
  const full = notePath(ctx, id)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, content)
}

function removeNote(ctx, id) {
  const full = notePath(ctx, id)
  if (existsSync(full)) rmSync(full)
}

function readNote(ctx, id) {
  const full = notePath(ctx, id)
  return existsSync(full) ? readFileSync(full, 'utf8') : ''
}

/** 受控 input:走原生 value setter + input 事件,才进 React 的 onChange */
async function setInput(ctx, selector, value) {
  const found = await ctx.cdp.eval(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)})
    if (el === null) return false
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(el, ${JSON.stringify(value)})
    el.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  })()`)
  ok(found === true, `找到输入框 ${selector}`)
  await sleep(120)
}

async function clickEl(ctx, selector) {
  const clicked = await ctx.cdp.eval(
    `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (el === null) return false; el.click(); return true })()`
  )
  ok(clicked === true, `点击 ${selector}`)
  await sleep(120)
}

/** 真实鼠标点击:会先让当前输入框失焦(触发 blur 提交),再落到目标上 */
async function realClick(ctx, selector) {
  const point = await ctx.cdp.json(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)})
    if (el === null) return null
    const r = el.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  })()`)
  ok(point !== null, `找到 ${selector}`)
  await ctx.cdp.mouse('mousePressed', point.x, point.y, { buttons: 1 })
  await ctx.cdp.mouse('mouseReleased', point.x, point.y, { buttons: 0 })
  await sleep(150)
}

async function openNote(ctx, id, title) {
  await ctx.cdp.waitFor(
    `document.querySelector('.notes-row[data-note-id=${JSON.stringify(id)}]') !== null`,
    { timeout: 12_000, message: `左栏出现笔记 ${id}` }
  )
  await ctx.cdp.eval(
    `document.querySelector('.notes-row[data-note-id=${JSON.stringify(id)}] .notes-row-main')?.click()`
  )
  await ctx.cdp.waitFor(
    `document.querySelector('.notes-title')?.value === ${JSON.stringify(title)}`,
    { timeout: 10_000, message: `打开「${title}」` }
  )
}

async function openProperties(ctx, selector = '[data-properties-open]') {
  await clickEl(ctx, selector)
  await ctx.cdp.waitFor(`document.querySelector('[data-properties-popover]') !== null`, {
    timeout: 5000,
    message: '属性弹层打开'
  })
}

async function chipText(ctx, selector) {
  return ctx.cdp.eval(
    `document.querySelector(${JSON.stringify(selector)})?.textContent ?? null`
  )
}

function bodyAfterFrontmatter(raw) {
  const end = raw.indexOf('\n---', 3)
  if (end < 0) return raw
  const after = raw.indexOf('\n', end + 4)
  return after < 0 ? '' : raw.slice(after + 1)
}

const UPDATED = '2026-01-01T00:00:00+08:00'

function seeded(id, title, properties, body = '正文开始。') {
  const lines = ['---', `title: ${title}`, `created: ${UPDATED}`, `updated: ${UPDATED}`]
  lines.push(...properties)
  lines.push('---')
  return { id, text: `${lines.join('\n')}\n${body}\n` }
}

export default [
  {
    id: 'properties/chips-visible-in-all-modes',
    area: 'properties',
    title:
      'frontmatter 属性在正文上方的独立属性条里显示(含 date),编辑 / 分栏 / 纯预览 / 实时四种模式都可见,不再和标签挤在同一行;属性条底色与工具条相同,不再单独铺一层灰',
    tags: ['properties', 'preview'],
    fixture: BASIC,
    async run(ctx) {
      const note = seeded('属性展示', '属性展示', ['status: 待办', 'priority: 高', 'date: 2026-11-24'])
      removeNote(ctx, note.id)
      writeNote(ctx, note.id, note.text)
      await openNote(ctx, note.id, '属性展示')

      // 位置:独立的 [data-properties-bar],在工具条行下方、正文区上方,横跨全宽;
      // 工具条行里不再混排属性 chips。
      eq(
        await ctx.cdp.eval(`document.querySelector('[data-properties-bar]') !== null`),
        true,
        '属性有自己的一条(正文上方)'
      )
      eq(
        await ctx.cdp.eval(
          `document.querySelector('.notes-meta [data-property-chip]') === null &&
           document.querySelector('.notes-meta [data-property-date]') === null`
        ),
        true,
        '工具条行不再混排属性'
      )
      const geo = await ctx.cdp.json(`(() => {
        const bar = document.querySelector('[data-properties-bar]')
        const meta = document.querySelector('.notes-meta')
        const shell = document.querySelector('.notes-shell')
        const main = document.querySelector('.notes-main')
        if (bar === null || meta === null || shell === null || main === null) return null
        const b = bar.getBoundingClientRect()
        const m = meta.getBoundingClientRect()
        const s = shell.getBoundingClientRect()
        const mn = main.getBoundingClientRect()
        return {
          afterMeta: b.top - m.bottom,
          beforeShell: s.top - b.bottom,
          widthDelta: Math.abs(b.width - mn.width)
        }
      })()`)
      ok(geo !== null, '量到属性条 / 工具条 / 正文的位置')
      ok(geo.afterMeta >= -1, `属性条紧接工具条行下方(间距 ${geo.afterMeta}px)`)
      ok(geo.beforeShell >= -1, `属性条在正文区上方(间距 ${geo.beforeShell}px)`)
      ok(geo.widthDelta <= 1, `属性条横跨正文全宽(差 ${geo.widthDelta}px)`)
      // 期望从单独的灰底改成和工具条同色:这一条不浮在正文上,半透明背后没有内容,
      // 再铺 --surface2 只会在工具条和正文之间多出一条灰带。
      const fill = await ctx.cdp.json(`(() => {
        const bar = document.querySelector('[data-properties-bar]')
        const meta = document.querySelector('.notes-meta')
        const probe = (token) => {
          const el = document.createElement('span')
          el.style.color = token
          document.body.append(el)
          const color = getComputedStyle(el).color
          el.remove()
          return color
        }
        return {
          bar: bar === null ? '' : getComputedStyle(bar).backgroundColor,
          meta: meta === null ? '' : getComputedStyle(meta).backgroundColor,
          surface: probe('var(--surface)'),
          surface2: probe('var(--surface2)')
        }
      })()`)
      eq(fill.bar, fill.meta, '属性条底色与工具条相同')
      eq(fill.bar, fill.surface, '属性条底色是 --surface')
      ok(fill.bar !== fill.surface2, '属性条不再单独铺 --surface2')

      for (const mode of ['edit', 'split', 'preview', 'live']) {
        await ctx.setMode(mode)
        await ctx.cdp.waitFor(
          `document.querySelector('[data-properties-bar] [data-property-chip="status"]') !== null`,
          { timeout: 5000, message: `${mode} 模式下属性条与 chip 仍在` }
        )
        includes(
          await chipText(ctx, '[data-property-chip="status"]'),
          '待办',
          `${mode}:status 显示值`
        )
        includes(
          await chipText(ctx, '[data-property-chip="priority"]'),
          '高',
          `${mode}:priority 显示值`
        )
        includes(
          await chipText(ctx, '[data-property-date]'),
          '2026-11-24',
          `${mode}:date 显示值`
        )
        eq(
          await ctx.cdp.eval(`document.querySelector('[data-properties-open]') !== null`),
          true,
          `${mode}:常驻「属性」入口可见`
        )
      }
    }
  },

  {
    id: 'properties/edit-add-delete-preserves-bytes',
    area: 'properties',
    title:
      '弹层里改值 / 新增 / 删除后自动保存:文件只动对应行,注释、未知嵌套键、date 与正文逐字节保留',
    tags: ['properties', 'save'],
    fixture: BASIC,
    async run(ctx) {
      const note = seeded('属性编辑', '属性编辑', [
        'status: 待办 # 状态说明',
        'priority: 高',
        'nested:',
        '  deep: keep',
        'date: 2026-11-24'
      ])
      removeNote(ctx, note.id)
      writeNote(ctx, note.id, note.text)
      await openNote(ctx, note.id, '属性编辑')

      // 改已有值:点 chip 打开弹层 → 改输入框 → Enter 提交
      await openProperties(ctx, '[data-property-chip="status"]')
      await setInput(ctx, '[data-property-row="status"] .notes-property-value-input', '进行中')
      await ctx.cdp.eval(`document.querySelector('[data-property-row="status"] .notes-property-value-input')?.focus()`)
      await ctx.press('Enter')
      await ctx.cdp.waitFor(
        `(document.querySelector('[data-property-chip="status"]')?.textContent ?? '').includes('进行中')`,
        { timeout: 5000, message: 'chip 立即更新为新值' }
      )

      // 新增 owner
      await setInput(ctx, '[data-property-key]', 'owner')
      await setInput(ctx, '[data-property-value]', '甲')
      await clickEl(ctx, '[data-property-add]')
      await ctx.cdp.waitFor(
        `document.querySelector('[data-property-chip="owner"]') !== null`,
        { timeout: 5000, message: '新增后出现 owner chip' }
      )
      await ctx.waitSaved()

      const afterAdd = readNote(ctx, note.id)
      includes(afterAdd, 'status: 进行中 # 状态说明', '只换值,行尾注释保留')
      includes(afterAdd, 'priority: 高', '未改的属性原样')
      includes(afterAdd, 'nested:\n  deep: keep', '未知嵌套键原样')
      includes(afterAdd, 'date: 2026-11-24', 'date 原样')
      includes(afterAdd, 'owner: 甲', '新属性写进 frontmatter')
      includes(afterAdd, '正文开始。', '正文不变')
      eq(bodyAfterFrontmatter(afterAdd), '正文开始。\n', '正文逐字节不变')

      // 删除 priority
      await clickEl(ctx, '[data-property-row="priority"] [data-property-delete]')
      await ctx.cdp.waitFor(
        `document.querySelector('[data-property-chip="priority"]') === null`,
        { timeout: 5000, message: '删除后 chip 消失' }
      )
      await ctx.waitSaved()

      const afterDelete = readNote(ctx, note.id)
      ok(!afterDelete.includes('priority:'), '文件里删掉 priority 那一行')
      includes(afterDelete, 'status: 进行中 # 状态说明', '其它属性不变')
      includes(afterDelete, 'nested:\n  deep: keep', '嵌套键仍在')
    }
  },

  {
    id: 'properties/no-frontmatter-add',
    area: 'properties',
    title: '没有 frontmatter 的笔记也能加属性:自动长出 YAML 头并保留原正文',
    tags: ['properties', 'save'],
    fixture: BASIC,
    async run(ctx) {
      const id = '属性裸文件'
      removeNote(ctx, id)
      writeNote(ctx, id, '这是一篇没有 frontmatter 的笔记。\n')
      await openNote(ctx, id, '属性裸文件')

      // 空状态:不占独立一行,只在工具条行留「＋ 属性」入口
      eq(
        await ctx.cdp.eval(`document.querySelector('[data-properties-bar]') === null`),
        true,
        '没有属性时不渲染独立属性条'
      )
      eq(
        await ctx.cdp.eval(`document.querySelector('.notes-meta [data-properties-open]') !== null`),
        true,
        '工具条行保留「＋ 属性」入口'
      )

      await openProperties(ctx)
      await setInput(ctx, '[data-property-key]', 'status')
      await setInput(ctx, '[data-property-value]', '草稿')
      await clickEl(ctx, '[data-property-add]')
      await ctx.cdp.waitFor(
        `document.querySelector('[data-properties-bar] [data-property-chip="status"]') !== null`,
        { timeout: 5000, message: '新增后 chip 出现在独立属性条里' }
      )
      eq(
        await ctx.cdp.eval(`document.querySelector('.notes-meta [data-properties-open]') === null`),
        true,
        '有属性后入口移进属性条'
      )
      await ctx.waitSaved()

      const raw = readNote(ctx, id)
      ok(raw.startsWith('---\n'), '文件开头长出 frontmatter')
      includes(raw, 'status: 草稿', '属性已写入')
      includes(raw, 'title:', 'owned 键照常补齐')
      includes(raw, '这是一篇没有 frontmatter 的笔记。', '原正文保留')
      eq(bodyAfterFrontmatter(raw), '这是一篇没有 frontmatter 的笔记。\n', '正文逐字节不变')
    }
  },

  {
    id: 'properties/date-edit-and-filename-priority',
    area: 'properties',
    title:
      '日期行可改可清空并写回 date::文件名是日期时提示「文件名优先」;清空后 date 行消失',
    tags: ['properties', 'date'],
    fixture: BASIC,
    async run(ctx) {
      const id = '2026-12-06'
      removeNote(ctx, id)
      writeNote(ctx, id, `---\ntitle: 日期样例\ncreated: ${UPDATED}\nupdated: ${UPDATED}\n---\n日期笔记。\n`)
      await openNote(ctx, id, '日期样例')

      await openProperties(ctx)
      const hint = await ctx.cdp.eval(
        `document.querySelector('.notes-property-row.date .notes-property-hint')?.textContent ?? ''`
      )
      includes(hint, '2026-12-06', '文件名日期出现在「优先」提示里')

      await setInput(ctx, '[data-property-date-input]', '2026-12-01')
      await ctx.cdp.waitFor(
        `(document.querySelector('[data-property-date]')?.textContent ?? '').includes('2026-12-01')`,
        { timeout: 5000, message: 'date chip 跟随新值' }
      )
      await ctx.waitSaved()
      includes(readNote(ctx, id), 'date: 2026-12-01', '日期写回文件')

      // 清空 = 删除 date:
      await setInput(ctx, '[data-property-date-input]', '')
      await ctx.cdp.waitFor(`document.querySelector('[data-property-date]') === null`, {
        timeout: 5000,
        message: '清空后 date chip 消失'
      })
      await ctx.waitSaved()
      ok(!readNote(ctx, id).includes('date:'), '文件里的 date 行被删除')
      await ctx.cdp.waitFor(`document.querySelector('[data-properties-bar]') === null`, {
        timeout: 5000,
        message: '唯一的属性清空后独立属性条消失'
      })
      eq(
        await ctx.cdp.eval(`document.querySelector('.notes-meta [data-properties-open]') !== null`),
        true,
        '入口回到工具条行'
      )
    }
  },

  {
    id: 'properties/validation',
    area: 'properties',
    title: '新增属性时非法键 / 系统键 / 重名 / 空值都显示行内错误,且不写文件',
    tags: ['properties', 'validation'],
    fixture: BASIC,
    async run(ctx) {
      const note = seeded('属性校验', '属性校验', ['status: 待办'])
      removeNote(ctx, note.id)
      writeNote(ctx, note.id, note.text)
      await openNote(ctx, note.id, '属性校验')
      await openProperties(ctx)

      const before = readNote(ctx, note.id)
      const cases = [
        ['has space', 'x', '非法键(空格)'],
        ['title', 'x', '系统键'],
        ['status', 'x', '重名'],
        ['owner', '', '空值']
      ]
      for (const [key, value, label] of cases) {
        await setInput(ctx, '[data-property-key]', key)
        await setInput(ctx, '[data-property-value]', value)
        await clickEl(ctx, '[data-property-add]')
        const text = await ctx.cdp.eval(
          `document.querySelector('[data-property-error]')?.textContent ?? null`
        )
        ok(typeof text === 'string' && text.length > 0, `${label} 显示行内错误`)
        eq(readNote(ctx, note.id), before, `${label} 不写文件`)
      }

      // 修正后能正常新增
      await setInput(ctx, '[data-property-key]', 'owner')
      await setInput(ctx, '[data-property-value]', '甲')
      await clickEl(ctx, '[data-property-add]')
      await ctx.cdp.waitFor(
        `document.querySelector('[data-property-chip="owner"]') !== null`,
        { timeout: 5000, message: '合法输入可以新增' }
      )
      await ctx.waitSaved()
      includes(readNote(ctx, note.id), 'owner: 甲', '合法属性落盘')
    }
  },

  {
    id: 'properties/suggestions-and-help',
    area: 'properties',
    title:
      '新增属性时有全库键 / 值参考:点候选把键值填进表单并落盘;「查看属性说明」打开帮助里的文档属性章节',
    tags: ['properties'],
    fixture: BASIC,
    async run(ctx) {
      // 另一篇带 category 的笔记给「新增」提供键 / 值候选
      const ref = seeded('属性参考', '属性参考', ['category: 项目甲'])
      removeNote(ctx, ref.id)
      writeNote(ctx, ref.id, ref.text)
      const id = '属性建议'
      removeNote(ctx, id)
      writeNote(ctx, id, `---\ntitle: 属性建议\ncreated: ${UPDATED}\nupdated: ${UPDATED}\n---\n新属性正文。\n`)
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-row[data-note-id="属性参考"]') !== null`,
        { timeout: 12_000, message: '候选来源笔记已进列表' }
      )
      await openNote(ctx, id, '属性建议')
      await openProperties(ctx)

      // 键候选来自另一篇;点一下填进键输入框,值候选跟着出现
      await ctx.cdp.waitFor(`document.querySelector('[data-suggest-key="category"]') !== null`, {
        timeout: 8000,
        message: '键候选里出现 category'
      })
      await clickEl(ctx, '[data-suggest-key="category"]')
      eq(
        await ctx.cdp.eval(`document.querySelector('[data-property-key]')?.value ?? null`),
        'category',
        '点候选键后键输入框被填上'
      )
      await ctx.cdp.waitFor(`document.querySelector('[data-suggest-value="项目甲"]') !== null`, {
        timeout: 5000,
        message: '值候选来自全库该键的取值'
      })
      await clickEl(ctx, '[data-suggest-value="项目甲"]')
      eq(
        await ctx.cdp.eval(`document.querySelector('[data-property-value]')?.value ?? null`),
        '项目甲',
        '点候选值后值输入框被填上'
      )

      await clickEl(ctx, '[data-property-add]')
      await ctx.cdp.waitFor(
        `document.querySelector('[data-property-chip="category"]') !== null`,
        { timeout: 5000, message: '用候选新增后出现 chip' }
      )
      await ctx.waitSaved()
      includes(readNote(ctx, id), 'category: 项目甲', '候选值写进 frontmatter')

      // 帮助入口:打开帮助浮层,并真的定位到文档属性说明
      await clickEl(ctx, '[data-properties-help]')
      await ctx.cdp.waitFor(`document.querySelector('#helpModal.open') !== null`, {
        timeout: 5000,
        message: '帮助浮层打开'
      })
      includes(
        await ctx.cdp.eval(`document.querySelector('#helpModal .help-content')?.textContent ?? ''`),
        '文档属性',
        '帮助正文里有「文档属性」章节'
      )
      await clickEl(ctx, '#helpModal .help-close')
      await ctx.cdp.waitFor(`document.querySelector('#helpModal.open') === null`, {
        timeout: 5000,
        message: '关闭帮助浮层'
      })
    }
  },

  {
    id: 'properties/filter-link-to-table',
    area: 'properties',
    title:
      '改完属性直接点「在表格中筛选」:先落盘,再打开表格并只显示该属性值的笔记',
    tags: ['properties', 'views'],
    fixture: BASIC,
    async run(ctx) {
      const a = seeded('属性筛选甲', '属性筛选甲', ['status: 待办'])
      const b = seeded('属性筛选乙', '属性筛选乙', ['status: 待办'])
      for (const note of [a, b]) {
        removeNote(ctx, note.id)
        writeNote(ctx, note.id, note.text)
      }
      await openNote(ctx, a.id, '属性筛选甲')
      await openProperties(ctx, '[data-property-chip="status"]')

      // 只输入、不按 Enter:真实鼠标点筛选按钮会先 blur 提交,再走 flush
      await setInput(ctx, '[data-property-row="status"] .notes-property-value-input', '完成')
      await realClick(ctx, '[data-property-row="status"] [data-property-filter]')

      await ctx.cdp.waitFor(`document.querySelector('[data-views-page]') !== null`, {
        timeout: 8000,
        message: '表格视图打开'
      })
      await ctx.cdp.waitFor(
        `document.querySelector('[data-views-prop-key]')?.value === 'status'`,
        { timeout: 5000, message: '属性键筛选已设为 status' }
      )
      eq(
        await ctx.cdp.eval(`document.querySelector('[data-views-prop-value]')?.value ?? null`),
        '完成',
        '属性值筛选用的是刚输入的值'
      )
      await ctx.cdp.waitFor(
        `[...document.querySelectorAll('[data-views-row]')].map((el) => el.dataset.noteId).join(',') === ${JSON.stringify(a.id)}`,
        { timeout: 8000, message: '表格只剩匹配的那篇' }
      )
      includes(readNote(ctx, a.id), 'status: 完成', '跳转前已把改动落盘')
      includes(readNote(ctx, b.id), 'status: 待办', '没有误改另一篇')

      // 收尾:清掉属性筛选并回到主笔记,不给后续分组留会话状态
      await clickEl(ctx, '[data-views-clear]')
      await ctx.ensureMainNote()
    }
  }
]

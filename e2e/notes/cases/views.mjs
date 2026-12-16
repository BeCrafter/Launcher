// 聚合视图:表格 / 看板。
//
// 数据只来自 frontmatter 顶层的单行标量属性(如 status)。用例直接写文件造属性,
// 靠文件监听推进列表;每个用例都从「视图」入口开始并显式选页签,不依赖前序用例。
//
// 看板拖动走真实鼠标事件(pointerdown → pointermove → pointerup),断言最终落盘:
//   · 只改属性行,同文件的未知键 / 注释 / updated 逐字节保留;
//   · 拖到「未设置」删除该键;
//   · 无法解析的现有值拒绝写入,卡片回原位。

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { eq, includes, ok } from '../lib/assert.mjs'
import { BASIC } from '../lib/fixtures.mjs'
import { sleep } from '../lib/cdp.mjs'

function notesDir(ctx) {
  return join(ctx.profileDir, 'notes')
}

function notePath(ctx, id) {
  return join(notesDir(ctx), `${id}.md`)
}

/** 直接写一篇笔记(自动建父目录);文件监听会把新笔记推给视图 */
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

function tagOf(tag) {
  return tag.replace(/^#/, '').normalize('NFC').toLowerCase()
}

async function openViews(ctx) {
  await ctx.cdp.eval(`document.querySelector('[data-rail-views]')?.click()`)
  await ctx.cdp.waitFor(`document.querySelector('[data-views-page]') !== null`, {
    timeout: 8000,
    message: '聚合视图打开'
  })
}

async function selectTab(ctx, tab) {
  await ctx.cdp.eval(
    `document.querySelector('[data-views-tab=${JSON.stringify(tab)}]')?.click()`
  )
  await ctx.cdp.waitFor(
    `document.querySelector('[data-views-tab=${JSON.stringify(tab)}]')?.dataset.active === 'true'`,
    { timeout: 5000, message: `页签切到 ${tab}` }
  )
  await ctx.cdp.waitFor(
    tab === 'table'
      ? `document.querySelector('[data-views-table]') !== null`
      : `document.querySelector('[data-kanban]') !== null || document.querySelector('[data-kanban-no-props]') !== null`,
    { timeout: 5000, message: `${tab} 视图渲染` }
  )
}

async function setSelect(ctx, selector, value) {
  const found = await ctx.cdp.eval(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)})
    if (el === null) return false
    el.value = ${JSON.stringify(value)}
    el.dispatchEvent(new Event('change', { bubbles: true }))
    return true
  })()`)
  ok(found === true, `找到下拉框 ${selector}`)
  await sleep(150)
}

/** 搜索框是受控 input:走原生 value setter + input 事件,才进 React 的 onChange */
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
  await sleep(150)
}

async function waitTagOption(ctx, tag) {
  const key = tagOf(tag)
  await ctx.cdp.waitFor(
    `[...document.querySelectorAll('[data-views-tag] option')].some((o) => o.value === ${JSON.stringify(key)})`,
    { timeout: 10_000, message: `标签筛选里出现 ${tag}` }
  )
}

/** 只保留带某个标签的笔记:视图用例的断言不依赖库里其它笔记 */
async function filterToTag(ctx, tag) {
  await waitTagOption(ctx, tag)
  await setSelect(ctx, '[data-views-tag]', tagOf(tag))
}

/** 表格排序归位;已是目标状态就不点(同键再点会反向) */
async function ensureSort(ctx, key, dir) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const current = await ctx.cdp.json(`(() => {
      const el = document.querySelector('[data-views-table]')
      return el === null ? null : { key: el.dataset.sortKey, dir: el.dataset.sortDir }
    })()`)
    if (current === null) return
    if (current.key === key && current.dir === dir) return
    await ctx.cdp.eval(
      `document.querySelector('[data-views-sort=${JSON.stringify(key)}] button')?.click()`
    )
    await sleep(100)
  }
  ok(false, `表格排序归位到 ${key} ${dir}`)
}

/**
 * 视图状态现在活在 store 里,不随组件卸载重置 —— 同一个 E2E 进程里前一条用例
 * 的筛选 / 排序 / 分组 / 滚动会带进下一条。每条视图用例先回到确定起点。
 */
async function resetViews(ctx, tab = 'table') {
  await openViews(ctx)
  await ctx.cdp.eval(`document.querySelector('[data-views-clear]')?.click()`)
  await sleep(100)
  await selectTab(ctx, tab)
  if (tab === 'table') {
    await ensureSort(ctx, 'updated', 'desc')
  } else {
    const hasStatus = await ctx.cdp.eval(
      `[...document.querySelectorAll('[data-kanban-group-by] option')].some((o) => o.value === 'status')`
    )
    if (hasStatus) await setSelect(ctx, '[data-kanban-group-by]', 'status')
  }
  await ctx.cdp.eval(`(() => {
    const table = document.querySelector('.notes-table-wrap')
    if (table !== null) { table.scrollTop = 0; table.scrollLeft = 0 }
    const board = document.querySelector('.notes-kanban-board')
    if (board !== null) board.scrollLeft = 0
    for (const cards of document.querySelectorAll('.notes-kanban-cards')) cards.scrollTop = 0
  })()`)
  await sleep(100)
}

async function backInfo(ctx) {
  return ctx.cdp.json(`(() => {
    const el = document.querySelector('[data-doc-back]')
    return el === null
      ? null
      : {
          kind: el.dataset.docBackKind ?? '',
          title: el.getAttribute('title') ?? '',
          text: el.textContent?.trim() ?? ''
        }
  })()`)
}

/** 真实鼠标在原位按下/松开卡片(不跨 4px 阈值 = 点击) */
async function clickCard(ctx, noteId) {
  const card = await ctx.cdp.json(`(() => {
    const el = document.querySelector('[data-kanban-card][data-note-id=${JSON.stringify(noteId)}]')
    if (el === null) return null
    const r = el.getBoundingClientRect()
    return {
      x: r.x + r.width / 2,
      y: r.y + Math.min(r.height / 2, 30),
      visible: r.right > 0 && r.left < window.innerWidth && r.bottom > 0 && r.top < window.innerHeight
    }
  })()`)
  ok(card !== null && card.visible === true, `卡片 ${noteId} 在当前视口内`)
  await ctx.cdp.mouse('mousePressed', card.x, card.y, { buttons: 1 })
  await sleep(60)
  await ctx.cdp.mouse('mouseReleased', card.x, card.y, { buttons: 0 })
}

/** 把卡片按住并移到指定坐标,保持按住(用于断言拖动中的反馈) */
async function dragCardHold(ctx, noteId, x, y) {
  const card = await ctx.cdp.json(`(() => {
    const el = document.querySelector('[data-kanban-card][data-note-id=${JSON.stringify(noteId)}]')
    if (el === null) return null
    const r = el.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + Math.min(r.height / 2, 30) }
  })()`)
  ok(card !== null, `找到要拖的卡片 ${noteId}`)
  await ctx.cdp.mouse('mousePressed', card.x, card.y, { buttons: 1 })
  await sleep(60)
  await ctx.cdp.mouse('mouseMoved', card.x + 10, card.y + 10, { buttons: 1 })
  await sleep(60)
  await ctx.cdp.mouse('mouseMoved', x, y, { buttons: 1 })
  await sleep(150)
}

async function rowIds(ctx) {
  return ctx.cdp.json(
    `[...document.querySelectorAll('[data-views-row]')].map((el) => el.dataset.noteId)`
  )
}

async function waitRows(ctx, ids, message) {
  await ctx.cdp.waitFor(
    `[...document.querySelectorAll('[data-views-row]')].map((el) => el.dataset.noteId).join(',') === ${JSON.stringify(
      ids.join(',')
    )}`,
    { timeout: 10_000, message }
  )
}

async function columnValues(ctx) {
  return ctx.cdp.json(
    `[...document.querySelectorAll('.notes-kanban-col')].map((el) =>
      el.hasAttribute('data-kanban-unsorted') ? null : (el.dataset.kanbanColumn ?? null))`
  )
}

async function columnCounts(ctx) {
  return ctx.cdp.json(
    `[...document.querySelectorAll('.notes-kanban-col')].map((el) =>
      el.querySelectorAll('[data-kanban-card]').length)`
  )
}

async function waitCardIn(ctx, noteId, column, message) {
  const selector =
    column === null
      ? `[data-kanban-unsorted] [data-kanban-card][data-note-id=${JSON.stringify(noteId)}]`
      : `[data-kanban-column=${JSON.stringify(column)}] [data-kanban-card][data-note-id=${JSON.stringify(noteId)}]`
  await ctx.cdp.waitFor(`document.querySelector(${JSON.stringify(selector)}) !== null`, {
    timeout: 10_000,
    message
  })
}

/** 用真实鼠标把卡片拖进某一列;column 为 null 表示「未设置」 */
async function dragCardTo(ctx, noteId, column) {
  const card = await ctx.cdp.json(`(() => {
    const el = document.querySelector('[data-kanban-card][data-note-id=${JSON.stringify(noteId)}]')
    if (el === null) return null
    el.scrollIntoView({ block: 'center' })
    const r = el.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + Math.min(r.height / 2, 40) }
  })()`)
  ok(card !== null, `找到要拖的卡片 ${noteId}`)
  const targetSelector =
    column === null ? '[data-kanban-unsorted]' : `[data-kanban-column=${JSON.stringify(column)}]`
  const target = await ctx.cdp.json(`(() => {
    const el = document.querySelector(${JSON.stringify(targetSelector)})
    if (el === null) return null
    const r = el.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + Math.min(r.height * 0.6, 120) }
  })()`)
  ok(target !== null, `找到目标列 ${column ?? '未设置'}`)

  await ctx.cdp.mouse('mousePressed', card.x, card.y, { buttons: 1 })
  await sleep(60)
  // 先跨过 4px 阈值,再分几步移到目标列,让 pointermove 有机会算出落点
  await ctx.cdp.mouse('mouseMoved', card.x + 10, card.y + 10, { buttons: 1 })
  await sleep(60)
  for (let step = 1; step <= 6; step += 1) {
    await ctx.cdp.mouse(
      'mouseMoved',
      card.x + ((target.x - card.x) * step) / 6,
      card.y + ((target.y - card.y) * step) / 6,
      { buttons: 1 }
    )
    await sleep(40)
  }
  await sleep(120)
  await ctx.cdp.mouse('mouseReleased', target.x, target.y, { buttons: 0 })
  await sleep(200)
}

async function waitFile(ctx, id, predicate, message, timeout = 10_000) {
  await ctx.waitForNode(() => predicate(readNote(ctx, id)), message, { timeout })
}

export default [
  {
    id: 'views/empty-no-properties',
    area: 'views',
    title: '全库没有属性时:表格仍显示基础列,看板给出「还没有属性」的空态而不是空列',
    tags: ['views'],
    fixture: BASIC,
    async run(ctx) {
      // 这条用例放在最前:它依赖「整个隔离 profile 里还没有自定义属性」
      await openViews(ctx)
      await selectTab(ctx, 'table')
      eq(
        await ctx.cdp.eval(
          `[...document.querySelectorAll('[data-views-sort]')].filter((el) => el.dataset.viewsSort.startsWith('prop:')).length`
        ),
        0,
        '没有属性就没有属性列'
      )
      eq(
        await ctx.cdp.eval(`document.querySelector('[data-views-sort="title"]') !== null`),
        true,
        '表格仍有基础列'
      )

      await selectTab(ctx, 'kanban')
      eq(
        await ctx.cdp.eval(`document.querySelector('[data-kanban-no-props]') !== null`),
        true,
        '看板给出无属性空态'
      )
      eq(
        await ctx.cdp.eval(`document.querySelector('[data-kanban]') === null`),
        true,
        '无属性时不渲染空列'
      )
    }
  },
  {
    id: 'views/rail-entry-table',
    area: 'views',
    title:
      '底栏「视图」入口打开表格页:属性列来自 frontmatter 顶层标量;页签可切看板,关闭再进仍停在看板,最后切回表格',
    tags: ['views'],
    fixture: BASIC,
    async run(ctx) {
      const tag = '视图入口'
      const ids = ['视图入口/待办', '视图入口/进行中', '视图入口/完成']
      for (const id of ids) removeNote(ctx, id)
      writeNote(
        ctx,
        ids[0],
        '---\ntitle: 入口-待办\nstatus: 待办\npriority: high\ntags:\n  - 视图入口\n---\n正文\n'
      )
      writeNote(
        ctx,
        ids[1],
        '---\ntitle: 入口-进行中\nstatus: 进行中\npriority: low\ntags:\n  - 视图入口\n---\n正文\n'
      )
      writeNote(
        ctx,
        ids[2],
        '---\ntitle: 入口-完成\nstatus: 已完成\npriority: high\ntags:\n  - 视图入口\n---\n正文\n'
      )

      // 入口按钮存在且未按下;点开后变成按下态
      eq(
        await ctx.cdp.eval(`document.querySelector('[data-rail-views]') !== null`),
        true,
        '左栏底栏有「视图」入口'
      )
      eq(
        await ctx.cdp.eval(
          `document.querySelector('[data-rail-views]')?.getAttribute('aria-pressed')`
        ),
        'false',
        '未打开时 aria-pressed 为 false'
      )
      await openViews(ctx)
      eq(
        await ctx.cdp.eval(
          `document.querySelector('[data-rail-views]')?.getAttribute('aria-pressed')`
        ),
        'true',
        '打开后入口是按下态'
      )

      await resetViews(ctx, 'table')
      await filterToTag(ctx, tag)
      await waitRows(ctx, ids, '表格列出带标签的笔记')
      eq(
        await ctx.cdp.eval(
          `document.querySelector('[data-views-sort="prop:status"]') !== null && document.querySelector('[data-views-sort="prop:priority"]') !== null`
        ),
        true,
        '表头出现 status / priority 属性列'
      )
      eq(
        await ctx.cdp.eval(
          `document.querySelector('[data-views-sort="prop:status"]')?.textContent?.trim() ?? ''`
        ),
        'status',
        '属性列的表头就是键名'
      )

      // 切到看板;从目录点开一篇笔记关闭视图,再进时页签仍是看板
      await selectTab(ctx, 'kanban')
      await ctx.ensureMainNote()
      await ctx.cdp.waitFor(`document.querySelector('[data-views-page]') === null`, {
        timeout: 5000,
        message: '从目录打开笔记后视图收起'
      })
      await openViews(ctx)
      eq(
        await ctx.cdp.eval(`document.querySelector('[data-kanban]') !== null`),
        true,
        '重新进入仍停留在看板页签'
      )
      eq(
        await ctx.cdp.eval(
          `document.querySelector('[data-views-tab="kanban"]')?.dataset.active`
        ),
        'true',
        '看板页签处于选中态'
      )

      // 收尾切回表格,避免给后续用例留下看板页签
      await selectTab(ctx, 'table')
      eq(
        await ctx.cdp.eval(`document.querySelector('[data-views-table]') !== null`),
        true,
        '切回表格'
      )
    }
  },
  {
    id: 'views/table-filter-sort-open',
    area: 'views',
    title:
      '表格按标题 / 更新时间排序(再点反向、缺失值最后)、按属性值筛选;点行打开编辑器且视图收起;从日历进笔记后视图不残留',
    tags: ['views'],
    fixture: BASIC,
    async run(ctx) {
      const tag = '视图排序'
      const alpha = '视图排序/Alpha'
      const beta = '视图排序/Beta'
      const gamma = '视图排序/Gamma'
      for (const id of [alpha, beta, gamma]) removeNote(ctx, id)
      writeNote(
        ctx,
        alpha,
        `---\ntitle: Alpha\nstatus: 进行中\nupdated: 2026-01-01T09:00:00+08:00\ntags:\n  - ${tag}\n---\nAlpha 正文\n`
      )
      writeNote(
        ctx,
        beta,
        `---\ntitle: Beta\nstatus: 待办\nupdated: 2026-03-01T09:00:00+08:00\ntags:\n  - ${tag}\n---\nBeta 正文\n`
      )
      writeNote(
        ctx,
        gamma,
        `---\ntitle: Gamma\nstatus: 待办\nupdated: 2026-02-01T09:00:00+08:00\ntags:\n  - ${tag}\n---\nGamma 正文\n`
      )

      await resetViews(ctx, 'table')
      await filterToTag(ctx, tag)
      // 默认按更新时间倒序:Beta(3 月) → Gamma(2 月) → Alpha(1 月)
      await waitRows(ctx, [beta, gamma, alpha], '表格列出三篇笔记')

      // 按标题:第一次点 = 升序,再点 = 降序
      await ctx.cdp.eval(`document.querySelector('[data-views-sort="title"] button')?.click()`)
      await waitRows(ctx, [alpha, beta, gamma], '标题升序 Alpha / Beta / Gamma')
      eq(
        await ctx.cdp.eval(
          `document.querySelector('[data-views-table]')?.dataset.sortDir ?? null`
        ),
        'asc',
        '表格标出升序'
      )
      await ctx.cdp.eval(`document.querySelector('[data-views-sort="title"] button')?.click()`)
      await waitRows(ctx, [gamma, beta, alpha], '再点标题改为降序')
      eq(
        await ctx.cdp.eval(
          `document.querySelector('[data-views-sort="title"]')?.dataset.sortDir ?? null`
        ),
        'desc',
        '标题列表头标出降序'
      )

      // 按更新时间:新键默认降序 → Beta / Gamma / Alpha
      await ctx.cdp.eval(`document.querySelector('[data-views-sort="updated"] button')?.click()`)
      await waitRows(ctx, [beta, gamma, alpha], '按更新时间降序')

      // 属性筛选:status = 进行中 只剩 Alpha
      await setSelect(ctx, '[data-views-prop-key]', 'status')
      await ctx.cdp.waitFor(
        `document.querySelector('[data-views-prop-value]')?.disabled === false`,
        { message: '选属性键后值下拉可用' }
      )
      await setSelect(ctx, '[data-views-prop-value]', '进行中')
      await waitRows(ctx, [alpha], '属性值筛选只剩 Alpha')
      await setSelect(ctx, '[data-views-prop-key]', '')
      await ctx.cdp.waitFor(
        `document.querySelector('[data-views-prop-value]')?.disabled === true`,
        { message: '清空属性键后值下拉禁用' }
      )
      await waitRows(ctx, [beta, gamma, alpha], '清掉属性筛选后恢复三篇')

      // 点行打开编辑器;视图与日历都不残留
      await ctx.cdp.eval(
        `document.querySelector('[data-views-row][data-note-id=${JSON.stringify(beta)}]')?.click()`
      )
      await ctx.cdp.waitFor(`document.querySelector('.notes-title')?.value === 'Beta'`, {
        timeout: 10_000,
        message: '点行打开 Beta'
      })
      eq(
        await ctx.cdp.eval(`document.querySelector('[data-views-page]') === null`),
        true,
        '打开笔记后聚合视图收起'
      )
      const back = await backInfo(ctx)
      eq(back?.kind ?? null, 'views', '从表格打开时带视图来源')
      includes(back?.title ?? '', '表格', '返回按钮指向表格')
      includes(back?.title ?? '', 'Esc', '返回按钮提示 Esc')
      includes(await ctx.body(), 'Beta 正文', '编辑器里是这篇的正文')

      // 从日历入口进:视图先打开,再点日历 → 视图让位;再点目录里的笔记 → 编辑器
      await openViews(ctx)
      await ctx.cdp.eval(`document.querySelector('[data-rail-calendar]')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('[data-calendar]') !== null`, {
        message: '从视图进日历'
      })
      eq(
        await ctx.cdp.eval(`document.querySelector('[data-views-page]') === null`),
        true,
        '日历打开后视图不残留'
      )
      await ctx.ensureMainNote()
      eq(
        await ctx.cdp.eval(
          `document.querySelector('[data-views-page]') === null && document.querySelector('[data-calendar]') === null`
        ),
        true,
        '从日历打开笔记后两个聚合页都不残留'
      )
    }
  },
  {
    id: 'views/kanban-groups',
    area: 'views',
    title: '看板按 status 分组:已知状态固定顺序、卡片数正确、未设置最后;切换分组字段后列随属性变化',
    tags: ['views'],
    fixture: BASIC,
    async run(ctx) {
      const tag = '视图看板'
      const notes = [
        ['视图看板/待办一', '待办', 'high'],
        ['视图看板/待办二', '待办', 'high'],
        ['视图看板/进行中', '进行中', 'low'],
        ['视图看板/完成', '已完成', 'low'],
        ['视图看板/无状态', null, null]
      ]
      for (const [id] of notes) removeNote(ctx, id)
      for (const [id, status, priority] of notes) {
        const lines = ['---', `title: ${id.split('/')[1]}`, 'tags:', `  - ${tag}`]
        if (status !== null) lines.push(`status: ${status}`)
        if (priority !== null) lines.push(`priority: ${priority}`)
        lines.push('---', '正文')
        if (id === '视图看板/待办一') lines.push('- [x] 已完成', '- [ ] 未完成')
        lines.push('')
        writeNote(ctx, id, lines.join('\n'))
      }

      await resetViews(ctx, 'kanban')
      await filterToTag(ctx, tag)
      await ctx.cdp.waitFor(
        `document.querySelectorAll('.notes-kanban-col').length === 4`,
        { timeout: 10_000, message: '看板排出四列' }
      )
      eq(
        await columnValues(ctx),
        ['待办', '进行中', '已完成', null],
        '已知状态按固定业务顺序,未设置最后'
      )
      eq(await columnCounts(ctx), [2, 1, 1, 1], '每列卡片数正确')
      eq(
        await ctx.cdp.eval(
          `document.querySelector('[data-kanban-card][data-note-id="视图看板/待办一"] [data-kanban-card-tasks]')?.textContent?.trim() ?? null`
        ),
        '1/2',
        '卡片显示任务完成进度'
      )

      // 切换分组字段:priority 只有 high / low,没有 priority 的那张落到未设置
      await setSelect(ctx, '[data-kanban-group-by]', 'priority')
      await ctx.cdp.waitFor(
        `document.querySelectorAll('.notes-kanban-col').length === 3`,
        { timeout: 5000, message: '按 priority 重新分列' }
      )
      eq(await columnValues(ctx), ['high', 'low', null], '列换成 priority 的值,未设置最后')
      eq(await columnCounts(ctx), [2, 2, 1], 'priority 列卡片数正确')
    }
  },
  {
    id: 'views/kanban-drag-writes-status',
    area: 'views',
    title:
      '看板拖动写回 frontmatter:待办 → 进行中只改 status 行,未知键 / 注释 / updated 不变;再拖到「未设置」删除该键',
    tags: ['views'],
    fixture: BASIC,
    async run(ctx) {
      const tag = '视图拖拽'
      const card = '视图拖拽/卡片'
      const doing = '视图拖拽/进行中'
      const none = '视图拖拽/未设置'
      for (const id of [card, doing, none]) removeNote(ctx, id)
      writeNote(
        ctx,
        card,
        `---\ntitle: 卡片\nstatus: 待办 # 状态说明\nupdated: 2026-02-02T09:00:00+08:00\ncustom: keep\n# 注释也留着\ntags:\n  - ${tag}\n---\n卡片正文\n`
      )
      writeNote(
        ctx,
        doing,
        `---\ntitle: 进行中的另一张\nstatus: 进行中\ntags:\n  - ${tag}\n---\n正文\n`
      )
      writeNote(ctx, none, `---\ntitle: 没有状态的一张\ntags:\n  - ${tag}\n---\n正文\n`)

      await resetViews(ctx, 'kanban')
      await filterToTag(ctx, tag)
      await waitCardIn(ctx, card, '待办', '卡片先落在「待办」列')

      await dragCardTo(ctx, card, '进行中')
      await waitFile(
        ctx,
        card,
        (raw) => /(^|\n)status: 进行中( |\n|$)/.test(raw),
        '拖动后磁盘上的 status 变成进行中'
      )
      const afterMove = readNote(ctx, card)
      includes(afterMove, 'updated: 2026-02-02T09:00:00+08:00', '拖动不移动 updated')
      includes(afterMove, 'custom: keep', '未知键逐字节保留')
      includes(afterMove, '# 注释也留着', '注释逐字节保留')
      includes(afterMove, 'status: 进行中 # 状态说明', '行尾注释跟着属性行保留')
      ok(!/(^|\n)status: 待办(\n|$)/.test(afterMove), '旧值已被替换而不是追加一行')
      await waitCardIn(ctx, card, '进行中', '卡片落到「进行中」列')

      // 拖到「未设置」= 删除 status 键
      await dragCardTo(ctx, card, null)
      await waitFile(
        ctx,
        card,
        (raw) => !/(^|\n)status:/.test(raw),
        '拖到未设置后 status 行被删除'
      )
      const afterClear = readNote(ctx, card)
      includes(afterClear, 'custom: keep', '删除 status 不影响其它键')
      includes(afterClear, '# 注释也留着', '删除 status 不影响注释')
      includes(afterClear, 'updated: 2026-02-02T09:00:00+08:00', '删除 status 也不移动 updated')
      await waitCardIn(ctx, card, null, '卡片落到「未设置」列')
    }
  },
  {
    id: 'views/kanban-invalid-frontmatter-reverts',
    area: 'views',
    title: '现有属性值无法解析(flow 集合)时拖动被拒绝:提示失败、卡片回原列、磁盘内容一字不改',
    tags: ['views'],
    fixture: BASIC,
    async run(ctx) {
      const tag = '视图坏值'
      const bad = '视图坏值/flow'
      const good = '视图坏值/进行中'
      for (const id of [bad, good]) removeNote(ctx, id)
      writeNote(
        ctx,
        bad,
        `---\ntitle: flow 值\nstatus: [待办, 进行中]\ntags:\n  - ${tag}\n---\n正文\n`
      )
      writeNote(
        ctx,
        good,
        `---\ntitle: 正常的一张\nstatus: 进行中\ntags:\n  - ${tag}\n---\n正文\n`
      )
      const before = readNote(ctx, bad)

      await resetViews(ctx, 'kanban')
      await filterToTag(ctx, tag)
      // flow 集合读不出来 → 卡片在「未设置」
      await waitCardIn(ctx, bad, null, 'flow 值的卡片落在「未设置」')

      await dragCardTo(ctx, bad, '进行中')
      await ctx.cdp.waitFor(`document.querySelector('#toast.show') !== null`, {
        timeout: 8000,
        message: '写入失败时出现提示'
      })
      await waitCardIn(ctx, bad, null, '失败后卡片回到「未设置」')
      eq(readNote(ctx, bad), before, '无法解析的 frontmatter 一字不改')
    }
  },
  {
    id: 'views/return-table-restores-state',
    area: 'views',
    title:
      '从表格打开笔记:标题旁出现「返回表格」;Esc 回到表格,标签筛选 / 标题升序 / 横纵滚动位置全部恢复',
    tags: ['views'],
    fixture: BASIC,
    async run(ctx) {
      const tag = '视图表格返回'
      const props = [
        'status',
        'owner',
        'priority',
        'area',
        'phase',
        'risk',
        'customer',
        'score',
        'team',
        'channel'
      ]
      const ids = []
      for (let i = 0; i < 24; i += 1) {
        const title = `T${String(i).padStart(2, '0')}`
        const id = `视图表格返回/${title}`
        ids.push(id)
        removeNote(ctx, id)
        writeNote(
          ctx,
          id,
          [
            '---',
            `title: ${title}`,
            ...props.map((key) => `${key}: v${i % 3}`),
            'tags:',
            `  - ${tag}`,
            '---',
            '正文',
            ''
          ].join('\n')
        )
      }

      await resetViews(ctx, 'table')
      await filterToTag(ctx, tag)
      // 标题升序,行顺序完全确定
      await ctx.cdp.eval(`document.querySelector('[data-views-sort="title"] button')?.click()`)
      await waitRows(ctx, ids, '表格列出 24 篇并按标题升序')

      await ctx.cdp.eval(`(() => {
        const el = document.querySelector('.notes-table-wrap')
        el.scrollTop = el.scrollHeight
        el.scrollLeft = el.scrollWidth
      })()`)
      await sleep(250)
      const baseline = await ctx.cdp.json(`(() => {
        const el = document.querySelector('.notes-table-wrap')
        return { top: el.scrollTop, left: el.scrollLeft }
      })()`)
      ok(baseline.top > 40, `表格纵向可滚动(实际 ${baseline.top})`)
      ok(baseline.left > 20, `表格横向可滚动(实际 ${baseline.left})`)

      const opened = ids[12]
      await ctx.cdp.eval(
        `document.querySelector('[data-views-row][data-note-id=${JSON.stringify(opened)}]')?.click()`
      )
      await ctx.cdp.waitFor(`document.querySelector('.notes-title')?.value === 'T12'`, {
        timeout: 10_000,
        message: '点行打开 T12'
      })
      const back = await backInfo(ctx)
      eq(back?.kind ?? null, 'views', '表格打开带视图来源')
      includes(back?.title ?? '', '表格', '返回按钮指向表格')
      includes(back?.title ?? '', 'Esc', '返回按钮提示 Esc')
      eq(
        await ctx.cdp.eval(`document.querySelector('[data-views-page]') === null`),
        true,
        '打开笔记后聚合视图收起'
      )

      await ctx.cdp.eval(`document.querySelector('.cm-content')?.focus()`)
      await ctx.cdp.key('Escape', 'Escape', 27)
      await ctx.cdp.waitFor(
        `document.querySelector('[data-views-page]') !== null &&
         document.querySelector('[data-views-tab="table"]')?.dataset.active === 'true'`,
        { timeout: 8000, message: 'Esc 回到表格页签' }
      )
      await waitRows(ctx, ids, '返回后行集合与顺序不变')
      eq(
        await ctx.cdp.eval(`document.querySelector('[data-views-tag]')?.value ?? null`),
        tagOf(tag),
        '返回后标签筛选仍在'
      )
      eq(
        await ctx.cdp.json(`(() => {
          const el = document.querySelector('[data-views-table]')
          return { key: el?.dataset.sortKey ?? null, dir: el?.dataset.sortDir ?? null }
        })()`),
        { key: 'title', dir: 'asc' },
        '返回后仍是标题升序'
      )
      await ctx.cdp.waitFor(
        `(() => {
          const el = document.querySelector('.notes-table-wrap')
          return el !== null &&
            Math.abs(el.scrollTop - ${baseline.top}) <= 1 &&
            Math.abs(el.scrollLeft - ${baseline.left}) <= 1
        })()`,
        { timeout: 5000, message: '返回后表格横纵滚动位置恢复' }
      )
      eq(
        await ctx.cdp.eval(`document.querySelector('[data-views-clear]') !== null`),
        true,
        '返回后筛选仍在,清除按钮可见'
      )

      // 从普通目录打开笔记(没有返回来源),再从底栏重进:视图状态一直记住
      await ctx.ensureMainNote()
      await ctx.cdp.waitFor(`document.querySelector('[data-views-page]') === null`, {
        timeout: 5000,
        message: '目录打开笔记后视图收起'
      })
      await openViews(ctx)
      await ctx.cdp.waitFor(
        `document.querySelector('[data-views-tab="table"]')?.dataset.active === 'true'`,
        { timeout: 5000, message: '底栏重进仍是表格页签' }
      )
      eq(
        await ctx.cdp.eval(`document.querySelector('[data-views-tag]')?.value ?? null`),
        tagOf(tag),
        '底栏重进仍保留标签筛选'
      )
      eq(
        await ctx.cdp.json(`(() => {
          const el = document.querySelector('[data-views-table]')
          return { key: el?.dataset.sortKey ?? null, dir: el?.dataset.sortDir ?? null }
        })()`),
        { key: 'title', dir: 'asc' },
        '底栏重进仍保留排序'
      )
      await ctx.cdp.waitFor(
        `(() => {
          const el = document.querySelector('.notes-table-wrap')
          return el !== null &&
            Math.abs(el.scrollTop - ${baseline.top}) <= 1 &&
            Math.abs(el.scrollLeft - ${baseline.left}) <= 1
        })()`,
        { timeout: 5000, message: '底栏重进仍保留滚动位置' }
      )
    }
  },
  {
    id: 'views/return-kanban-restores-state',
    area: 'views',
    title:
      '从看板打开笔记:标题旁出现「返回看板」;点返回 / Esc 都恢复分组字段、标签筛选、板面横向与列纵向滚动',
    tags: ['views'],
    fixture: BASIC,
    async run(ctx) {
      const tag = '视图看板返回'
      const card = '看板返回/C05'
      const owners = ['A', 'B', 'C', 'D', 'E', 'F']
      const ids = []
      for (const owner of owners) {
        const count = owner === 'C' ? 14 : 1
        for (let i = 0; i < count; i += 1) {
          const title = `${owner}${String(i).padStart(2, '0')}`
          const id = `看板返回/${title}`
          ids.push(id)
          removeNote(ctx, id)
          writeNote(
            ctx,
            id,
            [
              '---',
              `title: ${title}`,
              `owner: ${owner}`,
              'tags:',
              `  - ${tag}`,
              '---',
              '正文',
              ''
            ].join('\n')
          )
        }
      }

      await openViews(ctx)
      await waitTagOption(ctx, tag)
      await resetViews(ctx, 'kanban')
      await setSelect(ctx, '[data-kanban-group-by]', 'owner')
      await filterToTag(ctx, tag)
      await ctx.cdp.waitFor(
        `document.querySelectorAll('.notes-kanban-col').length === 7`,
        { timeout: 10_000, message: '按 owner 排出 6 列 + 未设置' }
      )
      await waitCardIn(ctx, card, 'C', '卡片在 owner=C 列')

      await ctx.cdp.eval(`(() => {
        const board = document.querySelector('.notes-kanban-board')
        board.scrollLeft = 300
        const cards = document.querySelector('[data-kanban-column="C"] .notes-kanban-cards')
        cards.scrollTop = 200
      })()`)
      await sleep(250)
      const baseline = await ctx.cdp.json(`(() => {
        const board = document.querySelector('.notes-kanban-board')
        const cards = document.querySelector('[data-kanban-column="C"] .notes-kanban-cards')
        return { left: board.scrollLeft, top: cards.scrollTop }
      })()`)
      ok(baseline.left > 100, `看板横向可滚动(实际 ${baseline.left})`)
      ok(baseline.top > 50, `列内纵向可滚动(实际 ${baseline.top})`)

      // 真实鼠标按下 / 松开卡片(不跨阈值)= 打开笔记
      await clickCard(ctx, card)
      await ctx.cdp.waitFor(`document.querySelector('.notes-title')?.value === 'C05'`, {
        timeout: 10_000,
        message: '点卡片打开 C05'
      })
      const back = await backInfo(ctx)
      eq(back?.kind ?? null, 'views', '看板打开带视图来源')
      includes(back?.title ?? '', '看板', '返回按钮指向看板')
      includes(back?.title ?? '', 'Esc', '返回按钮提示 Esc')

      // 点返回按钮
      await ctx.cdp.eval(`document.querySelector('[data-doc-back]')?.click()`)
      await ctx.cdp.waitFor(
        `document.querySelector('[data-views-page]') !== null &&
         document.querySelector('[data-views-tab="kanban"]')?.dataset.active === 'true'`,
        { timeout: 8000, message: '返回按钮回到看板页签' }
      )
      await ctx.cdp.waitFor(
        `document.querySelector('[data-kanban-group-by]')?.value === 'owner' &&
         document.querySelector('[data-views-tag]')?.value === ${JSON.stringify(tagOf(tag))}`,
        { timeout: 5000, message: '返回后分组字段与标签筛选仍在' }
      )
      await ctx.cdp.waitFor(
        `(() => {
          const board = document.querySelector('.notes-kanban-board')
          const cards = document.querySelector('[data-kanban-column="C"] .notes-kanban-cards')
          return board !== null && cards !== null &&
            Math.abs(board.scrollLeft - ${baseline.left}) <= 1 &&
            Math.abs(cards.scrollTop - ${baseline.top}) <= 1
        })()`,
        { timeout: 5000, message: '返回后看板横纵滚动位置恢复' }
      )

      // 聚焦卡片 + Enter 再打开一次,Esc 也能返回
      await ctx.cdp.eval(
        `document.querySelector('[data-kanban-card][data-note-id=${JSON.stringify(card)}]')?.focus()`
      )
      await ctx.cdp.key('Enter', 'Enter', 13)
      await ctx.cdp.waitFor(`document.querySelector('.notes-title')?.value === 'C05'`, {
        timeout: 10_000,
        message: '卡片 Enter 打开 C05'
      })
      eq((await backInfo(ctx))?.kind ?? null, 'views', '键盘打开仍带视图来源')
      await ctx.cdp.eval(`document.querySelector('.cm-content')?.focus()`)
      await ctx.cdp.key('Escape', 'Escape', 27)
      await ctx.cdp.waitFor(
        `document.querySelector('[data-views-page]') !== null &&
         document.querySelector('[data-kanban-group-by]')?.value === 'owner'`,
        { timeout: 8000, message: 'Esc 回到看板且分组未变' }
      )
    }
  },
  {
    id: 'views/kanban-unsorted-feedback',
    area: 'views',
    title:
      '看板始终有「未设置」列;同列拖动不显示落点线 / 幽灵提示「无变化」且文件不变;拖进未设置删除属性',
    tags: ['views'],
    fixture: BASIC,
    async run(ctx) {
      const tag = '视图未设置反馈'
      const card = '未设置反馈/待办一'
      const other = '未设置反馈/待办二'
      const doing = '未设置反馈/进行中'
      for (const id of [card, other, doing]) removeNote(ctx, id)
      writeNote(
        ctx,
        card,
        `---\ntitle: 待办一\nstatus: 待办\ncustom: keep\ntags:\n  - ${tag}\n---\n正文\n`
      )
      writeNote(
        ctx,
        other,
        `---\ntitle: 待办二\nstatus: 待办\ntags:\n  - ${tag}\n---\n正文\n`
      )
      writeNote(
        ctx,
        doing,
        `---\ntitle: 进行中\nstatus: 进行中\ntags:\n  - ${tag}\n---\n正文\n`
      )

      await resetViews(ctx, 'kanban')
      await filterToTag(ctx, tag)
      await ctx.cdp.waitFor(
        `document.querySelectorAll('.notes-kanban-col').length === 3`,
        { timeout: 10_000, message: '待办 / 进行中 / 未设置三列' }
      )
      eq(
        await columnValues(ctx),
        ['待办', '进行中', null],
        '所有卡片都有 status 时仍保留未设置列'
      )
      eq(await columnCounts(ctx), [2, 1, 0], '未设置列是空的')
      await waitCardIn(ctx, card, '待办', '卡片在待办列')

      // 同列拖动:没有落点线,幽灵提示无变化,松手不写文件
      const before = readNote(ctx, card)
      const point = await ctx.cdp.json(`(() => {
        const cards = document.querySelector('[data-kanban-column="待办"] .notes-kanban-cards')
        const r = cards.getBoundingClientRect()
        return { x: r.x + r.width / 2, y: r.y + Math.min(r.height - 10, 90) }
      })()`)
      await dragCardHold(ctx, card, point.x, point.y)
      eq(
        await ctx.cdp.eval(`document.querySelector('.notes-kanban-drop') === null`),
        true,
        '同列拖动不画落点线'
      )
      eq(
        await ctx.cdp.eval(`document.querySelector('.notes-kanban-col[data-drop="true"]') === null`),
        true,
        '同列拖动不点亮列'
      )
      eq(
        await ctx.cdp.eval(
          `document.querySelector('.notes-kanban-ghost-target')?.textContent?.trim() ?? null`
        ),
        '无变化',
        '幽灵提示这次拖动不会改变属性'
      )
      eq(
        await ctx.cdp.eval(
          `document.querySelector('[data-kanban-card][data-note-id=${JSON.stringify(card)}]')?.dataset.dragging ?? null`
        ),
        'true',
        '源卡片标出正在拖动'
      )
      await ctx.cdp.mouse('mouseReleased', point.x, point.y, { buttons: 0 })
      await sleep(300)
      eq(readNote(ctx, card), before, '同列松手后文件逐字节不变')
      await waitCardIn(ctx, card, '待办', '卡片仍在待办列')

      // 拖进未设置列:删除 status,其它键保留
      await dragCardTo(ctx, card, null)
      await waitFile(
        ctx,
        card,
        (raw) => !/(^|\n)status:/.test(raw),
        '拖到未设置后 status 行被删除'
      )
      includes(readNote(ctx, card), 'custom: keep', '删除 status 不影响其它键')
      await waitCardIn(ctx, card, null, '卡片落到未设置列')
      eq(await columnCounts(ctx), [1, 1, 1], '未设置列接住了卡片')
    }
  },
  {
    id: 'views/kanban-autoscroll',
    area: 'views',
    title:
      '看板拖动贴边自动滚动:右缘横向滚动后松手写入新列,列底部纵向滚动后拖到旁列并写入',
    tags: ['views'],
    fixture: BASIC,
    async run(ctx) {
      const tag = '视图贴边滚动'
      const movingA = '贴边滚动/A00'
      const movingC = '贴边滚动/C01'
      const owners = ['A', 'B', 'C', 'D', 'E', 'F']
      for (const owner of owners) {
        const count = owner === 'C' ? 14 : 1
        for (let i = 0; i < count; i += 1) {
          const title = `${owner}${String(i).padStart(2, '0')}`
          const id = `贴边滚动/${title}`
          removeNote(ctx, id)
          writeNote(
            ctx,
            id,
            [
              '---',
              `title: ${title}`,
              `owner: ${owner}`,
              'tags:',
              `  - ${tag}`,
              '---',
              '正文',
              ''
            ].join('\n')
          )
        }
      }

      await openViews(ctx)
      await waitTagOption(ctx, tag)
      await resetViews(ctx, 'kanban')
      await setSelect(ctx, '[data-kanban-group-by]', 'owner')
      await filterToTag(ctx, tag)
      await ctx.cdp.waitFor(
        `document.querySelectorAll('.notes-kanban-col').length === 7`,
        { timeout: 10_000, message: '按 owner 排出 6 列 + 未设置' }
      )
      await waitCardIn(ctx, movingA, 'A', '卡片在 owner=A 列')

      // 横向:按住 A 卡片贴住看板右缘,轮询 scrollLeft 增大
      const board = await ctx.cdp.json(`(() => {
        const r = document.querySelector('.notes-kanban-board').getBoundingClientRect()
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }
      })()`)
      await dragCardHold(ctx, movingA, board.right - 8, board.top + 100)
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-kanban-board').scrollLeft > 120`,
        { timeout: 8000, message: '拖到右缘后看板自动横向滚动' }
      )
      const horizontalTarget = await ctx.cdp.json(`(() => {
        const cols = [...document.querySelectorAll('.notes-kanban-col')]
          .filter((el) => el.dataset.kanbanColumn !== undefined)
        const visible = cols.filter((el) => {
          const r = el.getBoundingClientRect()
          return r.left >= 0 && r.right <= window.innerWidth
        })
        const el = visible.at(-1) ?? cols[0]
        const r = el.getBoundingClientRect()
        return {
          value: el.dataset.kanbanColumn ?? null,
          x: r.x + r.width / 2,
          y: r.y + Math.min(r.height / 2, 110)
        }
      })()`)
      ok(
        horizontalTarget.value !== null && horizontalTarget.value !== 'A',
        `自动滚动后落点是另一列(实际 ${horizontalTarget.value})`
      )
      await ctx.cdp.mouse('mouseMoved', horizontalTarget.x, horizontalTarget.y, { buttons: 1 })
      await sleep(150)
      await ctx.cdp.mouse('mouseReleased', horizontalTarget.x, horizontalTarget.y, { buttons: 0 })
      await waitFile(
        ctx,
        movingA,
        (raw) => raw.includes(`owner: ${horizontalTarget.value}`),
        `松手后 owner 写成 ${horizontalTarget.value}`
      )
      await waitCardIn(ctx, movingA, horizontalTarget.value, '卡片落到自动滚动后的列')

      // 纵向:先把板面滚回左边让 C 列完整可见,再按住 C 卡片贴住列底部
      await ctx.cdp.eval(`document.querySelector('.notes-kanban-board').scrollLeft = 0`)
      await sleep(150)
      await waitCardIn(ctx, movingC, 'C', '卡片在 owner=C 列')
      const cardsC = await ctx.cdp.json(`(() => {
        const r = document.querySelector('[data-kanban-column="C"] .notes-kanban-cards').getBoundingClientRect()
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }
      })()`)
      await dragCardHold(
        ctx,
        movingC,
        cardsC.left + (cardsC.right - cardsC.left) / 2,
        cardsC.bottom - 8
      )
      await ctx.cdp.waitFor(
        `document.querySelector('[data-kanban-column="C"] .notes-kanban-cards').scrollTop > 40`,
        { timeout: 8000, message: '拖到列底部后列内自动纵向滚动' }
      )
      const targetD = await ctx.cdp.json(`(() => {
        const r = document.querySelector('[data-kanban-column="D"] .notes-kanban-cards').getBoundingClientRect()
        return { x: r.x + r.width / 2, y: r.bottom - 8 }
      })()`)
      await ctx.cdp.mouse('mouseMoved', targetD.x, targetD.y, { buttons: 1 })
      await sleep(150)
      await ctx.cdp.mouse('mouseReleased', targetD.x, targetD.y, { buttons: 0 })
      await waitFile(
        ctx,
        movingC,
        (raw) => raw.includes('owner: D'),
        '纵向自动滚动后拖到 D 列并写入'
      )
      await waitCardIn(ctx, movingC, 'D', '卡片落到 D 列')
    }
  },
  {
    id: 'views/clear-filters',
    area: 'views',
    title:
      '同时设置搜索 / 目录 / 标签 / 属性筛选后出现「清除筛选」;点击后所有筛选归零、行恢复、按钮消失',
    tags: ['views'],
    fixture: BASIC,
    async run(ctx) {
      const tag = '清除筛选'
      const a = '清除筛选/项目/A'
      const b = '清除筛选/项目/B'
      const c = '清除筛选/其他/C'
      for (const id of [a, b, c]) removeNote(ctx, id)
      writeNote(
        ctx,
        a,
        `---\ntitle: A\nstatus: 待办\nowner: Alice\ntags:\n  - ${tag}\n---\n正文\n`
      )
      writeNote(
        ctx,
        b,
        `---\ntitle: B\nstatus: 进行中\nowner: Bob\ntags:\n  - ${tag}\n---\n正文\n`
      )
      writeNote(
        ctx,
        c,
        `---\ntitle: C\nstatus: 待办\nowner: Alice\ntags:\n  - ${tag}\n---\n正文\n`
      )

      await resetViews(ctx, 'table')
      eq(
        await ctx.cdp.eval(`document.querySelector('[data-views-clear]') === null`),
        true,
        '没有筛选时不显示清除按钮'
      )

      await setInput(ctx, '[data-views-search]', '清除筛选')
      await waitTagOption(ctx, tag)
      await setSelect(ctx, '[data-views-folder]', '清除筛选/项目')
      await setSelect(ctx, '[data-views-tag]', tagOf(tag))
      await setSelect(ctx, '[data-views-prop-key]', 'status')
      await ctx.cdp.waitFor(
        `document.querySelector('[data-views-prop-value]')?.disabled === false`,
        { message: '属性值下拉可用' }
      )
      await setSelect(ctx, '[data-views-prop-value]', '待办')
      await waitRows(ctx, [a], '四个筛选叠加后只剩 A')
      eq(
        await ctx.cdp.eval(`document.querySelector('[data-views-clear]') !== null`),
        true,
        '有筛选时显示清除按钮'
      )
      const clearBox = await ctx.cdp.json(`(() => {
        const el = document.querySelector('[data-views-clear]')
        const r = el.getBoundingClientRect()
        return {
          width: Math.round(r.width),
          height: Math.round(r.height),
          text: el.textContent?.trim() ?? '',
          title: el.getAttribute('title') ?? '',
          label: el.getAttribute('aria-label') ?? ''
        }
      })()`)
      ok(clearBox.width <= 30, `清除按钮只占一个图标的宽度(实际 ${clearBox.width}px)`)
      eq(clearBox.height, 26, '清除按钮与筛选控件同高')
      eq(clearBox.text, '', '清除按钮不再显示文字')
      eq(clearBox.title, '清除筛选', '图标按钮仍有悬停说明')
      eq(clearBox.label, '清除筛选', '图标按钮仍有读屏名称')

      await ctx.cdp.eval(`document.querySelector('[data-views-clear]')?.click()`)
      await ctx.cdp.waitFor(
        `['${a}', '${b}', '${c}'].every((id) =>
          document.querySelector('[data-views-row][data-note-id="' + id + '"]') !== null)`,
        { timeout: 5000, message: '清除后三篇都回到表格' }
      )
      eq(
        await ctx.cdp.json(`(() => ({
          query: document.querySelector('[data-views-search]')?.value ?? null,
          folder: document.querySelector('[data-views-folder]')?.value ?? null,
          tag: document.querySelector('[data-views-tag]')?.value ?? null,
          propKey: document.querySelector('[data-views-prop-key]')?.value ?? null,
          propValue: document.querySelector('[data-views-prop-value]')?.value ?? null
        }))()`),
        { query: '', folder: '__all__', tag: '', propKey: '', propValue: '' },
        '所有筛选控件归零'
      )
      eq(
        await ctx.cdp.eval(`document.querySelector('[data-views-prop-value]')?.disabled === true`),
        true,
        '清空属性键后值下拉禁用'
      )
      eq(
        await ctx.cdp.eval(`document.querySelector('[data-views-clear]') === null`),
        true,
        '清除后按钮消失'
      )
    }
  },
  {
    id: 'views/filters-single-line',
    area: 'views',
    title:
      '顶部筛选栏始终单行:长目录 / 标签 / 属性名与值不会让筛选控件折行,也不横向溢出',
    tags: ['views'],
    fixture: BASIC,
    async run(ctx) {
      const folder = '单行筛选栏里非常非常长的目录名称'
      const tag = '单行筛选栏里非常非常长的标签名称'
      const propKey = 'project_phase_very_long_key'
      const propValue = '进行中的超长属性值名称'
      const id = `${folder}/笔记`
      removeNote(ctx, id)
      writeNote(
        ctx,
        id,
        `---\ntitle: 单行筛选\n${propKey}: ${propValue}\ntags:\n  - ${tag}\n---\n正文\n`
      )

      await openViews(ctx)
      await waitTagOption(ctx, tag)
      await resetViews(ctx, 'table')

      await setInput(ctx, '[data-views-search]', '单行筛选')
      await waitTagOption(ctx, tag)
      await setSelect(ctx, '[data-views-folder]', folder)
      await setSelect(ctx, '[data-views-tag]', tagOf(tag))
      await setSelect(ctx, '[data-views-prop-key]', propKey)
      await ctx.cdp.waitFor(
        `document.querySelector('[data-views-prop-value]')?.disabled === false`,
        { message: '属性值下拉可用' }
      )
      await setSelect(ctx, '[data-views-prop-value]', propValue)
      await ctx.cdp.waitFor(`document.querySelector('[data-views-clear]') !== null`, {
        timeout: 5000,
        message: '六个筛选控件同时在场'
      })

      const geo = await ctx.cdp.json(`(() => {
        const left = document.querySelector('.notes-views-head-left')
        const filters = document.querySelector('.notes-views-filters')
        const items = [...filters.children].filter(
          (el) => el.getBoundingClientRect().height > 0
        )
        const rects = items.map((el) => el.getBoundingClientRect())
        const leftRect = left.getBoundingClientRect()
        const filtersRect = filters.getBoundingClientRect()
        return {
          count: items.length,
          tops: rects.map((r) => Math.round(r.top)),
          leftCenter: leftRect.top + leftRect.height / 2,
          filtersCenter: filtersRect.top + filtersRect.height / 2,
          scrollWidth: filters.scrollWidth,
          clientWidth: filters.clientWidth
        }
      })()`)
      eq(geo.count, 6, '搜索 / 目录 / 标签 / 属性键 / 属性值 / 清除筛选都在')
      ok(
        Math.max(...geo.tops) - Math.min(...geo.tops) <= 1,
        `筛选控件保持同一行(实际 top:${geo.tops.join(',')})`
      )
      ok(
        Math.abs(geo.leftCenter - geo.filtersCenter) <= 1,
        `筛选栏与页签同一行(中心差 ${Math.abs(geo.leftCenter - geo.filtersCenter)}px)`
      )
      ok(
        geo.scrollWidth <= geo.clientWidth + 1,
        `筛选栏不需要横向溢出(实际 ${geo.scrollWidth} > ${geo.clientWidth})`
      )
    }
  }
]

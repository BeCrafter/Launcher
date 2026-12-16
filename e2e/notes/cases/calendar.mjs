// 日历:按月聚合所有「有日期」的笔记。
//
// 日期归属只有两种(文件名优先):
//   · 笔记 id 的文件名是 YYYY-MM-DD(任意目录);
//   · frontmatter 顶层 date: YYYY-MM-DD(只读,应用不写它)。
// 当天的日记只是其中一条,排在第一位;日历上选中某天,右侧列出当天全部笔记,
// 空白日给「新建当天日记」。正在编辑的草稿在回到日历的下一帧就反映到标题 /
// 摘要 / 任务数,不等自动保存。

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { eq, includes, ok } from '../lib/assert.mjs'
import { BASIC } from '../lib/fixtures.mjs'

const DIR = '日记'

function pad2(n) {
  return String(n).padStart(2, '0')
}

function today() {
  const now = new Date()
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`
}

function monthPrefix() {
  return today().slice(0, 7)
}

/** 当月第 day 天;与今天撞上就顺延一天(仍在当月;月末撞上则取前一天) */
function dayInMonth(day) {
  const prefix = monthPrefix()
  const todayDay = Number(today().slice(8, 10))
  const daysInMonth = new Date(Number(prefix.slice(0, 4)), Number(prefix.slice(5, 7)), 0).getDate()
  let picked = day
  if (picked === todayDay) picked = picked >= daysInMonth ? picked - 1 : picked + 1
  return `${prefix}-${pad2(picked)}`
}

/** '2026-11' 加减月 */
function shiftMonthStr(month, delta) {
  const [y, m] = month.split('-').map(Number)
  const at = new Date(y, m - 1 + delta, 1)
  return `${at.getFullYear()}-${pad2(at.getMonth() + 1)}`
}

/** 日期加减天数(本地日历日,跨月/跨年成立) */
function shiftDays(date, delta) {
  const [y, m, d] = date.split('-').map(Number)
  const at = new Date(y, m - 1, d + delta)
  return `${at.getFullYear()}-${pad2(at.getMonth() + 1)}-${pad2(at.getDate())}`
}

function lastDayOfMonth(month) {
  const [y, m] = month.split('-').map(Number)
  return `${month}-${pad2(new Date(y, m, 0).getDate())}`
}

/** 同一天挪到相邻月份;目标月没有这一天(如 31 号 → 2 月)就落到月末 */
function sameDayInMonth(date, delta) {
  const targetMonth = shiftMonthStr(date.slice(0, 7), delta)
  const day = Math.min(Number(date.slice(8, 10)), Number(lastDayOfMonth(targetMonth).slice(8, 10)))
  return `${targetMonth}-${pad2(day)}`
}

function notesDir(ctx) {
  return join(ctx.profileDir, 'notes')
}

function notePath(ctx, id) {
  return join(notesDir(ctx), `${id}.md`)
}

/** 直接写一篇笔记(自动建父目录)。文件监听会把新笔记推给左栏与日历 */
function writeNote(ctx, id, content) {
  const full = notePath(ctx, id)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, content)
}

function removeNote(ctx, id) {
  const full = notePath(ctx, id)
  if (existsSync(full)) rmSync(full)
}

/** 直接改设置并等 renderer 收到推送(日历读的是 renderer 缓存) */
async function applySettings(ctx, patch) {
  const applied = await ctx.cdp.eval(
    `new Promise((resolve) => {
      let done = false
      const finish = (v) => { if (!done) { done = true; off(); resolve(v) } }
      const off = window.launcher.onEvent('settings:changed', () => finish(true))
      window.launcher.setSettings(${JSON.stringify(patch)}).catch(() => finish(false))
      setTimeout(() => finish(false), 5000)
    })`
  )
  ok(applied === true, `设置已生效:${JSON.stringify(patch)}`)
}

async function openCalendar(ctx) {
  await ctx.cdp.eval(`document.querySelector('[data-rail-calendar]')?.click()`)
  await ctx.cdp.waitFor(`document.querySelector('[data-calendar]') !== null`, {
    timeout: 8000,
    message: '日历打开'
  })
}

/**
 * 打开日历并回到「今天」。
 *
 * 日历会保留上次的月份与选中(这是产品行为),而同一个 E2E 进程里前序用例
 * (尤其是日记的相邻日导航)可能把日历留在别的月份。用当前月做断言的用例
 * 先从「今天」这个确定的起点开始,才不会依赖执行顺序。
 */
async function openCalendarAtToday(ctx) {
  await openCalendar(ctx)
  await ctx.cdp.eval(`document.querySelector('[data-calendar-today]')?.click()`)
  await ctx.cdp.waitFor(
    `document.querySelector('[data-calendar-day][data-selected="true"]')?.dataset.date === ${JSON.stringify(today())}`,
    { timeout: 5000, message: '日历回到今天' }
  )
}

function daySelector(date) {
  return `[data-calendar-day][data-date=${JSON.stringify(date)}]`
}

async function dayCount(ctx, date) {
  return ctx.cdp.eval(
    `(() => { const el = document.querySelector(${JSON.stringify(daySelector(date))});
      return el === null ? -1 : Number(el.dataset.calendarCount) })()`
  )
}

async function waitDayCount(ctx, date, count, message) {
  await ctx.cdp.waitFor(
    `(() => { const el = document.querySelector(${JSON.stringify(daySelector(date))});
      return el !== null && Number(el.dataset.calendarCount) === ${count} })()`,
    { timeout: 10_000, message }
  )
}

async function selectDay(ctx, date) {
  await ctx.cdp.eval(`document.querySelector(${JSON.stringify(daySelector(date))})?.click()`)
  await ctx.cdp.waitFor(
    `document.querySelector('[data-calendar-detail-date]')?.dataset.calendarDetailDate === ${JSON.stringify(date)}`,
    { timeout: 5000, message: `日历选中 ${date}` }
  )
}

/** 等网格里选中态落到某天(键盘操作后焦点/选中要一起断言) */
async function waitSelected(ctx, date, message) {
  await ctx.cdp.waitFor(
    `document.querySelector('[data-calendar-day][data-selected="true"]')?.dataset.date === ${JSON.stringify(date)}`,
    { timeout: 5000, message: message ?? `日历选中 ${date}` }
  )
}

async function focusedDate(ctx) {
  return ctx.cdp.eval(`document.activeElement?.dataset?.date ?? null`)
}

async function monthText(ctx) {
  return ctx.cdp.eval(`document.querySelector('[data-calendar-month]')?.textContent?.trim() ?? ''`)
}

async function detailEntryIds(ctx) {
  return ctx.cdp.json(
    `[...document.querySelectorAll('[data-calendar-detail] [data-calendar-entry]')]
      .map((el) => el.dataset.noteId)`
  )
}

async function detailEntryText(ctx, id) {
  return ctx.cdp.eval(
    `document.querySelector('[data-calendar-entry][data-note-id=${JSON.stringify(id)}]')?.textContent ?? null`
  )
}

async function clickEntry(ctx, id) {
  await ctx.cdp.eval(
    `document.querySelector('[data-calendar-entry][data-note-id=${JSON.stringify(id)}]')?.click()`
  )
}

export default [
  {
    id: 'calendar/opens-and-aggregates',
    area: 'calendar',
    title:
      '左栏「日历」:当月网格聚合文件名日期与 date 属性、日记排在当天第一、无日期笔记不出现;点条目打开正常编辑器',
    tags: ['calendar'],
    fixture: BASIC,
    async run(ctx) {
      await applySettings(ctx, { dailyNoteDir: DIR, dailyNoteTemplate: '' })
      const dateToday = today()
      const otherDate = dayInMonth(5)
      const propDate = dayInMonth(18)
      const dailyId = `${DIR}/${dateToday}`
      const extraId = '今日/补充'
      const otherId = `记录/${otherDate}`
      const propId = '会议/周会'
      const noDateId = '随手/无日期'
      for (const id of [dailyId, extraId, otherId, propId, noDateId]) removeNote(ctx, id)

      writeNote(
        ctx,
        dailyId,
        `---\ntitle: ${dateToday}\n---\n\n今天先做这个\n\n- [x] 已完成一项\n- [ ] 还有一项\n`
      )
      writeNote(ctx, extraId, `---\ntitle: 补充\ndate: ${dateToday}\n---\n\n同一天的第二篇\n`)
      writeNote(ctx, otherId, `---\ntitle: ${otherDate}\n---\n\n另一天的记录摘要\n`)
      writeNote(
        ctx,
        propId,
        `---\ntitle: 周会\ndate: ${propDate}\n---\n\n出差日程与议题\n`
      )
      writeNote(ctx, noDateId, `---\ntitle: 无日期\n---\n\n没有日期的笔记不该出现在日历上\n`)

      await openCalendarAtToday(ctx)
      await waitDayCount(ctx, dateToday, 2, '今天聚合出日记与同一天的另一篇')
      await waitDayCount(ctx, otherDate, 1, '文件名是日期的笔记落在那一天')
      await waitDayCount(ctx, propDate, 1, 'frontmatter date 的笔记落在那一天')

      // 格子本身就显示当天内容,而不是只留一大片空白:
      // 日记优先用正文摘要,日期旁有日记点、右上角带当天任务数,多出来的篇数用 +N 表示
      const cellToday = await ctx.cdp.eval(
        `document.querySelector(${JSON.stringify(daySelector(dateToday))})?.textContent ?? ''`
      )
      includes(cellToday, '今天先做这个', '今天的格子直接显示日记摘要')
      includes(cellToday, '1/2', '今天的格子显示任务完成数')
      includes(cellToday, '+1', '同一天还有一篇时显示 +1')
      eq(
        await ctx.cdp.eval(
          `document.querySelector(${JSON.stringify(daySelector(dateToday))})?.querySelector('.notes-cal-daydaily') !== null`
        ),
        true,
        '有日记的日期带日记点'
      )
      const cellOther = await ctx.cdp.eval(
        `document.querySelector(${JSON.stringify(daySelector(otherDate))})?.textContent ?? ''`
      )
      includes(cellOther, '另一天的记录摘要', '文件名日期那天显示正文摘要')
      const cellProp = await ctx.cdp.eval(
        `document.querySelector(${JSON.stringify(daySelector(propDate))})?.textContent ?? ''`
      )
      includes(cellProp, '出差日程与议题', 'date 属性那天也显示摘要')

      // 「今天」把选中与详情落到今天,接着直接列出当天笔记(日记第一)
      await ctx.cdp.waitFor(
        `document.querySelector('[data-calendar-detail-date]')?.dataset.calendarDetailDate === ${JSON.stringify(dateToday)}`,
        { message: '选中今天后详情列出当天笔记' }
      )
      eq((await detailEntryIds(ctx)).join(','), `${dailyId},${extraId}`, '今天详情列出两篇,日记在前')
      const dailyText = await detailEntryText(ctx, dailyId)
      includes(dailyText, dateToday, '条目显示标题')
      includes(dailyText, '今天先做这个', '条目显示正文摘要')
      includes(dailyText, '1/2', '条目显示任务完成数')
      const dailyFlag = await ctx.cdp.eval(
        `document.querySelector('[data-calendar-entry][data-note-id=${JSON.stringify(dailyId)}]')?.dataset.daily ?? null`
      )
      eq(dailyFlag, 'true', '这一条标成日记')
      const stats = await ctx.cdp.eval(
        `document.querySelector('[data-calendar-detail-stats]')?.textContent ?? ''`
      )
      includes(stats, '2', '详情标题显示当天篇数')
      includes(stats, '1/2', '详情标题汇总任务数')

      // 文件名日期那篇
      await selectDay(ctx, otherDate)
      eq((await detailEntryIds(ctx)).join(','), otherId, '选中的那天列出按文件名归日的笔记')
      includes(await detailEntryText(ctx, otherId), '另一天的记录摘要', '摘要来自正文')

      // date 属性那篇,而且无日期笔记不出现在任何一天的详情里
      await selectDay(ctx, propDate)
      eq((await detailEntryIds(ctx)).join(','), propId, 'date 属性归到那天,无日期笔记不在')
      includes(await detailEntryText(ctx, propId), '周会', '标题来自 frontmatter title')
      includes(await detailEntryText(ctx, propId), '出差日程与议题', '摘要来自正文')

      // 点条目 = 打开正常编辑器,日历让位
      await clickEntry(ctx, propId)
      await ctx.cdp.waitFor(`document.querySelector('[data-calendar]') === null`, {
        timeout: 5000,
        message: '点条目后日历收起'
      })
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-title')?.value === '周会'`,
        { timeout: 10_000, message: '打开的是那篇笔记' }
      )
      includes(await ctx.body(), '出差日程与议题', '编辑器里是这篇笔记的正文')
    }
  },
  {
    id: 'calendar/create-day',
    area: 'calendar',
    title: '选中空白日 → 「新建当天日记」落在设置目录的「YYYY-MM-DD.md」并打开;回到日历该天出现这一篇',
    tags: ['calendar'],
    fixture: BASIC,
    async run(ctx) {
      await applySettings(ctx, { dailyNoteDir: DIR, dailyNoteTemplate: '' })
      const freshDate = dayInMonth(27)
      const freshId = `${DIR}/${freshDate}`
      removeNote(ctx, freshId)

      await openCalendarAtToday(ctx)
      await waitDayCount(ctx, freshDate, 0, '空白日的格子没有笔记')
      await selectDay(ctx, freshDate)
      eq((await detailEntryIds(ctx)).length, 0, '空白日没有条目')
      const emptyShown = await ctx.cdp.eval(
        `document.querySelector('[data-calendar-empty-day]') !== null`
      )
      eq(emptyShown, true, '空白日给出提示')
      const newShown = await ctx.cdp.eval(
        `document.querySelector('[data-calendar-new-daily]') !== null`
      )
      eq(newShown, true, '空白日给出「新建当天日记」')

      await ctx.cdp.eval(`document.querySelector('[data-calendar-new-daily]')?.click()`)
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-title')?.value === ${JSON.stringify(freshDate)}`,
        { timeout: 10_000, message: '新建后打开当天的日记' }
      )
      ok(existsSync(notePath(ctx, freshId)), `日记落在 ${DIR}/${freshDate}.md`)
      const raw = readFileSync(notePath(ctx, freshId), 'utf8')
      const body = raw.slice(raw.indexOf('\n---\n') + 5)
      eq(body.trim(), '', '没有模板时正文为空')

      // 回到日历:这一天出现 1 篇,且入口变成「打开当天日记」
      await openCalendar(ctx)
      await selectDay(ctx, freshDate)
      await waitDayCount(ctx, freshDate, 1, '新建后该天出现一篇')
      eq((await detailEntryIds(ctx)).join(','), freshId, '详情就是刚建的日记')
      const openShown = await ctx.cdp.eval(
        `document.querySelector('[data-calendar-open-daily]') !== null`
      )
      eq(openShown, true, '已有日记时给出「打开当天日记」')
      const newGone = await ctx.cdp.eval(
        `document.querySelector('[data-calendar-new-daily]') === null`
      )
      eq(newGone, true, '已有日记后不再显示「新建」')

      await ctx.cdp.eval(`document.querySelector('[data-calendar-open-daily]')?.click()`)
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-title')?.value === ${JSON.stringify(freshDate)}`,
        { timeout: 10_000, message: '「打开当天日记」打开已存在的这一篇' }
      )
    }
  },
  {
    id: 'calendar/date-property',
    area: 'calendar',
    title: '运行中直接写入 date: 属性的笔记即时归到那一天;非法日期(2 月 30 日 / 文本)被忽略',
    tags: ['calendar'],
    fixture: BASIC,
    async run(ctx) {
      await applySettings(ctx, { dailyNoteDir: DIR, dailyNoteTemplate: '' })
      const propDate = dayInMonth(10)
      const propId = '外部/行程'
      removeNote(ctx, propId)
      writeNote(ctx, propId, `---\ntitle: 行程\ndate: ${propDate}\n---\n\n出差的摘要\n`)

      await openCalendarAtToday(ctx)
      await waitDayCount(ctx, propDate, 1, '带 date 属性的笔记被聚合')
      await selectDay(ctx, propDate)
      eq((await detailEntryIds(ctx)).join(','), propId, '详情列出这篇笔记')
      includes(await detailEntryText(ctx, propId), '出差的摘要', '摘要来自正文')

      // 改成不存在的日历日:格式对但不合法,应静默忽略。
      // 只等界面自己刷新 —— 这里**不要**顺手轮询 notes.list():那会把 watcher
      // 待处理的那次变更先消费掉,store 就永远收不到推送了。
      writeNote(ctx, propId, `---\ntitle: 行程\ndate: ${monthPrefix()}-30\n---\n\n改坏日期\n`)
      writeNote(ctx, propId, `---\ntitle: 行程\ndate: 2026-02-30\n---\n\n改坏日期\n`)
      await waitDayCount(ctx, propDate, 0, '2 月 30 日不是合法日期,原格子里不再有它')

      // 换成当月另一天:界面跟着外部写盘即时更新
      const altDate = dayInMonth(15)
      writeNote(ctx, propId, `---\ntitle: 行程\ndate: ${altDate}\n---\n\n改到另一天\n`)
      await waitDayCount(ctx, altDate, 1, '改成另一个合法日期后挪到新的格子')
      eq(await dayCount(ctx, propDate), 0, '原来那天已空')

      // 文本日期同样忽略
      writeNote(ctx, propId, `---\ntitle: 行程\ndate: 明天\n---\n\n改坏日期\n`)
      await waitDayCount(ctx, altDate, 0, '文本日期不是合法值,格子清空')
      removeNote(ctx, propId)
    }
  },
  {
    id: 'calendar/live-draft',
    area: 'calendar',
    title:
      '编辑中的草稿即时反映到日历:改摘要、勾任务后立刻点日历,当天条目的摘要与任务数已是新值,不等自动保存',
    tags: ['calendar'],
    fixture: BASIC,
    async run(ctx) {
      await applySettings(ctx, { dailyNoteDir: DIR, dailyNoteTemplate: '' })
      const dateToday = today()
      const dailyId = `${DIR}/${dateToday}`
      removeNote(ctx, dailyId)
      // 上一条用例在今天就着另一篇;这里只留日记,任务数断言才对得上
      removeNote(ctx, '今日/补充')
      writeNote(ctx, dailyId, `---\ntitle: ${dateToday}\n---\n\n旧摘要\n`)

      await openCalendarAtToday(ctx)
      await selectDay(ctx, dateToday)
      await waitDayCount(ctx, dateToday, 1, '今天有日记')
      await ctx.cdp.eval(`document.querySelector('[data-calendar-open-daily]')?.click()`)
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-title')?.value === ${JSON.stringify(dateToday)}`,
        { timeout: 10_000, message: '打开今天的日记' }
      )

      // 打一段带任务的新内容,立刻切回日历(不等待保存)
      await ctx.replaceBody('新鲜摘要\n\n- [x] 已完成\n- [ ] 未完成')
      await openCalendar(ctx)

      await ctx.cdp.waitFor(
        `(() => { const el = document.querySelector('[data-calendar-entry][data-note-id=${JSON.stringify(dailyId)}]');
          return el !== null && (el.textContent ?? '').includes('新鲜摘要') })()`,
        { timeout: 5000, message: '日历首帧就用草稿覆盖了摘要' }
      )
      const liveText = await detailEntryText(ctx, dailyId)
      includes(liveText, '1/2', '任务数也来自草稿,不等保存')
      includes(liveText, dateToday, '标题仍是这一天')

      // 后台保存完成后再看一次:落盘后的摘要 / 任务数一致
      await ctx.waitForNode(
        () => {
          const raw = existsSync(notePath(ctx, dailyId))
            ? readFileSync(notePath(ctx, dailyId), 'utf8')
            : ''
          return raw.includes('新鲜摘要') && raw.includes('- [x] 已完成')
        },
        '草稿已在后台保存落盘',
        { timeout: 10_000 }
      )
      await selectDay(ctx, dayInMonth(Number(dateToday.slice(8, 10)) === 1 ? 2 : 1))
      await selectDay(ctx, dateToday)
      const settled = await detailEntryText(ctx, dailyId)
      includes(settled, '新鲜摘要', '保存后摘要一致')
      includes(settled, '1/2', '保存后任务数一致')
    }
  },
  {
    id: 'calendar/month-nav',
    area: 'calendar',
    title: '翻月时选中跟到新月份的同一天(月末自动截断);「今天」回到当月并重新选中今天;点目录离开日历',
    tags: ['calendar'],
    fixture: BASIC,
    async run(ctx) {
      await applySettings(ctx, { dailyNoteDir: DIR, dailyNoteTemplate: '' })
      const dateToday = today()
      // 前序用例可能留下别的月份;从「今天」这个确定起点开始翻月
      await openCalendarAtToday(ctx)
      const initialMonth = await monthText(ctx)
      ok(initialMonth !== '', '月标题显示当前月')
      await waitSelected(ctx, dateToday, '「今天」选中今天')

      // 翻月不再清空详情:选中落到新月份的同一天,详情跟着走
      const prevSelected = sameDayInMonth(dateToday, -1)
      await ctx.cdp.eval(`document.querySelector('[data-calendar-prev]')?.click()`)
      await ctx.cdp.waitFor(
        `document.querySelector('[data-calendar-month]')?.textContent?.trim() !== ${JSON.stringify(initialMonth)}`,
        { message: '上个月标题变化' }
      )
      await waitSelected(ctx, prevSelected, '翻月后选中跟到上个月的同一天')
      await ctx.cdp.waitFor(
        `document.querySelector('[data-calendar-detail-date]')?.dataset.calendarDetailDate === ${JSON.stringify(prevSelected)}`,
        { message: '翻月后详情显示同一天' }
      )
      eq(await dayCount(ctx, dateToday), -1, '上个月里没有今天这一格')

      await ctx.cdp.eval(`document.querySelector('[data-calendar-today]')?.click()`)
      await ctx.cdp.waitFor(
        `document.querySelector('[data-calendar-month]')?.textContent?.trim() === ${JSON.stringify(initialMonth)}`,
        { message: '「今天」回到当月' }
      )
      await ctx.cdp.waitFor(
        `document.querySelector('[data-calendar-day][data-selected="true"]')?.dataset.date === ${JSON.stringify(dateToday)}`,
        { message: '「今天」重新选中今天' }
      )

      const nextSelected = sameDayInMonth(dateToday, 1)
      await ctx.cdp.eval(`document.querySelector('[data-calendar-next]')?.click()`)
      await ctx.cdp.waitFor(
        `document.querySelector('[data-calendar-month]')?.textContent?.trim() !== ${JSON.stringify(initialMonth)}`,
        { message: '下个月标题变化' }
      )
      await waitSelected(ctx, nextSelected, '再翻月选中仍跟着走')

      // 点目录离开日历(两边不并存);显式建一个普通目录,不依赖前序用例残留
      await ctx.cdp.eval(`(async () => {
        if (document.querySelector('[data-folder-path="普通目录"]') !== null) return true
        try { await window.launcher.notes.createFolder({ parent: '', name: '普通目录' }) } catch {}
        return true
      })()`, { awaitPromise: true })
      await ctx.cdp.waitFor(
        `document.querySelector('[data-folder-path="普通目录"] .notes-folder-name') !== null`,
        { timeout: 8000, message: '左栏出现普通目录' }
      )
      await ctx.cdp.eval(
        `document.querySelector('[data-folder-path="普通目录"] .notes-folder-name')?.click()`
      )
      await ctx.cdp.waitFor(`document.querySelector('[data-calendar]') === null`, {
        timeout: 5000,
        message: '点目录后离开日历'
      })

      // 折叠按钮在日历头部,而不是浮在月历上方挡住「上个月」
      await openCalendar(ctx)
      eq(
        await ctx.cdp.eval(
          `document.querySelector('[data-calendar] .notes-rail-toggle.floating') === null`
        ),
        true,
        '日历里没有浮动的折叠按钮'
      )
      await ctx.cdp.eval(`document.querySelector('[data-calendar-rail-toggle]')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('.notes-rail') === null`, {
        timeout: 3000,
        message: '日历头部按钮可以折叠左栏'
      })
      await ctx.cdp.eval(`document.querySelector('[data-calendar-rail-toggle]')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('.notes-rail') !== null`, {
        timeout: 3000,
        message: '同一颗按钮可以展开左栏'
      })
      await ctx.cdp.waitFor(`document.querySelector('[data-calendar]') !== null`, {
        message: '折叠/展开期间日历一直在'
      })
    }
  },
  {
    id: 'calendar/keyboard',
    area: 'calendar',
    title:
      '方向键逐日/逐周移动选中并把焦点带到新格子,跨月自动翻页;Home/End 到当月首末,PageUp/PageDown 换月并保持日号',
    tags: ['calendar'],
    fixture: BASIC,
    async run(ctx) {
      await applySettings(ctx, { dailyNoteDir: DIR, dailyNoteTemplate: '' })
      await openCalendar(ctx)
      // 前面用例可能把日历留在别的月份;键盘用例从「今天」这个确定的起点开始
      await ctx.cdp.eval(`document.querySelector('[data-calendar-today]')?.click()`)
      await waitSelected(ctx, today(), '回到今天再开始键盘操作')
      const monthNow = monthPrefix()
      const initialMonth = await monthText(ctx)
      const todayCell = daySelector(today())
      await ctx.cdp.eval(`document.querySelector(${JSON.stringify(todayCell)})?.focus()`)

      // Home:焦点和选中一起回到当月 1 号
      await ctx.press('Home')
      await waitSelected(ctx, `${monthNow}-01`, 'Home 选中当月 1 号')
      eq(await focusedDate(ctx), `${monthNow}-01`, 'Home 把焦点带到 1 号格子')

      // ←:跨到上个月最后一天,月份自动翻页
      await ctx.press('ArrowLeft')
      const prevMonth = shiftMonthStr(monthNow, -1)
      const lastPrev = lastDayOfMonth(prevMonth)
      await waitSelected(ctx, lastPrev, '方向键越过月初自动翻到上个月')
      eq(await focusedDate(ctx), lastPrev, '焦点跟着到上个月最后一天')
      ok((await monthText(ctx)) !== initialMonth, '标题已换到上个月')
      await ctx.cdp.waitFor(
        `document.querySelector('[data-calendar-detail-date]')?.dataset.calendarDetailDate === ${JSON.stringify(lastPrev)}`,
        { message: '详情跟着键盘选中走' }
      )

      // →:回到当月 1 号,标题回到当前月
      await ctx.press('ArrowRight')
      await waitSelected(ctx, `${monthNow}-01`, '方向键往回跨月')
      eq(await monthText(ctx), initialMonth, '标题回到当前月')
      eq(await focusedDate(ctx), `${monthNow}-01`, '焦点回到当月 1 号')

      // End:当月最后一天
      const lastNow = lastDayOfMonth(monthNow)
      await ctx.press('End')
      await waitSelected(ctx, lastNow, 'End 选中当月最后一天')
      eq(await focusedDate(ctx), lastNow, 'End 把焦点带到月末')

      // ↓:+7 天跨到下一个月的同一天,再 PageUp 回来
      await ctx.press('ArrowDown')
      const weekAhead = shiftDays(lastNow, 7)
      await waitSelected(ctx, weekAhead, '下方向键按周移动并跨月')
      eq(await focusedDate(ctx), weekAhead, '焦点跟到下一周')
      ok((await monthText(ctx)) !== initialMonth, '跨月后标题换成下个月')

      await ctx.press('PageUp')
      const backToNow = `${monthNow}-${pad2(Number(weekAhead.slice(8, 10)))}`
      await waitSelected(ctx, backToNow, 'PageUp 回到当月并保持日号')
      eq(await focusedDate(ctx), backToNow, 'PageUp 后焦点落在同一天')
      eq(await monthText(ctx), initialMonth, 'PageUp 把标题带回当前月')

      await ctx.press('PageDown')
      await waitSelected(ctx, weekAhead, 'PageDown 再翻到下个月的同一天')
      eq(await focusedDate(ctx), weekAhead, 'PageDown 后焦点跟着走')
    }
  },
  {
    id: 'calendar/entry-returns-to-calendar',
    area: 'calendar',
    title:
      '从日历条目打开笔记:标题旁出现「返回日历」;点返回 / Esc 都回到原月份,选中日期与详情不变;从笔记再跳双链后逐层退回行程与日历',
    tags: ['calendar'],
    fixture: BASIC,
    async run(ctx) {
      const id = '日历返回/行程'
      const date = dayInMonth(12)
      removeNote(ctx, id)
      writeNote(
        ctx,
        id,
        `---\ntitle: 行程\ndate: ${date}\n---\n\n上午出发,下午开会\n\n[[E2E 主笔记]]\n`
      )

      await openCalendarAtToday(ctx)
      await selectDay(ctx, date)
      await ctx.cdp.waitFor(
        `document.querySelector('[data-calendar-entry][data-note-id=${JSON.stringify(id)}]') !== null`,
        { timeout: 10_000, message: '当天详情里出现「行程」' }
      )
      const monthBefore = await monthText(ctx)

      await clickEntry(ctx, id)
      await ctx.cdp.waitFor(`document.querySelector('.notes-title')?.value === '行程'`, {
        timeout: 10_000,
        message: '打开日历条目「行程」'
      })
      const back = await ctx.cdp.json(`(() => {
        const el = document.querySelector('[data-doc-back]')
        return el === null
          ? null
          : { kind: el.dataset.docBackKind ?? '', title: el.getAttribute('title') ?? '' }
      })()`)
      eq(back?.kind ?? null, 'calendar', '日历打开带日历来源')
      includes(back?.title ?? '', '日历', '返回按钮指向日历')
      includes(back?.title ?? '', 'Esc', '返回按钮提示 Esc')

      // 点返回按钮:月份 / 选中日期 / 详情都回到离开前
      await ctx.cdp.eval(`document.querySelector('[data-doc-back]')?.click()`)
      await ctx.cdp.waitFor(
        `document.querySelector('[data-calendar]') !== null &&
         document.querySelector('[data-views-page]') === null`,
        { timeout: 8000, message: '返回按钮回到日历' }
      )
      await waitSelected(ctx, date, '返回后仍选中原日期')
      eq(await monthText(ctx), monthBefore, '返回后月份不变')
      eq(
        await ctx.cdp.eval(
          `document.querySelector('[data-calendar-detail-date]')?.dataset.calendarDetailDate ?? null`
        ),
        date,
        '返回后详情仍是原日期'
      )

      // 日历 -> 行程 -> 双链主笔记:两层返回先回行程,再回日历
      await clickEntry(ctx, id)
      await ctx.cdp.waitFor(`document.querySelector('.notes-title')?.value === '行程'`, {
        timeout: 10_000,
        message: '再次打开「行程」准备走双链'
      })
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-preview-body a.md-wikilink:not(.unresolved)') !== null`,
        { timeout: 5000, message: '行程正文里的双链已渲染' }
      )
      await ctx.cdp.eval(
        `document.querySelector('.notes-preview-body a.md-wikilink:not(.unresolved)')?.click()`
      )
      await ctx.cdp.waitFor(`document.querySelector('.notes-title')?.value === 'E2E 主笔记'`, {
        timeout: 10_000,
        message: '双链打开主笔记'
      })
      const noteBack = await ctx.cdp.json(`(() => {
        const el = document.querySelector('[data-doc-back]')
        return el === null
          ? null
          : {
              kind: el.dataset.docBackKind ?? '',
              name: el.querySelector('.notes-doc-back-name')?.textContent?.trim() ?? ''
            }
      })()`)
      eq(noteBack?.kind ?? null, 'note', '双链跳转先记一层笔记来源')
      eq(noteBack?.name ?? '', '行程', '这一层返回的是行程')
      // 第一次返回:回行程,来源链里还留着日历
      await ctx.cdp.eval(`document.querySelector('[data-doc-back]')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('.notes-title')?.value === '行程'`, {
        timeout: 10_000,
        message: '第一次返回回到行程'
      })
      await ctx.cdp.waitFor(
        `document.querySelector('[data-doc-back][data-doc-back-kind="calendar"]') !== null`,
        { message: '行程的返回来源重新显示为日历' }
      )
      // 第二次返回:回日历,月份 / 选中日期保持
      await ctx.cdp.eval(`document.querySelector('[data-doc-back]')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('[data-calendar]') !== null`, {
        timeout: 8000,
        message: '第二次返回回到日历'
      })
      await waitSelected(ctx, date, '两层返回后仍选中原日期')
      eq(await monthText(ctx), monthBefore, '两层返回后月份不变')

      // Esc 再走一遍
      await clickEntry(ctx, id)
      await ctx.cdp.waitFor(`document.querySelector('.notes-title')?.value === '行程'`, {
        timeout: 10_000,
        message: '再次打开「行程」'
      })
      await ctx.cdp.eval(`document.querySelector('.cm-content')?.focus()`)
      await ctx.cdp.key('Escape', 'Escape', 27)
      await ctx.cdp.waitFor(`document.querySelector('[data-calendar]') !== null`, {
        timeout: 8000,
        message: 'Esc 回到日历'
      })
      await waitSelected(ctx, date, 'Esc 返回后仍选中原日期')
      eq(await monthText(ctx), monthBefore, 'Esc 返回后月份不变')
    }
  }
]

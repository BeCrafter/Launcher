// 今日页(仪表盘):入口在 ⌘K 命令面板的「打开今日」,聚合今天 / 逾期 / 接下来 7 天 / 最近编辑。
//
// 时间不可控,用例按当前本地日期造数据;「更新」时间写死在 frontmatter 里,
// 组内排序因此是确定的,不依赖文件 mtime 或执行顺序。

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { eq, includes, ok } from '../lib/assert.mjs'
import { BASIC } from '../lib/fixtures.mjs'

const CMD = 4
const DIR = '日记'
const UPDATED_NEWER = '2026-05-02T10:00:00+08:00'
const UPDATED_OLDER = '2026-05-01T10:00:00+08:00'

function pad2(n) {
  return String(n).padStart(2, '0')
}

function today() {
  const now = new Date()
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`
}

function shiftDays(date, delta) {
  const [y, m, d] = date.split('-').map(Number)
  const at = new Date(y, m - 1, d + delta)
  return `${at.getFullYear()}-${pad2(at.getMonth() + 1)}-${pad2(at.getDate())}`
}

function notesDir(ctx) {
  return join(ctx.profileDir, 'notes')
}

function notePath(ctx, id) {
  return join(notesDir(ctx), `${id}.md`)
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

/**
 * 删掉隔离 profile 里归日落在 [from, to] 的遗留笔记。
 *
 * 「今天 / 逾期 / 接下来 7 天」按文件名或 frontmatter `date:` 聚合,daily 与
 * calendar 分组会留下今天、明天的日记,以及带 `date:` 的行程笔记;不清掉的话,
 * 它们会混进本组期望的固定集合。只看文件名与开头 frontmatter 的日期,不碰
 * 其它笔记与正文里的同形文本。
 */
function scrubDatedNotes(ctx, from, to) {
  const root = notesDir(ctx)
  if (!existsSync(root)) return
  const inRange = (date) => /^\d{4}-\d{2}-\d{2}$/.test(date) && date >= from && date <= to
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
        continue
      }
      if (!entry.name.endsWith('.md')) continue
      const base = entry.name.slice(0, -3)
      let dated = inRange(base)
      if (!dated) {
        const raw = readFileSync(full, 'utf8')
        let head = raw
        if (raw.startsWith('---\n')) {
          const end = raw.indexOf('\n---', 3)
          if (end > 0) head = raw.slice(0, end)
        }
        const match = /^date:\s*["']?(\d{4}-\d{2}-\d{2})["']?\s*$/m.exec(head)
        dated = match !== null && inRange(match[1])
      }
      if (dated) rmSync(full)
    }
  }
  walk(root)
}

/** 直接改设置并等 renderer 收到推送(今日页的日记按钮读的是 renderer 缓存) */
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

async function openToday(ctx) {
  // 底栏不再常驻「今日」,用户从 ⌘K 命令面板打开;这里走完整键盘路径。
  await ctx.focus()
  await ctx.pressLetter('k', CMD)
  await ctx.cdp.waitFor(`document.querySelector('[data-command-input]') !== null`, {
    timeout: 5000,
    message: '命令面板打开'
  })
  // 空查询时 action 组在最前,第一项就是「打开今日」。
  await ctx.cdp.waitFor(
    `document.querySelector('[data-command-item][data-active="true"] .command-item-title')?.textContent === '打开今日'`,
    { timeout: 5000, message: '命令面板高亮「打开今日」' }
  )
  await ctx.press('Enter')
  await ctx.cdp.waitFor(`document.querySelector('[data-today-page]') !== null`, {
    timeout: 8000,
    message: '今日页打开'
  })
}

function idsOf(section) {
  return `[...document.querySelectorAll('[data-today-section=${JSON.stringify(section)}] [data-today-note]')]
    .map((el) => el.dataset.todayNote)`
}

async function sectionIds(ctx, section) {
  return ctx.cdp.json(idsOf(section))
}

async function waitSection(ctx, section, ids, message) {
  await ctx.cdp.waitFor(
    `${idsOf(section)}.join(',') === ${JSON.stringify(ids.join(','))}`,
    { timeout: 10_000, message }
  )
}

async function clickNote(ctx, id) {
  await ctx.cdp.eval(
    `document.querySelector('[data-today-note=${JSON.stringify(id)}]')?.click()`
  )
}

export default [
  {
    id: 'today/sections-and-open',
    area: 'today',
    title:
      '命令面板「打开今日」:今天 / 逾期(只有任务没做完的) / 接下来 7 天 / 最近编辑分组与排序正确;点笔记打开后出现「返回今日」,Esc 回到今日页且内容不变',
    tags: ['today'],
    fixture: BASIC,
    async run(ctx) {
      await applySettings(ctx, { dailyNoteDir: DIR, dailyNoteTemplate: '' })
      const todayStr = today()
      const yesterday = shiftDays(todayStr, -1)
      const oldDay = shiftDays(todayStr, -6)
      const upcomingDay = shiftDays(todayStr, 3)

      // 前序分组(daily / calendar)会留下今天、明天等日期笔记;「今天 / 逾期 /
      // 接下来 7 天」都按日期聚合,留着它们就会混进这里期望的固定集合。
      // 清掉 ±7 天内的日期笔记,断言仍然要求三个分组各自恰好是下面的笔记。
      scrubDatedNotes(ctx, shiftDays(todayStr, -7), shiftDays(todayStr, 7))

      const todayA = '今日/今天甲'
      const todayB = '今日/今天乙'
      const overdueOld = '今日/逾期旧'
      const overdueNew = '今日/逾期新'
      const upcoming = '今日/未来'
      const doneOverdue = '今日/已完成旧'
      for (const id of [todayA, todayB, overdueOld, overdueNew, upcoming, doneOverdue]) {
        removeNote(ctx, id)
      }

      writeNote(
        ctx,
        todayA,
        `---\ntitle: 今天甲\ndate: ${todayStr}\nupdated: ${UPDATED_NEWER}\n---\n\n- [ ] 今天要做\n- [x] 已经做完\n`
      )
      writeNote(
        ctx,
        todayB,
        `---\ntitle: 今天乙\ndate: ${todayStr}\nupdated: ${UPDATED_OLDER}\n---\n\n今天第二篇\n`
      )
      writeNote(
        ctx,
        overdueOld,
        `---\ntitle: 逾期旧\ndate: ${oldDay}\n---\n\n- [ ] 六天前就该做\n`
      )
      writeNote(
        ctx,
        overdueNew,
        `---\ntitle: 逾期新\ndate: ${yesterday}\n---\n\n- [ ] 昨天的事\n`
      )
      // 有日期但任务全做完:不算逾期
      writeNote(
        ctx,
        doneOverdue,
        `---\ntitle: 已完成旧\ndate: ${oldDay}\n---\n\n- [x] 早就做完了\n`
      )
      writeNote(
        ctx,
        upcoming,
        `---\ntitle: 未来\ndate: ${upcomingDay}\n---\n\n三天后的安排\n`
      )

      await openToday(ctx)
      await ctx.cdp.waitFor(`document.querySelector('[data-today-page]') !== null`, {
        timeout: 8000,
        message: '今日页已渲染'
      })

      // 今天:按 updated 倒序(甲在前)
      await waitSection(ctx, 'today', [todayA, todayB], '今天分组按更新倒序')
      // 逾期:日期升序(更早的在前),且完成的任务不算逾期
      await waitSection(ctx, 'overdue', [overdueOld, overdueNew], '逾期只收未完成任务,按日期升序')
      // 接下来 7 天
      await waitSection(ctx, 'upcoming', [upcoming], '未来三天进入「接下来 7 天」')

      // 最近编辑不重复上面已经出现的笔记
      await ctx.cdp.waitFor(`document.querySelector('[data-today-section="recent"]') !== null`, {
        timeout: 10_000,
        message: '最近编辑分组存在'
      })
      const recent = await sectionIds(ctx, 'recent')
      for (const id of [todayA, todayB, overdueOld, overdueNew, upcoming]) {
        ok(!recent.includes(id), `最近编辑不重复已经分组的笔记 ${id}`)
      }

      // 点今天的笔记 → 正常编辑器 + 「返回今日」
      await clickNote(ctx, todayA)
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-title')?.value === '今天甲'`,
        { timeout: 10_000, message: '打开今天甲' }
      )
      await ctx.cdp.waitFor(
        `document.querySelector('[data-doc-back][data-doc-back-kind="today"]') !== null`,
        { timeout: 5000, message: '标题旁出现「返回今日」' }
      )
      eq(
        await ctx.cdp.eval(
          `document.querySelector('[data-doc-back] .notes-doc-back-name')?.textContent ?? null`
        ),
        '今日',
        '返回按钮写的是来源页「今日」'
      )
      includes(await ctx.body(), '今天要做', '编辑器里是这篇笔记的正文')

      // Esc 回今日页,来源按钮消失,分组仍然正确
      await ctx.cdp.key('Escape', 'Escape', 27)
      await ctx.cdp.waitFor(`document.querySelector('[data-today-page]') !== null`, {
        timeout: 5000,
        message: 'Esc 回到今日页'
      })
      eq(
        await ctx.cdp.eval(`document.querySelector('[data-doc-back]') === null`),
        true,
        '回到今日页后来源按钮消失'
      )
      await waitSection(ctx, 'today', [todayA, todayB], '回到今日页后今天分组仍按更新倒序')
      await waitSection(ctx, 'overdue', [overdueOld, overdueNew], '回到今日页后逾期顺序不变')
    }
  },

  {
    id: 'today/daily-and-calendar',
    area: 'today',
    title:
      '今日页「新建今天的日记」按设置目录落盘并打开、标题是当天日期;返回今日后日记出现在「今天」;「打开日历」进入日历',
    tags: ['today', 'daily'],
    fixture: BASIC,
    async run(ctx) {
      await applySettings(ctx, { dailyNoteDir: DIR, dailyNoteTemplate: '' })
      const todayStr = today()
      const dailyId = `${DIR}/${todayStr}`
      removeNote(ctx, dailyId)

      await openToday(ctx)
      // 前面的 daily 用例可能刚建过同一篇;删文件后笔记库要等文件监听回调才刷新。
      // 等它从「今天」里消失再断言,而不是拿上一轮的缓存当结果。
      await ctx.cdp.waitFor(
        `document.querySelector('[data-today-page] [data-today-note=${JSON.stringify(dailyId)}]') === null`,
        { timeout: 8000, message: '删除后今日页不再列出今天的日记' }
      )

      await ctx.cdp.eval(`document.querySelector('[data-today-open-daily]')?.click()`)
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-title')?.value === ${JSON.stringify(todayStr)}`,
        { timeout: 12_000, message: '新建的日记打开后标题是当天日期' }
      )
      await ctx.cdp.waitFor(
        `document.querySelector('[data-doc-back][data-doc-back-kind="today"]') !== null`,
        { timeout: 5000, message: '日记页带「返回今日」' }
      )
      ok(existsSync(notePath(ctx, dailyId)), `日记落在设置目录 ${dailyId}.md`)
      const raw = readNote(ctx, dailyId)
      includes(raw, `title: ${todayStr}`, 'frontmatter 标题是当天日期')
      eq(raw.endsWith('\n---\n'), true, '没有模板时正文为空')

      // 返回今日,今天的日记出现在「今天」分组
      await ctx.cdp.eval(`document.querySelector('[data-doc-back]')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('[data-today-page]') !== null`, {
        timeout: 5000,
        message: '返回今日页'
      })
      await ctx.cdp.waitFor(
        `document.querySelector('[data-today-section="today"] [data-today-note=${JSON.stringify(dailyId)}]') !== null`,
        { timeout: 10_000, message: '今天的日记出现在「今天」分组' }
      )

      // 今日页的日历入口
      await ctx.cdp.eval(`document.querySelector('[data-today-open-calendar]')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('[data-calendar]') !== null`, {
        timeout: 8000,
        message: '从今日页打开日历'
      })
      eq(
        await ctx.cdp.eval(`document.querySelector('[data-today-page]') === null`),
        true,
        '日历取代今日页'
      )
    }
  }
]

// 今天的日记。
//
// 「新增」菜单里的「今天的日记」:不存在就按设置里的模板创建(完整 id 带目录前缀),
// 已存在就直接打开,绝不覆盖。模板是设置里选的任意一篇笔记,只替换 {{title}} / {{date}} / {{time}};
// 日记目录也在设置里改,空串 = 笔记根层。模板可以和日记放在同一个目录。

import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { eq, includes, ok } from '../lib/assert.mjs'
import { BASIC } from '../lib/fixtures.mjs'

const DIR = '日记'
const ALT_DIR = '日常/日记'
const TEMPLATE_FILE = '日记模板.md'
const TEMPLATE_ID = `${DIR}/日记模板`

function today() {
  const now = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

function notePath(profileDir, id) {
  return join(profileDir, 'notes', `${id}.md`)
}

/** 目录里的日记文件(模板不算,它只是骨架) */
function dailyFiles(profileDir, dir = DIR) {
  const path = join(profileDir, 'notes', dir)
  if (!existsSync(path)) return []
  return readdirSync(path).filter((name) => name.endsWith('.md') && name !== TEMPLATE_FILE)
}

/** 清掉各目录里的日期文件(任意一天)和模板,不依赖用例执行顺序 */
function clearDaily(profileDir) {
  for (const dir of [DIR, ALT_DIR, '']) {
    const path = join(profileDir, 'notes', dir)
    if (!existsSync(path)) continue
    for (const name of readdirSync(path)) {
      if (/^\d{4}-\d{2}-\d{2}\.md$/.test(name)) rmSync(join(path, name))
    }
  }
  const tpl = notePath(profileDir, TEMPLATE_ID)
  if (existsSync(tpl)) rmSync(tpl)
}

/** `YYYY-MM-DD` 前后移动,绕开本地时区的 Date 解析 */
function shiftDate(date, delta) {
  const [y, m, d] = date.split('-').map(Number)
  const at = new Date(y, m - 1, d + delta)
  const pad = (n) => String(n).padStart(2, '0')
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
}

/** 用 IPC 直接落一篇某天的日记(绕过日历/菜单),再等左栏刷新 */
async function createDaily(ctx, date, body, dir = DIR) {
  const id = dir === '' ? date : `${dir}/${date}`
  await ctx.cdp.eval(
    `window.launcher.notes.create({ id: ${JSON.stringify(id)}, parent: ${JSON.stringify(dir)}, title: ${JSON.stringify(date)}, body: ${JSON.stringify(body)} })`,
    { awaitPromise: true }
  )
  await ctx.cdp.waitFor(
    `[...document.querySelectorAll('.notes-folder-row[data-folder-path=${JSON.stringify(dir)}]')].length > 0 || ${JSON.stringify(dir)} === ''`,
    { timeout: 8000, message: `左栏出现目录 ${JSON.stringify(dir || '根层')}` }
  )
}

/** 搜索框输入关键词(走原生 setter,触发 React onChange) */
async function search(ctx, text) {
  await ctx.cdp.eval(`(() => {
    const input = document.querySelector('.notes-rail-search input')
    if (input === null) return false
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(input, ${JSON.stringify(text)})
    input.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  })()`)
}

/**
 * 直接改设置并等 renderer 收到推送。
 * 日记入口读的是 renderer 缓存;不等 settings:changed 就点,可能还按旧目录/旧模板走。
 */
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

async function openNotesSettings(ctx) {
  await ctx.cdp.eval(`document.querySelectorAll('.sidebar-footer-btn')[1].click()`)
  await ctx.cdp.waitFor(`document.querySelector('.settings-tab-nav') !== null`, {
    message: '设置页打开'
  })
  await ctx.cdp.eval(
    `[...document.querySelectorAll('.set-nav-btn')].find((b) => b.querySelector('.fa-note-sticky'))?.click()`
  )
  await ctx.cdp.waitFor(`document.querySelector('#sp-notes') !== null`, {
    message: '笔记设置页出现'
  })
}

async function backToNotes(ctx) {
  await ctx.cdp.eval(
    `[...document.querySelectorAll('.nav-item')].find((el) => el.querySelector('.fa-pen-to-square'))?.click()`
  )
  await ctx.cdp.waitFor(`document.querySelector('.notes-rail') !== null`, {
    message: '回到笔记'
  })
}

/** 在「设置 → 随心手记 → 今天的日记」里改目录(失焦提交) */
async function setDailyDir(ctx, value) {
  const state = await ctx.cdp.eval(`(() => {
    const input = document.querySelector('#sp-notes [data-setting="dailyNoteDir"] input')
    if (input === null) return 'missing'
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    input.focus()
    setter.call(input, ${JSON.stringify(value)})
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.blur()
    return 'ok'
  })()`)
  eq(state, 'ok', '设置里应有日记目录输入框')
  await ctx.cdp.waitFor(
    `(async () => (await window.launcher.getSettings()).dailyNoteDir === ${JSON.stringify(value)})()`,
    { message: `日记目录已提交为 ${JSON.stringify(value)}` }
  )
}

/** 打开模板选择器并选中一行(`id` 为空 = 不使用模板) */
async function pickTemplate(ctx, id) {
  await openNotesSettings(ctx)
  await ctx.cdp.eval(`document.querySelector('#sp-notes [data-daily-template-pick]').click()`)
  await ctx.cdp.waitFor(`document.querySelector('#dailyTemplatePicker.open') !== null`, {
    message: '模板选择器打开'
  })
  await ctx.cdp.waitFor(
    `document.querySelector('#dailyTemplatePicker [data-template-id=${JSON.stringify(id)}]') !== null`,
    { timeout: 10_000, message: `模板选择器里出现 ${JSON.stringify(id)}` }
  )
  await ctx.cdp.eval(
    `document.querySelector('#dailyTemplatePicker [data-template-id=${JSON.stringify(id)}]').click()`
  )
  await ctx.cdp.waitFor(`document.querySelector('#dailyTemplatePicker.open') === null`, {
    message: '选完关闭选择器'
  })
  // 结构断言:清除按钮只在「已设置模板」时出现
  await ctx.cdp.waitFor(
    id === ''
      ? `document.querySelector('#sp-notes [data-daily-template-clear]') === null`
      : `document.querySelector('#sp-notes [data-daily-template-clear]') !== null`,
    { message: id === '' ? '模板已清空' : '模板已写入设置' }
  )
  await backToNotes(ctx)
}

/** 一块模板笔记:占位符 + 标签 + 关联,放在日记目录里(一个目录也能用) */
async function seedTemplate(ctx) {
  await ctx.cdp.eval(
    `window.launcher.notes.create({
      parent: ${JSON.stringify(DIR)},
      title: '日记模板',
      id: ${JSON.stringify(TEMPLATE_ID)},
      body: '# {{title}}\\n\\n日期 {{date}} {{time}}\\n\\n- [ ] ',
      tags: ['日记'],
      refs: [{ type: 'service', key: 'demo', label: '演示服务' }]
    })`,
    { awaitPromise: true }
  )
}

export default [
  {
    id: 'daily/create-from-menu',
    area: 'daily',
    title: '「新增」里的今天的日记:落在「日记/YYYY-MM-DD.md」,没有模板时是空正文',
    tags: ['daily'],
    fixture: BASIC,
    async run(ctx) {
      clearDaily(ctx.profileDir)
      await applySettings(ctx, { dailyNoteDir: DIR, dailyNoteTemplate: '' })
      const date = today()
      await ctx.newDoc('daily')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-title')?.value === ${JSON.stringify(date)}`,
        { timeout: 10_000, message: '日记自动打开,标题是今天的日期' }
      )
      const files = dailyFiles(ctx.profileDir)
      eq(files.join(','), `${date}.md`, '文件落在日记目录,文件名是日期')
      const raw = readFileSync(notePath(ctx.profileDir, `${DIR}/${date}`), 'utf8')
      includes(raw, `title: ${date}`, 'frontmatter 带日期标题')
      // 没放模板时正文为空(frontmatter 之后只有一个换行)
      const body = raw.slice(raw.indexOf('\n---\n') + 5)
      eq(body.trim(), '', '没有模板时正文为空')
      // 日记目录像便签目录一样不展开:没有逐篇的笔记行,主区出现日期条
      const shape = await ctx.cdp.eval(`(() => {
        const row = [...document.querySelectorAll('.notes-folder-row')]
          .find((el) => el.dataset.folderPath === ${JSON.stringify(DIR)})
        if (row === undefined) return { row: false }
        const btn = row.querySelector('.notes-folder-name')
        return {
          row: true,
          daily: row.dataset.dailyFolder === 'true',
          expanded: btn.getAttribute('aria-expanded'),
          newAct: row.querySelector('[data-folder-act="new"]') !== null,
          noteRow: document.querySelector('.notes-row[data-note-id=${JSON.stringify(`${DIR}/${date}`)}]') !== null,
          bar: document.querySelector('[data-daily-bar]') !== null
        }
      })()`)
      ok(shape.row === true, '左栏有日记目录行')
      ok(shape.daily === true, '日记目录行带 data-daily-folder')
      eq(shape.expanded, null, '日记目录没有 aria-expanded(不可展开)')
      ok(shape.newAct === false, '日记目录行不提供行内新建(新建入口在根层与日历)')
      ok(shape.noteRow === false, '日记不再逐篇出现在左栏')
      ok(shape.bar === true, '日记编辑器出现日期上下文条')
    }
  },
  {
    id: 'daily/template-and-reopen',
    area: 'daily',
    title: '设置里选模板(与日记同目录):占位符替换、标签与关联跟随;再点一次打开同一篇,不覆盖',
    tags: ['daily'],
    fixture: BASIC,
    async run(ctx) {
      clearDaily(ctx.profileDir)
      await applySettings(ctx, { dailyNoteDir: DIR, dailyNoteTemplate: '' })
      await seedTemplate(ctx)
      await pickTemplate(ctx, TEMPLATE_ID)

      const date = today()
      await ctx.newDoc('daily')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-title')?.value === ${JSON.stringify(date)}`,
        { timeout: 10_000, message: '日记打开' }
      )
      const raw = readFileSync(notePath(ctx.profileDir, `${DIR}/${date}`), 'utf8')
      includes(raw, `# ${date}`, '标题占位符被替换')
      includes(raw, `日期 ${date} `, '日期占位符被替换')
      ok(!raw.includes('{{'), '没有残留的占位符')
      includes(raw, '- [ ]', '模板其余内容原样保留')
      // 标签与关联在 frontmatter 里;正文刻意没有这两个词,断言不会误中
      const front = raw.slice(0, raw.indexOf('\n---\n', 4))
      includes(front, '日记', '模板标签跟到日记')
      includes(front, '演示服务', '模板关联跟到日记')

      // 往日记里写一行,再点一次「今天的日记」:应打开同一篇且不覆盖
      await ctx.cdp.eval(`(() => {
        const v = document.querySelector('.notes-editor-pane .cm-content')?.cmTile?.root?.view
        if (!v) return false
        v.dispatch({ changes: { from: v.state.doc.length, insert: '我写的一行\\n' } })
        return true
      })()`)
      await ctx.waitSaved()
      await ctx.newDoc('daily')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-title')?.value === ${JSON.stringify(date)}`,
        { timeout: 10_000, message: '再次打开同一篇日记' }
      )
      eq(dailyFiles(ctx.profileDir).length, 1, '没有产生第二篇(模板不算)')
      const again = readFileSync(notePath(ctx.profileDir, `${DIR}/${date}`), 'utf8')
      includes(again, '我写的一行', '已写的内容没有被模板覆盖')
    }
  },
  {
    id: 'daily/settings-dir',
    area: 'daily',
    title: '设置里改日记目录:落在「日常/日记/YYYY-MM-DD.md」;清空目录后落在笔记根层',
    tags: ['daily'],
    fixture: BASIC,
    async run(ctx) {
      clearDaily(ctx.profileDir)
      await applySettings(ctx, { dailyNoteDir: DIR, dailyNoteTemplate: '' })
      const date = today()

      await openNotesSettings(ctx)
      await setDailyDir(ctx, ALT_DIR)
      await backToNotes(ctx)
      await ctx.newDoc('daily')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-title')?.value === ${JSON.stringify(date)}`,
        { timeout: 10_000, message: '自定义目录里的日记打开' }
      )
      const altPath = notePath(ctx.profileDir, `${ALT_DIR}/${date}`)
      ok(existsSync(altPath), '日记落在设置里的「日常/日记」')
      ok(!existsSync(notePath(ctx.profileDir, `${DIR}/${date}`)), '没有落回默认「日记」目录')

      // 清空目录 = 笔记根层
      await openNotesSettings(ctx)
      await setDailyDir(ctx, '')
      await backToNotes(ctx)
      await ctx.newDoc('daily')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-title')?.value === ${JSON.stringify(date)}`,
        { timeout: 10_000, message: '根层日记打开' }
      )
      const rootPath = notePath(ctx.profileDir, date)
      ok(existsSync(rootPath), '目录清空后日记落在笔记根层')
      ok(existsSync(altPath), '改目录不会移动已有日记')
    }
  },
  {
    id: 'daily/no-template-after-clear',
    area: 'daily',
    title: '选中的模板可以在选择器里清掉:清掉后新建日记正文为空',
    tags: ['daily'],
    fixture: BASIC,
    async run(ctx) {
      clearDaily(ctx.profileDir)
      await applySettings(ctx, { dailyNoteDir: DIR, dailyNoteTemplate: '' })
      await seedTemplate(ctx)
      // 先选中,再在选择器里点「不使用模板」:清空必须真的生效
      await pickTemplate(ctx, TEMPLATE_ID)
      await pickTemplate(ctx, '')

      const date = today()
      await ctx.newDoc('daily')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-title')?.value === ${JSON.stringify(date)}`,
        { timeout: 10_000, message: '日记打开' }
      )
      const raw = readFileSync(notePath(ctx.profileDir, `${DIR}/${date}`), 'utf8')
      const body = raw.slice(raw.indexOf('\n---\n') + 5)
      eq(body.trim(), '', '清掉模板后正文为空')
    }
  },
  {
    id: 'daily/rail-folder-enters-calendar',
    area: 'daily',
    title: '日记目录像便签目录一样不展开;点目录名进日历;日记仍能被搜索命中并打开',
    tags: ['daily', 'rail'],
    fixture: BASIC,
    async run(ctx) {
      clearDaily(ctx.profileDir)
      await applySettings(ctx, { dailyNoteDir: DIR, dailyNoteTemplate: '' })
      await search(ctx, '')
      const date = today()
      await createDaily(ctx, date, '搜索关键词甲')
      await ctx.newDoc('daily')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-title')?.value === ${JSON.stringify(date)}`,
        { timeout: 10_000, message: '今天的日记打开' }
      )

      const rowSel = `.notes-folder-row[data-folder-path=${JSON.stringify(DIR)}]`
      const noteSel = `.notes-row[data-note-id=${JSON.stringify(`${DIR}/${date}`)}]`
      const shape = await ctx.cdp.eval(`(() => {
        const row = document.querySelector(${JSON.stringify(rowSel)})
        if (row === null) return { row: false }
        const btn = row.querySelector('.notes-folder-name')
        return {
          row: true,
          daily: row.dataset.dailyFolder === 'true',
          expanded: btn.getAttribute('aria-expanded'),
          newAct: row.querySelector('[data-folder-act="new"]') !== null,
          noteRow: document.querySelector(${JSON.stringify(noteSel)}) !== null,
          bar: document.querySelector('[data-daily-bar]') !== null
        }
      })()`)
      ok(shape.row === true, '左栏有日记目录行')
      ok(shape.daily === true, '日记目录行带 data-daily-folder')
      eq(shape.expanded, null, '日记目录没有 aria-expanded(不可展开)')
      ok(shape.newAct === false, '日记目录行不提供行内新建')
      ok(shape.noteRow === false, '日记不再逐篇出现在左栏')
      ok(shape.bar === true, '日记编辑器出现日期上下文条')

      // 点目录名 → 日历,目录行保持高亮
      await ctx.cdp.eval(`document.querySelector(${JSON.stringify(`${rowSel} .notes-folder-name`)})?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('[data-calendar]') !== null`, {
        timeout: 8000,
        message: '点日记目录进入日历'
      })
      eq(
        await ctx.cdp.eval(`document.querySelector(${JSON.stringify(rowSel)})?.classList.contains('selected')`),
        true,
        '日历打开时日记目录行保持选中'
      )

      // 搜索仍能命中(左栏不逐篇显示 != 数据被过滤掉)
      await search(ctx, '搜索关键词甲')
      await ctx.cdp.waitFor(`document.querySelector(${JSON.stringify(noteSel)}) !== null`, {
        timeout: 10_000,
        message: '搜索能命中日记'
      })
      await ctx.cdp.eval(`document.querySelector(${JSON.stringify(noteSel)})?.click()`)
      await ctx.cdp.waitFor(
        `document.querySelector('[data-daily-bar]') !== null && document.querySelector('[data-calendar]') === null`,
        { timeout: 8000, message: '点搜索结果打开日记,日历让位' }
      )
    }
  },
  {
    id: 'daily/root-dir-hidden-in-tree',
    area: 'daily',
    title: '日记目录为空(dailyNoteDir="")时,根层日期文件同样不逐篇铺开;搜索与日历仍可用',
    tags: ['daily', 'rail'],
    fixture: BASIC,
    async run(ctx) {
      clearDaily(ctx.profileDir)
      await applySettings(ctx, { dailyNoteDir: '', dailyNoteTemplate: '' })
      await search(ctx, '')
      const date = today()
      await createDaily(ctx, date, '根层搜索词乙', '')
      const noteSel = `.notes-row[data-note-id=${JSON.stringify(date)}]`

      await search(ctx, '根层搜索词乙')
      await ctx.cdp.waitFor(`document.querySelector(${JSON.stringify(noteSel)}) !== null`, {
        timeout: 10_000,
        message: '根层日记能被搜索命中'
      })
      await search(ctx, '')
      await ctx.cdp.waitFor(`document.querySelector(${JSON.stringify(noteSel)}) === null`, {
        timeout: 8000,
        message: '清空搜索后根层日记不出现在目录树'
      })

      await ctx.cdp.eval(`document.querySelector('[data-rail-calendar]')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('[data-calendar]') !== null`, {
        timeout: 8000,
        message: '根层日记仍可进入日历'
      })
      await ctx.cdp.waitFor(
        `document.querySelector('[data-calendar-day][data-date=${JSON.stringify(date)}]') !== null`,
        { timeout: 8000, message: '日历出现根层日记所在的日期' }
      )
    }
  },
  {
    id: 'daily/context-bar-nav',
    area: 'daily',
    title: '日期条:前一天/后一天切到相邻日记;返回日历落在当天;不改标题行与模式行的高度',
    tags: ['daily', 'calendar'],
    fixture: BASIC,
    async run(ctx) {
      clearDaily(ctx.profileDir)
      await applySettings(ctx, { dailyNoteDir: DIR, dailyNoteTemplate: '' })
      await search(ctx, '')
      const date = today()
      const prev = shiftDate(date, -1)
      const next = shiftDate(date, 1)
      await createDaily(ctx, prev, '前一天正文')
      await createDaily(ctx, date, '今天正文')
      await createDaily(ctx, next, '后一天正文')

      await ctx.newDoc('daily')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-title')?.value === ${JSON.stringify(date)}`,
        { timeout: 10_000, message: '今天的日记打开' }
      )
      const heights = await ctx.cdp.eval(`(() => ({
        hd: Math.round(document.querySelector('.notes-hd').getBoundingClientRect().height),
        meta: Math.round(document.querySelector('.notes-meta').getBoundingClientRect().height)
      }))()`)
      eq(heights.hd, 24, '标题行仍是 24px,日期条没有挤进去')
      eq(heights.meta, 30, '模式行仍是 30px')

      await ctx.cdp.eval(`document.querySelector('[data-daily-prev]')?.click()`)
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-title')?.value === ${JSON.stringify(prev)} && document.querySelector('[data-daily-date]')?.dataset.dailyDate === ${JSON.stringify(prev)}`,
        { timeout: 10_000, message: '前一天切换成功' }
      )
      await ctx.cdp.eval(`document.querySelector('[data-daily-next]')?.click()`)
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-title')?.value === ${JSON.stringify(date)}`,
        { timeout: 10_000, message: '后一天回到今天' }
      )
      await ctx.cdp.eval(`document.querySelector('[data-daily-next]')?.click()`)
      await ctx.cdp.waitFor(
        `document.querySelector('[data-daily-date]')?.dataset.dailyDate === ${JSON.stringify(next)}`,
        { timeout: 10_000, message: '再后一天到明天' }
      )

      await ctx.cdp.eval(`document.querySelector('[data-daily-calendar]')?.click()`)
      await ctx.cdp.waitFor(
        `document.querySelector('[data-calendar-detail-date]')?.dataset.calendarDetailDate === ${JSON.stringify(next)}`,
        { timeout: 8000, message: '返回日历选中当时那一天' }
      )
      eq(
        await ctx.cdp.eval(
          `document.querySelector('[data-calendar-day][data-selected="true"]')?.dataset.date`
        ),
        next,
        '日历格子的选中也是那一天'
      )
    }
  },
  {
    id: 'daily/pending-day',
    area: 'daily',
    title: '相邻日没有日记时不自动建文件:显示待定的一天,点创建才按模板落盘',
    tags: ['daily', 'calendar'],
    fixture: BASIC,
    async run(ctx) {
      clearDaily(ctx.profileDir)
      await applySettings(ctx, { dailyNoteDir: DIR, dailyNoteTemplate: '' })
      await search(ctx, '')
      const date = today()
      const next = shiftDate(date, 1)
      await createDaily(ctx, date, '今天正文')

      await ctx.newDoc('daily')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-title')?.value === ${JSON.stringify(date)}`,
        { timeout: 10_000, message: '今天的日记打开' }
      )
      await ctx.cdp.eval(`document.querySelector('[data-daily-next]')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('[data-daily-pending]') !== null`, {
        timeout: 10_000,
        message: '进入待定的一天'
      })
      eq(
        await ctx.cdp.eval(
          `document.querySelector('[data-daily-pending]')?.dataset.dailyPendingDate`
        ),
        next,
        '待定的是明天'
      )
      ok(
        !existsSync(notePath(ctx.profileDir, `${DIR}/${next}`)),
        '没有自动创建文件'
      )

      await ctx.cdp.eval(`document.querySelector('[data-daily-create]')?.click()`)
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-title')?.value === ${JSON.stringify(next)} && document.querySelector('[data-daily-pending]') === null`,
        { timeout: 10_000, message: '创建后打开明天的日记' }
      )
      ok(existsSync(notePath(ctx.profileDir, `${DIR}/${next}`)), '点创建后文件落盘')
      eq(
        await ctx.cdp.eval(`document.querySelector('[data-daily-date]')?.dataset.dailyDate`),
        next,
        '日期条跟着到明天'
      )
    }
  },
  {
    id: 'daily/live-default-and-modes',
    area: 'daily',
    // 实时编辑器以主干为准:日记的「实时」是 Milkdown,不再是活动行源码,也没有第四档。
    title:
      '日记默认实时(与普通笔记同一套排版编辑器):源码区隐藏;实时/只编辑/只预览互切。普通笔记仍是一枚按钮,不是四档',
    tags: ['daily', 'live'],
    fixture: BASIC,
    async run(ctx) {
      clearDaily(ctx.profileDir)
      await applySettings(ctx, { dailyNoteDir: DIR, dailyNoteTemplate: '' })
      await search(ctx, '')
      const date = today()
      const body = '# 今天\n\n## 小节\n\n**粗体** 和 `代码`\n'
      await createDaily(ctx, date, body)

      const viewKeyBefore = await ctx.cdp.eval(`localStorage.getItem('launcherNotesViewMode')`)
      await ctx.newDoc('daily')
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .ProseMirror h2') !== null`, {
        timeout: 10_000,
        message: '日记以实时档打开,标题已排版'
      })

      const live = await ctx.cdp.eval(`(() => {
        const pane = document.querySelector('.notes-editor-pane')
        return {
          pressed: document.querySelector('[data-mode="live"]')?.getAttribute('aria-pressed'),
          modes: [...document.querySelectorAll('.notes-mode-btn')].map((el) => el.dataset.mode ?? '').join(','),
          milk: document.querySelector('.notes-milk') !== null,
          sourceHidden: pane !== null && getComputedStyle(pane).display === 'none',
          strong: document.querySelector('.notes-milk strong') !== null,
          toolbar: document.querySelector('.notes-toolbar') !== null,
          oldLive: document.querySelector('.note-editor-host.md-live') !== null
        }
      })()`)
      eq(live.pressed, 'true', '实时按钮处于按下状态')
      eq(live.modes, 'live,edit,preview', '日记是实时 / 只编辑 / 只预览')
      ok(live.milk === true && live.sourceHidden === true, '实时是排版编辑器,源码区隐藏')
      ok(live.strong === true, '行内粗体已排版')
      ok(live.toolbar === true, '实时仍有排版工具条')
      ok(live.oldLive === false, '不再挂旧的活动行渲染')

      await ctx.cdp.eval(`document.querySelector('[data-mode="edit"]')?.click()`)
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-preview') === null && document.querySelector('.notes-milk') === null && document.querySelector('.notes-editor-pane') !== null && getComputedStyle(document.querySelector('.notes-editor-pane')).display !== 'none'`,
        { timeout: 8000, message: '只编辑:只见源码' }
      )

      await ctx.cdp.eval(`document.querySelector('[data-mode="preview"]')?.click()`)
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-milk') === null && document.querySelector('.notes-preview-body') !== null && getComputedStyle(document.querySelector('.notes-editor-pane')).display === 'none' && document.querySelector('.notes-toolbar') === null && document.querySelector('[data-notes-footer]') !== null`,
        { timeout: 8000, message: '只预览:只读排版,通用底栏' }
      )

      await ctx.cdp.eval(`document.querySelector('[data-mode="live"]')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('.notes-milk .ProseMirror h2') !== null`, {
        timeout: 8000,
        message: '切回实时恢复排版编辑器'
      })

      eq(
        await ctx.cdp.eval(`localStorage.getItem('launcherNotesViewMode')`),
        viewKeyBefore,
        '日记模式不写普通笔记的视图 key'
      )
      eq(
        await ctx.cdp.eval(`localStorage.getItem('launcherNotesDailyViewMode')`),
        'live',
        '日记视图 key 独立记录'
      )

      // 日记不在左栏逐篇铺开,点到的是普通笔记。它只有一枚切换,指向与当前档相反的那一档。
      const opened = await ctx.cdp.eval(`(() => {
        const row = [...document.querySelectorAll('.notes-row[data-note-id]')].find(
          (el) => el.dataset.noteId !== '' && !el.dataset.noteId.endsWith(${JSON.stringify(date)})
        )
        if (row === undefined) return false
        row.click()
        return true
      })()`)
      ok(opened === true, '点开一篇普通笔记')
      await ctx.cdp.waitFor(
        `(() => {
          const btns = [...document.querySelectorAll('.notes-mode-btn')]
          if (btns.length !== 1 || btns[0].dataset.mode !== undefined) return false
          const stored = localStorage.getItem('launcherNotesViewMode')
          const label = btns[0].getAttribute('aria-label')
          const milk = document.querySelector('.notes-milk') !== null
          if (stored === 'edit' || stored === 'split') return label === '实时' && !milk
          return label === '源码' && milk
        })()`,
        { timeout: 8000, message: '普通笔记是一枚实时/源码按钮,不是四档' }
      )
    }
  },
  {
    id: 'daily/live-code-click-duplicate',
    area: 'daily',
    // 旧的活动行渲染才会「点中一块才露出源码」。主干的实时档里两个围栏一直都是各自的代码块。
    title: '日记实时档里两个内容相同的代码块各自独立:点第二个并输入,只改第二个',
    tags: ['daily', 'live'],
    fixture: BASIC,
    async run(ctx) {
      clearDaily(ctx.profileDir)
      await applySettings(ctx, { dailyNoteDir: DIR, dailyNoteTemplate: '' })
      await search(ctx, '')
      const date = today()
      const body = '\n```js\nsame code\n```\n\n```js\nsame code\n```'
      await createDaily(ctx, date, body)

      await ctx.newDoc('daily')
      await ctx.cdp.waitFor(
        `document.querySelectorAll('.notes-milk .milkdown-code-block').length === 2`,
        { timeout: 10_000, message: '两个代码块都在实时档里' }
      )
      const point = await ctx.cdp.json(`(() => {
        const blocks = [...document.querySelectorAll('.notes-milk .milkdown-code-block')]
        const target = blocks[1]?.querySelector('.cm-content') ?? blocks[1]
        const box = target?.getBoundingClientRect()
        return box && box.width > 0 && box.height > 0
          ? { x: box.left + Math.min(24, box.width / 2), y: box.top + Math.min(12, box.height / 2) }
          : null
      })()`)
      ok(point !== null, '量到第二个代码块')
      await ctx.cdp.click(point.x, point.y)
      await ctx.typeText('ZZ')
      await ctx.waitForNode(async () => {
        const source = await ctx.body()
        const blocks = [...source.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map((match) => match[1])
        return (
          blocks.length === 2 &&
          blocks.filter((block) => block.includes('ZZ')).length === 1 &&
          blocks.some((block) => block.trim() === 'same code')
        )
      }, '只有被点的那一块写进了 ZZ')
    }
  },
  {
    id: 'daily/live-task-toggle',
    area: 'daily',
    // 复选框从活动行里的 input 换成实时档的 role=checkbox,勾选、写盘和撤销仍然要成立。
    title:
      '日记实时档的任务项可勾选:点一下翻转源码 [ ] ↔ [x],正文空格原样保留,撤销可恢复',
    tags: ['daily', 'live'],
    fixture: BASIC,
    async run(ctx) {
      clearDaily(ctx.profileDir)
      await applySettings(ctx, { dailyNoteDir: DIR, dailyNoteTemplate: '' })
      await search(ctx, '')
      const date = today()
      const file = notePath(ctx.profileDir, `${DIR}/${date}`)
      await createDaily(ctx, date, '# 今天\n\n- [ ] 买奶\n- [x] 写周报\n')

      await ctx.newDoc('daily')
      await ctx.cdp.waitFor(`document.querySelectorAll('.notes-milk .md-task-box').length === 2`, {
        timeout: 10_000,
        message: '两个任务行都渲染成复选框'
      })
      eq(
        await ctx.cdp.eval(
          `[...document.querySelectorAll('.notes-milk .md-task-box')].map((el) => el.getAttribute('aria-checked')).join(',')`
        ),
        'false,true',
        '复选框状态来自源码'
      )
      eq(
        await ctx.cdp.eval(
          `document.querySelector('.notes-milk .md-task-box')?.getAttribute('role')`
        ),
        'checkbox',
        '是可点的复选框,不是 ☐ 字形'
      )

      const pointOf = async (index) => {
        const point = await ctx.cdp.json(`(() => {
          const box = document.querySelectorAll('.notes-milk .md-task-box')[${index}]
          const rect = box?.getBoundingClientRect()
          return rect && rect.width > 0
            ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
            : null
        })()`)
        ok(point !== null, `量到第 ${index + 1} 个任务框`)
        return point
      }

      await ctx.cdp.click((await pointOf(0)).x, (await pointOf(0)).y)
      await ctx.cdp.waitFor(
        `document.querySelectorAll('.notes-milk .md-task-box')[0]?.getAttribute('aria-checked') === 'true'`,
        { timeout: 5000, message: '点击后复选框勾上' }
      )
      await ctx.waitForNode(
        () => (existsSync(file) ? readFileSync(file, 'utf8') : '').includes('- [x] 买奶'),
        '勾选写入文件,空格保留',
        { timeout: 10_000 }
      )

      await ctx.cdp.click((await pointOf(0)).x, (await pointOf(0)).y)
      await ctx.cdp.waitFor(
        `document.querySelectorAll('.notes-milk .md-task-box')[0]?.getAttribute('aria-checked') === 'false'`,
        { timeout: 5000, message: '再点一次取消勾选' }
      )
      await ctx.waitForNode(
        () => (existsSync(file) ? readFileSync(file, 'utf8') : '').includes('- [ ] 买奶'),
        '取消后源码回到 [ ]',
        { timeout: 10_000 }
      )

      // 实时档把 ⌘Z 转给藏着的源码编辑器,不需要把焦点塞进 display:none 的源码区。
      await ctx.pressLetter('z', 4)
      await ctx.cdp.waitFor(
        `document.querySelectorAll('.notes-milk .md-task-box')[0]?.getAttribute('aria-checked') === 'true'`,
        { timeout: 5000, message: '撤销后重新勾上' }
      )
    }
  }
]

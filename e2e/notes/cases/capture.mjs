// 快速便签小窗。
//
// 全局快捷键是系统级的,CDP 触发不到;这里走「新增」菜单这条同一个 open() 入口。
// 小窗是第二个渲染进程,ctx.quickNoteWindow() 按 URL 连上去。
// 保存落在「便签/」目录(设置默认),主窗口靠 notes:changed 广播出现在左栏。
// 2026-11:保存后小窗不收起,继续置顶在桌面上;Esc 或关闭按钮才收起。再开一次是另一张。
// 2026-11 之后:非空内容自动保存,不再有保存按钮。落盘看 data-quick-note-pinned,窗口本身一直置顶。
// 成功不再闪「已保存」。展开时标题栏不重复正文第一行;收起后那一条才显示截断标题。

import { existsSync, readdirSync, readFileSync, chmodSync, statSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { seedNotes } from '../lib/app.mjs'
import { eq, includes, ok } from '../lib/assert.mjs'
import { sleep } from '../lib/cdp.mjs'
import { BASIC } from '../lib/fixtures.mjs'

const STICKY_DIR = '便签'

/** 浮点断言:SVG 缩放后的墨迹尺寸允许一点点取整误差 */
function near(actual, expected, tol = 0.15) {
  return Math.abs(actual - expected) <= tol
}

/** 便签目录里的 .md(不含子目录) */
function stickyFiles(profileDir) {
  const dir = join(profileDir, 'notes', STICKY_DIR)
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter((name) => name.endsWith('.md'))
}

/** 用例之间共用一个 profile,清掉上一条留下的便签文件 */
function clearStickies(profileDir) {
  for (const name of stickyFiles(profileDir)) {
    rmSync(join(profileDir, 'notes', STICKY_DIR, name))
  }
}

/** 直接写一篇便签文件。墙按文件出现,不经过小窗。目录要先在,扫描才认它是便签目录 */
function seedSticky(profileDir, name, body) {
  seedNotes(profileDir, [{ title: name, file: `${STICKY_DIR}/${name}.md`, body }])
}

/** 写一张便签并收起。上一张关掉之后要等新窗显示再连，否则会连回已经销毁的连接 */
async function writeSticky(ctx, title, body) {
  const previous = ctx.quickTargetId
  await ctx.openQuickNote()
  await ctx.waitForNode(async () => (await ctx.quickNoteShown()) === true, `${title} 的小窗显示了`)
  const page =
    previous === undefined
      ? await ctx.quickNoteWindow()
      : await ctx.adoptQuickNote(previous, `${title} 的输入框出现`)
  await ctx.quickNoteType(`${title}\n${body}`)
  await ctx.waitForNode(
    async () =>
      (await page.eval(
        `document.querySelector('[data-quick-note-pinned]')?.getAttribute('data-quick-note-pinned')`
      )) === 'true',
    `${title} 已保存`
  )
  void page.eval(`window.launcher.quickNote.hide()`, { awaitPromise: true }).catch(() => {})
  await ctx.waitForNode(async () => (await ctx.quickNoteShown()) === false, `${title} 已收起`)
}

/** 点底栏的便签入口,主区切到卡片墙。它不再是文件树里的目录行 */
async function openStickyWall(ctx) {
  await ctx.cdp.waitFor(
    `document.querySelector('[data-rail-sticky]') !== null`,
    { timeout: 8000, message: '便签入口出现在左栏底栏' }
  )
  await ctx.cdp.eval(`document.querySelector('[data-rail-sticky]')?.click()`)
  await ctx.cdp.waitFor(`document.querySelector('[data-sticky-wall]') !== null`, {
    timeout: 8000,
    message: '主区切到便签卡片墙'
  })
}

export default [
  {
    id: 'capture/rail-entry',
    area: 'capture',
    title: '左栏底栏常驻「便签」按钮:点它打开卡片墙,目录为空时按钮仍在',
    tags: ['capture'],
    fixture: BASIC,
    async run(ctx) {
      // 1) 正常列表下,底栏按钮打开卡片墙(不再直接开快速便签小窗)
      const entry = await ctx.cdp.json(`(() => {
        const el = document.querySelector('[data-rail-sticky]')
        if (el === null) return null
        const r = el.getBoundingClientRect()
        const footer = document.querySelector('.notes-rail-ft')?.getBoundingClientRect()
        return {
          label: el.textContent?.trim() ?? '',
          visible: r.width > 0 && r.height > 0,
          inFooter: footer !== undefined && r.top >= footer.top - 1 && r.bottom <= footer.bottom + 1
        }
      })()`)
      ok(entry !== null, '左栏底部有便签入口')
      ok(entry.visible, '入口可见')
      ok(entry.inFooter, '入口在左栏底栏里')
      eq(entry.label, '便签', '按钮文字')

      await ctx.cdp.eval(`document.querySelector('[data-rail-sticky]')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('[data-sticky-wall]') !== null`, {
        timeout: 8000,
        message: '点底栏按钮打开卡片墙'
      })
      // 离开卡片墙(它也是空态的一种页面,留着会挡住下一步的首次引导断言)
      await ctx.cdp.eval(`document.querySelector('[data-rail-calendar]')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('[data-calendar]') !== null`, {
        timeout: 8000,
        message: '点底栏日历离开卡片墙'
      })

      // 2) 新建一篇临时笔记再删掉它,回到空态:底栏入口不跟着消失。
      // 不删夹具里的主笔记 —— 删除进系统废纸篓,下一条用例的 reset 找不回来。
      const TEMP = 'E2E 空态便签'
      await ctx.newDoc('note')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-create-fields .notes-create-name') !== null`,
        { timeout: 5000, message: '出现新建名字输入框' }
      )
      await ctx.cdp.type(TEMP)
      await ctx.press('Enter')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-title')?.value?.includes(${JSON.stringify(TEMP)}) === true`,
        { timeout: 15_000, message: '临时笔记自动打开' }
      )
      await ctx.cdp.eval(`document.querySelector('.notes-hd-actions .notes-act.danger')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('#dangerModal.open') !== null`, {
        message: '删除前弹出二次确认'
      })
      await ctx.cdp.eval(`document.querySelector('#dangerModal .d-btn.red')?.click()`)
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-main-empty .notes-firstrun-title') !== null`,
        { timeout: 10_000, message: '删除后回到空态' }
      )
      ok(
        (await ctx.cdp.eval(
          `document.querySelector('[data-rail-sticky]')?.getBoundingClientRect().width > 0`
        )) === true,
        '空态下便签入口仍在'
      )
    }
  },
  {
    id: 'capture/rail-icon',
    area: 'capture',
    title:
      '左栏底栏便签入口图标分两态:未选中折角线框、accent2;选中换实心翻角、accent,14px 槽,两态墨迹外框一样大,读屏跳过。2026-12 起便签不再是目录行,入口移到底栏',
    tags: ['capture'],
    fixture: BASIC,
    async run(ctx) {
      const TEMP = 'E2E 图标对照'
      clearStickies(ctx.profileDir)
      seedSticky(ctx.profileDir, 'E2E 图标', '图标')
      try {
        await ctx.cdp.waitFor(
          `document.querySelector('[data-rail-sticky]') !== null`,
          { timeout: 8000, message: '便签入口出现在左栏底栏' }
        )

        // 新建一个临时目录:创建即选中,让便签行回到未选中态。不依赖上一条用例留下的选择
        await ctx.newDoc('folder')
        await ctx.cdp.waitFor(
          `document.querySelector('.notes-folder-edit .notes-folder-input') !== null`,
          { timeout: 5000, message: '出现新建目录输入框' }
        )
        await ctx.cdp.type(TEMP)
        await ctx.press('Enter')
        await ctx.cdp.waitFor(
          `document.querySelector('.notes-folder-row[data-folder-path=${JSON.stringify(TEMP)}]')?.classList.contains('selected') === true`,
          { timeout: 10_000, message: '临时目录建好且被选中' }
        )

        const readIcon = async () =>
          ctx.cdp.json(`(() => {
            const row = document.querySelector('[data-rail-sticky]')
            const wrapper = row?.querySelector('i.notes-folder-sticky')
            const svg = wrapper?.querySelector('svg.notes-folder-sticky-icon')
            const box = svg?.getBoundingClientRect()
            const probe = (token) => {
              const el = document.createElement('span')
              el.style.position = 'absolute'
              el.style.color = token
              document.body.append(el)
              const color = getComputedStyle(el).color
              el.remove()
              return color
            }
            return {
              selected: row?.dataset.active === 'true',
              name: row?.querySelector('span')?.textContent ?? '',
              wrapper: wrapper?.className ?? '',
              hidden: wrapper?.getAttribute('aria-hidden') ?? '',
              variant: svg?.getAttribute('data-sticky-icon') ?? '',
              paths: svg?.querySelectorAll('path').length ?? 0,
              filled: svg?.querySelector('path[fill="currentColor"]') !== null,
              fillColor: (() => {
                const filled = svg?.querySelector('path[fill="currentColor"]')
                return filled === null || filled === undefined ? '' : getComputedStyle(filled).fill
              })(),
              viewBox: svg?.getAttribute('viewBox') ?? '',
              width: box === undefined ? 0 : Math.round(box.width),
              height: box === undefined ? 0 : Math.round(box.height),
              // getBBox 不含描边,正好用来把线框(还要往外扩半个描边)和填充两种墨迹口径对齐
              bbox: (() => {
                if (svg === null || svg === undefined) return null
                const b = svg.getBBox()
                return {
                  x: Math.round(b.x * 100) / 100,
                  y: Math.round(b.y * 100) / 100,
                  w: Math.round(b.width * 100) / 100,
                  h: Math.round(b.height * 100) / 100
                }
              })(),
              color: wrapper === null || wrapper === undefined ? '' : getComputedStyle(wrapper).color,
              stroke: svg === null || svg === undefined ? '' : getComputedStyle(svg).stroke,
              faLeft: row?.querySelectorAll('.fa-note-sticky, .fa-folder, .fa-folder-open').length ?? -1,
              accent: probe('var(--accent)'),
              accent2: probe('var(--accent2)')
            }
          })()`)

        const idle = await readIcon()
        eq(idle.selected, false, '临时目录选中时便签行未选中')
        eq(idle.name, STICKY_DIR, '还是便签那一行')
        eq(idle.wrapper, 'notes-folder-sticky', '便签图标不是 Font Awesome 素材')
        eq(idle.hidden, 'true', '图标是装饰,读屏跳过')
        eq(idle.variant, 'fold', '未选中是折角线框')
        eq(idle.paths, 2, '折角线框有纸面和折线两条 path')
        eq(idle.filled, false, '未选中没有实心翻角')
        eq(idle.fillColor, '', '未选中没有填充路径')
        eq(idle.viewBox, '0 0 24 24', '和目录图标同一套 24 网格')
        eq(idle.width, 14, '图标占 14px 槽')
        eq(idle.height, 14, '图标占 14px 槽')
        eq(idle.color, idle.accent2, '未选中和普通目录同色')
        eq(idle.stroke, idle.accent2, '描边跟随 currentColor')
        eq(idle.faLeft, 0, '这一行不再留 Font Awesome 图标')
        ok(near(idle.bbox.w, 15.2), `未选中折角线框路径宽 15.2,实际 ${idle.bbox.w}`)
        ok(near(idle.bbox.h, 16.8), `未选中折角线框路径高 16.8,实际 ${idle.bbox.h}`)

        await ctx.cdp.eval(`document.querySelector('[data-rail-sticky]')?.click()`)
        await ctx.cdp.waitFor(
          `document.querySelector('[data-rail-sticky]')?.dataset.active === 'true' && document.querySelector('[data-sticky-wall]') !== null`,
          { timeout: 8000, message: '便签入口选中并打开卡片墙' }
        )

        const active = await readIcon()
        eq(active.selected, true, '便签行处于选中态')
        eq(active.variant, 'fold-solid', '选中换成实心翻角')
        eq(active.paths, 1, '选中是一整块带实心翻角的路径')
        eq(active.filled, true, '翻角是实心的')
        eq(active.fillColor, active.accent, '翻角填充跟随 accent')
        eq(active.viewBox, '0 0 24 24', '两个状态同一 24 网格')
        eq(active.width, 14, '两个状态同为 14px 槽')
        eq(active.height, 14, '两个状态同为 14px 槽')
        eq(active.color, active.accent, '选中用 accent')
        eq(active.stroke, active.accent, '描边跟随 currentColor')
        // 未选中是 1.7 线框,墨迹要往外扩半个描边;选中是填充,墨迹就到自身边界。
        // 选中按「线框 + 描边」放大,两态墨迹才一样大(旧版按路径边界缩放,选中看起来小约 10%)
        ok(
          near(active.bbox.w, idle.bbox.w + 1.7, 0.2),
          `选中墨迹宽应等于线框宽加描边 ${idle.bbox.w + 1.7},实际 ${active.bbox.w}`
        )
        ok(
          near(active.bbox.h, idle.bbox.h + 1.7, 0.2),
          `选中墨迹高应等于线框高加描边 ${idle.bbox.h + 1.7},实际 ${active.bbox.h}`
        )
        ok(near(active.bbox.x + active.bbox.w / 2, 12, 0.1), '两态横向中心都在 12')
        ok(near(active.bbox.y + active.bbox.h / 2, 12, 0.1), '两态纵向中心都在 12')

        // 清掉临时目录,不给后面的用例留一个空目录
        await ctx.cdp.eval(
          `document.querySelector('.notes-folder-row[data-folder-path=${JSON.stringify(TEMP)}] [data-folder-act="delete"]')?.click()`
        )
        await ctx.cdp.waitFor(
          `document.querySelector('#dangerModal')?.classList.contains('open') === true`,
          { timeout: 3000, message: '删除目录前出现确认' }
        )
        await ctx.cdp.eval(`document.querySelector('#dangerModal .d-btn.red')?.click()`)
        await ctx.cdp.waitFor(
          `document.querySelector('.notes-folder-row[data-folder-path=${JSON.stringify(TEMP)}]') === null`,
          { timeout: 5000, message: '临时目录删掉' }
        )
      } finally {
        clearStickies(ctx.profileDir)
      }
    }
  },
  {
    id: 'capture/rail-shortcuts',
    area: 'capture',
    title:
      '便签和日记不再出现在列表里:日历和便签都在底栏,搜索时底栏入口仍在,便签入口打开卡片墙',
    tags: ['capture', 'daily', 'rail'],
    fixture: BASIC,
    async run(ctx) {
      const TEMP = 'E2E 入口对照'
      await ctx.cdp.waitFor(
        `document.querySelector('[data-rail-sticky]') !== null && document.querySelector('[data-rail-calendar]') !== null`,
        { timeout: 8000, message: '底栏有便签和日历入口' }
      )
      await ctx.newDoc('folder')
      await ctx.cdp.waitFor(`document.querySelector('.notes-folder-edit .notes-folder-input') !== null`, {
        timeout: 5000,
        message: '出现新建目录输入框'
      })
      await ctx.cdp.type(TEMP)
      await ctx.press('Enter')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-folder-row[data-folder-path=${JSON.stringify(TEMP)}]') !== null`,
        { timeout: 10_000, message: '临时目录建好' }
      )

      const shape = await ctx.cdp.json(`(() => {
        const sticky = document.querySelector('[data-rail-sticky]')
        const calendar = document.querySelector('[data-rail-calendar]')
        const ft = document.querySelector('.notes-rail-ft')?.getBoundingClientRect()
        const inside = (el) => {
          if (el === null || ft === undefined) return false
          const r = el.getBoundingClientRect()
          return r.width > 0 && r.height > 0 && r.top >= ft.top - 1 && r.bottom <= ft.bottom + 1
        }
        return {
          stickyFolder: document.querySelector('.notes-folder-row[data-folder-path="便签"]') !== null,
          dailyFolder: document.querySelector('.notes-folder-row[data-folder-path="日记"]') !== null,
          entries: document.querySelectorAll('[data-rail-entry]').length,
          stickyInFooter: inside(sticky),
          calendarInFooter: inside(calendar),
          stickyLabel: sticky?.querySelector('span')?.textContent ?? '',
          calendarLabel: calendar?.querySelector('span')?.textContent ?? ''
        }
      })()`)
      eq(shape.stickyFolder, false, '便签不在文件树里')
      eq(shape.dailyFolder, false, '日记不在文件树里')
      eq(shape.entries, 0, '列表里不再有置顶下的功能入口')
      eq(shape.stickyInFooter, true, '便签入口在底栏')
      eq(shape.calendarInFooter, true, '日历入口在底栏')
      eq(shape.stickyLabel, '便签', '底栏便签文案')
      eq(shape.calendarLabel, '日历', '底栏日历文案')

      await ctx.cdp.eval(`(() => {
        const input = document.querySelector('.notes-rail-search input')
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
        setter.call(input, 'E2E')
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })()`)
      await ctx.cdp.waitFor(`document.querySelector('.notes-row[data-note-id="E2E 主笔记"]') !== null`, {
        timeout: 5000,
        message: '搜索出现结果'
      })
      ok(
        (await ctx.cdp.eval(
          `document.querySelector('[data-rail-sticky]')?.getBoundingClientRect().width > 0 && document.querySelector('[data-rail-calendar]')?.getBoundingClientRect().width > 0`
        )) === true,
        '搜索时底栏入口仍在'
      )
      await ctx.cdp.eval(`(() => {
        const input = document.querySelector('.notes-rail-search input')
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
        setter.call(input, '')
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })()`)

      await ctx.cdp.eval(`document.querySelector('[data-rail-sticky]')?.click()`)
      await ctx.cdp.waitFor(
        `document.querySelector('[data-sticky-wall]') !== null && document.querySelector('[data-rail-sticky]')?.dataset.active === 'true'`,
        { timeout: 8000, message: '点底栏便签打开卡片墙并高亮' }
      )
      await ctx.cdp.eval(`document.querySelector('[data-rail-calendar]')?.click()`)
      await ctx.cdp.waitFor(
        `document.querySelector('[data-calendar]') !== null && document.querySelector('[data-rail-calendar]')?.dataset.active === 'true'`,
        { timeout: 8000, message: '点底栏日历进入日历并高亮' }
      )

      await ctx.cdp.eval(
        `document.querySelector('.notes-folder-row[data-folder-path=${JSON.stringify(TEMP)}] [data-folder-act="delete"]')?.click()`
      )
      await ctx.cdp.waitFor(`document.querySelector('#dangerModal')?.classList.contains('open') === true`, {
        timeout: 3000,
        message: '删除目录前出现确认'
      })
      await ctx.cdp.eval(`document.querySelector('#dangerModal .d-btn.red')?.click()`)
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-folder-row[data-folder-path=${JSON.stringify(TEMP)}]') === null`,
        { timeout: 5000, message: '临时目录删掉' }
      )
    }
  },
  {
    id: 'capture/save-from-menu',
    area: 'capture',
    title: '从「新增」打开便签小窗,两行内容自动保存到「便签/」并出现在左栏(不再要点保存)',
    tags: ['capture'],
    fixture: BASIC,
    async run(ctx) {
      clearStickies(ctx.profileDir)
      await ctx.openQuickNote()
      const q = await ctx.quickNoteWindow()
      await ctx.quickNoteType('采购清单\n牛奶 两盒')
      eq(await ctx.quickNoteText(), '采购清单\n牛奶 两盒', '输入进去了')
      // 2026-11:标题栏不再重复正文标题。这行字只在编辑器第一行
      // 标题按钮常驻(为了收起/展开的过渡),展开态用 opacity 和 pointer-events 藏起来
      eq(
        await q.eval(`(() => {
          const el = document.querySelector('[data-quick-note-title]')
          if (el === null) return 'missing'
          const style = getComputedStyle(el)
          const opacity = Number.parseFloat(style.opacity)
          return [opacity, style.pointerEvents, el.getAttribute('aria-hidden')].join('/')
        })()`),
        '0/none/true',
        '展开时标题栏没有可点的标题'
      )
      eq(
        await q.eval(`document.querySelector('.quick-note-editor .cm-line')?.textContent ?? ''`),
        '采购清单',
        '第一行仍是标题'
      )
      eq(
        await q.eval(`document.querySelector('.quick-note-save') === null`),
        true,
        '不再有手动保存按钮'
      )
      // 2026-11:输入后自动落盘,窗口留在桌面上
      await ctx.waitForNode(
        async () =>
          (await ctx.quickNoteShown()) === true &&
          (await q.eval(`document.querySelector('[data-quick-note-pinned]')?.getAttribute('data-quick-note-pinned')`)) ===
            'true',
        '保存后小窗仍置顶,并标成已钉住'
      )
      eq(await ctx.quickNoteText(), '采购清单\n牛奶 两盒', '保存后内容还在窗口里')
      const created = stickyFiles(ctx.profileDir)
      eq(created.length, 1, `便签目录多了一篇, 实际 ${created.join(', ')}`)
      const raw = readFileSync(join(ctx.profileDir, 'notes', '便签', created[0]), 'utf8')
      includes(raw, 'title: 采购清单', 'frontmatter 带标题')
      includes(raw, '牛奶 两盒', '正文是除第一行外的内容')
      // 主窗口靠广播刷新(目录监听非递归,不会自己看到子目录写入)。
      // 便签不再一篇一行,点底栏的便签入口后主区是卡片
      await openStickyWall(ctx)
      await ctx.cdp.waitFor(
        `document.querySelector('[data-sticky-card]')?.querySelector('.sticky-wall-card-title')?.textContent === '采购清单'`,
        { timeout: 8000, message: '主区卡片墙出现这篇便签' }
      )
    }
  },
  {
    id: 'capture/empty-keeps-draft',
    area: 'capture',
    title: '空内容不自动落盘,也不再因为空而报错',
    tags: ['capture'],
    fixture: BASIC,
    async run(ctx) {
      clearStickies(ctx.profileDir)
      await ctx.openQuickNote()
      const q = await ctx.quickNoteWindow()
      // 空窗停一会儿:自动保存不该凭空建文件,也不再弹「写点什么」
      await sleep(900)
      eq(
        await q.eval(`document.querySelector('[data-quick-note-error]') === null`),
        true,
        '空内容不再报错'
      )
      eq(stickyFiles(ctx.profileDir).length, 0, '没有写出任何文件')
      // 收起不产生文件
      await ctx.quickNoteClose()
      await ctx.waitForNode(async () => (await ctx.quickNoteShown()) === false, '关闭按钮收起小窗')
      eq(stickyFiles(ctx.profileDir).length, 0, '收起后仍然没有文件')
    }
  },
  {
    id: 'capture/reuses-window',
    area: 'capture',
    title: '空窗收起再开仍是同一个窗口;写过字会落盘,不再当未保存草稿留着',
    tags: ['capture'],
    fixture: BASIC,
    async run(ctx) {
      await ctx.openQuickNote()
      await ctx.quickNoteWindow()
      eq(await ctx.quickNoteWindowCount(), 1, '只有一个便签 target')
      await ctx.quickNoteClose()
      await ctx.waitForNode(async () => (await ctx.quickNoteShown()) === false, '第一次收起')
      // 空窗才复用。写过字会自动落盘,收起就是关掉,不再把草稿藏在隐藏窗里
      await ctx.openQuickNote()
      await ctx.waitForNode(async () => (await ctx.quickNoteShown()) === true, '再次显示')
      eq(await ctx.quickNoteWindowCount(), 1, '仍然只有一个便签 target')
      eq(await ctx.quickNoteText(), '', '空窗收起后再开,仍是空的')
    }
  },
  {
    id: 'capture/save-failure-keeps-text',
    area: 'capture',
    title: '便签目录只读时保存失败,窗内保留内容并显示错误',
    tags: ['capture'],
    fixture: BASIC,
    async run(ctx) {
      clearStickies(ctx.profileDir)
      const dir = join(ctx.profileDir, 'notes', '便签')
      // 目录不存在时 create() 会自己建;先建出来再去掉写权限
      const { mkdirSync } = await import('node:fs')
      mkdirSync(dir, { recursive: true })
      const mode = statSync(dir).mode
      chmodSync(dir, 0o555)
      try {
        await ctx.openQuickNote()
        await ctx.quickNoteType('写不进去\n这一笔')
        // 自动保存失败后不会自己按节拍重试;这里再按一次 ⌘↩,确认同一段仍失败而不是刷屏
        await ctx.quickNoteSaveByKey()
        await ctx.waitForNode(async () => (await ctx.quickNoteError()) !== null, '窗内显示保存失败')
        includes(await ctx.quickNoteError(), '保存失败', '错误文案')
        eq(await ctx.quickNoteText(), '写不进去\n这一笔', '失败后内容还在')
        ok((await ctx.quickNoteShown()) === true, '小窗没有收起')
        eq(stickyFiles(ctx.profileDir).length, 0, '没有写出文件')
      } finally {
        chmodSync(dir, mode)
      }
      // 权限恢复后同一窗口能把留下的内容保存出去
      await sleep(100)
      await ctx.quickNoteSaveByKey()
      await ctx.waitForNode(
        async () =>
          (await ctx.quickNoteShown()) === true &&
          (await ctx.quickCdp.eval(
            `document.querySelector('[data-quick-note-pinned]')?.getAttribute('data-quick-note-pinned')`
          )) === 'true',
        '恢复权限后保存成功,窗口继续留在桌面上'
      )
      eq(stickyFiles(ctx.profileDir).length, 1, '便签落盘')
      eq(await ctx.quickNoteError(), null, '成功后错误消失')
    }
  },
  {
    id: 'capture/stays-on-desktop',
    area: 'capture',
    title: '自动保存后继续留在桌面:再改仍是同一篇,再开一张是空的,点掉空的之后已保存的那张还在',
    tags: ['capture'],
    fixture: BASIC,
    async run(ctx) {
      clearStickies(ctx.profileDir)
      await ctx.openQuickNote()
      const first = await ctx.quickNoteWindow()
      await ctx.quickNoteType('桌面便签\n先写一行')
      await ctx.waitForNode(
        async () =>
          (await first.eval(
            `document.querySelector('[data-quick-note-pinned]')?.getAttribute('data-quick-note-pinned')`
          )) === 'true',
        '第一张已保存,窗口留在桌面上'
      )
      await ctx.quickNoteType('\n再补一行')
      // 文本一改就不再是「已保存」;要等它再变回去,才说明第二笔写完了,而不是还在键盘上
      await ctx.waitForNode(
        async () =>
          (await first.eval(
            `document.querySelector('[data-quick-note-pinned]')?.getAttribute('data-quick-note-pinned')`
          )) === 'true' && (await ctx.quickNoteText()).includes('再补一行'),
        '第二笔自动保存后仍是同一张'
      )
      eq(stickyFiles(ctx.profileDir).length, 1, '再保存没有另起一篇')
      const raw = readFileSync(join(ctx.profileDir, 'notes', STICKY_DIR, stickyFiles(ctx.profileDir)[0]), 'utf8')
      includes(raw, '再补一行', '同一篇文件里有后补的内容')
      ok((await ctx.quickNoteShown()) === true, '再保存后第一张仍在桌面上')

      const second = await ctx.openAnotherQuickNote()
      eq(await ctx.quickNoteWindowCount(), 2, '再开是另一张,不是把已钉住的收掉')
      // 两张窗的页面在这套 Electron 里会串:在第一张的连接上读到的是第二张。
      // 「第一张还在、内容没丢」问主进程读盘,不问页面
      eq(
        await second.eval(`document.querySelector('.quick-note-editor')?.quickNoteDoc?.() ?? null`),
        '',
        '新开的那张是空的'
      )
      const onDisk = readFileSync(
        join(ctx.profileDir, 'notes', STICKY_DIR, stickyFiles(ctx.profileDir)[0]),
        'utf8'
      )
      includes(onDisk, '再补一行', '第一张的内容还在文件里')

      // 新开的那张在最上面、有焦点。Esc 只收有焦点的这张,已钉住的那张不收
      // 先聚焦再点它自己的按钮。不聚焦时,点击会落到下面那张钉住的窗上
      await second.eval(`document.querySelector('[data-quick-note-input]')?.focus()`)
      await second.eval(`document.querySelector('.quick-note-close')?.click()`)
      await ctx.waitForNode(async () => (await ctx.quickNoteShownCount()) === 1, '空的那张收起了')
      ok((await ctx.quickNoteShown()) === true, '钉住的那张还在桌面上')
      eq(stickyFiles(ctx.profileDir).length, 1, '收起不删文件')
      // 钉住的那张留到下一条会挡掉它的窗口:这里用主窗口把它收掉
      await ctx.cdp.eval(`window.launcher.quickNote.hide(true)`, { awaitPromise: true })
      await ctx.waitForNode(async () => (await ctx.quickNoteShown()) === false, '钉住的那张也收起')
    }
  },
  {
    id: 'capture/pin-from-rail',
    area: 'capture',
    title: '卡片墙上可以把这篇再钉到桌面,同一篇不另开,改完仍是同一文件',
    tags: ['capture'],
    fixture: BASIC,
    async run(ctx) {
      clearStickies(ctx.profileDir)
      await ctx.openQuickNote()
      const first = await ctx.quickNoteWindow()
      await ctx.quickNoteType('桌面便签\n先写一行')
      await ctx.waitForNode(
        async () =>
          (await first.eval(
            `document.querySelector('[data-quick-note-pinned]')?.getAttribute('data-quick-note-pinned')`
          )) === 'true',
        '先保存一张,好让左栏出现这篇'
      )
      await openStickyWall(ctx)
      await ctx.cdp.waitFor(
        `[...document.querySelectorAll('[data-sticky-card] .sticky-wall-card-title')].some((el) => el.textContent === '桌面便签')`,
        { timeout: 8000, message: '卡片墙出现这篇便签' }
      )
      eq(
        await ctx.cdp.eval(
          `document.querySelector('[data-note-id="E2E 主笔记"] [data-pin-desktop]') === null`
        ),
        true,
        '不在便签目录里的笔记没有钉到桌面'
      )
      eq(
        await ctx.cdp.eval(
          `[...document.querySelectorAll('.notes-row[data-note-id]')].some((el) => el.dataset.noteId.startsWith('便签/'))`
        ),
        false,
        '便签目录下没有逐篇的行'
      )

      const firstTarget = ctx.quickTargetId
      // 不等这下调用返回:钉住的窗被收起时,页面连接会跟着断,返回值到不了
      void first.eval(`window.launcher.quickNote.hide()`, { awaitPromise: true }).catch(() => {})
      await ctx.waitForNode(
        async () => (await ctx.quickNoteShown()) === false,
        '先收起,列表这一下才是重新打开'
      )

      const card =
        `[data-sticky-card=${JSON.stringify('便签/桌面便签')}]`
      await ctx.cdp.eval(
        `document.querySelector(${JSON.stringify(card + ' [data-pin-desktop]')})?.click()`
      )
      // 收起的窗还挂在调试列表里。等新窗显示出来再连,否则会连回那张已经销毁的
      await ctx.waitForNode(
        async () => (await ctx.quickNoteShown()) === true,
        '从列表钉上来的小窗显示了'
      )
      const cdp = await ctx.adoptQuickNote(firstTarget, '从列表钉上来的小窗出现')
      await ctx.waitForNode(
        async () =>
          (await cdp.eval(`document.querySelector('.quick-note-editor')?.quickNoteDoc?.() ?? ''`)) ===
            '桌面便签\n先写一行' &&
          (await cdp.eval(
            `document.querySelector('[data-quick-note-pinned]')?.getAttribute('data-quick-note-pinned')`
          )) === 'true',
        '小窗装进原文,并已经是保存过的状态'
      )
      eq(await ctx.quickNoteWindowCount(), 1, '只开了一张')

      // 这张卡此刻已经知道便签在桌面上(按钮变成「取消钉住」),再点卡片是取消钉住。
      // 「同一篇不另开」走钉桌面的入口验收:同一篇已在桌面上时只聚焦,不新建窗
      const desktopState = await ctx.cdp.eval(`(() => {
        const card = document.querySelector('[data-sticky-card=${JSON.stringify('便签/桌面便签')}]')
        const btn = card?.querySelector('[data-pin-desktop]')
        return {
          desktop: card?.getAttribute('data-sticky-desktop'),
          title: btn?.getAttribute('title') ?? ''
        }
      })()`)
      eq(desktopState.desktop, 'true', '卡片墙知道这篇已经在桌面上')
      eq(desktopState.title, '取消钉住', '这时卡片按钮是取消钉住,不是再钉一次')
      const sameTarget = ctx.quickTargetId
      // 不等返回值:同一张已经开着,主进程只会聚焦,不会新建
      await ctx.cdp.eval(`void window.launcher.quickNote.pin('便签/桌面便签')`)
      await sleep(400)
      eq(await ctx.quickNoteWindowCount(), 1, '同一篇已经在桌面上,不再另开')
      eq(ctx.quickTargetId, sameTarget, '还是原来那张窗,没有被换成新窗')

      await ctx.quickNoteType('\n从列表补一行')
      await ctx.waitForNode(
        async () =>
          (await cdp.eval(
            `document.querySelector('[data-quick-note-pinned]')?.getAttribute('data-quick-note-pinned')`
          )) === 'true' && (await ctx.quickNoteText()).includes('从列表补一行'),
        '改完自动保存仍是这张'
      )
      eq(stickyFiles(ctx.profileDir).length, 1, '没有另起一篇')
      const raw = readFileSync(
        join(ctx.profileDir, 'notes', STICKY_DIR, stickyFiles(ctx.profileDir)[0]),
        'utf8'
      )
      includes(raw, '从列表补一行', '补的内容写回同一篇文件')
    }
  },
  {
    id: 'capture/appearance',
    area: 'capture',
    // 为什么期望变了：便签默认色板从写死的紫（violet）升级为「跟随主色（theme）」，
    // 切换应用主强调色（accentColor）时主窗与跟随主色的便签浮层顶部边框同步联动，单独设过纸色的便签不受影响。
    title: '外观有共用默认并跟随应用主强调色,单张可以自己覆盖;改主色或共用默认时,单独设过的那张不动',
    tags: ['capture'],
    fixture: BASIC,
    async run(ctx) {
      clearStickies(ctx.profileDir)
      const resetAppearance = () =>
        ctx.cdp.eval(
          `window.launcher.setSettings({ theme: 'system', accentColor: 'sky', quickNoteTheme: 'theme', quickNoteShade: 'system', quickNoteOpacity: 1 })`,
          { awaitPromise: true }
        )
      try {
        await ctx.openQuickNote()
        const first = await ctx.quickNoteWindow()
        // 默认开启的便签走 theme（跟随应用主强调色 sky），顶部 2px 强调条绝不再残留旧紫色。
        await ctx.waitForNode(async () => {
          const border = await first.json(`(() => {
            const el = document.querySelector('[data-quick-note]')
            if (el === null) return null
            return {
              theme: el.getAttribute('data-quick-note-theme'),
              topColor: getComputedStyle(el).borderTopColor
            }
          })()`)
          return (
            border?.theme === 'theme' &&
            (border.topColor.includes('114, 176, 243') || border.topColor.includes('18, 116, 222'))
          )
        }, '默认便签跟随应用主强调色（晴空冰蓝）而非旧紫')

        // 在「设置 → 通用 → 主题外观」验证切浅色主题与主题色系（浅色模式下也不能被 body.light-theme 盖回默认色），
        // 且主窗画布/字色/强调色与跟随主色的便签浮层边框同步成套联动。
        await ctx.cdp.eval(`document.querySelectorAll('.sidebar-footer-btn')[1]?.click()`)
        await ctx.cdp.waitFor(`document.querySelector('[data-accent-option="teal"]') !== null`, {
          message: '设置页出现主题色系选择器'
        })
        const prevTheme = await ctx.cdp.eval(`document.body.classList.contains('light-theme') ? 'light' : 'dark'`)
        await ctx.cdp.eval(`document.querySelector('[data-theme-card="light"]')?.click()`)
        await ctx.cdp.waitFor(`document.body.classList.contains('light-theme') === true`, {
          message: '点击浅色模式卡片后主窗口切到浅色主题'
        })
        await ctx.cdp.eval(`document.querySelector('[data-accent-option="teal"]')?.click()`)
        await ctx.cdp.waitFor(
          `(() => {
            // 必须读 body 而不是 documentElement：浅色下 body.light-theme 会参与层叠；
            // 同时验证 --bg 和 --text 跟着海盐冰青整套切换，而非只换一根 --accent。
            const cs = getComputedStyle(document.body)
            const rgb = cs.getPropertyValue('--accent-rgb').trim()
            const bg = cs.getPropertyValue('--bg').trim().toLowerCase()
            const text = cs.getPropertyValue('--text').trim().toLowerCase()
            return rgb === '23, 130, 145' && bg === '#f3f8f8' && text === '#35595f'
          })()`,
          { message: '浅色模式下主窗口画布、字色与强调色成套切换到海盐冰青（不被 body.light-theme 盖回）' }
        )
        await ctx.waitForNode(async () => {
          const color = await first.eval(`getComputedStyle(document.querySelector('[data-quick-note]')).borderTopColor`)
          return color.includes('72, 179, 194') || color.includes('23, 130, 145')
        }, '打开中的便签浮层顶部强调边同步切到海盐冰青')
        // 切回默认 sky 与原深浅并回到笔记页继续测共用色板与单张覆盖
        await ctx.cdp.eval(`document.querySelector('[data-accent-option="sky"]')?.click()`)
        await ctx.cdp.eval(`document.querySelector('[data-theme-card="${prevTheme}"]')?.click()`)
        await ctx.cdp.eval(
          `[...document.querySelectorAll('.nav-item')].find((el) => el.querySelector('.fa-pen-to-square'))?.click()`
        )
        await ctx.cdp.waitFor(`document.querySelector('.notes-view') !== null`, { message: '回到随心手记' })

        // 共用默认从主窗口写。两张便签叠着时,在某一张的连接上点按钮会点到上面那张
        await ctx.cdp.eval(
          `window.launcher.setSettings({ quickNoteTheme: 'sea', quickNoteShade: 'dark', quickNoteOpacity: 0.7 })`,
          { awaitPromise: true }
        )
        await ctx.waitForNode(async () => {
          const look = await first.json(`(() => {
            const el = document.querySelector('[data-quick-note]')
            if (el === null) return null
            return {
              theme: el.getAttribute('data-quick-note-theme'),
              shade: el.getAttribute('data-quick-note-shade'),
              opacity: el.getAttribute('data-quick-note-opacity')
            }
          })()`)
          return look?.theme === 'sea' && look.shade === 'dark' && look.opacity === '0.7'
        }, '共用默认改成海色、深色、0.7')

        // 面板本身也要点一次:这时只有一张窗,点击不会落到别的窗上
        await first.eval(`document.querySelector('[data-quick-note-appearance]')?.click()`)
        await first.waitFor(
          `document.querySelector('[data-qn-shared-theme="ink"]') !== null`,
          { timeout: 3000, message: '外观面板打开' }
        )
        // 面板和正文一样从窗口顶部开始:悬停药丸只在右上角,不再空出 30px
        const panelBox = await first.json(`(() => {
          const root = document.querySelector('[data-quick-note]')?.getBoundingClientRect()
          const panel = document.querySelector('[data-quick-note-appearance-panel]')?.getBoundingClientRect()
          const label = document.querySelector('.quick-note-panel-label')?.getBoundingClientRect()
          if (root === undefined || panel === undefined || label === undefined) return null
          return {
            panelTop: panel.top - root.top,
            labelTop: label.top - root.top,
            panelBottom: panel.bottom - root.top,
            rootHeight: root.height
          }
        })()`)
        ok(panelBox !== null, '面板量得到')
        ok(panelBox.panelTop <= 2, `面板从窗口顶部开始,实际 ${panelBox.panelTop}px`)
        ok(
          panelBox.labelTop < 30,
          `第一个分组不再被空出的 30px 顶下去,label 顶 ${panelBox.labelTop}px`
        )
        ok(panelBox.panelBottom <= panelBox.rootHeight + 1, '面板没溢出窗口')
        await first.eval(`document.querySelector('[data-qn-shared-theme="ink"]')?.click()`)
        await ctx.waitForNode(
          async () =>
            (await first.eval(
              `document.querySelector('[data-quick-note]')?.getAttribute('data-quick-note-theme') ?? null`
            )) === 'ink',
          '面板里改共用色板,这一张跟着变'
        )
        await ctx.cdp.eval(`window.launcher.setSettings({ quickNoteTheme: 'sea' })`, { awaitPromise: true })
        await ctx.waitForNode(
          async () =>
            (await first.eval(
              `document.querySelector('[data-quick-note]')?.getAttribute('data-quick-note-theme') ?? null`
            )) === 'sea',
          '改回海色,好让后面的覆盖对比成立'
        )
        await first.eval(`document.querySelector('[data-quick-note-appearance]')?.click()`)
        await first.waitFor(
          `document.querySelector('[data-quick-note-appearance-panel]') === null && document.querySelector('[data-quick-note-input]') !== null`,
          {
            timeout: 3000,
            message: '外观面板收起,正文回来'
          }
        )

        // 空窗会被当成未保存草稿复用,再点一次不会另开。先写一行让它落盘
        await first.eval(`document.querySelector('[data-quick-note-input]')?.focus()`)
        await ctx.quickNoteType('海色这张\n跟着共用')
        await ctx.waitForNode(
          async () =>
            (await first.eval(
              `document.querySelector('[data-quick-note-pinned]')?.getAttribute('data-quick-note-pinned')`
            )) === 'true',
          '第一张先落盘,再开才是另一张'
        )
        const before = await ctx.quickNoteWindowCount()
        const previous = ctx.quickTargetId
        await ctx.newDoc('quick-note')
        await ctx.waitForNode(
          async () => (await ctx.quickNoteWindowCount()) === before + 1,
          '再开一张,目标列表里多一个便签窗'
        )
        const second = await ctx.adoptQuickNote(previous, '第二张快速便签输入框出现')
        await ctx.waitForNode(async () => {
          const theme = await second.eval(
            `document.querySelector('[data-quick-note]')?.getAttribute('data-quick-note-theme') ?? null`
          )
          const shade = await second.eval(
            `document.querySelector('[data-quick-note]')?.getAttribute('data-quick-note-shade') ?? null`
          )
          return theme === 'sea' && shade === 'dark'
        }, '新开的一张不用再点,就带着共用外观')

        await second.eval(`document.querySelector('[data-quick-note-input]')?.focus()`)
        await ctx.quickNoteType('纸色这张\n单独设')
        await ctx.waitForNode(
          async () =>
            (await second.eval(
              `document.querySelector('[data-quick-note-pinned]')?.getAttribute('data-quick-note-pinned')`
            )) === 'true',
          '第二张先落盘,外观覆盖才有文件可写'
        )
        await second.eval(`document.querySelector('[data-quick-note-appearance]')?.click()`)
        await second.waitFor(
          `document.querySelector('[data-qn-theme-option="paper"]') !== null`,
          { timeout: 3000, message: '第二张的外观面板打开' }
        )
        await second.eval(`document.querySelector('[data-qn-theme-option="paper"]')?.click()`)
        await second.eval(`document.querySelector('[data-qn-shade="light"]')?.click()`)
        await ctx.waitForNode(async () => {
          const theme = await second.eval(
            `document.querySelector('[data-quick-note]')?.getAttribute('data-quick-note-theme') ?? null`
          )
          const source = await second.eval(
            `document.querySelector('[data-quick-note]')?.getAttribute('data-quick-note-theme-source') ?? null`
          )
          const shade = await second.eval(
            `document.querySelector('[data-quick-note]')?.getAttribute('data-quick-note-shade') ?? null`
          )
          const pinned = await second.eval(
            `document.querySelector('[data-quick-note-pinned]')?.getAttribute('data-quick-note-pinned') ?? null`
          )
          return theme === 'paper' && source === 'note' && shade === 'light' && pinned === 'true'
        }, '第二张改成自己的纸色和浅色,并写回文件')

        const files = stickyFiles(ctx.profileDir)
        const paper = files.find((name) => name.includes('纸色这张'))
        const sea = files.find((name) => name.includes('海色这张'))
        ok(paper !== undefined && sea !== undefined, `两张都落了盘, 实际 ${files.join(', ')}`)
        const own = readFileSync(join(ctx.profileDir, 'notes', STICKY_DIR, paper), 'utf8')
        includes(own, 'stickyTheme: paper', '覆盖写进这篇的 frontmatter')
        includes(own, 'stickyShade: light', '深浅覆盖写进这篇')
        const shared = readFileSync(join(ctx.profileDir, 'notes', STICKY_DIR, sea), 'utf8')
        ok(!shared.includes('stickyTheme'), '跟着共用的那张不写覆盖')

        // 第一张可能被第二张挡住,页面连接读不准。问主进程的设置广播落在第一张上的结果:
        // 这里改的是共用默认,第一张没有自己的覆盖,应该跟着变
        await ctx.cdp.eval(`window.launcher.setSettings({ quickNoteTheme: 'ink' })`, { awaitPromise: true })
        await ctx.waitForNode(async () => {
          const theme = await first.eval(
            `document.querySelector('[data-quick-note]')?.getAttribute('data-quick-note-theme') ?? null`
          )
          return theme === 'ink'
        }, '没单独设过的第一张跟着共用默认变成墨色')
        eq(
          await second.eval(
            `document.querySelector('[data-quick-note]')?.getAttribute('data-quick-note-theme') ?? null`
          ),
          'paper',
          '单独设过的第二张不跟着共用默认变'
        )
        eq(
          await second.eval(
            `document.querySelector('[data-quick-note]')?.getAttribute('data-quick-note-opacity') ?? null`
          ),
          await first.eval(
            `document.querySelector('[data-quick-note]')?.getAttribute('data-quick-note-opacity') ?? null`
          ),
          '透明度两张相同'
        )
        // 第一张切回「跟随主色」后改应用主色为 mist，第一张边框联动，单独设过 paper 的第二张保持纸色不变
        await ctx.cdp.eval(`window.launcher.setSettings({ quickNoteTheme: 'theme', accentColor: 'mist' })`, {
          awaitPromise: true
        })
        await ctx.waitForNode(async () => {
          const border = await first.eval(`getComputedStyle(document.querySelector('[data-quick-note]')).borderTopColor`)
          return border.includes('104, 153, 212') || border.includes('65, 117, 188')
        }, '切回跟随主色的第一张随主色 mist 更新边框')
        eq(
          await second.eval(
            `document.querySelector('[data-quick-note]')?.getAttribute('data-quick-note-theme') ?? null`
          ),
          'paper',
          '改应用主色时单独设过纸色的第二张仍保持纸色'
        )
      } finally {
        await resetAppearance().catch(() => {})
        await ctx.cdp.eval(`window.launcher.quickNote.hide(true)`, { awaitPromise: true }).catch(() => {})
      }
    }
  },
  {
    id: 'capture/opacity-drag',
    area: 'capture',
    title: '透明度滑块按 0.01 拖动:窗口逐帧跟手、拖动中不写设置,松手和方向键各只提交一次',
    tags: ['capture', 'qn-style'],
    fixture: BASIC,
    async run(ctx) {
      clearStickies(ctx.profileDir)
      const setOpacity = (value) =>
        ctx.cdp.eval(`window.launcher.setSettings({ quickNoteOpacity: ${value} })`, { awaitPromise: true })
      try {
        await setOpacity(1)
        await ctx.openQuickNote()
        const q = await ctx.quickNoteWindow()
        await ctx.quickNoteType('透明度\n滑块')
        await hoverHead(q)
        await q.eval(`document.querySelector('[data-quick-note-appearance]')?.click()`)
        await q.waitFor(`document.querySelector('[data-qn-opacity]') !== null`, {
          timeout: 3000,
          message: '外观面板里有透明度滑块'
        })
        const slider = await q.json(`(() => {
          const el = document.querySelector('[data-qn-opacity]')
          el.scrollIntoView({ block: 'center' })
          const r = el.getBoundingClientRect()
          return {
            left: r.left,
            right: r.right,
            y: r.top + r.height / 2,
            step: el.getAttribute('step'),
            min: Number(el.min),
            max: Number(el.max),
            value: Number(el.value)
          }
        })()`)
        eq(slider.step, '0.01', '滑块步进 0.01,不再按 0.05 跳格')
        eq(slider.value, 1, '初始是设置值 1')
        const xAt = (value) =>
          slider.left + 8 + ((slider.right - slider.left - 16) * (value - slider.min)) / (slider.max - slider.min)

        // 从右端按下,每次只挪 2%:0.05 步长时这些小步不会改变值,旧实现凑不出 3 个中间值
        await q.mouse('mouseMoved', xAt(1), slider.y)
        await q.mouse('mousePressed', xAt(1), slider.y, { buttons: 1 })
        const startFrame = await ctx.quickNoteFrame()
        const seen = [startFrame.opacity]
        let lastX = xAt(1)
        for (const at of [0.94, 0.92, 0.9, 0.88]) {
          lastX = xAt(at)
          await q.mouse('mouseMoved', lastX, slider.y, { buttons: 1 })
          const next = await waitOpacityChange(ctx, seen.at(-1))
          seen.push(next)
          const shown = await q.eval(`Number(document.querySelector('[data-qn-opacity]')?.value ?? 0)`)
          ok(
            Math.abs(shown - next) <= 0.02,
            `滑块 ${shown} 与窗口透明度 ${next} 同步`
          )
          const settings = await q.eval(`window.launcher.getSettings()`, { awaitPromise: true })
          eq(settings.quickNoteOpacity, 1, '拖动中不写设置')
        }
        const distinct = new Set(seen.map((value) => value.toFixed(2))).size
        ok(distinct >= 3, `拖动中出现至少 3 个不同中间值,实际 ${seen.map((v) => v.toFixed(2)).join(',')}`)
        for (let i = 1; i < seen.length; i += 1) {
          ok(seen[i] <= seen[i - 1] + 0.001, `往左拖透明度单调下降,${seen.map((v) => v.toFixed(2)).join(',')}`)
        }

        await q.mouse('mouseReleased', lastX, slider.y, { buttons: 0 })
        const previewed = seen.at(-1)
        let committed = 1
        const commitUntil = Date.now() + 3000
        while (Date.now() < commitUntil) {
          const settings = await q.eval(`window.launcher.getSettings()`, { awaitPromise: true })
          committed = settings.quickNoteOpacity
          if (Math.abs(committed - 1) > 0.001) break
          await sleep(20)
        }
        ok(Math.abs(committed - previewed) <= 0.02, `松手把预览值 ${previewed} 落盘,实际 ${committed}`)
        await ctx.waitForNode(async () => {
          const look = await q.json(`(() => {
            const root = document.querySelector('[data-quick-note]')
            const input = document.querySelector('[data-qn-opacity]')
            return {
              attr: root?.getAttribute('data-quick-note-opacity') ?? '',
              value: Number(input?.value ?? 0)
            }
          })()`)
          return Math.abs(Number(look.attr) - committed) <= 0.001 && Math.abs(look.value - committed) <= 0.001
        }, '松手后属性与滑块都等于落盘值')

        // 键盘方向键也是 1%:0.05 步长时会一下跳 5%
        await q.eval(`document.querySelector('[data-qn-opacity]')?.focus()`)
        await q.key('ArrowLeft', 'ArrowLeft', 37)
        let stepped = committed
        const stepUntil = Date.now() + 3000
        while (Date.now() < stepUntil) {
          const settings = await q.eval(`window.launcher.getSettings()`, { awaitPromise: true })
          stepped = settings.quickNoteOpacity
          if (Math.abs(stepped - committed) > 0.001) break
          await sleep(20)
        }
        ok(
          Math.abs(stepped - (committed - 0.01)) <= 0.001,
          `方向键一次只降 0.01,${committed} → ${stepped}`
        )
        const frame = await ctx.quickNoteFrame()
        ok(Math.abs(frame.opacity - stepped) <= 0.001, `窗口透明度跟到 ${stepped},实际 ${frame.opacity}`)
      } finally {
        await setOpacity(1).catch(() => {})
        await ctx.cdp.eval(`window.launcher.quickNote.hide(true)`, { awaitPromise: true }).catch(() => {})
      }
    }
  },
  {
    id: 'capture/live-markdown',
    area: 'capture',
    title: '光标离开的行渲染成标题和任务,落盘仍是 Markdown 源码',
    tags: ['capture'],
    fixture: BASIC,
    async run(ctx) {
      clearStickies(ctx.profileDir)
      await ctx.openQuickNote()
      const q = await ctx.quickNoteWindow()
      await ctx.quickNoteType('# 标题\n- [ ] 买奶')
      // 光标停在第二行,第一行应收起记号
      await ctx.waitForNode(async () => {
        const shown = await q.eval(`(() => {
          const line = document.querySelector('.quick-note-editor .cm-line')
          return line?.textContent ?? ''
        })()`)
        return !shown.includes('#') && shown.includes('标题')
      }, '第一行不再显示井号')
      // 展开时标题栏不放这行字。收起后的条上才显示去掉井号的标题
      eq(
        await q.eval(`(() => {
          const el = document.querySelector('[data-quick-note-title]')
          if (el === null) return 'missing'
          const style = getComputedStyle(el)
          return [Number.parseFloat(style.opacity), style.pointerEvents, el.getAttribute('aria-hidden')].join('/')
        })()`),
        '0/none/true',
        '展开时标题栏不重复正文标题'
      )
      await q.eval(`document.querySelector('[data-quick-note-collapse]')?.click()`)
      const folded = await ctx.quickNoteFrame()
      await ctx.quickNoteFit(folded.width, folded.height)
      // 标题按钮一直挂着:要等状态真的切到收起,不能靠「元素出现了」
      await q.waitFor(
        `document.querySelector('[data-quick-note]')?.getAttribute('data-quick-note-collapsed') === 'true'`,
        { timeout: 3000, message: '切到收起' }
      )
      await settleMorph(q)
      eq(
        await q.eval(`document.querySelector('[data-quick-note-title]')?.textContent ?? ''`),
        '标题',
        '收起后的条只显示文字,不带井号'
      )
      await q.eval(`document.querySelector('[data-quick-note-title]')?.click()`)
      const opened = await ctx.quickNoteFrame()
      await ctx.quickNoteFit(opened.width, opened.height)
      await q.waitFor(
        `document.querySelector('[data-quick-note]')?.getAttribute('data-quick-note-collapsed') === 'false'`,
        { timeout: 3000, message: '再展开' }
      )
      await settleMorph(q)
      await q.waitFor(
        `Number.parseFloat(getComputedStyle(document.querySelector('.quick-note-editor')).opacity) > 0.99`,
        { timeout: 3000, message: '展开后编辑器重新可见' }
      )
      await ctx.waitForNode(
        async () =>
          (await q.eval(
            `document.querySelector('[data-quick-note-pinned]')?.getAttribute('data-quick-note-pinned')`
          )) === 'true',
        '渲染不影响自动保存'
      )
      const file = stickyFiles(ctx.profileDir)[0]
      ok(file !== undefined, '落了一篇')
      const raw = readFileSync(join(ctx.profileDir, 'notes', STICKY_DIR, file), 'utf8')
      includes(raw, '# 标题', '文件里仍是标题源码')
      includes(raw, '- [ ] 买奶', '文件里仍是任务源码')
    }
  },
  {
    id: 'capture/live-syntax',
    area: 'capture',
    title: '上标下标、代码块、双链、分隔线和折叠块离开光标后渲染,落盘仍是源码',
    tags: ['capture'],
    fixture: BASIC,
    async run(ctx) {
      clearStickies(ctx.profileDir)
      await ctx.openQuickNote()
      const q = await ctx.quickNoteWindow()
      const source = [
        'H~2~O',
        'x^2^',
        '```js',
        'const a = 1',
        '```',
        '[[采购|牛奶]]',
        '---',
        '<details>',
        '<summary>更多</summary>',
        '里面',
        '</details>',
        '末尾'
      ].join('\n')
      await ctx.quickNoteType(source)
      await ctx.waitForNode(async () => {
        const shown = await q.eval(`(() => {
          const root = document.querySelector('.quick-note-editor')
          const text = root?.innerText ?? ''
          const block = root?.querySelector('.qn-code-block')
          const fence = block?.textContent ?? ''
          const colored = block?.querySelector('.tk-keyword') !== null
          const copyBtn = block?.querySelector('.qn-code-copy')
          const copy = copyBtn?.querySelector('svg') !== null && copyBtn?.getAttribute('title') === '复制' && copyBtn?.textContent?.trim() === ''
          const rule = root?.querySelector('.qn-hr') !== null
          const folded = root?.querySelector('.qn-details')
          const summary = folded?.querySelector('.qn-summary')?.textContent ?? ''
          // 收起时正文仍在 DOM 里,textContent 会带上,所以看 open 而不是正文是否存在
          return !text.includes('~') && !text.includes('^') && !text.includes('[[') && !text.includes('\`\`\`')
            && !text.includes('<details>') && !text.includes('里面')
            && text.includes('H') && text.includes('O') && text.includes('牛奶')
            && fence.includes('const a = 1') && colored && copy && rule && summary.includes('更多') && folded?.open !== true
        })()`)
        return shown === true
      }, '记号藏起来,文字、代码、横线和折叠摘要还在')
      await ctx.waitForNode(
        async () =>
          (await q.eval(
            `document.querySelector('[data-quick-note-pinned]')?.getAttribute('data-quick-note-pinned')`
          )) === 'true',
        '新语法不影响自动保存'
      )
      const file = stickyFiles(ctx.profileDir)[0]
      ok(file !== undefined, '落了一篇')
      const raw = readFileSync(join(ctx.profileDir, 'notes', STICKY_DIR, file), 'utf8')
      includes(raw, 'H~2~O', '文件里仍是下标源码')
      includes(raw, 'x^2^', '文件里仍是上标源码')
      includes(raw, '```js\nconst a = 1\n```', '文件里仍是围栏')
      includes(raw, '[[采购|牛奶]]', '文件里仍是双链')
      includes(raw, '---', '文件里仍是分隔线')
      includes(raw, '<details>', '文件里仍是折叠块')
    }
  },
  {
    id: 'capture/wall',
    area: 'capture',
    title: '便签是只读卡片墙:没有逐篇的行,点底栏便签入口后张数与文件一致,卡片上没有置顶、钉到桌面用小窗那枚图钉且未钉住时是线框、与删除同大并上移,删除是同一套线框,矮列先接下一张,这一页没有编辑器',
    tags: ['capture'],
    fixture: BASIC,
    async run(ctx) {
      clearStickies(ctx.profileDir)
      await writeSticky(ctx, '甲', '甲的正文')
      await writeSticky(ctx, '乙', '乙的正文')
      eq(stickyFiles(ctx.profileDir).length, 2, '目录里两篇文件')

      await openStickyWall(ctx)
      await ctx.cdp.waitFor(
        `document.querySelectorAll('[data-sticky-wall] [data-sticky-card]').length === 2`,
        { timeout: 8000, message: '卡片张数与文件数一致' }
      )
      eq(
        await ctx.cdp.eval(
          `document.querySelector('.notes-editor, .cm-editor') !== null || document.querySelector('[data-quick-note-input]') !== null`
        ),
        false,
        '这一页没有编辑器'
      )
      eq(
        await ctx.cdp.eval(
          `[...document.querySelectorAll('.notes-row[data-note-id]')].some((el) => (el.dataset.noteId ?? '').startsWith('便签/'))`
        ),
        false,
        '左栏没有逐篇的便签行'
      )

      const cardActs = await ctx.cdp.json(`(() => {
        const cards = [...document.querySelectorAll('[data-sticky-card]')]
        return {
          pinButtons: document.querySelectorAll('[data-sticky-pin]').length,
          pinnedMarks: cards.filter((el) => el.hasAttribute('data-sticky-pinned')).length,
          icons: cards.map((el) => {
            const button = el.querySelector('[data-pin-desktop]')
            const trashBtn = el.querySelector('[data-sticky-delete]')
            const paths = [...(button?.querySelectorAll('svg path') ?? [])].map((node) => node.getAttribute('d') ?? '')
            const path = paths.join('')
            const pinFill = button?.querySelector('svg path')?.getAttribute('fill') ?? ''
            const trashSvg = trashBtn?.querySelector('svg')
            const pinSvg = button?.querySelector('svg')
            const ink = (svg) => {
              if (!svg) return null
              const box = svg.getBBox()
              const stroke = Number(svg.getAttribute('stroke-width') || '0')
              const top = box.y - stroke / 2
              const bottom = box.y + box.height + stroke / 2
              const left = box.x - stroke / 2
              const right = box.x + box.width + stroke / 2
              return {
                w: right - left,
                h: bottom - top,
                mid: (top + bottom) / 2,
                midX: (left + right) / 2,
                stroke
              }
            }
            const pinBox = pinSvg?.getBoundingClientRect()
            const trashBox = trashSvg?.getBoundingClientRect()
            const pinBtn = button?.getBoundingClientRect()
            const trashBtnBox = trashBtn?.getBoundingClientRect()
            return {
              fa: button?.querySelector('i') !== null || trashBtn?.querySelector('i') !== null,
              path,
              pinPaths: paths.length,
              pinFill,
              trashPaths: trashSvg?.querySelectorAll('path').length ?? 0,
              pinInk: ink(pinSvg),
              trashInk: ink(trashSvg),
              pinSize: pinBox ? { w: pinBox.width, h: pinBox.height } : null,
              trashSize: trashBox ? { w: trashBox.width, h: trashBox.height } : null,
              pinBtn: pinBtn
                ? {
                    w: pinBtn.width,
                    h: pinBtn.height,
                    mid: pinBtn.top + pinBtn.height / 2,
                    midX: pinBtn.left + pinBtn.width / 2
                  }
                : null,
              trashBtn: trashBtnBox
                ? {
                    w: trashBtnBox.width,
                    h: trashBtnBox.height,
                    mid: trashBtnBox.top + trashBtnBox.height / 2,
                    midX: trashBtnBox.left + trashBtnBox.width / 2
                  }
                : null,
              pinMid: pinBox ? pinBox.top + pinBox.height / 2 : null,
              trashMid: trashBox ? trashBox.top + trashBox.height / 2 : null,
              pinMidX: pinBox ? pinBox.left + pinBox.width / 2 : null,
              trashMidX: trashBox ? trashBox.left + trashBox.width / 2 : null
            }
          })
        }
      })()`)
      eq(cardActs.pinButtons, 0, '卡片上没有置顶按钮')
      eq(cardActs.pinnedMarks, 0, '卡片不再标记置顶')
      ok(cardActs.icons.length === 2, '两张卡片都有钉到桌面')
      ok(
        cardActs.icons.every(
          (icon) =>
            icon.fa === false &&
            icon.pinPaths === 2 &&
            icon.pinFill === 'none' &&
            icon.path.startsWith('M13.7336 3.293') &&
            icon.path.includes('M8.1645 15.8355')
        ),
        '钉到桌面用的是浮动小窗那枚图钉,未钉住时是线框,不是左栏的实心图钉'
      )
      ok(
        cardActs.icons.every(
          (icon) =>
            icon.fa === false &&
            icon.trashPaths === 4 &&
            icon.pinInk &&
            icon.trashInk &&
            icon.pinInk.stroke === 1.75 &&
            icon.trashInk.stroke === 1.75 &&
            Math.abs(icon.pinInk.w - icon.trashInk.w) < 0.6 &&
            Math.abs(icon.pinInk.h - icon.trashInk.h) < 0.6 &&
            // 静默跑会把页面略缩小。两枚都是 14px,图钉比删除中心高 1px
            Math.abs((icon.pinSize?.w ?? 0) - (icon.trashSize?.w ?? 99)) < 0.2 &&
            Math.abs((icon.pinSize?.h ?? 0) - (icon.trashSize?.h ?? 99)) < 0.2 &&
            (icon.trashSize?.w ?? 0) > 10 &&
            Math.abs((icon.pinBtn?.w ?? 0) - (icon.trashBtn?.w ?? 99)) < 0.2 &&
            Math.abs((icon.pinBtn?.h ?? 0) - (icon.trashBtn?.h ?? 99)) < 0.2 &&
            (icon.pinBtn?.w ?? 0) > 16 &&
            Math.abs((icon.pinBtn?.mid ?? 0) - (icon.trashBtn?.mid ?? 99)) < 0.5 &&
            Math.abs((icon.trashMid ?? 0) - (icon.trashBtn?.mid ?? 99)) < 0.5 &&
            Math.abs((icon.trashMidX ?? 0) - (icon.trashBtn?.midX ?? 99)) < 0.5 &&
            Math.abs((icon.pinMidX ?? 0) - (icon.pinBtn?.midX ?? 99)) < 0.5 &&
            Math.abs((icon.trashMid ?? 0) - (icon.pinMid ?? 0) - (icon.trashSize?.h ?? 0) / 14) < 0.45
        ),
        '删除在按钮正中,图钉与删除同大并上移,两颗按钮同大且同一水平线'
      )

      const layout = await ctx.cdp.json(`(() => {
        const wall = document.querySelector('[data-sticky-wall]')
        const body = document.querySelector('.sticky-wall-card-body')
        const row = document.querySelector('[data-rail-sticky]')
        const icon = row?.querySelector('i.notes-folder-sticky')
        const svg = icon?.querySelector('svg.notes-folder-sticky-icon')
        return {
          columns: Number(wall?.getAttribute('data-sticky-cols') ?? '0'),
          overflow: getComputedStyle(body).overflowY,
          maxHeight: Number.parseFloat(getComputedStyle(body).maxHeight),
          icon: icon?.className ?? '',
          variant: svg?.getAttribute('data-sticky-icon') ?? '',
          filled: svg?.querySelector('path[fill="currentColor"]') !== null,
          folderRow: document.querySelector('.notes-folder-row[data-folder-path="便签"]') !== null,
          acts: row?.querySelector('[data-folder-act]') !== null
        }
      })()`)
      ok(layout.columns >= 1, '卡片按列往下堆')
      eq(layout.overflow, 'auto', '卡片正文可以滚动')
      ok(layout.maxHeight > 0 && layout.maxHeight <= 280, '卡片正文有最大高度')
      eq(layout.icon, 'notes-folder-sticky', '便签入口不再是 Font Awesome 素材')
      eq(layout.variant, 'fold-solid', '选中态换成实心翻角')
      ok(layout.filled, '翻角是实心的')
      eq(layout.folderRow, false, '便签不再出现在文件树的目录行里')
      eq(layout.acts, false, '便签入口没有改名、删除这些目录动作')

      await ctx.cdp.eval(`document.querySelector('[data-sticky-new]')?.click()`)
      await ctx.waitForNode(async () => (await ctx.quickNoteShown()) === true, '墙上的新建打开小窗')
      await ctx.cdp.eval(`window.launcher.quickNote.hide(true)`, { awaitPromise: true })
      await ctx.waitForNode(async () => (await ctx.quickNoteShown()) === false, '空窗收起')

      await ctx.cdp.eval(`document.querySelector('[data-sticky-delete]')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('#dangerModal')?.classList.contains('open') === true`, {
        timeout: 3000,
        message: '删除前出现确认'
      })
      await ctx.cdp.eval(`document.querySelector('#dangerModal .modal-footer .d-btn:not(.red)')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('#dangerModal')?.classList.contains('open') !== true`, {
        timeout: 3000,
        message: '取消后确认关掉'
      })
      eq(await ctx.cdp.eval(`document.querySelectorAll('[data-sticky-card]').length`), 2, '取消删除后卡片还在')

      // 先把其余列都放一张顶满的,下一张短的才会回到第一张下面
      const columns = layout.columns
      clearStickies(ctx.profileDir)
      const longBody = Array.from({ length: 40 }, () => '这一行把卡片撑到正文的最大高度').join('\n')
      seedSticky(ctx.profileDir, '短甲', '一行')
      for (let index = 1; index < columns; index += 1) seedSticky(ctx.profileDir, `长${index}`, longBody)
      seedSticky(ctx.profileDir, '短乙', '一行')
      // 打开墙时当前笔记已经被清掉。点另一篇才会卸墙；点已经开着的主笔记不会
      await ctx.cdp.eval(`document.querySelector('[data-note-id="E2E 链接目标"]')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('[data-sticky-wall]') === null`, {
        timeout: 3000,
        message: '先离开卡片墙'
      })
      await openStickyWall(ctx)
      await ctx.cdp.waitFor(
        `document.querySelectorAll('[data-sticky-wall] [data-sticky-card]').length === ${columns + 1}`,
        { timeout: 8000, message: '短的两张和填满其余列的长卡片都在' }
      )
      await ctx.cdp.waitFor(
        `![...document.querySelectorAll('[data-sticky-wall] [data-sticky-card]')].some((el) => el.getAnimations().some((item) => item.playState === 'running'))`,
        { timeout: 2000, message: '入场动画结束' }
      ).catch(() => {})
      const stacked = await ctx.cdp.json(`(() => {
        const cards = [...document.querySelectorAll('[data-sticky-wall] [data-sticky-card]')]
        const box = (name) => {
          const el = cards.find((node) => node.querySelector('.sticky-wall-card-title')?.textContent === name)
          if (el === undefined) return null
          return { left: el.offsetLeft, top: el.offsetTop, height: el.offsetHeight }
        }
        return { first: box('短甲'), tall: box('长1'), next: box('短乙') }
      })()`)
      ok(stacked.first !== null && stacked.next !== null, '两张短卡片都在')
      const upper = stacked.first.top <= stacked.next.top ? stacked.first : stacked.next
      const lower = upper === stacked.first ? stacked.next : stacked.first
      ok(Math.abs(lower.left - upper.left) < 1, '下一张短卡回到第一张那一列')
      ok(
        Math.abs(lower.top - (upper.top + upper.height + 14)) < 2,
        '两张之间只留固定间隙'
      )
      if (columns > 1) {
        ok(stacked.tall !== null && lower.top < stacked.tall.top + stacked.tall.height, '不跟长卡的底边对齐')
      }

      // 全墙同列相邻卡片都不能压在一起:量出来的高度必须和真实卡片一致
      const overlaps = await ctx.cdp.json(`(() => {
        const cards = [...document.querySelectorAll('[data-sticky-wall] [data-sticky-card]')].map((el) => ({
          id: el.getAttribute('data-sticky-card'),
          left: Math.round(el.offsetLeft),
          top: el.offsetTop,
          height: el.offsetHeight
        }))
        const byColumn = new Map()
        for (const card of cards) {
          if (!byColumn.has(card.left)) byColumn.set(card.left, [])
          byColumn.get(card.left).push(card)
        }
        const bad = []
        for (const column of byColumn.values()) {
          column.sort((a, b) => a.top - b.top)
          for (let index = 1; index < column.length; index += 1) {
            const gap = column[index].top - (column[index - 1].top + column[index - 1].height)
            if (gap < 13) {
              bad.push({ upper: column[index - 1].id, lower: column[index].id, gap })
            }
          }
        }
        return { bad, count: cards.length }
      })()`)
      ok(overlaps.count >= 2, '墙上有卡片可查重叠')
      eq(overlaps.bad, [], '同列的卡片之间不重叠')
    }
  },
  {
    id: 'capture/wall-drag',
    area: 'capture',
    title: '按住卡片拖到另一张左侧会换序,原位留下同宽的虚线占位卡,这一下不打开小窗;Escape 松开时顺序不变',
    tags: ['capture'],
    fixture: BASIC,
    async run(ctx) {
      clearStickies(ctx.profileDir)
      // 上一条可能留下墙上的顺序。先清掉并卸下卡片墙，新开的墙才是同一组
      await ctx.cdp.eval(`localStorage.removeItem('launcherStickyWallOrder')`)
      await ctx.cdp.eval(`document.querySelector('[data-note-id="E2E 主笔记"]')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('[data-sticky-wall]') === null`, {
        timeout: 3000,
        message: '先离开卡片墙'
      })
      await writeSticky(ctx, '甲', '甲的正文')
      await writeSticky(ctx, '乙', '乙的正文')
      await openStickyWall(ctx)
      await ctx.cdp.waitFor(`document.querySelectorAll('[data-sticky-card]').length === 2`, {
        timeout: 8000,
        message: '两张卡片都在'
      })
      const before = await ctx.cdp.json(
        `[...document.querySelectorAll('[data-sticky-card]')].map((el) => el.getAttribute('data-sticky-card'))`
      )
      ok(before.length === 2, '有两张可拖')
      const onto = before[0]
      const from = before[1]
      // 静默窗口忽略系统鼠标。这里直接在页面里派发指针事件，墙的排序听的就是这一路
      await ctx.cdp.eval(`(() => {
        const fromEl = document.querySelector(${JSON.stringify(`[data-sticky-card="${from}"] .sticky-wall-card-hd`)})
        const ontoEl = document.querySelector(${JSON.stringify(`[data-sticky-card="${onto}"]`)})
        const a = fromEl.getBoundingClientRect()
        const b = ontoEl.getBoundingClientRect()
        const start = { x: a.x + a.width / 2, y: a.y + a.height / 2 }
        const end = { x: b.x + Math.max(12, b.width * 0.25), y: b.y + b.height * 0.35 }
        const fire = (type, x, y, buttons) => {
          const target = document.elementFromPoint(x, y) ?? fromEl
          const init = {
            bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', isPrimary: true,
            button: 0, buttons, clientX: x, clientY: y
          }
          target.dispatchEvent(new PointerEvent(type, init))
          if (type !== 'pointerdown') target.dispatchEvent(new MouseEvent(type === 'pointermove' ? 'mousemove' : 'mouseup', init))
        }
        fire('pointerdown', start.x, start.y, 1)
        window.__stickyDrag = { start, end, fire }
      })()`)
      for (let step = 1; step <= 6; step += 1) {
        await ctx.cdp.eval(`(() => {
          const { start, end, fire } = window.__stickyDrag
          const t = ${step} / 6
          fire('pointermove', start.x + (end.x - start.x) * t, start.y + (end.y - start.y) * t, 1)
        })()`)
        await sleep(30)
      }
      await ctx.cdp.waitFor(
        `(() => {
          const slot = document.querySelector(${JSON.stringify(`[data-sticky-card="${from}"]`)})
          const other = document.querySelector(${JSON.stringify(`[data-sticky-card="${onto}"]`)})
          if (slot === null || other === null || !slot.classList.contains('placeholder')) return false
          if (document.querySelector('.sticky-wall-ghost') === null) return false
          const style = getComputedStyle(slot)
          const a = slot.getBoundingClientRect()
          const b = other.getBoundingClientRect()
          return style.borderTopStyle === 'dashed' && Math.abs(a.width - b.width) <= 1 && a.height > 8
        })()`,
        { timeout: 2000, message: '原位留下同宽的虚线占位卡,跟手卡片还在' }
      )
      await ctx.cdp.eval(`window.__stickyDrag.fire('pointerup', window.__stickyDrag.end.x, window.__stickyDrag.end.y, 0)`)
      await ctx.cdp.waitFor(
        `document.querySelector('[data-sticky-card]')?.getAttribute('data-sticky-card') === ${JSON.stringify(from)}`,
        { timeout: 3000, message: '松手后被拖的卡排到前面' }
      )
      ok((await ctx.quickNoteShown()) === false, '拖拽没有打开小窗')

      const parked = await ctx.cdp.json(
        `[...document.querySelectorAll('[data-sticky-wall] [data-sticky-card]')].map((el) => el.getAttribute('data-sticky-card'))`
      )
      await ctx.cdp.eval(`(() => {
        const el = document.querySelector('[data-sticky-card] .sticky-wall-card-hd')
        const r = el.getBoundingClientRect()
        const fire = (type, x, y, buttons) => {
          el.dispatchEvent(new PointerEvent(type, {
            bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', isPrimary: true,
            button: 0, buttons, clientX: x, clientY: y
          }))
        }
        fire('pointerdown', r.x + r.width / 2, r.y + r.height / 2, 1)
        fire('pointermove', r.x + r.width / 2 + 80, r.y + r.height / 2 + 40, 1)
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
        fire('pointerup', r.x + r.width / 2 + 80, r.y + r.height / 2 + 40, 0)
      })()`)
      await sleep(240)
      const after = await ctx.cdp.json(
        `[...document.querySelectorAll('[data-sticky-wall] [data-sticky-card]')].map((el) => el.getAttribute('data-sticky-card'))`
      )
      eq(after.join('|'), parked.join('|'), 'Escape 松开时顺序不变')
    }
  },
  {
    id: 'capture/wall-lazy',
    area: 'capture',
    title: '卡片墙往下滚才把还没进入视口的卡片画出来,出现时带淡入',
    tags: ['capture'],
    fixture: BASIC,
    async run(ctx) {
      await ctx.cdp.eval(`localStorage.removeItem('launcherStickyWallOrder')`)
      await ctx.cdp.eval(`document.querySelector('[data-note-id="E2E 链接目标"]')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('[data-sticky-wall]') === null`, {
        timeout: 3000,
        message: '先离开卡片墙'
      })
      const longBody = Array.from({ length: 40 }, () => '这一行把卡片撑到正文的最大高度').join('\n')
      clearStickies(ctx.profileDir)
      // 正文最高 280。两列时要超过视口再加一屏，至少十几张
      for (let index = 0; index < 16; index += 1) seedSticky(ctx.profileDir, `懒${index}`, longBody)
      await openStickyWall(ctx)
      await ctx.cdp.waitFor(`document.querySelector('[data-sticky-cols]') !== null`, {
        timeout: 8000,
        message: '卡片墙排好了列'
      })
      await ctx.cdp.waitFor(`(() => {
        const host = document.querySelector('.sticky-wall-host')
        const wall = document.querySelector('[data-sticky-wall]')
        if (host === null || wall === null) return false
        const view = host.clientHeight
        return Number.parseFloat(wall.style.height) > host.scrollTop + view * 2
      })()`, { timeout: 8000, message: '墙比一屏再加一屏还高' })
      const hidden = await ctx.cdp.json(`(() => {
        const host = document.querySelector('.sticky-wall-host')
        const wall = document.querySelector('[data-sticky-wall]')
        const view = host.clientHeight
        const edge = host.scrollTop + view
        const below = Number.parseFloat(wall.style.height) > edge + view
        const cards = [...document.querySelectorAll('[data-sticky-wall] [data-sticky-card]')]
        const missing = cards.length === 0
          ? ['none']
          : [...Array(16).keys()].map((index) => '便签/懒' + index)
            .filter((id) => document.querySelector('[data-sticky-wall] [data-sticky-card="' + id + '"]') === null)
        return {
          below,
          missing,
          view,
          height: wall.style.height,
          cols: wall.getAttribute('data-sticky-cols'),
          cards: cards.length,
          ids: cards.map((el) => el.getAttribute('data-sticky-card')),
          tops: cards.map((el) => el.offsetTop)
        }
      })()`)
      ok(hidden.below, '墙比一屏再加一屏还高')
      ok(hidden.missing.length > 0, '还没滚到的卡片没有画出来')
      const late = hidden.missing[hidden.missing.length - 1]
      const lateSel = JSON.stringify(`[data-sticky-wall] [data-sticky-card="${late}"]`)
      // 入场动画只有 180ms,滚动之后再跨一次 CDP 去读 getAnimations() 会读到空。
      // 换成先装好监听:卡片一进 DOM 就在那一帧记下它的动画,断言的是真的在场上跑过,
      // 不是「此刻还在跑」。
      await ctx.cdp.eval(`(() => {
        window.__e2eFaded = {}
        const wall = document.querySelector('[data-sticky-wall]')
        if (wall === null) return
        const watch = (el) => {
          // React 在 commit 里同步起动画,MutationObserver 的回调在同一个任务之后;
          // 等到下一帧再读,动画还在 180ms 的生命周期里,但元素已经画出来了
          requestAnimationFrame(() => {
            window.__e2eFaded[el.dataset.stickyCard] = el.getAnimations().flatMap((item) =>
              (item.effect?.getKeyframes() ?? []).map((frame) => frame.opacity ?? null)
            )
          })
        }
        new MutationObserver((records) => {
          for (const record of records) {
            for (const node of record.addedNodes) {
              if (node instanceof HTMLElement && node.matches('[data-sticky-card]')) watch(node)
            }
          }
        }).observe(wall, { childList: true })
      })()`)
      await ctx.cdp.eval(`document.querySelector('.sticky-wall-host').scrollTop = document.querySelector('.sticky-wall-host').scrollHeight`)
      await ctx.cdp.waitFor(
        `document.querySelector(${lateSel}) !== null`,
        { timeout: 4000, message: '滚到底后这张卡片出现' }
      )
      await ctx.cdp.waitFor(
        `window.__e2eFaded[${JSON.stringify(late)}] !== undefined`,
        { timeout: 2000, message: '记下滚出来的这张卡的动画' }
      )
      const motion = await ctx.cdp.json(`(() => ({
        live: window.__e2eFaded[${JSON.stringify(late)}],
        reduce: window.matchMedia('(prefers-reduced-motion: reduce)').matches
      }))()`)
      ok(
        motion.reduce === true || motion.live.some((value) => Number(value) === 0),
        `出现时带淡入（${late}：${JSON.stringify(motion.live)}）`
      )
    }
  },
  {
    id: 'capture/wall-desktop',
    area: 'capture',
    title: '正在桌面上的便签排到卡片墙最前且图钉按下并变成实心(不另加文字标识),再点图钉取消钉住后回到线框、顺序回到钉之前、小窗收起,文件仍在',
    tags: ['capture'],
    fixture: BASIC,
    async run(ctx) {
      clearStickies(ctx.profileDir)
      await ctx.cdp.eval(`localStorage.removeItem('launcherStickyWallOrder')`)
      await ctx.cdp.eval(`document.querySelector('[data-note-id="E2E 主笔记"]')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('[data-sticky-wall]') === null`, {
        timeout: 3000,
        message: '先离开卡片墙'
      })
      await writeSticky(ctx, '甲', '甲的正文')
      await writeSticky(ctx, '乙', '乙的正文')
      await openStickyWall(ctx)
      await ctx.cdp.waitFor(
        `document.querySelectorAll('[data-sticky-wall] [data-sticky-card]').length === 2`,
        { timeout: 8000, message: '两张卡片都在' }
      )
      const before = await ctx.cdp.json(
        `[...document.querySelectorAll('[data-sticky-wall] [data-sticky-card]')].map((el) => el.getAttribute('data-sticky-card'))`
      )
      eq(before.length, 2, '有两张')
      eq(
        await ctx.cdp.eval(
          `document.querySelector('[data-sticky-wall] [data-sticky-desktop="true"]') === null`
        ),
        true,
        '都收起了,墙上没有桌面上的那张'
      )
      const parked = before[0]
      const opened = before[1]
      await ctx.cdp.eval(
        `document.querySelector(${JSON.stringify(`[data-sticky-wall] [data-sticky-card="${opened}"] [data-pin-desktop]`)})?.click()`
      )
      await ctx.waitForNode(async () => (await ctx.quickNoteShown()) === true, '排在后面的那张钉到桌面')
      await ctx.cdp.waitFor(
        `(() => {
          const cards = [...document.querySelectorAll('[data-sticky-wall] [data-sticky-card]')]
          // 已钉状态只靠图钉按下表达,头部除了标题没有额外的文字
          const title = cards[0]?.querySelector('.sticky-wall-card-title')?.textContent?.trim() ?? ''
          const head = cards[0]?.querySelector('.sticky-wall-card-hd')?.textContent?.trim() ?? ''
          return cards[0]?.getAttribute('data-sticky-card') === ${JSON.stringify(opened)}
            && cards[0]?.getAttribute('data-sticky-desktop') === 'true'
            && title !== ''
            && head === title
            && cards[1]?.getAttribute('data-sticky-card') === ${JSON.stringify(parked)}
            && cards[1]?.getAttribute('data-sticky-desktop') !== 'true'
        })()`,
        { timeout: 8000, message: '桌面上的那张排到最前,头部只有标题' }
      )
      // 已钉的那张,图钉是按下的;同一颗图钉再点一次就是取消钉住
      const desktopPin = `[data-sticky-wall] [data-sticky-card="${opened}"] [data-pin-desktop]`
      eq(
        await ctx.cdp.eval(`document.querySelector(${JSON.stringify(desktopPin)})?.getAttribute('aria-pressed')`),
        'true',
        '已钉的那张图钉是按下的'
      )
      const pinFill = await ctx.cdp.json(`(() => {
        const read = (id) => {
          const svg = document.querySelector('[data-sticky-wall] [data-sticky-card="' + id + '"] [data-pin-desktop] svg')
          const body = svg?.querySelector('path')
          const needle = svg?.querySelectorAll('path')[1]
          const probe = document.createElement('span')
          probe.style.color = 'var(--accent)'
          document.body.append(probe)
          const accent = getComputedStyle(probe).color
          probe.remove()
          return {
            body: body?.getAttribute('fill') ?? '',
            needle: needle?.getAttribute('fill') ?? '',
            fill: body === null || body === undefined ? '' : getComputedStyle(body).fill,
            accent
          }
        }
        return { opened: read(${JSON.stringify(opened)}), parked: read(${JSON.stringify(parked)}) }
      })()`)
      eq(pinFill.opened.body, 'currentColor', '已钉的那张图钉钉身是实心')
      eq(pinFill.opened.needle, 'none', '实心图钉的针仍是描边')
      eq(pinFill.opened.fill, pinFill.opened.accent, '实心填充跟随强调色')
      eq(pinFill.parked.body, 'none', '没钉的那张图钉仍是线框')
      await ctx.cdp.eval(`document.querySelector(${JSON.stringify(desktopPin)})?.click()`)
      await ctx.waitForNode(async () => (await ctx.quickNoteShown()) === false, '再点一次图钉,小窗收起')
      await ctx.cdp.waitFor(
        `(() => {
          const cards = [...document.querySelectorAll('[data-sticky-wall] [data-sticky-card]')].map((el) => el.getAttribute('data-sticky-card'))
          return cards.join('|') === ${JSON.stringify(before.join('|'))}
            && document.querySelector('[data-sticky-wall] [data-sticky-desktop="true"]') === null
            && document.querySelector(${JSON.stringify(desktopPin)})?.getAttribute('aria-pressed') === 'false'
            && document.querySelector(${JSON.stringify(desktopPin + ' svg path')})?.getAttribute('fill') === 'none'
        })()`,
        { timeout: 8000, message: '取消钉住后顺序回到钉之前,图钉松开并回到线框' }
      )
      eq(stickyFiles(ctx.profileDir).length, 2, '取消钉住不删文件')

      // 同一颗图钉还能再钉回去,按钮是双向的
      await ctx.cdp.eval(`document.querySelector(${JSON.stringify(desktopPin)})?.click()`)
      await ctx.waitForNode(async () => (await ctx.quickNoteShown()) === true, '同一颗图钉能重新钉到桌面')
      await ctx.cdp.waitFor(
        `document.querySelector('[data-sticky-wall] [data-sticky-card="${opened}"]')?.getAttribute('data-sticky-desktop') === 'true'
          && document.querySelector(${JSON.stringify(desktopPin)})?.getAttribute('aria-pressed') === 'true'
          && document.querySelector(${JSON.stringify(desktopPin + ' svg path')})?.getAttribute('fill') === 'currentColor'`,
        { timeout: 8000, message: '重新钉住后又是那张排到最前、图钉按下并变成实心' }
      )
      await ctx.cdp.eval(`document.querySelector(${JSON.stringify(desktopPin)})?.click()`)
      await ctx.waitForNode(async () => (await ctx.quickNoteShown()) === false, '最后再取消钉住,清理干净')
    }
  },
  {
    id: 'capture/chrome-hover',
    area: 'capture',
    title: '展开时正文贴到窗口顶部,悬停顶部或右上角时只出现药丸(六点拖动手柄 + 外观 / 收起 / 图钉)、不改变高度,第一行点得进去;药丸上半点得中、在药丸上拖动不拖窗,从正文直接移到药丸也会打开且不闪;按住六点或感应条可拖动窗口,图钉上不行',
    tags: ['capture', 'qn-style'],
    fixture: BASIC,
    async run(ctx) {
      clearStickies(ctx.profileDir)
      await ctx.openQuickNote()
      const q = await ctx.quickNoteWindow()
      await ctx.quickNoteType('# 标题\n正文一行')
      // 光标放到第二行,第一行才收起井号
      await q.key('ArrowUp', 'ArrowUp', 38)
      await q.key('Home', 'Home', 36)
      await q.key('ArrowDown', 'ArrowDown', 40)
      await ctx.waitForNode(async () => {
        const shown = await q.eval(`document.querySelector('.quick-note-editor .cm-line')?.textContent ?? ''`)
        return !shown.includes('#') && shown.includes('标题')
      }, '第一行只剩标题文字')
      const region = await q.json(`(() => {
        const regionOf = (sel) => {
          const el = document.querySelector(sel)
          if (el === null) return ''
          return getComputedStyle(el).getPropertyValue('-webkit-app-region').trim()
        }
        return { head: regionOf('.quick-note-head'), drag: regionOf('[data-quick-note-drag]') }
      })()`)
      eq(region.head, 'no-drag', '标题条不交给系统拖拽,悬停才能稳定出现')
      eq(region.drag, 'no-drag', '拖拽空白也不交给系统')
      // 先把指针放到正文里,未悬停态才是确定的
      await q.mouse('mouseMoved', 190, 120)
      await q.waitFor(
        `Number.parseFloat(getComputedStyle(document.querySelector('.quick-note-actions')).opacity) < 0.01`,
        { timeout: 2000, message: '未悬停时按钮已淡出' }
      )
      const rest = await qnBox(q)
      ok(Math.abs(rest.head - 30) <= 3, `未悬停栏常驻约 30px,实际 ${rest.head}`)
      const topGap = await q.json(`(() => {
        const root = document.querySelector('[data-quick-note]')?.getBoundingClientRect()
        const line = document.querySelector('.quick-note-editor .cm-line')?.getBoundingClientRect()
        if (root === undefined || line === undefined) return null
        return line.top - root.top
      })()`)
      ok(topGap !== null && topGap <= 26, `正文第一行贴到窗口顶部,实际离顶 ${topGap}px`)
      eq(rest.title.opacity, 0, '展开时标题只是淡出的残影')
      eq(rest.title.pointer, 'none', '展开态标题不接指针')
      eq(rest.title.aria, 'true', '展开态标题对读屏隐藏')
      eq(rest.appearance.opacity, 0, '外观按钮不可见')
      eq(rest.pin.opacity, 0, '图钉不可见')
      eq(rest.appearance.visible, false, '外观按钮不可点')
      eq(rest.pin.visible, false, '图钉不可点')
      ok(isClear(rest.actionsBackground), `未悬停时药丸没有底,实际 ${rest.actionsBackground}`)
      eq(rest.dots.present, true, '六点手柄挂在药丸里')
      eq(rest.dots.visible, false, '未悬停时六点也不可见')
      eq(rest.dots.opacity, 0, '六点随药丸一起淡出')
      ok(isClear(rest.headBackground), `未悬停时整条仍透明,实际 ${rest.headBackground}`)
      eq(rest.headPointer, 'none', '整条不接管指针')
      eq(
        await q.eval(`document.querySelector('.quick-note-grip') === null`),
        true,
        '正中那条拖拽提示横杠已经去掉'
      )
      // 顶栏是浮层,但只接管顶部 8px 感应条和右侧按钮。按在第一行是在选字,不是拖窗
      const clickFrom = await q.eval(`window.screenX`)
      await q.mouse('mouseMoved', 120, 24)
      await q.mouse('mousePressed', 120, 24, { buttons: 1 })
      await q.mouse('mouseMoved', 160, 24, { buttons: 1 })
      await q.mouse('mouseReleased', 160, 24, { buttons: 0 })
      await sleep(120)
      const clickTo = await q.eval(`window.screenX`)
      ok(Math.abs(clickTo - clickFrom) <= 1, `按住第一行不拖窗,${clickFrom} → ${clickTo}`)
      eq(
        await q.eval(`document.querySelector('.quick-note-editor .cm-focused') !== null`),
        true,
        '第一行点得进编辑器'
      )
      const before = rest.editor
      await hoverHead(q)
      await moveOnHead(q, 48)
      await moveOnHead(q, 96)
      await q.waitFor(
        `Number.parseFloat(getComputedStyle(document.querySelector('.quick-note-actions')).opacity) > 0.99`,
        { timeout: 2000, message: '按钮淡入完成' }
      )
      const open = await qnBox(q)
      ok(Math.abs(open.head - 30) <= 3, `悬停后仍约 30px,实际 ${open.head}`)
      ok(Math.abs(open.head - rest.head) <= 1, `悬停不改变条高,之前 ${rest.head} 现在 ${open.head}`)
      ok(isClear(open.headBackground), `药丸之外仍是透明的标题条,实际 ${open.headBackground}`)
      ok(!isClear(open.actionsBackground), `悬停后药丸有一块自己的底,实际 ${open.actionsBackground}`)
      ok(open.actionsShadow !== 'none', `悬停后药丸有投影,实际 ${open.actionsShadow}`)
      eq(open.appearance.visible, true, '外观按钮出现且可点')
      eq(open.pin.visible, true, '图钉出现且可点')
      ok(open.pin.rightInset >= 8, `图钉离窗口右缘至少 8px,实际 ${open.pin.rightInset.toFixed(1)}`)
      eq(open.title.opacity, 0, '悬停药丸里标题仍是淡出的残影')
      eq(open.title.pointer, 'none', '悬停时标题也不接指针')
      eq(open.dots.visible, true, '悬停后六点手柄出现')
      eq(open.dots.circles, 6, `六点手柄是 6 个圆点,实际 ${open.dots.circles}`)
      eq(open.dots.leftOfButton, true, '六点在第一个图标左边')
      ok(open.dots.leading >= 1, `六点落在药丸内,离左缘 ${open.dots.leading.toFixed(1)}px`)
      ok(open.dots.width >= 10 && open.dots.height >= 12, `六点有可按住的大小,${open.dots.width}×${open.dots.height}`)
      ok(Math.abs(open.editor - before) <= 1, `正文高度不变,之前 ${before} 现在 ${open.editor}`)
      // 回归:感应条原来盖住药丸上半截,点按钮上半会落到感应条上(点不中,甚至开始拖窗)
      const band = await q.json(`(() => {
        const button = document.querySelector('[data-quick-note-appearance]')
        const sensor = document.querySelector('.quick-note-sensor')?.getBoundingClientRect()
        if (button === null) return null
        const r = button.getBoundingClientRect()
        const y = sensor === undefined ? r.top + 3 : sensor.top + sensor.height / 2
        const at = document.elementFromPoint(r.left + r.width / 2, y)
        return {
          x: r.left + r.width / 2,
          y,
          hitsButton: at !== null && at.closest('[data-quick-note-appearance]') === button,
          hitsSensor: at !== null && at.closest('.quick-note-sensor') !== null
        }
      })()`)
      ok(band !== null, '药丸和感应条都量得到')
      eq(band?.hitsButton, true, `药丸上半命中的是按钮本身,实际 ${JSON.stringify(band)}`)
      eq(band?.hitsSensor, false, '感应条不再盖住药丸上半截')
      const bandFrom = await q.eval(`window.screenX`)
      await q.mouse('mouseMoved', band.x, band.y)
      await q.mouse('mousePressed', band.x, band.y, { buttons: 1 })
      await q.mouse('mouseMoved', band.x + 40, band.y, { buttons: 1 })
      await q.mouse('mouseReleased', band.x + 40, band.y, { buttons: 0 })
      await sleep(120)
      const bandTo = await q.eval(`window.screenX`)
      ok(Math.abs(bandTo - bandFrom) <= 1, `在药丸上半按住拖动也不会拖窗,${bandFrom} → ${bandTo}`)
      eq(
        await q.eval(`document.querySelector('[data-quick-note-appearance-panel]') === null`),
        true,
        '拖动没被当成点击,面板没有打开'
      )
      // 同一点按下再松开(不位移):按钮正常生效
      await q.mouse('mouseMoved', band.x, band.y)
      await q.mouse('mousePressed', band.x, band.y, { buttons: 1 })
      await q.mouse('mouseReleased', band.x, band.y, { buttons: 0 })
      await q.waitFor(`document.querySelector('[data-qn-opacity]') !== null`, {
        timeout: 3000,
        message: '药丸上半点得开外观面板'
      })
      await q.mouse('mouseMoved', band.x, band.y)
      await q.mouse('mousePressed', band.x, band.y, { buttons: 1 })
      await q.mouse('mouseReleased', band.x, band.y, { buttons: 0 })
      await q.waitFor(`document.querySelector('[data-quick-note-appearance-panel]') === null`, {
        timeout: 3000,
        message: '再点一下关掉面板'
      })
      await q.mouse('mouseMoved', 190, 80)
      await ctx.waitForNode(async () => {
        const chrome = await q.eval(
          `document.querySelector('[data-quick-note]')?.getAttribute('data-quick-note-chrome')`
        )
        return chrome === 'closed'
      }, '鼠标离开后条收回')
      await q.waitFor(
        `Number.parseFloat(getComputedStyle(document.querySelector('.quick-note-actions')).opacity) < 0.01`,
        { timeout: 2000, message: '按钮淡出完成' }
      )
      await waitActionsClear(q)
      const back = await qnBox(q)
      ok(Math.abs(back.head - 30) <= 3, `收回后仍约 30px,实际 ${back.head}`)
      ok(isClear(back.actionsBackground), `收回后药丸底又没了,实际 ${back.actionsBackground}`)
      eq(back.dots.visible, false, '收回后六点又不可见')
      eq(back.appearance.opacity, 0, '外观又不可见')
      eq(back.pin.opacity, 0, '图钉又不可见')
      ok(Math.abs(back.editor - before) <= 1, '收回后正文高度仍不变')
      // 关闭态从正文直接移到药丸(不经过 8px 感应条)也要打开,否则第一下点击落到正文上
      const pillAt = await q.json(`(() => {
        const sensor = document.querySelector('.quick-note-sensor')?.getBoundingClientRect()
        const look = (sel) => {
          const el = document.querySelector(sel)
          if (el === null) return null
          const r = el.getBoundingClientRect()
          return { x: r.left + r.width / 2, y: r.bottom - 8 }
        }
        return {
          y: sensor === undefined ? 20 : sensor.bottom + 6,
          appearance: look('[data-quick-note-appearance]'),
          dots: look('.quick-note-drag-dots'),
          collapse: look('.quick-note-collapse'),
          pin: look('.quick-note-close')
        }
      })()`)
      ok(pillAt.appearance !== null, '药丸按钮量得到')
      await q.mouse('mouseMoved', pillAt.appearance.x, pillAt.y)
      await q.waitFor(
        `document.querySelector('[data-quick-note]')?.getAttribute('data-quick-note-chrome') === 'open'`,
        { timeout: 3000, message: '从正文直接移到药丸也打开' }
      )
      await q.waitFor(
        `Number.parseFloat(getComputedStyle(document.querySelector('.quick-note-actions')).opacity) > 0.99`,
        { timeout: 2000, message: '从正文接近时药丸淡入完成' }
      )
      // 在药丸里来回移动、每次停顿 40ms:不能闪回 closed
      const stays = []
      for (const point of [pillAt.appearance, pillAt.dots, pillAt.appearance, pillAt.collapse, pillAt.pin, pillAt.appearance]) {
        await q.mouse('mouseMoved', point.x, pillAt.y)
        await sleep(40)
        stays.push(
          await q.eval(`document.querySelector('[data-quick-note]')?.getAttribute('data-quick-note-chrome')`)
        )
      }
      ok(
        stays.every((state) => state === 'open'),
        `在药丸里移动不闪烁,采样 ${stays.join(',')}`
      )
      const frameBefore = await ctx.quickNoteFrame()
      const screenBefore = await q.eval(`window.screenX`)
      await dragBlank(q, 40)
      let screenAfter = screenBefore
      const movedAt = Date.now()
      while (Date.now() - movedAt < 2000) {
        screenAfter = await q.eval(`window.screenX`)
        if (Math.abs(screenAfter - screenBefore - 40) <= 6) break
        await sleep(30)
      }
      ok(
        Math.abs(screenAfter - screenBefore - 40) <= 6,
        `空白处拖动窗口右移约 40,之前 ${screenBefore} 现在 ${screenAfter}`
      )
      const frameAfter = await ctx.quickNoteFrame()
      ok(Math.abs(frameAfter.height - frameBefore.height) <= 2, '拖动窗口不改高度')
      await hoverHead(q)
      const pinAt = await q.json(`(() => {
        const el = document.querySelector('.quick-note-close')
        if (el === null) return null
        const r = el.getBoundingClientRect()
        if (r.width < 1) return null
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
      })()`)
      ok(pinAt !== null, '图钉在悬停栏上')
      const stayed = await q.eval(`window.screenX`)
      await q.mouse('mousePressed', pinAt.x, pinAt.y, { buttons: 1 })
      await q.mouse('mouseMoved', pinAt.x + 40, pinAt.y, { buttons: 1 })
      await q.mouse('mouseReleased', pinAt.x + 40, pinAt.y, { buttons: 0 })
      await sleep(200)
      const afterPin = await q.eval(`window.screenX`)
      ok(Math.abs(afterPin - stayed) <= 2, `按在图钉上拖不动窗口,之前 ${stayed} 现在 ${afterPin}`)
      // 六点手柄本身能拖:按住它往右拉 40px,窗口跟着走
      await hoverHead(q)
      const dotsAt = await q.json(`(() => {
        const el = document.querySelector('.quick-note-drag-dots')
        if (el === null) return null
        const r = el.getBoundingClientRect()
        if (r.width < 1) return null
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
      })()`)
      ok(dotsAt !== null, '六点手柄量得到')
      const dotsFrom = await q.eval(`window.screenX`)
      const dotsHeight = (await ctx.quickNoteFrame()).height
      await q.mouse('mouseMoved', dotsAt.x, dotsAt.y)
      await q.mouse('mousePressed', dotsAt.x, dotsAt.y, { buttons: 1 })
      await q.mouse('mouseMoved', dotsAt.x + 40, dotsAt.y, { buttons: 1 })
      await q.mouse('mouseReleased', dotsAt.x + 40, dotsAt.y, { buttons: 0 })
      let dotsTo = dotsFrom
      const dotsAtMs = Date.now()
      while (Date.now() - dotsAtMs < 2000) {
        dotsTo = await q.eval(`window.screenX`)
        if (Math.abs(dotsTo - dotsFrom - 40) <= 6) break
        await sleep(30)
      }
      ok(
        Math.abs(dotsTo - dotsFrom - 40) <= 6,
        `按住六点拖动窗口右移约 40,之前 ${dotsFrom} 现在 ${dotsTo}`
      )
      ok(Math.abs((await ctx.quickNoteFrame()).height - dotsHeight) <= 2, '按住六点拖动不改高度')
    }
  },
  {
    id: 'capture/collapse',
    area: 'capture',
    title: '收起成 300×26 的小条:标题 12px 单行截断、六点与图钉收起(宽度 0 / 不可命中)、展开按钮留在最右一格,整条是抓手(拖动时 grabbing)、只有展开按钮是 pointer,系统窗口缩放关掉;点标题展开回原尺寸和正文、编辑器淡入、图钉恢复,销毁后再钉是展开的',
    tags: ['capture', 'qn-style'],
    fixture: BASIC,
    async run(ctx) {
      clearStickies(ctx.profileDir)
      const sentence = '这是一句长得超过便签宽度所以收起后必须截断的标题文字用来验收省略'
      await ctx.openQuickNote()
      const q = await ctx.quickNoteWindow()
      await ctx.quickNoteType(`${sentence}\n下面还有一行`)
      await ctx.waitForNode(
        async () =>
          (await q.eval(
            `document.querySelector('[data-quick-note-pinned]')?.getAttribute('data-quick-note-pinned')`
          )) === 'true',
        '先落盘,收起才不会写进文件'
      )
      const before = await ctx.quickNoteFrame()
      const file = stickyFiles(ctx.profileDir)[0]
      const rawBefore = readFileSync(join(ctx.profileDir, 'notes', STICKY_DIR, file), 'utf8')
      await hoverHead(q)
      await q.eval(`document.querySelector('[data-quick-note-collapse]')?.click()`)
      const folded = await ctx.quickNoteFrame()
      await ctx.quickNoteFit(folded.width, folded.height)
      eq(folded.collapsed, true, '主进程记成收起')
      ok(Math.abs(folded.height - 26) <= 2, `内容高度约 26,实际 ${folded.height}`)
      ok(Math.abs(folded.width - 300) <= 2, `收起条宽度固定 300,实际 ${folded.width}`)
      eq(folded.resizable, false, '收起后系统级窗口缩放也关掉,贴边拉不动')
      await ctx.waitForNode(async () => {
        const box = await q.json(`(() => {
          const root = document.querySelector('[data-quick-note]')?.getBoundingClientRect()
          const editor = document.querySelector('.quick-note-editor')
          return {
            height: root?.height ?? 0,
            editorOpacity: editor === null ? 0 : Number.parseFloat(getComputedStyle(editor).opacity),
            editorHeight: editor?.getBoundingClientRect().height ?? 0
          }
        })()`)
        return box.editorOpacity <= 0.01 && box.editorHeight <= 1 && Math.abs(box.height - folded.height) <= 4
      }, '编辑器淡出,条高与内容尺寸一致')
      // 等 CSS 过渡走完再量按钮和标题的字号
      await settleMorph(q)
      const strip = await q.json(`(() => {
        const title = document.querySelector('[data-quick-note-title]')
        const head = document.querySelector('.quick-note-head')?.getBoundingClientRect()
        const root = document.querySelector('[data-quick-note]')?.getBoundingClientRect()
        const pinEl = document.querySelector('.quick-note-close')
        const pin = pinEl?.getBoundingClientRect() ?? null
        const pinStyle = pinEl === null ? null : getComputedStyle(pinEl)
        const expandButton = document.querySelector('[data-quick-note-collapse]')
        const expandRect = expandButton?.getBoundingClientRect()
        const hit = (x, y) => {
          const el = document.elementFromPoint(x, y)
          if (el === null) return ''
          if (el.closest('[data-quick-note-collapse]') !== null) return 'expand'
          if (el.closest('.quick-note-close') !== null) return 'pin'
          if (el.closest('.quick-note-head') !== null) return 'head'
          return el.tagName
        }
        const headEl = document.querySelector('.quick-note-head')
        const headStyle = headEl === null ? null : getComputedStyle(headEl)
        const rootStyle = root === undefined ? null : getComputedStyle(document.querySelector('[data-quick-note]'))
        const style = title === null ? null : getComputedStyle(title)
        let textBox = null
        let titleBox = null
        if (title !== null) {
          const range = document.createRange()
          range.selectNodeContents(title)
          textBox = range.getBoundingClientRect()
          titleBox = title.getBoundingClientRect()
        }
        const appearance = style === null
          ? ''
          : (style.webkitAppearance || style.getPropertyValue('-webkit-appearance') || '').trim()
        return {
          text: title?.textContent ?? '',
          overflow: title !== null && title.scrollWidth > title.clientWidth + 1,
          whiteSpace: style?.whiteSpace ?? '',
          background: style?.backgroundColor ?? '',
          border: style === null
            ? ''
            : [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth].join(','),
          appearance,
          textTop: textBox?.top ?? 0,
          textBottom: textBox?.bottom ?? 0,
          textHeight: textBox?.height ?? 0,
          headTop: head?.top ?? 0,
          headBottom: head?.bottom ?? 0,
          leftInset: root === undefined || titleBox === null ? 0 : titleBox.left - root.left,
          pinWidth: pin?.width ?? 0,
          pinOpacity: pinStyle === null ? 0 : Number.parseFloat(pinStyle.opacity),
          pinAria: pinEl?.getAttribute('aria-hidden') ?? '',
          pinPointer: pinStyle?.pointerEvents ?? '',
          pinHit: pin === null ? '' : hit(pin.right, pin.top + pin.height / 2),
          expandHit:
            expandRect === undefined
              ? ''
              : hit(expandRect.left + expandRect.width / 2, expandRect.top + expandRect.height / 2),
          fontSize: style === null ? 0 : Number.parseFloat(style.fontSize),
          fontWeight: style === null ? 0 : Number.parseFloat(style.fontWeight),
          expandRightInset: root === undefined || expandRect === undefined ? 0 : root.right - expandRect.right,
          expandWidth: expandRect?.width ?? 0,
          expandHeight: expandRect?.height ?? 0,
          cursor: style?.cursor ?? '',
          headCursor: headStyle?.cursor ?? '',
          rootCursor: rootStyle?.cursor ?? '',
          expandCursor: expandButton === null ? '' : getComputedStyle(expandButton).cursor,
          edges: document.querySelectorAll('[data-edge]').length
        }
      })()`)
      eq(strip.text, sentence, '条上是去掉标记后的整句')
      eq(strip.whiteSpace, 'nowrap', '标题是单行')
      ok(strip.overflow === true, '超长被截断')
      ok(
        strip.background === 'rgba(0, 0, 0, 0)' || strip.background === 'transparent',
        `标题没有按钮底色,实际 ${strip.background}`
      )
      eq(strip.border, '0px,0px,0px,0px', `标题没有边框,实际 ${strip.border}`)
      eq(strip.appearance, 'none', `标题不是系统控件,实际 ${strip.appearance}`)
      ok(strip.textHeight >= 12, `标题文字看得见,高度 ${strip.textHeight}`)
      ok(
        strip.textTop >= strip.headTop - 1 && strip.textBottom <= strip.headBottom + 1,
        `文字落在条内,文字 ${strip.textTop}-${strip.textBottom} 条 ${strip.headTop}-${strip.headBottom}`
      )
      ok(strip.leftInset >= 12, `标题离左边至少 12px,实际 ${strip.leftInset}`)
      eq(strip.pinWidth, 0, '收起条上图钉宽度收成 0,不占条上的位置')
      ok(strip.pinOpacity <= 0.01, `图钉淡出,实际 ${strip.pinOpacity}`)
      eq(strip.pinAria, 'true', '收起态图钉对读屏隐藏')
      eq(strip.pinPointer, 'none', '收起态图钉不接指针')
      ok(strip.pinHit !== 'pin', `图钉藏起来后原位置点不中它,实际命中 ${strip.pinHit}`)
      ok(strip.expandHit === 'expand', `展开按钮中间点中的是它自己,实际命中 ${strip.expandHit}`)
      ok(Math.abs(strip.fontSize - 12) <= 0.6, `收起条标题字号 12px,实际 ${strip.fontSize}`)
      ok(strip.fontWeight <= 500, `收起条标题不超过 500 字重,实际 ${strip.fontWeight}`)
      ok(strip.expandRightInset >= 10, `展开按钮离右边至少 10px,实际 ${strip.expandRightInset}`)
      ok(
        strip.expandWidth > 0 && strip.expandWidth <= 24 && strip.expandHeight > 0 && strip.expandHeight <= 24,
        `展开按钮收进 26px 的条里,实际 ${strip.expandWidth}×${strip.expandHeight}`
      )
      eq(strip.cursor, 'grab', `标题是抓手,实际 ${strip.cursor}`)
      eq(strip.headCursor, 'grab', `整条是抓手,实际 ${strip.headCursor}`)
      eq(strip.rootCursor, 'grab', `窗口根节点也是抓手,实际 ${strip.rootCursor}`)
      eq(strip.expandCursor, 'pointer', `只有展开按钮是 pointer,实际 ${strip.expandCursor}`)
      eq(strip.edges, 0, '收起后没有任何热区,不能改尺寸')
      eq(readFileSync(join(ctx.profileDir, 'notes', STICKY_DIR, file), 'utf8'), rawBefore, '收起不写文件')
      const titleAt = await q.json(`(() => {
        const el = document.querySelector('[data-quick-note-title]')
        const r = el.getBoundingClientRect()
        return { x: r.left + Math.min(20, r.width / 2), y: r.top + r.height / 2 }
      })()`)
      // 收起条上按住拖 40px:窗口移动,仍是收起的
      const dragFrom = await q.eval(`window.screenX`)
      await q.mouse('mouseMoved', titleAt.x, titleAt.y)
      await q.mouse('mousePressed', titleAt.x, titleAt.y, { buttons: 1 })
      await q.mouse('mouseMoved', titleAt.x + 40, titleAt.y, { buttons: 1 })
      await q.waitFor(
        `document.querySelector('[data-quick-note]')?.getAttribute('data-quick-note-dragging') === 'true'`,
        { timeout: 2000, message: '进入拖动状态' }
      )
      const dragCursors = await q.json(`(() => ({
        title: getComputedStyle(document.querySelector('[data-quick-note-title]')).cursor,
        head: getComputedStyle(document.querySelector('.quick-note-head')).cursor,
        expand: getComputedStyle(document.querySelector('[data-quick-note-collapse]')).cursor
      }))()`)
      eq(dragCursors.title, 'grabbing', `拖动中标题是 grabbing,实际 ${dragCursors.title}`)
      eq(dragCursors.head, 'grabbing', `拖动中整条是 grabbing,实际 ${dragCursors.head}`)
      eq(dragCursors.expand, 'pointer', `拖动中展开按钮仍是 pointer,实际 ${dragCursors.expand}`)
      await q.mouse('mouseReleased', titleAt.x + 40, titleAt.y, { buttons: 0 })
      let dragTo = dragFrom
      const dragAt = Date.now()
      while (Date.now() - dragAt < 2000) {
        dragTo = await q.eval(`window.screenX`)
        if (Math.abs(dragTo - dragFrom - 40) <= 6) break
        await sleep(30)
      }
      ok(
        Math.abs(dragTo - dragFrom - 40) <= 6,
        `收起条也能拖窗,之前 ${dragFrom} 现在 ${dragTo}`
      )
      const afterDrag = await ctx.quickNoteFrame()
      eq(afterDrag.collapsed, true, '拖动不展开')
      ok(Math.abs(afterDrag.width - folded.width) <= 2, '拖动不改宽度')
      eq(afterDrag.height, folded.height, '拖动不改高度')
      // 真实按下再松开,不位移:短按仍展开,不会被拖窗阈值吃掉
      await q.mouse('mouseMoved', titleAt.x, titleAt.y)
      await q.mouse('mousePressed', titleAt.x, titleAt.y, { buttons: 1 })
      await q.mouse('mouseReleased', titleAt.x, titleAt.y, { buttons: 0 })
      // 展开要过一次 IPC 回主进程,轮询等它落地
      let opened = await ctx.quickNoteFrame()
      const openedAt = Date.now()
      while (opened.collapsed && Date.now() - openedAt < 2000) {
        await sleep(30)
        opened = await ctx.quickNoteFrame()
      }
      await ctx.quickNoteFit(opened.width, opened.height)
      // 窗口尺寸和渲染层状态分两条路过来:先等 data 属性真正切回展开,再量按钮宽度
      await q.waitFor(
        `document.querySelector('[data-quick-note]')?.getAttribute('data-quick-note-collapsed') === 'false'`,
        { timeout: 3000, message: '切回展开' }
      )
      eq(opened.collapsed, false, '再展开')
      eq(opened.resizable, true, '展开后系统级缩放恢复')
      ok(Math.abs(opened.width - before.width) <= 2 && Math.abs(opened.height - before.height) <= 2, '宽高回到收起前')
      // 按钮宽度和编辑器透明度都是过渡出来的:等过渡走完再量
      await settleMorph(q)
      eq(
        await q.eval(`Math.round(document.querySelector('.quick-note-close')?.getBoundingClientRect().width ?? 0)`),
        26,
        '展开后图钉恢复宽度,回到药丸里'
      )
      const reopened = await q.json(`(() => {
        const editor = document.querySelector('.quick-note-editor')
        const expand = document.querySelector('[data-quick-note-collapse]')
        return {
          editorOpacity: editor === null ? 0 : Number.parseFloat(getComputedStyle(editor).opacity),
          editorHeight: editor?.getBoundingClientRect().height ?? 0,
          expandWidth: Math.round(expand?.getBoundingClientRect().width ?? 0)
        }
      })()`)
      ok(reopened.editorOpacity > 0.99, `展开后编辑器淡入,实际 ${reopened.editorOpacity}`)
      ok(reopened.editorHeight > 0, '展开后编辑器重新占位')
      eq(reopened.expandWidth, 26, '展开态收起按钮回到 26px 格位')
      eq(await ctx.quickNoteText(), `${sentence}\n下面还有一行`, '两行正文还在')
      const previous = ctx.quickTargetId
      void q.eval(`window.launcher.quickNote.hide()`, { awaitPromise: true }).catch(() => {})
      await ctx.waitForNode(async () => (await ctx.quickNoteShown()) === false, '这张窗销毁')
      await openStickyWall(ctx)
      await ctx.cdp.waitFor(`document.querySelector('[data-sticky-card] [data-pin-desktop]') !== null`, {
        timeout: 8000,
        message: '卡片可以再钉'
      })
      await ctx.cdp.eval(`document.querySelector('[data-sticky-card] [data-pin-desktop]')?.click()`)
      const again = await ctx.adoptQuickNote(previous, '再钉上来的输入框出现')
      const fresh = await ctx.quickNoteFrame()
      await ctx.quickNoteFit(fresh.width, fresh.height)
      eq(fresh.collapsed, false, '再钉上来是展开的')
      ok(fresh.height > 100, `展开高度不是一条,实际 ${fresh.height}`)
      eq(
        await again.eval(`document.querySelector('.quick-note-editor')?.quickNoteDoc?.() ?? null`),
        `${sentence}\n下面还有一行`,
        '再钉上来正文还在'
      )
    }
  },
  {
    id: 'capture/morph',
    area: 'capture',
    title: '收起 / 展开是一段连续过渡:切换瞬间编辑器、标题和按钮上都有正在跑的过渡,展开 / 收起按钮始终停在最右一格不横跳,落定后两侧终态正确、正文不丢',
    tags: ['capture', 'qn-style'],
    fixture: BASIC,
    async run(ctx) {
      clearStickies(ctx.profileDir)
      await ctx.openQuickNote()
      const q = await ctx.quickNoteWindow()
      await ctx.quickNoteType('动画验收\n正文一行')
      await ctx.waitForNode(
        async () =>
          (await q.eval(
            `document.querySelector('[data-quick-note-pinned]')?.getAttribute('data-quick-note-pinned')`
          )) === 'true',
        '先落盘'
      )
      await hoverHead(q)
      const before = await q.json(`(() => {
        const btn = document.querySelector('[data-quick-note-collapse]')?.getBoundingClientRect()
        const title = document.querySelector('[data-quick-note-title]')
        return {
          // 窗口宽度在两个状态里不同,比的是按钮离窗口右缘的留白,不是页面里的绝对坐标
          collapseInset: btn === undefined ? 0 : Math.round((window.innerWidth - btn.right) * 10) / 10,
          titleSize: Number.parseFloat(getComputedStyle(title).fontSize),
          titleOpacity: Number.parseFloat(getComputedStyle(title).opacity)
        }
      })()`)
      eq(before.titleOpacity, 0, '展开态标题只是淡出的残影')
      ok(Math.abs(before.titleSize - 13) <= 0.6, `展开态标题 13px,实际 ${before.titleSize}`)

      await q.eval(`document.querySelector('[data-quick-note-collapse]')?.click()`)
      const fold = await ctx.quickNoteFrame()
      await ctx.quickNoteFit(fold.width, fold.height)
      const shrink = await sampleMorph(q, 420)
      ok(
        shrink.some((frame) => frame.running > 0),
        `收起瞬间页面上有正在跑的过渡,采样 ${shrink.length} 帧`
      )
      ok(
        shrink.some((frame) => frame.editorOpacity > 0.01 && frame.editorOpacity < 0.99),
        `编辑器是淡出的中间态,采样 ${shrink.map((frame) => frame.editorOpacity.toFixed(2)).join(',')}`
      )
      await settleMorph(q)
      const folded = await q.json(`(() => {
        const btn = document.querySelector('[data-quick-note-collapse]')?.getBoundingClientRect()
        const title = document.querySelector('[data-quick-note-title]')
        const style = getComputedStyle(title)
        const pin = document.querySelector('.quick-note-close')?.getBoundingClientRect()
        return {
          collapseInset: btn === undefined ? 0 : Math.round((window.innerWidth - btn.right) * 10) / 10,
          titleSize: Number.parseFloat(style.fontSize),
          titleWeight: Number.parseFloat(style.fontWeight),
          titleOpacity: Number.parseFloat(style.opacity),
          pinWidth: Math.round(pin?.width ?? 0),
          editorOpacity: Number.parseFloat(getComputedStyle(document.querySelector('.quick-note-editor')).opacity)
        }
      })()`)
      ok(
        Math.abs(folded.collapseInset - before.collapseInset) <= 3,
        `收起 / 展开时按钮都在最右一格,${before.collapseInset} → ${folded.collapseInset}`
      )
      eq(folded.titleOpacity, 1, '收起后标题完全露出')
      ok(Math.abs(folded.titleSize - 12) <= 0.6, `收起态标题 12px,实际 ${folded.titleSize}`)
      ok(folded.titleWeight <= 500, `收起态标题更细,实际 ${folded.titleWeight}`)
      eq(folded.pinWidth, 0, '图钉宽度收掉')
      ok(folded.editorOpacity <= 0.01, `编辑器淡出完成,实际 ${folded.editorOpacity}`)

      await q.eval(`document.querySelector('[data-quick-note-title]')?.click()`)
      const open = await ctx.quickNoteFrame()
      await ctx.quickNoteFit(open.width, open.height)
      const grow = await sampleMorph(q, 420)
      ok(
        grow.some((frame) => frame.running > 0),
        `展开瞬间页面上有正在跑的过渡,采样 ${grow.length} 帧`
      )
      ok(
        grow.some((frame) => frame.editorOpacity > 0.01 && frame.editorOpacity < 0.99),
        `编辑器是淡入的中间态,采样 ${grow.map((frame) => frame.editorOpacity.toFixed(2)).join(',')}`
      )
      await settleMorph(q)
      const reopened = await q.json(`(() => {
        const btn = document.querySelector('[data-quick-note-collapse]')?.getBoundingClientRect()
        return {
          collapseInset: btn === undefined ? 0 : Math.round((window.innerWidth - btn.right) * 10) / 10,
          editorOpacity: Number.parseFloat(getComputedStyle(document.querySelector('.quick-note-editor')).opacity)
        }
      })()`)
      ok(reopened.editorOpacity > 0.99, `展开后编辑器完全露出,实际 ${reopened.editorOpacity}`)
      ok(
        Math.abs(reopened.collapseInset - before.collapseInset) <= 3,
        `展开后按钮仍停在最右一格,${reopened.collapseInset} / ${before.collapseInset}`
      )
      eq(await ctx.quickNoteText(), '动画验收\n正文一行', '正文还在')
    }
  },
  {
    id: 'capture/collapse-dim',
    area: 'capture',
    title: '收起条静置按设置透明度 ×0.4 变淡,悬停恢复设置值,展开不受悬停影响',
    tags: ['capture', 'qn-style'],
    fixture: BASIC,
    async run(ctx) {
      clearStickies(ctx.profileDir)
      const setOpacity = (value) =>
        ctx.cdp.eval(`window.launcher.setSettings({ quickNoteOpacity: ${value} })`, { awaitPromise: true })
      try {
        await setOpacity(0.8)
        await ctx.openQuickNote()
        const q = await ctx.quickNoteWindow()
        await ctx.quickNoteType('半透明\n正文')
        await ctx.waitForNode(async () => {
          const shown = await q.eval(
            `document.querySelector('[data-quick-note]')?.getAttribute('data-quick-note-opacity')`
          )
          return shown === '0.8'
        }, '设置里的 0.8 落到这张窗')
        const before = await ctx.quickNoteFrame()
        await hoverHead(q)
        await q.eval(`document.querySelector('[data-quick-note-collapse]')?.click()`)
        const folded = await ctx.quickNoteFrame()
        await ctx.quickNoteFit(folded.width, folded.height)
        // 视口变矮会触发一次 resize,渲染层按最后指针重算悬停。等它落地再发离开,
        // 否则 resize 可能晚于 mouseleave 把状态又拉回「悬停」
        await q.eval(`new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))`, {
          awaitPromise: true
        })
        await settleMorph(q)
        eq(folded.collapsed, true, '先收起')
        eq(folded.opacity, 0.8, `指针还在条上时不压暗,实际 ${folded.opacity}`)
        eq(
          await q.eval(`document.querySelector('[data-quick-note]')?.getAttribute('data-quick-note-hover')`),
          'true',
          '渲染层记成悬停'
        )

        // 指针离开。条只有 26px 高,CDP 没法可靠地跨出原生窗边界,
        // 这里直接发真实的 mouseleave 事件,后面照样走 渲染层 → IPC → 主进程 的整条链路
        await q.eval(`document.documentElement.dispatchEvent(new MouseEvent('mouseleave'))`)
        await ctx.waitForNode(async () => (await ctx.quickNoteFrame()).opacity === 0.32, '静置变淡到 0.8×0.4')
        eq(
          await q.eval(`document.querySelector('[data-quick-note]')?.getAttribute('data-quick-note-hover')`),
          'false',
          '渲染层记成未悬停'
        )
        eq(
          await q.eval(`document.querySelector('[data-quick-note]')?.getAttribute('data-quick-note-opacity')`),
          '0.8',
          '设置值本身不被静置半透明改写'
        )

        await q.mouse('mouseMoved', 20, 12)
        await ctx.waitForNode(async () => (await ctx.quickNoteFrame()).opacity === 0.8, '悬停回到设置值')
        eq(
          await q.eval(`document.querySelector('[data-quick-note]')?.getAttribute('data-quick-note-hover')`),
          'true',
          '悬停后渲染层记成悬停'
        )

        await q.eval(`document.documentElement.dispatchEvent(new MouseEvent('mouseleave'))`)
        await ctx.waitForNode(async () => (await ctx.quickNoteFrame()).opacity === 0.32, '再离开又变淡')

        await q.mouse('mouseMoved', 20, 12)
        await q.eval(`document.querySelector('[data-quick-note-collapse]')?.click()`)
        let opened = await ctx.quickNoteFrame()
        const openedAt = Date.now()
        while (opened.collapsed && Date.now() - openedAt < 2000) {
          await sleep(30)
          opened = await ctx.quickNoteFrame()
        }
        await ctx.quickNoteFit(opened.width, opened.height)
        eq(opened.collapsed, false, '再展开')
        eq(opened.opacity, 0.8, `展开不受悬停影响,实际 ${opened.opacity}`)
        ok(
          Math.abs(opened.width - before.width) <= 2 && Math.abs(opened.height - before.height) <= 2,
          '宽高回到收起前'
        )
      } finally {
        await setOpacity(1).catch(() => {})
        await ctx.cdp.eval(`window.launcher.quickNote.hide(true)`, { awaitPromise: true }).catch(() => {})
      }
    }
  },
  {
    id: 'capture/unpin',
    area: 'capture',
    title: '图钉代替关闭且是实心:点它收起窗口但不删文件,再从卡片钉回仍是展开的原文',
    tags: ['capture', 'qn-style'],
    fixture: BASIC,
    async run(ctx) {
      clearStickies(ctx.profileDir)
      await ctx.openQuickNote()
      const q = await ctx.quickNoteWindow()
      // 图钉换成自绘斜钉,但仍和药丸里的外观 / 收起按钮共用同一个 14px 槽;
      // 描边保持图标自带的 1.75。
      const pin = await q.json(`(() => {
        const el = document.querySelector('.quick-note-close')
        const svg = el?.querySelector('svg')
        const path = svg?.querySelector('path')
        const needle = svg?.querySelectorAll('path')[1]
        return {
          label: el?.getAttribute('aria-label') ?? '',
          text: el?.textContent?.trim() ?? '',
          svg: svg !== null,
          svgW: Math.round(svg?.getBoundingClientRect().width ?? 0),
          svgH: Math.round(svg?.getBoundingClientRect().height ?? 0),
          stroke: path === null || path === undefined ? 0 : Number.parseFloat(getComputedStyle(path).strokeWidth),
          bodyFill: path?.getAttribute('fill') ?? '',
          needleFill: needle?.getAttribute('fill') ?? ''
        }
      })()`)
      eq(pin.label, '取消钉住', '可访问名')
      eq(pin.text, '', '按钮里没有 ×')
      ok(pin.svg === true, '里面是图钉')
      ok(pin.svgW === 14 && pin.svgH === 14, `图钉和旁边按钮同为 14px 槽(实际 ${pin.svgW}×${pin.svgH})`)
      eq(pin.stroke, 1.75, '描边保持 1.75')
      eq(pin.bodyFill, 'currentColor', '小窗上的图钉是实心')
      eq(pin.needleFill, 'none', '小窗图钉的针仍是描边')
      await ctx.quickNoteType('再钉一次\n第二行还在')
      await ctx.waitForNode(
        async () =>
          (await q.eval(
            `document.querySelector('[data-quick-note-pinned]')?.getAttribute('data-quick-note-pinned')`
          )) === 'true',
        '先落盘'
      )
      const previous = ctx.quickTargetId
      await hoverHead(q)
      // 点的是已钉住的窗:主进程一收到就销毁这张,CDP 的求值回复可能来不及送到,
      // 连接先断。动作本身由下面的 isOpen() 轮询验收
      await q.eval(`document.querySelector('.quick-note-close')?.click()`).catch(() => {})
      await ctx.waitForNode(async () => (await ctx.quickNoteShown()) === false, '窗口不在桌面上')
      const file = stickyFiles(ctx.profileDir)[0]
      const raw = readFileSync(join(ctx.profileDir, 'notes', STICKY_DIR, file), 'utf8')
      includes(raw, '再钉一次', '文件第一行还在')
      includes(raw, '第二行还在', '文件第二行还在')
      await openStickyWall(ctx)
      await ctx.cdp.waitFor(
        `[...document.querySelectorAll('[data-sticky-card] .sticky-wall-card-title')].some((el) => el.textContent === '再钉一次')`,
        { timeout: 8000, message: '卡片墙出现这篇' }
      )
      await ctx.cdp.eval(`document.querySelector('[data-sticky-card] [data-pin-desktop]')?.click()`)
      const again = await ctx.adoptQuickNote(previous, '钉回的输入框出现')
      const frame = await ctx.quickNoteFrame()
      eq(frame.collapsed, false, '钉回来是展开的')
      eq(
        await again.eval(`document.querySelector('.quick-note-editor')?.quickNoteDoc?.() ?? null`),
        '再钉一次\n第二行还在',
        '还是这两行'
      )
      void again.eval(`window.launcher.quickNote.hide()`, { awaitPromise: true }).catch(() => {})
      await ctx.waitForNode(async () => (await ctx.quickNoteShown()) === false, '先收起已钉住的')
      const pinnedId = ctx.quickTargetId
      await ctx.openQuickNote()
      const empty = await ctx.adoptQuickNote(pinnedId, '空窗出现')
      eq(await ctx.quickNoteText(), '', '新开的是空窗')
      eq(await empty.eval(`document.querySelector('[data-quick-note-error]') === null`), true, '空窗点掉之前没有错误')
      await empty.eval(`document.querySelector('.quick-note-close')?.click()`)
      await ctx.waitForNode(async () => (await ctx.quickNoteShown()) === false, '空窗藏起来')
      eq(stickyFiles(ctx.profileDir).length, 1, '空窗不产生文件')
    }
  },
  {
    id: 'capture/save-silent',
    area: 'capture',
    title: '自动保存不再出现「保存中」或「已保存」,只有失败才占底栏',
    tags: ['capture', 'qn-style'],
    fixture: BASIC,
    async run(ctx) {
      clearStickies(ctx.profileDir)
      await ctx.openQuickNote()
      const q = await ctx.quickNoteWindow()
      await ctx.quickNoteType('安静保存\n没有提示')
      let sawHint = false
      await ctx.waitForNode(async () => {
        const hint = await q.eval(
          `document.querySelector('.quick-note-hint') !== null || (document.body?.innerText ?? '').includes('保存中') || (document.body?.innerText ?? '').includes('已保存')`
        )
        if (hint === true) sawHint = true
        return (
          (await q.eval(
            `document.querySelector('[data-quick-note-pinned]')?.getAttribute('data-quick-note-pinned')`
          )) === 'true'
        )
      }, '轮询到落盘')
      eq(sawHint, false, '落盘过程中没有保存提示')
      await sleep(800)
      eq(
        await q.eval(
          `document.querySelector('.quick-note-hint') !== null || (document.body?.innerText ?? '').includes('已保存')`
        ),
        false,
        '过了原来的闪烁时间仍没有「已保存」'
      )
      const file = stickyFiles(ctx.profileDir)[0]
      ok(file !== undefined, '文件已经写上')
      includes(readFileSync(join(ctx.profileDir, 'notes', STICKY_DIR, file), 'utf8'), '没有提示', '正文在文件里')
    }
  },
  {
    id: 'capture/code-click',
    area: 'capture',
    // 复制成功只把勾换成紫色,底色仍是灰,不写字。
    title: '代码块预览上点内边距、高亮词和语言标签都回到源码,点复制只复制并把图标换成紫色的勾',
    tags: ['capture', 'qn-style'],
    fixture: BASIC,
    async run(ctx) {
      clearStickies(ctx.profileDir)
      await ctx.openQuickNote()
      const q = await ctx.quickNoteWindow()
      await ctx.quickNoteType('```js\nconst word = 1\n```\n块外')
      await q.key('ArrowDown', 'ArrowDown', 40)
      const source = '```js\nconst word = 1\n```\n块外'
      const spots = [
        ['内边距', `(() => {
          const block = document.querySelector('.qn-code-block')
          if (block === null) return null
          const r = block.getBoundingClientRect()
          return { x: r.left + 16, y: r.bottom - 3 }
        })()`],
        ['高亮词', `(() => {
          const word = document.querySelector('.qn-code-block .tk-keyword')
          if (word === null) return null
          const r = word.getBoundingClientRect()
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
        })()`],
        ['语言标签', `(() => {
          const lang = document.querySelector('.qn-code-lang')
          if (lang === null) return null
          const r = lang.getBoundingClientRect()
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
        })()`]
      ]
      for (const [name, point] of spots) {
        await ctx.waitForNode(
          async () => (await q.eval(`document.querySelector('.qn-code-block') !== null`)) === true,
          `${name} 之前预览出现`
        )
        const at = await q.json(point)
        ok(at !== null, `${name} 有可点的位置`)
        await q.click(at.x, at.y)
        await ctx.waitForNode(async () => {
          const gone = (await q.eval(`document.querySelector('.qn-code-block') === null`)) === true
          const doc = await ctx.quickNoteText()
          return gone && doc === source
        }, `点${name}后预览让开,围栏源码还在`)
        await q.key('ArrowDown', 'ArrowDown', 40)
        await q.key('ArrowDown', 'ArrowDown', 40)
        await q.key('ArrowDown', 'ArrowDown', 40)
      }
      await ctx.waitForNode(
        async () => (await q.eval(`document.querySelector('.qn-code-block') !== null`)) === true,
        '复制前预览回来'
      )
      const copyAt = await q.json(`(() => {
        const btn = document.querySelector('.qn-code-copy')
        if (btn === null) return null
        const r = btn.getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
      })()`)
      ok(copyAt !== null, '复制按钮有位置')
      await q.click(copyAt.x, copyAt.y)
      await ctx.waitForNode(
        async () =>
          (await q.eval(`(() => {
            const btn = document.querySelector('.qn-code-copy')
            const path = btn?.querySelector('path')?.getAttribute('d') ?? ''
            if (btn === null || btn.classList.contains('done') !== true) return false
            const probe = document.createElement('i')
            probe.style.color = 'var(--accent2)'
            probe.style.background = 'var(--code-bar)'
            btn.parentElement?.appendChild(probe)
            const want = getComputedStyle(probe)
            const style = getComputedStyle(btn)
            const purple = style.color === want.color && style.backgroundColor === want.backgroundColor && style.boxShadow === 'none'
            probe.remove()
            return path.startsWith('M5 13') && !(btn.textContent ?? '').includes('已复制') && purple
          })()`)) === true,
        '复制按钮换成紫色的勾,底色仍是灰'
      )
      eq(await q.eval(`document.querySelector('.qn-code-block') !== null`), true, '预览还在')
      eq(await ctx.quickNoteText(), source, '正文仍是源码')
    }
  },
  {
    id: 'capture/tab-list',
    area: 'capture',
    title: '便签里 Tab 缩进列表并换上一级标记,Shift-Tab 退回;刚把 Tab 交给浏览器之后仍然缩进',
    tags: ['capture', 'qn-style'],
    fixture: BASIC,
    async run(ctx) {
      clearStickies(ctx.profileDir)
      await ctx.openQuickNote()
      const q = await ctx.quickNoteWindow()
      await ctx.quickNoteType('- 外层\n  - 内层')
      // 光标留在行尾。先按 Home 会把它放到列 0,缩进后就不能说明它还跟着文字
      await qnTab(q, 0)
      eq(await ctx.quickNoteText(), '- 外层\n    * 内层', '子项多缩一级并换成 *')
      const caret = await qnCaret(q)
      ok(caret !== null && caret.line.endsWith('内层'), '光标留在这一行')
      ok(caret.column > 4, `光标不在行首,列 ${caret?.column}`)
      eq(caret.char, '层', '光标停在文字上')
      eq(
        await q.eval(`document.activeElement?.closest('[data-quick-note-input], .cm-content') !== null`),
        true,
        '焦点仍在便签编辑器'
      )
      await qnTab(q, 8)
      eq(await ctx.quickNoteText(), '- 外层\n  * 内层', 'Shift-Tab 退回一级,标记仍是 *')
      // macOS 上 defaultKeymap 用 Shift-Alt-m 把 Tab 交给浏览器。不能用 Escape:
      // 便签窗口把 Escape 当成取消钉住,会把这张窗收掉。
      await q.eval(`document.querySelector('[data-quick-note-input]')?.focus()`)
      await q.key('m', 'KeyM', 77, 9)
      eq(await ctx.quickNoteText(), '- 外层\n  * 内层', '交给浏览器的快捷键不改正文')
      eq(
        await q.eval(`(() => {
          const cm = document.querySelector('.quick-note-editor .cm-content')?.cmTile?.root?.view
          return cm?.inputState?.tabFocusMode ?? null
        })()`),
        0,
        'Shift-Alt-m 把 Tab 交给浏览器'
      )
      await qnTab(q, 0)
      eq(await ctx.quickNoteText(), '- 外层\n    * 内层', '交给浏览器之后 Tab 仍缩进')
      eq(
        await q.eval(`document.activeElement?.closest('[data-quick-note-input], .cm-content') !== null`),
        true,
        '焦点没有离开编辑器'
      )
      await ctx.quickNoteType('\n```\n- 不是列表\n```')
      await ctx.waitForNode(
        async () => (await q.eval(`document.querySelector('.qn-code-block') !== null`)) === true,
        '代码块预览出现'
      )
      // 预览整段替换之后 ArrowUp 跨不过去。点块里的字回到源码,再 Tab
      const word = await q.json(`(() => {
        const block = document.querySelector('.qn-code-block')
        if (block === null) return null
        const r = block.getBoundingClientRect()
        return { x: r.left + 24, y: r.top + r.height / 2 }
      })()`)
      ok(word !== null, '代码块有可点的位置')
      await q.click(word.x, word.y)
      await ctx.waitForNode(async () => {
        const caret = await qnCaret(q)
        return caret?.line === '- 不是列表'
      }, '点进代码行')
      await qnTab(q, 0)
      includes(await ctx.quickNoteText(), '  - 不是列表', '代码块里只加空格')
      ok(!(await ctx.quickNoteText()).includes('+ 不是列表'), '代码块不换标记')
    }
  },
  {
    id: 'capture/tab-paragraph',
    area: 'capture',
    title: '便签普通段落 Tab 在光标处加两格,Shift-Tab 删掉;有选区时整行缩进,焦点不跳到按钮',
    tags: ['capture', 'qn-style'],
    fixture: BASIC,
    async run(ctx) {
      clearStickies(ctx.profileDir)
      await ctx.openQuickNote()
      const q = await ctx.quickNoteWindow()
      await ctx.quickNoteType('你好世界')
      await q.key('ArrowLeft', 'ArrowLeft', 37)
      await q.key('ArrowLeft', 'ArrowLeft', 37)
      await qnTab(q, 0)
      eq(await ctx.quickNoteText(), '你好  世界', '光标处多两格')
      eq(
        await q.eval(`document.activeElement?.closest('.quick-note-close, .quick-note-appearance') !== null`),
        false,
        '焦点不在图钉或外观上'
      )
      await qnTab(q, 8)
      eq(await ctx.quickNoteText(), '你好世界', '两格被删掉')
      await q.key('Home', 'Home', 36)
      await q.key('End', 'End', 35, 8)
      await qnTab(q, 0)
      eq(await ctx.quickNoteText(), '  你好世界', '选区时整行缩进')
    }
  },
  {
    id: 'capture/resize',
    area: 'capture',
    title: '边和角显示双向箭头,拖右边和右下角改内容尺寸,小于最小尺寸时停住;收起后没有热区、系统缩放也关掉,固定成 300×26',
    tags: ['capture', 'qn-style'],
    fixture: BASIC,
    async run(ctx) {
      clearStickies(ctx.profileDir)
      await ctx.openQuickNote()
      const q = await ctx.quickNoteWindow()
      await ctx.quickNoteType('拖边\n正文还在')
      const cursors = await q.json(`(() => {
        const read = (edge) => {
          const el = document.querySelector('[data-edge="' + edge + '"]')
          if (el === null) return null
          return getComputedStyle(el).cursor
        }
        return {
          left: read('left'), right: read('right'), top: read('top'), bottom: read('bottom'),
          tl: read('top-left'), tr: read('top-right'), bl: read('bottom-left'), br: read('bottom-right')
        }
      })()`)
      eq(cursors.left, 'ew-resize', '左边')
      eq(cursors.right, 'ew-resize', '右边')
      eq(cursors.top, 'ns-resize', '上边')
      eq(cursors.bottom, 'ns-resize', '下边')
      eq(cursors.tl, 'nwse-resize', '左上')
      eq(cursors.br, 'nwse-resize', '右下')
      eq(cursors.tr, 'nesw-resize', '右上')
      eq(cursors.bl, 'nesw-resize', '左下')
      await hoverHead(q)
      const covered = await q.json(`(() => {
        const pin = document.querySelector('.quick-note-close')?.getBoundingClientRect()
        const look = document.querySelector('.quick-note-appearance')?.getBoundingClientRect()
        const hit = (box) => {
          if (box === undefined || box.width === 0) return true
          const top = document.elementFromPoint(box.right - 2, box.top + box.height / 2)
          return top?.closest('.quick-note-edge') !== null
        }
        return { pin: hit(pin), look: hit(look) }
      })()`)
      eq(covered.pin, false, '热区不盖住图钉')
      eq(covered.look, false, '热区不盖住外观')
      const start = await ctx.quickNoteFrame()
      await dragEdge(q, 'right', 40, 0)
      const wider = await ctx.quickNoteFrame()
      await ctx.quickNoteFit(wider.width, wider.height)
      ok(wider.width >= start.width + 30, `右边拖宽, ${start.width} → ${wider.width}`)
      ok(Math.abs(wider.height - start.height) <= 2, '高度不变')
      const rootW = await q.eval(`document.querySelector('[data-quick-note]')?.getBoundingClientRect().width ?? 0`)
      ok(Math.abs(rootW - wider.width) <= 4, `根节点宽度跟着变, ${rootW} / ${wider.width}`)
      includes(await ctx.quickNoteText(), '正文还在', '正文还在')
      await dragEdge(q, 'bottom-right', 30, 24)
      const corner = await ctx.quickNoteFrame()
      await ctx.quickNoteFit(corner.width, corner.height)
      ok(corner.width >= wider.width + 20, '右下角加宽')
      ok(corner.height >= wider.height + 16, '右下角加高')
      await dragEdge(q, 'bottom-right', -400, -400)
      const clamped = await ctx.quickNoteFrame()
      await ctx.quickNoteFit(clamped.width, clamped.height)
      ok(Math.abs(clamped.width - 380) <= 2, `宽度停在 380,实际 ${clamped.width}`)
      ok(Math.abs(clamped.height - 148) <= 2, `高度停在 148,实际 ${clamped.height}`)
      await hoverHead(q)
      await q.eval(`document.querySelector('[data-quick-note-collapse]')?.click()`)
      const folded = await ctx.quickNoteFrame()
      await ctx.quickNoteFit(folded.width, folded.height)
      await q.waitFor(
        `document.querySelector('[data-quick-note]')?.getAttribute('data-quick-note-collapsed') === 'true'`,
        { timeout: 3000, message: '切到收起' }
      )
      await settleMorph(q)
      const edges = await q.json(`(() => {
        const names = ['left','right','top','bottom','top-left','top-right','bottom-left','bottom-right']
        const out = {}
        for (const name of names) {
          const el = document.querySelector('[data-edge="' + name + '"]')
          out[name] = el !== null && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 0
        }
        return out
      })()`)
      eq(edges.left, false, '收起后左边不在')
      eq(edges.right, false, '收起后右边不在')
      eq(edges.top, false, '上边不在')
      eq(edges.bottom, false, '下边不在')
      eq(edges['top-left'], false, '左上不在')
      eq(edges['bottom-right'], false, '右下不在')
      const stuck = await ctx.quickNoteFrame()
      await ctx.quickNoteFit(stuck.width, stuck.height)
      ok(Math.abs(stuck.height - 26) <= 2, `收起后高度固定 26,实际 ${stuck.height}`)
      eq(stuck.collapsed, true, '仍是收起的')
      eq(stuck.resizable, false, '收起后不能拖边改尺寸')
      ok(Math.abs(stuck.width - 300) <= 2, `收起后宽度固定 300,实际 ${stuck.width}`)
    }
  },
  {
    id: 'capture/live-task-toggle',
    area: 'capture',
    title: '便签实时排版里的任务项可点:勾上 / 取消直接改源码,窗口不收起',
    tags: ['capture', 'live'],
    fixture: BASIC,
    async run(ctx) {
      clearStickies(ctx.profileDir)
      await ctx.openQuickNote()
      const q = await ctx.quickNoteWindow()
      await ctx.quickNoteType('- [ ] 买奶\n第二行')
      await q.waitFor(`document.querySelector('.qn-task-box') !== null`, {
        timeout: 5000,
        message: '任务行渲染成复选框'
      })

      await q.eval(`document.querySelector('.qn-task-box')?.click()`)
      await q.waitFor(
        `document.querySelector('.quick-note-editor')?.quickNoteDoc?.().includes('- [x] 买奶') === true`,
        { timeout: 5000, message: '勾上后源码改成 [x]' }
      )
      eq(
        await q.eval(`document.querySelector('.qn-task-box')?.checked`),
        true,
        '复选框显示为勾上'
      )

      await q.eval(`document.querySelector('.qn-task-box')?.click()`)
      await q.waitFor(
        `document.querySelector('.quick-note-editor')?.quickNoteDoc?.().includes('- [ ] 买奶') === true`,
        { timeout: 5000, message: '再点一次源码回到 [ ]' }
      )
      eq(await ctx.quickNoteShown(), true, '切换任务不会收起便签')
    }
  }
]

/** 等窗口透明度离开上一个值。预览走 send,不能假定发出就已处理 */
async function waitOpacityChange(ctx, previous) {
  const until = Date.now() + 2000
  let value = previous
  while (Date.now() < until) {
    value = (await ctx.quickNoteFrame()).opacity
    if (Math.abs(value - previous) > 0.001) return value
    await sleep(20)
  }
  return value
}

/** 等收起 / 展开落定:窗口形变在主进程逐帧走,CSS 侧是同一时长的过渡。
    页面里还挂着 running 的 transition 就继续等;看不到动画时退化成等一个时长 */
async function settleMorph(q) {
  const until = Date.now() + 3000
  while (Date.now() < until) {
    const running = await q.eval(
      `document.querySelector('[data-quick-note]')?.getAnimations({ subtree: true }).some((a) => a.playState === 'running') === true`
    )
    if (running === false) return
    await sleep(30)
  }
  await sleep(260)
}

/** 页面内按帧采样一次收起 / 展开。往返 Node 会漏帧,中间态在页面里收齐再一次返回 */
async function sampleMorph(q, ms) {
  return q.eval(
    `new Promise((resolve) => {
      const root = document.querySelector('[data-quick-note]')
      const editor = document.querySelector('.quick-note-editor')
      const out = []
      const started = performance.now()
      const step = () => {
        out.push({
          t: Math.round(performance.now() - started),
          running: root === null ? 0 : root.getAnimations({ subtree: true }).filter((a) => a.playState === 'running').length,
          collapsed: root?.getAttribute('data-quick-note-collapsed') ?? '',
          editorOpacity: editor === null ? 0 : Number.parseFloat(getComputedStyle(editor).opacity)
        })
        if (performance.now() - started < ${ms}) requestAnimationFrame(step)
        else resolve(out)
      }
      requestAnimationFrame(step)
    })`,
    { awaitPromise: true }
  )
}

/** 展开时的条、按钮和编辑器尺寸。按钮一直挂着,靠 actions 的 opacity 判断是否可用 */
async function qnBox(q) {
  return q.json(`(() => {
    const head = document.querySelector('.quick-note-head')?.getBoundingClientRect()
    const headStyle = document.querySelector('.quick-note-head') === null
      ? null
      : getComputedStyle(document.querySelector('.quick-note-head'))
    const editor = document.querySelector('.quick-note-editor')?.getBoundingClientRect()
    const root = document.querySelector('[data-quick-note]')?.getBoundingClientRect()
    const actionsEl = document.querySelector('.quick-note-actions')
    const actionsStyle = actionsEl === null ? null : getComputedStyle(actionsEl)
    const actionsRect = actionsEl?.getBoundingClientRect()
    const appearanceRect = document.querySelector('[data-quick-note-appearance]')?.getBoundingClientRect()
    const dotsEl = document.querySelector('.quick-note-drag-dots')
    const dotsRect = dotsEl?.getBoundingClientRect()
    const dotsOpacity = Number.parseFloat(actionsStyle?.opacity ?? '0') || 0
    const dots = dotsEl === null || dotsRect === undefined
      ? { present: false, opacity: 0, visible: false, circles: 0, leftOfButton: false, leading: 0, width: 0, height: 0 }
      : {
          present: true,
          opacity: dotsOpacity,
          visible: dotsOpacity > 0.5,
          circles: dotsEl.querySelectorAll('circle').length,
          leftOfButton: appearanceRect === undefined ? false : dotsRect.right <= appearanceRect.left + 1,
          leading: actionsRect === undefined ? 0 : dotsRect.left - actionsRect.left,
          width: dotsRect.width,
          height: dotsRect.height
        }
    const box = (sel) => {
      const el = document.querySelector(sel)
      if (el === null) return { width: 0, opacity: 0, visible: false, rightInset: 0 }
      const r = el.getBoundingClientRect()
      const own = getComputedStyle(el)
      const actions = el.closest('.quick-note-actions')
      const actionsStyle = actions === null ? null : getComputedStyle(actions)
      const opacity = Number.parseFloat(actionsStyle?.opacity ?? own.opacity ?? '1')
      const hidden =
        own.display === 'none' ||
        own.visibility === 'hidden' ||
        actionsStyle?.display === 'none' ||
        actionsStyle?.visibility === 'hidden'
      const pointer = actionsStyle?.pointerEvents ?? own.pointerEvents
      return {
        width: hidden ? 0 : r.width,
        opacity: Number.isFinite(opacity) ? opacity : 1,
        visible: hidden !== true && pointer !== 'none' && (Number.isFinite(opacity) ? opacity : 1) > 0.5,
        rightInset: root === undefined ? 0 : root.right - r.right
      }
    }
    const titleEl = document.querySelector('[data-quick-note-title]')
    const titleStyle = titleEl === null ? null : getComputedStyle(titleEl)
    return {
      head: head?.height ?? 0,
      headBackground: headStyle?.backgroundColor ?? '',
      headPointer: headStyle?.pointerEvents ?? '',
      actionsBackground: actionsStyle?.backgroundColor ?? '',
      actionsShadow: actionsStyle?.boxShadow ?? '',
      dots,
      editor: editor?.height ?? 0,
      // 标题按钮始终挂着,展开态只是淡出的残影:读文字之外还要读它是否还能点
      title: {
        text: titleEl?.textContent ?? null,
        opacity: titleStyle === null ? 0 : Number.parseFloat(titleStyle.opacity),
        pointer: titleStyle?.pointerEvents ?? '',
        aria: titleEl?.getAttribute('aria-hidden') ?? ''
      },
      appearance: box('[data-quick-note-appearance]'),
      pin: box('.quick-note-close')
    }
  })()`)
}

/** 颜色的 alpha。Chromium 的 color-mix 可能算成 color(srgb ... / a) 或 oklab(...),不能只认 rgba */
function alphaOf(color) {
  const value = color.trim()
  if (value === '' || value === 'transparent') return 0
  const rgb = /^rgba?\(([^)]+)\)$/.exec(value)
  if (rgb !== null) {
    const parts = rgb[1].split(',')
    return parts.length === 4 ? Number(parts[3]) : 1
  }
  // color(srgb r g b / a)、oklab(... / a):没写 alpha 就是 1
  const slash = /\/([^/)]+)\)$/.exec(value)
  if (slash !== null) {
    const alpha = Number(slash[1].trim())
    return Number.isFinite(alpha) ? alpha : 1
  }
  return 1
}

/** 完全透明。过渡收尾会停在 0.006 这种近似 0,一并算透明 */
function isClear(color) {
  return alphaOf(color) <= 0.01
}

/** 等药丸底色淡回透明。中途读 computedStyle 会拿到半截 alpha */
async function waitActionsClear(q) {
  const until = Date.now() + 2000
  let value = ''
  while (Date.now() < until) {
    value = await q.eval(`getComputedStyle(document.querySelector('.quick-note-actions')).backgroundColor`)
    if (isClear(value)) return value
    await sleep(30)
  }
  throw new Error(`药丸底色没收回去(停在 ${value})`)
}

/** 指针放到顶部 8px 的悬停感应条上(同时也是拖窗条)。CDP 不发 mouseenter。 */
async function hoverHead(q) {
  const at = await q.json(`(() => {
    const el = document.querySelector('.quick-note-sensor')
    if (el === null) return null
    const r = el.getBoundingClientRect()
    const x = r.left + Math.min(r.width - 24, Math.max(24, r.width / 2))
    return { x, y: r.top + r.height / 2 }
  })()`)
  if (at === null) throw new Error('没有顶部感应条')
  await q.mouse('mouseMoved', at.x, at.y)
  await q.waitFor(
    `document.querySelector('[data-quick-note]')?.getAttribute('data-quick-note-chrome') === 'open'`,
    { timeout: 3000, message: '标题栏悬停打开' }
  )
}

/** 沿已经打开的感应条再移一截,仍应保持打开。 */
async function moveOnHead(q, fromLeft) {
  const at = await q.json(`(() => {
    const el = document.querySelector('.quick-note-sensor')
    if (el === null) return null
    const r = el.getBoundingClientRect()
    const x = Math.min(r.right - 24, Math.max(r.left + 16, r.left + ${fromLeft}))
    return { x, y: r.top + r.height / 2 }
  })()`)
  if (at === null) throw new Error('没有顶部感应条')
  await q.mouse('mouseMoved', at.x, at.y)
  await q.waitFor(
    `document.querySelector('[data-quick-note]')?.getAttribute('data-quick-note-chrome') === 'open'`,
    { timeout: 3000, message: '沿标题条移动仍打开' }
  )
}

/** 从顶部感应条按住平移。它只有 8px 高,且不经过图钉和边角热区。 */
async function dragBlank(q, dx) {
  const at = await q.json(`(() => {
    const el = document.querySelector('[data-quick-note-drag]')
    if (el === null) return null
    const r = el.getBoundingClientRect()
    return { x: r.left + Math.min(36, Math.max(8, r.width / 2)), y: r.top + r.height / 2 }
  })()`)
  if (at === null) throw new Error('没有拖拽空白')
  await q.mouse('mousePressed', at.x, at.y, { buttons: 1 })
  await q.mouse('mouseMoved', at.x + dx, at.y, { buttons: 1 })
  await q.mouse('mouseReleased', at.x + dx, at.y, { buttons: 0 })
}

async function qnTab(q, modifiers) {
  await q.eval(`document.querySelector('[data-quick-note-input]')?.focus()`)
  await q.key('Tab', 'Tab', 9, modifiers)
}

async function qnCaret(q) {
  return q.json(`(() => {
    const cm = document.querySelector('.quick-note-editor .cm-content')?.cmTile?.root?.view
    if (cm === undefined || cm === null) return null
    const head = cm.state.selection.main.head
    const line = cm.state.doc.lineAt(head)
    const column = head - line.from
    return {
      column,
      char: line.text.slice(Math.max(0, column - 1), column),
      line: line.text
    }
  })()`)
}

/** 从热区中心按住,再移一段。位移走页面 mousemove,不靠系统拖边 */
async function dragEdge(q, edge, dx, dy) {
  const at = await q.json(`(() => {
    const el = document.querySelector('[data-edge="' + ${JSON.stringify(edge)} + '"]')
    if (el === null) return null
    const r = el.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + Math.min(r.height / 2, 4) }
  })()`)
  if (at === null) throw new Error(`没有热区 ${edge}`)
  await q.mouse('mouseMoved', at.x, at.y)
  await q.mouse('mousePressed', at.x, at.y, { buttons: 1 })
  await q.mouse('mouseMoved', at.x + dx, at.y + dy, { buttons: 1 })
  await q.mouse('mouseReleased', at.x + dx, at.y + dy, { buttons: 0 })
  await sleep(80)
}

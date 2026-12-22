// 交互式甘特:预览默认仍是静态 SVG,点「编辑排期」进入可拖拽视图。
//
// 数据真相始终是 ```mermaid gantt 围栏:拖动只在松手时回写**被改任务的那一行**,
// 其余字节不动;一次 ⌘Z 整体退回;拖动中按 Esc 取消,不落盘。
//
// 拖动走真实鼠标事件。为了不依赖预览栏宽度,先切到「月」视图并把横向滚动归零:
// 8 天的条只有 36px,指针落在时间轴左缘的自动滚动死区里,而 scrollLeft 已是 0,
// 左向自动滚动不会改变落点,位移因此严格等于指针位移 / 4.5px 每天。

import { eq, includes, ok } from '../lib/assert.mjs'
import { sleep } from '../lib/cdp.mjs'

const CMD = 4
const PX_PER_DAY_MONTH = 4.5

/**
 * d1 故意做 8 天:月视图下 36px,中心点离两侧 7px 手柄都远;
 * d2 用 after d1,dev1 固定日期,用来确认非目标任务行一字不动。
 */
const GANTT = [
  '# 甘特排期',
  '',
  '计划写在下面的围栏里。',
  '',
  '```mermaid',
  'gantt',
  '  title 迭代排期',
  '  dateFormat YYYY-MM-DD',
  '  axisFormat %m/%d',
  '  section 设计',
  '  需求梳理 :d1, 2026-01-05, 2026-01-13',
  '  原型 :d2, after d1, 3d',
  '  section 开发',
  '  接口 :dev1, 2026-01-12, 2026-01-16',
  '```',
  '',
  '结束段落。'
].join('\n')

const BODY = `${GANTT}\n`
const ORIGINAL_LINE = '  需求梳理 :d1, 2026-01-05, 2026-01-13'
const MOVED_LINE = '  需求梳理 :d1, 2026-01-07, 2026-01-15'
const MOVED_BODY = `${GANTT.replace(ORIGINAL_LINE, MOVED_LINE)}\n`

/**
 * 只读排版在分栏右栏。半栏里甘特只剩任务名单,任务条点不中。
 * 对拍拖动前把左栏藏起来,让预览占满,和从前的纯预览同一栏宽。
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

async function enterGantt(ctx) {
  await ctx.cdp.eval(`document.querySelector('[data-gantt-toggle]')?.click()`)
  await ctx.cdp.waitFor(`document.querySelector('[data-gantt]') !== null`, {
    timeout: 5000,
    message: '点「编辑排期」后进入交互甘特'
  })
}

async function chooseMonthZoom(ctx) {
  await ctx.cdp.eval(`document.querySelector('[data-gantt-zoom="month"]')?.click()`)
  await ctx.cdp.waitFor(
    `document.querySelector('[data-gantt-zoom="month"]')?.dataset.active === 'true'`,
    { timeout: 3000, message: '缩放到月' }
  )
  await sleep(120)
}

/**
 * 把甘特图摆到可见位置,并返回按下点。
 *
 * 不要在任务条上 scrollIntoView:预览栏较窄时它会把时间轴横向滚到条的右缘,
 * 按下点正好落进右侧自动滚动的加速区,拖动会凭空多出几十天。这里只把整块甘特
 * 竖向滚进视口,再把时间轴横向归零;指针落在左侧死区,而 scrollLeft 已是 0,
 * 左向自动滚动不会改变落点。
 */
async function barPoint(ctx, id) {
  const point = await ctx.cdp.json(`(() => {
    const sc = document.querySelector('[data-gantt-scroll]')
    const box = document.querySelector('[data-gantt]')
    if (sc === null || box === null) return null
    box.scrollIntoView({ block: 'center', inline: 'nearest' })
    sc.scrollLeft = 0
    const bar = document.querySelector('[data-gantt-task-id=${JSON.stringify(id)}]')
    if (bar === null) return null
    // 0.7 处:离右侧 7px 手柄仍有 10px+,也不会落在起点手柄上
    const r = bar.getBoundingClientRect()
    const x = r.left + r.width * 0.7
    const y = r.top + r.height / 2
    return {
      x,
      y,
      width: r.width,
      id: document.elementFromPoint(x, y)?.closest('[data-gantt-bar]')?.dataset.ganttTaskId ?? null
    }
  })()`)
  ok(point !== null, `找到任务条 ${id}`)
  ok(point.width > 20, `月视图下任务条够宽,按下点避得开手柄（实际 ${point.width}px）`)
  eq(point.id, id, '按下点确实落在目标任务条上')
  return point
}

async function dragBy(ctx, point, dx) {
  await ctx.cdp.mouse('mousePressed', point.x, point.y, { buttons: 1 })
  await sleep(80)
  await ctx.cdp.mouse('mouseMoved', point.x + dx, point.y, { buttons: 1 })
  await sleep(150)
}

function daysBetween(px) {
  return Math.round(px / PX_PER_DAY_MONTH)
}

export default [
  {
    id: 'gantt/static-by-default',
    area: 'gantt',
    title:
      'Mermaid 甘特围栏默认仍是静态 SVG,不出现交互层;点「编辑排期」进入带任务条/时间轴/缩放的交互视图,再点回静态图',
    tags: ['gantt', 'mermaid'],
    fixture: GANTT,
    async run(ctx) {
      await ctx.cdp.waitFor(`document.querySelector('.md-mermaid-svg svg') !== null`, {
        timeout: 15_000,
        message: '默认视图渲染出静态 Mermaid SVG'
      })
      eq(
        await ctx.cdp.eval(`document.querySelector('.md-mermaid-error') === null`),
        true,
        '静态图没有语法错误'
      )
      eq(
        await ctx.cdp.eval(`document.querySelector('[data-gantt]') !== null`),
        false,
        '默认不挂交互层'
      )
      eq(
        await ctx.cdp.eval(`document.querySelector('[data-gantt-toggle]') !== null`),
        true,
        '甘特围栏带「编辑排期」入口'
      )

      await enterGantt(ctx)
      eq(
        await ctx.cdp.eval(`document.querySelectorAll('[data-gantt-task]').length`),
        3,
        '交互层画出三条任务'
      )
      eq(
        await ctx.cdp.eval(
          `document.querySelector('[data-gantt-task-id="d1"]')?.dataset.writable ?? null`
        ),
        'true',
        '固定日期任务可拖动'
      )
      includes(
        await ctx.cdp.eval(
          `document.querySelector('[data-gantt-task-id="d1"]')?.getAttribute('aria-label') ?? ''`
        ),
        '2026-01-05',
        '任务条读出开始日期'
      )
      eq(
        await ctx.cdp.eval(`document.querySelector('[data-gantt-axis]') !== null`),
        true,
        '交互层有时间轴'
      )
      eq(
        await ctx.cdp.eval(`document.querySelector('[data-gantt-notice]') === null`),
        true,
        '可编辑的图不显示只读提示'
      )

      // 再点一次回到静态图(缓存的 SVG 立刻回来)
      await ctx.cdp.eval(`document.querySelector('[data-gantt-toggle]')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('[data-gantt]') === null`, {
        timeout: 3000,
        message: '切回静态图后交互层卸载'
      })
      await ctx.cdp.waitFor(`document.querySelector('.md-mermaid-svg svg') !== null`, {
        timeout: 10_000,
        message: '静态 SVG 重新出现'
      })
      eq(
        await ctx.cdp.eval(`document.querySelector('.md-mermaid-canvas') !== null`),
        true,
        '静态画布仍在'
      )
    }
  },

  {
    id: 'gantt/drag-writes-source-and-undo',
    area: 'gantt',
    title:
      '真实鼠标拖动任务条:松手只回写被拖任务那一行(其余行逐字节不变),视图就地更新;⌘Z 恢复原文;拖动中 Esc 取消且不落盘',
    tags: ['gantt', 'drag', 'undo'],
    fixture: GANTT,
    async run(ctx) {
      // 只读排版在分栏右栏。半栏里甘特收成任务名单,任务条点不中。
      // 这里验证的是拖动写回,不是窄栏布局,所以先把预览拉满。
      await ctx.setMode('preview')
      await withFullWidthPreview(ctx, async () => {
      await enterGantt(ctx)
      await chooseMonthZoom(ctx)

      // 拖动 +2 天:9px / 4.5px 每天(月视图)
      const first = await barPoint(ctx, 'd1')
      const delta = daysBetween(9)
      eq(delta, 2, '9px 在月视图下正好是两天')
      await dragBy(ctx, first, 9)
      eq(
        await ctx.cdp.eval(
          `document.querySelector('[data-gantt-task-id="d1"]')?.dataset.dragging ?? null`
        ),
        'true',
        '拖动中任务条进入拖拽态'
      )
      includes(
        await ctx.cdp.eval(`document.querySelector('[data-gantt-delta]')?.textContent ?? ''`),
        '2',
        '拖动中浮签显示 +2 天'
      )
      await ctx.cdp.mouse('mouseReleased', first.x + 9, first.y, { buttons: 0 })

      await ctx.waitForNode(async () => (await ctx.body()) === MOVED_BODY, '松手后源码回写两天')
      await ctx.waitSaved()
      eq(await ctx.savedBody(), MOVED_BODY, '落盘只改目标任务行,其余字节不变')

      // 视图本身就地跟到新日期,不用切回静态图
      const label = await ctx.cdp.eval(
        `document.querySelector('[data-gantt-task-id="d1"]')?.getAttribute('aria-label') ?? ''`
      )
      includes(label, '2026-01-07', '任务条已移到新开始日')
      includes(label, '2026-01-15', '任务条结束日一起顺延')
      includes(
        await ctx.cdp.eval(
          `document.querySelector('[data-gantt-task-id="d2"]')?.getAttribute('aria-label') ?? ''`
        ),
        '2026-01-15',
        '依赖 d1 的任务跟着重算开始日'
      )

      // 一次 ⌘Z 整体退回(拖动是一次单独的事务)。
      // 纯预览下编辑区是 display:none、拿不到焦点 —— 按键落在 body 上,由 NotesView
      // 的全局 ⌘Z 转发给隐藏的编辑器。这里要验证的正是「预览里拖完能撤销」这条用户路径。
      await ctx.pressLetter('z', CMD)
      await ctx.waitForNode(async () => (await ctx.body()) === BODY, '⌘Z 恢复原始排期')
      await ctx.waitSaved()
      eq(await ctx.savedBody(), BODY, '撤销后磁盘也回到原文')

      // 拖动中 Esc:取消预览,松手不写文件
      const before = await ctx.body()
      const second = await barPoint(ctx, 'd1')
      await dragBy(ctx, second, 9)
      await ctx.cdp.key('Escape', 'Escape', 27)
      await ctx.cdp.mouse('mouseReleased', second.x + 9, second.y, { buttons: 0 })
      await sleep(350)
      eq(await ctx.body(), before, 'Esc 取消后正文不变')
      eq(
        await ctx.cdp.eval(`document.querySelector('[data-gantt-delta]') === null`),
        true,
        '取消后拖动浮签消失'
      )
      eq(
        await ctx.cdp.eval(
          `document.querySelector('[data-gantt-task-id="d1"]')?.dataset.dragging ?? null`
        ),
        null,
        '取消后任务条离开拖拽态'
      )
      eq(await ctx.savedBody(), BODY, 'Esc 取消的拖动不落盘')
      })
    }
  }
]

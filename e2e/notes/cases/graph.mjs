// 局部关系图:预览文末 1–2 跳的 [[链接]] 导航。
//
// 只统计能解析到真实笔记的链接;入链与出链都算;自链 / 断链 / 围栏里的不算。
// 图不落盘,点节点走预览内跳转(记录上一篇,可返回)。

import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { seedNotes } from '../lib/app.mjs'
import { eq, includes, ok } from '../lib/assert.mjs'

const SEEDED = ['图谱甲', '图谱乙', '图谱丙', '图谱边界目标']
const MAIN_TITLE = 'E2E 主笔记'
// 让预览真的可滚动:返回时要恢复到文末的关系图,不能只在小段内容上验证
const SCROLL_FILLER = Array.from(
  { length: 40 },
  (_, index) => `第 ${index + 1} 行铺满预览的说明文字。`
).join('\n\n')

// 文件名与 H1 标题一致:打开夹具笔记时应用不会把文件改名,清理才能按固定名字做干净
function seeded(title, body) {
  return { file: `${title}.md`, title, body }
}

function clearSeeded(ctx) {
  const dir = join(ctx.profileDir, 'notes')
  if (!existsSync(dir)) return
  for (const title of SEEDED) rmSync(join(dir, `${title}.md`), { force: true })
}

/** 等文件监听把删掉的夹具笔记从列表与索引里清掉,避免入链残影影响后面的断言 */
async function waitSeededGone(ctx) {
  await ctx.cdp.waitFor(
    `![...document.querySelectorAll('.notes-row-main')].some((el) => ${JSON.stringify(
      SEEDED
    )}.some((name) => el.textContent?.includes(name)))`,
    { timeout: 10_000, message: '清掉夹具笔记并等目录刷新' }
  )
}

/** SVG <g> 没有 HTMLElement.click(),用冒泡的 MouseEvent 走 React 的 onClick */
async function clickNode(ctx, id) {
  await ctx.cdp.eval(
    `document.querySelector('[data-graph-node=${JSON.stringify(id)}]')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`
  )
}

async function backInfo(ctx) {
  return ctx.cdp.json(`(() => {
    const el = document.querySelector('[data-doc-back]')
    return el === null
      ? null
      : {
          kind: el.dataset.docBackKind ?? '',
          name: el.querySelector('.notes-doc-back-name')?.textContent?.trim() ?? '',
          title: el.getAttribute('title') ?? ''
        }
  })()`)
}

async function waitRow(ctx, title) {
  await ctx.cdp.waitFor(
    `[...document.querySelectorAll('.notes-row-main')].some((el) => el.textContent?.includes(${JSON.stringify(
      title
    )}))`,
    { timeout: 10_000, message: `列表出现「${title}」` }
  )
}

/** 读图:节点 / 边 / 头部计数都按结构取 */
function readGraph(ctx) {
  return ctx.cdp.json(`(() => {
    const box = document.querySelector('[data-note-graph]')
    if (box === null) return null
    return {
      hops: box.dataset.hops ?? '',
      count: box.querySelector('.note-graph-count')?.textContent ?? '',
      center: box.querySelector('[data-graph-center]')?.getAttribute('data-graph-center') ?? '',
      nodes: [...box.querySelectorAll('[data-graph-node]')].map((el) => ({
        id: el.getAttribute('data-graph-node') ?? '',
        depth: el.getAttribute('data-depth') ?? '',
        rel: el.getAttribute('data-rel') ?? ''
      })),
      edges: [...box.querySelectorAll('[data-graph-edge]')].map((el) =>
        el.getAttribute('data-graph-edge')
      ),
      hidden: box.querySelector('[data-graph-hidden]')?.textContent ?? '',
      unresolved: box.querySelector('[data-graph-unresolved]')?.textContent ?? ''
    }
  })()`)
}

export default [
  {
    id: 'graph/shows-hops-and-opens',
    area: 'graph',
    title:
      '预览文末按当前笔记的 [[链接]] 画出 1 跳关系,2 跳补上邻居的邻居;节点可点击 / 可键盘打开,点完进入目标笔记',
    tags: ['graph', 'links'],
    fixture: '# 关系中心\n\n[[图谱甲]] 与 [[图谱乙]]。',
    async run(ctx) {
      clearSeeded(ctx)
      await waitSeededGone(ctx)
      seedNotes(ctx.profileDir, [
        seeded('图谱甲', '# 图谱甲\n\n回链 [[E2E 主笔记]],并指向 [[图谱乙]]。\n'),
        seeded('图谱乙', '# 图谱乙\n\n指向叶子 [[图谱丙]]。\n'),
        seeded('图谱丙', '# 图谱丙\n\n叶子笔记。\n')
      ])
      await waitRow(ctx, '图谱甲')
      await waitRow(ctx, '图谱乙')
      await waitRow(ctx, '图谱丙')

      await ctx.cdp.waitFor(`document.querySelector('[data-note-graph]') !== null`, {
        timeout: 10_000,
        message: '文末出现关系图'
      })
      const one = await readGraph(ctx)
      ok(one !== null, '关系图存在')
      eq(one.center, MAIN_TITLE, '中心是当前笔记')
      eq(one.hops, '1', '默认 1 跳')
      eq(one.count, '2', '1 跳只有甲 / 乙两个邻居')
      eq(
        one.nodes.map((node) => node.id).sort(),
        ['图谱乙', '图谱甲'].sort(),
        '节点 id 来自笔记文件'
      )
      eq(
        one.nodes.find((node) => node.id === '图谱甲')?.rel,
        'both',
        '甲既被链接也回链 → both'
      )
      eq(
        one.nodes.find((node) => node.id === '图谱乙')?.rel,
        'out',
        '乙只有出链 → out'
      )
      ok(
        one.edges.includes(`${MAIN_TITLE}->图谱甲`) &&
          one.edges.includes(`图谱甲->${MAIN_TITLE}`),
        '双向关系两条有向边都在'
      )

      // 切 2 跳:补上甲连着的丙,并画出 1 跳之间的边
      await ctx.cdp.eval(`document.querySelector('[data-graph-hops="2"]')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('[data-note-graph]')?.dataset.hops === '2'`)
      await ctx.cdp.waitFor(`document.querySelector('[data-graph-node="图谱丙"]') !== null`, {
        message: '2 跳出现丙'
      })
      const two = await readGraph(ctx)
      eq(two.count, '3', '2 跳计数包含丙')
      eq(
        two.nodes.find((node) => node.id === '图谱丙')?.depth,
        '2',
        '丙是 2 跳节点'
      )
      ok(
        two.edges.includes('图谱甲->图谱乙'),
        '1 跳节点之间的链接也画出来(虚线)'
      )

      // 点 2 跳节点:进入那篇笔记,关系图跟着换中心
      await clickNode(ctx, '图谱丙')
      await ctx.cdp.waitFor(`document.querySelector('.notes-title')?.value === '图谱丙'`, {
        timeout: 10_000,
        message: '点节点打开「图谱丙」'
      })
      await ctx.cdp.waitFor(
        `document.querySelector('[data-graph-center]')?.getAttribute('data-graph-center') === '图谱丙'`,
        { message: '关系图中心切到图谱丙' }
      )

      // 回到主笔记,用键盘打开 1 跳节点
      await ctx.ensureMainNote()
      await ctx.cdp.waitFor(`document.querySelector('[data-note-graph]') !== null`, {
        message: '回到主笔记后关系图仍在'
      })
      await ctx.cdp.eval(
        `document.querySelector('[data-graph-node="图谱甲"]')?.focus()`
      )
      await ctx.cdp.key('Enter', 'Enter', 13)
      await ctx.cdp.waitFor(`document.querySelector('.notes-title')?.value === '图谱甲'`, {
        timeout: 10_000,
        message: 'Enter 打开「图谱甲」'
      })

      await ctx.ensureMainNote()
      clearSeeded(ctx)
      await waitSeededGone(ctx)
    }
  },

  {
    id: 'graph/back-to-previous-note',
    area: 'graph',
    title:
      '从关系图节点打开另一篇后,标题旁出现「返回上一篇」;点 chip / Esc 可逐层退回,返回时恢复阅读位置;目录打开仍不记来源',
    tags: ['graph', 'links', 'doc-back'],
    fixture: `# 关系中心\n\n${SCROLL_FILLER}\n\n[[图谱甲]] 与 [[图谱乙]]。`,
    async run(ctx) {
      clearSeeded(ctx)
      await waitSeededGone(ctx)
      seedNotes(ctx.profileDir, [
        seeded('图谱甲', '# 图谱甲\n\n回链 [[E2E 主笔记]],并指向 [[图谱乙]]。\n'),
        seeded('图谱乙', '# 图谱乙\n\n叶子笔记。\n')
      ])
      await waitRow(ctx, '图谱甲')
      await waitRow(ctx, '图谱乙')
      await ctx.cdp.waitFor(`document.querySelector('[data-note-graph]') !== null`, {
        timeout: 10_000,
        message: '文末出现关系图'
      })

      const mainTitle = await ctx.currentTitle()
      ok(mainTitle !== '', '记录跳转前当前笔记标题')
      // 关系图在文末:先把预览滚到底,返回时应回到这里而不是文首
      await ctx.previewScrollTo(1_000_000)
      const savedTop = await ctx.previewScrollTop()
      ok(savedTop > 0, `预览已滚到文末(实际 ${savedTop})`)

      await clickNode(ctx, '图谱甲')
      await ctx.cdp.waitFor(`document.querySelector('.notes-title')?.value === '图谱甲'`, {
        timeout: 10_000,
        message: '点节点打开「图谱甲」'
      })
      await ctx.cdp.waitFor(
        `document.querySelector('[data-doc-back][data-doc-back-kind="note"]') !== null`,
        { timeout: 5000, message: '打开后出现返回上一篇的 chip' }
      )
      const first = await backInfo(ctx)
      eq(first?.kind ?? null, 'note', 'chip 来源是笔记')
      eq(first?.name ?? '', mainTitle, 'chip 写的是上一篇标题')
      includes(first?.title ?? '', mainTitle, 'chip 提示里带上一篇标题')
      includes(first?.title ?? '', 'Esc', 'chip 提示里写了 Esc')

      // 甲 -> 乙:来源链再压一层
      await ctx.cdp.waitFor(
        `document.querySelector('[data-graph-center]')?.getAttribute('data-graph-center') === '图谱甲'`,
        { message: '关系图中心切到图谱甲' }
      )
      await ctx.cdp.waitFor(`document.querySelector('[data-graph-node="图谱乙"]') !== null`, {
        message: '甲的图里有乙'
      })
      await clickNode(ctx, '图谱乙')
      await ctx.cdp.waitFor(`document.querySelector('.notes-title')?.value === '图谱乙'`, {
        timeout: 10_000,
        message: '点甲的图打开「图谱乙」'
      })
      await ctx.cdp.waitFor(
        `document.querySelector('[data-doc-back] .notes-doc-back-name')?.textContent?.trim() === '图谱甲'`,
        { message: '乙的返回 chip 指向甲' }
      )

      // 逐层退回甲,再退回主笔记
      await ctx.cdp.eval(`document.querySelector('[data-doc-back]')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('.notes-title')?.value === '图谱甲'`, {
        timeout: 10_000,
        message: '第一次返回回到甲'
      })
      await ctx.cdp.waitFor(
        `document.querySelector('[data-doc-back] .notes-doc-back-name')?.textContent?.trim() === ${JSON.stringify(
          mainTitle
        )}`,
        { message: '甲的返回 chip 改指主笔记' }
      )
      await ctx.cdp.eval(`document.querySelector('[data-doc-back]')?.click()`)
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-title')?.value === ${JSON.stringify(mainTitle)}`,
        { timeout: 10_000, message: '第二次返回回到主笔记' }
      )
      await ctx.cdp.waitFor(
        `document.querySelector('[data-graph-center]')?.getAttribute('data-graph-center') === ${JSON.stringify(
          MAIN_TITLE
        )}`,
        { message: '主笔记的关系图重新出现' }
      )
      await ctx.cdp.waitFor(`document.querySelector('[data-doc-back]') === null`, {
        message: '来源链退完后不再显示返回 chip'
      })
      await ctx.cdp.waitFor(
        `(() => {
          const pv = document.querySelector('.notes-preview')
          return pv !== null && Math.abs(pv.scrollTop - ${savedTop}) <= 8
        })()`,
        { timeout: 5000, message: `返回后恢复离开前的预览位置(期望 ${savedTop})` }
      )

      // Esc 走同一条返回路径
      await clickNode(ctx, '图谱甲')
      await ctx.cdp.waitFor(`document.querySelector('.notes-title')?.value === '图谱甲'`, {
        timeout: 10_000,
        message: '再次打开图谱甲'
      })
      await ctx.cdp.waitFor(
        `document.querySelector('[data-doc-back][data-doc-back-kind="note"]') !== null`,
        { message: '再次出现返回 chip' }
      )
      await ctx.cdp.eval(`document.querySelector('.cm-content')?.focus()`)
      await ctx.cdp.key('Escape', 'Escape', 27)
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-title')?.value === ${JSON.stringify(mainTitle)}`,
        { timeout: 10_000, message: 'Esc 回到主笔记' }
      )
      await ctx.cdp.waitFor(`document.querySelector('[data-doc-back]') === null`, {
        message: 'Esc 返回后 chip 消失'
      })

      // 普通目录打开仍不记来源
      await clickNode(ctx, '图谱甲')
      await ctx.cdp.waitFor(`document.querySelector('.notes-title')?.value === '图谱甲'`, {
        timeout: 10_000,
        message: '重新打开图谱甲'
      })
      await ctx.cdp.waitFor(
        `document.querySelector('[data-doc-back][data-doc-back-kind="note"]') !== null`,
        { message: '目录跳转前 chip 仍存在' }
      )
      await ctx.ensureMainNote()
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-title')?.value === ${JSON.stringify(mainTitle)}`,
        { timeout: 10_000, message: '从左栏回到主笔记' }
      )
      await ctx.cdp.waitFor(`document.querySelector('[data-doc-back]') === null`, {
        message: '左栏目录打开不留下返回 chip'
      })

      clearSeeded(ctx)
      await waitSeededGone(ctx)
    }
  },

  {
    id: 'graph/hidden-when-no-resolvable-links',
    area: 'graph',
    title: '只有自链 / 断链时关系图不出现;补上一条真实链接并保存后出现,删掉后又消失',
    tags: ['graph', 'links'],
    fixture: '# 关系边界\n\n[[E2E 主笔记]] 自链,[[不存在的笔记]] 断链。',
    async run(ctx) {
      clearSeeded(ctx)
      await waitSeededGone(ctx)
      await ctx.cdp.waitFor(`document.querySelector('.notes-preview-body') !== null`)
      eq(
        await ctx.cdp.eval(`document.querySelector('[data-note-graph]') === null`),
        true,
        '自链 + 断链不产生关系图'
      )

      seedNotes(ctx.profileDir, [seeded('图谱边界目标', '# 图谱边界目标\n\n目标。\n')])
      await waitRow(ctx, '图谱边界目标')
      await ctx.replaceBody('# 关系边界\n\n[[图谱边界目标]]。')
      await ctx.waitSaved()
      await ctx.cdp.waitFor(`document.querySelector('[data-note-graph]') !== null`, {
        timeout: 10_000,
        message: '补上真实链接并保存后出现关系图'
      })
      const graph = await readGraph(ctx)
      eq(graph.nodes.map((node) => node.id), ['图谱边界目标'], '只画解析到的目标')
      eq(graph.unresolved, '', '没有断链时不显示未解析计数')

      // 断链单独存在时只计数,不画悬空节点
      await ctx.replaceBody('# 关系边界\n\n[[图谱边界目标]] 与 [[不存在的笔记]]。')
      await ctx.waitSaved()
      await ctx.cdp.waitFor(
        `document.querySelector('[data-graph-unresolved]')?.textContent?.includes('1') === true`,
        { message: '断链只计入未解析数' }
      )
      eq(
        (await readGraph(ctx)).nodes.map((node) => node.id),
        ['图谱边界目标'],
        '断链不画节点'
      )

      await ctx.replaceBody('# 关系边界\n\n没有链接了。')
      await ctx.waitSaved()
      await ctx.cdp.waitFor(`document.querySelector('[data-note-graph]') === null`, {
        timeout: 10_000,
        message: '删掉链接并保存后关系图消失'
      })

      clearSeeded(ctx)
      await waitSeededGone(ctx)
    }
  }
]

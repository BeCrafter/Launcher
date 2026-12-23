// 目录树自定义排序:同一层里目录、笔记、文件可以拖到一起交错,
// 顺序写进笔记库的 .launcher-notes-order.json。拖动走真实鼠标,不注入原生拖拽。

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { eq, ok } from '../lib/assert.mjs'
import { sleep } from '../lib/cdp.mjs'
import { BASIC } from '../lib/fixtures.mjs'
import {
  absPath,
  expandFolder,
  folderSelector,
  makeFolder,
  noteSelector,
  rectOf,
  writeNoteFile
} from './rail-move.mjs'

function orderFile(ctx) {
  return join(ctx.profileDir, 'notes', '.launcher-notes-order.json')
}

function readOrder(ctx) {
  const file = orderFile(ctx)
  if (!existsSync(file)) return null
  return JSON.parse(readFileSync(file, 'utf8'))
}

/** 根层里这几行此刻的先后。只看用例自己种下的名字,不受夹具笔记干扰。 */
async function rootOrder(ctx, tokens) {
  return ctx.cdp.json(`(() => {
    const want = ${JSON.stringify(tokens)}
    const rows = [...document.querySelectorAll('.notes-rail-list > .notes-folder-row, .notes-rail-list > .notes-row')]
    const seen = []
    for (const row of rows) {
      const token = row.dataset.folderPath
        ? 'd:' + row.dataset.folderPath
        : row.dataset.noteId
          ? 'n:' + row.dataset.noteId
          : row.dataset.filePath
            ? 'f:' + row.dataset.filePath
            : null
      if (token !== null && want.includes(token)) seen.push(token)
    }
    return seen
  })()`)
}

async function childOrder(ctx, parent, tokens) {
  return ctx.cdp.json(`(() => {
    const want = ${JSON.stringify(tokens)}
    const rows = [...document.querySelectorAll('.notes-rail-list .notes-row')]
    const seen = []
    for (const row of rows) {
      if (row.dataset.railCopy !== 'tree') continue
      if ((row.dataset.dropFolder ?? '') !== ${JSON.stringify(parent)}) continue
      const token = row.dataset.noteId ? 'n:' + row.dataset.noteId : row.dataset.filePath ? 'f:' + row.dataset.filePath : null
      if (token !== null && want.includes(token)) seen.push(token)
    }
    return seen
  })()`)
}

async function pointerTo(ctx, selector, yRatio) {
  const rect = await rectOf(ctx, selector)
  return { x: rect.x + Math.min(40, rect.width / 2), y: rect.y + rect.height * yRatio }
}

/** 按住源,拖到目标行的某个纵向位置,松手前把中间态交给调用方。 */
async function dragTo(ctx, sourceSelector, point) {
  const rect = await rectOf(ctx, sourceSelector)
  const from = { x: rect.x + Math.min(36, rect.width / 2), y: rect.y + rect.height / 2 }
  await ctx.cdp.mouse('mouseMoved', from.x, from.y)
  await ctx.cdp.mouse('mousePressed', from.x, from.y, { buttons: 1 })
  await sleep(40)
  await ctx.cdp.mouse('mouseMoved', from.x + 18, from.y, { buttons: 1 })
  await ctx.cdp.waitFor(`document.querySelector('.notes-rail-list')?.dataset.dragging === 'true'`, {
    timeout: 3000,
    message: '目录树拖拽开始'
  })
  await ctx.cdp.mouse('mouseMoved', point.x, point.y, { buttons: 1 })
  await sleep(60)
  return {
    async release() {
      await ctx.cdp.mouse('mouseReleased', point.x, point.y, { buttons: 0 })
      await sleep(160)
    }
  }
}

export default [
  {
    id: 'rail-sort/mixed-reorder-persists',
    area: 'rail-sort',
    title: '同一层把文件拖到笔记前面,目录、笔记、文件交错;刷新后顺序还在,顺序文件写在笔记库里',
    tags: ['rail', 'drag', 'sort'],
    fixture: BASIC,
    async run(ctx) {
      writeNoteFile(ctx, '排序甲.md', '---\ntitle: 排序甲\ncreated: 2026-01-02T00:00:00.000Z\n---\n\n甲\n')
      writeNoteFile(ctx, '排序乙.md', '---\ntitle: 排序乙\ncreated: 2026-01-01T00:00:00.000Z\n---\n\n乙\n')
      writeNoteFile(ctx, '排序说明.txt', '说明\n')
      await ctx.cdp.waitFor(
        `document.querySelector(${JSON.stringify(noteSelector('排序甲'))}) !== null && document.querySelector('[data-file-path="排序说明.txt"]') !== null`,
        { timeout: 10_000, message: '排序用的笔记和文件出现' }
      )

      const tokens = ['n:排序甲', 'n:排序乙', 'f:排序说明.txt']
      const before = await rootOrder(ctx, tokens)
      eq(before.length, 3, '三行都在根层')

      const target = await pointerTo(ctx, `${noteSelector('排序甲')} .notes-row-main`, 0.25)
      const drag = await dragTo(ctx, '[data-file-path="排序说明.txt"] .notes-file-main', target)
      await ctx.cdp.waitFor(`document.querySelector('[data-tree-drop]') !== null`, {
        timeout: 3000,
        message: '拖到笔记上沿时出现插入线'
      })
      ok(
        (await ctx.cdp.eval(`document.querySelector('.notes-tree-drag-card') !== null`)) === true,
        '拖动中有跟手卡片'
      )
      await drag.release()

      await ctx.cdp.waitFor(
        `document.querySelector('.notes-tree-drag-card') === null`,
        { timeout: 3000, message: '松手后跟手卡片收掉' }
      )
      const after = await rootOrder(ctx, tokens)
      eq(after[0], 'f:排序说明.txt', '文件排到了排序甲前面')
      ok(after.indexOf('f:排序说明.txt') < after.indexOf('n:排序甲'), '文件在排序甲之前')

      await ctx.waitForNode(() => existsSync(orderFile(ctx)), '顺序文件已写出')
      const saved = readOrder(ctx)
      ok(Array.isArray(saved?.folders?.['']), '根层顺序写进了笔记库')
      ok(saved.folders[''].includes('f:排序说明.txt'), '顺序文件里有这个文件')

      await ctx.cdp.send('Page.reload')
      await ctx.boot()
      await ctx.cdp.waitFor(
        `document.querySelector('[data-file-path="排序说明.txt"]') !== null`,
        { timeout: 10_000, message: '刷新后文件行还在' }
      )
      const reloaded = await rootOrder(ctx, tokens)
      eq(reloaded[0], 'f:排序说明.txt', '刷新后文件仍在排序甲前面')
    }
  },

  {
    id: 'rail-sort/cross-folder-insert',
    area: 'rail-sort',
    title: '把笔记拖到另一个目录的两行之间:先移进去,再停在那个位置',
    tags: ['rail', 'drag', 'sort'],
    fixture: BASIC,
    async run(ctx) {
      makeFolder(ctx, '排序落点')
      writeNoteFile(ctx, '排序落点/落点上.md', '---\ntitle: 落点上\ncreated: 2026-02-02T00:00:00.000Z\n---\n\n上\n')
      writeNoteFile(ctx, '排序落点/落点下.md', '---\ntitle: 落点下\ncreated: 2026-02-01T00:00:00.000Z\n---\n\n下\n')
      writeNoteFile(ctx, '外来笔记.md', '---\ntitle: 外来笔记\n---\n\n外\n')
      await expandFolder(ctx, '排序落点')
      await ctx.cdp.waitFor(
        `document.querySelector(${JSON.stringify(noteSelector('排序落点/落点下'))}) !== null && document.querySelector(${JSON.stringify(noteSelector('外来笔记'))}) !== null`,
        { timeout: 10_000, message: '落点目录里的笔记和外来笔记都出现' }
      )

      // 落点上比落点下新,默认顺序就是上、下。拖到「下」的上沿,应插在两篇之间。
      const between = await pointerTo(ctx, `${noteSelector('排序落点/落点下')} .notes-row-main`, 0.2)
      const drag = await dragTo(ctx, `${noteSelector('外来笔记')} .notes-row-main`, between)
      await drag.release()

      await ctx.cdp.waitFor(
        `document.querySelector(${JSON.stringify(noteSelector('排序落点/外来笔记'))}) !== null`,
        { timeout: 10_000, message: '外来笔记移进了落点目录' }
      )
      ok(!existsSync(absPath(ctx, '外来笔记.md')), '根层的原文件不在了')
      ok(existsSync(absPath(ctx, '排序落点/外来笔记.md')), '磁盘路径已经在落点目录里')

      const order = await childOrder(ctx, '排序落点', [
        'n:排序落点/落点上',
        'n:排序落点/外来笔记',
        'n:排序落点/落点下'
      ])
      eq(order.join(','), 'n:排序落点/落点上,n:排序落点/外来笔记,n:排序落点/落点下', '外来笔记停在两篇之间')
    }
  },

  {
    id: 'rail-sort/escape-cancels',
    area: 'rail-sort',
    title: '排序拖到一半按 Escape:顺序不变,跟手卡片和插入线都收掉',
    tags: ['rail', 'drag', 'sort'],
    fixture: BASIC,
    async run(ctx) {
      writeNoteFile(ctx, '取消甲.md', '---\ntitle: 取消甲\ncreated: 2026-03-02T00:00:00.000Z\n---\n\n甲\n')
      writeNoteFile(ctx, '取消乙.md', '---\ntitle: 取消乙\ncreated: 2026-03-01T00:00:00.000Z\n---\n\n乙\n')
      await ctx.cdp.waitFor(
        `document.querySelector(${JSON.stringify(noteSelector('取消乙'))}) !== null`,
        { timeout: 10_000, message: '取消用的笔记出现' }
      )
      const tokens = ['n:取消甲', 'n:取消乙']
      const before = await rootOrder(ctx, tokens)

      const target = await pointerTo(ctx, `${noteSelector(before[0].slice(2))} .notes-row-main`, 0.2)
      const drag = await dragTo(ctx, `${noteSelector(before[1].slice(2))} .notes-row-main`, target)
      await ctx.cdp.waitFor(`document.querySelector('.notes-tree-drag-card') !== null`, {
        timeout: 3000,
        message: '取消前跟手卡片已出现'
      })
      await ctx.press('Escape')
      await ctx.cdp.waitFor(`document.querySelector('.notes-tree-drag-card') === null`, {
        timeout: 3000,
        message: 'Escape 后跟手卡片消失'
      })
      await drag.release()
      eq(await rootOrder(ctx, tokens), before, 'Escape 取消后顺序不变')
      eq(
        await ctx.cdp.eval(`document.querySelector('[data-tree-drop]') === null`),
        true,
        'Escape 后插入线消失'
      )
    }
  },

  {
    id: 'rail-sort/click-within-threshold',
    area: 'rail-sort',
    title: '按下后只移动不到拖拽阈值,松手仍是打开这篇笔记',
    tags: ['rail', 'drag', 'sort'],
    fixture: BASIC,
    async run(ctx) {
      writeNoteFile(ctx, '轻点打开.md', '---\ntitle: 轻点打开\n---\n\n点我\n')
      await ctx.cdp.waitFor(
        `document.querySelector(${JSON.stringify(noteSelector('轻点打开'))}) !== null`,
        { timeout: 10_000, message: '轻点用的笔记出现' }
      )
      const rect = await rectOf(ctx, `${noteSelector('轻点打开')} .notes-row-main`)
      const x = rect.x + 24
      const y = rect.y + rect.height / 2
      await ctx.cdp.mouse('mouseMoved', x, y)
      await ctx.cdp.mouse('mousePressed', x, y, { buttons: 1 })
      await ctx.cdp.mouse('mouseMoved', x + 2, y + 1, { buttons: 1 })
      await ctx.cdp.mouse('mouseReleased', x + 2, y + 1, { buttons: 0 })
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-title')?.value === '轻点打开'`,
        { timeout: 8000, message: '阈值内的按下仍然打开笔记' }
      )
      eq(
        await ctx.cdp.eval(`document.querySelector('.notes-rail-list')?.dataset.dragging ?? null`),
        null,
        '没有进入拖拽'
      )
    }
  },

  {
    id: 'rail-sort/search-disables-drag',
    area: 'rail-sort',
    title: '搜索把列表摊平后,按住笔记拖不动,顺序文件也不会被写出来',
    tags: ['rail', 'drag', 'sort', 'search'],
    fixture: BASIC,
    async run(ctx) {
      writeNoteFile(ctx, '搜索拖不动.md', '---\ntitle: 搜索拖不动\n---\n\n正文\n')
      await ctx.cdp.waitFor(
        `document.querySelector(${JSON.stringify(noteSelector('搜索拖不动'))}) !== null`,
        { timeout: 10_000, message: '搜索用的笔记出现' }
      )
      const hadOrder = existsSync(orderFile(ctx))
      await ctx.cdp.eval(`(() => {
        const input = document.querySelector('.notes-rail-search input')
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
        setter.call(input, '搜索拖不动')
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })()`)
      await ctx.cdp.waitFor(
        `document.querySelector(${JSON.stringify(noteSelector('搜索拖不动'))}) !== null && document.querySelector('.notes-folder-row') === null`,
        { timeout: 8000, message: '搜索结果摊平' }
      )

      const rect = await rectOf(ctx, `${noteSelector('搜索拖不动')} .notes-row-main`)
      const x = rect.x + 24
      const y = rect.y + rect.height / 2
      await ctx.cdp.mouse('mouseMoved', x, y)
      await ctx.cdp.mouse('mousePressed', x, y, { buttons: 1 })
      await ctx.cdp.mouse('mouseMoved', x + 30, y + 8, { buttons: 1 })
      await sleep(120)
      eq(
        await ctx.cdp.eval(`document.querySelector('.notes-rail-list')?.dataset.dragging ?? null`),
        null,
        '搜索时不能拖动排序'
      )
      await ctx.cdp.mouse('mouseReleased', x + 30, y + 8, { buttons: 0 })
      eq(existsSync(orderFile(ctx)), hadOrder, '搜索时拖动没有新写顺序文件')

      await ctx.cdp.eval(`document.querySelector('.notes-rail-clear')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('.notes-folder-row') !== null || document.querySelector('.notes-rail-search input')?.value === ''`, {
        timeout: 5000,
        message: '清掉搜索'
      })
    }
  }
]

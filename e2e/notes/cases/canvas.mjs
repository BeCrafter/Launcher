// 白板:Excalidraw 场景文件。从目录新建预填 excal,正文是它自己的场景 JSON。
// 已经在库里的 .excalidraw 仍按白板打开。
//
// 覆盖用户看得见的路径:入口、画布而不是代码编辑器、文字写完离开再打开还在、
// 画笔落盘、自带缩放按钮改变百分比、Backspace 与 Delete 删掉选中的元素、
// 解不开的文本(包括旧的 JSON Canvas)只报错不改字节、
// 嵌进去的笔记按渲染样式显示、库内图片显示出来,离开再打开还在。
// 第一级是类型;笔记和文件进第二级;网页切到画布上拖,不在选择器里填地址。
// 素材库的「打开」只接受 .excalidrawlib,图片不读内容,并提示不支持当前类型。
// 拖到画布上的场景和素材库不读内容,也不替换当前白板。
// 可预览的文件嵌进去,平时跟原文件,不拷进笔记目录;图片仍可以放上去。
// 原文件不在时读项目副本;原文件还在就读它,不管记的是哪台电脑。
// 各类文件嵌进卡片后,点一下要能进入交互:图片放大、表格换表、压缩包点条目、
// 视频有控件且不自己播放。没点之前卡片不接指针。进入交互或选中卡片后卡片顶部显示引入路径
// 与角标(笔记 / 库内 / 库外):笔记补 .md、库内文件用相对路径、库外文件用绝对路径,
// 中文原样显示;Excalidraw 自带的链接气泡也读同一条可读路径,旧白板里的编码地址打开时升成可读。
// 笔记 / 文件 / 所在目录改名后,白板里的引用跟着改,重开卡片仍照常渲染。
// 嵌入卡片右上角有明确的「编辑 / 打开」入口,卡片没激活也点得着;
// 点进卡片后正文可以框选、Cmd+C 复制,不会把整张卡片当画布元素剪切或删除。
// 库内白板也能嵌进另一块白板:卡片里是导出好的静态预览(SVG),右上角「打开」进入子白板;
// 空场景 / 坏文件 / 白板嵌自己 / 引用丢失各有状态,预览永远不改子白板的字节。
// 缩放看 `.reset-zoom-button` 里的百分比。小地图开关在帮助按钮左边,中间留空;
// 小地图默认收起,点开一次就记住,换白板、重启后仍按上次的开/关来。
// 这两个按钮都贴白板右缘:拉宽窗口、侧栏停靠、开合侧栏的每一帧都不许离开右缘。
// 网页卡片里的页面抢到焦点时,折叠导航 / 收起目录树也不许把白板根节点滚走。
// 选中框、描边色块的选中描边跟随应用主题色,切换色系后一起变,不再停在 Excalidraw 的紫色。

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import JSZip from 'jszip'
import ExcelJS from 'exceljs'
import { eq, includes, ok } from '../lib/assert.mjs'
import { sleep } from '../lib/cdp.mjs'

function notesDir(ctx) {
  return join(ctx.profileDir, 'notes')
}

function absPath(ctx, rel) {
  return join(notesDir(ctx), rel)
}

function writeVaultFile(ctx, rel, content) {
  const full = absPath(ctx, rel)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, content)
  return full
}

/** 直接写一份场景。目录扫描是异步的,调用方要等白板行出现再打开。 */
function writeCanvas(ctx, rel, scene) {
  return writeVaultFile(ctx, rel, scene)
}

/** 一页、带交叉引用的 PDF。空壳会被阅读器拒绝,卡片会掉进失败占位。 */
function onePagePdf(text) {
  const objs = []
  objs[1] = '<< /Type /Catalog /Pages 2 0 R >>'
  objs[2] = '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'
  objs[3] =
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>'
  objs[4] = `<< /Length ${text.length} >>\nstream\n${text}\nendstream`
  objs[5] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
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

/** 1×1 的 PNG。库内图片嵌进白板后,查看器按这个地址显示。 */
const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
)

function fileSelector(rel) {
  return `[data-file-path=${JSON.stringify(rel)}]`
}

async function createCanvas(ctx, name) {
  await ctx.newDoc('canvas')
  await ctx.cdp.waitFor(`document.querySelector('.notes-create-fields .notes-create-name') !== null`, {
    timeout: 5000,
    message: '出现新建白板的名字输入框'
  })
  // 以前类型是另一格,预填 excal。现在一格就是完整文件名,只选中主名。
  const field = await ctx.cdp.json(`(() => {
    const el = document.querySelector('.notes-create-name')
    return {
      value: el?.value ?? null,
      start: el?.selectionStart ?? -1,
      end: el?.selectionEnd ?? -1,
      split: document.querySelector('.notes-create-ext-input') !== null
    }
  })()`)
  eq(field?.value, '未命名.excal', '白板入口预填完整文件名')
  eq(field?.split, false, '白板新建也没有独立的扩展名输入框')
  eq(field?.end, 3, '只选中主名,后缀留在选区外')
  await ctx.cdp.eval(`document.querySelector('.notes-create-name')?.focus()`)
  await ctx.cdp.type(name)
  await ctx.press('Enter')
  await ctx.cdp.waitFor(
    `document.querySelector('.file-main .file-name')?.textContent === ${JSON.stringify(`${name}.excal`)}`,
    { timeout: 15_000, message: '白板在应用内打开' }
  )
  await ctx.cdp.waitFor(`document.querySelector('.canvas-board .excalidraw') !== null`, {
    timeout: 15_000,
    message: '窗格里是 Excalidraw 画布'
  })
}

async function openCanvasFile(ctx, rel) {
  const sel = fileSelector(rel)
  await ctx.cdp.waitFor(`document.querySelector(${JSON.stringify(sel)}) !== null`, {
    timeout: 10_000,
    message: `白板行出现:${rel}`
  })
  await ctx.cdp.eval(`document.querySelector(${JSON.stringify(sel)})?.click()`)
  await ctx.cdp.waitFor(
    `document.querySelector('.file-main .file-name')?.textContent === ${JSON.stringify(rel.split('/').pop())}`,
    { timeout: 15_000, message: `白板打开:${rel}` }
  )
}

async function waitCanvasSaved(ctx) {
  await ctx.cdp.waitFor(
    `(() => { const el = document.querySelector('.file-main .notes-save-state');
      return el !== null && !el.classList.contains('dirty') && !el.classList.contains('saving') })()`,
    { timeout: 10_000, message: '白板自动保存完成' }
  )
}

async function clickTool(ctx, name) {
  await ctx.cdp.eval(
    `document.querySelector(${JSON.stringify(`[data-testid="toolbar-${name}"]`)})?.click()`
  )
  await sleep(80)
}

/**
 * 真实指针点元素中心。
 * HTMLElement.click() 不派发 pointerdown,菜单会在捕获阶段先被关掉,点击看起来没效果,这种回归要用这里才能复现。
 */
/** 嵌入入口在「更多工具」里,和 Excalidraw 的「嵌入网页」是同一项。 */
async function openEmbedPicker(ctx) {
  await pointerClick(ctx, '.App-toolbar__extra-tools-trigger')
  await ctx.cdp.waitFor(
    `document.querySelector('.dropdown-menu-container [data-testid="toolbar-embeddable"]') !== null`,
    { timeout: 5000, message: '更多工具里有嵌入这一项' }
  )
  ok(
    await ctx.cdp.eval(
      `document.querySelector('.dropdown-menu-container [data-testid="toolbar-embeddable"] .dropdown-menu-item__text')?.textContent === '嵌入'`
    ),
    '更多工具里这一项叫嵌入'
  )
  await pointerClick(ctx, '.dropdown-menu-container [data-testid="toolbar-embeddable"]')
  await ctx.cdp.waitFor(`document.querySelector('.canvas-embed-picker') !== null`, {
    timeout: 5000,
    message: '嵌入选择器打开'
  })
  ok(
    await ctx.cdp.eval(`document.querySelector('.dropdown-menu-container') === null`),
    '选择器打开后更多工具菜单关上'
  )
}

async function pointerClick(ctx, selector) {
  const box = await ctx.cdp.json(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)})
    if (el === null) return null
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    const r = el.getBoundingClientRect()
    if (r.width === 0 || r.height === 0) return null
    const x = r.left + r.width / 2
    const y = r.top + r.height / 2
    const top = document.elementFromPoint(x, y)
    // labels 在没关联 <label> 时是空集合而不是 null,取 [0] 会得到 undefined。
    const label = el.labels && el.labels.length > 0 ? el.labels[0] : null
    const hit = top !== null && (top === el || el.contains(top) || top.contains(el) || (label !== null && (top === label || label.contains(top))))
    const by = top === null ? null : ((top.getAttribute('class') || top.tagName) + (label === null ? ' no-label' : ' label'))
    return { x, y, hit, by }
  })()`)
  ok(box !== null, `要点到:${selector}`)
  ok(box.hit, `指针落点被别的东西挡住:${selector} ← ${box.by ?? '视口外'}`)
  await ctx.cdp.click(box.x, box.y)
}

/** 卡片右上角入口默认透明且不接指针;悬停 / 选中后应完全显示并可点。 */
async function waitEntryShown(ctx, selector, message) {
  await ctx.cdp.waitFor(
    `(() => {
      const el = document.querySelector(${JSON.stringify(selector)})
      if (el === null) return false
      const style = getComputedStyle(el)
      return Number(style.opacity) >= 0.99 && style.pointerEvents === 'auto'
    })()`,
    { timeout: 5000, message }
  )
}

/** 在画布上层找一块不压着工具栏、缩放条和已有文字的空白。 */
async function clearSpot(ctx) {
  const spot = await ctx.cdp.json(`(() => {
    const board = document.querySelector('.canvas-board')
    const canvas = document.querySelector('.canvas-board canvas.excalidraw__canvas.interactive')
    if (board === null || canvas === null) return null
    const box = board.getBoundingClientRect()
    const blocked = [...document.querySelectorAll(
      '.App-toolbar, .zoom-actions, .Stack, .excalidraw-wysiwyg, .canvas-minimap-map, .canvas-minimap-toggle, .canvas-help-toggle'
    )].map((el) => el.getBoundingClientRect())
    const clear = (x, y) => x > box.left + 24 && x < box.right - 24 && y > box.top + 24 && y < box.bottom - 24
      && blocked.every((rect) => rect.width === 0 || x < rect.left || x > rect.right || y < rect.top || y > rect.bottom)
    const onCanvas = (x, y) => {
      const top = document.elementFromPoint(x, y)
      return top === canvas
    }
    for (let y = box.top + 120; y < box.bottom - 80; y += 28) {
      for (let x = box.left + 160; x < box.right - 160; x += 36) {
        if (clear(x, y) && onCanvas(x, y)) return { x, y }
      }
    }
    return null
  })()`)
  ok(spot !== null && typeof spot.x === 'number', '画布上有空白可以点')
  return spot
}

/** 用文本工具点一下。属性面板会跟着打开,所以落点在选中工具之后再找。 */
async function placeText(ctx, text, nudge = { x: 0, y: 0 }) {
  await clickTool(ctx, 'text')
  await sleep(200)
  const spot = await clearSpot(ctx)
  const at = { x: spot.x + nudge.x, y: spot.y + nudge.y }
  ok(
    await ctx.cdp.eval(`(() => {
      const canvas = document.querySelector('canvas.excalidraw__canvas.interactive')
      return document.elementFromPoint(${at.x}, ${at.y}) === canvas
    })()`),
    '文字落在画布上'
  )
  await ctx.cdp.click(at.x, at.y)
  await ctx.cdp.waitFor(`document.querySelector('textarea.excalidraw-wysiwyg') !== null`, {
    timeout: 5000,
    message: '文本工具点出就地编辑框'
  })
  const editor = await ctx.cdp.json(`(() => {
    const el = document.querySelector('textarea.excalidraw-wysiwyg')
    const rect = el.getBoundingClientRect()
    return { x: rect.x + 2, y: rect.y + rect.height / 2 }
  })()`)
  await ctx.cdp.click(editor.x, editor.y)
  await ctx.cdp.type(text)
  eq(
    await ctx.cdp.eval(`document.querySelector('textarea.excalidraw-wysiwyg')?.value`),
    text,
    '字写在画布上的编辑框里'
  )
  await ctx.press('Escape')
  await ctx.cdp.waitFor(`document.querySelector('textarea.excalidraw-wysiwyg') === null`, {
    timeout: 5000,
    message: 'Escape 收起文字编辑'
  })
  return { x: at.x + 12, y: at.y + 8 }
}

/** 字写在画布上,不在 DOM 文本里。双击落点再进编辑,才能读到字。 */
async function readTextAt(ctx, spot) {
  await clickTool(ctx, 'selection')
  await ctx.cdp.mouse('mousePressed', spot.x, spot.y, { buttons: 1, clickCount: 1 })
  await ctx.cdp.mouse('mouseReleased', spot.x, spot.y, { buttons: 0, clickCount: 1 })
  await ctx.cdp.mouse('mousePressed', spot.x, spot.y, { buttons: 1, clickCount: 2 })
  await ctx.cdp.mouse('mouseReleased', spot.x, spot.y, { buttons: 0, clickCount: 2 })
  await ctx.cdp.waitFor(`document.querySelector('textarea.excalidraw-wysiwyg') !== null`, {
    timeout: 5000,
    message: '双击文字进入编辑'
  })
  const value = await ctx.cdp.eval(`document.querySelector('textarea.excalidraw-wysiwyg')?.value`)
  await ctx.press('Escape')
  await ctx.cdp.waitFor(`document.querySelector('textarea.excalidraw-wysiwyg') === null`, {
    timeout: 5000,
    message: '读完文字后收起编辑'
  })
  return value
}

/** 用矩形工具在画面中部拖出一块。默认描边是黑的,点小地图后会移到中间。 */
async function drawRectangle(ctx) {
  await clickTool(ctx, 'rectangle')
  await sleep(200)
  const board = await ctx.cdp.json(`(() => {
    const box = document.querySelector('.canvas-board')?.getBoundingClientRect()
    return box === undefined ? null : { left: box.left, right: box.right, top: box.top, height: box.height }
  })()`)
  ok(board !== null, '画布还在')
  // 靠右,躲开选中后面打开的属性面板。离画面中心远一些,点小地图后才看得出移动。
  const from = { x: board.right - 260, y: board.top + board.height * 0.3 }
  ok(
    await ctx.cdp.eval(
      `document.elementFromPoint(${from.x}, ${from.y}) === document.querySelector('canvas.excalidraw__canvas.interactive')`
    ),
    '矩形落在画面右侧的空白上'
  )
  await ctx.cdp.mouse('mousePressed', from.x, from.y, { buttons: 1 })
  await ctx.cdp.mouse('mouseMoved', from.x + 120, from.y + 80, { buttons: 1 })
  await ctx.cdp.mouse('mouseReleased', from.x + 120, from.y + 80, { buttons: 0 })
}

/**
 * 小地图上内容缩略图的中心,并确认它落在视口框外 —— 点那里是平移,不是拖框。
 * `data-view` / `data-content` 都是小地图逻辑坐标(180×120),由组件绘制时写入。
 */
async function minimapContentPoint(ctx) {
  const point = await ctx.cdp.json(`(() => {
    const map = document.querySelector('.canvas-minimap-map')
    if (map === null) return null
    const parse = (name) => (map.dataset[name] ?? '').split(',').map(Number)
    const view = parse('view')
    const content = parse('content')
    if (content.length !== 4 || content.some((value) => !Number.isFinite(value))) return null
    const [x, y, width, height] = content
    const cx = x + width / 2
    const cy = y + height / 2
    if (view.length === 4) {
      const [vx, vy, vw, vh] = view
      if (cx >= vx && cx <= vx + vw && cy >= vy && cy <= vy + vh) return null
    }
    const box = map.getBoundingClientRect()
    return { x: box.left + (cx / 180) * box.width, y: box.top + (cy / 120) * box.height }
  })()`)
  ok(point !== null && typeof point.x === 'number', '小地图上找得到视口框外的内容缩略图')
  return point
}

/** 缩略图区域里和角落底色不同的像素数:证明画上去的是白板内容,不是一块纯色板。 */
async function minimapContentPixels(ctx) {
  return await ctx.cdp.json(`(() => {
    const map = document.querySelector('.canvas-minimap-map')
    if (map === null) return null
    const content = (map.dataset.content ?? '').split(',').map(Number)
    if (content.length !== 4 || content.some((value) => !Number.isFinite(value))) return null
    const context = map.getContext('2d')
    const dpr = map.width / 180
    const [x, y, width, height] = content
    const x0 = Math.max(0, Math.floor(x * dpr))
    const y0 = Math.max(0, Math.floor(y * dpr))
    const w = Math.min(map.width - x0, Math.ceil(width * dpr))
    const h = Math.min(map.height - y0, Math.ceil(height * dpr))
    if (w <= 0 || h <= 0) return null
    const pixels = context.getImageData(x0, y0, w, h).data
    const corner = context.getImageData(1, 1, 1, 1).data
    let different = 0
    for (let i = 0; i < pixels.length; i += 4) {
      const delta = Math.max(
        Math.abs(pixels[i] - corner[0]),
        Math.abs(pixels[i + 1] - corner[1]),
        Math.abs(pixels[i + 2] - corner[2])
      )
      if (delta > 50) different += 1
    }
    return { total: w * h, different }
  })()`)
}

/**
 * 每块嵌入卡片在小地图上的像素统计。场景矩形经 `data-embeds.bounds` +
 * `data-content` 线性换算到地图逻辑坐标,再按 `canvas.width/180` 换到设备像素。
 * `pixels` 取卡片内部区域(避开边框),`full` 覆盖整块卡片(类型色条在边缘)。
 * 笔记正文只画在卡片顶部一小条里,20% 内缩会把字整段裁掉,所以笔记卡只内缩 6%。
 */
async function minimapEmbedPixels(ctx) {
  return await ctx.cdp.json(`(() => {
    const map = document.querySelector('.canvas-minimap-map')
    if (map === null) return null
    let data
    try { data = JSON.parse(map.dataset.embeds || '{}') } catch { return null }
    if (!Array.isArray(data.bounds) || !Array.isArray(data.cards)) return null
    const content = (map.dataset.content ?? '').split(',').map(Number)
    if (content.length !== 4 || content.some((value) => !Number.isFinite(value))) return null
    const [bx0, by0, bx1, by1] = data.bounds
    const [cx, cy, cw, ch] = content
    if (!(bx1 > bx0) || !(by1 > by0)) return null
    const dpr = map.width / 180
    const context = map.getContext('2d')
    const stats = (rect, inset) => {
      const [x, y, w, h] = rect
      const mx = cx + ((x - bx0) / (bx1 - bx0)) * cw
      const my = cy + ((y - by0) / (by1 - by0)) * ch
      const mw = (w / (bx1 - bx0)) * cw
      const mh = (h / (by1 - by0)) * ch
      const x0 = Math.max(0, Math.floor((mx + mw * inset) * dpr))
      const y0 = Math.max(0, Math.floor((my + mh * inset) * dpr))
      const x1 = Math.min(map.width, Math.ceil((mx + mw * (1 - inset)) * dpr))
      const y1 = Math.min(map.height, Math.ceil((my + mh * (1 - inset)) * dpr))
      if (x1 <= x0 || y1 <= y0) return null
      const pixels = context.getImageData(x0, y0, x1 - x0, y1 - y0).data
      let red = 0
      let dark = 0
      let blue = 0
      let cyan = 0
      let ink = 0
      let colored = 0
      for (let i = 0; i < pixels.length; i += 4) {
        const r = pixels[i]
        const g = pixels[i + 1]
        const b = pixels[i + 2]
        if (r > 150 && g < 110 && b < 110) red += 1
        if (r < 100 && g < 100 && b < 100) dark += 1
        if (b > 190 && b - r > 15 && g > 150) blue += 1
        if (r < 140 && g > 120 && b > 140) cyan += 1
        if (Math.max(r, g, b) < 165) ink += 1
        // 深色主题下子白板导出会走 invert+hue-rotate,#a5d8ff 不再是浅蓝,
        // 但仍带明显色相;用它证明画的是子画布而不是一块灰底。
        if (Math.max(r, g, b) - Math.min(r, g, b) > 18) colored += 1
      }
      return { total: pixels.length / 4, red, dark, blue, cyan, ink, colored }
    }
    return {
      status: map.dataset.embedsStatus,
      bounds: data.bounds,
      cards: data.cards.map((card) => ({
        id: card.id,
        kind: card.kind,
        mode: card.mode,
        content: card.content,
        rect: card.rect,
        pixels: stats(card.rect, card.kind === 'note' ? 0.06 : 0.2),
        full: stats(card.rect, 0)
      }))
    }
  })()`)
}

/** 画面上矩形描边的外接矩形。默认描边接近黑色,背景是白的。 */
async function rectangleOnBoard(ctx) {
  const seen = await ctx.cdp.json(`(() => {
    const canvas = document.querySelector('.canvas-board canvas.excalidraw__canvas.static')
    const board = document.querySelector('.canvas-board')?.getBoundingClientRect()
    if (canvas === null || board === undefined || canvas.width === 0) return null
    const context = canvas.getContext('2d')
    if (context === null) return null
    const scale = canvas.width / board.width
    const step = Math.max(1, Math.round(scale * 4))
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data
    // 只看画面中部。上面是工具栏,左下是缩放按钮,右下是小地图,都有深色。
    const x0 = Math.floor(canvas.width * 0.28)
    const x1 = Math.floor(canvas.width * 0.96)
    const y0 = Math.floor(canvas.height * 0.18)
    const y1 = Math.floor(canvas.height * 0.72)
    let minX = canvas.width
    let minY = canvas.height
    let maxX = 0
    let maxY = 0
    let found = false
    for (let y = y0; y < y1; y += step) {
      for (let x = x0; x < x1; x += step) {
        const at = (y * canvas.width + x) * 4
        if (pixels[at] > 80 || pixels[at + 1] > 80 || pixels[at + 2] > 80 || pixels[at + 3] < 200) continue
        found = true
        minX = Math.min(minX, x)
        minY = Math.min(minY, y)
        maxX = Math.max(maxX, x)
        maxY = Math.max(maxY, y)
      }
    }
    if (!found) return null
    return {
      x: board.left + minX / scale,
      y: board.top + minY / scale,
      width: (maxX - minX) / scale,
      height: (maxY - minY) / scale
    }
  })()`)
  ok(seen !== null && seen.width > 20, '画面上找得到矩形描边')
  return seen
}

/** 小地图上的相对位置换成屏幕坐标。0 在左上,1 在右下。 */
async function mapPoint(ctx, xRatio, yRatio) {
  const point = await ctx.cdp.json(`(() => {
    const map = document.querySelector('.canvas-minimap-map')
    if (map === null) return null
    const box = map.getBoundingClientRect()
    return { x: box.left + box.width * ${xRatio}, y: box.top + box.height * ${yRatio} }
  })()`)
  ok(point !== null && typeof point.x === 'number', '小地图还在,能取到落点')
  return point
}

async function zoomPercent(ctx) {
  const percent = Number(
    await ctx.cdp.eval(
      `document.querySelector('.reset-zoom-button')?.textContent?.replace('%', '').trim()`
    )
  )
  ok(Number.isFinite(percent) && percent > 0, '缩放按钮上有百分比')
  return percent
}

function liveElements(scene) {
  return (scene.elements ?? []).filter((element) => element.isDeleted !== true)
}

/**
 * 右下角两个按钮的落点。两个都是我们自己的按钮:帮助按钮是地图开关的右邻,
 * 两个都贴白板右缘:帮助按钮右缘 = 白板右缘 - 1rem,开关右缘 = 帮助按钮左缘 - 8px,
 * 底边对齐。`frames` > 0 时逐帧采样,返回违例帧(空数组才算过),打开瞬间的抖动也能抓到。
 */
async function sampleFooterAnchor(ctx, frames = 1) {
  // 页面里先 JSON.stringify 再让 eval 等这个 Promise:cdp.json 会把表达式直接 stringify,
  // 套在 Promise 上只会得到 {}。
  const raw = await ctx.cdp.eval(`(async () => {
    const bad = []
    const check = (when) => {
      const board = document.querySelector('.canvas-board')
      const help = document.querySelector('.canvas-help-toggle')
      const toggle = document.querySelector('.canvas-minimap-toggle')
      if (board === null || help === null || toggle === null) {
        bad.push(when + ':右下角按钮不在')
        return
      }
      const b = board.getBoundingClientRect()
      const h = help.getBoundingClientRect()
      const t = toggle.getBoundingClientRect()
      const inset = b.right - h.right
      const gap = h.left - t.right
      if (Math.abs(inset - 16) > 2) {
        bad.push(when + ':帮助按钮右缘离白板右缘 ' + inset.toFixed(1) + 'px(应为 16)')
        return
      }
      if (gap < 4 || gap > 16) {
        bad.push(when + ':开关与帮助按钮间距 ' + gap.toFixed(1) + 'px(应为 8)')
        return
      }
      if (Math.abs(t.bottom - h.bottom) > 2) {
        bad.push(when + ':开关与帮助按钮底边差 ' + (t.bottom - h.bottom).toFixed(1) + 'px')
        return
      }
      if (h.left < b.left || h.right > b.right || t.left < b.left) {
        bad.push(when + ':按钮跑出白板')
      }
    }
    check('当前')
    for (let i = 0; i < ${frames}; i += 1) {
      await new Promise((resolve) => requestAnimationFrame(resolve))
      check('第 ' + i + ' 帧')
      if (bad.length > 0) break
    }
    return JSON.stringify(bad)
  })()`)
  return JSON.parse(raw)
}

/**
 * 白板根节点和画布的几何关系。白板布局变化(目录树收起、导航折叠、窗口改尺寸)之后,
 * `.excalidraw` 必须还在原点、画布必须和白板同宽同高、工具栏居中。
 * 改前这里会横向滚走:聚焦的网页嵌入 iframe 被「滚进可视区」,整块画布跟着左移,
 * 右边露出一条白板底色 —— 用户看到的就是「内容越过右缘、布局错乱」。
 */
async function boardGeometry(ctx) {
  return ctx.cdp.json(`(() => {
    const board = document.querySelector('.canvas-board')
    const root = document.querySelector('.canvas-board > .excalidraw')
    const canvas = document.querySelector(
      '.canvas-board > .excalidraw > canvas.excalidraw__canvas.interactive'
    )
    const bar = document.querySelector('.canvas-board .App-toolbar')
    if (board === null || root === null || canvas === null || bar === null) return null
    const b = board.getBoundingClientRect()
    const c = canvas.getBoundingClientRect()
    const t = bar.getBoundingClientRect()
    return {
      innerWidth: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      boardLeft: b.left,
      boardRight: b.right,
      boardWidth: b.width,
      boardHeight: b.height,
      canvasLeft: c.left,
      canvasRight: c.right,
      canvasWidth: c.width,
      canvasHeight: c.height,
      toolbarCenter: t.left + t.width / 2,
      boardCenter: b.left + b.width / 2,
      rootScroll: [root.scrollLeft, root.scrollTop]
    }
  })()`)
}

/** 轮询到画布跟上白板尺寸,返回最后一次量到的几何(超时也返回,交给断言描述差在哪)。 */
async function waitCanvasTracksBoard(ctx, timeout = 3000) {
  const deadline = Date.now() + timeout
  let last = null
  while (Date.now() < deadline) {
    last = await boardGeometry(ctx)
    if (last !== null && Math.abs(last.canvasWidth - last.boardWidth) <= 1) return last
    await sleep(80)
  }
  return last
}

/**
 * 布局变化(导航折叠 / 目录树收起 / 窗口拉伸)之后量几何。不能画布一追上就量:
 * 白板变宽会让 Excalidraw 补挂原本在视口外的网页卡片,卡片里的页面加载完还会抢一次焦点,
 * 浏览器若要把那张 iframe 滚进可视区,就发生在这一两百毫秒里。
 * 所以等「白板宽度和根节点滚动位置连着几次采样都没变」再返回;至少待满 `minimum`,
 * 给挂载 + 页面脚本留出时间。
 */
async function settleBoardAfterLayout(ctx, { minimum = 1200, timeout = 3500 } = {}) {
  const start = Date.now()
  const deadline = start + timeout
  let previous = null
  let stable = 0
  let last = null
  while (Date.now() < deadline) {
    const geometry = await boardGeometry(ctx)
    if (geometry !== null) {
      last = geometry
      const key = [
        Math.round(geometry.boardLeft),
        Math.round(geometry.boardWidth),
        ...geometry.rootScroll
      ].join('/')
      stable = key === previous ? stable + 1 : 0
      previous = key
      if (stable >= 3 && Date.now() - start >= minimum) return geometry
    }
    await sleep(100)
  }
  return last
}

/**
 * 布局变化之后:根节点没被滚走、画布填满白板、工具栏没有跟着整体左移、整页不横向溢出。
 * 工具栏本来就不正对白板中心(右侧还留着素材库那一档,偏移量随白板宽度在几十像素内浮动),
 * 但根节点一旦被滚走就是整块左移近三百像素 —— 用宽容差就能把这两种情况分开。
 */
function assertBoardGeometry(geometry, when) {
  ok(geometry !== null, `${when}:白板、画布和工具栏都还在`)
  eq(geometry.rootScroll, [0, 0], `${when}:白板根节点没有被滚走(scrollLeft/scrollTop)`)
  ok(
    Math.abs(geometry.canvasLeft - geometry.boardLeft) <= 1 &&
      Math.abs(geometry.canvasWidth - geometry.boardWidth) <= 1,
    `${when}:画布填满白板(画布 ${Math.round(geometry.canvasLeft)}..${Math.round(
      geometry.canvasRight
    )} / 白板 ${Math.round(geometry.boardLeft)}..${Math.round(geometry.boardRight)})`
  )
  ok(
    Math.abs(geometry.canvasHeight - geometry.boardHeight) <= 1,
    `${when}:画布高度等于白板高度(画布 ${Math.round(geometry.canvasHeight)} / 白板 ${Math.round(
      geometry.boardHeight
    )})`
  )
  const toolbarOffset = geometry.toolbarCenter - geometry.boardCenter
  ok(
    Math.abs(toolbarOffset) <= 120,
    `${when}:工具栏没有跟着根节点整体左移(工具栏中心 ${Math.round(
      geometry.toolbarCenter
    )} / 白板中心 ${Math.round(geometry.boardCenter)},偏移 ${toolbarOffset.toFixed(1)}px)`
  )
  eq(geometry.scrollWidth, geometry.innerWidth, `${when}:整页没有横向溢出`)
  ok(
    Math.abs(geometry.boardRight - geometry.innerWidth) <= 1,
    `${when}:白板右缘仍是窗口右缘(白板 ${Math.round(
      geometry.boardRight
    )}px / 窗口 ${geometry.innerWidth}px)`
  )
}

/** 等到落盘场景满足条件。拖放的写入是异步的,不能在松手后立刻读。 */
async function waitForScene(ctx, rel, ready) {
  const deadline = Date.now() + 8000
  let last = ''
  while (Date.now() < deadline) {
    last = readFileSync(absPath(ctx, rel), 'utf8')
    try {
      const scene = JSON.parse(last)
      if (ready(scene)) return scene
    } catch {
      // 写入还没结束
    }
    await sleep(100)
  }
  throw new Error(`场景没有变成预期的样子:${rel} ${last.slice(0, 180)}`)
}

/** 把本地文件拖到画布空白处。场景和素材库必须带真实路径,选择器才会读到文件。 */
async function dropOnCanvas(ctx, paths) {
  const spot = await clearSpot(ctx)
  await ctx.prepareFileDrag(paths)
  await ctx.cdp.eval(`(() => {
    const canvas = document.querySelector('.canvas-board canvas.excalidraw__canvas.interactive')
    const dt = window.__e2eFileTransfer
    if (canvas === null || !(dt instanceof DataTransfer)) return false
    const init = { bubbles: true, cancelable: true, clientX: ${spot.x}, clientY: ${spot.y}, dataTransfer: dt }
    canvas.dispatchEvent(new DragEvent('dragenter', init))
    canvas.dispatchEvent(new DragEvent('dragover', init))
    canvas.dispatchEvent(new DragEvent('drop', init))
    return true
  })()`)
}

/** 一份只有一段文本的 docx。卡片要把这段字画出来。 */
async function makeDocx(text) {
  const zip = new JSZip()
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '</Types>'
  )
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      '</Relationships>'
  )
  zip.file(
    'word/document.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      `<w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p><w:sectPr/></w:body></w:document>`
  )
  return Buffer.from(await zip.generateAsync({ type: 'nodebuffer' }))
}

/** 两张工作表。卡片里要能点到第二张。 */
async function makeXlsx() {
  const workbook = new ExcelJS.Workbook()
  workbook.addWorksheet('数据').getCell('A1').value = '第一表'
  workbook.addWorksheet('第二表').getCell('A1').value = '另一张表'
  return Buffer.from(await workbook.xlsx.writeBuffer())
}

/** 一份只有一个文本条目的 zip。 */
async function makeZip(name, text) {
  const zip = new JSZip()
  zip.file(name, text)
  return Buffer.from(await zip.generateAsync({ type: 'nodebuffer' }))
}

/** 一个三角面。模型查看器要能画出自己的画布。 */
const STL_ASCII = [
  'solid e2e',
  'facet normal 0 0 1',
  'outer loop',
  'vertex 0 0 0',
  'vertex 1 0 0',
  'vertex 0 1 0',
  'endloop',
  'endfacet',
  'endsolid e2e'
].join('\n')

/** 四帧黑白的 H.264。卡片要能挂上带控件的 video,并且不自己开始播。 */
const MP4_TINY = Buffer.from(
  'AAAAHGZ0eXBtcDQyAAAAAWlzb21tcDQxbXA0MgAAAAFtZGF0AAAAAAAAAOQAAAA1BgUtR1ZK3FxMQz+U78URPNFDqAEAAAMAAQMAAAMAAQIAAeYACwAAAwAAAwAACFIMA5ErAYAAAAA5JbggH94I5Uz/n/9jf/JtF0gAh/2tp4akvq+1cKjJBcxGF+opkpW1SxvPfAAAK6hlS3gCyc+KDxIwAAAAHiHhDF/Eku94VQKkgu1okfxkMzyMiyZn4AASJVpZ0AAAABohqIKEv5xU+3GaET774o7QvEhEHKAATt5m6gAAABoBqMGP/6fK15GVOBRAUfGIojZKp6AAKVLFFwAAAv5tb292AAAAbG12aGQAAAAA5xvXIOcb1yEAAAJYAAAA8AABAAABAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAACinRyYWsAAABcdGtoZAAAAAHnG9ch5xvXIQAAAAEAAAAAAAAA8AAAAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAQAAAAEAAAAAAACRlZHRzAAAAHGVsc3QAAAAAAAAAAQAAAPAAAAB4AAEAAAAAAgJtZGlhAAAAIG1kaGQAAAAA5xvXIecb1yEAAAJYAAAA8FXEAAAAAAAxaGRscgAAAAAAAAAAdmlkZQAAAAAAAAAAAAAAAENvcmUgTWVkaWEgVmlkZW8AAAABqW1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAWlzdGJsAAAAoXN0c2QAAAAAAAAAAQAAAJFhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAEAAQABIAAAASAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGP//AAAAJ2F2Y0MBZAAL/+EADCdkAAusVlDDeBBhFAEABCjuPLD9+PgAAAAACmZpZWwBAAAAAApjaHJtAAAAAAAYc3R0cwAAAAAAAAABAAAABAAAADwAAAAwY3R0cwAAAAAAAAAEAAAAAQAAAHgAAAABAAAA8AAAAAEAAAB4AAAAAQAAAAAAAAAUc3RzcwAAAAAAAAABAAAAAQAAABBzZHRwAAAAACAQEBgAAAAcc3RzYwAAAAAAAAABAAAAAQAAAAQAAAABAAAAJHN0c3oAAAAAAAAAAAAAAAQAAAB2AAAAIgAAAB4AAAAeAAAAFHN0Y28AAAAAAAAAAQAAACw=',
  'base64'
)

/** 一块带外部文件记录的嵌入。link 只放文件名,路径在 customData 里。 */
function externalScene(fileName, embed) {
  return JSON.stringify({
    type: 'excalidraw',
    version: 2,
    source: 'https://excalidraw.com',
    elements: [
      {
        type: 'embeddable',
        id: 'embed-1',
        x: 0,
        y: 0,
        width: 720,
        height: 480,
        link: `launcher-note://file/${encodeURIComponent(fileName)}`,
        strokeColor: 'transparent',
        backgroundColor: 'transparent',
        isDeleted: false,
        customData: { embed }
      }
    ],
    appState: {},
    files: {}
  })
}

/** 一块指向库内笔记 / 文件的嵌入。link 是可读路径,真实引用在 customData.launcher。 */
function internalEmbedScene(refs) {
  return JSON.stringify({
    type: 'excalidraw',
    version: 2,
    source: 'e2e',
    elements: refs.map((entry, index) => ({
      type: 'embeddable',
      id: `embed-${index + 1}`,
      x: index * 420,
      // 起点贴着画布顶边会被 Excalidraw 顶部工具条压住,往下让出一段。
      y: 160,
      width: 360,
      height: 240,
      link: entry.kind === 'note' ? `${entry.id}.md` : entry.path,
      strokeColor: 'transparent',
      backgroundColor: 'transparent',
      isDeleted: false,
      customData: { launcher: entry }
    })),
    appState: {},
    files: {}
  })
}

/** 小地图用例:2×3 排布的大嵌入卡片,缩略图里每块都够大,颜色/文字能被读到。 */
function minimapEmbedScene(refs) {
  return JSON.stringify({
    type: 'excalidraw',
    version: 2,
    source: 'e2e',
    elements: refs.map((entry, index) => ({
      type: 'embeddable',
      id: `mini-embed-${index + 1}`,
      x: (index % 3) * 780,
      y: Math.floor(index / 3) * 560,
      width: 720,
      height: 520,
      link:
        entry.kind === 'note'
          ? `${entry.id}.md`
          : entry.kind === 'file'
            ? entry.path
            : entry.url,
      strokeColor: 'transparent',
      backgroundColor: 'transparent',
      isDeleted: false,
      customData: { launcher: entry }
    })),
    appState: {},
    files: {}
  })
}

/** 一份能导出的子白板:一块矩形 + 一行字。restore 会补齐缺的字段。 */
function childBoardScene(text) {
  return JSON.stringify({
    type: 'excalidraw',
    version: 2,
    source: 'e2e',
    elements: [
      {
        type: 'rectangle',
        id: 'child-rect',
        x: 0,
        y: 0,
        width: 220,
        height: 130,
        angle: 0,
        strokeColor: '#1e1e1e',
        backgroundColor: '#a5d8ff',
        fillStyle: 'solid',
        strokeWidth: 2,
        strokeStyle: 'solid',
        roughness: 1,
        opacity: 100,
        groupIds: [],
        frameId: null,
        roundness: null,
        seed: 1,
        version: 1,
        versionNonce: 1,
        isDeleted: false,
        boundElements: [],
        updated: 1,
        link: null,
        locked: false
      },
      {
        type: 'text',
        id: 'child-text',
        x: 40,
        y: 160,
        width: 140,
        height: 25,
        angle: 0,
        strokeColor: '#1e1e1e',
        backgroundColor: 'transparent',
        fillStyle: 'solid',
        strokeWidth: 2,
        strokeStyle: 'solid',
        roughness: 1,
        opacity: 100,
        groupIds: [],
        frameId: null,
        roundness: null,
        seed: 2,
        version: 1,
        versionNonce: 2,
        isDeleted: false,
        boundElements: [],
        updated: 1,
        link: null,
        locked: false,
        text,
        originalText: text,
        fontSize: 20,
        fontFamily: 1,
        textAlign: 'left',
        verticalAlign: 'top',
        containerId: null,
        lineHeight: 1.25
      }
    ],
    appState: { viewBackgroundColor: '#ffffff' },
    files: {}
  })
}

/**
 * 带嵌入的子白板:矩形和一行字之外,再放一张库内图片卡片和一块更深的白板卡片。
 * 外层卡片里要看到图片的真实内容;更深那块退回静态 SVG,不再挂第二个画布。
 */
function richChildBoardScene(text, imagePath, grandPath) {
  const scene = JSON.parse(childBoardScene(text))
  scene.elements.push(
    {
      type: 'embeddable',
      id: 'child-image',
      x: 40,
      y: 220,
      width: 240,
      height: 160,
      link: imagePath,
      strokeColor: 'transparent',
      backgroundColor: 'transparent',
      isDeleted: false,
      customData: { launcher: { kind: 'file', path: imagePath } }
    },
    {
      type: 'embeddable',
      id: 'child-board',
      x: 340,
      y: 0,
      width: 360,
      height: 240,
      link: grandPath,
      strokeColor: 'transparent',
      backgroundColor: 'transparent',
      isDeleted: false,
      customData: { launcher: { kind: 'file', path: grandPath } }
    }
  )
  return JSON.stringify(scene)
}

/** 直接写一份「嵌着某块白板」的场景,状态用例不用每次走选择器。 */
function boardEmbedScene(link) {
  return JSON.stringify({
    type: 'excalidraw',
    version: 2,
    source: 'e2e',
    elements: [
      {
        type: 'embeddable',
        id: 'embed-board-1',
        x: 80,
        y: 80,
        width: 360,
        height: 240,
        link,
        strokeColor: 'transparent',
        backgroundColor: 'transparent',
        isDeleted: false,
        customData: { launcher: { kind: 'file', path: link } }
      }
    ],
    appState: {},
    files: {}
  })
}

/**
 * 一大块越过白板右缘的网页嵌入。用来排除「内容比白板宽导致布局被挤」这个猜想:
 * 卡片可以跑到白板外(白板自己 overflow:hidden),但整页不该横向溢出,
 * 白板右缘和 UI 层宽度也不该跟着变。左边压在白板里,Excalidraw 才会挂这块嵌入。
 */
function wideWebBoardScene() {
  const url = 'https://example.invalid/'
  return JSON.stringify({
    type: 'excalidraw',
    version: 2,
    source: 'e2e',
    elements: [
      {
        type: 'embeddable',
        id: 'wide-web-1',
        x: 300,
        y: 120,
        width: 900,
        height: 520,
        link: url,
        strokeColor: 'transparent',
        backgroundColor: 'transparent',
        isDeleted: false,
        customData: { launcher: { kind: 'web', url } }
      }
    ],
    appState: {},
    files: {}
  })
}

/**
 * 一个「自己抢焦点」的网页:加载完把光标放进输入框,真实站点里很常见(搜索框)。
 * 用例不能依赖外网,所以本地起一个小服务器按需提供它。
 * 故意晚 300ms 再 focus:卡片是在白板变宽的布局变化里挂上的,
 * 焦点落在刚挂上、位置还没摆好的 iframe 上,浏览器就会去滚它最近的滚动祖先。
 */
async function startFocusStealingSite() {
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(
      '<!doctype html><meta charset="utf-8"><body><input id="focus-target"><p>e2e</p>' +
        '<script>setTimeout(() => document.getElementById("focus-target").focus(), 300)</script>' +
        '</body>'
    )
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.()
        server.close(resolve)
      })
  }
}

/**
 * 用户那块「布局错乱」白板的复刻:几张网页卡片横跨白板右缘,根节点因此有横向溢出。
 * 一折叠导航 / 收起目录树,白板变宽,原本在视口外的那张卡片会被挂上并抢焦点 ——
 * 改前浏览器为了把它的 iframe 滚进可视区,会把 `.excalidraw` 横向滚走,
 * 画布、工具栏一起左移,右缘露出白板底色。坐标来自用户那块白板。
 */
function focusStealingBoardScene(siteUrl) {
  const card = (id, x, y, width, height) => ({
    type: 'embeddable',
    id,
    x,
    y,
    width,
    height,
    link: siteUrl,
    strokeColor: 'transparent',
    backgroundColor: 'transparent',
    isDeleted: false,
    customData: { launcher: { kind: 'web', url: siteUrl } }
  })
  return JSON.stringify({
    type: 'excalidraw',
    version: 2,
    source: 'e2e',
    elements: [
      card('web-a', 270.43, 199.86, 360, 240),
      card('web-b', 458.58, -137.99, 671.08, 428.87),
      card('web-c', 396.9, 351.78, 360, 240),
      card('web-d', 272.94, -79.84, 555.57, 375.42),
      card('web-e', 845.18, 341.28, 320.14, 278.44)
    ],
    appState: { viewBackgroundColor: '#ffffff' },
    files: {}
  })
}

/** 从「更多工具 → 嵌入」选一份库外文件。选择框被换成直接填路径。 */
async function embedLocalFile(ctx, name, abs, kind = 'computer') {
  await openEmbedPicker(ctx)
  await ctx.cdp.eval(`(() => {
    const proto = HTMLInputElement.prototype
    if (proto.__embedClick) return
    const click = proto.click
    proto.click = function () {
      if (this.type === 'file') return
      return click.call(this)
    }
    proto.__embedClick = true
  })()`)
  await pointerClick(ctx, `[data-embed-kind="${kind}"]`)
  const inputId = await ctx.cdp.evalHandle(
    `document.querySelector('.canvas-embed-picker-file')`
  )
  ok(inputId !== null && inputId !== undefined, '嵌入用的文件框在')
  await ctx.cdp.send('DOM.setFileInputFiles', { files: [abs], objectId: inputId })
  await ctx.cdp.send('Runtime.releaseObject', { objectId: inputId }).catch(() => {})
  await ctx.cdp.waitFor(
    `document.querySelector(${JSON.stringify(`[data-embed-label="${name}"]`)}) !== null`,
    { timeout: 15_000, message: `卡片出现:${name}` }
  )
}

/**
 * 把指定文件的那张卡片滚到视口中间,返回它的中心。多块卡片叠着时靠文件名区分。
 * atTop:点卡片顶边而不是中心——后放的卡片会向下错开 48px 盖住前一张的中间,
 * 顶边那一窄条只有自己,点下去不会选到上面那张。
 */
async function cardCenter(ctx, name, atTop = false) {
  const sel = `[data-embed-label=${JSON.stringify(name)}]`
  const spot = await ctx.cdp.json(`(() => {
    const card = document.querySelector(${JSON.stringify(sel)})
    if (card === null) return null
    card.scrollIntoView({ block: 'center', inline: 'center' })
    const box = card.getBoundingClientRect()
    return {
      x: box.left + box.width / 2,
      y: ${atTop ? 'box.top + 16' : 'box.top + box.height / 2'},
      active: card.dataset.embedActive === 'true',
      events: getComputedStyle(card).pointerEvents
    }
  })()`)
  ok(spot !== null, `找到卡片:${name}`)
  return spot
}

/** 这张白板上只有刚嵌进去的一块,并且还没打包。 */
async function assertSingleEmbed(ctx, rel, name) {
  const scene = await waitForScene(
    ctx,
    rel,
    (next) => liveElements(next).filter((element) => element.type === 'embeddable').length === 1
  )
  const embed = liveElements(scene).find((element) => element.type === 'embeddable')
  eq(embed.customData?.embed?.project, '', `${name} 嵌入时不写项目路径`)
  ok(embed.customData?.embed?.source?.endsWith(name) === true, `${name} 记下的是这份源文件`)
}

/** 点一下进入交互。没点之前卡片不接指针,里面的按钮也点不到。 */
async function activateCard(ctx, name) {
  const before = await cardCenter(ctx, name)
  eq(before.events, 'none', `${name} 没点之前不接指针`)
  ok(before.active === false, `${name} 没点之前还不能交互`)
  await ctx.cdp.click(before.x, before.y)
  await ctx.cdp.waitFor(
    `document.querySelector(${JSON.stringify(`[data-embed-label="${name}"]`)})?.dataset.embedActive === 'true'`,
    { timeout: 5000, message: `${name} 点一下后可以交互` }
  )
}

/** 气泡里的角标是伪元素,textContent 读不到,读它计算后的 content。没有气泡时给 NOPOPUP。 */
async function popupBadge(ctx) {
  return ctx.cdp.eval(`(() => {
    const link = document.querySelector('.excalidraw-hyperlinkContainer-link')
    if (link === null) return 'NOPOPUP'
    return getComputedStyle(link, '::before').content
  })()`)
}

/**
 * 点卡片选中它。上一张卡片还在交互态时,第一下只退出交互,选中要再点一次。
 * 点完确认 data-embed-selected,避免下一句在旧选中上瞎等。
 */
async function clickCard(ctx, name) {
  const sel = `[data-embed-label=${JSON.stringify(name)}]`
  await ctx.cdp.waitFor(`document.querySelector(${JSON.stringify(sel)}) !== null`, {
    timeout: 10_000,
    message: `卡片挂上:${name}`
  })
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const spot = await cardCenter(ctx, name)
    await ctx.cdp.click(spot.x, spot.y)
    const selected = await ctx.cdp.eval(
      `document.querySelector(${JSON.stringify(sel)})?.dataset.embedSelected === 'true'`
    )
    if (selected === true) return
    await sleep(150)
  }
  ok(false, `点了三次都没选中卡片:${name}`)
}

/** 等某块白板重新挂上(返回来源白板后用它)。 */
async function waitBoardOpen(ctx, name) {
  await ctx.cdp.waitFor(
    `document.querySelector('.file-main .file-name')?.textContent === ${JSON.stringify(name)} &&
     document.querySelector('.canvas-board .excalidraw') !== null`,
    { timeout: 15_000, message: `回到白板:${name}` }
  )
}

/** 选中卡片、点右上角入口,进入它指向的文档。 */
async function openEmbeddedDoc(ctx, label, entrySelector) {
  await clickCard(ctx, label)
  await waitEntryShown(ctx, entrySelector, `${label} 选中后入口出现`)
  await pointerClick(ctx, entrySelector)
}

/** 等气泡里的角标变成期望值。'NOPOPUP' 表示连气泡都不该出现。 */
async function waitPopupBadge(ctx, content, message) {
  await ctx.cdp.waitFor(
    `(() => {
      const link = document.querySelector('.excalidraw-hyperlinkContainer-link')
      if (link === null) return ${JSON.stringify(content)} === 'NOPOPUP'
      return getComputedStyle(link, '::before').content === ${JSON.stringify(content)}
    })()`,
    { timeout: 5000, message }
  )
}

/**
 * 按卡片上的 data-embed-path 找到它,点一下进入交互。
 * 路径和「笔记 / 库内 / 库外」角标都长在 Excalidraw 的链接气泡里,卡片上不再另放。
 */
async function activateByPath(ctx, path, badge) {
  const sel = `[data-embed-path=${JSON.stringify(path)}]`
  const spot = await ctx.cdp.json(`(() => {
    const card = document.querySelector(${JSON.stringify(sel)})
    if (card === null) return null
    card.scrollIntoView({ block: 'center', inline: 'center' })
    const box = card.getBoundingClientRect()
    return {
      x: box.left + box.width / 2,
      y: box.top + box.height / 2,
      active: card.dataset.embedActive === 'true',
      stored: card.dataset.embedPath
    }
  })()`)
  ok(spot !== null, `找到卡片:${path}`)
  eq(spot.stored, path, `${path} 卡片记下路径`)
  ok(spot.active === false, `${path} 没点之前还不能交互`)
  eq(await popupBadge(ctx), 'NOPOPUP', `${path} 没点之前没有链接气泡`)
  await ctx.cdp.click(spot.x, spot.y)
  await ctx.cdp.waitFor(
    `document.querySelector(${JSON.stringify(sel)})?.dataset.embedActive === 'true'`,
    { timeout: 5000, message: `${path} 点一下后可以交互` }
  )
  await ctx.cdp.waitFor(
    `document.querySelector('.excalidraw-hyperlinkContainer-link')?.textContent === ${JSON.stringify(path)}`,
    { timeout: 5000, message: `${path} 链接气泡里显示这条路径` }
  )
  await ctx.cdp.waitFor(
    `(() => {
      const link = document.querySelector('.excalidraw-hyperlinkContainer-link')
      return link !== null
        && getComputedStyle(link, '::before').content === ${JSON.stringify(`"${badge}"`)}
    })()`,
    { timeout: 5000, message: `${path} 气泡里路径前写着「${badge}」` }
  )
  // 卡片里不再单独占一行路径(角标也只长在气泡上)。
  ok(
    await ctx.cdp.eval(
      `document.querySelector(${JSON.stringify(sel)})?.querySelector('.md-embed-url') === null`
    ),
    `${path} 卡片里不另占一行路径`
  )
}

/** 在 draw.io 的 iframe 里等一个条件成立,返回那个子目标。 */
async function waitDrawioFrame(ctx, predicate, message, timeout = 15_000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const handles = await ctx.cdp
      .attachFrame('launcher-drawio://', { timeout: 2000 })
      .catch(() => [])
    for (const frame of handles) {
      try {
        if ((await ctx.cdp.evalIn(frame.sessionId, predicate)) === true) return frame
      } catch {
        // 目标可能正在导航;继续试
      }
    }
    await sleep(120)
  }
  throw new Error(message)
}

export default [
  {
    id: 'canvas/create-and-text',
    area: 'canvas',
    title: '从目录建白板:行是 canvas,窗格是画布;文字写完离开再打开还在,画笔与缩放也落盘',
    tags: ['canvas', 'create', 'save'],
    async run(ctx) {
      await createCanvas(ctx, '第一张白板')
      eq(
        await ctx.cdp.eval(`document.querySelector('.file-main .cm-editor')`),
        null,
        '白板不进代码编辑器'
      )
      // 空文件打开不算改过。等一轮自动保存窗口,确认没有被写成空场景。
      await sleep(1200)
      eq(readFileSync(absPath(ctx, '第一张白板.excal'), 'utf8'), '', '新建出来仍是空文件')

      const row = await ctx.cdp.json(`(() => {
        const el = document.querySelector(${JSON.stringify(fileSelector('第一张白板.excal'))})
        const icon = el?.querySelector('.notes-file-icon')
        return { kind: el?.dataset.fileKind ?? null, icon: icon?.className ?? '' }
      })()`)
      eq(row?.kind, 'canvas', '文件行 data-file-kind 是 canvas')
      includes(row?.icon ?? '', 'fa-chalkboard', '白板行用黑板图标')

      const textAt = await placeText(ctx, '画布上的字')
      eq(await readTextAt(ctx, textAt), '画布上的字', '收笔后画布上还看得到这段字')
      await waitCanvasSaved(ctx)

      const saved = JSON.parse(readFileSync(absPath(ctx, '第一张白板.excal'), 'utf8'))
      eq(saved.type, 'excalidraw', '文件是 Excalidraw 场景')
      const textElement = liveElements(saved).find((element) => element.type === 'text')
      eq(textElement?.text, '画布上的字', '文字写进场景的 text 元素')

      // 离开再打开:点一篇笔记再点回来
      await ctx.cdp.eval(`document.querySelector('.notes-row[data-note-id]')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('.notes-title') !== null`, {
        timeout: 10_000,
        message: '切到一篇笔记'
      })
      await openCanvasFile(ctx, '第一张白板.excal')
      await ctx.cdp.waitFor(`document.querySelector('.canvas-board canvas.excalidraw__canvas.interactive') !== null`, {
        timeout: 10_000,
        message: '重新打开后画布挂上'
      })
      eq(await readTextAt(ctx, textAt), '画布上的字', '重新打开后字还在')

      await clickTool(ctx, 'freedraw')
      await sleep(200)
      const strokeAt = await clearSpot(ctx)
      const x = strokeAt.x
      const y = strokeAt.y
      await ctx.cdp.mouse('mousePressed', x, y, { buttons: 1 })
      await ctx.cdp.mouse('mouseMoved', x + 30, y + 16, { buttons: 1 })
      await ctx.cdp.mouse('mouseMoved', x + 60, y, { buttons: 1 })
      await ctx.cdp.mouse('mouseReleased', x + 60, y, { buttons: 0 })
      await waitCanvasSaved(ctx)
      const inked = JSON.parse(readFileSync(absPath(ctx, '第一张白板.excal'), 'utf8'))
      const stroke = liveElements(inked).find((element) => element.type === 'freedraw')
      ok(Array.isArray(stroke?.points) && stroke.points.length >= 2, '画笔写成 freedraw,至少两个点')

      await openCanvasFile(ctx, '第一张白板.excal')
      await ctx.cdp.waitFor(`document.querySelector('.canvas-board canvas.excalidraw__canvas.interactive') !== null`, {
        timeout: 10_000,
        message: '重开后画布挂上'
      })
      await sleep(400)
      const reopened = JSON.parse(readFileSync(absPath(ctx, '第一张白板.excal'), 'utf8'))
      ok(
        liveElements(reopened).some((element) => element.type === 'text' && element.text === '画布上的字'),
        '重开后文字还在文件里'
      )
      ok(
        liveElements(reopened).some((element) => element.type === 'freedraw'),
        '重开后画笔还在文件里'
      )

      const percentBefore = Number(
        await ctx.cdp.eval(
          `document.querySelector('.reset-zoom-button')?.textContent?.replace('%', '').trim()`
        )
      )
      ok(Number.isFinite(percentBefore) && percentBefore > 0, '缩放按钮上有百分比')
      // 顶到最大时放大不会变。顶格时改点缩小。
      const zoomIn = percentBefore < 200
      await ctx.cdp.eval(
        `document.querySelector(${JSON.stringify(zoomIn ? '.zoom-in-button' : '.zoom-out-button')})?.click()`
      )
      await ctx.cdp.waitFor(
        `(() => {
          const next = Number(document.querySelector('.reset-zoom-button')?.textContent?.replace('%', '').trim())
          return Number.isFinite(next) && (${zoomIn} ? next > ${percentBefore} : next < ${percentBefore})
        })()`,
        { timeout: 5000, message: '缩放按钮改变视口百分比' }
      )
    }
  },

  {
    id: 'canvas/delete',
    area: 'canvas',
    title: '两块文字分别用 Backspace 和 Delete 删掉,保存后没有未删除的元素',
    tags: ['canvas', 'delete'],
    async run(ctx) {
      await createCanvas(ctx, '删除板')
      const firstAt = await placeText(ctx, '第一块')
      const secondAt = await placeText(ctx, '第二块', { x: 0, y: 90 })
      eq(await readTextAt(ctx, firstAt), '第一块', '第一块文字在画布上')
      eq(await readTextAt(ctx, secondAt), '第二块', '第二块文字在画布上')

      await clickTool(ctx, 'selection')
      await ctx.cdp.click(firstAt.x, firstAt.y)
      await sleep(150)
      if (await ctx.cdp.eval(`document.querySelector('textarea.excalidraw-wysiwyg') !== null`)) {
        await ctx.press('Escape')
      }
      await ctx.cdp.eval(`document.querySelector('.excalidraw')?.focus()`)
      await ctx.press('Backspace')
      await sleep(200)
      await clickTool(ctx, 'selection')
      await ctx.cdp.click(secondAt.x, secondAt.y)
      await sleep(150)
      if (await ctx.cdp.eval(`document.querySelector('textarea.excalidraw-wysiwyg') !== null`)) {
        await ctx.press('Escape')
      }
      await ctx.cdp.eval(`document.querySelector('.excalidraw')?.focus()`)
      await ctx.press('Delete')
      await waitCanvasSaved(ctx)
      const saved = JSON.parse(readFileSync(absPath(ctx, '删除板.excal'), 'utf8'))
      eq(
        liveElements(saved).length,
        0,
        '保存后没有未删除的元素'
      )
    }
  },

  {
    id: 'canvas/invalid-json',
    area: 'canvas',
    title: '解不开的 .excalidraw 和旧的 JSON Canvas 都显示错误,文件字节不变',
    tags: ['canvas', 'error'],
    async run(ctx) {
      const broken = '{ 这不是 json'
      writeVaultFile(ctx, '坏掉.excalidraw', broken)
      await openCanvasFile(ctx, '坏掉.excalidraw')
      await ctx.cdp.waitFor(`document.querySelector('.canvas-error') !== null`, {
        timeout: 10_000,
        message: '坏文件显示解析错误'
      })
      eq(
        await ctx.cdp.eval(`document.querySelector('.canvas-board .excalidraw')`),
        null,
        '坏文件不进画布'
      )
      eq(readFileSync(absPath(ctx, '坏掉.excalidraw'), 'utf8'), broken, '打开错误不改文件字节')
      ok(existsSync(absPath(ctx, '坏掉.excalidraw')), '文件还在')

      const legacy = '{ "nodes": [], "edges": [] }'
      writeVaultFile(ctx, '旧白板.excalidraw', legacy)
      await openCanvasFile(ctx, '旧白板.excalidraw')
      await ctx.cdp.waitFor(`document.querySelector('.canvas-error') !== null`, {
        timeout: 10_000,
        message: '旧的 JSON Canvas 也显示解析错误'
      })
      eq(
        await ctx.cdp.eval(`document.querySelector('.canvas-board .excalidraw')`),
        null,
        '旧格式不进画布'
      )
      await sleep(1200)
      eq(readFileSync(absPath(ctx, '旧白板.excalidraw'), 'utf8'), legacy, '旧格式打开后字节不变')
    }
  },

  {
    id: 'canvas/embed',
    area: 'canvas',
    title: '嵌进白板的笔记按渲染样式显示,库内图片也显示,离开再打开还在',
    tags: ['canvas', 'embed'],
    async run(ctx) {
      writeVaultFile(
        ctx,
        '嵌入的笔记.md',
        '---\ntitle: 嵌入的笔记\n---\n\n# 渲染出来的标题\n\n一段**加粗**的正文\n'
      )
      writeVaultFile(ctx, '嵌入的图.png', PNG_1PX)
      await ctx.cdp.waitFor(
        `document.querySelector(${JSON.stringify('[data-note-id="嵌入的笔记"]')}) !== null`,
        { timeout: 10_000, message: '笔记出现在目录里' }
      )
      await ctx.cdp.waitFor(
        `document.querySelector(${JSON.stringify(fileSelector('嵌入的图.png'))}) !== null`,
        { timeout: 10_000, message: '图片出现在目录里' }
      )

      await createCanvas(ctx, '嵌入板')
      ok(
        await ctx.cdp.eval(`document.querySelector('.canvas-embed-button') === null`),
        '右上角不再有压住素材库的嵌入按钮'
      )
      ok(
        await ctx.cdp.eval(`document.querySelector('.default-sidebar-trigger') !== null`),
        '素材库按钮还在'
      )
      ok(
        await ctx.cdp.eval(`document.querySelector('.canvas-embed-tool') === null`),
        '工具栏末尾不再另挂一颗嵌入按钮'
      )
      await openEmbedPicker(ctx)
      await pointerClick(ctx, '[data-embed-page="library"]')
      await ctx.cdp.waitFor(`document.querySelector('.canvas-embed-picker-query') !== null`, {
        timeout: 5000,
        message: '笔记和文件这一级有搜索'
      })
      await ctx.press('Escape')
      await ctx.cdp.waitFor(
        `document.querySelector('.canvas-embed-picker') !== null && document.querySelector('.canvas-embed-picker-query') === null && document.querySelector('[data-embed-kind="pdf"]') !== null`,
        { timeout: 5000, message: 'Escape 从笔记和文件回到类型' }
      )
      await ctx.press('Escape')
      await ctx.cdp.waitFor(
        `document.querySelector('.canvas-embed-picker') === null && document.querySelector('.dropdown-menu-container') === null`,
        { timeout: 5000, message: '再按 Escape 关掉选择器，更多工具菜单也不在' }
      )
      await openEmbedPicker(ctx)
      ok(
        await ctx.cdp.eval(`document.querySelector('input[data-embed-web]') === null`),
        '选择器里不再填网址'
      )
      ok(
        await ctx.cdp.eval(`document.querySelector('button[data-embed-web]')?.textContent?.includes('网页') === true`),
        '第一级有网页这一行'
      )
      await pointerClick(ctx, 'button[data-embed-web]')
      await ctx.cdp.waitFor(
        `document.querySelector('.canvas-embed-picker') === null && document.querySelector('.HintViewer')?.textContent?.includes('点击并拖动以创建嵌入网页') === true`,
        { timeout: 5000, message: '网页改到画布上拖' }
      )
      await clickTool(ctx, 'selection')
      await ctx.cdp.waitFor(
        `document.querySelector('.HintViewer')?.textContent?.includes('点击并拖动以创建嵌入网页') !== true`,
        { timeout: 5000, message: '切回选择工具' }
      )
      await openEmbedPicker(ctx)
      await pointerClick(ctx, '[data-embed-page="library"]')
      await pointerClick(ctx, '.canvas-embed-picker-row[data-embed-path="嵌入的笔记"]')
      await ctx.cdp.waitFor(
        `document.querySelector('.canvas-embed .md-h')?.textContent?.includes('渲染出来的标题') === true`,
        { timeout: 10_000, message: '笔记按标题样式渲染在画布上' }
      )
      ok(
        await ctx.cdp.eval(`document.querySelector('.canvas-embed strong')?.textContent === '加粗'`),
        '笔记正文的加粗也渲染出来'
      )

      await openEmbedPicker(ctx)
      await pointerClick(ctx, '[data-embed-page="library"]')
      await ctx.cdp.waitFor(
        `document.querySelector(${JSON.stringify('.canvas-embed-picker-row[data-embed-path="嵌入的图.png"]')}) !== null`,
        { timeout: 5000, message: '图片出现在选择器里' }
      )
      await pointerClick(ctx, '.canvas-embed-picker-row[data-embed-path="嵌入的图.png"]')
      await ctx.cdp.waitFor(
        `document.querySelector('.canvas-embed .file-image')?.complete === true`,
        { timeout: 10_000, message: '库内图片显示在画布上' }
      )

      await waitCanvasSaved(ctx)
      const saved = JSON.parse(readFileSync(absPath(ctx, '嵌入板.excal'), 'utf8'))
      const embeds = liveElements(saved).filter((element) => element.type === 'embeddable')
      eq(embeds.length, 2, '两块嵌入都写进场景')
      ok(
        embeds.some(
          (element) =>
            element.link === '嵌入的笔记.md' &&
            element.customData?.launcher?.kind === 'note' &&
            element.customData?.launcher?.id === '嵌入的笔记'
        ),
        '笔记的链接是可读路径,真实引用在 launcher 里'
      )
      ok(
        embeds.some(
          (element) =>
            element.link === '嵌入的图.png' &&
            element.customData?.launcher?.kind === 'file' &&
            element.customData?.launcher?.path === '嵌入的图.png'
        ),
        '库内文件的链接是相对路径,真实引用在 launcher 里'
      )
      ok(!JSON.stringify(embeds).includes('launcher-note://'), '场景里不再写编码过的协议地址')

      await ctx.cdp.eval(`document.querySelector('.notes-row[data-note-id]')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('.notes-title') !== null`, {
        timeout: 10_000,
        message: '切到一篇笔记'
      })
      await openCanvasFile(ctx, '嵌入板.excal')
      await ctx.cdp.waitFor(
        `document.querySelector('.canvas-embed .md-h')?.textContent?.includes('渲染出来的标题') === true`,
        { timeout: 10_000, message: '重新打开后笔记还按样式显示' }
      )
      await ctx.cdp.waitFor(
        `document.querySelector('.canvas-embed .file-image')?.complete === true`,
        { timeout: 10_000, message: '重新打开后图片还在' }
      )
    }
  },

  {
    id: 'canvas/image',
    area: 'canvas',
    title: '插入图像接受图片并放到画布上,普通 PNG 不替换场景',
    tags: ['canvas', 'image'],
    async run(ctx) {
      await createCanvas(ctx, '插图')
      await ctx.cdp.eval(`(() => {
        window.showOpenFilePicker = async (options) => {
          window.__imagePicker = options
          const bytes = Uint8Array.from(atob(${JSON.stringify(PNG_1PX.toString('base64'))}), (c) => c.charCodeAt(0))
          const file = new File([bytes], '一张图.png', { type: 'image/png' })
          return [{ getFile: async () => file }]
        }
      })()`)
      await pointerClick(ctx, '[data-testid="toolbar-image"]')
      const spot = await clearSpot(ctx)
      await ctx.cdp.click(spot.x, spot.y)
      await waitCanvasSaved(ctx)
      const saved = JSON.parse(readFileSync(absPath(ctx, '插图.excal'), 'utf8'))
      const images = liveElements(saved).filter((element) => element.type === 'image')
      eq(images.length, 1, '图片写进场景,没有被当成场景替换掉')
      eq(liveElements(saved).some((element) => element.type === 'text'), false, '图片里没有藏着文字元素')
      const placed = await ctx.cdp.json(`(() => {
        const options = window.__imagePicker ?? null
        const accept = options?.types?.[0]?.accept ?? {}
        const exts = Object.values(accept).flat()
        return {
          calls: window.__imagePicker ? 1 : 0,
          png: exts.includes('.png'),
          library: exts.includes('.excalidrawlib'),
          toast: document.querySelector('.Toast__message')?.textContent ?? null
        }
      })()`)
      eq(placed.calls, 1, '点插入图像弹出一次选择框')
      ok(placed.png, '选择框接受 png')
      ok(!placed.library, '插入图像的选择框不列素材库文件')
      eq(placed.toast, null, '普通图片不报无法加载')
    }
  },

  {
    id: 'canvas/library-open',
    area: 'canvas',
    title: '素材库的打开只接受素材库文件,图片不读内容并提示不支持',
    tags: ['canvas', 'library'],
    async run(ctx) {
      await createCanvas(ctx, '素材库')
      await ctx.cdp.waitFor(`document.querySelector('.default-sidebar-trigger') !== null`, {
        timeout: 5000,
        message: '素材库按钮出现'
      })
      await pointerClick(ctx, '.default-sidebar-trigger')
      await ctx.cdp.waitFor(
        `document.querySelector('.library-menu-dropdown-container [data-testid="dropdown-menu-button"]') !== null`,
        { timeout: 5000, message: '素材库侧栏里的菜单按钮出现' }
      )
      await pointerClick(ctx, '.library-menu-dropdown-container [data-testid="dropdown-menu-button"]')
      await ctx.cdp.waitFor(
        `document.querySelector('[data-testid="lib-dropdown--load"]') !== null`,
        { timeout: 5000, message: '素材库菜单里有打开' }
      )

      await ctx.cdp.eval(`(() => {
        window.__libraryPickerCalls = []
        window.showOpenFilePicker = async (options) => {
          window.__libraryPickerCalls.push(options)
          const file = new File(['not-a-library'], '照片.png', { type: 'image/png' })
          let read = false
          const original = file.text.bind(file)
          file.text = async () => {
            read = true
            return original()
          }
          file.__wasRead = () => read
          window.__libraryPickedFile = file
          return [{ getFile: async () => file }]
        }
      })()`)
      await pointerClick(ctx, '[data-testid="lib-dropdown--load"]')
      await ctx.cdp.waitFor(
        `document.body.textContent.includes('不支持当前类型') === true`,
        { timeout: 5000, message: '图片被拒绝后提示不支持当前类型' }
      )
      const picked = await ctx.cdp.json(`(() => {
        const options = window.__libraryPickerCalls[0] ?? null
        const file = window.__libraryPickedFile
        return {
          calls: window.__libraryPickerCalls.length,
          excludeAcceptAllOption: options?.excludeAcceptAllOption ?? null,
          extensions: options?.types?.[0]?.accept?.['application/vnd.excalidrawlib+json'] ?? null,
          read: file?.__wasRead?.() ?? null
        }
      })()`)
      eq(picked.calls, 1, '打开只弹一次选择框')
      eq(picked.excludeAcceptAllOption, true, '选择框不提供所有文件')
      eq(picked.extensions, ['.excalidrawlib'], '选择框只列出素材库文件')
      eq(picked.read, false, '图片不读内容')
    }
  },

  {
    id: 'canvas/drop',
    area: 'canvas',
    title: '拖到画布上的场景不替换白板,库外文本跟着原文件,图片可以放上去',
    tags: ['canvas', 'drop'],
    async run(ctx) {
      await createCanvas(ctx, '投放')
      const marker = await placeText(ctx, '投放前的字')
      await waitCanvasSaved(ctx)
      const before = readFileSync(absPath(ctx, '投放.excal'), 'utf8')

      const scene = writeVaultFile(
        ctx,
        '外来场景.excal',
        JSON.stringify({
          type: 'excalidraw',
          version: 2,
          elements: [
            {
              type: 'text',
              id: '外来',
              x: 0,
              y: 0,
              text: '外来的字',
              originalText: '外来的字',
              isDeleted: false
            }
          ],
          appState: {},
          files: {}
        })
      )
      const library = writeVaultFile(
        ctx,
        '外来库.excalidrawlib',
        JSON.stringify({ type: 'excalidrawlib', version: 2, libraryItems: [] })
      )
      const outside = mkdtempSync(join(tmpdir(), 'launcher-canvas-drop-'))
      const note = join(outside, '外来说明.txt')
      writeFileSync(note, '这不是图片')
      const photo = writeVaultFile(ctx, '外来图.png', PNG_1PX)

      try {
      await dropOnCanvas(ctx, [scene])
      await ctx.cdp.waitFor(
        `document.body.textContent.includes('不支持当前类型') === true`,
        { timeout: 5000, message: '拖入场景后提示不支持当前类型' }
      )
      await sleep(600)
      eq(readFileSync(absPath(ctx, '投放.excal'), 'utf8'), before, '场景文件不替换当前白板')
      eq(await readTextAt(ctx, marker), '投放前的字', '原来的字还在')

      await dropOnCanvas(ctx, [library])
      await dropOnCanvas(ctx, [note])
      const embedded = await waitForScene(ctx, '投放.excal', (scene) =>
        liveElements(scene).some((element) => element.type === 'embeddable')
      )
      const embeds = liveElements(embedded).filter((element) => element.type === 'embeddable')
      eq(embeds.length, 1, '库外文本嵌成一块,不替换白板')
      eq(embeds[0].customData?.embed?.source, note, '场景记下源绝对路径')
      eq(embeds[0].customData?.embed?.project, '', '还没打包,项目路径为空')
      eq(embeds[0].link, note, '链接就是源文件的绝对路径,弹层里看得到原文')
      eq(embeds[0].customData?.launcher, undefined, '库外文件不写内部引用')
      ok(existsSync(note) && !existsSync(absPath(ctx, '外来说明.txt')), '文本不拷进笔记目录')
      eq(
        liveElements(embedded).filter((element) => element.type === 'text')[0]?.text,
        '投放前的字',
        '原来的字还在'
      )
      ok(
        (await ctx.cdp.eval(`document.body.textContent.includes('无法加载素材库')`)) !== true,
        '素材库文件不走加载失败提示'
      )
      } finally {
        rmSync(outside, { recursive: true, force: true })
      }

      await dropOnCanvas(ctx, [photo])
      const dropped = await ctx.cdp.json(`(() => {
        const file = window.__e2eFileTransfer?.files?.[0]
        return file ? { name: file.name, type: file.type, size: file.size } : null
      })()`)
      const saved = await waitForScene(ctx, '投放.excal', (scene) =>
        liveElements(scene).some((element) => element.type === 'image')
      )
      const images = liveElements(saved).filter((element) => element.type === 'image')
      const texts = liveElements(saved).filter((element) => element.type === 'text')
      eq(images.length, 1, `拖入的图片出现在画布上 ${JSON.stringify(dropped)}`)
      eq(texts.length, 1, '原来的字没有被图片换掉')
      eq(texts[0].text, '投放前的字', '拖入图片后原来的字还是那一句')
    }
  },

  {
    id: 'canvas/embed-external',
    area: 'canvas',
    title: '工具栏按类型选库外 PDF,卡片跟着原文件,删掉后显示找不到;「从电脑选择」紧跟「笔记和文件」不在类型中间',
    tags: ['canvas', 'embed', 'external'],
    async run(ctx) {
      const outside = mkdtempSync(join(tmpdir(), 'launcher-canvas-pdf-'))
      const pdf = join(outside, '说明.pdf')
      writeFileSync(pdf, onePagePdf('BT /F1 28 Tf 72 750 Td (E2E PDF) Tj ET'))
      try {
        await createCanvas(ctx, '外部嵌入')
        await openEmbedPicker(ctx)
        // 两个不限类型的来源(库内 / 本机)在最前,类型在中间,网页收尾。
        // 「从电脑选择」以前夹在图片和网页之间,把按类型排的一列截断了。
        const order = await ctx.cdp.json(`(() => {
          const list = document.querySelector('.canvas-embed-picker > .canvas-embed-picker-list')
          if (list === null) return []
          return [...list.children].map((row) =>
            row.dataset.embedPage ?? row.dataset.embedKind
              ?? (row.dataset.embedWeb !== undefined ? 'web' : ''))
        })()`)
        eq(
          order,
          [
            'library',
            'computer',
            'video',
            'slides',
            'document',
            'spreadsheet',
            'pdf',
            'drawio',
            'model',
            'audio',
            'image',
            'web'
          ],
          '第一级顺序:笔记和文件、从电脑选择、各类型、网页'
        )
        for (const kind of ['video', 'slides', 'document', 'spreadsheet', 'pdf', 'model', 'audio', 'image']) {
          ok(
            await ctx.cdp.eval(
              `document.querySelector(${JSON.stringify(`[data-embed-kind="${kind}"]`)}) !== null`
            ),
            `面板里有${kind}这一项`
          )
        }
        ok(
          await ctx.cdp.eval(
            `document.querySelector('[data-embed-kind="pdf"]')?.textContent?.includes('PDF') === true`
          ),
          'PDF 这一行写着 PDF'
        )
        await ctx.cdp.eval(`(() => {
          const proto = HTMLInputElement.prototype
          const click = proto.click
          proto.click = function () {
            if (this.type === 'file') return
            return click.call(this)
          }
        })()`)
        await pointerClick(ctx, '[data-embed-kind="pdf"]')
        await ctx.cdp.eval(`(() => {
          const input = document.querySelector('.canvas-embed-picker-file')
          window.__embedChanges = 0
          input?.addEventListener('change', () => { window.__embedChanges += 1 }, true)
        })()`)
        const inputId = await ctx.cdp.evalHandle(`(() => {
          const input = document.querySelector('.canvas-embed-picker-file')
          if (input === null) return null
          return input
        })()`)
        await ctx.cdp.send('DOM.setFileInputFiles', { files: [pdf], objectId: inputId })
        await ctx.cdp.send('Runtime.releaseObject', { objectId: inputId }).catch(() => {})
        // setFileInputFiles 自己会派发 change。再派一次就会叠两块,后一块盖住前一块的中心。
        const changes = await ctx.cdp.eval(
          `new Promise((resolve) => setTimeout(() => resolve(window.__embedChanges ?? 0), 50))`
        )
        if (changes === 0) {
          await ctx.cdp.eval(`(() => {
            const input = document.querySelector('.canvas-embed-picker-file')
            input.dispatchEvent(new Event('change', { bubbles: true }))
          })()`)
        }
        const saved = await waitForScene(ctx, '外部嵌入.excal', (scene) =>
          liveElements(scene).filter((element) => element.type === 'embeddable').length === 1
        )
        const embeds = liveElements(saved).filter((element) => element.type === 'embeddable')
        eq(embeds.length, 1, '一份 PDF 只嵌一块')
        const embed = embeds[0]
        eq(embed.customData?.embed?.source, pdf, '记下 PDF 的源路径')
        eq(embed.customData?.embed?.project, '', '嵌入时不写项目路径')
        eq(embed.link, pdf, '链接就是绝对路径,链接气泡里看得到它是哪一份')
        eq(embed.customData?.launcher, undefined, '库外文件不写内部引用')
        ok(!existsSync(absPath(ctx, '说明.pdf')), '笔记目录里还没有这份拷贝')
        await ctx.cdp.waitFor(
          `(() => {
            const view = document.querySelector('.canvas-embed .file-pdf')
            return view !== null && String(view.dataset.pdfSrc).startsWith('launcher-note://external/?p=')
          })()`,
          { timeout: 10_000, message: '卡片用外部协议打开 PDF' }
        )
        const center = await ctx.cdp.json(`(() => {
          const card = document.querySelector('.canvas-embed')
          if (card === null) return null
          const box = card.getBoundingClientRect()
          return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
        })()`)
        ok(center !== null, 'PDF 卡片在画布上')
        // 按住左键时白板不进入悬停。移过去时按钮是松开的。
        await ctx.cdp.mouse('mouseMoved', center.x, center.y, { button: 'none', buttons: 0, clickCount: 0 })
        await ctx.cdp.waitFor(
          `document.querySelector('.excalidraw__embeddable-hint')?.textContent === '点击以开始交互'`,
          { message: '悬停卡片中心出现点击以开始交互' }
        )
        const hint = await ctx.cdp.json(`(() => {
          const hint = document.querySelector('.excalidraw__embeddable-hint')
          const card = document.querySelector('.canvas-embed')
          if (hint === null || card === null) return null
          const hintBox = hint.getBoundingClientRect()
          const cardBox = card.getBoundingClientRect()
          // 提示不接指针,elementsFromPoint 会跳过它,改看实际叠在上面的元素。
          // 画布是透明的,不算盖住。PDF 页面和工具条才算。
          hint.style.pointerEvents = 'auto'
          const top = document.elementFromPoint(
            hintBox.left + hintBox.width / 2,
            hintBox.top + hintBox.height / 2
          )
          hint.style.pointerEvents = ''
          const covering = top !== null && top !== hint && !hint.contains(top)
            && top.closest('.excalidraw__canvas') === null
            && (top === card || card.contains(top))
          return {
            visible: hintBox.width > 0 && hintBox.height > 0
              && hintBox.left < cardBox.right && hintBox.right > cardBox.left
              && hintBox.top < cardBox.bottom && hintBox.bottom > cardBox.top,
            covering
          }
        })()`)
        ok(hint?.visible === true, '提示落在卡片范围内')
        ok(hint?.covering === false, '提示没有被 PDF 页面盖住')
        eq(
          await ctx.cdp.eval(
            `getComputedStyle(document.querySelector('.canvas-embed .file-pdf-view .file-image-tools')).display`
          ),
          'none',
          '没点开始交互前不显示 PDF 工具条'
        )
        eq(await popupBadge(ctx), 'NOPOPUP', '没进入交互前没有链接气泡')
        await ctx.cdp.click(center.x, center.y)
        await ctx.cdp.waitFor(
          `document.querySelector('.canvas-embed')?.dataset.embedActive === 'true'`,
          { message: '点一下卡片后可以交互' }
        )
        eq(
          await ctx.cdp.eval(`document.querySelector('.canvas-embed')?.dataset.embedPath`),
          pdf,
          '卡片记下库外文件的绝对路径'
        )
        eq(
          await ctx.cdp.eval(`document.querySelector('.canvas-embed')?.dataset.embedKind`),
          'external',
          '库外文件的角标种类是 external'
        )
        eq(await popupBadge(ctx), '"库外"', '链接气泡里路径前写着「库外」')
        ok(
          await ctx.cdp.eval(`document.querySelector('.canvas-embed .md-embed-url') === null`),
          '卡片里不再单独占一行路径'
        )
        await ctx.cdp.waitFor(
          `document.querySelector('.excalidraw-hyperlinkContainer-link')?.textContent === ${JSON.stringify(pdf)}`,
          { timeout: 5000, message: '链接气泡里就是这份文件的绝对路径' }
        )
        await ctx.cdp.waitFor(
          `(() => {
            const tools = document.querySelector('.canvas-embed .file-pdf-view .file-image-tools')
            return tools !== null && getComputedStyle(tools).display !== 'none'
              && tools.querySelector('button[title="放大"]') !== null
          })()`,
          { message: '点了开始交互之后 PDF 工具条才出现' }
        )
        await ctx.cdp.waitFor(
          `(() => {
            const panel = document.querySelector('.canvas-board .selected-shape-actions')
            return panel !== null && getComputedStyle(panel).display === 'none'
          })()`,
          { message: '进入交互后左侧编辑栏收起' }
        )

        writeFileSync(pdf, onePagePdf('BT /F1 28 Tf 72 750 Td (E2E PDF v2) Tj ET'))
        await ctx.cdp.eval(`document.querySelector('[data-note-id], .notes-rail')?.click()`)
        await openCanvasFile(ctx, '外部嵌入.excal')
        await ctx.cdp.waitFor(
          `(() => {
            const view = document.querySelector('.canvas-embed .file-pdf')
            return view !== null && decodeURIComponent(String(view.dataset.pdfSrc)).includes('说明.pdf')
          })()`,
          { timeout: 10_000, message: '重开后仍从原路径打开' }
        )

        rmSync(pdf)
        // 还停在这块白板上时不重新探测,否则光标一动卡片就重挂。离开再打开才再查一次原文件。
        await ctx.cdp.eval(`document.querySelector('[data-note-id]')?.click()`)
        await ctx.cdp.waitFor(`document.querySelector('.canvas-board') === null`, {
          timeout: 10_000,
          message: '先离开这块白板'
        })
        await openCanvasFile(ctx, '外部嵌入.excal')
        await ctx.cdp.waitFor(
          `document.body.textContent.includes('找不到这个文件') === true`,
          { timeout: 10_000, message: '源文件删掉后显示找不到' }
        )
      } finally {
        rmSync(outside, { recursive: true, force: true })
      }
    }
  },

  {
    id: 'canvas/embed-fallback',
    area: 'canvas',
    title: '原文件不在时卡片读项目副本,原文件还在就读它,记的是哪台电脑不影响',
    tags: ['canvas', 'embed', 'external'],
    async run(ctx) {
      writeVaultFile(ctx, '副本.txt', '项目里的副本')
      writeCanvas(ctx, '读副本.excal', externalScene('副本.txt', {
        source: '/tmp/launcher-e2e-missing-source.txt',
        project: '副本.txt',
        host: '以前的电脑'
      }))
      await openCanvasFile(ctx, '读副本.excal')
      await ctx.cdp.waitFor(
        `document.querySelector('.canvas-embed .canvas-embed-code')?.textContent === '项目里的副本'`,
        { timeout: 10_000, message: '原文件不在时读项目副本' }
      )
      ok(
        await ctx.cdp.eval(
          `document.querySelector('.canvas-embed .file-pdf') === null && document.body.textContent.includes('找不到这个文件') !== true`
        ),
        '有副本时不显示找不到'
      )
      eq(
        await ctx.cdp.eval(
          `document.querySelector('.canvas-embed .canvas-embed-code')?.closest('.canvas-embed')?.querySelector('[src^="launcher-note://external"]') === null`
        ),
        true,
        '副本不走外部协议'
      )

      const outside = mkdtempSync(join(tmpdir(), 'launcher-canvas-src-'))
      const source = join(outside, '原件.txt')
      writeFileSync(source, '还在的原文件')
      writeVaultFile(ctx, '另一份副本.txt', '这份不该被读到')
      try {
        writeCanvas(ctx, '读原件.excal', externalScene('原件.txt', {
          source,
          project: '另一份副本.txt',
          host: '另一台电脑'
        }))
        await openCanvasFile(ctx, '读原件.excal')
        await ctx.cdp.waitFor(
          `document.querySelector('.canvas-embed .canvas-embed-code')?.textContent === '还在的原文件'`,
          { timeout: 10_000, message: '原文件还在就读它,不读项目副本' }
        )
      } finally {
        rmSync(outside, { recursive: true, force: true })
      }
    }
  },

  {
    id: 'canvas/embed-kinds',
    area: 'canvas',
    title: '图片、文档、表格、压缩包、模型和视频嵌进卡片后,点一下都能操作',
    tags: ['canvas', 'embed', 'external'],
    async run(ctx) {
      const outside = mkdtempSync(join(tmpdir(), 'launcher-canvas-kinds-'))
      const files = {
        '一张图.png': PNG_1PX,
        '说明.docx': await makeDocx('卡片里的文档'),
        '数据.xlsx': await makeXlsx(),
        '包.zip': await makeZip('里面.txt', '包里的字'),
        '三角.stl': STL_ASCII,
        '短片.mp4': MP4_TINY
      }
      for (const [name, bytes] of Object.entries(files)) writeFileSync(join(outside, name), bytes)
      try {
        // 每块都放在视口正中,后一块会盖住前一块。一种文件一张白板,点中心才点得到它自己。
        await createCanvas(ctx, '图板')
        await embedLocalFile(ctx, '一张图.png', join(outside, '一张图.png'))
        await activateCard(ctx, '一张图.png')
        await pointerClick(ctx, '[data-embed-label="一张图.png"] .file-image-tools button[title="放大"]')
        await ctx.cdp.waitFor(
          `Number(document.querySelector('[data-embed-label="一张图.png"] .file-image-stage')?.dataset.scale) > 1`,
          { timeout: 5000, message: '卡片里的图片可以放大' }
        )
        await assertSingleEmbed(ctx, '图板.excal', '一张图.png')

        await createCanvas(ctx, '文档板')
        await embedLocalFile(ctx, '说明.docx', join(outside, '说明.docx'))
        await activateCard(ctx, '说明.docx')
        await ctx.cdp.waitFor(
          `document.querySelector('[data-embed-label="说明.docx"] [data-office-page]')?.textContent?.includes('卡片里的文档') === true`,
          { timeout: 10_000, message: '卡片里的文档画出正文' }
        )
        await pointerClick(ctx, '[data-embed-label="说明.docx"] .file-zoom button[title="放大"]')
        await ctx.cdp.waitFor(
          `document.querySelector('[data-embed-label="说明.docx"] .file-zoom')?.textContent?.includes('110%') === true`,
          { timeout: 5000, message: '卡片里的文档可以放大' }
        )
        await assertSingleEmbed(ctx, '文档板.excal', '说明.docx')

        await createCanvas(ctx, '表格板')
        await embedLocalFile(ctx, '数据.xlsx', join(outside, '数据.xlsx'))
        await activateCard(ctx, '数据.xlsx')
        await ctx.cdp.waitFor(
          `document.querySelector('[data-embed-label="数据.xlsx"] [data-office-sheet]')?.textContent?.includes('第一表') === true`,
          { timeout: 10_000, message: '卡片里的表格画出第一张表' }
        )
        await pointerClick(ctx, '[data-embed-label="数据.xlsx"] .file-sheet-tab:nth-of-type(2)')
        await ctx.cdp.waitFor(
          `document.querySelector('[data-embed-label="数据.xlsx"] [data-office-sheet]')?.textContent?.includes('另一张表') === true`,
          { timeout: 5000, message: '卡片里可以换到第二张表' }
        )
        await assertSingleEmbed(ctx, '表格板.excal', '数据.xlsx')

        await createCanvas(ctx, '压缩包板')
        await embedLocalFile(ctx, '包.zip', join(outside, '包.zip'))
        await activateCard(ctx, '包.zip')
        await ctx.cdp.waitFor(
          `document.querySelector('[data-embed-label="包.zip"] .file-archive-name')?.textContent === '里面.txt'`,
          { timeout: 10_000, message: '卡片里的压缩包列出条目' }
        )
        await pointerClick(ctx, '[data-embed-label="包.zip"] .file-archive-row')
        await ctx.cdp.waitFor(
          `document.querySelector('[data-embed-label="包.zip"] .file-archive-preview')?.textContent?.includes('包里的字') === true`,
          { timeout: 5000, message: '点条目后卡片里能看到内容' }
        )
        await assertSingleEmbed(ctx, '压缩包板.excal', '包.zip')

        await createCanvas(ctx, '模型板')
        await embedLocalFile(ctx, '三角.stl', join(outside, '三角.stl'))
        await activateCard(ctx, '三角.stl')
        await ctx.cdp.waitFor(
          `document.querySelector('[data-embed-label="三角.stl"] canvas[data-model-canvas]') !== null`,
          { timeout: 10_000, message: '卡片里的模型画出画布' }
        )
        await assertSingleEmbed(ctx, '模型板.excal', '三角.stl')

        await createCanvas(ctx, '视频板')
        await embedLocalFile(ctx, '短片.mp4', join(outside, '短片.mp4'))
        await activateCard(ctx, '短片.mp4')
        await ctx.cdp.waitFor(
          `(() => {
            const video = document.querySelector('[data-embed-label="短片.mp4"] video.file-video')
            return video !== null && video.controls === true && video.paused === true
              && getComputedStyle(video).width !== '0px'
          })()`,
          { timeout: 10_000, message: '卡片里的视频有控件且不自己播放' }
        )
        await assertSingleEmbed(ctx, '视频板.excal', '短片.mp4')
      } finally {
        rmSync(outside, { recursive: true, force: true })
      }
    }
  },

  {
    id: 'canvas/embed-path',
    area: 'canvas',
    title: '引入的笔记和文件点选后,链接气泡里路径前写着「笔记 / 库内」,卡片上不再另放角标',
    tags: ['canvas', 'embed', 'path'],
    async run(ctx) {
      writeVaultFile(
        ctx,
        '嵌入路径笔记.md',
        '---\ntitle: 嵌入路径笔记\n---\n\n# 路径笔记\n\n路径笔记正文。\n'
      )
      writeVaultFile(ctx, '嵌入路径文件.txt', '路径文件正文。\n')
      await ctx.cdp.waitFor(
        `document.querySelector(${JSON.stringify('[data-note-id="嵌入路径笔记"]')}) !== null`,
        { timeout: 10_000, message: '笔记出现在目录里' }
      )
      await ctx.cdp.waitFor(
        `document.querySelector(${JSON.stringify(fileSelector('嵌入路径文件.txt'))}) !== null`,
        { timeout: 10_000, message: '文件出现在目录里' }
      )

      await createCanvas(ctx, '路径笔记板')
      await openEmbedPicker(ctx)
      await pointerClick(ctx, '[data-embed-page="library"]')
      await ctx.cdp.waitFor(
        `document.querySelector(${JSON.stringify('.canvas-embed-picker-row[data-embed-path="嵌入路径笔记"]')}) !== null`,
        { timeout: 5000, message: '笔记出现在选择器里' }
      )
      await pointerClick(ctx, '.canvas-embed-picker-row[data-embed-path="嵌入路径笔记"]')
      await ctx.cdp.waitFor(
        `document.querySelector('.canvas-embed .md-h')?.textContent?.includes('路径笔记') === true`,
        { timeout: 10_000, message: '笔记嵌进画布' }
      )
      await activateByPath(ctx, '嵌入路径笔记.md', '笔记')
      eq(
        await ctx.cdp.eval(`document.querySelector('.canvas-embed')?.dataset.embedKind`),
        'note',
        '笔记卡片的角标种类是 note'
      )
      eq(
        await ctx.cdp.eval(`document.querySelector('.canvas-embed')?.dataset.embedSelected`),
        'true',
        '进入交互时这张卡片是选中的'
      )

      await createCanvas(ctx, '路径文件板')
      await openEmbedPicker(ctx)
      await pointerClick(ctx, '[data-embed-page="library"]')
      await ctx.cdp.waitFor(
        `document.querySelector(${JSON.stringify('.canvas-embed-picker-row[data-embed-path="嵌入路径文件.txt"]')}) !== null`,
        { timeout: 5000, message: '文件出现在选择器里' }
      )
      await pointerClick(ctx, '.canvas-embed-picker-row[data-embed-path="嵌入路径文件.txt"]')
      await ctx.cdp.waitFor(
        `document.querySelector('.canvas-embed')?.dataset.embedPath === '嵌入路径文件.txt'`,
        { timeout: 10_000, message: '文件卡片出现在画布上' }
      )
      await activateByPath(ctx, '嵌入路径文件.txt', '库内')
      eq(
        await ctx.cdp.eval(`document.querySelector('.canvas-embed')?.dataset.embedKind`),
        'vault',
        '库内文件的角标种类是 vault'
      )
    }
  },

  {
    id: 'canvas/embed-badge-scope',
    area: 'canvas',
    title: '链接气泡的角标跟着选中的卡片走:换卡片会换、网页卡片不带、取消选中与离开白板后都不残留',
    tags: ['canvas', 'embed', 'badge'],
    async run(ctx) {
      await writeVaultFile(
        ctx,
        '切换笔记.md',
        '---\ntitle: 切换笔记\n---\n\n# 切换正文\n\n角标切换用的笔记。\n'
      )
      await writeVaultFile(ctx, '切换文件.txt', '切换文件正文。\n')
      const web = 'https://example.com/切换'
      // 三块摆成两行,全部落在视口里;横着排第三块会被视口裁掉,Excalidraw 就不挂它了。
      const board = (id, x, y, link, customData) => ({
        type: 'embeddable',
        id,
        x,
        y,
        width: 240,
        height: 160,
        link,
        strokeColor: 'transparent',
        backgroundColor: 'transparent',
        isDeleted: false,
        ...(customData === undefined ? {} : { customData })
      })
      writeCanvas(
        ctx,
        '角标板.excal',
        JSON.stringify({
          type: 'excalidraw',
          version: 2,
          elements: [
            board('badge-note', 0, 0, '切换笔记.md', {
              launcher: { kind: 'note', id: '切换笔记' }
            }),
            board('badge-file', 300, 0, '切换文件.txt', {
              launcher: { kind: 'file', path: '切换文件.txt' }
            }),
            board('badge-web', 0, 200, web)
          ],
          appState: {},
          files: {}
        })
      )
      await openCanvasFile(ctx, '角标板.excal')
      for (const spot of ['.md-h', '.canvas-embed-code', '.canvas-embed-web']) {
        await ctx.cdp.waitFor(
          `document.querySelector('.canvas-embed ${spot}') !== null`,
          { timeout: 15_000, message: `三张卡片都挂上了:${spot}` }
        )
      }

      // 笔记卡片 → 气泡里标「笔记」。
      await clickCard(ctx, '切换笔记.md')
      await waitPopupBadge(ctx, '"笔记"', '选笔记卡片时气泡标「笔记」')

      // 卡片底下的画布点也会命中嵌入元素,不能当空白用。扫一个离所有卡片都远的画布点。
      const empty = await ctx.cdp.json(`(() => {
        const board = document.querySelector('.canvas-board')
        const canvas = document.querySelector('.canvas-board canvas.excalidraw__canvas.interactive')
        if (board === null || canvas === null) return null
        const box = board.getBoundingClientRect()
        const cards = [...document.querySelectorAll('.canvas-embed')]
          .map((el) => el.getBoundingClientRect())
        const away = (x, y) => cards.every(
          (r) => x < r.left - 16 || x > r.right + 16 || y < r.top - 16 || y > r.bottom + 16
        )
        for (let y = box.top + 260; y < box.bottom - 100; y += 24) {
          for (let x = box.left + 40; x < box.right - 40; x += 32) {
            if (away(x, y) && document.elementFromPoint(x, y) === canvas) return { x, y }
          }
        }
        return null
      })()`)
      ok(empty !== null, '画布上有离卡片远的空白处')
      await ctx.cdp.click(empty.x, empty.y)
      await sleep(300)
      await ctx.cdp.click(empty.x, empty.y)
      await waitPopupBadge(ctx, 'NOPOPUP', '点空白处取消选中后气泡收起')

      // 换到库内文件卡片 → 角标跟着换,不残留「笔记」。
      await clickCard(ctx, '切换文件.txt')
      await ctx.cdp.waitFor(
        `document.querySelector('.excalidraw-hyperlinkContainer-link')?.textContent === '切换文件.txt'`,
        { timeout: 5000, message: '气泡换成库内文件的路径' }
      )
      await waitPopupBadge(ctx, '"库内"', '选库内文件卡片时角标换成「库内」')

      // 网页卡片也是嵌入元素,但它不是笔记/库内/库外,气泡里不能带角标。
      await clickCard(ctx, web)
      await ctx.cdp.waitFor(
        `document.querySelector('.excalidraw-hyperlinkContainer-link')?.textContent === ${JSON.stringify(web)}`,
        { timeout: 5000, message: '气泡换成网页地址' }
      )
      await waitPopupBadge(ctx, 'none', '网页卡片的气泡里没有角标')

      // 选中笔记卡片后直接离开白板:卡片卸载时要把角标撤掉,不能留给下一块白板。
      await clickCard(ctx, '切换笔记.md')
      await waitPopupBadge(ctx, '"笔记"', '再看一次笔记卡片仍是「笔记」')
      await ctx.cdp.eval(`document.querySelector('.notes-row[data-note-id]')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('.notes-title') !== null`, {
        timeout: 10_000,
        message: '离开白板'
      })
      eq(
        await ctx.cdp.eval(
          `getComputedStyle(document.documentElement).getPropertyValue('--canvas-embed-badge').trim()`
        ),
        '',
        '离开白板后组件卸载,角标变量已经撤掉'
      )
      await openCanvasFile(ctx, '角标板.excal')
      await ctx.cdp.waitFor(`document.querySelectorAll('.canvas-embed').length === 3`, {
        timeout: 15_000,
        message: '重开后三张卡片都挂上'
      })
      await clickCard(ctx, '切换文件.txt')
      await waitPopupBadge(ctx, '"库内"', '重开白板后选库内文件卡片标「库内」')
    }
  },

  {
    id: 'canvas/embed-ref-popup',
    area: 'canvas',
    title: '旧白板的编码引用打开后,链接气泡显示可读中文路径,并在前面标出笔记、库内、库外',
    tags: ['canvas', 'embed', 'path', 'legacy'],
    async run(ctx) {
      await writeVaultFile(
        ctx,
        '资料/我的 笔记.md',
        '---\ntitle: 我的 笔记\n---\n\n# 旧格式笔记\n\n正文。\n'
      )
      await writeVaultFile(ctx, '中文 文件名.txt', '库内文件正文。\n')
      const outside = mkdtempSync(join(tmpdir(), 'launcher-canvas-legacy-'))
      const external = join(outside, '外部 说明.txt')
      writeFileSync(external, '库外文件正文。\n')
      try {
        // 旧格式:引用逐段编码在协议地址里,没有 launcher。打开时就地升成可读路径。
        writeCanvas(
          ctx,
          '旧笔记板.excal',
          JSON.stringify({
            type: 'excalidraw',
            version: 2,
            elements: [
              {
                type: 'embeddable',
                id: 'legacy-note',
                x: 0,
                y: 0,
                width: 720,
                height: 480,
                link: 'note:%E8%B5%84%E6%96%99/%E6%88%91%E7%9A%84%20%E7%AC%94%E8%AE%B0',
                strokeColor: 'transparent',
                backgroundColor: 'transparent',
                isDeleted: false
              }
            ],
            appState: {},
            files: {}
          })
        )
        await openCanvasFile(ctx, '旧笔记板.excal')
        await ctx.cdp.waitFor(
          `document.querySelector('.canvas-embed .md-h')?.textContent?.includes('旧格式笔记') === true`,
          { timeout: 10_000, message: '旧笔记引用仍能渲染' }
        )
        eq(
          await ctx.cdp.eval(`document.querySelector('.canvas-embed')?.dataset.embedPath`),
          '资料/我的 笔记.md',
          '卡片记下的是可读路径'
        )
        const noteCenter = await cardCenter(ctx, '资料/我的 笔记.md')
        await ctx.cdp.click(noteCenter.x, noteCenter.y)
        await ctx.cdp.waitFor(
          `document.querySelector('.excalidraw-hyperlinkContainer-link')?.textContent === '资料/我的 笔记.md'`,
          { timeout: 5000, message: '链接气泡里是中文可读路径' }
        )
        const notePopup = await ctx.cdp.eval(
          `document.querySelector('.excalidraw-hyperlinkContainer-link')?.textContent ?? ''`
        )
        ok(!notePopup.includes('%'), '气泡里没有百分号编码')
        ok(!notePopup.includes('note:'), '气泡里没有协议前缀')
        eq(
          await ctx.cdp.eval(`document.querySelector('.canvas-embed')?.dataset.embedKind`),
          'note',
          '笔记卡片角标种类是 note'
        )
        eq(await popupBadge(ctx), '"笔记"', '气泡里路径前写着「笔记」')

        writeCanvas(
          ctx,
          '旧文件板.excal',
          JSON.stringify({
            type: 'excalidraw',
            version: 2,
            elements: [
              {
                type: 'embeddable',
                id: 'legacy-file',
                x: 0,
                y: 0,
                width: 720,
                height: 480,
                link: `launcher-note://file/${encodeURIComponent('中文 文件名.txt')}`,
                strokeColor: 'transparent',
                backgroundColor: 'transparent',
                isDeleted: false
              }
            ],
            appState: {},
            files: {}
          })
        )
        await openCanvasFile(ctx, '旧文件板.excal')
        await ctx.cdp.waitFor(
          `document.querySelector('.canvas-embed .canvas-embed-code')?.textContent?.includes('库内文件正文。') === true`,
          { timeout: 10_000, message: '旧库内文件引用仍能渲染' }
        )
        const fileCenter = await cardCenter(ctx, '中文 文件名.txt')
        await ctx.cdp.click(fileCenter.x, fileCenter.y)
        await ctx.cdp.waitFor(
          `document.querySelector('.excalidraw-hyperlinkContainer-link')?.textContent === '中文 文件名.txt'`,
          { timeout: 5000, message: '库内文件的气泡显示相对路径原文' }
        )
        eq(await popupBadge(ctx), '"库内"', '库内文件的气泡里路径前写着「库内」')

        writeCanvas(
          ctx,
          '旧库外板.excal',
          externalScene('外部 说明.txt', {
            source: external,
            project: '',
            host: '这台电脑'
          })
        )
        await openCanvasFile(ctx, '旧库外板.excal')
        await ctx.cdp.waitFor(
          `document.querySelector('.canvas-embed .canvas-embed-code')?.textContent?.includes('库外文件正文。') === true`,
          { timeout: 10_000, message: '库外文件仍从绝对路径读出内容' }
        )
        const externalCenter = await cardCenter(ctx, '外部 说明.txt')
        await ctx.cdp.click(externalCenter.x, externalCenter.y)
        await ctx.cdp.waitFor(
          `document.querySelector('.excalidraw-hyperlinkContainer-link')?.textContent === ${JSON.stringify(external)}`,
          { timeout: 5000, message: '库外文件的气泡显示绝对路径原文' }
        )
        eq(
          await ctx.cdp.eval(`document.querySelector('.canvas-embed')?.dataset.embedKind`),
          'external',
          '库外卡片角标种类是 external'
        )
        eq(await popupBadge(ctx), '"库外"', '库外文件的气泡里路径前写着「库外」')
      } finally {
        rmSync(outside, { recursive: true, force: true })
      }
    }
  },

  {
    id: 'canvas/embed-ref-rename',
    area: 'canvas',
    title: '改名笔记 / 文件 / 所在目录后,白板里的引用跟着改,卡片换名字仍能照常渲染',
    tags: ['canvas', 'embed', 'rename'],
    async run(ctx) {
      await writeVaultFile(
        ctx,
        '引用笔记.md',
        '---\ntitle: 引用笔记\n---\n\n# 引用正文\n\n被白板引用的笔记。\n'
      )
      await writeVaultFile(ctx, '引用图.png', PNG_1PX)
      await writeVaultFile(ctx, '旧图集/详情.txt', '图集里的字。\n')
      for (const row of ['[data-note-id="引用笔记"]', fileSelector('引用图.png')]) {
        await ctx.cdp.waitFor(`document.querySelector(${JSON.stringify(row)}) !== null`, {
          timeout: 10_000,
          message: `目录里出现 ${row}`
        })
      }
      // 目录收着的时候文件行不渲染。先展开再确认它进了列表。
      const folder = '.notes-folder-row[data-folder-path="旧图集"]'
      await ctx.cdp.waitFor(`document.querySelector(${JSON.stringify(folder)}) !== null`, {
        timeout: 10_000,
        message: '目录出现在左栏'
      })
      await ctx.cdp.eval(
        `(() => {
          if (document.querySelector(${JSON.stringify(fileSelector('旧图集/详情.txt'))}) !== null) return
          document.querySelector(${JSON.stringify(`${folder} .notes-folder-name`)})?.click()
        })()`
      )
      await ctx.cdp.waitFor(
        `document.querySelector(${JSON.stringify(fileSelector('旧图集/详情.txt'))}) !== null`,
        { timeout: 10_000, message: '展开目录后出现里面的文件' }
      )

      await createCanvas(ctx, '跟随板')
      await openEmbedPicker(ctx)
      await pointerClick(ctx, '[data-embed-page="library"]')
      await pointerClick(ctx, '.canvas-embed-picker-row[data-embed-path="引用笔记"]')
      await ctx.cdp.waitFor(
        `document.querySelector('.canvas-embed .md-h')?.textContent?.includes('引用正文') === true`,
        { timeout: 10_000, message: '笔记嵌进白板' }
      )
      await openEmbedPicker(ctx)
      await pointerClick(ctx, '[data-embed-page="library"]')
      await pointerClick(ctx, '.canvas-embed-picker-row[data-embed-path="引用图.png"]')
      await ctx.cdp.waitFor(
        `document.querySelector('.canvas-embed .file-image')?.complete === true`,
        { timeout: 10_000, message: '图片嵌进白板' }
      )
      await waitCanvasSaved(ctx)
      let saved = JSON.parse(readFileSync(absPath(ctx, '跟随板.excal'), 'utf8'))
      ok(
        liveElements(saved).some((element) => element.link === '引用笔记.md'),
        '保存的链接是笔记的可读路径'
      )
      ok(
        liveElements(saved).some((element) => element.link === '引用图.png'),
        '保存的链接是图片的相对路径'
      )

      // 离开白板,再在左栏改名。改名时白板没开着,引用由主进程改写。
      await ctx.cdp.eval(`document.querySelector('.notes-row[data-note-id]')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('.notes-title') !== null`, {
        timeout: 10_000,
        message: '切到一篇笔记'
      })

      const noteRow = '.notes-row[data-note-id="引用笔记"][data-rail-copy="tree"]'
      const noteRect = await ctx.elementRect(noteRow)
      await ctx.cdp.mouse('mouseMoved', noteRect.x + noteRect.width - 40, noteRect.y + noteRect.height / 2)
      await ctx.cdp.eval(
        `document.querySelector(${JSON.stringify(noteRow)})?.querySelectorAll('.notes-row-acts button')[0]?.click()`
      )
      await ctx.cdp.waitFor(`document.querySelector('.notes-row-rename input') !== null`, {
        timeout: 5000,
        message: '出现笔记改名输入框'
      })
      await ctx.cdp.type('改名后的笔记')
      await ctx.press('Enter')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-row[data-note-id="改名后的笔记"][data-rail-copy="tree"]') !== null`,
        { timeout: 10_000, message: '笔记在左栏改了名' }
      )

      const fileRow = fileSelector('引用图.png')
      const fileRect = await ctx.elementRect(fileRow)
      await ctx.cdp.mouse('mouseMoved', fileRect.x + fileRect.width - 60, fileRect.y + fileRect.height / 2)
      await ctx.cdp.eval(
        `document.querySelector(${JSON.stringify(fileRow)})?.querySelector('[data-file-action="rename"]')?.click()`
      )
      await ctx.cdp.waitFor(`document.querySelector('.notes-file-rename input') !== null`, {
        timeout: 5000,
        message: '出现文件改名输入框'
      })
      await ctx.cdp.eval(`(() => {
        const el = document.querySelector('.notes-file-rename input')
        el.focus()
        el.setSelectionRange(0, el.value.lastIndexOf('.'))
      })()`)
      await ctx.cdp.type('改名后的图')
      await ctx.press('Enter')
      await ctx.cdp.waitFor(
        `document.querySelector(${JSON.stringify(fileSelector('改名后的图.png'))}) !== null`,
        { timeout: 10_000, message: '文件在左栏改了名' }
      )

      await openCanvasFile(ctx, '跟随板.excal')
      await ctx.cdp.waitFor(
        `document.querySelector('.canvas-embed .md-h')?.textContent?.includes('引用正文') === true`,
        { timeout: 10_000, message: '改名后笔记卡片仍渲染' }
      )
      await ctx.cdp.waitFor(
        `document.querySelector('.canvas-embed .file-image')?.complete === true`,
        { timeout: 10_000, message: '改名后图片卡片仍渲染' }
      )
      saved = JSON.parse(readFileSync(absPath(ctx, '跟随板.excal'), 'utf8'))
      ok(
        liveElements(saved).some(
          (element) =>
            element.link === '改名后的笔记.md' &&
            element.customData?.launcher?.id === '改名后的笔记'
        ),
        '白板里笔记的链接和 launcher 都换了新名字'
      )
      ok(
        liveElements(saved).some(
          (element) =>
            element.link === '改名后的图.png' &&
            element.customData?.launcher?.path === '改名后的图.png'
        ),
        '白板里文件的链接和 launcher 都换了新名字'
      )
      ok(
        !liveElements(saved).some(
          (element) =>
            element.link === '引用笔记.md' || element.link === '引用图.png'
        ),
        '旧路径不残留'
      )
      // 两块卡片都放视口中间、只错开 48px,点笔记卡片露出来的顶边。
      const noteCenter = await cardCenter(ctx, '改名后的笔记.md', true)
      await ctx.cdp.click(noteCenter.x, noteCenter.y)
      await ctx.cdp.waitFor(
        `document.querySelector('.excalidraw-hyperlinkContainer-link')?.textContent === '改名后的笔记.md'`,
        { timeout: 5000, message: '气泡显示的是改名后的路径' }
      )
      // 改名只换路径,角标还认得出这是笔记。
      eq(await popupBadge(ctx), '"笔记"', '改名后气泡里仍标着「笔记」')

      // 目录改名:嵌在目录里的文件,前缀一起换。
      await createCanvas(ctx, '图集板')
      await openEmbedPicker(ctx)
      await pointerClick(ctx, '[data-embed-page="library"]')
      await pointerClick(ctx, '.canvas-embed-picker-row[data-embed-path="旧图集/详情.txt"]')
      await ctx.cdp.waitFor(
        `document.querySelector('.canvas-embed .canvas-embed-code')?.textContent?.includes('图集里的字。') === true`,
        { timeout: 10_000, message: '目录里的文件嵌进白板' }
      )
      await waitCanvasSaved(ctx)
      await ctx.cdp.eval(`document.querySelector('.notes-row[data-note-id]')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('.notes-title') !== null`, {
        timeout: 10_000,
        message: '离开图集白板'
      })

      const folderRow = '.notes-folder-row[data-folder-path="旧图集"]'
      const folderRect = await ctx.elementRect(folderRow)
      await ctx.cdp.mouse(
        'mouseMoved',
        folderRect.x + folderRect.width - 30,
        folderRect.y + folderRect.height / 2
      )
      await ctx.cdp.eval(
        `document.querySelector(${JSON.stringify(folderRow)})?.querySelector('[data-folder-act="rename"]')?.click()`
      )
      await ctx.cdp.waitFor(`document.querySelector('.notes-folder-rename input') !== null`, {
        timeout: 5000,
        message: '出现目录改名输入框'
      })
      await ctx.cdp.eval(`(() => {
        const el = document.querySelector('.notes-folder-rename input')
        el.focus()
        el.select()
      })()`)
      await ctx.cdp.type('新图集')
      await ctx.press('Enter')
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-folder-row[data-folder-path="新图集"]') !== null`,
        { timeout: 10_000, message: '目录在左栏改了名' }
      )

      await openCanvasFile(ctx, '图集板.excal')
      await ctx.cdp.waitFor(
        `document.querySelector('.canvas-embed .canvas-embed-code')?.textContent?.includes('图集里的字。') === true`,
        { timeout: 10_000, message: '目录改名后卡片仍渲染' }
      )
      saved = JSON.parse(readFileSync(absPath(ctx, '图集板.excal'), 'utf8'))
      ok(
        liveElements(saved).some(
          (element) =>
            element.link === '新图集/详情.txt' &&
            element.customData?.launcher?.path === '新图集/详情.txt'
        ),
        '目录改名后白板里的前缀跟着换'
      )
    }
  },

  {
    id: 'canvas/minimap',
    area: 'canvas',
    title: '小地图默认收起,手动打开后记住;地图画的是白板内容的缩略图,点击和滚轮都带动视口,关掉后滚轮不再带动白板',
    tags: ['canvas', 'minimap'],
    async run(ctx) {
      await createCanvas(ctx, '小地图')
      await ctx.cdp.waitFor(
        `document.querySelector('.canvas-minimap-toggle')?.getAttribute('aria-pressed') === 'false' && document.querySelector('.canvas-minimap-map') === null`,
        { timeout: 10_000, message: '小地图默认收起' }
      )
      await pointerClick(ctx, '.canvas-minimap-toggle')
      await ctx.cdp.waitFor(
        `document.querySelector('.canvas-minimap-map') !== null && document.querySelector('.canvas-minimap-toggle')?.getAttribute('aria-pressed') === 'true'`,
        { timeout: 5000, message: '点开开关后小地图才出现' }
      )
      await drawRectangle(ctx)
      await waitCanvasSaved(ctx)
      const saved = JSON.parse(readFileSync(absPath(ctx, '小地图.excal'), 'utf8'))
      const rectangle = liveElements(saved).find((element) => element.type === 'rectangle')
      ok(rectangle !== undefined && rectangle.width > 40, '画布上有一块矩形')
      // 挪到当前视口右边。小地图会把视口框缩小,内容缩略图落在框外,点击才是平移而不是拖框。
      // 顺便填成红色:缩略图里那块颜色好认,E2E 才能确认画的真是白板内容。
      const shift = 900
      rectangle.x += shift
      rectangle.backgroundColor = '#ff0000'
      rectangle.fillStyle = 'solid'
      writeFileSync(absPath(ctx, '小地图.excal'), JSON.stringify(saved))
      await ctx.cdp.eval(`document.querySelector('.notes-row[data-note-id]')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('.notes-title') !== null`, {
        timeout: 10_000,
        message: '先离开白板,让改过的坐标重新读进来'
      })
      await openCanvasFile(ctx, '小地图.excal')
      await ctx.cdp.waitFor(`document.querySelector('.canvas-minimap-map') !== null`, {
        timeout: 10_000,
        message: '重开后小地图还在'
      })
      await ctx.cdp.waitFor(
        `document.querySelector('.canvas-minimap-map')?.dataset.thumb === 'ready'`,
        { timeout: 10_000, message: '小地图画出了白板内容的缩略图' }
      )
      const thumbPixels = await minimapContentPixels(ctx)
      ok(
        thumbPixels !== null && thumbPixels.different > 3,
        `缩略图里看得到白板内容(内容区 ${thumbPixels?.total ?? 0} 像素里 ${thumbPixels?.different ?? 0} 个不同)`
      )
      const zoomButtons = await ctx.cdp.eval(
        `['.zoom-in-button', '.zoom-out-button', '.reset-zoom-button'].every((sel) => document.querySelector(sel) !== null)`
      )
      ok(zoomButtons, '三个缩放按钮还在')
      ok(
        await ctx.cdp.eval(`(() => {
          const help = document.querySelector('.canvas-help-toggle')
          if (help === null) return false
          const box = help.getBoundingClientRect()
          const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
          return top === help || help.contains(top)
        })()`),
        '小地图打开时,右下角的帮助按钮仍然可以点到'
      )
      ok(
        await ctx.cdp.eval(
          `(() => { const native = document.querySelector('.canvas-board .layer-ui__wrapper .help-icon')
             return native !== null && getComputedStyle(native).display === 'none' })()`
        ),
        'Excalidraw 自己的帮助按钮留着(转调它的对话框),但不显示第二个「?」'
      )
      ok(
        await ctx.cdp.eval(`(() => {
          const toggle = document.querySelector('.canvas-minimap-toggle')
          const help = document.querySelector('.canvas-help-toggle')
          const map = document.querySelector('.canvas-minimap-map')
          if (toggle === null || help === null || map === null) return false
          const a = toggle.getBoundingClientRect()
          const b = help.getBoundingClientRect()
          const gap = b.left - a.right
          const mapRight = map.getBoundingClientRect().right
          return gap >= 4 && gap <= 16 && Math.abs(a.top - b.top) <= 2 && Math.abs(a.height - b.height) <= 2
            && Math.abs(mapRight - b.right) <= 2
        })()`),
        '小地图开关在帮助按钮左边,地图右缘跟帮助按钮对齐'
      )

      const percentBefore = await zoomPercent(ctx)
      const block = await minimapContentPoint(ctx)
      await ctx.cdp.click(block.x, block.y)
      await sleep(400)
      const after = await rectangleOnBoard(ctx)
      const board = await ctx.cdp.json(
        `document.querySelector('.canvas-board').getBoundingClientRect()`
      )
      const centerX = after.x + after.width / 2
      ok(
        Math.abs(centerX - (board.left + board.width / 2)) < board.width * 0.25,
        '点小地图框外的内容,矩形移到画面中间一带'
      )
      eq(await zoomPercent(ctx), percentBefore, '点击只平移,不改缩放')

      const center = await mapPoint(ctx, 0.5, 0.5)
      const percentBeforeWheel = await zoomPercent(ctx)
      await ctx.cdp.wheel(center.x, center.y, -120)
      await ctx.cdp.waitFor(
        `(() => {
          const next = Number(document.querySelector('.reset-zoom-button')?.textContent?.replace('%', '').trim())
          return Number.isFinite(next) && next > ${percentBeforeWheel}
        })()`,
        { timeout: 5000, message: '小地图上滚轮放大' }
      )

      const sceneBefore = JSON.parse(readFileSync(absPath(ctx, '小地图.excal'), 'utf8'))
      await sleep(600)
      const sceneAfter = JSON.parse(readFileSync(absPath(ctx, '小地图.excal'), 'utf8'))
      const placed = (scene) =>
        liveElements(scene).map((element) => [element.type, element.x, element.y, element.width, element.height])
      eq(JSON.stringify(placed(sceneAfter)), JSON.stringify(placed(sceneBefore)), '视口变化不改元素')
      eq(sceneAfter.appState.scrollX, undefined, '滚动位置不写进文件')

      // 手动打开过的状态记在本机:换一块白板仍然打开。
      await createCanvas(ctx, '另一块')
      await ctx.cdp.waitFor(
        `document.querySelector('.canvas-minimap-map') !== null && document.querySelector('.canvas-minimap-toggle')?.getAttribute('aria-pressed') === 'true'`,
        { timeout: 10_000, message: '开过的小地图在另一块白板上仍然打开' }
      )

      await pointerClick(ctx, '.canvas-minimap-toggle')
      await ctx.cdp.waitFor(`document.querySelector('.canvas-minimap-map') === null`, {
        timeout: 5000,
        message: '关掉小地图后图消失'
      })
      const hiddenPercent = await zoomPercent(ctx)
      await ctx.cdp.wheel(center.x, center.y, -120)
      await sleep(300)
      eq(await zoomPercent(ctx), hiddenPercent, '关掉之后,原来的位置滚轮不再改缩放')

      // 关掉的状态也记在本机:再换一块白板仍然关着。
      await createCanvas(ctx, '第三块')
      await ctx.cdp.waitFor(
        `document.querySelector('.canvas-minimap-map') === null && document.querySelector('.canvas-minimap-toggle')?.getAttribute('aria-pressed') === 'false'`,
        { timeout: 10_000, message: '关掉的小地图在另一块白板上仍然关着' }
      )
    }
  },

  {
    id: 'canvas/minimap-embeds',
    area: 'canvas',
    title:
      '小地图把嵌入卡片按类型画进缩略图:笔记正文、图片、PDF 首页、子白板是内容快照,网页是类型卡;重开白板仍然如此',
    tags: ['canvas', 'minimap', 'embed'],
    async run(ctx) {
      const noteText = [
        '---',
        'tags: [e2e]',
        '---',
        '# 小地图笔记标题',
        '第一行正文文字。',
        '第二行正文文字。',
        '第三行正文文字。'
      ].join('\n')
      writeVaultFile(ctx, '小地图笔记.md', noteText)
      writeVaultFile(
        ctx,
        '红图.svg',
        '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200"><rect width="200" height="200" fill="#e03131"/></svg>'
      )
      // 整页涂黑:缩略图里那一片要明显是深色,证明画的是 PDF 首页而不是类型卡。
      writeVaultFile(ctx, '卡片.pdf', onePagePdf('0 0 0 rg 0 0 595 842 re f'))
      writeVaultFile(ctx, '子白板.excal', childBoardScene('子板文字'))
      writeCanvas(
        ctx,
        '小地图嵌入板.excal',
        minimapEmbedScene([
          { kind: 'note', id: '小地图笔记' },
          { kind: 'file', path: '红图.svg' },
          { kind: 'file', path: '卡片.pdf' },
          { kind: 'file', path: '子白板.excal' },
          { kind: 'web', url: 'https://example.com/minimap' }
        ])
      )

      await openCanvasFile(ctx, '小地图嵌入板.excal')
      await ctx.cdp.waitFor(
        `document.querySelector('.canvas-minimap-toggle') !== null`,
        { timeout: 15_000, message: '右下角出现小地图开关' }
      )
      if (
        (await ctx.cdp.eval(
          `document.querySelector('.canvas-minimap-toggle')?.getAttribute('aria-pressed')`
        )) !== 'true'
      ) {
        await pointerClick(ctx, '.canvas-minimap-toggle')
      }
      await ctx.cdp.waitFor(`document.querySelector('.canvas-minimap-map') !== null`, {
        timeout: 5000,
        message: '小地图展开'
      })
      await ctx.cdp.waitFor(
        `document.querySelector('.canvas-minimap-map')?.dataset.thumb === 'ready'`,
        { timeout: 15_000, message: '小地图画出缩略图' }
      )
      // 第一遍只有类型卡;等 PDF / 子白板这类异步内容都回来。
      await ctx.cdp.waitFor(
        `document.querySelector('.canvas-minimap-map')?.dataset.embedsStatus === 'refined'`,
        { timeout: 30_000, message: '嵌入卡片的内容快照合成完成' }
      )

      const first = await minimapEmbedPixels(ctx)
      ok(first !== null, '读得到小地图上的嵌入卡片数据')
      eq(first.cards.length, 5, '五块嵌入卡片都在小地图里')
      const byKind = Object.fromEntries(first.cards.map((card) => [card.kind, card]))
      eq(byKind.note?.content, 'text', '笔记卡画的是正文')
      eq(byKind.image?.content, 'image', '图片卡画的是真实图片')
      eq(byKind.pdf?.content, 'pdf', 'PDF 卡画的是首页')
      eq(byKind.canvas?.content, 'board', '子白板卡画的是子画布')
      eq(byKind.web?.content, 'type', '网页卡只能是类型卡')

      const ratio = (pixels, key) =>
        pixels === null || pixels.total === 0 ? 0 : pixels[key] / pixels.total
      ok(
        ratio(byKind.image?.pixels, 'red') > 0.2,
        `图片卡内部是红色(${((ratio(byKind.image?.pixels, 'red')) * 100).toFixed(0)}%)`
      )
      ok(
        ratio(byKind.pdf?.pixels, 'dark') > 0.2,
        `PDF 卡内部是深色首页(${((ratio(byKind.pdf?.pixels, 'dark')) * 100).toFixed(0)}%)`
      )
      // 浅色主题下子白板的蓝矩形保持 #a5d8ff;深色主题下导出会反相成暗蓝。
      // 两种都算「画出了子画布」,所以除了浅蓝,再看有色相变化的像素。
      ok(
        ratio(byKind.canvas?.pixels, 'blue') > 0.12 ||
          ratio(byKind.canvas?.pixels, 'colored') > 0.12,
        `子白板卡内部画出了子画布(浅蓝 ${((ratio(byKind.canvas?.pixels, 'blue')) * 100).toFixed(0)}% / 有色 ${((ratio(byKind.canvas?.pixels, 'colored')) * 100).toFixed(0)}%)`
      )
      ok(
        (byKind.note?.pixels?.ink ?? 0) > 3,
        `笔记卡上有正文文字像素(${byKind.note?.pixels?.ink ?? 0} 个)`
      )
      ok(
        (byKind.web?.full?.cyan ?? 0) > 0,
        `网页卡带青色类型色条(${byKind.web?.full?.cyan ?? 0} 个像素)`
      )

      // 回列表再打开同一块白板:整条加载/缓存路径再走一遍。
      await ctx.cdp.eval(`document.querySelector('.notes-row[data-note-id]')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('.notes-title') !== null`, {
        timeout: 10_000,
        message: '先离开白板'
      })
      await openCanvasFile(ctx, '小地图嵌入板.excal')
      await ctx.cdp.waitFor(
        `document.querySelector('.canvas-minimap-map')?.dataset.embedsStatus === 'refined'`,
        { timeout: 30_000, message: '重开白板后嵌入快照再次完成' }
      )
      const again = await minimapEmbedPixels(ctx)
      ok(again !== null, '重开后仍读得到嵌入卡片数据')
      const againByKind = Object.fromEntries(again.cards.map((card) => [card.kind, card]))
      eq(againByKind.note?.content, 'text', '重开后笔记仍是正文快照')
      eq(againByKind.image?.content, 'image', '重开后图片仍是真实图片')
      eq(againByKind.pdf?.content, 'pdf', '重开后 PDF 仍是首页')
      eq(againByKind.canvas?.content, 'board', '重开后子白板仍是子画布')
      eq(againByKind.web?.content, 'type', '重开后网页仍是类型卡')
      ok(
        ratio(againByKind.image?.pixels, 'red') > 0.2,
        '重开后图片卡仍是红色'
      )
    }
  },

  {
    id: 'canvas/footer-anchor',
    area: 'canvas',
    title:
      '右下角的帮助按钮和小地图开关是我们自己的一簇,始终贴白板右缘;帮助对话框照常打开;侧栏浮上来时整簇收起;内容越过右缘也不挤布局',
    tags: ['canvas', 'minimap', 'layout'],
    async run(ctx) {
      const wide = '宽内容白板.excal'
      writeCanvas(ctx, wide, wideWebBoardScene())
      await createCanvas(ctx, '右缘')
      await ctx.cdp.waitFor(
        `document.querySelector('.canvas-help-toggle') !== null && document.querySelector('.canvas-minimap-toggle') !== null`,
        { timeout: 15_000, message: '右下角出现帮助按钮和地图开关' }
      )
      eq(await sampleFooterAnchor(ctx, 40), [], '打开白板时每一帧都贴右缘')

      // 帮助按钮是我们自己的,但对话框还是 Excalidraw 的:点开、关掉都要能走完。
      await pointerClick(ctx, '.canvas-help-toggle')
      await ctx.cdp.waitFor(`document.querySelector('.HelpDialog') !== null`, {
        timeout: 5000,
        message: '点帮助按钮打开 Excalidraw 的帮助对话框'
      })
      // 对话框打开时这一簇还在原位,不会被弹层推到一边。
      eq(await sampleFooterAnchor(ctx, 3), [], '帮助对话框开着时两个按钮仍贴右缘')
      // 帮助对话框没有关闭按钮(不是全屏态时库不渲染),Escape 是它的关闭方式。
      await ctx.press('Escape')
      await ctx.cdp.waitFor(`document.querySelector('.HelpDialog') === null`, {
        timeout: 5000,
        message: 'Escape 收起帮助对话框'
      })

      // 把渲染视口拉宽到真的放得下右侧栏(白板 > 1229),再强制打开搜索侧栏。
      // 改前库会把 UI 层收窄 302px:帮助按钮跟着往画布中间跑,而地图开关锚在白板上不动。
      await ctx.cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1900,
        height: 1100,
        deviceScaleFactor: 1,
        mobile: false
      })
      try {
        await sleep(300)
        ok(
          await ctx.cdp.eval(
            `document.querySelector('.canvas-board')?.getBoundingClientRect().width > 1229`
          ),
          '白板已经宽到能放下右侧栏'
        )
        eq(await sampleFooterAnchor(ctx, 10), [], '视口拉宽后仍贴右缘')

        const spot = await clearSpot(ctx)
        await ctx.cdp.click(spot.x, spot.y)
        await ctx.pressLetter('f', 4)
        await ctx.cdp.waitFor(`document.querySelector('.excalidraw .sidebar') !== null`, {
          timeout: 5000,
          message: 'Cmd/Ctrl+F 打开搜索侧栏'
        })
        const widths = await ctx.cdp.json(`(() => {
          const board = document.querySelector('.canvas-board')
          const layer = document.querySelector('.canvas-board .layer-ui__wrapper')
          if (board === null || layer === null) return null
          return {
            board: Math.round(board.getBoundingClientRect().width),
            layer: Math.round(layer.getBoundingClientRect().width)
          }
        })()`)
        ok(widths !== null, '白板和 UI 层都还在')
        ok(
          Math.abs(widths.layer - widths.board) <= 1,
          `侧栏停靠时 UI 层不跟着收窄(UI 层 ${widths.layer}px / 白板 ${widths.board}px)`
        )
        // 侧栏浮在右下角,这一簇先收起来,免得被盖住一半。
        await ctx.cdp.waitFor(
          `(() => { const el = document.querySelector('.canvas-minimap')
             return el !== null && getComputedStyle(el).display === 'none' })()`,
          { timeout: 5000, message: '侧栏打开时右下角按钮簇收起' }
        )

        await pointerClick(ctx, '[data-testid="sidebar-close"]')
        await ctx.cdp.waitFor(`document.querySelector('.excalidraw .sidebar') === null`, {
          timeout: 5000,
          message: '侧栏头部的关闭按钮收起搜索侧栏'
        })
        await ctx.cdp.waitFor(
          `(() => { const el = document.querySelector('.canvas-minimap')
             return el !== null && getComputedStyle(el).display !== 'none' })()`,
          { timeout: 5000, message: '关掉侧栏后右下角按钮簇回来' }
        )
        eq(await sampleFooterAnchor(ctx, 10), [], '关掉侧栏后仍贴右缘')
      } finally {
        await ctx.cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => {})
      }
      await sleep(200)
      eq(await sampleFooterAnchor(ctx, 10), [], '视口复原后仍贴右缘')

      // 内容比白板宽时,卡片可以跑到白板外(白板自己 overflow:hidden),
      // 但整页不该横向溢出,白板右缘、UI 层宽度也不该被内容推走。
      await openCanvasFile(ctx, wide)
      await ctx.cdp.waitFor(
        `document.querySelector('.canvas-embed[data-embed-kind="web"]') !== null`,
        { timeout: 15_000, message: '宽内容白板打开,网页卡片挂上' }
      )
      const wideLayout = await ctx.cdp.json(`(() => {
        const board = document.querySelector('.canvas-board')
        const layer = document.querySelector('.canvas-board .layer-ui__wrapper')
        const card = document.querySelector('.canvas-embed[data-embed-kind="web"]')
        if (board === null || layer === null || card === null) return null
        const b = board.getBoundingClientRect()
        return {
          innerWidth: window.innerWidth,
          scrollWidth: document.documentElement.scrollWidth,
          boardRight: b.right,
          boardWidth: Math.round(b.width),
          layerWidth: Math.round(layer.getBoundingClientRect().width),
          cardRight: card.getBoundingClientRect().right
        }
      })()`)
      ok(wideLayout !== null, '宽内容白板上白板、UI 层和卡片都在')
      ok(
        wideLayout.cardRight > wideLayout.boardRight,
        `卡片确实越过了白板右缘(卡片右缘 ${Math.round(wideLayout.cardRight)}px / 白板右缘 ${Math.round(wideLayout.boardRight)}px)`
      )
      eq(
        wideLayout.scrollWidth,
        wideLayout.innerWidth,
        '内容越过右缘也不让整页横向溢出'
      )
      ok(
        Math.abs(wideLayout.boardRight - wideLayout.innerWidth) <= 1,
        `白板右缘仍是窗口右缘(白板 ${Math.round(wideLayout.boardRight)}px / 窗口 ${wideLayout.innerWidth}px)`
      )
      eq(
        wideLayout.layerWidth,
        wideLayout.boardWidth,
        '宽内容也不收窄 UI 层'
      )
      // 点一下卡片进入交互(iframe 是真实的),布局仍不跟着动。
      // 库只在卡片中心一带的单击才激活,所以取「卡片和白板相交区域」的中心。
      const cardSpot = await ctx.cdp.json(`(() => {
        const card = document.querySelector('.canvas-embed[data-embed-kind="web"]')
        const board = document.querySelector('.canvas-board')
        if (card === null || board === null) return null
        const c = card.getBoundingClientRect()
        const b = board.getBoundingClientRect()
        const left = Math.max(c.left, b.left)
        const right = Math.min(c.right, b.right)
        const top = Math.max(c.top, b.top)
        const bottom = Math.min(c.bottom, b.bottom)
        if (right - left < 40 || bottom - top < 40) return null
        return { x: (left + right) / 2, y: (top + bottom) / 2 }
      })()`)
      ok(cardSpot !== null, '宽卡片有一块落在白板里')
      // 双击进入交互(卡片带 link,第一下是选中 + 链接气泡,双击才是「交互」)。
      await ctx.cdp.mouse('mousePressed', cardSpot.x, cardSpot.y, { buttons: 1, clickCount: 1 })
      await ctx.cdp.mouse('mouseReleased', cardSpot.x, cardSpot.y, { buttons: 0, clickCount: 1 })
      await ctx.cdp.mouse('mousePressed', cardSpot.x, cardSpot.y, { buttons: 1, clickCount: 2 })
      await ctx.cdp.mouse('mouseReleased', cardSpot.x, cardSpot.y, { buttons: 0, clickCount: 2 })
      await ctx.cdp.waitFor(
        `document.querySelector('.canvas-embed[data-embed-kind="web"]')?.dataset.embedActive === 'true'`,
        { timeout: 5000, message: '双击宽卡片进入交互' }
      )
      const afterActive = await ctx.cdp.json(`(() => {
        const board = document.querySelector('.canvas-board')
        const layer = document.querySelector('.canvas-board .layer-ui__wrapper')
        return {
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          boardWidth: Math.round(board.getBoundingClientRect().width),
          layerWidth: Math.round(layer.getBoundingClientRect().width)
        }
      })()`)
      eq(afterActive.scrollWidth, afterActive.innerWidth, '卡片进入交互后仍无横向溢出')
      eq(afterActive.layerWidth, afterActive.boardWidth, '卡片进入交互后 UI 层仍与白板等宽')
      eq(await sampleFooterAnchor(ctx, 3), [], '宽内容白板上两个按钮仍贴右缘')
    }
  },

  {
    id: 'canvas/root-scroll',
    area: 'canvas',
    title:
      '网页卡片里的页面抢到焦点后,折叠导航 / 收起目录树 / 改窗口尺寸都不许把白板滚走:画布始终填满白板,右侧不露白板底色',
    tags: ['canvas', 'layout', 'embed'],
    async run(ctx) {
      const site = await startFocusStealingSite()
      try {
        const rel = '右缘网页.excal'
        writeCanvas(ctx, rel, focusStealingBoardScene(site.url))
        await openCanvasFile(ctx, rel)
        await ctx.cdp.waitFor(
          `document.querySelector('.canvas-board .canvas-embed[data-embed-kind="web"] iframe') !== null`,
          { timeout: 20_000, message: '网页卡片挂上' }
        )
        // 网页卡片里的页面加载完自己把焦点放进输入框 —— 用户那块白板就是这样。
        await ctx.cdp.waitFor(
          `(() => {
            const frames = [...document.querySelectorAll('.canvas-board iframe')]
            return frames.length > 0 && frames.includes(document.activeElement)
          })()`,
          { timeout: 15_000, message: '网页卡片里的页面抢到焦点' }
        )
        assertBoardGeometry(await waitCanvasTracksBoard(ctx), '刚打开白板')

        // 折叠左侧导航:白板变宽右移,Excalidraw 会把原本在视口外的那张网页卡片挂上,
        // 它的页面再抢一次焦点。改前浏览器为了把这个 iframe 滚进可视区,会把
        // `.excalidraw` 横向滚走(实测 125px),画布、工具栏跟着左移,右缘露出白板底色
        // (`--editor-bg` 的 #e6eaf4),看起来就是「内容越过右缘、布局错乱」。
        await pointerClick(ctx, '#sidebar .sidebar-header')
        await ctx.cdp.waitFor(`document.querySelector('#sidebar.sidebar.collapsed') !== null`, {
          timeout: 5000,
          message: '左侧导航折叠'
        })
        assertBoardGeometry(await settleBoardAfterLayout(ctx), '折叠左侧导航后')
        eq(await sampleFooterAnchor(ctx, 3), [], '折叠左侧导航后两个按钮仍贴右缘')

        await pointerClick(ctx, '#sidebar .sidebar-header')
        await ctx.cdp.waitFor(`document.querySelector('#sidebar.sidebar.collapsed') === null`, {
          timeout: 5000,
          message: '左侧导航展开'
        })
        assertBoardGeometry(await settleBoardAfterLayout(ctx), '展开左侧导航后')

        // 窗口改尺寸也是同一条路径:白板变宽、视口外又冒出网页卡片。
        await ctx.cdp.send('Emulation.setDeviceMetricsOverride', {
          width: 1400,
          height: 900,
          deviceScaleFactor: 1,
          mobile: false
        })
        try {
          assertBoardGeometry(await settleBoardAfterLayout(ctx), '窗口拉宽后')
        } finally {
          await ctx.cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => {})
        }
        assertBoardGeometry(await settleBoardAfterLayout(ctx), '窗口复原后')

        // 目录树收起 / 展开是另一种布局变化:它把白板加宽、左移。根节点同样不许滚,
        // 哪怕这一下焦点先被目录树按钮拿走。
        await pointerClick(ctx, '.file-hd .notes-rail-toggle')
        await ctx.cdp.waitFor(`document.querySelector('.notes-rail') === null`, {
          timeout: 5000,
          message: '目录树收起'
        })
        assertBoardGeometry(await settleBoardAfterLayout(ctx), '收起目录树后')
        await pointerClick(ctx, '.file-hd .notes-rail-toggle')
        await ctx.cdp.waitFor(`document.querySelector('.notes-rail') !== null`, {
          timeout: 5000,
          message: '目录树展开'
        })
        assertBoardGeometry(await settleBoardAfterLayout(ctx), '展开目录树后')
        eq(await sampleFooterAnchor(ctx, 3), [], '目录树开关一轮后两个按钮仍贴右缘')
      } finally {
        await site.close()
      }
    }
  },

  {
    id: 'canvas/embed-drawio-file',
    area: 'canvas',
    title: '白板嵌入图表:类型列表有「图表」,库外 .drawio 卡片点一下可交互,重开白板卡片仍在',
    tags: ['canvas', 'embed', 'drawio'],
    async run(ctx) {
      const XML =
        '<mxfile host="e2e"><diagram id="d1" name="Page-1"><mxGraphModel><root>' +
        '<mxCell id="0"/><mxCell id="1" parent="0"/>' +
        '<mxCell id="2" value="方块" vertex="1" parent="1"/>' +
        '</root></mxGraphModel></diagram></mxfile>'
      const outside = mkdtempSync(join(tmpdir(), 'launcher-canvas-drawio-'))
      const source = join(outside, '图表.drawio')
      writeFileSync(source, XML)
      try {
        await createCanvas(ctx, '图表板')

        // 嵌入的第一级类型里有图表这一行
        await openEmbedPicker(ctx)
        await ctx.cdp.waitFor(
          `document.querySelector('[data-embed-kind="drawio"]') !== null`,
          { timeout: 5000, message: '嵌入类型里有图表' }
        )
        ok(
          await ctx.cdp.eval(
            `document.querySelector('[data-embed-kind="drawio"] .canvas-embed-picker-name')?.textContent === '图表'`
          ),
          '图表这一行叫「图表」'
        )
        await ctx.press('Escape')
        await ctx.cdp.waitFor(`document.querySelector('.canvas-embed-picker') === null`, {
          timeout: 5000,
          message: '关掉选择器'
        })

        await embedLocalFile(ctx, '图表.drawio', source, 'drawio')
        const card = await cardCenter(ctx, '图表.drawio')
        ok(card.active === false, '卡片出现后先不接指针')
        eq(card.events, 'none', '未激活的图表卡片不接指针')

        // draw.io lightbox 在卡片里渲染同一份 XML
        const frame = await waitDrawioFrame(
          ctx,
          `window.__drawioStub?.loaded === true && window.__drawioStub.mode === 'lightbox'`,
          '卡片里的 draw.io 以 lightbox 模式载入'
        )
        ok(
          await ctx.cdp.evalIn(
            frame.sessionId,
            `window.__drawioStub?.configured === true && typeof window.__drawioStub.config?.customCss === 'string'`
          ),
          'lightbox 也走 configure,拿到父页主题配置'
        )
        eq(
          await ctx.cdp.evalIn(frame.sessionId, `document.querySelector('.cell')?.textContent ?? null`),
          '方块',
          '卡片里显示图表内容'
        )

        await activateCard(ctx, '图表.drawio')
        await ctx.cdp.evalIn(
          frame.sessionId,
          `document.querySelector('[data-stub-action="zoom"]')?.click()`
        )
        eq(
          await ctx.cdp.evalIn(
            frame.sessionId,
            `document.querySelector('[data-stub-action="zoom"]')?.textContent ?? null`
          ),
          '已放大',
          '激活后卡片内可操作'
        )

        await assertSingleEmbed(ctx, '图表板.excal', '图表.drawio')
        await waitCanvasSaved(ctx)
        ok(
          await ctx.cdp.eval(
            `document.querySelector('.canvas-embed .canvas-embed-state') === null`
          ),
          '图表卡片没有退回占位'
        )

        // 重新打开白板:卡片和图都还在
        await ctx.cdp.eval(
          `[...document.querySelectorAll('.notes-row-main')].find((el) => el.textContent?.includes(${JSON.stringify(
            ctx.noteTitle
          )}))?.click()`
        )
        await ctx.cdp.waitFor(`document.querySelector('.notes-title') !== null`, {
          timeout: 10_000,
          message: '切回笔记'
        })
        await openCanvasFile(ctx, '图表板.excal')
        await waitDrawioFrame(
          ctx,
          `window.__drawioStub?.loaded === true && String(window.__drawioStub.xml).includes('方块')`,
          '重开白板后卡片仍渲染图表'
        )
      } finally {
        rmSync(outside, { recursive: true, force: true })
      }
    }
  },

  {
    id: 'canvas/embed-drawio-library',
    area: 'canvas',
    title: '白板嵌入库内图表:笔记和文件第二级能选 .drawio,卡片 link 是库内文件地址',
    tags: ['canvas', 'embed', 'drawio', 'library'],
    async run(ctx) {
      const rel = '嵌入的图表.drawio'
      writeVaultFile(
        ctx,
        rel,
        '<mxfile host="e2e"><diagram id="d2" name="Page-1"><mxGraphModel><root>' +
          '<mxCell id="0"/><mxCell id="1" parent="0"/>' +
          '<mxCell id="2" value="库内方块" vertex="1" parent="1"/>' +
          '</root></mxGraphModel></diagram></mxfile>'
      )
      await ctx.cdp.waitFor(
        `document.querySelector(${JSON.stringify(fileSelector(rel))}) !== null`,
        { timeout: 10_000, message: '库内图表出现在左栏' }
      )

      await createCanvas(ctx, '库图表板')
      await openEmbedPicker(ctx)
      await pointerClick(ctx, '[data-embed-page="library"]')
      await ctx.cdp.waitFor(
        `document.querySelector(${JSON.stringify(
          `.canvas-embed-picker-row[data-embed-path="${rel}"]`
        )}) !== null`,
        { timeout: 5000, message: '笔记和文件里有这份图表' }
      )
      await pointerClick(ctx, `.canvas-embed-picker-row[data-embed-path="${rel}"]`)
      // 库内卡片没有 external,data-embed-label 退回 link;按 iframe 本身等
      await ctx.cdp.waitFor(
        `document.querySelector('.canvas-embed .drawio-frame') !== null`,
        { timeout: 15_000, message: '库内图表卡片出现' }
      )

      const frame = await waitDrawioFrame(
        ctx,
        `window.__drawioStub?.loaded === true && window.__drawioStub.mode === 'lightbox' &&
         String(window.__drawioStub.xml).includes('库内方块')`,
        '库内图表以 lightbox 模式渲染'
      )
      ok(
        await ctx.cdp.evalIn(
          frame.sessionId,
          `window.__drawioStub?.configured === true && typeof window.__drawioStub.config?.customCss === 'string'`
        ),
        '库内图表的 lightbox 也拿到主题配置'
      )

      await waitCanvasSaved(ctx)
      const scene = JSON.parse(readFileSync(absPath(ctx, '库图表板.excal'), 'utf8'))
      const embed = liveElements(scene).find((element) => element.type === 'embeddable')
      ok(embed !== undefined, '嵌入元素写进场景')
      eq(embed.link, rel, '卡片 link 是库内文件的可读路径')
    }
  },

  {
    id: 'canvas/embed-open-doc',
    area: 'canvas',
    title: '卡片右上角的编辑入口默认隐藏,选中或进入交互后出现,并把笔记和库内文件送回各自的编辑器',
    tags: ['canvas', 'embed', 'edit'],
    async run(ctx) {
      const noteId = '可打开的笔记'
      writeVaultFile(
        ctx,
        `${noteId}.md`,
        `---\ntitle: ${noteId}\n---\n\n# ${noteId}\n\n一段正文\n`
      )
      writeVaultFile(ctx, '可打开的文本.txt', '一段可以编辑的文本\n')
      await ctx.cdp.waitFor(
        `document.querySelector(${JSON.stringify(`[data-note-id="${noteId}"]`)}) !== null`,
        { timeout: 10_000, message: '笔记出现在目录里' }
      )
      await ctx.cdp.waitFor(
        `document.querySelector(${JSON.stringify(fileSelector('可打开的文本.txt'))}) !== null`,
        { timeout: 10_000, message: '文本文件出现在目录里' }
      )
      writeCanvas(
        ctx,
        '嵌入操作.excal',
        internalEmbedScene([
          { kind: 'note', id: noteId },
          { kind: 'file', path: '可打开的文本.txt' }
        ])
      )
      await openCanvasFile(ctx, '嵌入操作.excal')
      await ctx.cdp.waitFor(
        `document.querySelectorAll('.canvas-embed-doc-open').length === 2`,
        { timeout: 10_000, message: '笔记和文件卡片各有一个入口按钮' }
      )

      // 默认藏着:看不见,也不接指针(没有「看不见却点得着」的按钮)。
      const rest = await ctx.cdp.json(`[...document.querySelectorAll('.canvas-embed-doc-open')]
        .map((el) => ({ opacity: Number(getComputedStyle(el).opacity),
                        pe: getComputedStyle(el).pointerEvents,
                        iconPe: getComputedStyle(el.querySelector('i')).pointerEvents }))`)
      eq(rest.length, 2, '两个入口都挂上了')
      for (const state of rest) {
        eq(state.opacity, 0, '入口默认透明')
        eq(state.pe, 'none', '入口默认不接指针')
        // 地址栏的指针豁免会把图标单独放行,这里必须一起断掉,否则看不见也点得着。
        eq(state.iconPe, 'none', '入口里的图标默认也不接指针')
      }

      // 指针移到笔记卡片中部:只是悬停,入口不能出现。
      // 这时 Excalidraw 自己会在同一个角落画蓝色 link 角标,再叠一个按钮就重了;
      // 我们的入口只在选中 / 进入交互(角标自动收起)后出现。
      const noteCard = `[data-embed-path=${JSON.stringify(`${noteId}.md`)}]`
      const noteSpot = await cardCenter(ctx, `${noteId}.md`)
      await ctx.cdp.mouse('mouseMoved', noteSpot.x, noteSpot.y, {
        button: 'none',
        buttons: 0,
        clickCount: 0
      })
      // 指针停在卡片中心:只悬停,入口必须仍然藏着(之前是 hover 就显示)。
      eq(
        await ctx.cdp.eval(
          `document.querySelector(${JSON.stringify(noteCard)})?.getAttribute('data-embed-hover')`
        ),
        null,
        '悬停不再写 data-embed-hover'
      )
      const hovered = await ctx.cdp.json(`(() => {
        const el = document.querySelector(${JSON.stringify(`${noteCard} .canvas-embed-doc-open`)})
        return el === null
          ? null
          : { opacity: Number(getComputedStyle(el).opacity),
              pe: getComputedStyle(el).pointerEvents }
      })()`)
      ok(hovered !== null, '悬停后入口按钮仍在 DOM 里')
      eq(hovered.opacity, 0, '悬停不显示入口')
      eq(hovered.pe, 'none', '悬停时入口不接指针')

      // 点一下选中卡片(同时会进入交互):入口这时才出现。
      await clickCard(ctx, `${noteId}.md`)
      await ctx.cdp.waitFor(
        `document.querySelector(${JSON.stringify(noteCard)})?.dataset.embedSelected === 'true'`,
        { timeout: 5000, message: '笔记卡片被选中' }
      )
      await waitEntryShown(ctx, `${noteCard} .canvas-embed-doc-open`, '选中后入口出现')

      // 笔记:按钮绕过卡片整体 pointer-events:none,点完直接进笔记编辑器。
      await pointerClick(ctx, `${noteCard} .canvas-embed-doc-open`)
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-title')?.value === ${JSON.stringify(noteId)}`,
        { timeout: 10_000, message: '点入口打开笔记' }
      )
      await ctx.cdp.waitFor(`document.querySelector('.notes-editor-pane .cm-content') !== null`, {
        timeout: 10_000,
        message: '笔记编辑器挂上'
      })

      // 回到白板,再走库内文本文件。重新打开后卡片要等 Excalidraw 重新挂上。
      await openCanvasFile(ctx, '嵌入操作.excal')
      const fileCard = `[data-embed-path=${JSON.stringify('可打开的文本.txt')}]`
      await ctx.cdp.waitFor(
        `document.querySelector(${JSON.stringify(
          '[data-embed-label="可打开的文本.txt"]'
        )}) !== null`,
        { timeout: 10_000, message: '文本卡片重新挂上' }
      )
      // 文本卡片同样先选中,入口才出现(悬停不算)。
      await clickCard(ctx, '可打开的文本.txt')
      await ctx.cdp.waitFor(
        `document.querySelector(${JSON.stringify(fileCard)})?.dataset.embedSelected === 'true'`,
        { timeout: 5000, message: '文本卡片被选中' }
      )
      await waitEntryShown(ctx, `${fileCard} .canvas-embed-doc-open`, '选中后文本入口出现')
      await pointerClick(ctx, `${fileCard} .canvas-embed-doc-open`)
      await ctx.cdp.waitFor(
        `document.querySelector('.file-main .file-name')?.textContent === '可打开的文本.txt'`,
        { timeout: 10_000, message: '点入口打开库内文件' }
      )
      await ctx.cdp.waitFor(`document.querySelector('.file-main .cm-editor') !== null`, {
        timeout: 10_000,
        message: '文件编辑器挂上'
      })
    }
  },

  {
    id: 'canvas/embed-back-to-board',
    area: 'canvas',
    title: '从卡片跳到文档后,头部返回按钮与 Esc 都能回到来源白板并恢复缩放/滚动;文档页自己的 Esc 不被抢,普通目录打开没有返回',
    tags: ['canvas', 'embed', 'back'],
    async run(ctx) {
      const noteId = '回跳笔记'
      const boardName = '回跳白板.excal'
      const noteEntry = `[data-embed-label=${JSON.stringify(`${noteId}.md`)}] .canvas-embed-doc-open`
      const fileEntry = `[data-embed-label="回跳文本.txt"] .canvas-embed-doc-open`

      writeVaultFile(
        ctx,
        `${noteId}.md`,
        `---\ntitle: ${noteId}\n---\n\n# ${noteId}\n\n一段正文\n`
      )
      writeVaultFile(ctx, '回跳文本.txt', '一段可以编辑的文本\n')
      await ctx.cdp.waitFor(
        `document.querySelector(${JSON.stringify(`[data-note-id="${noteId}"]`)}) !== null`,
        { timeout: 10_000, message: '笔记出现在目录里' }
      )
      await ctx.cdp.waitFor(
        `document.querySelector(${JSON.stringify(fileSelector('回跳文本.txt'))}) !== null`,
        { timeout: 10_000, message: '文本文件出现在目录里' }
      )
      writeCanvas(
        ctx,
        boardName,
        internalEmbedScene([
          { kind: 'note', id: noteId },
          { kind: 'file', path: '回跳文本.txt' }
        ])
      )
      await openCanvasFile(ctx, boardName)
      await ctx.cdp.waitFor(
        `document.querySelectorAll('.canvas-embed-doc-open').length === 2`,
        { timeout: 10_000, message: '两张卡片的入口都挂上' }
      )

      // 1. 入口按钮:点回白板,按钮只在「来自白板」的文档页出现。
      await openEmbeddedDoc(ctx, `${noteId}.md`, noteEntry)
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-title')?.value === ${JSON.stringify(noteId)}`,
        { timeout: 10_000, message: '点入口打开笔记' }
      )
      const backTitle = await ctx.cdp.eval(
        `document.querySelector('[data-doc-back]')?.getAttribute('title')`
      )
      includes(String(backTitle ?? ''), boardName, '返回按钮的提示里有白板名')
      includes(String(backTitle ?? ''), 'Esc', '返回按钮的提示里写了 Esc')
      // 入口是一枚标题旁的来源 chip:名字直接露出来,不是又一个裸箭头。
      const chip = await ctx.cdp.json(`(() => {
        const el = document.querySelector('[data-doc-back]')
        if (el === null) return null
        const title = document.querySelector('.notes-title')
        const chipRect = el.getBoundingClientRect()
        const titleRect = title === null ? null : title.getBoundingClientRect()
        return {
          text: el.textContent?.trim() ?? '',
          icon: el.querySelector('i')?.className ?? '',
          inPath: el.closest('.notes-path') !== null,
          afterTitle: titleRect !== null && chipRect.left >= titleRect.right - 2
        }
      })()`)
      ok(chip !== null, '笔记页有来源 chip')
      includes(chip.text, boardName, 'chip 上直接写着白板名')
      includes(chip.icon, 'fa-reply', 'chip 用回弯箭头图标')
      eq(chip.inPath, true, 'chip 在标题路径里')
      eq(chip.afterTitle, true, 'chip 在标题右侧')
      await ctx.cdp.eval(`document.querySelector('[data-doc-back]')?.click()`)
      await waitBoardOpen(ctx, boardName)
      eq(
        await ctx.cdp.eval(`document.querySelector('[data-doc-back]') === null`),
        true,
        '回到白板后返回按钮消失'
      )

      // 2. Esc:没有别的归属时直接回白板。
      await openEmbeddedDoc(ctx, `${noteId}.md`, noteEntry)
      await ctx.cdp.waitFor(`document.querySelector('.notes-editor-pane .cm-content') !== null`, {
        timeout: 10_000,
        message: '笔记编辑器挂上'
      })
      await ctx.press('Escape')
      await waitBoardOpen(ctx, boardName)

      // 3. 文档页自己的 Esc 优先:查找栏开着时,第一下只关查找,第二下才回白板。
      await openEmbeddedDoc(ctx, `${noteId}.md`, noteEntry)
      await ctx.cdp.waitFor(`document.querySelector('.notes-editor-pane .cm-content') !== null`, {
        timeout: 10_000,
        message: '笔记编辑器再次挂上'
      })
      await ctx.pressLetter('f', 4) // ⌘F
      await ctx.cdp.waitFor(`document.querySelector('.notes-find') !== null`, {
        timeout: 5000,
        message: '⌘F 打开查找栏'
      })
      await ctx.press('Escape')
      await ctx.cdp.waitFor(`document.querySelector('.notes-find') === null`, {
        timeout: 5000,
        message: '第一下 Esc 只关查找栏'
      })
      eq(
        await ctx.cdp.eval(
          `document.querySelector('[data-doc-back]') !== null &&
           document.querySelector('.notes-title') !== null`
        ),
        true,
        '关查找栏时还停在笔记页'
      )
      await ctx.press('Escape')
      await waitBoardOpen(ctx, boardName)

      // 4. 文件视图同样有返回入口(趁默认视口两张卡片都在)。
      await openEmbeddedDoc(ctx, '回跳文本.txt', fileEntry)
      await ctx.cdp.waitFor(
        `document.querySelector('.file-main .file-name')?.textContent === '回跳文本.txt'`,
        { timeout: 10_000, message: '点入口打开库内文件' }
      )
      eq(
        await ctx.cdp.eval(`document.querySelector('[data-doc-back]') !== null`),
        true,
        '文件视图头部也有返回按钮'
      )
      const fileChip = await ctx.cdp.json(`(() => {
        const el = document.querySelector('[data-doc-back]')
        const name = document.querySelector('.file-main .file-name')
        if (el === null || name === null) return null
        return {
          text: el.textContent?.trim() ?? '',
          inPath: el.closest('.file-path') !== null,
          afterName: el.getBoundingClientRect().left >= name.getBoundingClientRect().right - 2
        }
      })()`)
      ok(fileChip !== null, '文件页有来源 chip')
      includes(fileChip.text, boardName, '文件页 chip 上写着白板名')
      eq(fileChip.inPath, true, '文件页 chip 在文件路径里')
      eq(fileChip.afterName, true, '文件页 chip 在文件名右侧')
      await ctx.press('Escape')
      await waitBoardOpen(ctx, boardName)

      // 5. 视口:缩放 + 中键平移后离开,回来时百分比和卡片屏幕位置都不变。
      await ctx.cdp.eval(`document.querySelector('.zoom-in-button')?.click()`)
      await sleep(200)
      const zoomed = await zoomPercent(ctx)
      const boardSpot = await ctx.cdp.json(`(() => {
        const box = document.querySelector('.canvas-board').getBoundingClientRect()
        return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
      })()`)
      ok(boardSpot !== null, '量到白板中心')
      await ctx.cdp.mouse('mousePressed', boardSpot.x, boardSpot.y, {
        button: 'middle',
        buttons: 4
      })
      await ctx.cdp.mouse('mouseMoved', boardSpot.x + 45, boardSpot.y + 35, {
        button: 'middle',
        buttons: 4
      })
      await ctx.cdp.mouse('mouseReleased', boardSpot.x + 45, boardSpot.y + 35, {
        button: 'middle',
        buttons: 0
      })
      await sleep(200)
      const cardRect = () =>
        ctx.cdp.json(`(() => {
          const el = document.querySelector('[data-embed-label=${JSON.stringify(`${noteId}.md`)}]')
          if (el === null) return null
          const r = el.getBoundingClientRect()
          return { left: r.left, top: r.top }
        })()`)
      await clickCard(ctx, `${noteId}.md`)
      const beforeRect = await cardRect()
      ok(beforeRect !== null, '平移后笔记卡片还在视口里')
      await waitEntryShown(ctx, noteEntry, '选中后入口出现')
      await pointerClick(ctx, noteEntry)
      await ctx.cdp.waitFor(`document.querySelector('.notes-title') !== null`, {
        timeout: 10_000,
        message: '从平移后的白板进入笔记'
      })
      await ctx.press('Escape')
      await waitBoardOpen(ctx, boardName)
      eq(await zoomPercent(ctx), zoomed, '返回后缩放百分比不变')
      const afterRect = await cardRect()
      ok(afterRect !== null, '返回后卡片还在')
      ok(
        Math.abs(afterRect.left - beforeRect.left) <= 2 &&
          Math.abs(afterRect.top - beforeRect.top) <= 2,
        `返回后卡片屏幕位置不变(离开前 ${beforeRect.left.toFixed(1)},${beforeRect.top.toFixed(1)};` +
          `回来 ${afterRect.left.toFixed(1)},${afterRect.top.toFixed(1)})`
      )

      // 6. 普通目录导航不记来源:没有返回按钮,Esc 也不跳。
      await ctx.cdp.eval(
        `document.querySelector(${JSON.stringify(`.notes-row[data-note-id="${noteId}"]`)})?.click()`
      )
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-title')?.value === ${JSON.stringify(noteId)}`,
        { timeout: 10_000, message: '从目录打开笔记' }
      )
      eq(
        await ctx.cdp.eval(`document.querySelector('[data-doc-back]') === null`),
        true,
        '普通目录打开不显示返回按钮'
      )
      await ctx.press('Escape')
      await sleep(300)
      eq(
        await ctx.cdp.eval(
          `document.querySelector('.notes-title')?.value === ${JSON.stringify(noteId)} &&
           document.querySelector('.canvas-board') === null`
        ),
        true,
        '没有来源时 Esc 留在笔记页'
      )
    }
  },

  {
    id: 'canvas/embed-copy',
    area: 'canvas',
    title: '激活嵌入卡片后能框选正文并复制,Cmd+X 和 Delete 不会把整张卡片毁掉',
    tags: ['canvas', 'embed', 'copy'],
    async run(ctx) {
      const noteId = '可复制的笔记'
      writeVaultFile(
        ctx,
        `${noteId}.md`,
        `---\ntitle: ${noteId}\n---\n\n# ${noteId}\n\n一段**选中我**的正文\n`
      )
      await ctx.cdp.waitFor(
        `document.querySelector(${JSON.stringify(`[data-note-id="${noteId}"]`)}) !== null`,
        { timeout: 10_000, message: '笔记出现在目录里' }
      )
      writeCanvas(
        ctx,
        '复制板.excal',
        internalEmbedScene([{ kind: 'note', id: noteId }])
      )
      await openCanvasFile(ctx, '复制板.excal')
      await ctx.cdp.waitFor(
        `document.querySelector('.canvas-embed-note strong')?.textContent === '选中我'`,
        { timeout: 10_000, message: '笔记按渲染样式挂上' }
      )

      // 没激活之前 Excalidraw 根上的 user-select:none 会继承下来;激活后要收回来。
      eq(
        await ctx.cdp.eval(`getComputedStyle(document.querySelector('.canvas-embed-note')).userSelect`),
        'none',
        '没激活时卡片正文还不能选'
      )
      await activateCard(ctx, `${noteId}.md`)
      eq(
        await ctx.cdp.eval(`getComputedStyle(document.querySelector('.canvas-embed-note')).userSelect`),
        'text',
        '激活后卡片正文可以框选'
      )

      // 真实鼠标在加粗文字上拖一下。用矩形中点兜底,避免落到行首空白处。
      const selectStrong = async () => {
        const rect = await ctx.cdp.json(`(() => {
          const el = document.querySelector('.canvas-embed-note strong')
          if (el === null) return null
          const r = el.getBoundingClientRect()
          return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }
        })()`)
        ok(rect !== null, '找到可以框选的正文')
        // 上一轮留下的选区会让「从选区内再拖一次」变成调光标,先清掉。
        await ctx.cdp.eval(`window.getSelection()?.removeAllRanges()`)
        await sleep(120)
        const y = rect.top + (rect.bottom - rect.top) / 2
        await ctx.cdp.mouse('mousePressed', rect.left - 2, y, { buttons: 1 })
        await ctx.cdp.mouse('mouseMoved', (rect.left + rect.right) / 2, y, { buttons: 1 })
        await ctx.cdp.mouse('mouseMoved', rect.right + 2, y, { buttons: 1 })
        await ctx.cdp.mouse('mouseReleased', rect.right + 2, y, { buttons: 0 })
        await sleep(150)
        return ctx.cdp.eval(`window.getSelection()?.toString() ?? ''`)
      }

      includes(await selectStrong(), '选中我', '激活后能框选卡片里的正文')

      // 复制要真落到剪贴板,不能被 Excalidraw 换成画布元素的 JSON。
      const previous = await ctx.cdp.eval(`navigator.clipboard.readText().catch(() => null)`)
      try {
        await ctx.cdp.eval(`document.execCommand('copy')`)
        await ctx.cdp.waitFor(
          `navigator.clipboard.readText().then((text) => text.includes('选中我')).catch(() => false)`,
          { timeout: 5000, message: '剪贴板里是框选的正文' }
        )
      } finally {
        if (typeof previous === 'string') {
          await ctx.cdp.eval(
            `navigator.clipboard.writeText(${JSON.stringify(previous)}).catch(() => {})`
          )
        }
      }

      // 选区还在时,Cmd+X / Delete 不能被 Excalidraw 当成「剪切 / 删除画布元素」。
      await selectStrong()
      await ctx.pressLetter('x', 4)
      await sleep(300)
      ok(
        await ctx.cdp.eval(
          `document.querySelector(${JSON.stringify(`[data-embed-path="${noteId}.md"]`)}) !== null`
        ),
        'Cmd+X 之后卡片还在'
      )

      await selectStrong()
      await ctx.press('Delete')
      await sleep(300)
      ok(
        await ctx.cdp.eval(
          `document.querySelector(${JSON.stringify(`[data-embed-path="${noteId}.md"]`)}) !== null`
        ),
        'Delete 之后卡片还在'
      )
    }
  },

  {
    id: 'canvas/embed-board',
    area: 'canvas',
    title:
      '白板嵌入库内白板:卡片里挂只读画布,子白板嵌的图片是真内容,更深一层退回静态 SVG;右上角统一「编辑白板」入口选中后出现,嵌套层不重复挂;空白/坏文件/自嵌/引用丢失各有状态',
    tags: ['canvas', 'embed', 'board'],
    async run(ctx) {
      const child = '子白板.excal'
      const grand = '孙白板.excal'
      const image = '子板图.png'
      const empty = '空白白板.excal'
      const broken = '坏白板.excal'
      writeVaultFile(ctx, image, PNG_1PX)
      writeCanvas(ctx, grand, childBoardScene('孙板里的字'))
      writeCanvas(ctx, child, richChildBoardScene('子板里的字', image, grand))
      writeCanvas(ctx, empty, '')
      writeCanvas(ctx, broken, '{ 这不是 json')
      // 状态用例直接写场景:一张卡片指着谁,决定卡片显示什么。
      writeCanvas(ctx, '空白状态板.excal', boardEmbedScene(empty))
      writeCanvas(ctx, '坏板状态板.excal', boardEmbedScene(broken))
      writeCanvas(ctx, '自嵌板.excal', boardEmbedScene('自嵌板.excal'))
      writeCanvas(ctx, '丢失引用板.excal', boardEmbedScene('没有的白板.excal'))
      for (const rel of [child, empty, broken]) {
        await ctx.cdp.waitFor(
          `document.querySelector(${JSON.stringify(fileSelector(rel))}) !== null`,
          { timeout: 10_000, message: `左栏出现 ${rel}` }
        )
      }

      await createCanvas(ctx, '外层板')
      await openEmbedPicker(ctx)
      await pointerClick(ctx, '[data-embed-page="library"]')
      await ctx.cdp.waitFor(
        `document.querySelector(${JSON.stringify(
          `.canvas-embed-picker-row[data-embed-path="${child}"]`
        )}) !== null`,
        { timeout: 5000, message: '笔记和文件里有这块白板' }
      )
      await pointerClick(ctx, `.canvas-embed-picker-row[data-embed-path="${child}"]`)

      await ctx.cdp.waitFor(
        `(() => {
          const card = document.querySelector('.canvas-embed[data-embed-kind="canvas"]')
          const host = card?.querySelector('.canvas-embed-board')
          const live = host?.querySelector('.canvas-embed-board-live .excalidraw')
          return card !== null && host?.dataset.boardPreview === 'ready' && live !== null
        })()`,
        { timeout: 20_000, message: '子白板在卡片里挂上只读画布' }
      )
      eq(
        await ctx.cdp.eval(`document.querySelector('.canvas-embed[data-embed-kind="canvas"]')?.dataset.embedPath`),
        child,
        '卡片记下子白板路径'
      )
      ok(
        await ctx.cdp.eval(
          `document.querySelector('.canvas-embed-board-live .excalidraw')?.classList.contains('excalidraw--view-mode') === true`
        ),
        '卡片里的画布是只读的'
      )
      // 宽卡片走桌面版(layer-ui__wrapper),窄卡片被库切成 mobile 版(App-toolbar / App-bottom-bar)。
      eq(
        await ctx.cdp.json(
          `(() => {
             const root = document.querySelector('.canvas-embed-board-live .excalidraw')
             if (root === null) return ['没有只读画布']
             return [...root.querySelectorAll(
               '.layer-ui__wrapper, .App-toolbar, .App-bottom-bar, .mobile-misc-tools-container, .file-image-tools'
             )]
               .filter((el) => getComputedStyle(el).display !== 'none')
               .map((el) => el.getAttribute('class') + ' → ' + getComputedStyle(el).display)
           })()`
        ),
        [],
        '只读画布自己的工具条 / 缩放条不显示(桌面版和 mobile 版都藏掉)'
      )
      // 改前子白板里嵌的图片只有一串路径;现在是真的图片查看器,图解码完才有尺寸。
      await ctx.cdp.waitFor(
        `(() => {
          const img = document.querySelector(
            '.canvas-embed-board-live .canvas-embed[data-embed-path="${image}"] img'
          )
          return img !== null && img.complete === true && img.naturalWidth > 0
        })()`,
        { timeout: 15_000, message: '卡片里能看见子白板嵌的图片本身' }
      )
      // 深度兜底:更里面那块白板不再挂第二个画布,退回静态 SVG。
      await ctx.cdp.waitFor(
        `document.querySelector(
          '.canvas-embed-board-live .canvas-embed[data-embed-kind="canvas"] .canvas-embed-board > svg'
        ) !== null`,
        { timeout: 20_000, message: '再深一层退回静态 SVG' }
      )
      eq(
        await ctx.cdp.eval(`document.querySelectorAll('.canvas-embed-board-live .excalidraw').length`),
        1,
        '只挂这一个只读画布,不会一层层往下套'
      )
      const innerHit = await ctx.cdp.eval(`(() => {
        const canvas = document.querySelector('.canvas-embed-board-live canvas.excalidraw__canvas')
        if (canvas === null) return 'NO_CANVAS'
        const box = canvas.getBoundingClientRect()
        if (box.width === 0 || box.height === 0) return 'NO_BOX'
        const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
        if (top === null) return 'NO_TARGET'
        return top.closest('.canvas-embed-board-live') === null ? 'OUTER' : 'INNER'
      })()`)
      eq(innerHit, 'OUTER', '内层画布完全不接指针,点击落在外层画布上')

      await waitCanvasSaved(ctx)
      const saved = await waitForScene(
        ctx,
        '外层板.excal',
        (scene) => liveElements(scene).filter((element) => element.type === 'embeddable').length === 1
      )
      const embed = liveElements(saved).find((element) => element.type === 'embeddable')
      eq(embed.link, child, '卡片 link 是子白板的相对路径')
      eq(embed.customData?.launcher?.kind, 'file', '真实引用种类是库内文件')
      eq(embed.customData?.launcher?.path, child, 'launcher 记下子白板路径')

      // 卡片还没点开也能点右上角的「编辑白板」:指针进入卡片后按钮出现。
      eq(
        await ctx.cdp.eval(
          `document.querySelector('.canvas-embed[data-embed-kind="canvas"]')?.dataset.embedActive`
        ),
        'false',
        '点入口之前卡片没有进入交互'
      )
      // 统一的编辑入口:外层卡片有,嵌套预览里不再重复挂着点不着的按钮。
      eq(
        await ctx.cdp.eval(
          `document.querySelector('.canvas-embed[data-embed-depth="0"] > .canvas-embed-doc-open')?.title ?? null`
        ),
        '编辑白板',
        '外层白板卡片的入口叫「编辑白板」'
      )
      eq(
        await ctx.cdp.eval(
          `document.querySelectorAll('.canvas-embed[data-embed-depth="1"] .canvas-embed-doc-open').length`
        ),
        0,
        '嵌套预览里不再挂重复入口'
      )
      ok(
        await ctx.cdp.eval(
          `document.querySelector('.canvas-embed-board-open') === null &&
           document.querySelector('[data-board-open]') === null`
        ),
        '旧的「打开白板」按钮类名与属性都已经移除'
      )
      // 选中外层卡片后「编辑白板」才出现(悬停不出现,未选中时右上角是 Excalidraw 自己的链接角标)。
      await clickCard(ctx, child)
      await waitEntryShown(
        ctx,
        '.canvas-embed[data-embed-depth="0"] > .canvas-embed-doc-open',
        '选中后「编辑白板」出现'
      )
      await pointerClick(ctx, '.canvas-embed[data-embed-depth="0"] > .canvas-embed-doc-open')
      await ctx.cdp.waitFor(
        `document.querySelector('.file-main .file-name')?.textContent === ${JSON.stringify(child)}`,
        { timeout: 15_000, message: '点打开按钮进入子白板' }
      )
      await ctx.cdp.waitFor(`document.querySelector('.canvas-board .excalidraw') !== null`, {
        timeout: 15_000,
        message: '子白板在自己的编辑器里打开'
      })
      // 回到外层板:卡片重新挂载,只读画布还在,子白板里的图片也还看得见。
      await openCanvasFile(ctx, '外层板.excal')
      await ctx.cdp.waitFor(
        `(() => {
          const host = document.querySelector('.canvas-embed-board')
          return host?.dataset.boardPreview === 'ready'
            && host.querySelector('.canvas-embed-board-live .excalidraw') !== null
        })()`,
        { timeout: 20_000, message: '回到外层板后只读画布仍挂着' }
      )
      await ctx.cdp.waitFor(
        `(() => {
          const img = document.querySelector(
            '.canvas-embed-board-live .canvas-embed[data-embed-path="${image}"] img'
          )
          return img !== null && img.complete === true && img.naturalWidth > 0
        })()`,
        { timeout: 15_000, message: '回到外层板后子白板里的图片仍显示' }
      )

      // 选中卡片:气泡里的路径和「白板」角标都对着子白板。
      await activateByPath(ctx, child, '白板')

      // 空白白板:没有可导出的元素,给出状态说明而不是空白卡片。
      await openCanvasFile(ctx, '空白状态板.excal')
      await ctx.cdp.waitFor(
        `document.querySelector('.canvas-embed-board')?.dataset.boardPreview === 'blank'`,
        { timeout: 15_000, message: '空场景显示「空白白板」' }
      )
      ok(
        await ctx.cdp.eval(
          `document.querySelector('.canvas-embed-board > svg') === null &&
           document.querySelector('.canvas-embed-state span')?.textContent === '空白白板'`
        ),
        '空白白板没有预览图,状态文案说明是空的'
      )

      // 坏文件:预览解析失败,但绝不改子白板字节。
      const brokenBytes = readFileSync(absPath(ctx, broken), 'utf8')
      await openCanvasFile(ctx, '坏板状态板.excal')
      await ctx.cdp.waitFor(
        `document.querySelector('.canvas-embed-board')?.dataset.boardPreview === 'invalid'`,
        { timeout: 15_000, message: '坏白板显示解析失败' }
      )
      ok(
        await ctx.cdp.eval(
          `document.querySelector('.canvas-embed-board > svg') === null &&
           document.querySelector('.canvas-embed-state span')?.textContent === '白板内容无法解析'`
        ),
        '坏白板卡片说明内容无法解析'
      )
      eq(readFileSync(absPath(ctx, broken), 'utf8'), brokenBytes, '预览不写坏白板的字节')

      // 白板嵌自己:不导出,也不给「编辑白板」入口。
      await openCanvasFile(ctx, '自嵌板.excal')
      await ctx.cdp.waitFor(
        `document.querySelector('.canvas-embed-board')?.dataset.boardPreview === 'self'`,
        { timeout: 15_000, message: '自嵌显示「这块白板嵌入了自己」' }
      )
      ok(
        await ctx.cdp.eval(
          `document.querySelector('.canvas-embed-state span')?.textContent === '这块白板嵌入了自己' &&
           document.querySelector('[data-embed-open]') === null`
        ),
        '自嵌不给预览也不给编辑入口'
      )

      // 引用的白板不在库里:找不到文件,也就没有可打开的路径。
      await openCanvasFile(ctx, '丢失引用板.excal')
      await ctx.cdp.waitFor(
        `document.querySelector('.canvas-embed-board')?.dataset.boardPreview === 'missing'`,
        { timeout: 15_000, message: '引用丢失显示「找不到这个文件」' }
      )
      ok(
        await ctx.cdp.eval(
          `document.querySelector('.canvas-embed-state span')?.textContent === '找不到这个文件' &&
           document.querySelector('[data-embed-open]') === null`
        ),
        '引用丢失不给编辑入口'
      )
    }
  },

  {
    id: 'canvas/theme-border',
    area: 'canvas',
    title: '选中框和描边色块的选中描边跟随应用主题色,切换色系后一起变',
    tags: ['canvas', 'theme'],
    async run(ctx) {
      const previous = await ctx.cdp.json(`window.launcher.getSettings()`)
      try {
        await ctx.cdp.eval(
          `window.launcher.setSettings({ theme: 'light', accentColor: 'sky' })`,
          { awaitPromise: true }
        )
        await ctx.cdp.waitFor(`document.documentElement.dataset.accent === 'sky'`, {
          timeout: 5000,
          message: '主题色切到晴空蓝'
        })
        await createCanvas(ctx, '主题边框板')
        await drawRectangle(ctx)
        await ctx.cdp.waitFor(
          `document.querySelector('.selected-shape-actions .color-picker__button.active .color-picker__button-outline') !== null`,
          { timeout: 5000, message: '选中矩形后描边色块带选中描边' }
        )

        const readBorderTheme = () =>
          ctx.cdp.json(`(() => {
            const board = document.querySelector('.canvas-board .excalidraw')
            const body = getComputedStyle(document.body)
            const boardStyle = board === null ? null : getComputedStyle(board)
            const outline = document.querySelector(
              '.selected-shape-actions .color-picker__button.active .color-picker__button-outline'
            )
            return {
              accent: body.getPropertyValue('--accent').trim(),
              accent2: body.getPropertyValue('--accent2').trim(),
              selection: boardStyle?.getPropertyValue('--color-selection').trim() ?? '',
              primaryDarkest: boardStyle?.getPropertyValue('--color-primary-darkest').trim() ?? '',
              outline: outline === null ? '' : getComputedStyle(outline).boxShadow
            }
          })()`)

        const sky = await readBorderTheme()
        eq(sky?.accent, '#1274de', '浅色晴空蓝的主题色')
        eq(sky?.selection, sky?.accent, '选中框颜色跟主题色')
        eq(sky?.primaryDarkest, sky?.accent2, '描边色块选中描边跟主题强调色')
        ok(
          typeof sky?.outline === 'string' && sky.outline.includes('15, 98, 196'),
          `描边色块选中描边画成主题色,实际 ${sky?.outline ?? ''}`
        )
        ok(
          typeof sky?.outline === 'string' && !sky.outline.includes('74, 71, 177') && !sky.outline.includes('105, 101, 219'),
          '描边色块选中描边不再是 Excalidraw 紫色'
        )

        await ctx.cdp.eval(`window.launcher.setSettings({ accentColor: 'teal' })`, { awaitPromise: true })
        await ctx.cdp.waitFor(`document.documentElement.dataset.accent === 'teal'`, {
          timeout: 5000,
          message: '主题色切到青绿'
        })
        await ctx.cdp.waitFor(
          `getComputedStyle(document.querySelector('.canvas-board .excalidraw')).getPropertyValue('--color-selection').trim() === '#178291'`,
          { timeout: 5000, message: '选中框颜色跟着青绿主题变' }
        )
        const teal = await readBorderTheme()
        eq(teal?.accent, '#178291', '浅色青绿的主题色')
        eq(teal?.selection, teal?.accent, '换色系后选中框仍跟主题色')
        eq(teal?.primaryDarkest, teal?.accent2, '换色系后描边色块选中描边仍跟主题强调色')
        ok(
          typeof teal?.outline === 'string' && teal.outline.includes('17, 106, 120'),
          `换色系后描边色块选中描边画成青绿,实际 ${teal?.outline ?? ''}`
        )
      } finally {
        await ctx.cdp.eval(
          `window.launcher.setSettings(${JSON.stringify({
            theme: previous?.theme ?? 'system',
            accentColor: previous?.accentColor ?? 'sky'
          })})`,
          { awaitPromise: true }
        )
      }
    }
  }
]

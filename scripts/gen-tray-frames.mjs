// 菜单栏动画帧。从同一张插画抠出轨道和火箭。
// 空闲时轨道不动，火箭沿箭身往右上前探，尾焰沿焰身略加长、略加粗后再收回。
// 空闲时轨道降到大约一半透明度，尾焰从根部过渡到焰尖最亮，避免和轨道糊成一块。
// 菜单栏模板是单色的。空闲时按当前尾焰外扩一圈，挖掉贴着尾焰的轨道，缝跟着尾焰走。
// 转动、点击和固定姿势时轨道保持完整，并盖在尾焰上面，圆环不断开。
// 动画帧里焰根和喷口之间留一小段空隙，火焰和箭体分开。
// 轨道有四套样式，用标识区分：
// orbit-flat：正圆轨道，转动时整圈全亮，不按前后明暗，箭尖也不留缝。
// orbit-depth：正圆轨道，转动时靠近尾焰的一段保持高亮、靠近箭尖的一段变暗，箭尖交接处留缝渐隐。
// orbit-ellipse：旧版火箭剪影 + 外围后仰椭圆轨道。
// orbit-apple：与 Apple 晴空蓝应用图标同源的火箭剪影（圆窗、曲面尾翼、水滴尾焰）+ 外围后仰椭圆轨道。
// 轨道不画到箭身上。箭尖和轨道交接处留出更宽一点的缝，轨道末端渐隐，不硬切。
// 所有样式帧都留在 resources/tray-styles/<标识>/。菜单栏实际读取的是 tray/。
// 切换：node scripts/gen-tray-frames.mjs --use orbit-apple
// 重出某一套：node scripts/gen-tray-frames.mjs --style orbit-apple
// 交互对比与调参页：docs/research/tray-orbit-styles.html
// 忙碌时缺口绕火箭转。轨道粗细跟模板图一致。
// 菜单栏按 20pt 出图（40px @2x）。四周留透明边：
// 空闲前探到顶、尾焰放到最长时，箭尖和焰尖都留在画布里面，焰尖仍收成尖。
// 运行：node scripts/gen-tray-frames.mjs

import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync, inflateSync } from 'node:zlib'

const ROOT = dirname(fileURLToPath(import.meta.url))
const SRC = join(ROOT, '../resources/app-logo-src/app-icon.png')
const OUT_DIR = join(ROOT, '../resources/logo/rocketOrbit2')
const APP_TRAY = join(OUT_DIR, 'tray')
const STYLE_ROOT = join(ROOT, '../resources/tray-styles')
const STYLE_FILE = join(STYLE_ROOT, 'styles.json')
// 四套样式：两套正圆（orbit-flat / orbit-depth）、旧火箭椭圆（orbit-ellipse）与苹果同源椭圆（orbit-apple）。
const STYLES = {
  'orbit-flat': '转动时轨道整圈全亮，不按前后明暗，箭尖也不留缝',
  'orbit-depth': '转动时轨道按前后明暗，箭尖交接处留缝并渐隐',
  'orbit-ellipse': '旧版火箭剪影 + 外围后仰椭圆轨道，按前后透视明暗与箭尖留缝',
  'orbit-apple': '与 Apple 晴空蓝图标同源的火箭剪影（圆窗、曲面尾翼、水滴尾焰）+ 外围后仰椭圆轨道'
}

function argValue(flag) {
  const at = process.argv.indexOf(flag)
  if (at < 0) return null
  const value = process.argv[at + 1]
  if (!value || value.startsWith('--')) {
    console.error(`${flag} 需要样式标识：${Object.keys(STYLES).join('、')}`)
    process.exit(1)
  }
  if (!STYLES[value]) {
    console.error(`没有这套 tray 样式：${value}。可用：${Object.keys(STYLES).join('、')}`)
    process.exit(1)
  }
  return value
}

function readActiveStyle() {
  try {
    const active = JSON.parse(readFileSync(STYLE_FILE, 'utf8')).active
    if (STYLES[active]) return active
  } catch {
    // 还没写下当前样式时，菜单栏默认用 orbit-apple。
  }
  return 'orbit-apple'
}

function writeActiveStyle(active) {
  mkdirSync(STYLE_ROOT, { recursive: true })
  writeFileSync(
    STYLE_FILE,
    `${JSON.stringify({ active, styles: STYLES }, null, 2)}\n`
  )
}

function copyFrames(from, to) {
  mkdirSync(to, { recursive: true })
  for (const name of readdirSync(from)) {
    if (!name.endsWith('.png')) continue
    copyFileSync(join(from, name), join(to, name))
  }
  // 静态菜单栏模板图（关闭动画 / 首帧）与当前样式保持同一轨道形态，避免开关动画时在正圆与椭圆间跳变。
  if (to === APP_TRAY) {
    copyFileSync(join(from, 'loop-00.png'), join(OUT_DIR, 'iconTemplate.png'))
    copyFileSync(join(from, 'loop-00@2x.png'), join(OUT_DIR, 'iconTemplate@2x.png'))
  }
}

const useStyle = argValue('--use')
if (useStyle) {
  const from = join(STYLE_ROOT, useStyle)
  copyFrames(from, APP_TRAY)
  writeActiveStyle(useStyle)
  console.log(`tray style ${useStyle} → ${APP_TRAY}`)
  process.exit(0)
}

const STYLE = argValue('--style') ?? readActiveStyle()
const TRAY_DIR = join(STYLE_ROOT, STYLE)

const LOOP_FRAMES = 12
const CLICK_FRAMES = 8
const IDLE_FRAMES = 8
// 源图约 940px 高。平移 55px 落到 16px 上约 1px，落到 32px 上约 2px。
const FLAME_SHIFT = 55
// 空闲只朝箭身前方探，不往回跳，也不上下抖。尾焰和前探用同一条起伏。
// 尾焰沿焰身拉长，并沿整条焰身略加粗。焰尖仍收成尖，最粗处仍细于箭身。
// 前探和焰长以不裁到画布边为准。
// 1024 画布上约 64px，落到 32px 图上约 2px，菜单栏上才看得出往前探。
const IDLE_LAUNCH = 44
const IDLE_FLAME = 136
const IDLE_THICK = 20
// 模板图只能改透明度。空闲轨道大约一半，焰根略暗，焰尖保持最亮。
const IDLE_ORBIT_OPACITY = 0.48
const FLAME_ROOT_OPACITY = 0.58
// 转动时模板图只能改透明度。尾焰一侧保持全亮，箭尖一侧收到还能看见的暗度。
const ORBIT_BACK_OPACITY = 0.4
// 箭尖这一段才挖缝。再往后会挖到箭身侧面，轨道会断得太开。
const NOSE_SPAN = 0.38
// 比上一版略宽。缩到 40px 后，箭尖和轨道之间大约空出两个像素。
// 再宽，箭尖旁边的弧会断得太开。
const NOSE_GAP = 72
// 缝外再留一段渐隐。轨道靠近箭尖时先变淡，再进入空隙，末端不硬切。
const NOSE_FADE = 28
// 裁切后的内容约 853px，缩到 32px 时约 27 个源图像素合 1px。
// 空闲静止时尾焰和轨道本来就隔着约 30px，缩完仍会贴在一起。
// 间隙按大约 2px（32px 图）取，缩到 16px 后还能看出缝。再宽，左下那段弧容易被挖断。
const IDLE_GAP = 56
const FLAME_EDGE = 24
// 1x 是点数，2x 给 Retina。Electron 按 1x 的像素当点数。
// 画布仍是 20pt。四周留一点透明边，尾焰最长时焰尖不贴菜单栏底边。
const TRAY_PT = 20
const TRAY_PX = TRAY_PT * 2
const TRAY_MARGIN = 2
// orbit-ellipse（方案 A：外围后仰椭圆）在 160×160 正方形参考系里的参数。
// 在最终正方形输出坐标系里做距离场光栅化，再按 crop 比例映射回 1024px 超采样画布，
// 缩到 20pt / 40px 后扁率和倾角保持严格一致，不受原图非正方形裁切框拉伸影响。
const ELLIPSE_REF = 160
const ELLIPSE_REF_MARGIN = (TRAY_MARGIN / TRAY_PX) * ELLIPSE_REF
const ELLIPSE_REF_INNER = ELLIPSE_REF - ELLIPSE_REF_MARGIN * 2
const ELLIPSE_CX = 79.5
const ELLIPSE_CY = 78
const ELLIPSE_RX = 65.5
const ELLIPSE_ASPECT = 0.72
const ELLIPSE_TILT_DEG = 40
const ELLIPSE_HEAD_BASE_DEG = 230
const ELLIPSE_ARC_DEG = 298
const ELLIPSE_STROKE = 10.5
const ELLIPSE_PERSP_SCALE = 0.12
const ELLIPSE_FRONT_OPACITY = 1
const ELLIPSE_BACK_OPACITY = 0.36
const ELLIPSE_IDLE_FRONT_OPACITY = 0.56
const ELLIPSE_IDLE_BACK_OPACITY = 0.26
// 椭圆短轴比正圆更贴近箭身。箭尖留缝收到约 1.3px 空隙 + 0.9px 渐隐（40px 图），
// 既让后弧与箭尖干净分开，又不会在箭头转到右侧（loop-03 / click-02）时把箭头和弧身剪断。
const ELLIPSE_NOSE_GAP = 30
const ELLIPSE_NOSE_FADE = 18

function sips(...args) {
  execFileSync('sips', args, { stdio: 'pipe' })
}

function decodePng(buf) {
  let off = 8
  let w = 0
  let h = 0
  let bitDepth = 0
  let colorType = 0
  const idat = []
  while (off < buf.length) {
    const len = buf.readUInt32BE(off)
    const type = buf.toString('ascii', off + 4, off + 8)
    const data = buf.subarray(off + 8, off + 8 + len)
    if (type === 'IHDR') {
      w = data.readUInt32BE(0)
      h = data.readUInt32BE(4)
      bitDepth = data[8]
      colorType = data[9]
    } else if (type === 'IDAT') idat.push(data)
    off += 12 + len
  }
  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2)) {
    throw new Error(`unsupported png format: depth=${bitDepth} color=${colorType}`)
  }
  const bpp = colorType === 6 ? 4 : 3
  const raw = inflateSync(Buffer.concat(idat))
  const stride = w * bpp
  const out = Buffer.alloc(h * stride)
  let pos = 0
  for (let y = 0; y < h; y++) {
    const filter = raw[pos++]
    const rowStart = y * stride
    const prevRowStart = rowStart - stride
    for (let x = 0; x < stride; x++) {
      const rawByte = raw[pos++]
      const a = x >= bpp ? out[rowStart + x - bpp] : 0
      const b = y > 0 ? out[prevRowStart + x] : 0
      const c = y > 0 && x >= bpp ? out[prevRowStart + x - bpp] : 0
      let val
      switch (filter) {
        case 0:
          val = rawByte
          break
        case 1:
          val = rawByte + a
          break
        case 2:
          val = rawByte + b
          break
        case 3:
          val = rawByte + ((a + b) >> 1)
          break
        default: {
          const p = a + b - c
          const pa = Math.abs(p - a)
          const pb = Math.abs(p - b)
          const pc = Math.abs(p - c)
          val = rawByte + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)
        }
      }
      out[rowStart + x] = val & 0xff
    }
  }
  return { w, h, bpp, pixels: out }
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
const crc32 = (buf) => {
  let c = 0xffffffff
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
const chunk = (type, data) => {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const t = Buffer.from(type, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])))
  return Buffer.concat([len, t, data, crc])
}
function encodePng(w, h, rgba) {
  const stride = w * 4
  const raw = Buffer.alloc(h * (1 + stride))
  for (let y = 0; y < h; y++) {
    raw[y * (1 + stride)] = 0
    rgba.copy(raw, y * (1 + stride) + 1, y * stride, (y + 1) * stride)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ])
}

function cutoutAlpha(pixels, bpp, w, h) {
  const alpha = new Uint8Array(w * h)
  for (let i = 0; i < w * h; i++) {
    const r = pixels[i * bpp]
    const g = pixels[i * bpp + 1]
    const b = pixels[i * bpp + 2]
    const mx = Math.max(r, g, b)
    const mn = Math.min(r, g, b)
    const d = 255 - mn
    const s = mx === 0 ? 0 : (mx - mn) / mx
    const keep = d >= 62 || (d >= 45 && s >= 0.28)
    if (keep) alpha[i] = 255
    else if (d <= 50) alpha[i] = 0
    else alpha[i] = Math.round(((d - 50) / 12) * 255)
  }
  return alpha
}

function solve3(A, b) {
  const M = A.map((row, i) => [...row, b[i]])
  for (let i = 0; i < 3; i++) {
    let piv = i
    for (let r = i + 1; r < 3; r++) if (Math.abs(M[r][i]) > Math.abs(M[piv][i])) piv = r
    ;[M[i], M[piv]] = [M[piv], M[i]]
    const div = M[i][i]
    for (let j = i; j < 4; j++) M[i][j] /= div
    for (let r = 0; r < 3; r++) {
      if (r === i) continue
      const f = M[r][i]
      for (let j = i; j < 4; j++) M[r][j] -= f * M[i][j]
    }
  }
  return [M[0][3], M[1][3], M[2][3]]
}

function fitOrbit(alpha, w, h) {
  let x0 = w
  let y0 = h
  let x1 = -1
  let y1 = -1
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (alpha[y * w + x] <= 16) continue
      if (x < x0) x0 = x
      if (x > x1) x1 = x
      if (y < y0) y0 = y
      if (y > y1) y1 = y
    }
  }
  const bx = (x0 + x1) / 2
  const by = (y0 + y1) / 2
  const pts = []
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      if (alpha[y * w + x] < 128) continue
      if (Math.hypot(x - bx, y - by) < 340) continue
      const edge =
        alpha[y * w + x - 1] < 40 ||
        alpha[y * w + x + 1] < 40 ||
        alpha[(y - 1) * w + x] < 40 ||
        alpha[(y + 1) * w + x] < 40
      if (edge) pts.push([x, y])
    }
  }
  let Sxx = 0
  let Sxy = 0
  let Sx = 0
  let Syy = 0
  let Sy = 0
  let Sxz = 0
  let Syz = 0
  let Sz = 0
  const n = pts.length
  for (const [x, y] of pts) {
    const z = x * x + y * y
    Sxx += x * x
    Sxy += x * y
    Sx += x
    Syy += y * y
    Sy += y
    Sxz += x * z
    Syz += y * z
    Sz += z
  }
  const [D, E, F] = solve3(
    [
      [Sxx, Sxy, Sx],
      [Sxy, Syy, Sy],
      [Sx, Sy, n]
    ],
    [-Sxz, -Syz, -Sz]
  )
  return { cx: -D / 2, cy: -E / 2, radius: Math.sqrt(Math.max(0, (D * D) / 4 + (E * E) / 4 - F)) }
}

function sampleAlpha(alpha, w, h, x, y) {
  if (x < 0 || y < 0 || x >= w - 1 || y >= h - 1) {
    const xi = Math.min(w - 1, Math.max(0, Math.round(x)))
    const yi = Math.min(h - 1, Math.max(0, Math.round(y)))
    return alpha[yi * w + xi]
  }
  const x0 = Math.floor(x)
  const y0 = Math.floor(y)
  const fx = x - x0
  const fy = y - y0
  const a = alpha[y0 * w + x0]
  const b = alpha[y0 * w + x0 + 1]
  const c = alpha[(y0 + 1) * w + x0]
  const d = alpha[(y0 + 1) * w + x0 + 1]
  return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy
}

function labelComponents(alpha, w, h) {
  const labels = new Int32Array(w * h).fill(-1)
  const sizes = []
  const stack = []
  for (let start = 0; start < w * h; start++) {
    if (labels[start] !== -1 || alpha[start] < 40) continue
    const id = sizes.length
    let n = 0
    stack.push(start)
    labels[start] = id
    while (stack.length) {
      const p = stack.pop()
      n++
      const x = p % w
      const y = (p / w) | 0
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue
          const nx = x + dx
          const ny = y + dy
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue
          const q = ny * w + nx
          if (labels[q] !== -1 || alpha[q] < 40) continue
          labels[q] = id
          stack.push(q)
        }
      }
    }
    sizes.push(n)
  }
  // 抗锯齿边缘低于阈值，跟着旁边已经标好的那一块走，免得旋转时留下毛边。
  for (let pass = 0; pass < 3; pass++) {
    const next = Int32Array.from(labels)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x
        if (labels[i] !== -1 || alpha[i] === 0) continue
        let found = -1
        for (let dy = -1; dy <= 1 && found < 0; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx
            const ny = y + dy
            if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue
            const label = labels[ny * w + nx]
            if (label >= 0) {
              found = label
              break
            }
          }
        }
        if (found >= 0) next[i] = found
      }
    }
    labels.set(next)
  }
  return { labels, count: sizes.length }
}

function separate(alpha, w, h, cx, cy, radius) {
  const { labels, count } = labelComponents(alpha, w, h)
  const radii = Array.from({ length: count }, () => [])
  const maxY = Array.from({ length: count }, () => -1)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      const id = labels[i]
      if (id < 0 || alpha[i] < 40) continue
      radii[id].push(Math.hypot(x - cx, y - cy))
      if (y > maxY[id]) maxY[id] = y
    }
  }
  const orbitIds = new Set()
  for (let id = 0; id < count; id++) {
    const rs = radii[id]
    if (rs.length < 32) continue
    rs.sort((a, b) => a - b)
    const median = rs[(rs.length / 2) | 0]
    const span = rs[Math.floor(rs.length * 0.9)] - rs[Math.floor(rs.length * 0.1)]
    // 轨道是贴着拟合圆的细环。箭体、尾翼、尾焰的半径跨度大得多。
    if (Math.abs(median - radius) < 70 && span < 140) orbitIds.add(id)
  }
  if (orbitIds.size < 2) throw new Error(`orbit components missing: ${orbitIds.size}`)
  // 轨道下沿可能比焰尖更低。尾焰是剩下几块里最低的那一块。
  let flameId = -1
  let flameY = -1
  for (let id = 0; id < count; id++) {
    if (orbitIds.has(id) || maxY[id] < flameY) continue
    flameY = maxY[id]
    flameId = id
  }
  if (flameId < 0) throw new Error('flame component missing')

  const orbit = new Uint8Array(w * h)
  const rocket = new Uint8Array(w * h)
  const flame = new Uint8Array(w * h)
  for (let i = 0; i < w * h; i++) {
    const a = alpha[i]
    if (a === 0) continue
    const id = labels[i]
    if (id >= 0 && orbitIds.has(id)) orbit[i] = a
    else {
      rocket[i] = a
      if (id === flameId) flame[i] = a
    }
  }
  return { orbit, rocket, flame }
}

function flameAxis(rocket, w, h) {
  let nose = null
  let tip = null
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (rocket[y * w + x] < 80) continue
      if (!nose || y < nose.y) nose = { x, y }
      if (!tip || y > tip.y) tip = { x, y }
    }
  }
  if (!nose || !tip) throw new Error('rocket silhouette missing')
  const dx = tip.x - nose.x
  const dy = tip.y - nose.y
  const len = Math.hypot(dx, dy)
  return { ux: dx / len, uy: dy / len, nose }
}

function contentBox(alpha, w, h) {
  let x0 = w
  let y0 = h
  let x1 = -1
  let y1 = -1
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (alpha[y * w + x] <= 16) continue
      if (x < x0) x0 = x
      if (x > x1) x1 = x
      if (y < y0) y0 = y
      if (y > y1) y1 = y
    }
  }
  return { x0, y0, x1, y1 }
}

function over(top, bottom) {
  return top + bottom * (1 - top / 255)
}

function dilateMask(mask, w, h, radius) {
  const r = Math.ceil(radius)
  const r2 = radius * radius
  const out = new Uint8Array(w * h)
  // 只从尾焰像素往外扩。整图逐点搜半径会慢一个数量级。
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (mask[y * w + x] < FLAME_EDGE) continue
      const y0 = Math.max(0, y - r)
      const y1 = Math.min(h - 1, y + r)
      const x0 = Math.max(0, x - r)
      const x1 = Math.min(w - 1, x + r)
      for (let yy = y0; yy <= y1; yy++) {
        const dy = yy - y
        for (let xx = x0; xx <= x1; xx++) {
          const dx = xx - x
          if (dx * dx + dy * dy > r2) continue
          out[yy * w + xx] = 255
        }
      }
    }
  }
  return out
}

function smoothstep(edge0, edge1, x) {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)))
  return t * t * (3 - 2 * t)
}

function axisSpan(mask, w, h, axis) {
  let min = Infinity
  let max = -Infinity
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (mask[y * w + x] < 16) continue
      const along = (x - axis.nose.x) * axis.ux + (y - axis.nose.y) * axis.uy
      if (along < min) min = along
      if (along > max) max = along
    }
  }
  return { min, max }
}

function orbitFront(x, y, axis, span) {
  // 0 在箭尖，1 在尾焰。轨道绕火箭转，前后关系跟火箭走，不跟着缺口转。
  const along = (x - axis.nose.x) * axis.ux + (y - axis.nose.y) * axis.uy
  const t = (along - span.min) / Math.max(1, span.max - span.min)
  return smoothstep(0.08, 0.92, t)
}

function noseMask(hull, w, h, axis, span) {
  const out = new Uint8Array(w * h)
  const limit = span.min + (span.max - span.min) * NOSE_SPAN
  // 只取箭尖这一头。箭身和尾翼不进这张蒙版，免得侧面的轨道也被挖开。
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      if (hull[i] < 80) continue
      const along = (x - axis.nose.x) * axis.ux + (y - axis.nose.y) * axis.uy
      if (along > limit) continue
      out[i] = 255
    }
  }
  return out
}

function noseCut(hull, w, h, axis, span, gap = NOSE_GAP, fade = NOSE_FADE) {
  const nose = noseMask(hull, w, h, axis, span)
  const reach = gap + fade
  const r = Math.ceil(reach)
  const dist = new Float32Array(w * h).fill(reach + 1)
  // 只从箭尖往外量距离。缝里面挖空，缝外一小段把轨道收淡。
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (nose[y * w + x] < 80) continue
      const y0 = Math.max(0, y - r)
      const y1 = Math.min(h - 1, y + r)
      const x0 = Math.max(0, x - r)
      const x1 = Math.min(w - 1, x + r)
      for (let yy = y0; yy <= y1; yy++) {
        const dy = yy - y
        for (let xx = x0; xx <= x1; xx++) {
          const d = Math.hypot(xx - x, dy)
          const i = yy * w + xx
          if (d < dist[i]) dist[i] = d
        }
      }
    }
  }
  const out = new Uint8Array(w * h)
  for (let i = 0; i < out.length; i++) {
    if (dist[i] <= gap) out[i] = 0
    else if (dist[i] >= reach) out[i] = 255
    else out[i] = Math.round((255 * (dist[i] - gap)) / fade)
  }
  return out
}

function ellipsePoint(cx, cy, rx, ry, cosT, sinT, theta) {
  const ct = Math.cos(theta)
  const st = Math.sin(theta)
  const lx = rx * ct
  const ly = ry * st
  return {
    x: cx + lx * cosT - ly * sinT,
    y: cy + lx * sinT + ly * cosT,
    tx: -rx * st * cosT - ry * ct * sinT,
    ty: -rx * st * sinT + ry * ct * cosT,
    z: st
  }
}

function pointToSegmentDist(px, py, ax, ay, bx, by) {
  const abx = bx - ax
  const aby = by - ay
  const len2 = abx * abx + aby * aby
  const h = len2 > 0 ? Math.min(1, Math.max(0, ((px - ax) * abx + (py - ay) * aby) / len2)) : 0
  return Math.hypot(px - (ax + abx * h), py - (ay + aby * h))
}

function sdTriangle(px, py, ax, ay, bx, by, cx, cy) {
  const d = Math.min(
    pointToSegmentDist(px, py, ax, ay, bx, by),
    pointToSegmentDist(px, py, bx, by, cx, cy),
    pointToSegmentDist(px, py, cx, cy, ax, ay)
  )
  const c1 = (bx - ax) * (py - ay) - (by - ay) * (px - ax)
  const c2 = (cx - bx) * (py - by) - (cy - by) * (px - bx)
  const c3 = (ax - cx) * (py - cy) - (ay - cy) * (px - cx)
  const inside = (c1 >= 0 && c2 >= 0 && c3 >= 0) || (c1 <= 0 && c2 <= 0 && c3 <= 0)
  return inside ? -d : d
}

/**
 * 在 crop 像素栅格上光栅化方案 A（外围后仰椭圆弧 + 顺时针箭头）的实心轮廓蒙版。
 * 所有线段与箭头按最大覆盖度合并，零段间叠黑，抗锯齿直接在 1024px 超采样画布完成。
 */
function rasterizeEllipseOrbit(box, rotDeg) {
  const cw = box.x1 - box.x0 + 1
  const ch = box.y1 - box.y0 + 1
  const mask = new Uint8Array(cw * ch)
  const radTilt = (ELLIPSE_TILT_DEG * Math.PI) / 180
  const cosT = Math.cos(radTilt)
  const sinT = Math.sin(radTilt)
  const ry = ELLIPSE_RX * ELLIPSE_ASPECT
  const headRad = ((ELLIPSE_HEAD_BASE_DEG + rotDeg) * Math.PI) / 180
  const arcRad = (ELLIPSE_ARC_DEG * Math.PI) / 180
  const tailRad = headRad - arcRad
  const aa = 0.25

  const toLx = (u) => ((u - ELLIPSE_REF_MARGIN) / ELLIPSE_REF_INNER) * cw - 0.5
  const toLy = (v) => ((v - ELLIPSE_REF_MARGIN) / ELLIPSE_REF_INNER) * ch - 0.5
  const toU = (lx) => ELLIPSE_REF_MARGIN + ((lx + 0.5) / cw) * ELLIPSE_REF_INNER
  const toV = (ly) => ELLIPSE_REF_MARGIN + ((ly + 0.5) / ch) * ELLIPSE_REF_INNER

  const steps = 128
  const dTheta = arcRad / steps
  const radiusAt = (theta, frac) => {
    const taper = frac < 0.08 ? 0.65 + 0.35 * (frac / 0.08) : 1
    return 0.5 * ELLIPSE_STROKE * (1 + ELLIPSE_PERSP_SCALE * Math.sin(theta)) * taper
  }

  let prev = ellipsePoint(ELLIPSE_CX, ELLIPSE_CY, ELLIPSE_RX, ry, cosT, sinT, tailRad)
  let prevR = radiusAt(tailRad, 0)
  for (let s = 1; s <= steps; s++) {
    const theta = tailRad + s * dTheta
    const cur = ellipsePoint(ELLIPSE_CX, ELLIPSE_CY, ELLIPSE_RX, ry, cosT, sinT, theta)
    const curR = radiusAt(theta, s / steps)
    const pad = Math.max(prevR, curR) + aa + 0.5
    const x0 = Math.max(0, Math.floor(toLx(Math.min(prev.x, cur.x) - pad)))
    const x1 = Math.min(cw - 1, Math.ceil(toLx(Math.max(prev.x, cur.x) + pad)))
    const y0 = Math.max(0, Math.floor(toLy(Math.min(prev.y, cur.y) - pad)))
    const y1 = Math.min(ch - 1, Math.ceil(toLy(Math.max(prev.y, cur.y) + pad)))
    const abx = cur.x - prev.x
    const aby = cur.y - prev.y
    const len2 = abx * abx + aby * aby
    for (let ly = y0; ly <= y1; ly++) {
      const v = toV(ly)
      const row = ly * cw
      for (let lx = x0; lx <= x1; lx++) {
        const u = toU(lx)
        const h = len2 > 0 ? Math.min(1, Math.max(0, ((u - prev.x) * abx + (v - prev.y) * aby) / len2)) : 0
        const d = Math.hypot(u - (prev.x + abx * h), v - (prev.y + aby * h))
        const r = prevR + (curR - prevR) * h
        const sdf = d - r
        if (sdf >= aa) continue
        const cov = sdf <= -aa ? 255 : Math.round((0.5 - sdf / (2 * aa)) * 255)
        if (cov > mask[row + lx]) mask[row + lx] = cov
      }
    }
    prev = cur
    prevR = curR
  }

  // 顺时针燕尾箭头，与椭圆弧实心合并，零接缝。
  const head = ellipsePoint(ELLIPSE_CX, ELLIPSE_CY, ELLIPSE_RX, ry, cosT, sinT, headRad)
  const tLen = Math.hypot(head.tx, head.ty) || 1
  const ux = head.tx / tLen
  const uy = head.ty / tLen
  const nx = -uy
  const ny = ux
  const scale = 1 + ELLIPSE_PERSP_SCALE * head.z
  const tipLen = ELLIPSE_STROKE * 1.52 * scale
  const backLen = ELLIPSE_STROKE * 0.58 * scale
  const halfWing = ELLIPSE_STROKE * 1.15 * scale
  const tipX = head.x + ux * tipLen
  const tipY = head.y + uy * tipLen
  const baseX = head.x - ux * backLen
  const baseY = head.y - uy * backLen
  const wingLX = baseX + nx * halfWing
  const wingLY = baseY + ny * halfWing
  const wingRX = baseX - nx * halfWing
  const wingRY = baseY - ny * halfWing
  const notchX = head.x - ux * (backLen * 0.18)
  const notchY = head.y - uy * (backLen * 0.18)

  const minU = Math.min(tipX, wingLX, wingRX, notchX) - aa - 0.5
  const maxU = Math.max(tipX, wingLX, wingRX, notchX) + aa + 0.5
  const minV = Math.min(tipY, wingLY, wingRY, notchY) - aa - 0.5
  const maxV = Math.max(tipY, wingLY, wingRY, notchY) + aa + 0.5
  const ax0 = Math.max(0, Math.floor(toLx(minU)))
  const ax1 = Math.min(cw - 1, Math.ceil(toLx(maxU)))
  const ay0 = Math.max(0, Math.floor(toLy(minV)))
  const ay1 = Math.min(ch - 1, Math.ceil(toLy(maxV)))
  for (let ly = ay0; ly <= ay1; ly++) {
    const v = toV(ly)
    const row = ly * cw
    for (let lx = ax0; lx <= ax1; lx++) {
      const u = toU(lx)
      const sdf = Math.min(
        sdTriangle(u, v, tipX, tipY, wingLX, wingLY, notchX, notchY),
        sdTriangle(u, v, tipX, tipY, notchX, notchY, wingRX, wingRY)
      )
      if (sdf >= aa) continue
      const cov = sdf <= -aa ? 255 : Math.round((0.5 - sdf / (2 * aa)) * 255)
      if (cov > mask[row + lx]) mask[row + lx] = cov
    }
  }
  return mask
}

function renderEllipseCrop(ellipseMask, hull, flame, w, box, gap, cut, isIdle) {
  const cw = box.x1 - box.x0 + 1
  const ch = box.y1 - box.y0 + 1
  const rgba = Buffer.alloc(cw * ch * 4)
  const radTilt = (ELLIPSE_TILT_DEG * Math.PI) / 180
  const dnx = -Math.sin(radTilt)
  const dny = Math.cos(radTilt)
  const span = ELLIPSE_RX * ELLIPSE_ASPECT * 1.06
  const frontAlpha = isIdle ? ELLIPSE_IDLE_FRONT_OPACITY : ELLIPSE_FRONT_OPACITY
  const backAlpha = isIdle ? ELLIPSE_IDLE_BACK_OPACITY : ELLIPSE_BACK_OPACITY

  for (let ly = 0; ly < ch; ly++) {
    const y = box.y0 + ly
    const v = ELLIPSE_REF_MARGIN + ((ly + 0.5) / ch) * ELLIPSE_REF_INNER
    const row = ly * cw
    const fullRow = y * w
    for (let lx = 0; lx < cw; lx++) {
      const x = box.x0 + lx
      const u = ELLIPSE_REF_MARGIN + ((lx + 0.5) / cw) * ELLIPSE_REF_INNER
      const proj = ((u - ELLIPSE_CX) * dnx + (v - ELLIPSE_CY) * dny) / span
      const front = Math.min(1, Math.max(0, (proj + 1) * 0.5))
      let oa = ellipseMask[row + lx] * (backAlpha + (frontAlpha - backAlpha) * front)
      const fi = fullRow + x
      if (gap && gap[fi]) oa = 0
      if (cut) oa *= cut[fi] / 255
      const fa = flame[fi]
      const ha = hull[fi]
      let a
      if (isIdle) {
        a = over(ha, over(fa, oa))
      } else {
        const behind = over(ha, over(fa, oa))
        const ahead = over(ha, over(oa, fa))
        a = behind + (ahead - behind) * front
      }
      rgba[(row + lx) * 4 + 3] = Math.min(255, Math.round(a))
    }
  }
  return { cw, ch, rgba }
}

function renderCrop(orbit, hull, flame, w, h, cx, cy, box, rotDeg, orbitOpacity, gap, depth) {
  const rot = (-rotDeg * Math.PI) / 180
  const cos = Math.cos(rot)
  const sin = Math.sin(rot)
  const cw = box.x1 - box.x0 + 1
  const ch = box.y1 - box.y0 + 1
  const rgba = Buffer.alloc(cw * ch * 4)
  for (let y = box.y0; y <= box.y1; y++) {
    for (let x = box.x0; x <= box.x1; x++) {
      const dx = x - cx
      const dy = y - cy
      const sx = cx + dx * cos - dy * sin
      const sy = cy + dx * sin + dy * cos
      let oa = sampleAlpha(orbit, w, h, sx, sy) * orbitOpacity
      // 空闲时轨道不转。挖在目标像素上，缝就跟着这一帧的尾焰走。
      if (gap && gap[y * w + x]) oa = 0
      // 转动时箭尖外的缝是软的：里面挖空，边上把轨道收淡。
      if (depth?.cut) oa *= depth.cut[y * w + x] / 255
      const fa = flame[y * w + x]
      const ha = hull[y * w + x]
      let a
      if (depth) {
        const front = orbitFront(x, y, depth.axis, depth.span)
        oa *= ORBIT_BACK_OPACITY + (1 - ORBIT_BACK_OPACITY) * front
        // 后面：箭体和尾焰盖住轨道。前面：轨道压过尾焰，箭体仍盖住轨道。
        // 箭体始终盖住轨道，重叠处不把轨道画到箭身上。
        const behind = over(ha, over(fa, oa))
        const ahead = over(ha, over(oa, fa))
        a = behind + (ahead - behind) * front
      } else {
        // 箭体压在尾焰上，尾焰压在剩下的轨道上。
        a = over(ha, over(fa, oa))
      }
      rgba[((y - box.y0) * cw + (x - box.x0)) * 4 + 3] = Math.min(255, Math.round(a))
    }
  }
  return { cw, ch, rgba }
}

function writeTemplate(work, cropPath, size, dest) {
  const margin = size >= TRAY_PX ? TRAY_MARGIN : Math.max(1, Math.round((TRAY_MARGIN * size) / TRAY_PX))
  const inner = size - margin * 2
  const scaled = join(work, `tray-${size}.png`)
  sips('-z', String(inner), String(inner), cropPath, '--out', scaled)
  const decoded = decodePng(readFileSync(scaled))
  const out = Buffer.alloc(size * size * 4)
  for (let y = 0; y < inner; y++) {
    for (let x = 0; x < inner; x++) {
      const si = (y * inner + x) * decoded.bpp
      // 裁切图是黑底透明。sips 若丢掉 alpha，就用亮度还原形状。
      const alpha = decoded.bpp === 4 ? decoded.pixels[si + 3] : 255 - decoded.pixels[si]
      out[((y + margin) * size + (x + margin)) * 4 + 3] = alpha
    }
  }
  writeFileSync(dest, encodePng(size, size, out))
}

function shiftLayer(layer, w, h, dx, dy) {
  if (dx === 0 && dy === 0) return layer
  const out = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // 目标像素取自反方向，正数表示往右、往下。轨道不跟着动。
      out[y * w + x] = Math.round(sampleAlpha(layer, w, h, x - dx, y - dy))
    }
  }
  return out
}

function stretchFlame(flame, w, h, axis, extra) {
  if (extra <= 0) return flame
  // 沿焰轴把尾焰拉长：焰根不动，焰尖外移。横向宽度保持原样，不会在中段叠出一块更粗的焰身。
  let root = Infinity
  let tip = -Infinity
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (flame[y * w + x] < 16) continue
      const along = (x - axis.nose.x) * axis.ux + (y - axis.nose.y) * axis.uy
      if (along < root) root = along
      if (along > tip) tip = along
    }
  }
  const span = Math.max(1, tip - root)
  const px = -axis.uy
  const py = axis.ux
  const out = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const along = (x - axis.nose.x) * axis.ux + (y - axis.nose.y) * axis.uy
      if (along < root - 1 || along > tip + extra + 1) continue
      const sourceAlong = root + ((along - root) * span) / (span + extra)
      const perp = (x - axis.nose.x) * px + (y - axis.nose.y) * py
      const sx = axis.nose.x + axis.ux * sourceAlong + px * perp
      const sy = axis.nose.y + axis.uy * sourceAlong + py * perp
      out[y * w + x] = Math.round(sampleAlpha(flame, w, h, sx, sy))
    }
  }
  return out
}

function thickenFlame(flame, w, h, axis, radius) {
  if (radius <= 0) return flame
  // 加粗只加在焰身。越靠近焰尖，加粗越少，最长时焰尖仍收成尖，不会变成圆头。
  let root = Infinity
  let tip = -Infinity
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (flame[y * w + x] < 16) continue
      const along = (x - axis.nose.x) * axis.ux + (y - axis.nose.y) * axis.uy
      if (along < root) root = along
      if (along > tip) tip = along
    }
  }
  const span = Math.max(1, tip - root)
  const px = -axis.uy
  const py = axis.ux
  const out = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const along = (x - axis.nose.x) * axis.ux + (y - axis.nose.y) * axis.uy
      const t = (along - root) / span
      // 加粗沿焰身走到后段，只在靠近焰尖时收回，尖头还在。
      const local = t <= 0.7 ? radius : radius * Math.max(0, (1 - t) / 0.3)
      if (local <= 0.5) {
        out[y * w + x] = flame[y * w + x]
        continue
      }
      const steps = Math.max(1, Math.ceil(local))
      let m = 0
      for (let s = -steps; s <= steps; s++) {
        const offset = (s / steps) * local
        const a = sampleAlpha(flame, w, h, x - px * offset, y - py * offset)
        if (a > m) m = a
      }
      out[y * w + x] = Math.round(m)
    }
  }
  return out
}

function shadeFlame(flame, w, h, axis) {
  let root = Infinity
  let tip = -Infinity
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (flame[y * w + x] < 16) continue
      const t = (x - axis.nose.x) * axis.ux + (y - axis.nose.y) * axis.uy
      if (t < root) root = t
      if (t > tip) tip = t
    }
  }
  const span = Math.max(1, tip - root)
  const out = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      if (!flame[i]) continue
      const t = (x - axis.nose.x) * axis.ux + (y - axis.nose.y) * axis.uy
      const along = Math.min(1, Math.max(0, (t - root) / span))
      const opacity = FLAME_ROOT_OPACITY + (1 - FLAME_ROOT_OPACITY) * along
      out[i] = Math.round(flame[i] * opacity)
    }
  }
  return out
}

function withoutFlame(rocket, flame) {
  const out = new Uint8Array(rocket.length)
  // 箭体不含尾焰。尾焰单独按根部到焰尖的亮度画，箭体仍用原来的透明度。
  for (let i = 0; i < rocket.length; i++) out[i] = flame[i] > 24 ? 0 : rocket[i]
  return out
}

function idlePose(i) {
  // 0 和最后一帧回到原位。中间只往前探，不往反方向跳。
  const amount = Math.sin((Math.PI * i) / (IDLE_FRAMES - 1))
  return { launch: amount * IDLE_LAUNCH, flame: amount * IDLE_FLAME, thick: amount * IDLE_THICK }
}

function placeLayers(rocket, flame, w, h, axis, flameShift, pose) {
  const dx = -axis.ux * pose.launch
  const dy = -axis.uy * pose.launch
  const hull = shiftLayer(withoutFlame(rocket, flame), w, h, dx, dy)
  let flameMask = shiftLayer(flame, w, h, dx, dy)
  // 空闲加长用拉伸，不用整段后移再贴回焰根。后移会把焰根和焰身叠在一起，最长时中段变得过粗。
  if (pose.flame > 0) flameMask = stretchFlame(flameMask, w, h, axis, pose.flame)
  if (pose.thick > 0) flameMask = thickenFlame(flameMask, w, h, axis, pose.thick)
  const shift = flameShift
  // 尾焰蒙版要和画上去的尾焰在同一位置，渐变才落在焰尖上。
  const placed = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const sx = x - axis.ux * shift
      const sy = y - axis.uy * shift
      placed[y * w + x] = Math.round(sampleAlpha(flameMask, w, h, sx, sy))
    }
  }
  if (shift > 0) {
    let root = Infinity
    let tip = -Infinity
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (!flameMask[y * w + x]) continue
        const t = (x - axis.nose.x) * axis.ux + (y - axis.nose.y) * axis.uy
        if (t < root) root = t
        if (t > tip) tip = t
      }
    }
    const keepUntil = root + (tip - root) * 0.35
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x
        if (!flameMask[i]) continue
        const t = (x - axis.nose.x) * axis.ux + (y - axis.nose.y) * axis.uy
        if (t <= keepUntil && flameMask[i] > placed[i]) placed[i] = flameMask[i]
      }
    }
  }
  return { hull, placed, shaded: shadeFlame(placed, w, h, axis) }
}

function layerBounds(hull, shaded, w, h) {
  let minX = w
  let minY = h
  let maxX = -1
  let maxY = -1
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (Math.max(hull[y * w + x], shaded[y * w + x]) <= 0) continue
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
    }
  }
  return { minX, minY, maxX, maxY }
}

function includeBounds(box, bounds) {
  return {
    x0: Math.min(box.x0, bounds.minX),
    y0: Math.min(box.y0, bounds.minY),
    x1: Math.max(box.x1, bounds.maxX),
    y1: Math.max(box.y1, bounds.maxY)
  }
}

function padBox(box, w, h) {
  const padX = Math.max(1, Math.round((box.x1 - box.x0) * 0.03))
  const padY = Math.max(1, Math.round((box.y1 - box.y0) * 0.03))
  return {
    x0: Math.max(0, box.x0 - padX),
    y0: Math.max(0, box.y0 - padY),
    x1: Math.min(w - 1, box.x1 + padX),
    y1: Math.min(h - 1, box.y1 + padY)
  }
}

function emitFrame(
  work,
  orbit,
  rocket,
  flame,
  w,
  h,
  cx,
  cy,
  box,
  rotDeg,
  flameShift,
  axis,
  base,
  pose = { launch: 0, flame: 0, thick: 0 },
  orbitOpacity = 1,
  cutOrbit = false,
  depth = null,
  ellipseMask = null
) {
  const { hull, placed, shaded } = placeLayers(rocket, flame, w, h, axis, flameShift, pose)
  // 轮廓用降亮前的尾焰。焰根被压暗后，按透明度取边会少挖一圈。
  const gap = cutOrbit ? dilateMask(placed, w, h, IDLE_GAP) : null
  const crop = ellipseMask
    ? renderEllipseCrop(ellipseMask, hull, shaded, w, box, gap, cutOrbit ? null : depth?.cut ?? null, cutOrbit)
    : renderCrop(orbit, hull, shaded, w, h, cx, cy, box, rotDeg, orbitOpacity, gap, depth)
  const cropPath = join(work, `${base}-crop.png`)
  writeFileSync(cropPath, encodePng(crop.cw, crop.ch, crop.rgba))
  writeTemplate(work, cropPath, TRAY_PT, join(TRAY_DIR, `${base}.png`))
  writeTemplate(work, cropPath, TRAY_PX, join(TRAY_DIR, `${base}@2x.png`))
}

/**
 * orbit-apple：与 scripts/gen-logo-theme.mjs 同源的 Apple 雕塑火箭剪影（圆窗、曲面尾翼、
 * 水滴尾焰）+ 40° 后仰椭圆轨道与圆角箭头。通过本地 Electron 离屏 320px 超采样 Canvas 生成
 * 全部 29 组 20px (@1x) 与 40px (@2x) 模板帧，动效时序与状态机完全保持不变。
 */
function emitOrbitAppleFrames(work, outDir) {
  const electronBin = join(ROOT, '../node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
  const frames = [
    ...Array.from({ length: IDLE_FRAMES }, (_, i) => ({
      name: `idle-${String(i).padStart(2, '0')}`,
      kind: 'idle',
      idleAmt: Math.sin((Math.PI * i) / (IDLE_FRAMES - 1))
    })),
    ...Array.from({ length: LOOP_FRAMES }, (_, i) => ({
      name: `loop-${String(i).padStart(2, '0')}`,
      kind: 'loop',
      rotDeg: (360 * i) / LOOP_FRAMES,
      // 转动时尾焰保持加长。轨道盖在尾焰上面，圆环保持连续。
      flameShift: 0
    })),
    ...Array.from({ length: CLICK_FRAMES }, (_, i) => ({
      name: `click-${String(i).padStart(2, '0')}`,
      kind: 'click',
      rotDeg: (360 * i) / CLICK_FRAMES,
      flameShift: i < 4 ? 1 : 0
    })),
    { name: 'held', kind: 'held', rotDeg: 180, flameShift: 1 }
  ]

  const renderHtml = `<!doctype html><html><head><meta charset="utf-8"></head><body><script>
const S = 320;
function ellipseFrame(cx, cy, rx, ry, cosT, sinT, theta) {
  const ct = Math.cos(theta), st = Math.sin(theta);
  const lx = rx * ct, ly = ry * st;
  const x = cx + lx * cosT - ly * sinT, y = cy + lx * sinT + ly * cosT;
  const tx = -rx * st * cosT - ry * ct * sinT, ty = -rx * st * sinT + ry * ct * cosT;
  const tl = Math.hypot(tx, ty) || 1;
  return { x, y, ux: tx / tl, uy: ty / tl, nx: ty / tl, ny: -tx / tl, z: st };
}
function roundedPolyPath(pts, rad) {
  const path = new Path2D();
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n], curr = pts[i], next = pts[(i + 1) % n];
    const v1 = [prev[0] - curr[0], prev[1] - curr[1]], v2 = [next[0] - curr[0], next[1] - curr[1]];
    const l1 = Math.hypot(v1[0], v1[1]) || 1, l2 = Math.hypot(v2[0], v2[1]) || 1;
    const r = Math.min(rad, l1 * 0.35, l2 * 0.35);
    const pA = [curr[0] + (v1[0] / l1) * r, curr[1] + (v1[1] / l1) * r];
    const pB = [curr[0] + (v2[0] / l2) * r, curr[1] + (v2[1] / l2) * r];
    if (i === 0) path.moveTo(pA[0], pA[1]); else path.lineTo(pA[0], pA[1]);
    path.quadraticCurveTo(curr[0], curr[1], pB[0], pB[1]);
  }
  path.closePath();
  return path;
}
window.renderAppleTray = function(spec) {
  const work = document.createElement('canvas'); work.width = S; work.height = S;
  const ctx = work.getContext('2d');
  const orb = document.createElement('canvas'); orb.width = S; orb.height = S;
  const octx = orb.getContext('2d');
  const flm = document.createElement('canvas'); flm.width = S; flm.height = S;
  const fctx = flm.getContext('2d');
  const hul = document.createElement('canvas'); hul.width = S; hul.height = S;
  const hctx = hul.getContext('2d');

  const isIdle = spec.kind === 'idle';
  const idleAmt = spec.idleAmt || 0;
  const rotDeg = spec.rotDeg || 0;
  const flameShift = spec.flameShift || 0;

  // 320px 超采样画布。菜单栏高 22pt，图标画布仍是 20pt，内容放大到约 35px@40，
  // 四周仍留透明边，前探和最长尾焰都不贴边。
  const sc = 0.405;
  const ox = 160 - 512 * sc, oy = 160 - 512 * sc;

  const cx = ox + 508 * sc, cy = oy + 508 * sc;
  const rx = 342 * sc, ry = rx * 0.72;
  const radT = (40 * Math.PI) / 180, cosT = Math.cos(radT), sinT = Math.sin(radT);
  const dnx = -sinT, dny = cosT, span = ry * 1.08;
  const headRad = ((225 + rotDeg) * Math.PI) / 180;
  const arcRad = (296 * Math.PI) / 180;
  const tailRad = headRad - arcRad;
  const baseW = 21.5;
  const persp = 0.13;
  const steps = 140;

  const outer = [], inner = [];
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    const th = tailRad + arcRad * u;
    const f = ellipseFrame(cx, cy, rx, ry, cosT, sinT, th);
    const tailTaper = u < 0.08 ? 0.80 + 0.20 * (u / 0.08) : 1;
    const w = baseW * (1 + persp * f.z) * tailTaper;
    outer.push([f.x + f.nx * 0.5 * w, f.y + f.ny * 0.5 * w]);
    inner.push([f.x - f.nx * 0.5 * w, f.y - f.ny * 0.5 * w]);
  }
  const fs = ellipseFrame(cx, cy, rx, ry, cosT, sinT, tailRad);
  const ws = baseW * (1 + persp * fs.z) * 0.80;
  const bodyPath = new Path2D();
  bodyPath.moveTo(outer[0][0], outer[0][1]);
  for (let i = 1; i < outer.length; i++) bodyPath.lineTo(outer[i][0], outer[i][1]);
  for (let i = inner.length - 1; i >= 0; i--) bodyPath.lineTo(inner[i][0], inner[i][1]);
  for (let k = 1; k < 12; k++) {
    const a = Math.PI + (Math.PI * k) / 12;
    bodyPath.lineTo(fs.x + fs.nx * Math.cos(a) * ws * 0.5 + fs.ux * Math.sin(a) * ws * 0.5,
                    fs.y + fs.ny * Math.cos(a) * ws * 0.5 + fs.uy * Math.sin(a) * ws * 0.5);
  }
  bodyPath.closePath();

  const fe = ellipseFrame(cx, cy, rx, ry, cosT, sinT, headRad);
  const we = baseW * (1 + persp * fe.z);
  const pt = (along, across) => [fe.x + fe.ux * along + fe.nx * across, fe.y + fe.uy * along + fe.ny * across];
  const arrowPath = roundedPolyPath([
    pt(we * 1.68, 0),
    pt(-we * 0.46, we * 1.12),
    pt(-we * 0.08, 0),
    pt(-we * 0.46, -we * 1.12)
  ], 4.2);

  octx.fillStyle = '#000';
  octx.fill(bodyPath);
  octx.fill(arrowPath);

  const backA = isIdle ? 0.26 : 0.36;
  const frontA = isIdle ? 0.56 : 1.0;
  const grad = octx.createLinearGradient(cx - dnx * span, cy - dny * span, cx + dnx * span, cy + dny * span);
  grad.addColorStop(0, 'rgba(0,0,0,' + backA + ')');
  grad.addColorStop(1, 'rgba(0,0,0,' + frontA + ')');
  octx.save();
  octx.globalCompositeOperation = 'source-in';
  octx.fillStyle = grad;
  octx.fillRect(0, 0, S, S);
  octx.restore();

  const rcx = ox + 526 * sc, rcy = oy + 484 * sc;
  const launchPx = idleAmt * 15;

  // 雕塑火箭主体（与 gen-logo-theme.mjs 同一套曲面机身 + 尾翼 + 圆窗镂空）
  hctx.save();
  hctx.translate(rcx, rcy);
  hctx.rotate((40.2 * Math.PI) / 180);
  hctx.translate(0, -launchPx);
  hctx.scale(sc, sc);

  hctx.fillStyle = '#000';
  for (const side of [-1, 1]) {
    hctx.beginPath();
    hctx.moveTo(side * 66, 18);
    hctx.bezierCurveTo(side * 126, 52, side * 146, 98, side * 144, 152);
    hctx.quadraticCurveTo(side * 142, 176, side * 118, 168);
    hctx.bezierCurveTo(side * 96, 158, side * 78, 142, side * 52, 134);
    hctx.closePath();
    hctx.fill();
  }
  hctx.beginPath();
  hctx.moveTo(-42, 126); hctx.lineTo(42, 126);
  hctx.quadraticCurveTo(50, 148, 45, 160);
  hctx.quadraticCurveTo(0, 170, -45, 160);
  hctx.quadraticCurveTo(-50, 148, -42, 126);
  hctx.closePath();
  hctx.fill();

  hctx.beginPath();
  hctx.moveTo(0, -346);
  hctx.bezierCurveTo(68, -264, 96, -148, 90, -10);
  hctx.bezierCurveTo(85, 62, 70, 110, 56, 136);
  hctx.quadraticCurveTo(0, 146, -56, 136);
  hctx.bezierCurveTo(-70, 110, -85, 62, -90, -10);
  hctx.bezierCurveTo(-96, -148, -68, -264, 0, -346);
  hctx.closePath();
  hctx.fill();

  hctx.globalCompositeOperation = 'destination-out';
  hctx.beginPath();
  hctx.arc(0, -72, 39, 0, Math.PI * 2);
  hctx.fill();
  hctx.restore();

  // 水滴推进尾焰：空闲时沿焰轴拉长微粗、焰尖收尖；忙碌/点击按相位微伸缩
  // 焰根离开喷口一小段。缩到 40px 后大约 1px。
  // 空闲静止仍用这一长度。转动、点击和固定姿势再加长一截，焰尖下面仍留透明边。
  // 空闲拉到最长时只再多一点。
  const flameRootGap = 26;
  const flameBase = 256;
  const flameIdle = 100;
  const flameBusy = 72;
  const fLen = flameBase + idleAmt * flameIdle + (isIdle ? 0 : flameBusy) + (flameShift > 0 ? 44 : flameShift < 0 ? -36 : 0);
  const fWid = 1.0 + idleAmt * 0.22;
  const drawFlame = (tctx, extraPad = 0) => {
    tctx.save();
    tctx.translate(rcx, rcy);
    tctx.rotate((40.2 * Math.PI) / 180);
    tctx.translate(0, -launchPx);
    tctx.scale(sc, sc);
    const topY = 172 + flameRootGap - extraPad * 0.3;
    const len = fLen - flameRootGap + extraPad * 1.05;
    const rxF = 42 * fWid + extraPad;
    tctx.beginPath();
    tctx.moveTo(-rxF * 0.70, topY);
    tctx.bezierCurveTo(-rxF * 1.02, topY + len * 0.26, -rxF * 0.24, topY + len * 0.74, 0, topY + len);
    tctx.bezierCurveTo(rxF * 0.24, topY + len * 0.74, rxF * 1.02, topY + len * 0.26, rxF * 0.70, topY);
    tctx.closePath();
    tctx.fill();
    tctx.restore();
  };
  fctx.fillStyle = '#000';
  drawFlame(fctx, 0);
  fctx.save();
  fctx.translate(rcx, rcy);
  fctx.rotate((40.2 * Math.PI) / 180);
  fctx.translate(0, -launchPx);
  fctx.scale(sc, sc);
  fctx.globalCompositeOperation = 'source-in';
  const fg = fctx.createLinearGradient(0, 172 + flameRootGap, 0, 172 + fLen);
  fg.addColorStop(0, 'rgba(0,0,0,0.62)');
  fg.addColorStop(0.55, 'rgba(0,0,0,0.92)');
  fg.addColorStop(1, 'rgba(0,0,0,1.0)');
  fctx.fillStyle = fg;
  fctx.fillRect(-160, 150, 320, fLen + 80);
  fctx.restore();

  // 空闲时尾焰外扩一圈挖掉轨道，缝跟着尾焰走。
  // 转动、点击、固定姿势不挖，轨道保持完整并盖住尾焰。
  // 箭身范围内仍清空轨道，避免透过圆窗。转动时箭尖一侧另留缝。
  if (isIdle) {
    octx.save();
    octx.globalCompositeOperation = 'destination-out';
    octx.fillStyle = '#000';
    drawFlame(octx, 48);
    octx.restore();
  }
  if (!isIdle) {
    octx.save();
    octx.translate(rcx, rcy);
    octx.rotate((40.2 * Math.PI) / 180);
    octx.scale(sc, sc);
    octx.globalCompositeOperation = 'destination-out';
    const ng = octx.createRadialGradient(0, -245, 76, 0, -245, 134);
    ng.addColorStop(0, 'rgba(0,0,0,1)');
    ng.addColorStop(1, 'rgba(0,0,0,0)');
    octx.fillStyle = ng;
    octx.beginPath();
    octx.arc(0, -245, 136, 0, Math.PI * 2);
    octx.fill();
    octx.restore();
  }

  octx.save();
  octx.translate(rcx, rcy);
  octx.rotate((40.2 * Math.PI) / 180);
  octx.translate(0, -launchPx);
  octx.scale(sc, sc);
  octx.globalCompositeOperation = 'destination-out';
  octx.fillStyle = '#000';
  octx.beginPath();
  octx.moveTo(0, -356);
  octx.bezierCurveTo(78, -270, 108, -148, 100, -10);
  octx.bezierCurveTo(95, 62, 80, 114, 66, 144);
  octx.quadraticCurveTo(0, 154, -66, 144);
  octx.bezierCurveTo(-80, 114, -95, 62, -100, -10);
  octx.bezierCurveTo(-108, -148, -78, -270, 0, -356);
  octx.closePath();
  octx.fill();
  octx.restore();

  if (isIdle) {
    ctx.drawImage(orb, 0, 0);
    ctx.drawImage(flm, 0, 0);
  } else {
    // 轨道盖住尾焰。先按轨道实心轮廓去掉底下的火焰，再画完整轨道，半透明段也不会透出火焰。
    const mask = document.createElement('canvas'); mask.width = S; mask.height = S;
    const mctx = mask.getContext('2d');
    mctx.drawImage(orb, 0, 0);
    const img = mctx.getImageData(0, 0, S, S);
    const px = img.data;
    for (let i = 0; i < px.length; i += 4) {
      const a = px[i + 3];
      px[i] = 0; px[i + 1] = 0; px[i + 2] = 0;
      px[i + 3] = a > 16 ? 255 : 0;
    }
    mctx.putImageData(img, 0, 0);
    fctx.save();
    fctx.globalCompositeOperation = 'destination-out';
    fctx.drawImage(mask, 0, 0);
    fctx.restore();
    ctx.drawImage(flm, 0, 0);
    ctx.drawImage(orb, 0, 0);
  }
  ctx.drawImage(hul, 0, 0);

  const down = (sz) => {
    const c = document.createElement('canvas'); c.width = sz; c.height = sz;
    const d = c.getContext('2d');
    d.imageSmoothingEnabled = true;
    d.imageSmoothingQuality = 'high';
    d.drawImage(work, 0, 0, sz, sz);
    // 严格保证四周 1px 透明边，绝不贴到画布边缘
    d.clearRect(0, 0, sz, 1);
    d.clearRect(0, sz - 1, sz, 1);
    d.clearRect(0, 0, 1, sz);
    d.clearRect(sz - 1, 0, 1, sz);
    return c.toDataURL('image/png');
  };
  return { p1: down(${TRAY_PT}), p2: down(${TRAY_PX}) };
};
</script></body></html>`

  const htmlPath = join(work, 'apple-tray.html')
  const runnerPath = join(work, 'apple-tray-runner.cjs')
  const profileDir = join(work, 'profile')
  writeFileSync(htmlPath, renderHtml)
  writeFileSync(
    runnerPath,
    `const { app, BrowserWindow } = require('electron')
const { writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { pathToFileURL } = require('node:url')

if (process.platform === 'darwin' && app.dock) app.dock.hide()
app.setActivationPolicy?.('accessory')

const FRAMES = ${JSON.stringify(frames)}
const OUT_DIR = ${JSON.stringify(outDir)}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 64, height: 64, show: false,
    webPreferences: { offscreen: true, contextIsolation: false }
  })
  await win.loadURL(pathToFileURL(${JSON.stringify(htmlPath)}).href)
  for (const spec of FRAMES) {
    const { p1, p2 } = await win.webContents.executeJavaScript('window.renderAppleTray(' + JSON.stringify(spec) + ')')
    writeFileSync(join(OUT_DIR, spec.name + '.png'), Buffer.from(p1.replace(/^data:image\\/png;base64,/, ''), 'base64'))
    writeFileSync(join(OUT_DIR, spec.name + '@2x.png'), Buffer.from(p2.replace(/^data:image\\/png;base64,/, ''), 'base64'))
  }
  app.quit()
}).catch((err) => { console.error(err); app.exit(1) })
`
  )
  execFileSync(electronBin, [runnerPath, `--user-data-dir=${profileDir}`], { stdio: 'inherit' })
}

const work = mkdtempSync(join(tmpdir(), 'launcher-tray-'))
try {
  mkdirSync(TRAY_DIR, { recursive: true })
  if (STYLE === 'orbit-apple') {
    emitOrbitAppleFrames(work, TRAY_DIR)
    if (STYLE === readActiveStyle()) copyFrames(TRAY_DIR, APP_TRAY)
    writeActiveStyle(readActiveStyle())
    console.log(`tray frames ${STYLE} → ${TRAY_DIR}`)
    rmSync(work, { recursive: true, force: true })
    process.exit(0)
  }
  const sourcePng = join(work, 'source.png')
  const bigPng = join(work, 'big.png')
  sips('-s', 'format', 'png', SRC, '--out', sourcePng)
  sips('-z', '1024', '1024', sourcePng, '--out', bigPng)
  const big = decodePng(readFileSync(bigPng))
  const alpha = cutoutAlpha(big.pixels, big.bpp, big.w, big.h)
  const { cx, cy, radius } = fitOrbit(alpha, big.w, big.h)
  const separated = separate(alpha, big.w, big.h, cx, cy, radius)
  const orbit = separated.orbit
  const { rocket, flame } = separated
  const axis = flameAxis(rocket, big.w, big.h)
  // 裁切框要包住静止轮廓，也要包住空闲前探和点击时拉长的尾焰。
  // 只按静止图裁，箭尖前探后会超出上沿，尾焰最长时也会贴边。
  let box = contentBox(alpha, big.w, big.h)
  const peak = placeLayers(rocket, flame, big.w, big.h, axis, 0, idlePose(4))
  const stretched = placeLayers(rocket, flame, big.w, big.h, axis, FLAME_SHIFT, {
    launch: 0,
    flame: 0,
    thick: 0
  })
  box = includeBounds(box, layerBounds(peak.hull, peak.shaded, big.w, big.h))
  box = includeBounds(box, layerBounds(stretched.hull, stretched.shaded, big.w, big.h))
  box = padBox(box, big.w, big.h)
  // 前后跨度按静止箭身和尾焰取。转动时火箭不挪，跨度不用每帧重算。
  const depthSpan = axisSpan(rocket, big.w, big.h, axis)
  // 转动时火箭不挪，箭尖外的缝可以只算一次。
  const restHull = placeLayers(rocket, flame, big.w, big.h, axis, 0, {
    launch: 0,
    flame: 0,
    thick: 0
  }).hull
  // orbit-flat 不传 depth，转动时仍走整圈全亮、不挖箭尖缝的画法。
  const isEllipse = STYLE === 'orbit-ellipse'
  const depth =
    STYLE === 'orbit-depth'
      ? { axis, span: depthSpan, cut: noseCut(restHull, big.w, big.h, axis, depthSpan) }
      : isEllipse
        ? {
            axis,
            span: depthSpan,
            cut: noseCut(restHull, big.w, big.h, axis, depthSpan, ELLIPSE_NOSE_GAP, ELLIPSE_NOSE_FADE)
          }
        : null
  // orbit-ellipse 在同一旋转角下椭圆蒙版不变，按角度缓存复用（idle 8 帧与 loop-00 / click-00 共享 0°）。
  const ellipseCache = new Map()
  const ellipseFor = (deg) => {
    if (!isEllipse) return null
    const key = ((deg % 360) + 360) % 360
    if (!ellipseCache.has(key)) ellipseCache.set(key, rasterizeEllipseOrbit(box, key))
    return ellipseCache.get(key)
  }

  for (let i = 0; i < IDLE_FRAMES; i++) {
    emitFrame(
      work,
      orbit,
      rocket,
      flame,
      big.w,
      big.h,
      cx,
      cy,
      box,
      0,
      0,
      axis,
      `idle-${String(i).padStart(2, '0')}`,
      idlePose(i),
      IDLE_ORBIT_OPACITY,
      true,
      null,
      ellipseFor(0)
    )
  }
  emitFrame(
    work,
    orbit,
    rocket,
    flame,
    big.w,
    big.h,
    cx,
    cy,
    box,
    0,
    0,
    axis,
    'loop-00',
    undefined,
    1,
    false,
    depth,
    ellipseFor(0)
  )
  for (let i = 1; i < LOOP_FRAMES; i++) {
    const flameShift = i >= 6 ? -FLAME_SHIFT : 0
    const deg = (360 * i) / LOOP_FRAMES
    emitFrame(
      work,
      orbit,
      rocket,
      flame,
      big.w,
      big.h,
      cx,
      cy,
      box,
      deg,
      flameShift,
      axis,
      `loop-${String(i).padStart(2, '0')}`,
      undefined,
      1,
      false,
      depth,
      ellipseFor(deg)
    )
  }
  for (let i = 0; i < CLICK_FRAMES; i++) {
    const flameShift = i < 4 ? FLAME_SHIFT : 0
    const deg = (360 * i) / CLICK_FRAMES
    emitFrame(
      work,
      orbit,
      rocket,
      flame,
      big.w,
      big.h,
      cx,
      cy,
      box,
      deg,
      flameShift,
      axis,
      `click-${String(i).padStart(2, '0')}`,
      undefined,
      1,
      false,
      depth,
      ellipseFor(deg)
    )
  }
  emitFrame(
    work,
    orbit,
    rocket,
    flame,
    big.w,
    big.h,
    cx,
    cy,
    box,
    180,
    FLAME_SHIFT,
    axis,
    'held',
    undefined,
    1,
    false,
    depth,
    ellipseFor(180)
  )
  // 当前样式才写进菜单栏读取的 tray/。另一套只留在自己的目录里，方便以后切回去。
  if (STYLE === readActiveStyle()) copyFrames(TRAY_DIR, APP_TRAY)
  writeActiveStyle(readActiveStyle())
  console.log(`tray frames ${STYLE} → ${TRAY_DIR}`)
} finally {
  rmSync(work, { recursive: true, force: true })
}

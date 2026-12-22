// 菜单栏动画帧。第 0 帧直接复制现有模板图，空闲时和现在一样。
// 其余帧从同一张插画抠出轨道和火箭：缺口绕火箭转，尾焰只改长度。
// 运行：node scripts/gen-tray-frames.mjs

import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync, inflateSync } from 'node:zlib'

const ROOT = dirname(fileURLToPath(import.meta.url))
const SRC = join(ROOT, '../resources/app-logo-src/app-icon.png')
const OUT_DIR = join(ROOT, '../resources/logo/rocketOrbit2')
const TRAY_DIR = join(OUT_DIR, 'tray')

const LOOP_FRAMES = 12
const CLICK_FRAMES = 8
// 源图约 940px 高。平移 55px 落到 16px 上约 1px，落到 32px 上约 2px。
const FLAME_SHIFT = 55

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

function shiftFlame(rocket, flame, w, h, axis, shift) {
  if (shift === 0) return rocket
  const out = Uint8Array.from(rocket)
  for (let i = 0; i < w * h; i++) if (flame[i]) out[i] = 0
  // 先铺平移后的尾焰，再把箭体上被清掉、但本来不是尾焰的像素补回去。
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      if (!flame[i] && rocket[i] > out[i]) out[i] = rocket[i]
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const sx = x - axis.ux * shift
      const sy = y - axis.uy * shift
      const moved = sampleAlpha(flame, w, h, sx, sy)
      const i = y * w + x
      if (moved > out[i]) out[i] = Math.round(moved)
    }
  }
  if (shift > 0) {
    // 拉长时焰根留在原处，尾焰不会离开箭体。根部按沿轴投影取靠近喷口的一段。
    let root = Infinity
    let tip = -Infinity
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (!flame[y * w + x]) continue
        const t = (x - axis.nose.x) * axis.ux + (y - axis.nose.y) * axis.uy
        if (t < root) root = t
        if (t > tip) tip = t
      }
    }
    const keepUntil = root + (tip - root) * 0.35
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x
        if (!flame[i]) continue
        const t = (x - axis.nose.x) * axis.ux + (y - axis.nose.y) * axis.uy
        if (t <= keepUntil && flame[i] > out[i]) out[i] = flame[i]
      }
    }
  }
  return out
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
  const padX = Math.max(1, Math.round((x1 - x0) * 0.03))
  const padY = Math.max(1, Math.round((y1 - y0) * 0.03))
  return {
    x0: Math.max(0, x0 - padX),
    y0: Math.max(0, y0 - padY),
    x1: Math.min(w - 1, x1 + padX),
    y1: Math.min(h - 1, y1 + padY)
  }
}

function renderCrop(orbit, rocket, w, h, cx, cy, box, rotDeg) {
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
      const oa = sampleAlpha(orbit, w, h, sx, sy)
      const ra = rocket[y * w + x]
      // 火箭和尾焰压在轨道上面。轨道转过去时，箭体轮廓不能被缺口或圆环吃掉。
      const a = Math.round(ra + oa * (1 - ra / 255))
      rgba[((y - box.y0) * cw + (x - box.x0)) * 4 + 3] = Math.min(255, a)
    }
  }
  return { cw, ch, rgba }
}

function writeTemplate(work, cropPath, size, dest) {
  const scaled = join(work, `tray-${size}.png`)
  sips('-z', String(size), String(size), cropPath, '--out', scaled)
  const decoded = decodePng(readFileSync(scaled))
  const out = Buffer.alloc(size * size * 4)
  for (let i = 0; i < size * size; i++) {
    // 裁切图是黑底透明。sips 若丢掉 alpha，就用亮度还原形状。
    out[i * 4 + 3] =
      decoded.bpp === 4 ? decoded.pixels[i * 4 + 3] : 255 - decoded.pixels[i * decoded.bpp]
  }
  writeFileSync(dest, encodePng(size, size, out))
}

function emitFrame(work, orbit, rocket, flame, w, h, cx, cy, box, rotDeg, flameShift, axis, base) {
  const body = shiftFlame(rocket, flame, w, h, axis, flameShift)
  const crop = renderCrop(orbit, body, w, h, cx, cy, box, rotDeg)
  const cropPath = join(work, `${base}-crop.png`)
  writeFileSync(cropPath, encodePng(crop.cw, crop.ch, crop.rgba))
  writeTemplate(work, cropPath, 16, join(TRAY_DIR, `${base}.png`))
  writeTemplate(work, cropPath, 32, join(TRAY_DIR, `${base}@2x.png`))
}

const work = mkdtempSync(join(tmpdir(), 'launcher-tray-'))
try {
  mkdirSync(TRAY_DIR, { recursive: true })
  copyFileSync(join(OUT_DIR, 'iconTemplate.png'), join(TRAY_DIR, 'loop-00.png'))
  copyFileSync(join(OUT_DIR, 'iconTemplate@2x.png'), join(TRAY_DIR, 'loop-00@2x.png'))

  const sourcePng = join(work, 'source.png')
  const bigPng = join(work, 'big.png')
  sips('-s', 'format', 'png', SRC, '--out', sourcePng)
  sips('-z', '1024', '1024', sourcePng, '--out', bigPng)
  const big = decodePng(readFileSync(bigPng))
  const alpha = cutoutAlpha(big.pixels, big.bpp, big.w, big.h)
  const { cx, cy, radius } = fitOrbit(alpha, big.w, big.h)
  const { orbit, rocket, flame } = separate(alpha, big.w, big.h, cx, cy, radius)
  const axis = flameAxis(rocket, big.w, big.h)
  const box = contentBox(alpha, big.w, big.h)

  for (let i = 1; i < LOOP_FRAMES; i++) {
    const flameShift = i >= 6 ? -FLAME_SHIFT : 0
    emitFrame(work, orbit, rocket, flame, big.w, big.h, cx, cy, box, (360 * i) / LOOP_FRAMES, flameShift, axis, `loop-${String(i).padStart(2, '0')}`)
  }
  for (let i = 0; i < CLICK_FRAMES; i++) {
    const flameShift = i < 4 ? FLAME_SHIFT : 0
    emitFrame(work, orbit, rocket, flame, big.w, big.h, cx, cy, box, (360 * i) / CLICK_FRAMES, flameShift, axis, `click-${String(i).padStart(2, '0')}`)
  }
  emitFrame(work, orbit, rocket, flame, big.w, big.h, cx, cy, box, 180, FLAME_SHIFT, axis, 'held')
  console.log(`tray frames → ${TRAY_DIR}`)
} finally {
  rmSync(work, { recursive: true, force: true })
}

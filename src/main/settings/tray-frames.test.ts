import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { inflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'

const dir = join(process.cwd(), 'resources/logo/rocketOrbit2')
const tray = join(dir, 'tray')
const styles = join(process.cwd(), 'resources/tray-styles')

function pngSize(path: string): { width: number; height: number } {
  const buf = readFileSync(path)
  expect(buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true)
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
}

const names = [
  ...Array.from({ length: 8 }, (_, i) => `idle-${String(i).padStart(2, '0')}`),
  ...Array.from({ length: 12 }, (_, i) => `loop-${String(i).padStart(2, '0')}`),
  ...Array.from({ length: 8 }, (_, i) => `click-${String(i).padStart(2, '0')}`),
  'held'
]

describe('tray animation frames', () => {
  it('循环、点击和固定姿势都有 20px 与 40px 模板图，四周留边', () => {
    const files = readdirSync(tray).sort()
    const expected = names.flatMap((name) => [`${name}.png`, `${name}@2x.png`]).sort()
    expect(files).toEqual(expected)
    for (const name of names) {
      expect(pngSize(join(tray, `${name}.png`))).toEqual({ width: 20, height: 20 })
      expect(pngSize(join(tray, `${name}@2x.png`))).toEqual({ width: 40, height: 40 })
      // 尾焰放到最长、箭尖前探到顶时，也不能贴到画布边上被裁掉。
      expect(edgeAlpha(alphaOf(join(tray, `${name}@2x.png`), 40), 40)).toBe(0)
      expect(edgeAlpha(alphaOf(join(tray, `${name}.png`), 20), 20)).toBe(0)
    }
  })

  it('转动起始帧外框与静态模板一致、空闲时轨道变淡、圆窗镂空清晰、箭尖交接处留缝', () => {
    const loop = alphaOf(join(tray, 'loop-00.png'))
    const template = alphaOf(join(dir, 'iconTemplate.png'))
    const loopBox = bounds(loop, 20)
    const templateBox = bounds(template, 20)
    expect(loopBox.x1 - loopBox.x0).toBeGreaterThanOrEqual(templateBox.x1 - templateBox.x0 - 1)
    expect(loopBox.y1 - loopBox.y0).toBeGreaterThanOrEqual(templateBox.y1 - templateBox.y0 - 1)
    expect(opaque(loop)).toBeGreaterThan(opaque(template) * 0.9)
    expect(opaque(loop)).toBeLessThan(opaque(template) * 1.1)

    const idle = alphaOf(join(tray, 'idle-00@2x.png'), 40)
    const busy = alphaOf(join(tray, 'loop-00@2x.png'), 40)
    // 左侧中上弧段不和箭体、尾焰重叠。
    const idleOrbit = idle[14 * 40 + 5]
    const busyOrbit = busy[14 * 40 + 5]
    expect(busyOrbit).toBeGreaterThan(180)
    expect(idleOrbit).toBeGreaterThan(40)
    expect(idleOrbit).toBeLessThan(busyOrbit * 0.7)
    // 箭身中央带苹果极简圆窗镂空：两侧实心，中间透明，不糊成实块。
    expect(busy[15 * 40 + 19]).toBeGreaterThan(200)
    expect(busy[15 * 40 + 22]).toBeLessThan(24)
    expect(busy[15 * 40 + 25]).toBeGreaterThan(200)
    // 焰尖在左下，要比空闲轨道亮。
    let tip = 0
    for (let y = 26; y < 40; y++) {
      for (let x = 0; x < 16; x++) tip = Math.max(tip, idle[y * 40 + x])
    }
    expect(tip).toBeGreaterThan(idleOrbit + 40)
    // 转动和点击时，尾焰一侧的轨道回到全亮。箭尖一侧变暗，中间平滑过渡。
    const held = alphaOf(join(tray, 'held@2x.png'), 40)
    const click = alphaOf(join(tray, 'click-00@2x.png'), 40)
    expect(click[14 * 40 + 5]).toBeGreaterThan(180)
    expect(click[6 * 40 + 15]).toBeLessThan(click[14 * 40 + 5] - 40)
    expect(click[32 * 40 + 16]).toBeGreaterThan(click[14 * 40 + 5])
    // 固定姿势转了半圈。上沿靠近箭尖，比底部前弧暗。
    expect(held[6 * 40 + 18]).toBeGreaterThan(80)
    expect(held[6 * 40 + 18]).toBeLessThan(held[32 * 40 + 22] - 40)
    // 箭尖保持完整，轨道不盖到箭身上。
    expect(held[7 * 40 + 29]).toBeGreaterThan(200)
    // 箭尖和后弧交接处留柔和缝：轨道在左，缝接近透明，箭尖在右。
    expect(held[7 * 40 + 21]).toBeGreaterThan(60)
    expect(held[7 * 40 + 24]).toBeLessThan(24)
    expect(held[7 * 40 + 25]).toBeLessThan(24)
    expect(held[7 * 40 + 27]).toBeGreaterThan(200)
  })

  it('转动时椭圆轨道从箭尖后侧渐亮到尾焰前侧，左侧弧也跟着过渡', () => {
    const loop = alphaOf(join(tray, 'loop-00@2x.png'), 40)
    const top = loop[6 * 40 + 15]
    const upper = loop[14 * 40 + 5]
    const lower = loop[23 * 40 + 7]
    const front = loop[32 * 40 + 16]
    expect(top).toBeLessThan(upper)
    expect(upper).toBeLessThan(lower)
    expect(lower).toBeLessThanOrEqual(front)
    expect(front).toBeGreaterThan(220)
    // 底部前弧保持高亮，没有被一起压暗。
    expect(loop[32 * 40 + 18]).toBeGreaterThan(220)
  })

  it('空闲时尾焰和椭圆轨道留缝，缝跟着尾焰外移', () => {
    const rest = alphaOf(join(tray, 'idle-00@2x.png'), 40)
    const peak = alphaOf(join(tray, 'idle-04@2x.png'), 40)
    const loop = alphaOf(join(tray, 'loop-00@2x.png'), 40)
    // 左下：尾焰在左，椭圆前弧在右。中间要有一段接近透明的缝。
    // 尾焰加长后，这一行的焰边比上一版更靠右，缝也跟着右移一格。
    expect(rest[30 * 40 + 10]).toBeGreaterThan(100)
    expect(rest[30 * 40 + 13]).toBeLessThan(24)
    expect(rest[30 * 40 + 15]).toBeGreaterThan(80)
    // 尾焰变长加粗后，缝跟着往右外移，不是固定挖掉同一块。
    expect(peak[32 * 40 + 10]).toBeGreaterThan(100)
    expect(rest[32 * 40 + 10]).toBeLessThan(24)
    expect(peak[32 * 40 + 12]).toBeLessThan(24)
    expect(peak[32 * 40 + 14]).toBeGreaterThan(80)
    // 尾焰拉长后焰尖更靠下，缝仍贴着这一帧的焰边。
    expect(flameTip(peak)).toBeGreaterThan(flameTip(rest))
    // 转动时轨道盖住尾焰，交叉处保持连续，不再挖出缝。
    expect(loop[30 * 40 + 11]).toBeGreaterThan(180)
    expect(loop[30 * 40 + 13]).toBeGreaterThan(180)
    expect(loop[30 * 40 + 15]).toBeGreaterThan(180)
    expect(flameTip(loop)).toBeGreaterThanOrEqual(35)
    // 左侧中上段不挨着尾焰，空闲轨道还在。
    expect(rest[14 * 40 + 5]).toBeGreaterThan(40)
    // 尾焰最长时，焰尖下面还留着透明边，不会贴到画布底边。
    expect(bounds(peak, 40).y1).toBeLessThanOrEqual(36)
    // 最长时焰身可以更粗，焰尖仍要收窄，不能变成圆头。
    expect(flameWidth(peak, 35)).toBeLessThanOrEqual(2)
    expect(flameWidth(peak, 30)).toBeGreaterThan(flameWidth(peak, 35))
  })

  it('转动时尾焰不比静止图短，轨道盖住尾焰且交叉处不断开', () => {
    const still = flameTip(alphaOf(join(tray, 'loop-00@2x.png'), 40))
    const idle = alphaOf(join(tray, 'idle-00@2x.png'), 40)
    // 空闲仍留缝。转动起始帧同一位置改成轨道盖住尾焰。
    expect(idle[30 * 40 + 13]).toBeLessThan(24)
    for (let i = 0; i < 12; i++) {
      const frame = alphaOf(join(tray, `loop-${String(i).padStart(2, '0')}@2x.png`), 40)
      expect(flameTip(frame)).toBeGreaterThanOrEqual(still)
    }
    const loop = alphaOf(join(tray, 'loop-00@2x.png'), 40)
    expect(loop[30 * 40 + 12]).toBeGreaterThan(180)
    expect(loop[30 * 40 + 13]).toBeGreaterThan(180)
    expect(loop[30 * 40 + 14]).toBeGreaterThan(180)
    const click = alphaOf(join(tray, 'click-00@2x.png'), 40)
    expect(click[30 * 40 + 13]).toBeGreaterThan(180)
  })

  it('四套轨道样式用标识分开，当前菜单栏用 orbit-apple，既有样式仍完整保留', () => {
    const catalog = JSON.parse(readFileSync(join(styles, 'styles.json'), 'utf8')) as {
      active: string
      styles: Record<string, string>
    }
    expect(catalog.active).toBe('orbit-apple')
    expect(Object.keys(catalog.styles).sort()).toEqual([
      'orbit-apple',
      'orbit-depth',
      'orbit-ellipse',
      'orbit-flat'
    ])

    const activeHeld = readFileSync(join(tray, 'held@2x.png'))
    expect(readFileSync(join(styles, 'orbit-apple', 'held@2x.png')).equals(activeHeld)).toBe(true)
    expect(readFileSync(join(styles, 'orbit-ellipse', 'held@2x.png')).equals(activeHeld)).toBe(false)
    expect(readFileSync(join(styles, 'orbit-depth', 'held@2x.png')).equals(activeHeld)).toBe(false)
    expect(readFileSync(join(styles, 'orbit-flat', 'held@2x.png')).equals(activeHeld)).toBe(false)

    // 两套正圆样式的空闲帧相同，且各自转动特征完好保留，随时可切回。
    expect(
      readFileSync(join(styles, 'orbit-flat', 'idle-00@2x.png')).equals(
        readFileSync(join(styles, 'orbit-depth', 'idle-00@2x.png'))
      )
    ).toBe(true)

    const flat = alphaOf(join(styles, 'orbit-flat', 'held@2x.png'), 40)
    const depth = alphaOf(join(styles, 'orbit-depth', 'held@2x.png'), 40)
    const apple = alphaOf(join(styles, 'orbit-apple', 'held@2x.png'), 40)
    // orbit-flat：正圆轨道，箭尖一侧仍是全亮，交接处也不留缝。
    expect(flat[6 * 40 + 25]).toBeGreaterThan(200)
    expect(flat[7 * 40 + 10]).toBeGreaterThan(200)
    // orbit-depth：正圆轨道，箭尖一侧变暗并留缝。
    expect(depth[7 * 40 + 10]).toBeLessThan(flat[7 * 40 + 10] - 40)
    expect(depth[6 * 40 + 25]).toBeLessThan(24)
    // orbit-apple：与新应用图标同源，带圆窗镂空与后仰椭圆箭尖留缝。
    expect(apple[15 * 40 + 22]).toBeLessThan(24)
    expect(apple[7 * 40 + 25]).toBeLessThan(24)
    expect(apple[6 * 40 + 18]).toBeLessThan(apple[32 * 40 + 22] - 40)
  })

  it('动画帧里尾焰和喷口之间留一小段空隙', () => {
    const rest = alphaOf(join(tray, 'idle-00@2x.png'), 40)
    const peak = alphaOf(join(tray, 'idle-04@2x.png'), 40)
    const loop = alphaOf(join(tray, 'loop-00@2x.png'), 40)
    // 焰根在左下，喷口在右上。中间要有接近透明的缝，尾焰变长时缝还在。
    expect(rest[26 * 40 + 13]).toBeGreaterThan(100)
    expect(rest[26 * 40 + 16]).toBeLessThan(24)
    expect(rest[26 * 40 + 19]).toBeGreaterThan(200)
    expect(peak[25 * 40 + 14]).toBeGreaterThan(100)
    expect(peak[25 * 40 + 17]).toBeLessThan(24)
    expect(peak[25 * 40 + 20]).toBeGreaterThan(200)
    expect(loop[26 * 40 + 13]).toBeGreaterThan(100)
    expect(loop[26 * 40 + 16]).toBeLessThan(24)
    expect(loop[26 * 40 + 19]).toBeGreaterThan(200)
  })

  it('空闲时火箭沿发射方向前探，尾焰变长，不往回跳', () => {
    const rest = alphaOf(join(tray, 'idle-00@2x.png'), 40)
    const peak = alphaOf(join(tray, 'idle-04@2x.png'), 40)
    // 箭尖在右上，轨道也经过这一角。只看足够实的像素，避免细轨道把重心拉住。
    const restNose = solidCentroid(rest, 40, 22, 0, 40, 18)
    const peakNose = solidCentroid(peak, 40, 22, 0, 40, 18)
    expect(peakNose.x).toBeGreaterThan(restNose.x + 0.3)
    expect(peakNose.y).toBeLessThan(restNose.y - 0.3)
    // 尾焰在左下。前探时焰尖更靠下，不是整枚火箭上下平移。
    expect(flameTip(peak)).toBeGreaterThan(flameTip(rest))
    for (let i = 1; i < 8; i++) {
      const nose = solidCentroid(alphaOf(join(tray, `idle-${String(i).padStart(2, '0')}@2x.png`), 40), 40, 22, 0, 40, 18)
      expect(nose.y).toBeLessThanOrEqual(restNose.y + 0.15)
      expect(nose.x).toBeGreaterThanOrEqual(restNose.x - 0.15)
    }
  })
})

function alphaOf(path: string, size = 20): Uint8Array {
  const buf = readFileSync(path)
  const width = buf.readUInt32BE(16)
  const height = buf.readUInt32BE(20)
  expect({ width, height }).toEqual({ width: size, height: size })
  const idat: Buffer[] = []
  let off = 8
  while (off < buf.length) {
    const len = buf.readUInt32BE(off)
    const type = buf.toString('ascii', off + 4, off + 8)
    if (type === 'IDAT') idat.push(buf.subarray(off + 8, off + 8 + len))
    off += 12 + len
  }
  const raw = inflateSync(Buffer.concat(idat))
  const stride = width * 4
  const pixels = Buffer.alloc(height * stride)
  let pos = 0
  for (let y = 0; y < height; y++) {
    const filter = raw[pos++]
    const row = y * stride
    const prev = (y - 1) * stride
    for (let x = 0; x < stride; x++) {
      const rawByte = raw[pos++]
      const a = x >= 4 ? pixels[row + x - 4] : 0
      const b = y > 0 ? pixels[prev + x] : 0
      const c = y > 0 && x >= 4 ? pixels[prev + x - 4] : 0
      let val = rawByte
      if (filter === 1) val = rawByte + a
      else if (filter === 2) val = rawByte + b
      else if (filter === 3) val = rawByte + ((a + b) >> 1)
      else if (filter === 4) {
        const p = a + b - c
        const pa = Math.abs(p - a)
        const pb = Math.abs(p - b)
        const pc = Math.abs(p - c)
        val = rawByte + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)
      }
      pixels[row + x] = val & 255
    }
  }
  const alpha = new Uint8Array(width * height)
  for (let i = 0; i < alpha.length; i++) alpha[i] = pixels[i * 4 + 3]
  return alpha
}

function changed(a: Uint8Array, b: Uint8Array): number {
  let n = 0
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++
  return n
}

function opaque(alpha: Uint8Array): number {
  let n = 0
  for (const value of alpha) if (value > 40) n++
  return n
}

function bounds(alpha: Uint8Array, size: number): { x0: number; y0: number; x1: number; y1: number } {
  let x0 = size
  let y0 = size
  let x1 = -1
  let y1 = -1
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (alpha[y * size + x] <= 40) continue
      if (x < x0) x0 = x
      if (y < y0) y0 = y
      if (x > x1) x1 = x
      if (y > y1) y1 = y
    }
  }
  return { x0, y0, x1, y1 }
}

function edgeAlpha(alpha: Uint8Array, size: number): number {
  let edge = 0
  for (let i = 0; i < size; i++) {
    edge = Math.max(edge, alpha[i], alpha[(size - 1) * size + i], alpha[i * size], alpha[i * size + size - 1])
  }
  return edge
}

function flameTip(alpha: Uint8Array): number {
  // 尾焰在左下。只看焰尖这一侧，避免把轨道下沿算成焰尖。
  let tip = 0
  for (let y = 0; y < 40; y++) {
    for (let x = 0; x < 12; x++) {
      if (alpha[y * 40 + x] > 40) tip = y
    }
  }
  return tip
}

function flameWidth(alpha: Uint8Array, y: number): number {
  let n = 0
  // 尾焰在左下，轨道从更右侧开始。只数焰尖这一段，避免把轨道算进去。
  for (let x = 0; x < 13; x++) if (alpha[y * 40 + x] > 80) n++
  return n
}

function solidCentroid(
  alpha: Uint8Array,
  size: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): { x: number; y: number } {
  let n = 0
  let sx = 0
  let sy = 0
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      if (alpha[y * size + x] < 160) continue
      n++
      sx += x
      sy += y
    }
  }
  expect(n).toBeGreaterThan(0)
  return { x: sx / n, y: sy / n }
}

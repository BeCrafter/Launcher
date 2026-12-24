// 无外部依赖的 PNG 解码与像素采样，供 E2E 视觉/叠色回归使用。
// CDP Page.captureScreenshot 产出标准 8-bit RGB / RGBA PNG，直接用 node:zlib 解包。

import { inflateSync } from 'node:zlib'

function paeth(a, b, c) {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c
}

/**
 * 解码 8-bit RGB / RGBA PNG，返回 `{ width, height, rgb(x, y) }`。
 * @param {string | Buffer} input base64 字符串或 PNG Buffer
 */
export function decodePng(input) {
  const buf = typeof input === 'string' ? Buffer.from(input, 'base64') : input
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  const idat = []
  let pos = 8
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos)
    const type = buf.subarray(pos + 4, pos + 8).toString('ascii')
    const chunk = buf.subarray(pos + 8, pos + 8 + len)
    if (type === 'IHDR') {
      width = chunk.readUInt32BE(0)
      height = chunk.readUInt32BE(4)
      bitDepth = chunk[8]
      colorType = chunk[9]
    } else if (type === 'IDAT') {
      idat.push(chunk)
    } else if (type === 'IEND') {
      break
    }
    pos += 12 + len
  }
  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`不支持的 PNG 格式: depth=${bitDepth}, colorType=${colorType}`)
  }
  const bpp = colorType === 6 ? 4 : 3
  const stride = width * bpp
  const raw = inflateSync(Buffer.concat(idat))
  const pixels = Buffer.alloc(height * stride)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    const src = y * (stride + 1) + 1
    const dst = y * stride
    for (let i = 0; i < stride; i++) {
      const x = raw[src + i]
      const a = i >= bpp ? pixels[dst + i - bpp] : 0
      const b = y > 0 ? pixels[dst - stride + i] : 0
      const c = y > 0 && i >= bpp ? pixels[dst - stride + i - bpp] : 0
      if (filter === 0) pixels[dst + i] = x
      else if (filter === 1) pixels[dst + i] = (x + a) & 0xff
      else if (filter === 2) pixels[dst + i] = (x + b) & 0xff
      else if (filter === 3) pixels[dst + i] = (x + ((a + b) >> 1)) & 0xff
      else if (filter === 4) pixels[dst + i] = (x + paeth(a, b, c)) & 0xff
      else throw new Error(`未知 PNG 过滤器: ${filter}`)
    }
  }
  return {
    width,
    height,
    rgb(x, y) {
      const px = Math.max(0, Math.min(width - 1, Math.round(x)))
      const py = Math.max(0, Math.min(height - 1, Math.round(y)))
      const off = py * stride + px * bpp
      return [pixels[off], pixels[off + 1], pixels[off + 2]]
    }
  }
}

/** 两个 RGB 三元组的最大通道差。 */
export function rgbDiff(a, b) {
  return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]))
}

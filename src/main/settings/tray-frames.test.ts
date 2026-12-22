import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const dir = join(process.cwd(), 'resources/logo/rocketOrbit2')
const tray = join(dir, 'tray')

function pngSize(path: string): { width: number; height: number } {
  const buf = readFileSync(path)
  expect(buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true)
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
}

const names = [
  ...Array.from({ length: 12 }, (_, i) => `loop-${String(i).padStart(2, '0')}`),
  ...Array.from({ length: 8 }, (_, i) => `click-${String(i).padStart(2, '0')}`),
  'held'
]

describe('tray animation frames', () => {
  it('循环、点击和固定姿势都有 16px 与 32px 模板图', () => {
    const files = readdirSync(tray).sort()
    const expected = names.flatMap((name) => [`${name}.png`, `${name}@2x.png`]).sort()
    expect(files).toEqual(expected)
    for (const name of names) {
      expect(pngSize(join(tray, `${name}.png`))).toEqual({ width: 16, height: 16 })
      expect(pngSize(join(tray, `${name}@2x.png`))).toEqual({ width: 32, height: 32 })
    }
  })

  it('第 0 帧就是现在的静止模板图', () => {
    expect(readFileSync(join(tray, 'loop-00.png')).equals(readFileSync(join(dir, 'iconTemplate.png')))).toBe(true)
    expect(readFileSync(join(tray, 'loop-00@2x.png')).equals(readFileSync(join(dir, 'iconTemplate@2x.png')))).toBe(true)
  })
})

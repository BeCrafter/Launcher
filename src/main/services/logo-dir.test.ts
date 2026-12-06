import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { resolveLogoDir } from './logo-dir'

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..')

describe('resolveLogoDir', () => {
  it('开发态多一层 rocketOrbit2，打包态用已经摊平的 logo', () => {
    expect(resolveLogoDir(false, '/App/Contents/Resources', '/repo/out/main')).toBe(
      '/repo/resources/logo/rocketOrbit2'
    )
    expect(resolveLogoDir(true, '/App/Contents/Resources', '/repo/out/main')).toBe(
      '/App/Contents/Resources/logo'
    )
  })

  it('开发态目录里托盘和 Dock 要用的图都在', () => {
    const dir = join(ROOT, 'resources/logo/rocketOrbit2')
    for (const name of ['iconTemplate.png', 'icon.png', 'icon-light.png', 'icon-dark.png']) {
      expect(existsSync(join(dir, name)), name).toBe(true)
    }
  })
})

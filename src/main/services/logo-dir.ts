// 托盘和 Dock 共用的图标目录。
// 开发态文件在 resources/logo/rocketOrbit2；打包时 electron-builder 把这个目录摊平到 Contents/Resources/logo。

import { join } from 'node:path'

export function resolveLogoDir(packaged: boolean, resourcesPath: string, here: string): string {
  if (packaged) return join(resourcesPath, 'logo')
  return join(here, '../../resources/logo/rocketOrbit2')
}

// 全局命令面板的开关。挂在应用根,和 notes / files / services 一样是会话状态。

import { create } from 'zustand'

interface CommandPaletteState {
  open: boolean
  openPalette(): void
  closePalette(): void
  togglePalette(): void
}

export const useCommandPaletteStore = create<CommandPaletteState>((set, get) => ({
  open: false,
  openPalette() {
    if (!get().open) set({ open: true })
  },
  closePalette() {
    if (get().open) set({ open: false })
  },
  togglePalette() {
    set({ open: !get().open })
  }
}))

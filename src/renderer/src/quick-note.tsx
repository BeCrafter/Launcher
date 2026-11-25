// 快速便签的轻量入口:只加载字体、主题变量与这一屏的样式,
// **不** import App.tsx、不调用 bootstrap() —— 那样会把服务轮询 / Agent 监听等
// 全局开关在第二个渲染进程里再跑一遍,与主窗口互相覆盖。

import React from 'react'
import ReactDOM from 'react-dom/client'
import '@fontsource/noto-sans-sc/400.css'
import '@fontsource/noto-sans-sc/500.css'
import './styles/base.css'
import './styles/quick-note.css'
import { initSettingsFromMain } from './state/settings-store'
import { AppErrorBoundary } from './boot/ErrorBoundary'
import { QuickNoteApp } from './modules/notes/QuickNoteApp'

// 主题/语言必须在首次 commit 之前落位(与 App.tsx 的引导顺序一致)
initSettingsFromMain()

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <AppErrorBoundary>
      <QuickNoteApp />
    </AppErrorBoundary>
  </React.StrictMode>
)

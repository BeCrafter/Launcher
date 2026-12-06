// 快速便签的轻量入口:只加载字体、主题变量与这一屏的样式,
// **不** import App.tsx、不调用 bootstrap() —— 那样会把服务轮询 / Agent 监听等
// 全局开关在第二个渲染进程里再跑一遍,与主窗口互相覆盖。

import React from 'react'
import ReactDOM from 'react-dom/client'
import '@fortawesome/fontawesome-free/css/all.min.css'
import '@fontsource/noto-sans-sc/400.css'
import '@fontsource/noto-sans-sc/500.css'
import 'katex/dist/katex.min.css'
import './styles/base.css'
import './styles/quick-note.css'
// 实时模式里的整块渲染(表格 / 引用 / 提示块 / 图表 / 公式 / 嵌入)复用笔记预览的
// 同一套 DOM 与类名。只加载笔记内容相关的那两份样式,不 import App.tsx。
import './styles/app-chrome.css'
import './styles/notes.css'
import './styles/editor-live.css'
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

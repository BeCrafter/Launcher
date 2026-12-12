// 实时档里粘贴 / 拖入图片。
//
// 图片先落盘到笔记库的 assets/（同源码档的 insertImages），再把图片节点
// 插进正文。插入直接走文档节点，不按源码偏移换算 —— 图片是行内节点，
// 源码里「块内第几个字」的映射看不见它，算出来会落到图片左边。
//
// 落盘是异步的：等待期间用户可能继续打字，所以**插入点**在按下那一刻定下来；
// 如果落盘回来时文档已经变了，就按当前光标插，不硬套旧位置。

import { Plugin } from '@milkdown/prose/state'
import type { EditorView } from '@milkdown/prose/view'
import { $prose } from '@milkdown/kit/utils'
import { dataSource } from '../../../data'
import { cleanIpcErrorMessage } from '../../../lib/ipc-error'
import { showToast } from '../../../lib/utils'
import { insertImageAt } from './source-edit'

interface InsertRange {
  from: number
  to: number
}

/** 剪贴板 / 拖放里的图片文件。Electron 两种来源都给 `files`，兜底再看 items。 */
function imageFilesOf(dt: DataTransfer | null): File[] {
  if (dt === null) return []
  const files = [...dt.files].filter((file) => file.type.startsWith('image/'))
  if (files.length > 0) return files
  return [...dt.items]
    .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
    .map((item) => item.getAsFile())
    .filter((file): file is File => file !== null)
}

/**
 * 逐张落盘再插入。第一张用事件发生时的落点，后面的接在上一张右侧 ——
 * insertImageAt 会把光标放到刚插入的图片后面。
 */
async function insertImages(
  view: EditorView,
  files: readonly File[],
  first: InsertRange | undefined
): Promise<void> {
  const startedDoc = view.state.doc
  let range = first
  for (const file of files) {
    try {
      const data = await file.arrayBuffer()
      const { relPath } = await dataSource().notes.saveAsset({
        fileName: file.name !== '' ? file.name : 'pasted.png',
        data
      })
      // 编辑器已经拆掉（切笔记 / 切模式）就别再往旧视图里写。
      if (!view.dom.isConnected) return
      // 落盘期间文档变了（用户接着打字了）：按现在的光标插，不套旧偏移。
      if (range !== undefined && view.state.doc !== startedDoc) range = undefined
      const now = view.state.selection
      insertImageAt(view, relPath, range ?? { from: now.from, to: now.to })
      range = undefined
    } catch (err) {
      showToast(cleanIpcErrorMessage(err), '#f87171', 'fa-circle-exclamation')
    }
  }
}

/**
 * 粘贴（⌘V）与拖入图片。只接管真正带图片文件的事件；纯文字粘贴仍走
 * ProseMirror 默认行为，链接照常可以贴进来。
 */
export function liveImagesPlugin(): ReturnType<typeof $prose> {
  return $prose(
    () =>
      new Plugin({
        props: {
          handlePaste(view, event) {
            const files = imageFilesOf(event.clipboardData)
            if (files.length === 0) return false
            // 不让浏览器再把图片当成文件 / base64 塞进正文。
            event.preventDefault()
            const { from, to } = view.state.selection
            void insertImages(view, files, { from, to })
            return true
          },
          handleDrop(view, event) {
            const files = imageFilesOf(event.dataTransfer)
            if (files.length === 0) return false
            event.preventDefault()
            const at = view.posAtCoords({ left: event.clientX, top: event.clientY })
            const from = at === null ? view.state.selection.from : at.pos
            void insertImages(view, files, { from, to: from })
            return true
          }
        }
      })
  )
}

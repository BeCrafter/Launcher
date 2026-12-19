// 实时编辑里的「整块渲染」桥:把一段 Markdown 源码交给笔记预览的渲染器,
// 挂进 CodeMirror 的 block widget。
//
// 为什么复用预览而不是再写一套:表格、提示块、引用、折叠块正文、公式、图表、网页嵌入
// 都已经在 lib/markdown.tsx 里实现过,而且彼此嵌套(提示块里放表格、引用里放图表)。
// 实时模式再手写一遍解析,只会得到一套「看起来像预览、细节处处不同」的次品。
//
// 这里只负责挂载 / 卸载 React 根,以及把源码行号带进去;点击回源码由 editor-live.ts
// 的 widget 处理(它知道这段源码在文档里的起始行)。

import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { t } from '../i18n'
import { MathBlock } from '../modules/notes/MathBlock'
import { MermaidBlock } from '../modules/notes/MermaidBlock'
import { ServiceCard } from '../modules/notes/ServiceCard'
import { parseServiceFence } from './service-card'
import { renderMarkdown, type CalloutKind, type MarkdownOptions } from './markdown'
import { resolvePreviewSrc } from './note-asset'

/** 实时里的预览块:不传任何「写回源文」的回调 —— 改内容请点进源码 */
function liveOptions(): MarkdownOptions {
  return {
    extended: true,
    // 点击回源码靠 data-line 找到是第几行,所以必须带锚点
    lineAnchors: true,
    resolveImage: resolvePreviewSrc,
    resolveEmbed: resolvePreviewSrc,
    renderMath: (tex, display) => <MathBlock tex={tex} display={display} />,
    renderDiagram: (block) => <MermaidBlock code={block.code} />,
    renderService: (block) =>
      parseServiceFence(block.code) === null ? null : <ServiceCard code={block.code} />,
    calloutLabel: (kind: CalloutKind) => t(`notes.callout.${kind}`),
    copyCodeLabel: t('common.copy'),
    copyCodeDoneLabel: t('common.copied')
  }
}

export function LiveMarkdown({ source, keyPrefix }: { source: string; keyPrefix: string }): React.JSX.Element {
  return <div className="qn-md-body">{renderMarkdown(source, keyPrefix, liveOptions())}</div>
}

/** 宿主 DOM → React 根。destroy 时只拿得到 DOM,所以用 WeakMap 反查 */
const roots = new WeakMap<HTMLElement, Root>()

/** 同步挂载。必须同步:CodeMirror 挂上 widget 后马上会量高度,异步渲染会量到 0 */
export function mountLiveMarkdown(host: HTMLElement, source: string, keyPrefix: string): void {
  const root = createRoot(host)
  roots.set(host, root)
  flushSync(() => {
    root.render(<LiveMarkdown source={source} keyPrefix={keyPrefix} />)
  })
}

export function unmountLiveMarkdown(host: HTMLElement): void {
  const root = roots.get(host)
  if (root === undefined) return
  roots.delete(host)
  root.unmount()
}

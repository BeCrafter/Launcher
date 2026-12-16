// 实时档的正文。Milkdown 画在一个空节点上，React 不碰里面的 DOM。
// 大纲和反向链接仍由外面的预览区挂着，这里只换正文。

import { useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react'
import { canonicalizeLooseTasks } from '../../lib/note-task'
import { minimalTextChange } from '../../lib/text-change'
import type { MarkdownBlock } from '../../lib/markdown-blocks'
import type { NoteEditorHandle } from './NoteEditor'
import { joinNote, splitNote } from './milkdown/frontmatter'
import { mountMilkdown, type MilkdownHost } from './milkdown/host'
import type { LiveFold } from './milkdown/live-fold'
import type { PreviewSurfaceHandlers } from './milkdown/preview-surface'

interface MilkNoteProps {
  /** 整篇笔记，含前言。变了且不是自己写回去的，才推给编辑器。 */
  body: string
  /** 换笔记时重建编辑器。同一篇里的输入不重建。 */
  noteId: string
  handleRef: React.RefObject<NoteEditorHandle | null>
  /** 编辑器建好或拆掉时通知外面。底栏用它发命令。 */
  onHost?: (host: MilkdownHost | null) => void
  /** 图、公式、嵌入。不传就只排普通正文。 */
  preview?: PreviewSurfaceHandlers
  /** 标题折叠。编辑器每次重画装饰时现读。 */
  readFold?: () => LiveFold | null
  /** 预览正文那层 CSS 变量（全局表格边框 / 颜色等）。跟预览档一致地套在正文根上。 */
  style?: CSSProperties
  /** 打开块菜单。行号按整篇源码算（含前言），与源码档的块手柄同一个口径。 */
  onBlockMenu?: (block: MarkdownBlock, anchor: DOMRect, line: number) => void
}

export function MilkNote({ body, noteId, handleRef, onHost, preview, readFold, style, onBlockMenu }: MilkNoteProps): ReactNode {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const hostRef = useRef<MilkdownHost | null>(null)
  // 拆编辑器是异步的。换笔记时先等上一个拆完，再往同一块 div 上建下一个：
  // 两个编辑器同时挂在同一个节点上时，旧视图的 DOMObserver 会把新视图的插入
  // 当成一次文档变化，拿着一份已经清空的 ctx 去算装饰，然后整棵界面报错。
  const teardownRef = useRef<Promise<void>>(Promise.resolve())
  const prefixRef = useRef('')
  const writingRef = useRef(false)
  const bodyRef = useRef(body)
  const readFoldRef = useRef(readFold)
  const blockMenuRef = useRef(onBlockMenu)
  bodyRef.current = body
  readFoldRef.current = readFold
  blockMenuRef.current = onBlockMenu

  /**
   * 实时档要用的「整篇源码」：块菜单与源码档共用行号，得带上前言。
   * 优先读藏起来的源码区 —— 下一次输入之后它就是最新的，不用等 React 状态跟上。
   */
  const sourceParts = (): { prefix: string; body: string } => {
    const full = handleRef.current?.currentBody() ?? bodyRef.current
    return splitNote(full)
  }
  const prefixLineCount = (prefix: string): number =>
    prefix === '' ? 0 : prefix.split(/\r?\n/).length - 1

  useLayoutEffect(() => {
    const root = rootRef.current
    if (root === null) return
    const parts = splitNote(bodyRef.current)
    prefixRef.current = parts.prefix
    // 切进实时档时，能画成复选框的宽松任务一起收成标准写法。
    // 不经过 Milkdown 的整篇序列化，列表标记和其余字节留着。
    const canonical = canonicalizeLooseTasks(parts.body)
    if (canonical !== parts.body) {
      const full = joinNote(parts.prefix, canonical)
      const current = handleRef.current?.currentBody() ?? bodyRef.current
      const change = minimalTextChange(current, full)
      bodyRef.current = full
      if (change !== null) {
        writingRef.current = true
        handleRef.current?.replaceRange(change.from, change.to, change.insert, 'echo')
      }
    }
    let stopped = false
    let host: MilkdownHost | null = null
    const ready = teardownRef.current
      .then(async () => {
        if (stopped) return
        host = await mountMilkdown({
          root,
          markdown: canonical,
          preview,
          readFold: () => readFoldRef.current?.() ?? null,
          // 块手柄 / 选中浮条 / 链接浮层。没有块菜单的宿主（单测）就不画这些。
          chrome:
            blockMenuRef.current === undefined
              ? undefined
              : {
                  body: () => sourceParts().body,
                  prefixLines: () => prefixLineCount(sourceParts().prefix),
                  openBlockMenu: (block, anchor, line) => blockMenuRef.current?.(block, anchor, line),
                  moveBlock: (source, target) => {
                    handleRef.current?.moveBlock(source, target)
                  },
                  runAction: (action) => hostRef.current?.run(action) ?? false,
                  // 手柄上的折叠按钮与标题左边的那个走同一份状态（foldedKeys）。
                  // 实时档目前只折标题；块行号是整篇源码行，标题的 line 也是。
                  fold: (block) => {
                    if (block.kind !== 'heading') return null
                    const fold = readFoldRef.current?.() ?? null
                    if (fold === null) return null
                    const heading = fold.headings.find(
                      (item) => item.line === block.from && item.foldable
                    )
                    if (heading === undefined) return null
                    return {
                      folded: fold.folded.has(heading.key),
                      toggle: () => fold.onToggle(heading.key)
                    }
                  }
                },
          onChange: (markdown) => {
            if (stopped) return
            const current = handleRef.current?.currentBody() ?? bodyRef.current
            const currentBody = splitNote(current).body
            // 编辑器挂上时，Crepe 会自己补尾段、同步标记，触发一轮「文档变了」。
            // 把当前源码按编辑器的解析 / 写回规则走一遍，结果和这一轮一样，
            // 说明只是排版规范化（列表记号、松紧、转义），源码本身没动，不写回。
            // 否则切一次视图模式就会改源码，预览的形状也跟着变。
            // 两边走同一套写回；只打开、没改内容时相等，不写回。
            // 切进来时宽松任务已经收成标准前缀，这里不再把它们换回去。
            const currentHost = hostRef.current
            if (currentHost !== null) {
              try {
                if (currentHost.normalize(currentBody) === markdown) return
              } catch {
                // 规范化失败就当真有改动，照常写回。
              }
            }
            const next = joinNote(prefixRef.current, markdown)
            const change = minimalTextChange(current, next)
            if (change === null) return
            writingRef.current = true
            // 排版器把刚写进去的源码重排一遍。这一步并进上一次编辑，
            // 不能单独占一次撤销：否则两次替换要按三下 ⌘Z 才回到原文。
            handleRef.current?.replaceRange(change.from, change.to, change.insert, 'echo')
          }
        })
        if (stopped) {
          // 建好之前就换了笔记：直接拆，不要交给外面。
          await host.destroy()
          host = null
          return
        }
        hostRef.current = host
        onHost?.(host)
      })
      .catch((error: unknown) => {
        console.error('[notes] 实时编辑器创建失败', error)
      })
    teardownRef.current = ready
    return () => {
      stopped = true
      hostRef.current = null
      onHost?.(null)
      // 已经建好就排进拆除队列；还没建好时 ready 自己会在建到最后一步拆掉。
      const dying = host
      if (dying !== null) {
        teardownRef.current = ready.then(() => dying.destroy()).catch(() => undefined)
      }
    }
    // 只在换笔记时重建。正文变化走下面那个 effect。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noteId, onHost])

  useLayoutEffect(() => {
    if (writingRef.current) {
      writingRef.current = false
      return
    }
    const host = hostRef.current
    if (host === null) return
    // 写回有 200ms 防抖：这期间编辑器比源码新。外部送来的正文（往往是同一篇
    // 笔记加载完成后的版本）不能反推回去，否则刚做的改动会被吞掉。
    // 等这一轮写回落定，正文会从源码再送一次，那时再比。
    if (host.pendingWrite()) return
    const parts = splitNote(body)
    prefixRef.current = parts.prefix
    const shown = host.getMarkdown()
    if (shown === null || shown === parts.body) return
    writingRef.current = true
    host.setMarkdown(parts.body)
    writingRef.current = false
  }, [body])

  // 同时挂预览正文那两个 class：图、公式、表格、提示块里用的都是 `.notes-preview-body`
  // 那一套规则，不挂的话实时档里这些块会丢掉自己的边框和间距。
  return (
    <div className="notes-milk notes-preview-body md-scope" style={style} ref={rootRef} />
  )
}

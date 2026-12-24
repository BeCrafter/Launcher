// 实时档的编辑器。Milkdown 管排版和光标，源码仍写回隐藏的 CodeMirror。
// 不用 React 渲染这棵 DOM：编辑器自己管节点，React 只提供挂载点。

import { editorViewCtx, parserCtx, serializerCtx, type Editor } from '@milkdown/kit/core'
import { history } from '@milkdown/kit/plugin/history'
import { syncListOrderPlugin } from '@milkdown/kit/preset/commonmark'
import { strikethroughInputRule } from '@milkdown/kit/preset/gfm'
import { $prose } from '@milkdown/kit/utils'
import { Plugin } from '@milkdown/prose/state'
import { Crepe } from '@milkdown/crepe'
import { syntaxHighlighting } from '@codemirror/language'
import { TOKEN_STYLE } from '../../../lib/code-tokens'
import { languageDescriptions } from '../../../lib/code-langs'
import { t } from '../../../i18n'
import { decimalizeListMarkers, normalizeBulletMarkers } from '../../../lib/list-markers'
import { runMilkAction, type MilkAction } from './commands'
import { listLabelPlugin } from './list-labels'
import { liveListKeys } from './live-keys'
import { splitNote } from './frontmatter'
import { liveSelectionPlugin, keepLiveSelection, sourceLineMap } from './source-edit'
import { liveTextSelectionPlugin } from './live-text-selection'
import { liveFoldPlugin, type LiveFold } from './live-fold'
import { liveImagesPlugin } from './live-images'
import { detailsSchema, detailsViewPlugin } from './live-details'
import { liveChromePlugin, type LiveChromeOptions } from './live-chrome'
import { liveMarksPlugin } from './live-marks'
import { liveInputRules, liveInlineCode, liveLooseTask } from './live-inputs'
import { liveCalloutFallback, liveCalloutPlugin } from './live-callout'
import { previewSurfacePlugin, type PreviewSurfaceHandlers, type SurfaceSource } from './preview-surface'
import { liveModuleSelectPlugin } from './live-module-select'
import {
  headingLineMap,
  escapeReferenceDefinitions,
  neutralizeSetext,
  trimLeadingHardbreaks,
  useSourceSchema,
  wrapSourceCodec
} from './source-schema'
import { holdSourceMarks } from './source-marks'

export interface MilkdownHost {
  /** 编辑器交回的正文。还没建好时是 null。 */
  getMarkdown(): string | null
  /**
   * 一段源码按编辑器的解析 / 写回规则走一遍。用来判断某次「文档变了」
   * 是不是只把源码重排成了同样的样子（挂载时的规范化）；内容没变就不写回。
   */
  normalize(markdown: string): string
  /** 编辑器实例。测试里直接改文档，界面上的底栏走 run。 */
  editor(): Editor
  /** 用源码档的正文覆盖编辑器。调用方负责跳过由此触发的回写。 */
  setMarkdown(markdown: string): void
  /** 底栏的一条动作。编辑器还没建好时返回 false。 */
  run(action: MilkAction): boolean
  /** 折叠状态变了，让装饰重算。文档本身不变。 */
  touch(): void
  /** 底栏按下时记下当前选区。点按钮会把页面选区清掉。 */
  keepSelection(): void
  /**
   * 编辑器里有改动还没写回源码。
   *
   * Milkdown 的 `markdownUpdated` 带 200ms 防抖:这期间编辑器已经变了,源码
   * 还是旧的。外部这时送来一份正文(比如刚加载完、带尾字符的同一篇),不能
   * 拿它反推覆盖编辑器 —— 那会把用户刚做的改动吞掉(拖完图片一松手就弹回原样)。
   * 等写回落定后再按源码同步。
   */
  pendingWrite(): boolean
  /**
   * 等这一轮写回落定。没有未写回的改动时立刻解决；
   * 否则等到下一次 markdownUpdated 清掉 pending，最长 600ms。
   * 查找替换要先等它，否则稍后的写回会用替换之前的正文把结果盖掉。
   */
  whenIdle(): Promise<void>
  /** 把源文的某一行滚到中间。编辑器已拆或对不上时静默返回。 */
  revealSourceLine(line: number): void
  /**
   * 拆掉编辑器。Crepe 的 destroy 是异步的（逐插件跑清理），
   * 调用方要等它落定再往同一个挂载点上建下一个，否则旧视图的
   * DOMObserver 会把新编辑器的插入当成文档变化，用已经清空的 ctx 算装饰。
   */
  destroy(): Promise<void>
}

export interface MilkdownHostOptions {
  root: HTMLElement
  markdown: string
  /** 正文变了。prev 是上一次交回的正文，用来和源码做最小替换。 */
  onChange(markdown: string, prev: string): void
  /** 图、公式、嵌入、带样式的表格。不传就只排普通正文。 */
  preview?: PreviewSurfaceHandlers
  /** 标题折叠。每次算装饰时现读，所以折叠切换不用重建编辑器。 */
  readFold?: () => LiveFold | null
  /**
   * 块手柄 / 选中浮条 / 链接浮层。挂了它才替实时档画这三样；
   * 单元测试里不传，就只有 Milkdown 自己的排版。
   */
  chrome?: Omit<LiveChromeOptions, 'root'>
}

/**
 * 代码块复制按钮点下去没有自己的状态。点击时记下按钮，剪贴板写成功后再改它。
 * 屏幕上只换图标和颜色；文案只进 aria-label。
 */
function trackCodeCopy(root: HTMLElement): { mark: () => void; stop: () => void } {
  let pending: HTMLButtonElement | null = null
  const timers = new WeakMap<HTMLButtonElement, number>()
  const remember = (event: Event): void => {
    const raw = event.target
    const target = raw instanceof Element ? raw : raw instanceof Node ? raw.parentElement : null
    if (target === null) return
    const button = target.closest('.milkdown-code-block .copy-button')
    if (!(button instanceof HTMLButtonElement) || !root.contains(button)) return
    pending = button
  }
  root.addEventListener('click', remember, true)
  return {
    mark: () => {
      const button = pending
      pending = null
      if (button === null || !button.isConnected) return
      button.classList.add('done')
      button.setAttribute('aria-label', t('common.copied'))
      const timer = timers.get(button)
      if (timer !== undefined) window.clearTimeout(timer)
      timers.set(
        button,
        window.setTimeout(() => {
          timers.delete(button)
          button.classList.remove('done')
          if (button.isConnected) button.setAttribute('aria-label', t('common.copy'))
        }, 1600)
      )
    },
    stop: () => {
      root.removeEventListener('click', remember, true)
      pending = null
    }
  }
}

/**
 * Crepe 的语言菜单固定 410px 且只用 `bottom-start` 定位，容易顶出可视区。
 * 这里把它紧贴语言按钮正下方展开、右缘与按钮对齐（不遮住旁边的复制按钮）；
 * 按钮靠近预览区底缘放不下时翻到按钮正上方，并按剩余高度限制列表在菜单内滚动。
 */
function fitLanguageMenu(picker: HTMLElement): void {
  const block = picker.closest('.milkdown-code-block')
  const button = block?.querySelector('.language-button')
  const panel = picker.querySelector('.list-wrapper')
  const list = picker.querySelector('.language-list')
  if (
    !(block instanceof HTMLElement) ||
    !(button instanceof HTMLElement) ||
    !(panel instanceof HTMLElement) ||
    !(list instanceof HTMLElement)
  ) {
    return
  }

  // 搜索框和内边距的高度不随列表上限变。已经收过的菜单也能直接量，不必先把上限清掉再量。
  const chrome = panel.getBoundingClientRect().height - list.getBoundingClientRect().height
  const buttonBox = button.getBoundingClientRect()
  if (buttonBox.height < 1) return

  const gap = 4
  const inset = 8
  const minList = 72
  const maxMenu = 280

  // 按 `.notes-preview` 滚动容器与视口的交集算边界，菜单不会伸到底部工具条下面被裁掉。
  const scroller = picker.closest('.notes-preview')
  const scrollerBox = scroller instanceof HTMLElement ? scroller.getBoundingClientRect() : null
  const viewTop = Math.max(0, scrollerBox?.top ?? 0) + inset
  const viewBottom = Math.min(window.innerHeight, scrollerBox?.bottom ?? window.innerHeight) - inset
  const viewLeft = Math.max(0, scrollerBox?.left ?? 0) + inset
  const viewRight = Math.min(window.innerWidth, scrollerBox?.right ?? window.innerWidth) - inset

  const roomBelow = viewBottom - (buttonBox.bottom + gap)
  const roomAbove = buttonBox.top - gap - viewTop
  const placeBelow = roomBelow >= chrome + minList || roomBelow >= roomAbove
  const room = Math.min(Math.max(placeBelow ? roomBelow : roomAbove, chrome + minList), maxMenu)
  const listMax = Math.max(minList, Math.round(room - chrome))
  const nextMax = `${listMax}px`
  if (list.style.maxHeight !== nextMax) list.style.maxHeight = nextMax

  const panelBox = panel.getBoundingClientRect()
  const pickerBox = picker.getBoundingClientRect()
  const panelOffset = panelBox.top - pickerBox.top
  const panelHeight = panelBox.height
  let panelTop = placeBelow ? buttonBox.bottom + gap : buttonBox.top - gap - panelHeight
  if (panelTop + panelHeight > viewBottom) panelTop = viewBottom - panelHeight
  if (panelTop < viewTop) panelTop = viewTop
  const pickerTop = panelTop - panelOffset

  // 按钮在代码块右上角。菜单右缘和按钮右缘对齐，不盖到右侧复制按钮，再夹进可视区。
  let panelLeft = buttonBox.right - panelBox.width
  if (panelLeft + panelBox.width > viewRight) panelLeft = viewRight - panelBox.width
  if (panelLeft < viewLeft) panelLeft = viewLeft
  const pickerLeft = pickerBox.left + (panelLeft - panelBox.left)

  const shift = (prop: 'left' | 'top', delta: number): void => {
    if (Math.abs(delta) < 0.5) return
    const current = Number.parseFloat(picker.style[prop] || '0')
    picker.style[prop] = `${(Number.isFinite(current) ? current : 0) + delta}px`
  }
  shift('top', pickerTop - pickerBox.top)
  shift('left', pickerLeft - pickerBox.left)
}

function trackLanguageMenu(root: HTMLElement): () => void {
  let frame = 0
  const fitOpen = (): void => {
    const picker = root.querySelector('.milkdown-code-block .language-picker')
    if (!(picker instanceof HTMLElement)) return
    if (picker.querySelector('.list-wrapper') === null) return
    fitLanguageMenu(picker)
  }
  const schedule = (): void => {
    // 不在观察回调里同步改样式：改完又会触发观察，页面会停住。
    // Crepe 的定位也是异步的，下一帧再按落点收一次。
    if (frame !== 0) return
    frame = window.requestAnimationFrame(() => {
      frame = 0
      fitOpen()
    })
  }
  const observer = new MutationObserver(schedule)
  observer.observe(root, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['style', 'data-expanded']
  })
  root.addEventListener('scroll', schedule, true)
  window.addEventListener('resize', schedule)
  return () => {
    observer.disconnect()
    root.removeEventListener('scroll', schedule, true)
    window.removeEventListener('resize', schedule)
    if (frame !== 0) window.cancelAnimationFrame(frame)
  }
}

/**
 * 挂上 Crepe。自带的工具栏、块手柄、顶栏和链接浮层关掉，
 * 这些位置留给现有的底栏和块菜单。历史快捷键也关掉，撤销走源码档。
 */
export async function mountMilkdown(options: MilkdownHostOptions): Promise<MilkdownHost> {
  const codeCopy = trackCodeCopy(options.root)
  const stopLanguageMenu = trackLanguageMenu(options.root)
  const crepe = new Crepe({
    root: options.root,
    // 初始内容在 create 时解析，那时 parser 还没包上占位（wrapSourceCodec 要等
    // parserCtx 就绪）。这里先把记号收成占位、字母 / 罗马层级落成十进制，
    // 和之后 setMarkdown 走同一条路。
    defaultValue: holdSourceMarks(
      normalizeBulletMarkers(
        decimalizeListMarkers(
          neutralizeSetext(escapeReferenceDefinitions(options.markdown))
        )
      )
    ).text,
    featureConfigs: {
      [Crepe.Feature.Cursor]: { virtual: false },
      // 预览的代码高亮走共用词表（tk-*）。编辑器这边接同一条 HighlightStyle，
      // 同一个 const 在预览和实时档才是同一个颜色；语言表也共用，
      // 预览认得的 diff / plist / nginx 等围栏在实时档里同样高亮。
      [Crepe.Feature.CodeMirror]: {
        theme: syntaxHighlighting(TOKEN_STYLE),
        languages: languageDescriptions(),
        // 角标文字被样式收成 0，屏幕上只留图标。剪贴板写上之后把图标换成紫色的勾。
        copyText: t('common.copy'),
        onCopy: () => { codeCopy.mark() }
      }
    },
    features: {
      [Crepe.Feature.Toolbar]: false,
      [Crepe.Feature.BlockEdit]: false,
      [Crepe.Feature.TopBar]: false,
      [Crepe.Feature.LinkTooltip]: false,
      [Crepe.Feature.ImageBlock]: false,
      [Crepe.Feature.AI]: false,
      // 空段落上的 “Please enter...” 提示是 Crepe 的界面，不是笔记内容；
      // 预览里没有，回车新起一段也不该冒出来。
      [Crepe.Feature.Placeholder]: false
    }
  })
  useSourceSchema(crepe.editor, { resolveImage: options.preview?.resolveImage })
  // 编辑器里有没有还没写回源码的改动 —— 见 MilkdownHost.pendingWrite。
  // 只算用户在这里的编辑。源码推过来的整篇替换（撤销、查找替换）带着
  // addToHistory=false；表格后面补的空段之类附加事务也算外部同步。
  // 算进待写回的话，这 200ms 里下一次撤销推不进来，防抖到点再把旧正文写回去。
  const writeBack = { pending: false }
  // 这一轮防抖里有没有用户改动。没有就不能写回源码。
  let userDirty = false
  // setMarkdown 同步执行期间的事务（含视图更新里嵌套派出的）都不是用户输入。
  let syncing = false
  const externalChange = (tr: { getMeta: (key: string) => unknown }): boolean => {
    if (syncing || tr.getMeta('addToHistory') === false) return true
    const root = tr.getMeta('appendedTransaction') as { getMeta?: (key: string) => unknown } | null
    return root?.getMeta?.('addToHistory') === false
  }
  // whenIdle 在写回落定时逐个解决。编辑器拆掉时也要放掉，不能让查找一直等。
  const idleWaiters: (() => void)[] = []
  const releaseIdle = (): void => {
    const waiting = idleWaiters.splice(0)
    for (const resolve of waiting) resolve()
  }
  crepe.editor.use(
    $prose(
      () =>
        new Plugin({
          state: {
            init: () => 0,
            apply: (tr, value) => {
              if (tr.docChanged && !externalChange(tr)) {
                writeBack.pending = true
                userDirty = true
              }
              return value
            }
          }
        })
    )
  )
  // 折叠块是真正的节点：标题可编辑，正文就是节点内容。
  crepe.editor.use(detailsSchema)
  crepe.editor.use(detailsViewPlugin(options.preview?.resolveImage))
  // 有序标记与标题行号都跟着源码走：`a.` / `i.` 照源码画，
  // data-line 用预览目录同一个行号口径（见 headingLineMap）。
  const readSourceBody =
    options.preview === undefined
      ? undefined
      : (): string => splitNote(options.preview!.body()).body
  crepe.editor.use($prose(() => headingLineMap(readSourceBody)))
  crepe.editor.use($prose(() => trimLeadingHardbreaks()))
  crepe.editor.use($prose(() => liveSelectionPlugin()))
  // 隐藏记号的选区内端点归一化，以及窄字短拖选不被 mouseup 收回。
  crepe.editor.use($prose(() => liveTextSelectionPlugin()))
  // 粘贴 / 拖入的图片落盘到 assets/，再按源码改写插回正文。
  crepe.editor.use(liveImagesPlugin())
  crepe.editor.use(listLabelPlugin(readSourceBody))
  // 列表里的 Tab / Shift+Tab 和第一项开头的退格走源码档的规则（见 live-keys.ts）。
  crepe.editor.use(liveListKeys())
  crepe.editor.use($prose(() => liveMarksPlugin(options.preview ?? {})))
  // 键入语法当场按语法显示：链接、`==高亮==`、`~下标~`、`^上标^`、`~~删除线~~`
  // （见 live-inputs.ts）。行内代码「先打两个反引号再填字」的兜底也在这儿。
  // 宽松任务（`-[]` / `- []`）在这一笔之后收成复选框，不整篇重解析。
  crepe.editor.use(liveInputRules())
  crepe.editor.use($prose(() => liveInlineCode()))
  crepe.editor.use($prose(() => liveLooseTask()))
  // 提示块：粘贴 / 一次提交的字面兜底，以及引用首段打 `[` 的五选一菜单。
  crepe.editor.use($prose(() => liveCalloutFallback()))
  crepe.editor.use(
    $prose(() =>
      liveCalloutPlugin({
        root: options.root,
        ...(options.preview?.calloutLabel === undefined
          ? {}
          : { label: options.preview.calloutLabel })
      })
    )
  )
  if (options.readFold !== undefined) {
    const readFold = options.readFold
    crepe.editor.use($prose(() => liveFoldPlugin(readFold)))
  }
  if (options.preview !== undefined) {
    const preview = options.preview
    crepe.editor.use($prose(() => previewSurfacePlugin(preview)))
  }
  // 模块选中层。body / prefixLines 必须与预览插件用同一份 —— widget 的 id
  // 编码的是文档位置，范围要按同一套 run 对齐。没有预览（单测）时退回 chrome 的源码。
  const moduleSource: SurfaceSource | undefined = options.preview ?? options.chrome
  if (moduleSource !== undefined) {
    crepe.editor.use(
      $prose(() =>
        liveModuleSelectPlugin({
          root: options.root,
          body: () => moduleSource.body(),
          prefixLines: () => moduleSource.prefixLines(),
          ...(options.preview === undefined
            ? {}
            : { replaceBody: (next: string) => options.preview!.replaceBody(next) })
        })
      )
    )
  }
  if (options.chrome !== undefined) {
    const chrome = options.chrome
    crepe.editor.use($prose(() => liveChromePlugin({ ...chrome, root: options.root })))
  }
  // 整套拿掉，不只拿快捷键。快捷键是在编辑器建好时就写进
  // 键盘表的，之后再摘掉也不会从表里消失。Cmd-Z 必须落到隐藏的源码。
  // 列表标记同理：换成能看层级的版本（见 list-labels.ts）。
  await crepe.editor.remove(history)
  await crepe.editor.remove(syncListOrderPlugin)
  // GFM 的删除线规则吃单波浪线（`~…~`），会把本应用的下标抢成删除线。
  // 摘掉它，由 live-inputs 的规则只认 `~~…~~`。
  await crepe.editor.remove(strikethroughInputRule)
  let ready = false
  crepe.on((listener) => {
    listener.markdownUpdated((_ctx, _raw, prev) => {
      // 这一轮写回已经发生，编辑器里不再有「源码还没跟上」的改动。
      // 纯外部同步（整篇替换、补空段）也会进这里：监听器只跳过带
      // addToHistory=false 的那一笔，附加事务仍然会把防抖排上。那不是用户改的，不能写回。
      const fromUser = userDirty
      userDirty = false
      writeBack.pending = false
      releaseIdle()
      if (!ready || !fromUser) return
      // 监听器在 create 时就拿住了当时的 serializer，而我们包上写回规则的
      // 序列化器是在 create 之后才换的（wrapSourceCodec）。这里重新取一遍，
      // 写回才会带上 Setext 还原、列表记号这些处理，和 getMarkdown() 同一份。
      let markdown: string
      try {
        markdown = crepe.getMarkdown()
      } catch {
        return
      }
      if (markdown === prev) return
      options.onChange(markdown, prev)
      // 列表标记的形状按源码画：写回之后源码变了，文档本身没变，
      // 得单独催一次装饰重算。否则缩进换标记后要等下一次输入才更新。
      if (options.preview !== undefined) {
        setTimeout(() => {
          if (!ready) return
          try {
            crepe.editor.action((ctx) => {
              const view = ctx.get(editorViewCtx)
              view.dispatch(view.state.tr.setMeta('live-source', true))
            })
          } catch {
            // 编辑器已经拆了；下次挂载会重新算。
          }
        }, 0)
      }
    })
  })
  await crepe.create()
  crepe.editor.action(wrapSourceCodec)
  ready = true

  return {
    editor: () => crepe.editor,
    getMarkdown: () => {
      try {
        return crepe.getMarkdown()
      } catch {
        return null
      }
    },
    normalize: (markdown) =>
      crepe.editor.action((ctx) => ctx.get(serializerCtx)(ctx.get(parserCtx)(markdown))),
    setMarkdown: (markdown) => {
      // 同步期间的附加事务和视图更新里嵌套派出的事务都算外部同步。
      syncing = true
      try {
        crepe.editor.action((ctx) => {
          const view = ctx.get(editorViewCtx)
          const parser = ctx.get(parserCtx)
          const doc = parser(markdown)
          // 外部推过来的正文（撤销、换笔记、别的入口改的）。这不是用户在这里的编辑，
          // 写回监听器按 addToHistory=false 跳过，免得撤销又触一次重排写回。
          const tr = view.state.tr
            .replaceWith(0, view.state.doc.content.size, doc.content)
            .setMeta('addToHistory', false)
          view.dispatch(tr)
        })
      } finally {
        syncing = false
      }
    },
    run: (action) => runMilkAction(crepe.editor, action),
    touch: () => {
      crepe.editor.action((ctx) => {
        const view = ctx.get(editorViewCtx)
        view.dispatch(view.state.tr.setMeta('live-fold', true))
      })
    },
    keepSelection: () => keepLiveSelection(crepe.editor),
    pendingWrite: () => writeBack.pending,
    whenIdle: () => {
      if (!writeBack.pending) return Promise.resolve()
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          const at = idleWaiters.indexOf(done)
          if (at !== -1) idleWaiters.splice(at, 1)
          resolve()
        }, 600)
        const done = (): void => {
          clearTimeout(timer)
          resolve()
        }
        idleWaiters.push(done)
      })
    },
    revealSourceLine: (line) => {
      try {
        crepe.editor.action((ctx) => {
          const view = ctx.get(editorViewCtx)
          const body = splitNote(options.chrome?.body() ?? options.markdown).body
          const map = sourceLineMap(view.state.doc, body.split('\n'))
          let entry = map.find((item) => item.line === line)
          if (entry === undefined) entry = map.find((item) => item.line >= line)
          if (entry === undefined) entry = map[map.length - 1]
          if (entry === undefined) return
          let node: Node | null = view.nodeDOM(entry.from)
          while (node !== null && node !== view.dom) {
            if (node instanceof HTMLElement && node.getClientRects().length > 0) {
              node.scrollIntoView({ block: 'center', inline: 'nearest' })
              return
            }
            node = node.parentNode
          }
        })
      } catch {
        // 编辑器已经拆了。
      }
    },
    destroy: () => {
      ready = false
      releaseIdle()
      codeCopy.stop()
      stopLanguageMenu()
      return crepe.destroy().then(() => undefined)
    }
  }
}

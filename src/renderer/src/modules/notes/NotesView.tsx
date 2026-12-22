// 笔记页:左 rail + 中编辑 + 右预览(三区,可折叠 rail、可拖分隔条)。
//
// 自动保存的生命周期在这里收口:切模块/失焦/关窗都要 flush。去抖计时器本身在 store 里
// (放组件里会在卸载时把待保存的改动一起带走)。

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode
} from 'react'
import { parentOf, baseNameOf } from '@shared/notes'
import { buildWikiIndex, resolveWikiTarget, type WikiLink, type WikiResolution } from '@shared/wikilinks'
import { useT } from '../../hooks/useT'
import { highlightCodeNodes } from '../../lib/code-highlight'
import { resolvePreviewSrc } from '../../lib/note-asset'
import {
  linePrefix,
  setEmbedSizeInBody,
  setEmbedSpecInBody,
  setMediaSizeInBody,
  type EmbedRange,
  type MediaSize,
  type MediaTarget
} from '../../lib/note-media-size'
import { setMathInBody } from '../../lib/note-math'
import { findAlignRange, setAlignBody } from '../../lib/note-align'
import { collectAnchors, editorLineFor, previewScrollFor, type LineAnchor } from '../../lib/scroll-sync'
import { DEFAULT_FIND_OPTIONS, type FindState } from '../../lib/note-find'
import {
  renderMarkdown,
  slugifyHeading,
  type CalloutKind,
  type DiagramBlock,
  type EmbedSpec,
  type ServiceBlock,
  type TableLabels,
  type WikiLabels
} from '../../lib/markdown'
import { TABLE_BORDER_PX } from '@shared/note-table-style'
import { useSettingsStore } from '../../state/settings-store'
import { refKey, uniqueByRefKey } from '../../lib/note-refs'
import { useServicesStore } from '../../state/services-store'
import { relTime } from '../../lib/rel-time'
import { showToast } from '../../lib/utils'
import { referenceNoteInAi } from '../../lib/ai-nav'
import { confirmDangerous } from '../../lib/elevation'
import { useFilesStore } from '../../state/files-store'
import { DocBackButton } from './DocBackButton'
import { DocExportMenu } from './DocExportMenu'
import { useNotesStore } from '../../state/notes-store'
import { useNotesViewsStore } from '../../state/notes-views-store'
import { useNoteRefPickerStore } from '../../state/note-ref-picker-store'
import { useLightboxStore } from '../../state/lightbox-store'
import { DiagramDialog, type DiagramDialogTarget } from './DiagramDialog'
import { EmbedDialog } from './EmbedDialog'
import { MathBlock } from './MathBlock'
import { MathDialog } from './MathDialog'
import { AlignDialog } from './AlignDialog'
import { MermaidBlock } from './MermaidBlock'
import { NoteEditor, type NoteEditorHandle } from './NoteEditor'
import { Skeleton } from '../../components/ui/Skeleton'
import type { WikiTarget } from './note-completions'
import { NoteBlockMenu, NoteInsertMenu, type InsertMenuMode } from './NoteBlockMenus'
import { NoteBacklinks } from './NoteBacklinks'
import { NoteGraph } from './NoteGraph'
import { ServiceCard } from './ServiceCard'
import { ServiceCardPicker } from './ServiceCardPicker'
import { hasServiceFence, parseServiceFence } from '../../lib/service-card'
import { collectBacklinks } from '../../lib/note-backlinks'
import { NoteMovePicker } from './NoteMovePicker'
import { NoteFindBar } from './NoteFindBar'
import { createFindSurface } from './find-surface'
import { narrowestBlockAtLine, parseMarkdownBlocks, type MarkdownBlock } from '../../lib/markdown-blocks'
import { buildPreviewOutline } from '../../lib/preview-outline'
import { applyPreviewFoldDom, previewFoldRoot } from '../../lib/preview-fold'
import { PreviewOutlineRail } from './PreviewOutlineRail'
import { locatorOf, matchBlockAfterMove, siblingMoveSlot, type BlockLocator } from '../../lib/block-move'
import {
  NotePropertiesPopover,
  NotePropertyAdd,
  NotePropertyChips,
  type PropertyAnchor
} from './NoteProperties'
import { NotesRail } from './NotesRail'
import { StickyWall } from './StickyWall'
import { NoteToolbar } from './NoteToolbar'
import { NotesFooter } from './NotesFooter'
import { NotesCalendar } from './NotesCalendar'
import { NotesAggregateViews } from './NotesAggregateViews'
import { NotesToday } from './NotesToday'
import { DailyContextBar } from './DailyContextBar'
import { DailyPendingView } from './DailyPendingView'
import { LiveScopeProvider, liveLineAt, renderLiveSlot, type LiveBlock } from './LiveNote'
import { MilkNote } from './MilkNote'
import type { MilkdownHost } from './milkdown/host'
import type { LiveFold } from './milkdown/live-fold'
import { blankInsertLine, blankParagraphAt, LIVE_GAP, liveBlockAt, type LiveBlockSource } from '../../lib/live-block'
import { caretOffsetAt } from '../../lib/live-caret'
import { FileView } from './FileView'
import {
  clearPendingNoteScroll,
  noteOrigin,
  openNoteDoc,
  useActiveDocKind,
  usePendingNoteScroll,
  type NoteReturnScroll
} from './doc-actions'
import { dateOfNoteId } from '@shared/note-date'
import { isDailyNote, resolveDailyDir } from '../../lib/note-template'

/** 渲染器引用必须是稳定的:预览的 memo 依赖它,每次新建函数会让整篇重解析 */
const HIGHLIGHT = highlightCodeNodes
/** 没有折叠时复用同一个空集合,避免下游 effect 因新建 Set 而重跑 */
const EMPTY_FOLDED: ReadonlySet<string> = new Set()
/** 这些 input 没有原生撤销;在它们上面按 ⌘Z 应该撤销笔记,而不是什么都不发生 */
const NO_NATIVE_UNDO_INPUTS: ReadonlySet<string> = new Set([
  'checkbox',
  'radio',
  'button',
  'submit',
  'reset',
  'range',
  'color',
  'file'
])

/** 文本类输入控件自己处理 ⌘Z(打字撤销);其余控件交给笔记的撤销栈。 */
function handlesOwnUndo(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.closest('textarea, select, [contenteditable="true"], .cm-editor') !== null) return true
  const input = target.closest('input')
  if (input === null) return false
  return !NO_NATIVE_UNDO_INPUTS.has(input.type)
}

/** 插入点附近那一行是不是刚开的空段落。insertBlockBefore 会多补一行，行号会偏一格。 */
function gapLineNear(body: string, from: number): number | null {
  for (const index of [from, from + 1, from - 1, from + 2]) {
    const block = liveBlockAt(body, index)
    if (block?.text === '' && block.marker === '') return index
  }
  return null
}

/** 文末那一段还没写字。再点文末是进入它，不是再插一段。 */
function trailingGapLine(body: string): number | null {
  const lines = body.split('\n')
  const open = lines.findLastIndex((text) => text === LIVE_GAP)
  if (open < 0) return null
  return lines.slice(open + 1).every((text) => text.trim() === '') ? open : null
}

/** 视图切换的一对实心标。to 是点下去会去的那一档：
    源码是命令行的 >_，实时是左齐的三行、末行短一截。同一 16 网格。 */
function NoteViewSwitchGlyph({ to }: { to: 'edit' | 'live' }): React.JSX.Element {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      {to === 'edit' ? (
        <>
          <path d="M1.45 1.7 8.15 6.7 1.45 11.7 3.85 11.7 10.55 6.7 3.85 1.7Z" />
          <rect x="8.15" y="12.45" width="6.3" height="2.05" rx="0.45" />
        </>
      ) : (
        <>
          <rect x="1.6" y="1.9" width="12.8" height="2.25" rx="1.05" />
          <rect x="1.6" y="6.85" width="12.8" height="2.25" rx="1.05" />
          <rect x="1.6" y="11.8" width="8.15" height="2.25" rx="1.05" />
        </>
      )}
    </svg>
  )
}

export function NotesView(): React.JSX.Element {
  const t = useT()
  const activeDocKind = useActiveDocKind()
  const railCollapsed = useNotesStore((s) => s.railCollapsed)
  const setRailCollapsed = useNotesStore((s) => s.setRailCollapsed)
  const draft = useNotesStore((s) => s.draft)
  const todayOpen = useNotesStore((s) => s.todayOpen)
  const viewsOpen = useNotesViewsStore((s) => s.open)
  const openingId = useNotesStore((s) => s.openingId)
  const docSession = useNotesStore((s) => s.docSession)
  const notes = useNotesStore((s) => s.notes)
  const dirty = useNotesStore((s) => s.dirty)
  const saving = useNotesStore((s) => s.saving)
  const conflict = useNotesStore((s) => s.conflict)
  const externalChanged = useNotesStore((s) => s.externalChanged)
  const viewMode = useNotesStore((s) => s.viewMode)
  const dailyViewMode = useNotesStore((s) => s.dailyViewMode)
  const setDailyViewMode = useNotesStore((s) => s.setDailyViewMode)
  const calendarOpen = useNotesStore((s) => s.calendarOpen)
  const pendingDay = useNotesStore((s) => s.pendingDay)
  const splitRatio = useNotesStore((s) => s.splitRatio)
  const setViewMode = useNotesStore((s) => s.setViewMode)
  const setSplitRatio = useNotesStore((s) => s.setSplitRatio)
  const setBody = useNotesStore((s) => s.setBody)
  const setTitle = useNotesStore((s) => s.setTitle)
  const toggleTask = useNotesStore((s) => s.toggleTask)
  const resolveConflict = useNotesStore((s) => s.resolveConflict)
  const remove = useNotesStore((s) => s.remove)
  const flush = useNotesStore((s) => s.flush)
  /** 文档属性弹层的锚点;null = 关着 */
  const [propAnchor, setPropAnchor] = useState<PropertyAnchor | null>(null)
  const openProps = useCallback((el: HTMLElement, focusKey?: string) => {
    setPropAnchor({ rect: el.getBoundingClientRect(), focusKey })
  }, [])
  const closeProps = useCallback(() => {
    setPropAnchor(null)
    // 关掉弹层就把属性改动交给自动保存;切去表格的路径还会自己 await flush
    void flush()
  }, [flush])
  const openPicker = useNoteRefPickerStore((s) => s.openAt)
  // 表格边框的全局默认(单表可覆盖)。订阅整份 settings 而不是两个字段 ——
  // 两次 `useSettingsStore` 选择器在语言/主题切换时会各跑一遍,不划算
  const settings = useSettingsStore((s) => s.settings)
  const selectedFolder = useNotesStore((s) => s.selectedFolder)
  const stickyDir = (settings?.quickNoteDir ?? '便签').trim()
  // 点便签目录时主区是卡片墙。编辑器先让出来，这一页不改正文
  const showStickyWall = selectedFolder === stickyDir && draft === null
  const dailyDir = resolveDailyDir(settings?.dailyNoteDir)
  const dailyDate = draft === null ? null : dateOfNoteId(draft.id)
  const isDaily = draft !== null && dailyDate !== null && isDailyNote(draft.id, dailyDir)
  // 普通笔记走主干的实时 / 源码 / 分栏。日记没有分栏,实时同样是 Milkdown,另有只读预览。
  const surface: 'live' | 'edit' | 'split' | 'preview' = isDaily ? dailyViewMode : viewMode
  const isDailyRef = useRef(false)
  isDailyRef.current = isDaily

  const editorRef = useRef<NoteEditorHandle | null>(null)
  // 实时档的编辑器。底栏用它发命令，源码档不读。换笔记时 MilkNote 会先交 null 再交新的。
  const [milkHost, setMilkHost] = useState<MilkdownHost | null>(null)
  const onMilkHost = useCallback((host: MilkdownHost | null) => {
    setMilkHost(host)
    // 编辑器是异步建好的。建好时折叠数据已经在 ref 里，补一次装饰。
    // 第一次装饰算完时目录还没交过来，再补一轮。
    if (host !== null) {
      queueMicrotask(() => host.touch())
      requestAnimationFrame(() => host.touch())
    }
  }, [])
  const previewRef = useRef<HTMLDivElement | null>(null)
  const shellRef = useRef<HTMLDivElement | null>(null)
  const [dragging, setDragging] = useState(false)
  const [tagInput, setTagInput] = useState('')
  const [diagram, setDiagram] = useState<DiagramDialogTarget | null>(null)
  const [embedOpen, setEmbedOpen] = useState(false)
  /** 正在编辑的嵌入：围栏行区间 + 当前地址 / 宽高。null = 新建。 */
  const [embedEdit, setEmbedEdit] = useState<{
    range: EmbedRange
    url: string
    width: number | null
    height: number | null
  } | null>(null)
  /** 正在编辑的块级公式：行区间 + TeX。null = 没打开。 */
  const [mathEdit, setMathEdit] = useState<{ range: EmbedRange; tex: string } | null>(null)
  /** 正在编辑的对齐包裹块：行区间 + 中间的 Markdown。 */
  const [alignEdit, setAlignEdit] = useState<{ range: EmbedRange; inner: string } | null>(null)
  const [blockMenu, setBlockMenu] = useState<{ block: MarkdownBlock; anchor: DOMRect; line: number } | null>(null)
  const [insertMenu, setInsertMenu] = useState<{
    line: number
    anchor: DOMRect
    mode: InsertMenuMode
  } | null>(null)
  const [movePicker, setMovePicker] = useState<BlockLocator | null>(null)
  /**
   * 实时档正在编的那一块的起点。范围和文字每次按当前正文重算,撤销才反映得出来;
   * 编辑面自己认起点,文字没变就不动光标。换笔记或离开这一档才清掉。
   */
  const [liveFrom, setLiveFrom] = useState<number | null>(null)
  const liveCaretRef = useRef<number | null>(null)
  const livePointRef = useRef<{ x: number; y: number } | null>(null)
  const liveBlockRef = useRef<LiveBlock | null>(null)
  /** 刚在空白处插入的空段落。正文更新后按它进入编辑，不在点击当下的旧正文上猜行号。 */
  const pendingGapRef = useRef<number | null>(null)
  useEffect(() => {
    setLiveFrom(null)
  }, [docSession, surface])
  const found: LiveBlockSource | null =
    surface === 'live' && liveFrom !== null && draft !== null ? liveBlockAt(draft.body, liveFrom) : null
  const liveBlock: LiveBlock | null =
    found === null ? null : { ...found, caret: liveCaretRef.current, point: livePointRef.current }
  liveBlockRef.current = liveBlock
  if (pendingGapRef.current !== null && draft !== null) {
    const gapLine = gapLineNear(draft.body, pendingGapRef.current)
    if (gapLine !== null) {
      pendingGapRef.current = null
      liveCaretRef.current = 0
      livePointRef.current = null
      if (liveFrom !== gapLine) setLiveFrom(gapLine)
    }
  }
  /**
   * 落点是在两块之间的空隙里，还是在这一块的盒子上。
   * 引用、列表的盒子比文字高，点在文字上沿仍是编辑这一块，不能当成插段。
   * 只有点在盒子外面的空隙（贴着上沿或下沿）才开一段新的。
   */
  const clickBand = (el: HTMLElement, y: number): 'above' | 'below' | 'inside' => {
    const box = el.getBoundingClientRect()
    if (y < box.top + 3) return 'above'
    if (y > box.bottom - 3) return 'below'
    return 'inside'
  }

  const onLiveClick = (e: React.MouseEvent<HTMLDivElement>): void => {
    if (e.defaultPrevented || e.button !== 0) return
    const target = e.target as HTMLElement
    // 实时档：图片单击交给模块选中层，双击才全屏查看（与预览档单击查看区分开）。
    const img = target.closest('img.md-img') as HTMLImageElement | null
    if (
      img !== null &&
      e.detail >= 2 &&
      img.closest('a') === null &&
      img.closest('.md-resize-handle') === null
    ) {
      e.preventDefault()
      useLightboxStore.getState().open({
        kind: 'image',
        src: img.currentSrc || img.src,
        alt: img.alt || undefined
      })
      return
    }
    // 点在正文区域里，而不是反向链接、大纲或滚动条上。只有这里的空白才开新段落。
    const inDocumentSurface = (): boolean => {
      if (target.closest('.note-backlinks, .preview-outline, .cm-block-handle, .cm-selection-bubble') !== null) {
        return false
      }
      const host = previewRef.current
      if (host === null) return false
      if (target.closest('.notes-preview-body, .ProseMirror') !== null) return true
      const box = host.getBoundingClientRect()
      return e.clientY >= box.top && e.clientY <= box.bottom && e.clientX <= box.right - 16
    }
    // 已经在编辑面里、或点的是复选框 / 链接 / 缩放角柄,不换块。
    if (target.closest('.md-live, .md-live-href, a, input, .md-resize-handle') !== null) return
    if (target.closest('button') !== null) return
    // 实时档的正文是 Milkdown 自己的编辑器。点在里面由它放光标，
    // 不要按块与块之间的空隙再插一段。只有点在正文外面的空白才在文末追加。
    if (target.closest('.ProseMirror') !== null) return
    const line = liveLineAt(target)
    if (draft === null) return
    // 点在一块的上半或下半、两块之间的空隙、正文下面的空白：就地开一段新的。
    // 点在字的正中仍是编辑这一块，不插段。
    const hit = line === null ? null : (target.closest('[data-line]') as HTMLElement | null)
    const band = hit === null ? null : clickBand(hit, e.clientY)
    if (line === null || band === 'above' || band === 'below') {
      if (!inDocumentSurface()) {
        setLiveFrom(null)
        return
      }
      const source = editorRef.current?.currentBody() || draft.body
      // 文末已经有一段还没写字的段落。再点文末是进入它，不再另插一段。
      if (line === null) {
        const open = trailingGapLine(source)
        if (open !== null) {
          pendingGapRef.current = null
          liveCaretRef.current = 0
          livePointRef.current = null
          setLiveFrom(open)
          return
        }
      }
      const at = line === null ? source.split('\n').length : blankInsertLine(source, line, band === 'above')
      const gap = blankParagraphAt(source, at)
      // 行号超过最后一行时，insertAtLine 会钳回去改最后一行。文末要用能追加的那一条。
      if (at >= source.split('\n').length) editorRef.current?.insertBlockBefore(at, gap.text, 0)
      else editorRef.current?.insertAtLine(gap.from, gap.text, 0)
      const wrote = editorRef.current?.currentBody() || source
      const opened = gapLineNear(wrote, gap.from) ?? trailingGapLine(wrote)
      pendingGapRef.current = opened === null ? gap.from : null
      if (opened !== null) {
        liveCaretRef.current = 0
        livePointRef.current = null
        setLiveFrom(opened)
      }
      return
    }
    // 代码块的行锚在围栏第一行。点在代码上时改的是围栏正文，不是那一行围栏记号。
    const fenceBody = target.closest('.md-code, .md-code-block code')
    const bodyLine = fenceBody instanceof HTMLElement ? Number(fenceBody.getAttribute('data-line')) : NaN
    const block = liveBlockAt(draft.body, Number.isInteger(bodyLine) ? bodyLine : line)
    if (block === null) {
      setLiveFrom(null)
      return
    }
    // 光标落在点中的那个字上,而不是这一块的末尾。点在文字外才放到末尾。
    // 点的是排好版的文字,记号字符不算在里面,要换算回源码里的位置。
    const host = fenceBody instanceof HTMLElement ? fenceBody : target.closest('p, li, h1, h2, h3, h4, h5, h6, .md-h, .md-live') ?? target.closest('[data-line]')
    const visible = host === null ? null : caretOffsetAt(host, e.clientX, e.clientY)
    liveCaretRef.current = visible
    livePointRef.current = { x: e.clientX, y: e.clientY }
    setLiveFrom(block.from)
  }
  /** 图表 / 嵌入对话框要插到哪一行;`mode` 与插入菜单同一口径 */
  const insertLineRef = useRef<{ line: number; mode: InsertMenuMode } | null>(null)
  const [servicePicker, setServicePicker] = useState<{
    line: number
    mode: InsertMenuMode
    anchor: DOMRect
  } | null>(null)

  // 查找 / 替换:面板关掉再打开要保留上一次的查询,所以把输入存在 ref 里,
  // 而不是提到这里当 state —— 否则在查询框每敲一个字都会重渲染整页。
  const [findOpen, setFindOpen] = useState(false)
  const [findReplace, setFindReplace] = useState(false)
  const [findFocus, setFindFocus] = useState(0)
  const findMemory = useRef<FindState>({
    query: '',
    replacement: '',
    options: { ...DEFAULT_FIND_OPTIONS }
  })

  // ── 预览大纲与折叠 ──
  // 折叠只属于阅读视图、不写源文。状态跟着笔记走:换笔记直接归零。
  // 渲染期修正而不是 effect 里清,避免新笔记先套上一篇的折叠闪一下。
  const noteKey = draft?.id ?? null
  const [foldState, setFoldState] = useState<{ noteId: string | null; keys: ReadonlySet<string> }>({
    noteId: noteKey,
    keys: EMPTY_FOLDED
  })
  if (foldState.noteId !== noteKey) setFoldState({ noteId: noteKey, keys: EMPTY_FOLDED })
  const foldedKeys = foldState.noteId === noteKey ? foldState.keys : EMPTY_FOLDED

  const toggleHeadingFold = useCallback(
    (key: string): void => {
      setFoldState((prev) => {
        const keys = new Set(prev.noteId === noteKey ? prev.keys : EMPTY_FOLDED)
        if (keys.has(key)) keys.delete(key)
        else keys.add(key)
        return { noteId: noteKey, keys }
      })
    },
    [noteKey]
  )

  const previewOutline = useMemo(() => buildPreviewOutline(draft?.body ?? ''), [draft?.body])
  const liveFoldRef = useRef<LiveFold | null>(null)
  liveFoldRef.current =
    surface === 'live'
      ? {
          headings: previewOutline.headings,
          folded: foldedKeys,
          onToggle: toggleHeadingFold
        }
      : null

  const closeFind = useCallback(() => {
    setFindOpen(false)
    setFindReplace(false)
    const state = useNotesStore.getState()
    const id = state.draft?.id ?? null
    const settingsNow = useSettingsStore.getState().settings
    const daily =
      id !== null &&
      dateOfNoteId(id) !== null &&
      isDailyNote(id, resolveDailyDir(settingsNow?.dailyNoteDir))
    const mode = daily ? state.dailyViewMode : state.viewMode
    if (mode === 'edit' || mode === 'split') {
      editorRef.current?.focus()
      return
    }
    // 实时档焦点回到排好版的正文，撤销才落在源码上。
    // 日记的纯预览没有可编辑的正文，不把焦点塞进藏起来的编辑器。
    if (mode === 'live') {
      const prose = document.querySelector('.notes-milk .ProseMirror')
      if (prose instanceof HTMLElement) prose.focus()
    }
  }, [])

  const openFind = useCallback((withReplace: boolean) => {
    const state = useNotesStore.getState()
    if (state.draft === null) return
    const settingsNow = useSettingsStore.getState().settings
    const daily =
      dateOfNoteId(state.draft.id) !== null &&
      isDailyNote(state.draft.id, resolveDailyDir(settingsNow?.dailyNoteDir))
    // 日记的纯预览藏着源码区,先回到实时档,查找才有落点。普通笔记不改当前档。
    if (daily && state.dailyViewMode === 'preview') state.setDailyViewMode('live')
    setFindOpen(true)
    setFindReplace((current) => current || withReplace)
    setFindFocus((nonce) => nonce + 1)
  }, [])

  // 预览 / 实时的高亮铺在排好版的正文上；编辑 / 分栏仍画在 CodeMirror 里。
  // 面板只挂一份，跟着当前档走，所以切档时这份 surface 也换。
  const findSurface = useMemo(
    () =>
      createFindSurface({
        mode: surface,
        handleRef: editorRef,
        root: () => {
          const pane = previewRef.current
          if (pane === null) return null
          if (surface === 'live') {
            const prose = pane.querySelector('.notes-milk .ProseMirror')
            return prose instanceof HTMLElement ? prose : null
          }
          const body = pane.querySelector('.notes-preview-body')
          return body instanceof HTMLElement ? body : null
        },
        host: () => milkHost
      }),
    [surface, milkHost]
  )

  // ⌘F 查找 / ⌘⌥F 展开替换 / Esc 关闭。块菜单、插入菜单、移动选择器、模态打开时
  // 不抢它们的键盘。macOS 上 Alt+F 的 e.key 是 `ƒ`,所以按 e.code 判 F。
  const hasDraft = draft !== null
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!hasDraft) return
      // 预览 / 实时的撤销在捕获阶段就转给隐藏的源码。实时档编辑器自己的
      // 历史已经关掉，但它仍会拦住 Cmd-Z，冒泡阶段根本到不了这里。
      // 查找框、表格格子输入框和代码块里的编辑器各自有一份撤销，不抢。
      const undoTarget = document.activeElement
      const undoInField =
        undoTarget instanceof HTMLInputElement ||
        undoTarget instanceof HTMLTextAreaElement ||
        undoTarget instanceof HTMLSelectElement ||
        (undoTarget instanceof HTMLElement &&
          undoTarget.isContentEditable &&
          undoTarget.closest('.notes-milk .ProseMirror') === null)
      if (
        surface === 'live' &&
        (event.metaKey || event.ctrlKey) &&
        event.code === 'KeyZ' &&
        undoTarget?.closest('.cm-content') === null &&
        !undoInField
      ) {
        event.preventDefault()
        event.stopPropagation()
        if (event.shiftKey) editorRef.current?.redo()
        else editorRef.current?.undo()
        return
      }
      const overlayOpen =
        document.querySelector(
          '.notes-move-picker, .notes-block-menu, .notes-insert-menu, .notes-properties-popover, .modal-mask.open'
        ) !== null
      // Esc 先于 defaultPrevented 判断:焦点在正文时 CodeMirror 可能已经吃掉了这个键
      // (它会把 preventDefault 打开),但那不该妨碍关查找面板。
      if (findOpen && !overlayOpen && event.key === 'Escape') {
        event.preventDefault()
        closeFind()
        return
      }
      if (event.defaultPrevented || overlayOpen) return
      // 实时档的块移动走源码档同一条命令。Option 上下是相邻块，焦点留在预览里。
      if (
        surface === 'live' &&
        event.altKey &&
        (event.code === 'ArrowUp' || event.code === 'ArrowDown')
      ) {
        const body = useNotesStore.getState().draft?.body ?? ''
        const from = liveBlockRef.current?.from
        const blocks = parseMarkdownBlocks(body)
        const source = from === undefined ? null : narrowestBlockAtLine(blocks, from)
        const slot = source === null ? null : siblingMoveSlot(blocks, body.split('\n'), source, event.code === 'ArrowUp' ? 'up' : 'down')
        const target = slot === null ? undefined : blocks.find((block) => block.id === slot.targetId)
        if (source !== null && slot !== null && target !== undefined) {
          event.preventDefault()
          const before = body
          editorRef.current?.moveBlock(locatorOf(source), {
            type: 'block',
            locator: locatorOf(target),
            before: slot.before
          })
          // 移动之后继续编的是被挪走的那一块，不是它原来占着的行。
          const after = useNotesStore.getState().draft?.body ?? ''
          const landed = matchBlockAfterMove(source, before, after)
          if (landed !== null) {
            liveCaretRef.current = null
            livePointRef.current = null
            setLiveFrom(landed.from)
            // moveBlock 在源码区可见时会把焦点抢回去。实时档源码区是藏起来的，
            // 焦点要回到正在编的这一块，否则接下来的 Home、退格都落空。
            requestAnimationFrame(() => {
              const live = document.querySelector('.md-live')
              if (live instanceof HTMLElement) live.focus()
            })
          }
        }
        return
      }
      if ((event.metaKey || event.ctrlKey) && event.code === 'KeyF') {
        event.preventDefault()
        openFind(event.altKey)
        return
      }
      // 分栏右栏和日记的只预览里,焦点常常在复选框 / 甘特上,源码区不是焦点。
      // 这些控件没有原生撤销,⌘Z 要转到源码编辑器,否则勾完就退不回去。
      // 焦点在输入控件或源码区里时 ⌘Z 归它们自己。实时档在上面已经转发过。
      if (
        (surface === 'preview' || surface === 'split') &&
        (event.metaKey || event.ctrlKey) &&
        event.code === 'KeyZ' &&
        !event.altKey &&
        !event.isComposing
      ) {
        const target = event.target
        if (handlesOwnUndo(target)) return
        const handle = editorRef.current
        if (handle === null) return
        event.preventDefault()
        if (event.shiftKey) handle.redo()
        else handle.undo()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [closeFind, findOpen, hasDraft, openFind, surface])

  // 换笔记就关掉「移动到…」—— 源定位器属于上一篇的正文
  useEffect(() => {
    setMovePicker(null)
    setServicePicker(null)
  }, [draft?.id])

  // 折叠只属于当前编辑会话:切换笔记或切换编辑/分栏/预览模式时清空,
  // 但不改正文、不清空 CodeMirror history,所以 Cmd+Z 仍只对应用户编辑。
  useEffect(() => {
    editorRef.current?.resetFolds()
  }, [draft?.id, surface])

  const openBlockMenu = useCallback((block: MarkdownBlock, anchor: DOMRect, line: number) => {
    setInsertMenu(null)
    setBlockMenu({ block, anchor, line })
  }, [])
  const openInsertMenu = useCallback((line: number, anchor: DOMRect) => {
    setBlockMenu(null)
    setInsertMenu({ line, anchor, mode: 'at' })
  }, [])

  /**
   * 块菜单开着时,表格设置会就地给普通表补一行样式注释 —— 块的行区间随之变化。
   * 菜单里的复制 / 删除 / 下方插入都用快照里的 `block.from/to`,这里让快照跟着正文
   * 重新定位;否则删表会漏掉那行注释,把注释留在原地。
   *
   * 按 `from` 找而不是按行号:注释插在块的开头(表格块从注释那行起算),所以 from 前后不变。
   */
  useEffect(() => {
    if (blockMenu === null || draft === null) return
    const next = parseMarkdownBlocks(draft.body).find(
      (b) => b.from === blockMenu.block.from && b.kind === blockMenu.block.kind
    )
    if (next === undefined || (next.to === blockMenu.block.to && next.contentTo === blockMenu.block.contentTo)) {
      return
    }
    setBlockMenu((cur) => (cur === null ? null : { ...cur, block: next }))
  }, [draft, blockMenu])
  const openDiagramAt = useCallback((line: number | null, mode: InsertMenuMode = 'at') => {
    insertLineRef.current = line === null ? null : { line, mode }
    setDiagram({ code: null, from: 0, to: 0 })
  }, [])
  const openEmbedAt = useCallback((line: number | null, mode: InsertMenuMode = 'at') => {
    insertLineRef.current = line === null ? null : { line, mode }
    setEmbedOpen(true)
  }, [])

  // ── 滚动同步 ──
  //
  // 两把锁记的是「我们自己刚把滚动条设成了多少」。滚动事件是异步派发的,
  // 用「正在同步」这种布尔标记挡不住(设完就清了,事件才到);比对数值才稳。
  const syncLock = useRef({ preview: -1, editor: -1 })
  const anchorCache = useRef<{ sig: string; anchors: LineAnchor[] }>({ sig: '', anchors: [] })
  /** 预览滚动条「正在滚动」的收尾定时器 */
  const scrollIdle = useRef<ReturnType<typeof setTimeout> | null>(null)

  /**
   * 取预览的源行锚点。用 scrollHeight 当签名:图片加载完、图表渲染完、用户打字
   * 都会改变它,而不变时直接复用 —— 每次滚动都重新量几十个元素会拖慢滚动。
   */
  const anchorsOf = useCallback((el: HTMLElement): LineAnchor[] => {
    const sig = `${el.scrollHeight}`
    if (anchorCache.current.sig === sig) return anchorCache.current.anchors
    const anchors = collectAnchors(el)
    anchorCache.current = { sig, anchors }
    return anchors
  }, [])

  const onEditorScroll = useCallback(() => {
    /*
     * ⚠ 只在**分栏**下联动。
     * 实时档把源码区 `display: none`,它的 scrollTop / clientHeight 全是 0 这类垃圾值。
     * 而回写(拖完列宽写回正文)会让源码区内容被替换、它一动就触发这里,于是拿垃圾值去
     * 反推右栏该滚到哪 → **排版被推到顶部**。只源码时右栏根本不渲染,同理。
     *
     * 模式和开关在滚动发生时读,不关进这个回调。回调若只跟着 scrollSync 重建,
     * 从实时切回分栏后这里仍记着旧模式,源码区一滚就直接 return,右栏不再跟着走。
     * 反过来,从分栏切到实时时旧回调仍以为自己在分栏,藏起来的源码区一滚就把右栏推回顶部。
     */
    if (isDailyRef.current) return
    const { viewMode: mode, scrollSync: linked } = useNotesStore.getState()
    if (mode !== 'split') return
    if (!linked) return
    const ed = editorRef.current
    const pv = previewRef.current
    if (ed === null || pv === null) return
    if (Math.abs(ed.scrollMetrics().top - syncLock.current.editor) < 2) return
    const max = Math.max(0, pv.scrollHeight - pv.clientHeight)
    const target = Math.min(Math.max(previewScrollFor(anchorsOf(pv), ed.topLine()), 0), max)
    pv.scrollTop = target
    syncLock.current.preview = pv.scrollTop // 读回:浏览器可能把值夹紧
  }, [anchorsOf])

  /**
   * 预览的滚动位置,「正文变了」之后要按原样放回去。
   *
   * 为什么需要:在预览里拖完表格 / 引用 / 媒体,回写会换掉整篇正文 → 预览重渲染。
   * 重渲染本身不动 scrollTop,但**内容高度会先塌一下**(块被替换的瞬间),浏览器就把
   * scrollTop 夹到 0 了 —— 松手后视野直接回到文章开头,用户得重新找刚才在改的那张表。
   * 这里在正文变化后把它放回去(按新高度夹一下,内容变短时不会越界)。
   */
  const lastPreviewTop = useRef(0)
  const restoreTop = useRef<number | null>(null)

  const onPreviewScroll = useCallback(() => {
    // 滚动条只在滚动时露脸(见 notes.css 的 [data-scrolling])。直接改 DOM 属性而不是
    // setState —— 滚动是每帧都在发生的事,走 React 会让整篇预览跟着重渲染。
    const pv = previewRef.current
    if (pv !== null) {
      lastPreviewTop.current = pv.scrollTop
      pv.dataset.scrolling = 'true'
      if (scrollIdle.current !== null) clearTimeout(scrollIdle.current)
      scrollIdle.current = setTimeout(() => {
        if (previewRef.current !== null) previewRef.current.dataset.scrolling = 'false'
      }, 900)
    }

    // 与编辑侧同一条:模式在滚动发生时读。切回分栏后这边也认得当前视图。
    if (isDailyRef.current) return
    const { viewMode: mode, scrollSync: linked } = useNotesStore.getState()
    if (mode !== 'split') return
    if (!linked) return
    const ed = editorRef.current
    if (ed === null || pv === null) return
    if (Math.abs(pv.scrollTop - syncLock.current.preview) < 2) return
    ed.scrollToLine(editorLineFor(anchorsOf(pv), pv.scrollTop))
    syncLock.current.editor = ed.scrollMetrics().top
  }, [anchorsOf])

  // 切模式 / 拖分隔条 / 换笔记之后,锚点全都变了 —— 缓存签名靠 scrollHeight,
  // 但宽度变化时高度可能刚好不变,这里显式作废一次
  useEffect(() => {
    anchorCache.current = { sig: '', anchors: [] }
    syncLock.current = { preview: -1, editor: -1 }
  }, [draft?.id, surface, splitRatio])

  // 换笔记:预览的滚动位置归零 —— 编辑器那边已经回到顶部,预览停在上一篇的位置会很怪。
  // 必须排在下面「正文变化后恢复预览滚动」之前:否则会先把上一篇的 top 恢复回来。
  useEffect(() => {
    lastPreviewTop.current = 0
    syncLock.current.preview = -1
    if (previewRef.current !== null) previewRef.current.scrollTop = 0
  }, [draft?.id])

  // 从返回 chip / Esc 回来时,把离开前的阅读位置放回去。
  // 上面先归零,NoteEditor 自己的 docSession 复位也先于这里;rAF 再等一次布局,
  // 避免关系图 / 未加载媒体把高度先撑小、把 scrollTop 夹在顶部。
  const pendingReturnScroll = usePendingNoteScroll()
  useEffect(() => {
    const pending = pendingReturnScroll
    if (pending === null || draft?.id !== pending.id) return
    const pv = previewRef.current
    const ed = editorRef.current
    const raf = requestAnimationFrame(() => {
      // 只恢复离开时真正滚动过的那一面:纯预览时编辑器是隐藏的,反之亦然。
      // 两边都有值(分栏)才一起放回去,避免返回前切过模式把另一面强行拉走。
      const restorePreview =
        pending.scroll.previewTop > 0 || pending.scroll.editorLine <= 0
      const restoreEditor =
        pending.scroll.editorLine > 0 || pending.scroll.previewTop <= 0
      if (
        pv !== null &&
        restorePreview &&
        surface !== 'edit' &&
        surface !== 'live'
      ) {
        const max = Math.max(0, pv.scrollHeight - pv.clientHeight)
        const next = Math.min(Math.max(0, pending.scroll.previewTop), max)
        pv.scrollTop = next
        lastPreviewTop.current = pv.scrollTop
        syncLock.current.preview = pv.scrollTop
      }
      if (ed !== null && restoreEditor && surface !== 'preview') {
        ed.scrollToLine(pending.scroll.editorLine)
        syncLock.current.editor = ed.scrollMetrics().top
      }
      clearPendingNoteScroll()
    })
    return () => cancelAnimationFrame(raf)
  }, [pendingReturnScroll, draft?.id, surface])

  // 正文换了(拖拽写回、AI 改、外部编辑…)→ 把预览的滚动位置放回去
  useEffect(() => {
    const pv = previewRef.current
    if (pv === null) return
    const want = lastPreviewTop.current
    if (want <= 0) return
    const max = Math.max(0, pv.scrollHeight - pv.clientHeight)
    const next = Math.min(want, max)
    if (Math.abs(pv.scrollTop - next) > 1) {
      pv.scrollTop = next
      // 我们自己设的,别让滚动同步把它当成「用户滚的」再反过来推编辑器
      syncLock.current.preview = pv.scrollTop
    }
  }, [draft?.body])

  // 定时器要跟着组件一起收掉,否则卸载后还会去碰已摘掉的 DOM
  useEffect(
    () => () => {
      if (scrollIdle.current !== null) clearTimeout(scrollIdle.current)
    },
    []
  )

  // 预览重渲染会冲掉注入的折叠箭头与隐藏类 —— 每次提交后、绘制前按当前状态重放。
  // 放 layout effect 里是为了不闪:用户改一个字,预览不会先整段展开再收起。
  useLayoutEffect(() => {
    const pv = previewRef.current
    if (pv === null || surface === 'edit') return
    // 实时档的折叠按钮是编辑器自己的装饰。塞进标题 DOM 会被当成正文。
    // 日记的只读预览和分栏一样,折叠画在预览 DOM 上。
    if (surface === 'live') return
    const body = previewFoldRoot(pv)
    if (body === null) return
    applyPreviewFoldDom(
      body,
      previewOutline.headings,
      foldedKeys,
      { fold: t('notes.outline.fold'), unfold: t('notes.outline.unfold') },
      toggleHeadingFold
    )
  }, [draft?.id, draft?.body, surface, foldedKeys, previewOutline, toggleHeadingFold, t])

  // 折叠集合变了，文档没变。通知编辑器重算装饰，按钮和隐藏区间才跟着换。
  useLayoutEffect(() => {
    if (surface !== 'live' || milkHost === null) return
    milkHost.touch()
  }, [surface, milkHost, foldedKeys, previewOutline])

  const renderDiagram = useCallback(
    (b: DiagramBlock): ReactNode => (
      <MermaidBlock
        key={b.key}
        code={b.code}
        // 单元格里的图只读(见 DiagramBlock.editable):它没有自己的源文行,按 from/to 回写会写坏表格行
        onEdit={b.editable ? (code) => setDiagram({ code, from: b.from, to: b.to }) : undefined}
        onUpdateSource={
          b.editable
            ? (next) => {
                const body = useNotesStore.getState().draft?.body
                if (body === undefined) {
                  showToast(t('notes.gantt.saveFailed'), '#f87171', 'fa-circle-exclamation')
                  return
                }
                const prefix = linePrefix(body.split('\n')[b.from] ?? '')
                const fence = ['```mermaid', ...next.split('\n'), '```']
                  .map((line) => prefix + line)
                  .join('\n')
                // 甘特拖动不抢焦点:否则每拖一次光标都从正文跳到围栏里
                editorRef.current?.replaceLines(b.from, b.to, fence, { focus: false })
              }
            : undefined
        }
      />
    ),
    [t]
  )

  // 服务卡片同样走回调:解析不合法就返回 null,markdown 会退回普通代码块。
  // 组件自己订阅 store,主进程推送时只重渲染卡片,不重解析整篇。
  const renderService = useCallback(
    (b: ServiceBlock): ReactNode =>
      parseServiceFence(b.code) === null ? null : <ServiceCard code={b.code} />,
    []
  )

  // 这篇里有服务卡片时才开启主进程的 3s 端口扫描。
  // 服务页离开时会关轮询,笔记页自己不管的话,卡片会停在打开笔记那一刻的快照上。
  const hasServiceCard = useMemo(() => hasServiceFence(draft?.body ?? ''), [draft?.body])
  useEffect(() => {
    if (!hasServiceCard) return
    void useServicesStore.getState().setActive(true).catch(() => {})
    return () => {
      void useServicesStore.getState().setActive(false).catch(() => {})
    }
  }, [hasServiceCard])

  // 公式走回调注入:markdown.tsx 不知道 katex 的存在,HTML 注入关在 MathBlock 里。
  const renderMath = useCallback(
    (tex: string, display: boolean): ReactNode => <MathBlock tex={tex} display={display} />,
    []
  )

  // 提示块默认标题走 i18n。做成 useCallback 是因为它是 NotePreview 的 memo 依赖 ——
  // 每次新建函数会让整篇重新解析。
  const calloutLabel = useCallback((kind: CalloutKind): string => t(`notes.callout.${kind}`), [t])

  // ── wikilink 导航 ──
  //
  // 索引只在列表变化时重建;解析用 getState 读 currentId,回调身份因此保持稳定,
  // 不会因为切换笔记把整篇预览重新解析一遍。
  const wikiIndex = useMemo(() => buildWikiIndex(notes), [notes])
  // 编辑器补全的候选:全部笔记 + 全库在用的标签。上限 500 只影响弹层,不影响索引
  const wikiTargets = useMemo<WikiTarget[]>(
    () => notes.map((n) => ({ id: n.id, title: n.title })),
    [notes]
  )
  const resolveWiki = useCallback(
    (target: string) => resolveWikiTarget(wikiIndex, target, useNotesStore.getState().currentId ?? ''),
    [wikiIndex]
  )
  const wikiLabels = useMemo<WikiLabels>(
    () => ({
      create: (target) => t('notes.wikilink.create').replace('{NAME}', target),
      missing: (target) => t('notes.wikilink.missing').replace('{NAME}', target),
      unsupportedEmbed: (target) => t('notes.wikilink.unsupportedEmbed').replace('{NAME}', target)
    }),
    [t]
  )

  // 反向链接:只按列表里的出站链接快照反查,不读正文。依赖只到 draft.id,
  // 正文每敲一个字都重算一遍没有意义。
  const backlinks = useMemo(
    () =>
      draft === null
        ? { total: 0, sources: [] }
        : collectBacklinks(notes, draft.id),
    [notes, draft?.id]
  )

  /** 点 `[[笔记#标题]]` 后要滚到哪;等目标笔记的预览提交后再消费 */
  const pendingAnchor = useRef<{ id: string; slug: string } | null>(null)
  const [anchorTick, setAnchorTick] = useState(0)
  const creatingNote = useRef(false)

  /** 离开这篇笔记时的阅读位置:关系图在文末,返回不能直接回文首 */
  const captureScroll = useCallback((): NoteReturnScroll | undefined => {
    const previewTop = previewRef.current?.scrollTop ?? 0
    const editorLine = editorRef.current?.topLine() ?? 0
    return previewTop <= 0 && editorLine <= 0 ? undefined : { previewTop, editorLine }
  }, [])

  /** 预览里的笔记内跳转(关系图 / 反链 / 已解析双链):把当前篇记成返回来源 */
  const openFromPreview = useCallback(
    (id: string) => {
      const s = useNotesStore.getState()
      const currentId = s.currentId
      if (currentId === id) return // 自链不压来源
      const title = currentId === null ? '' : s.draft?.title.trim() || baseNameOf(currentId)
      openNoteDoc(
        id,
        currentId !== null && title !== '' ? noteOrigin(currentId, title, captureScroll()) : null
      )
    },
    [captureScroll]
  )

  const onWikiClick = useCallback(
    (link: WikiLink, resolved: WikiResolution | null) => {
      const s = useNotesStore.getState()
      if (resolved !== null) {
        pendingAnchor.current =
          link.heading === null ? null : { id: resolved.id, slug: slugifyHeading(link.heading) }
        setAnchorTick((n) => n + 1)
        openFromPreview(resolved.id)
        return
      }

      // 未解析 → 在当前笔记所在目录新建。重名由 create() 的 uniqueNoteId 自动加序号。
      if (creatingNote.current) return
      const raw = link.target.trim()
      const title = (raw.includes('/') ? baseNameOf(raw) : raw).trim()
      if (title === '') {
        showToast(t('notes.wikilink.invalid').replace('{NAME}', link.target), '#fbbf24', 'fa-triangle-exclamation')
        return
      }
      creatingNote.current = true
      void s.create(title, parentOf(s.currentId ?? '')).finally(() => {
        creatingNote.current = false
      })
    },
    [t, openFromPreview]
  )

  // 打开来源笔记:与关系图 / 双链共用同一条来源链,先保存当前这篇再切换
  const openBacklink = openFromPreview

  // 目标笔记渲染完成后滚动到标题。按 id 找,不用 textContent 重算 ——
  // 标题里带行内标记时,源码与渲染文本的 slug 会不一致。
  useEffect(() => {
    const pending = pendingAnchor.current
    if (pending === null || draft?.id !== pending.id || surface === 'edit') return
    const pv = previewRef.current
    if (pv === null) return
    if (pending.slug === '') {
      pendingAnchor.current = null
      return
    }
    const raf = requestAnimationFrame(() => {
      const el = pv.querySelector(`#${CSS.escape(pending.slug)}`)
      el?.scrollIntoView({ behavior: 'instant', block: 'start' })
      pendingAnchor.current = null
    })
    return () => cancelAnimationFrame(raf)
  }, [draft?.id, draft?.body, surface, anchorTick])

  /**
   * 表格边框的全局默认,以 CSS 变量下发到预览区。
   * 单张表可以在表头上方写 `<!-- table: border=none -->` 覆盖 —— 那层 `.md-table-scope`
   * 会自己再设一遍同名变量,就近生效(内联样式优先级高于祖先的)。
   */
  const tableBorder = settings?.notesTableBorder ?? 'thin'
  const tableColor = settings?.notesTableBorderColor ?? ''
  // 类型写成 Record<string, string> 而不是字面量:CSS 自定义属性不在 React 的
  // CSSProperties 里(它只认标准属性名),字面量会因「没有共同属性」被判成不兼容。
  const tableVars = useMemo<Record<string, string>>(
    () => ({
      '--md-table-bw': `${TABLE_BORDER_PX[tableBorder]}px`,
      ...(tableColor !== '' ? { '--md-table-bc': tableColor } : {})
    }),
    [tableBorder, tableColor]
  )

  /**
   * 拖完角柄 → 把新尺寸写回正文。
   *
   * 走 `setBody` 而不是直接改 CodeMirror:自动保存、dirty 标记、冲突检测都挂在 store 上,
   * 绕过它就会出现「界面上改了但没保存」。写入失败(同一张图在正文里出现多次、
   * 定位不到唯一一张)时明确提示,而不是悄悄什么都不做。
   */
  const onResizeMedia = useCallback(
    (target: MediaTarget, size: MediaSize) => {
      const cur = useNotesStore.getState().draft
      if (cur === null) return
      const next = setMediaSizeInBody(cur.body, target, size)
      if (next === null) {
        showToast(t('notes.media.resizeFailed'), '#fbbf24', 'fa-triangle-exclamation')
        return
      }
      if (next !== cur.body) setBody(next)
    },
    [setBody, t]
  )

  /** 网页嵌入拖完高度 → 改写围栏里的 height: 行。与图片走的是两条路(围栏配置 vs 行内语法) */
  const onResizeEmbed = useCallback(
    (range: EmbedRange, size: MediaSize) => {
      const cur = useNotesStore.getState().draft
      if (cur === null) return
      const next = setEmbedSizeInBody(cur.body, range, size)
      if (next === null) {
        showToast(t('notes.media.resizeFailed'), '#fbbf24', 'fa-triangle-exclamation')
        return
      }
      if (next !== cur.body) setBody(next)
    },
    [setBody, t]
  )

  /** 预览里改表格 → 写回正文。与拖拽一样走 setBody,自动保存/冲突检测都挂在 store 上 */
  const onEditTable = useCallback(
    (next: string) => {
      const cur = useNotesStore.getState().draft
      if (cur === null || next === cur.body) return
      setBody(next)
    },
    [setBody]
  )

  /** 点嵌入地址栏上的铅笔 → 打开编辑框，带回当前地址 / 宽高 */
  const onEditEmbed = useCallback((range: EmbedRange, spec: EmbedSpec) => {
    setEmbedEdit({ range, url: spec.url, width: spec.width, height: spec.height })
  }, [])

  /** 嵌入编辑框的文案。useCallback 是必须的 —— 它是 NotePreview memo 的依赖 */
  const embedLabels = useMemo(() => ({ edit: t('notes.embed.edit') }), [t])

  /** 点公式右上角的铅笔 → 打开编辑框，带回 TeX 源码 */
  const onEditMath = useCallback((range: EmbedRange, tex: string) => {
    setMathEdit({ range, tex })
  }, [])

  /** 公式编辑框的文案。同样要是稳定引用 */
  const mathLabels = useMemo(() => ({ edit: t('notes.math.editTitle') }), [t])

  /** 点对齐块右上角的铅笔 → 打开编辑框，带回中间那几行 Markdown */
  const onEditAlign = useCallback((range: EmbedRange, inner: string) => {
    // 实时档首画用的正文可能落后一步，按最新正文重找区间，别改到别处。
    const body = useNotesStore.getState().draft?.body
    const at = body === undefined ? range : (findAlignRange(body, range, inner) ?? range)
    // 区间里包着标签行之间的空行，编辑框里只摆正文，省得开头结尾各空两行。
    setAlignEdit({ range: at, inner: inner.trim() })
  }, [])

  const alignLabels = useMemo(() => ({ edit: t('notes.align.edit') }), [t])

  /** 表格编辑的文案。useCallback 是必须的 —— 它是预览 memo 的依赖 */
  const tableLabels = useMemo(
    () => ({
      addRow: t('notes.table.addRow'),
      addColumn: t('notes.table.addColumn'),
      delRow: t('notes.table.delRow'),
      delColumn: t('notes.table.delColumn'),
      editHint: t('notes.table.editHint'),
      resizeColumn: t('notes.table.resizeColumn'),
      resizeRow: t('notes.table.resizeRow'),
      rowHandle: t('notes.table.rowHandle'),
      colHandle: t('notes.table.colHandle'),
      headerLocked: t('notes.table.headerLocked'),
      insertRowAbove: t('notes.table.insertRowAbove'),
      insertRowBelow: t('notes.table.insertRowBelow'),
      insertColumnLeft: t('notes.table.insertColumnLeft'),
      insertColumnRight: t('notes.table.insertColumnRight'),
      colAlign: t('notes.table.colAlign'),
      alignDefault: t('notes.table.alignDefault'),
      alignLeft: t('notes.table.alignLeft'),
      alignCenter: t('notes.table.alignCenter'),
      alignRight: t('notes.table.alignRight')
    }),
    [t]
  )

  /** 实时档表格格子的提示：单击就能改。预览 / 分栏档仍用双击文案。 */
  const liveTableLabels = useMemo(
    () => ({ ...tableLabels, editHint: t('notes.table.editHintLive') }),
    [tableLabels, t]
  )

  // 离开模块 / 失焦 / 关窗:一律先把缓冲落盘。失败也只是保持 dirty,绝不丢。
  // 文件库(白板、代码文件)也在 900ms 去抖窗口里,只 flush 笔记会把刚改的白板丢掉。
  useEffect(() => {
    const flush = (): void => {
      void useNotesStore.getState().flush()
      void useFilesStore.getState().flush()
    }
    const onBeforeUnload = (e: BeforeUnloadEvent): void => {
      if (!useNotesStore.getState().dirty && !useFilesStore.getState().dirty) return
      e.preventDefault()
      flush()
    }
    window.addEventListener('blur', flush)
    document.addEventListener('visibilitychange', flush)
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => {
      window.removeEventListener('blur', flush)
      document.removeEventListener('visibilitychange', flush)
      window.removeEventListener('beforeunload', onBeforeUnload)
      flush()
    }
  }, [])

  // 分隔条拖动
  useEffect(() => {
    if (!dragging) return
    const onMove = (e: PointerEvent): void => {
      const box = shellRef.current?.getBoundingClientRect()
      if (!box || box.width === 0) return
      setSplitRatio((e.clientX - box.left) / box.width)
    }
    const onUp = (): void => setDragging(false)
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
  }, [dragging, setSplitRatio])

  const onToggleTask = useCallback(
    (line: number, next: boolean) => {
      // 优先走编辑器:定点 dispatch 能进撤销栈(Cmd+Z 可撤)。编辑器不在(纯预览模式)则退回 store。
      const handle = editorRef.current
      if (handle) handle.toggleTaskAtLine(line, next)
      else toggleTask(line, next)
    },
    [toggleTask]
  )

  /**
   * 「在 AI 中引用」:编辑区有选区就引那一段,没有就引整篇。
   *
   * ⚠ 必须先 flush:正文是 main 在**发送时**现读盘上的,草稿还在 900ms 防抖窗口里的话,
   *   模型拿到的是上一版 —— 而用户看到的分明是刚改过的。
   */
  const referenceInAi = (): void => {
    void (async () => {
      await flush()
      const d = useNotesStore.getState().draft
      if (d === null) return
      const quote = editorRef.current?.selectionText() ?? ''
      referenceNoteInAi({ id: d.id, title: d.title }, quote)
      showToast(
        quote.trim() === ''
          ? t('notes.ai.referenced').replace('{NAME}', d.title)
          : t('notes.ai.referencedQuote')
              .replace('{NAME}', d.title)
              .replace('{N}', String(quote.length)),
        '#4ade80',
        'fa-wand-magic-sparkles'
      )
    })()
  }

  // 文件视图:左栏保留,主体交给 FileView。放在笔记的空态早退之前 ——
  // 关闭笔记不会影响文件文档,反之亦然。
  if (activeDocKind === 'file') {
    return (
      <div id="view-notes" className="notes-view">
        {!railCollapsed && <NotesRail />}
        <FileView />
      </div>
    )
  }

  // 今日:与日历 / 聚合视图同构的全页分支。放在文件页之后、聚合视图之前;
  // 今日打开时即使还有草稿在后台收尾,也应该显示今日页。
  if (todayOpen && activeDocKind === 'note') {
    return (
      <div id="view-notes" className="notes-view">
        {!railCollapsed && <NotesRail />}
        <div className="notes-main notes-main-empty">
          <div className="notes-empty-body notes-today-host">
            <NotesToday
              railCollapsed={railCollapsed}
              onToggleRail={() => setRailCollapsed(!railCollapsed)}
            />
          </div>
          <NotesFooter />
        </div>
      </div>
    )
  }

  // 聚合视图(表格 / 看板):放在文件页之后、日历之前 —— 与日历同构的全页分支。
  if (viewsOpen && activeDocKind === 'note') {
    return (
      <div id="view-notes" className="notes-view">
        {!railCollapsed && <NotesRail />}
        <div className="notes-main notes-main-empty">
          <div className="notes-empty-body notes-views-host">
            <NotesAggregateViews
              railCollapsed={railCollapsed}
              onToggleRail={() => setRailCollapsed(!railCollapsed)}
            />
          </div>
          <NotesFooter />
        </div>
      </div>
    )
  }

  // 日历:主区整块月历。放在文件页之后、便签墙/空态之前 ——
  // 日历打开时即使还有草稿在后台收尾,也应该显示日历。
  if (calendarOpen && activeDocKind === 'note') {
    return (
      <div id="view-notes" className="notes-view">
        {!railCollapsed && <NotesRail />}
        <div className="notes-main notes-main-empty">
          <div className="notes-empty-body notes-calendar-host">
            <NotesCalendar
              railCollapsed={railCollapsed}
              onToggleRail={() => setRailCollapsed(!railCollapsed)}
            />
          </div>
          <NotesFooter />
        </div>
      </div>
    )
  }

  if (showStickyWall) {
    return (
      <div id="view-notes" className="notes-view">
        {!railCollapsed && <NotesRail />}
        <div className="notes-main notes-main-empty">
          <div className="notes-empty-body sticky-wall-host">
            <StickyWall dir={stickyDir} />
          </div>
          <NotesFooter />
        </div>
      </div>
    )
  }

  // 待定的一天:相邻日没有日记文件。不要求 draft === null,
  // 否则旧日记后台保存期间会闪回上一篇。
  if (pendingDay !== null && activeDocKind === 'note') {
    return (
      <div id="view-notes" className="notes-view">
        {!railCollapsed && <NotesRail />}
        <DailyPendingView
          date={pendingDay}
          railCollapsed={railCollapsed}
          onToggleRail={() => setRailCollapsed(!railCollapsed)}
        />
      </div>
    )
  }

  if (draft === null) {
    return (
      <div id="view-notes" className="notes-view">
        {!railCollapsed && <NotesRail />}
        <div className="notes-main notes-main-empty">
          {/*
           * ⚠ 这个折叠按钮**必须有**:它平时住在标题栏里,而标题栏只在打开了笔记时才渲染。
           * 于是「先折叠了目录树、又没打开任何笔记」就成了死胡同 —— 左栏是唯一的入口,
           * 而把它展开的按钮恰恰在左栏对面那个还没出现的标题栏上。用户只能去清 localStorage。
           */}
          <button
            type="button"
            className="notes-rail-toggle floating"
            title={railCollapsed ? t('notes.rail.expand') : t('notes.rail.collapse')}
            onClick={() => setRailCollapsed(!railCollapsed)}
          >
            <i className={railCollapsed ? 'fa-solid fa-angles-right' : 'fa-solid fa-angles-left'} />
          </button>
          {/* 内容单独一层:居中由它负责,底栏才能作为主区的另一个 flex 子项横向铺满。
              加载遮罩也留在这一层里 —— 它只该盖住内容区,不能压住底栏。 */}
          <div className="notes-empty-body">
            {/* 与左栏的首次引导同一套版式:同一次首屏,两边不该一个饱满一个单薄 */}
            <div className="notes-firstrun">
              <div className="notes-firstrun-icon">
                <i className="fa-regular fa-note-sticky" />
              </div>
              <div className="notes-firstrun-title">{t('notes.pick.title')}</div>
              <p className="notes-firstrun-hint">{t('notes.pick.hint')}</p>
            </div>
            {/* 第一次点开笔记:还没有旧正文可保留,同样给一层延迟出现的骨架 */}
            {openingId !== null && (
              <div
                className="notes-opening-layer"
                role="status"
                aria-label={t('notes.opening')}
              >
                <Skeleton rows={8} />
              </div>
            )}
          </div>
          <NotesFooter />
        </div>
      </div>
    )
  }

  const metaLocked = draft.opaque || draft.unclosed
  // 同一端口的 IPv4 / IPv6 算一条。锁住或 refs 认不出时只能看名单,一条都没有就不画按钮。
  const linkedCount = uniqueByRefKey(draft.refs, refKey).length
  const linkReadonly = metaLocked || draft.refsUnparsed
  // 有属性 / 日期时给它们在正文上方单独一条;没有时只在工具条行留一个入口,
  // 不让空笔记白占一行高度。
  const hasProperties = draft.date !== '' || Object.keys(draft.properties).length > 0
  // 只显示目录部分;根层笔记没有目录,那一段就不出现
  const dirPart = parentOf(draft.id)


  return (
    <div id="view-notes" className="notes-view">
      {!railCollapsed && <NotesRail />}

      <div className="notes-main">
        <div className="notes-hd">
          <button
            type="button"
            className="notes-rail-toggle"
            title={railCollapsed ? t('notes.rail.expand') : t('notes.rail.collapse')}
            onClick={() => setRailCollapsed(!railCollapsed)}
          >
            <i className={railCollapsed ? 'fa-solid fa-angles-right' : 'fa-solid fa-angles-left'} />
          </button>
          {/* 标题按整条路径来读:`目录/` + 可编辑的名字 + `.md`。
              前后两段只读 —— 它们由文件在磁盘上的位置决定,不是能随便改的字段。
              这样第三行那个「完整路径」就没有存在的必要了。 */}
          <div className="notes-path">
            {dirPart !== '' && <span className="notes-path-dir">{dirPart}/</span>}
            <span className="notes-title-wrap">
              {/* 镜像层:让包裹元素按文字实际宽度撑开,输入框再铺满它 ——
                  这样 `.md` 紧跟在标题后面,而不是被 flex 推到行尾 */}
              <span className="notes-title-mirror" aria-hidden="true">
                {draft.title !== '' ? draft.title : t('notes.field.titlePlaceholder')}
              </span>
              <input
                className="notes-title"
                // size=1:输入框默认 size=20 会给网格列贡献约 20 字符的固有宽度,
                // 把镜像层的宽度压过去 → `.md` 被推到行尾。压到 1 才由镜像决定列宽。
                size={1}
                value={draft.title}
                placeholder={t('notes.field.titlePlaceholder')}
                onChange={(e) => setTitle(e.target.value)}
                // 离开标题框时才改文件名:边打字边改会让文件被反复重命名(输入法尤其明显)
                onBlur={() => void useNotesStore.getState().syncFileName()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur()
                }}
              />
            </span>
            <span className="notes-path-ext">.md</span>
            <DocBackButton />
          </div>
          <div className="notes-hd-actions">
            {saving && <span className="notes-save-state">{t('notes.save.saving')}</span>}
            {!saving && dirty && <span className="notes-save-state dirty">{t('notes.save.dirty')}</span>}
            {!saving && !dirty && <span className="notes-save-state">{t('notes.save.saved')}</span>}
            <DocExportMenu source={{ kind: 'note', draft }} />
            <button
              type="button"
              className="notes-act"
              title={t('notes.action.referenceAi')}
              onClick={referenceInAi}
            >
              <i className="fa-solid fa-wand-magic-sparkles" />
            </button>
            <button
              type="button"
              className="notes-act danger"
              title={t('notes.action.delete')}
              onClick={() => {
                void (async () => {
                  const ok = await confirmDangerous.request(
                    t('notes.delete.message').replace('{NAME}', draft.title)
                  )
                  if (ok) await remove(draft.id)
                })()
              }}
            >
              <i className="fa-solid fa-trash-can" />
            </button>
          </div>
        </div>

        {/* 只有两行:标题行 + 这一行。左边一枚固定大小的图标,悬停才写出切过去的名字。
            点一下只换图标,按钮宽高不变。竖线之后是一枚关联按钮和标签,这一行放不下才换行。
            分栏和联动滚动在底栏。 */}
        <div className="notes-meta">
          {isDaily ? (
            <div className="notes-modes" role="group">
              {(['live', 'edit', 'preview'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  data-mode={m}
                  className={'notes-mode-btn' + (dailyViewMode === m ? ' active' : '')}
                  title={t(`notes.mode.${m}`)}
                  aria-label={t(`notes.mode.${m}`)}
                  aria-pressed={dailyViewMode === m}
                  onClick={() => setDailyViewMode(m)}
                >
                  <i
                    className={
                      m === 'live'
                        ? 'fa-solid fa-bolt'
                        : m === 'edit'
                          ? 'fa-solid fa-pen'
                          : 'fa-solid fa-eye'
                    }
                  />
                </button>
              ))}
            </div>
          ) : (
          <div className="notes-modes">
            <button
              type="button"
              className="notes-mode-btn"
              title={t(viewMode === 'live' ? 'notes.mode.edit' : 'notes.mode.live')}
              aria-label={t(viewMode === 'live' ? 'notes.mode.edit' : 'notes.mode.live')}
              onClick={() => setViewMode(viewMode === 'live' ? 'edit' : 'live')}
            >
              <NoteViewSwitchGlyph to={viewMode === 'live' ? 'edit' : 'live'} />
            </button>
          </div>
          )}
          {!metaLocked && !hasProperties && (
            <NotePropertyAdd label={t('notes.prop.add')} onOpen={openProps} />
          )}
          <span className="notes-meta-sep" aria-hidden="true" />
          {(linkedCount > 0 || !linkReadonly) && (
            <button
              type="button"
              className="notes-add-ref"
              onClick={(e) => {
                const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
                openPicker(r.left, r.bottom + 6, { readonly: linkReadonly })
              }}
            >
              <i className={linkedCount > 0 ? 'fa-solid fa-link' : 'fa-solid fa-plus'} />
              <span>
                {linkedCount > 0
                  ? t('notes.ref.linkedN').replace('{N}', String(linkedCount))
                  : t('notes.ref.addLink')}
              </span>
            </button>
          )}
          {!metaLocked && (
            <div className="notes-tags-edit">
              {draft.tags.map((tag) => (
                <span key={tag} className="notes-tag-chip">
                  #{tag}
                  <button
                    type="button"
                    onClick={() => useNotesStore.getState().setTags(draft.tags.filter((x) => x !== tag))}
                  >
                    <i className="fa-solid fa-xmark" />
                  </button>
                </span>
              ))}
              <input
                className="notes-tag-input"
                value={tagInput}
                placeholder={t('notes.field.tagsPlaceholder')}
                onChange={(e) => setTagInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter') return
                  const v = tagInput.trim()
                  if (v !== '' && !draft.tags.includes(v)) {
                    useNotesStore.getState().setTags([...draft.tags, v])
                  }
                  setTagInput('')
                }}
              />
            </div>
          )}
          <span className="notes-meta-time">
            {t('notes.meta.updatedAt').replace('{TIME}', relTime(draft.updated, t))}
          </span>
        </div>

        {/* 横幅放在工具条行**之后**:标题行 + 工具条行合计 54px,底线要与左侧栏头/其他页顶栏
            (窗口 y=66)同高(见 notes.css 的 .notes-hd / .notes-meta)。横幅若夹在两者之间,一出现就会把
            工具条和底线往下推;放在分隔线下方既保持头部高度,也仍在正文之前。 */}
        {conflict !== null && (
          <div className="notes-banner conflict">
            <i className="fa-solid fa-code-merge" />
            <span>{t('notes.conflict.banner')}</span>
            <div className="notes-banner-actions">
              <button type="button" className="d-btn" onClick={() => void resolveConflict('disk')}>
                <span>{t('notes.conflict.useDisk')}</span>
              </button>
              <button type="button" className="d-btn accent" onClick={() => void resolveConflict('mine')}>
                <span>{t('notes.conflict.useMine')}</span>
              </button>
            </div>
          </div>
        )}
        {conflict === null && externalChanged && (
          <div className="notes-banner warn">
            <i className="fa-solid fa-triangle-exclamation" />
            <span>{t('notes.external.banner')}</span>
            <div className="notes-banner-actions">
              <button
                type="button"
                className="d-btn"
                onClick={() => {
                  const id = draft.id
                  void (async () => {
                    const { dataSource } = await import('../../data')
                    const note = await dataSource().notes.read(id)
                    if (note) {
                      useNotesStore.setState({
                        draft: { ...useNotesStore.getState().draft!, body: note.body, revision: note.revision },
                        dirty: false,
                        externalChanged: false
                      })
                      showToast(t('toast.noteReloaded'), '#60a5fa', 'fa-rotate')
                    }
                  })()
                }}
              >
                <span>{t('notes.external.reload')}</span>
              </button>
            </div>
          </div>
        )}

        {metaLocked && (
          <div className="notes-banner warn">
            <i className="fa-solid fa-lock" />
            <span>
              {draft.unclosed ? t('notes.fm.unclosed') : t('notes.fm.opaque')}
            </span>
          </div>
        )}
        {draft.frontmatterIssues.length > 0 && (
          <div className="notes-banner warn">
            <i className="fa-solid fa-triangle-exclamation" />
            <span>
              {t('notes.fm.issues')}
              {draft.frontmatterIssues.join('、')}
            </span>
          </div>
        )}
        {draft.refsUnparsed && (
          <div className="notes-banner warn">
            <i className="fa-solid fa-link-slash" />
            <span>{t('notes.refs.unparsed')}</span>
          </div>
        )}

        {isDaily && dailyDate !== null && <DailyContextBar date={dailyDate} />}

        {/* 文档属性:标题 / 工具条 / 标签之外的独立一条,横跨正文全宽。
            放在编辑区上方而不是工具条行里,chips 才有间距,也不会把标签挤走;
            四种视图模式都渲染这一条(它不属于编辑器内容,切模式不会消失)。 */}
        {!metaLocked && hasProperties && (
          <div className="notes-props" data-properties-bar>
            <span className="notes-props-label">
              <i className="fa-solid fa-table-list" />
              <span>{t('notes.prop.barLabel')}</span>
            </span>
            <div className="notes-props-list">
              <NotePropertyChips
                properties={draft.properties}
                date={draft.date}
                onOpen={openProps}
              />
              <NotePropertyAdd label={t('notes.prop.addButton')} onOpen={openProps} />
            </div>
          </div>
        )}

        <div className="notes-shell" ref={shellRef}>
          {/* 纯预览与实时档都不卸载编辑器:重建 CodeMirror 会丢滚动位置、撤销栈与选区。
              实时档的源码区藏起来,改动仍写回它,撤销栈才是同一份。 */}
          <div
            className="notes-pane notes-editor-pane"
            style={{
              display: surface === 'live' || surface === 'preview' ? 'none' : 'flex',
              flex: surface === 'split' ? `${splitRatio} 1 0` : '1 1 0'
            }}
          >
            <NoteEditor
              value={draft.body}
              docSession={docSession}
              onChange={setBody}
              handleRef={editorRef}
              placeholder={t('notes.field.bodyPlaceholder')}
              onScroll={onEditorScroll}
              onBlockMenu={openBlockMenu}
              onEmptyMenu={openInsertMenu}
              // 菜单开着时把块手柄钉在那一行（按钮与弹框一起消失，一起留下）
              pinnedLine={blockMenu?.line ?? null}
              wikiTargets={wikiTargets}
              live={false}
            />
            {findOpen && (surface === 'edit' || surface === 'split') && (
              <NoteFindBar
                surface={findSurface}
                body={draft.body}
                memoryRef={findMemory}
                replaceOpen={findReplace}
                focusNonce={findFocus}
                onToggleReplace={() => setFindReplace((current) => !current)}
                onClose={closeFind}
              />
            )}
          </div>
          {surface === 'split' && (
            <div
              className="notes-divider"
              role="separator"
              onPointerDown={(e) => {
                e.preventDefault()
                setDragging(true)
              }}
            />
          )}
          {surface !== 'edit' && (
            <div
              className="notes-pane notes-preview-pane"
              style={{ flex: surface === 'split' ? `${1 - splitRatio} 1 0` : '1 1 0' }}
            >
              <div
                className="notes-preview"
                ref={previewRef}
                onScroll={onPreviewScroll}
                onClickCapture={surface === 'live' ? onLiveClick : undefined}
              >
                {surface === 'live' ? (
                  <MilkNote
                    body={draft.body}
                    noteId={draft.id}
                    handleRef={editorRef}
                    onHost={onMilkHost}
                    onBlockMenu={openBlockMenu}
                    readFold={() => liveFoldRef.current}
                    // 表格的全局边框 / 颜色和预览档套同一组 CSS 变量。
                    style={tableVars}
                    preview={{
                      body: () => useNotesStore.getState().draft?.body ?? draft.body,
                      prefixLines: () => 0,
                      replaceBody: (next) => setBody(next),
                      resolveImage: resolvePreviewSrc,
                      renderDiagram,
                      renderService,
                      renderMath,
                      highlight: HIGHLIGHT,
                      copyCodeLabel: t('common.copy'),
                      copyCodeDoneLabel: t('common.copied'),
                      calloutLabel,
                      onResizeMedia,
                      onEditEmbed,
                      embedLabels,
                      onEditMath,
                      mathLabels,
                      onEditAlign,
                      alignLabels,
                      tableLabels: liveTableLabels,
                      resolveWiki,
                      onWikiClick,
                      wikiLabels
                    }}
                  />
                ) : (
                <LiveScopeProvider
                  value={{
                    block: null,
                    body: draft.body,
                    handleRef: editorRef,
                    onSplit: () => {}
                  }}
                >
                <NotePreview
                  body={draft.body}
                  editingLine={null}
                  resolveImage={resolvePreviewSrc}
                  onToggleTask={onToggleTask}
                  renderDiagram={renderDiagram}
                  renderService={renderService}
                  renderMath={renderMath}
                  calloutLabel={calloutLabel}
                  resolveEmbed={resolvePreviewSrc}
                  onResizeMedia={onResizeMedia}
                  onResizeEmbed={onResizeEmbed}
                  onEditEmbed={onEditEmbed}
                  embedLabels={embedLabels}
                  onEditMath={onEditMath}
                  mathLabels={mathLabels}
                  onEditAlign={onEditAlign}
                  alignLabels={alignLabels}
                  copyCodeLabel={t('common.copy')}
                  copyCodeDoneLabel={t('common.copied')}
                  onEditTable={onEditTable}
                  tableLabels={tableLabels}
                  tableVars={tableVars}
                  resolveWiki={resolveWiki}
                  onWikiClick={onWikiClick}
                  wikiLabels={wikiLabels}
                />
                </LiveScopeProvider>
                )}
                <NoteBacklinks listing={backlinks} onOpen={openBacklink} />
                <NoteGraph notes={notes} currentId={draft.id} onOpen={openBacklink} />
              </div>
              {findOpen && surface === 'live' && (
                <NoteFindBar
                  surface={findSurface}
                  body={draft.body}
                  memoryRef={findMemory}
                  replaceOpen={findReplace}
                  focusNonce={findFocus}
                  onToggleReplace={() => setFindReplace((current) => !current)}
                  onClose={closeFind}
                />
              )}
              <PreviewOutlineRail
                key={draft.id}
                previewRef={previewRef}
                headings={previewOutline.headings}
                foldedKeys={foldedKeys}
              />
            </div>
          )}
          {/* 打开另一篇期间盖住旧内容:120ms 内完成看不到(不闪),慢的时候给出明确反馈 */}
          {openingId !== null && (
            <div
              className="notes-opening-layer"
              role="status"
              aria-label={t('notes.opening')}
            >
              <Skeleton rows={8} />
            </div>
          )}
        </div>

        {/* 实时、源码、分栏都能改字,底栏一直是排版工具条。
            通用底栏只留给空态和文件页。 */}
        {surface === 'preview' ? (
          <NotesFooter />
        ) : (
        <NoteToolbar
          handleRef={editorRef}
          body={draft.body}
          liveHost={surface === 'live' ? milkHost : null}
          onDiagram={() => openDiagramAt(null)}
          onEmbed={() => openEmbedAt(null)}
        />
        )}
      {blockMenu !== null && (
        <NoteBlockMenu
          key={`${blockMenu.block.from}:${blockMenu.line}`}
          block={blockMenu.block}
          line={blockMenu.line}
          body={draft.body}
          anchor={blockMenu.anchor}
          handleRef={editorRef}
          onClose={() => setBlockMenu(null)}
          onInsertBelow={(line) => {
            setBlockMenu(null)
            // 块的 `to` 是下一个块的首行;按 'below' 插,先补换行再写内容。
            setInsertMenu({ line, anchor: blockMenu.anchor, mode: 'below' })
          }}
          onMoveTo={(block) => {
            setBlockMenu(null)
            setMovePicker(locatorOf(block))
          }}
          onDiagram={(line) => {
            setBlockMenu(null)
            openDiagramAt(line, 'below')
          }}
          onEmbed={(line) => {
            setBlockMenu(null)
            openEmbedAt(line, 'below')
          }}
        />
      )}
      {insertMenu !== null && (
        <NoteInsertMenu
          line={insertMenu.line}
          mode={insertMenu.mode}
          anchor={insertMenu.anchor}
          handleRef={editorRef}
          onClose={() => setInsertMenu(null)}
          onDiagram={(line) => {
            setInsertMenu(null)
            openDiagramAt(line, insertMenu.mode)
          }}
          onEmbed={(line) => {
            setInsertMenu(null)
            openEmbedAt(line, insertMenu.mode)
          }}
          onService={(line) => {
            const at = insertMenu
            setInsertMenu(null)
            setServicePicker({ line, mode: at.mode, anchor: at.anchor })
          }}
        />
      )}
      {servicePicker !== null && (
        <ServiceCardPicker
          anchor={servicePicker.anchor}
          onClose={() => setServicePicker(null)}
          onPick={(body) => {
            const at = servicePicker
            setServicePicker(null)
            const handle = editorRef.current
            if (handle === null) return
            const block = `\`\`\`service\n${body}\n\`\`\``
            const caret = '```service\n'.length
            if (at.mode === 'below') handle.insertBlockBefore(at.line, block, caret)
            else handle.insertAtLine(at.line, block, caret)
          }}
        />
      )}
      {movePicker !== null && (
        <NoteMovePicker
          source={movePicker}
          body={draft.body}
          handleRef={editorRef}
          onClose={() => setMovePicker(null)}
        />
      )}
      <NotePropertiesPopover anchor={propAnchor} onClose={closeProps} />
      <DiagramDialog
        target={diagram}
        onClose={() => {
          insertLineRef.current = null
          setDiagram(null)
        }}
        onInsert={(source) => {
          const at = insertLineRef.current
          // 实时档:底栏打开、没有指定行时插到编辑器当前光标/选区,和其余工具一致。
          if (at === null && surface === 'live' && milkHost !== null) {
            milkHost.run({ kind: 'fence', lang: 'mermaid', body: source })
            return
          }
          if (at === null) {
            editorRef.current?.insertFence('mermaid', source)
          } else {
            const block = '```mermaid\n' + source + '\n```'
            if (at.mode === 'below') editorRef.current?.insertBlockBefore(at.line, block, block.length)
            else editorRef.current?.insertAtLine(at.line, block, block.length)
            insertLineRef.current = null
          }
        }}
        onUpdate={(from, to, source) => {
          /*
           * ⚠ 换掉的那几行要**带上前缀**。
           * 引用 / 提示块里的围栏行是 `> ```mermaid …` —— 直接写裸围栏会把这张图
           * 搬到引用外面去(表格那边踩过同一类)。
           */
          const prefix = linePrefix(draft.body.split('\n')[from] ?? '')
          editorRef.current?.replaceLines(
            from,
            to,
            ['```mermaid', ...source.split('\n'), '```'].map((l) => prefix + l).join('\n')
          )
        }}
      />
      <EmbedDialog
        open={embedOpen || embedEdit !== null}
        initial={embedEdit === null ? null : { url: embedEdit.url, height: embedEdit.height }}
        onClose={() => {
          insertLineRef.current = null
          setEmbedOpen(false)
          setEmbedEdit(null)
        }}
        onInsert={({ url, height }) => {
          // 编辑已有嵌入：按围栏行区间整段重写，地址 / 宽高一起换。
          if (embedEdit !== null) {
            const cur = useNotesStore.getState().draft
            const next =
              cur === null
                ? null
                : setEmbedSpecInBody(cur.body, embedEdit.range, {
                    url,
                    width: embedEdit.width,
                    height
                  })
            if (cur !== null) {
              if (next === null) {
                showToast(t('notes.media.resizeFailed'), '#fbbf24', 'fa-triangle-exclamation')
              } else if (next !== cur.body) {
                setBody(next)
              }
            }
            setEmbedEdit(null)
            return
          }
          const body = height === null ? url : `${url}\nheight: ${height}`
          const at = insertLineRef.current
          if (at === null && surface === 'live' && milkHost !== null) {
            milkHost.run({ kind: 'fence', lang: 'embed', body })
            return
          }
          if (at === null) {
            editorRef.current?.insertFence('embed', body)
          } else {
            const block = `\`\`\`embed ${body}\n\`\`\``
            if (at.mode === 'below') editorRef.current?.insertBlockBefore(at.line, block, block.length)
            else editorRef.current?.insertAtLine(at.line, block, block.length)
            insertLineRef.current = null
          }
        }}
      />
      <MathDialog
        open={mathEdit !== null}
        initial={mathEdit === null ? null : { tex: mathEdit.tex }}
        onClose={() => setMathEdit(null)}
        onSave={(tex) => {
          const cur = useNotesStore.getState().draft
          if (cur === null || mathEdit === null) return
          const next = setMathInBody(cur.body, mathEdit.range, tex)
          if (next === null) {
            showToast(t('notes.media.resizeFailed'), '#fbbf24', 'fa-triangle-exclamation')
          } else if (next !== cur.body) {
            setBody(next)
          }
        }}
      />
      <AlignDialog
        open={alignEdit !== null}
        initial={alignEdit === null ? null : { inner: alignEdit.inner }}
        onClose={() => setAlignEdit(null)}
        onSave={(inner) => {
          const cur = useNotesStore.getState().draft
          if (cur === null || alignEdit === null) return
          // 没改就不写回：重写会把标签行之间的空行收掉，白白把笔记标脏。
          if (inner.trim() === alignEdit.inner.trim()) return
          const next = setAlignBody(cur.body, alignEdit.range, inner)
          if (next === null) {
            showToast(t('notes.media.resizeFailed'), '#fbbf24', 'fa-triangle-exclamation')
          } else if (next !== cur.body) {
            setBody(next)
          }
        }}
      />
      </div>
    </div>
  )
}

/** 预览:走 markdown 的 extended 模式(与帮助页/AI 消息共用一份实现,互不影响) */
function NotePreview({
  body,
  editingLine,
  resolveImage,
  onToggleTask,
  renderDiagram,
  renderService,
  renderMath,
  calloutLabel,
  resolveEmbed,
  onResizeMedia,
  onResizeEmbed,
  onEditEmbed,
  embedLabels,
  onEditMath,
  mathLabels,
  onEditAlign,
  alignLabels,
  copyCodeLabel,
  copyCodeDoneLabel,
  onEditTable,
  tableLabels,
  tableVars,
  resolveWiki,
  onWikiClick,
  wikiLabels
}: {
  body: string
  /** 实时档正在编的那一行。这一块的预览不再重画，编辑面自己拿着那一份字 */
  editingLine: number | null
  resolveImage: (src: string) => string | null
  onToggleTask: (line: number, next: boolean) => void
  renderDiagram: (b: DiagramBlock) => ReactNode
  renderService: (b: ServiceBlock) => ReactNode
  renderMath: (tex: string, display: boolean) => ReactNode
  calloutLabel: (kind: CalloutKind) => string
  resolveEmbed: (url: string) => string | null
  onResizeMedia: (target: MediaTarget, size: MediaSize) => void
  onResizeEmbed: (range: EmbedRange, size: MediaSize) => void
  onEditEmbed: (range: EmbedRange, spec: EmbedSpec) => void
  embedLabels: { edit: string }
  onEditMath: (range: EmbedRange, tex: string) => void
  mathLabels: { edit: string }
  onEditAlign: (range: EmbedRange, inner: string) => void
  alignLabels: { edit: string }
  copyCodeLabel: string
  copyCodeDoneLabel: string
  onEditTable: (body: string) => void
  tableLabels: TableLabels
  /** 表格边框的全局默认(单表可用表头上方的 `<!-- table: -->` 注释覆盖) */
  tableVars: CSSProperties
  resolveWiki: (target: string) => WikiResolution | null
  onWikiClick: (link: WikiLink, resolved: WikiResolution | null) => void
  wikiLabels: WikiLabels
}): React.JSX.Element {
  const t = useT()
  // 每次击键都会重解析整篇 —— 笔记体量下可接受,但不该在无关状态变化时白跑。
  // 依赖里那几个回调都是稳定引用(模块级函数 / useCallback([])),否则 memo 形同虚设。
  const rendered: ReactNode = useMemo(
    () =>
      renderMarkdown(body, 'note', {
        extended: true,
        resolveImage,
        onToggleTask,
        renderDiagram,
        renderService,
        renderMath,
        highlight: HIGHLIGHT,
        calloutLabel,
        resolveEmbed,
        onResizeMedia,
        onResizeEmbed,
        onEditEmbed,
        embedLabels,
        onEditMath,
        mathLabels,
        onEditAlign,
        alignLabels,
        copyCodeLabel,
        copyCodeDoneLabel,
        onEditTable,
        tableLabels,
        // 标题带 id,wikilink 的 #标题 与 `[x](#标题)` 都靠它定位
        anchors: true,
        resolveWiki,
        onWikiClick,
        wikiLabels,
        // 块级元素带上源行号 —— 编辑区与预览区的联动滚动全靠它,实时档也靠它找到点中的那一块
        lineAnchors: true,
        liveLine: editingLine,
        renderLive: editingLine === null ? undefined : renderLiveSlot
      }),
    [
      body,
      resolveImage,
      onToggleTask,
      renderDiagram,
      renderService,
      renderMath,
      calloutLabel,
      resolveEmbed,
      onResizeMedia,
      onResizeEmbed,
      onEditEmbed,
      embedLabels,
      onEditMath,
      mathLabels,
      onEditAlign,
      alignLabels,
      copyCodeLabel,
      copyCodeDoneLabel,
      onEditTable,
      tableLabels,
      resolveWiki,
      onWikiClick,
      wikiLabels,
      renderMath,
      editingLine
    ]
  )

  // 点图片 → 全屏查看。事件委托放在预览容器上,markdown 渲染层保持无副作用
  // (AI 消息 / 帮助页共用同一份渲染器,不该被笔记的交互污染)。
  const onPreviewClick = (e: React.MouseEvent<HTMLDivElement>): void => {
    if (e.defaultPrevented || e.button !== 0) return
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    const img = (e.target as HTMLElement).closest('img.md-img') as HTMLImageElement | null
    if (img === null) return
    // 链接包图 / 缩放角柄上不抢原有交互
    if (img.closest('a') !== null || img.closest('.md-resize-handle') !== null) return
    e.preventDefault()
    useLightboxStore.getState().open({
      kind: 'image',
      src: img.currentSrc || img.src,
      alt: img.alt || undefined
    })
  }

  if (body.trim() === '') {
    return <div className="notes-preview-empty">{t('notes.preview.empty')}</div>
  }
  return (
    <div className="notes-preview-body md-scope" style={tableVars} onClick={onPreviewClick}>
      {rendered}
    </div>
  )
}

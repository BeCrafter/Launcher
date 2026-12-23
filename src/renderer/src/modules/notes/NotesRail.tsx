// 笔记列表栏:搜索(全文) / 标签筛选 / 置顶区 / 目录树 / 目录入口。
//
// 刻意**没有**排序与分组的内置 chip:那一行是应用自己的机关,不是用户的内容。
// 分组交给目录树;同一层的顺序可以拖动,没拖过的层仍按默认顺序。用户的标签只占一行,没有标签时那一行也不出现。
//
// 行的形态也统一了:目录与笔记都是**单行**,列表里只有名字。摘要与标签属于正文,
// 在列表里重复一遍既挤,又和目录的层级感打架(要扫的是「有哪些东西」,不是「它讲了什么」)。

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { isQuickNoteId } from '@shared/ipc'
import {
  baseNameOf,
  parentOf,
  splitFileExt,
  type NoteFileMeta,
  type NoteMeta,
  type NoteRef
} from '@shared/notes'
import { EmptyState } from '../../components/ui/EmptyState'
import { Skeleton } from '../../components/ui/Skeleton'
import { useT } from '../../hooks/useT'
import {
  buildNoteTree,
  findFolder,
  insertTreeToken,
  orderTreeLevel,
  sortNotes,
  treeToken,
  type NoteFolderNode
} from '../../lib/note-tree'
import {
  parsePinnedToken,
  pinnedToken,
  type PinnedKind
} from '../../lib/pinned-files'
import { fileKind, noteFileIcon } from '../../lib/note-file'
import { refTypeLabel } from '../../lib/note-refs'
import { rankByTagHits, tagHitsOf } from '../../lib/note-search'
import { aggregateTags, noteHasTag } from '../../lib/note-tags'
import { relTime } from '../../lib/rel-time'
import { confirmDangerous } from '../../lib/elevation'
import { useRailResize } from '../../lib/use-rail-resize'
import { useFilesStore } from '../../state/files-store'
import { useNotesStore } from '../../state/notes-store'
import { useNotesViewsStore } from '../../state/notes-views-store'
import { useSettingsStore } from '../../state/settings-store'
import { showToast } from '../../lib/utils'
import { cleanIpcErrorMessage } from '../../lib/ipc-error'
import { openOrCreateDaily } from '../../lib/daily-note'
import { isDailyNote, resolveDailyDir } from '../../lib/note-template'
import { todayDate } from '../../lib/notes-calendar'
import {
  openCalendarView,
  openFileDoc,
  openNoteDoc,
  openStickyWallView,
  openViewsView,
  useActiveDocKind
} from './doc-actions'
import { NotesNewMenu, type NewItemKind } from './NotesNewMenu'

/**
 * 缩进栅格。目录与笔记/文件共用同一列:
 *   · 内容列 = ROW_PAD + depth·INDENT;
 *   · 目录图标与笔记/文件图标同列,目录名与笔记标题同列。
 * 展开状态由开/合文件夹图标、加粗与导引线表达,不再占折叠三角槽。
 */
const INDENT = 12
const ROW_PAD = 10
/** 图标槽宽,与 notes.css 的 14px 图标槽保持一致 */
const ICON_SLOT = 14
const rowPad = (depth: number): number => ROW_PAD + depth * INDENT
/** 导引线落在祖先图标槽的中线上 */
const GUIDE_LEFT = ROW_PAD + ICON_SLOT / 2

/** 每一层祖先画一条竖线,让嵌套关系可追踪(光靠缩进,深了就看不出谁属于谁) */
function IndentGuides({ depth }: { depth: number }): React.JSX.Element {
  return (
    <>
      {Array.from({ length: depth }, (_, i) => (
        <span key={i} className="notes-guide" style={{ left: GUIDE_LEFT + i * INDENT }} />
      ))}
    </>
  )
}

/**
 * 打开得很快时不把类型图标换成转圈 —— 本地读盘通常只有几十毫秒,换一下反而像闪屏。
 * 超过这个时长才显示加载态。E2E 通过 <html data-opening-spinner-delay> 控制快/慢两条路径。
 */
const OPENING_SPINNER_DELAY_MS = 200

function openingSpinnerDelay(): number {
  const raw =
    typeof document === 'undefined' ? undefined : document.documentElement.dataset.openingSpinnerDelay
  if (raw === undefined || raw === '') return OPENING_SPINNER_DELAY_MS
  const value = Number(raw)
  return Number.isFinite(value) && value >= 0 ? value : OPENING_SPINNER_DELAY_MS
}

/** 拖拽载荷。text/plain 仍是路径(旧的落点只读它);种类另带一份,避免无扩展名文件和同名笔记撞车。 */
type DragKind = 'note' | 'folder' | 'file'
/**
 * 笔记行的副本身份。置顶笔记会在「置顶」栏和真实目录里各渲染一份,
 * 同一个 data-note-id 因此可能对应两个 DOM 节点 —— 按 id 找行时要说明想找哪一份。
 */
type RailCopy = 'pinned' | 'tree'

function dragKindLabelKey(kind: DragKind): string {
  if (kind === 'folder') return 'notes.move.kind.folder'
  if (kind === 'note') return 'notes.move.kind.note'
  return 'notes.move.kind.file'
}

/**
 * 用一张紧凑卡片替换浏览器默认拖影。
 * 默认拖影是拉满整行的名字按钮:图标和文字后面跟着一大片透明。
 * setDragImage 在调用当下就截图,节点随即拆掉,不留在页面里。
 */
function dragSourceName(source: HTMLElement | null): string {
  if (source === null) return ''
  const titled = source.querySelector('.notes-row-title')
  const text = (titled ?? source.querySelector('span'))?.textContent ?? ''
  return text.trim()
}

/** 拖拽卡片本体。原生拖拽拿它当 setDragImage,指针拖拽把它跟在指针旁边。 */
function buildDragCard(source: HTMLElement | null, kindLabel: string): HTMLDivElement {
  const icon = source?.querySelector('i') ?? null
  const card = document.createElement('div')
  card.className = 'notes-drag-card'
  card.setAttribute('aria-hidden', 'true')
  if (icon !== null) {
    const glyph = document.createElement('i')
    glyph.setAttribute('aria-hidden', 'true')
    glyph.className = icon.className
    const kindAttr = icon.getAttribute('data-kind')
    if (kindAttr !== null) glyph.dataset.kind = kindAttr
    card.appendChild(glyph)
  }
  const title = document.createElement('span')
  title.className = 'notes-drag-card-name'
  title.textContent = dragSourceName(source)
  const kind = document.createElement('span')
  kind.className = 'notes-drag-card-kind'
  kind.textContent = kindLabel
  card.append(title, kind)
  return card
}

/** 收起、飞行的时长。轮询间隔要短于它们,端到端才看得到中间态。 */
const FOLD_MS = 140
const FLIGHT_MS = 180
/** 位移小于这个就不播,避免原地抖一下。 */
const FLIGHT_MIN_PX = 4

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

/** 松手时记下的那一行。飞行层按它画,不另做一张拖影卡。 */
interface FlightSource {
  fromId: string
  kind: DragKind
  /** 从哪一份副本拖起;pinned 笔记的另一次渲染不能被当成起点。文件/目录为 null。 */
  copy: RailCopy | null
  name: string
  iconClass: string
  iconKind: string | null
  /** 相对列表内容的坐标,加上当时的 scrollTop。列表滚动不会把起点弄错。 */
  box: { x: number; y: number; w: number; h: number }
}

/** 置顶文件行用指针拖拽排序(不走原生 HTML5 DnD)。移动超过这个距离才算拖,否则仍是点击。 */
const PIN_DRAG_THRESHOLD = 4
/** 指针贴近列表上下边缘时,每帧滚这么多像素 */
const PIN_SCROLL_STEP = 12
/** 距列表边缘多近开始自动滚 */
const PIN_SCROLL_EDGE = 28

/**
 * 一次置顶文件行的指针拖拽。
 *
 * 手势过程需要的都是**同步可读**的值,所以放在 ref 里:window 监听器挂在按下那一帧,
 * 之后每次重渲染(插入线、`.dragging`)都换不出新闭包,读 state 会拿到拖动开始时的旧值。
 */
/** 置顶区的一行:笔记或任意类型的非 Markdown 文件,顺序由 pinnedOrder 决定 */
type PinnedEntry =
  | { kind: 'note'; note: NoteMeta }
  | { kind: 'file'; file: NoteFileMeta }

interface PinDragSession {
  pointerId: number
  id: string
  /** 置顶区里的笔记行和文件行都走指针拖拽;排序时各按各的列表算 */
  kind: 'note' | 'file'
  source: HTMLElement
  startX: number
  startY: number
  lastX: number
  lastY: number
  active: boolean
  card: HTMLElement | null
  /** 松手时的落点:置顶区排序 / 目录或根层移动 / 都不是 */
  zone: 'pin' | 'drop' | null
  /** zone === 'pin' 时插到哪一行之前;null = 放到最后 */
  anchor: string | null
  /** zone === 'drop' 时的目标目录,'' = 根层 */
  parent: string | null
  scrollDir: -1 | 0 | 1
  scrollRaf: number | null
  detach: () => void
}

/** 目录树一行的指针拖拽。和置顶区一样:超过阈值才接管,落点自己算。 */
interface TreeDragSession {
  pointerId: number
  id: string
  kind: DragKind
  source: HTMLElement
  startX: number
  startY: number
  lastX: number
  lastY: number
  active: boolean
  card: HTMLElement | null
  /** sort = 插到某一层的某个位置;into = 移进目录;root = 移回根层 */
  zone: 'sort' | 'into' | 'root' | null
  /** zone === 'sort' 时的目标层 */
  parent: string | null
  /** zone === 'sort' 时插到这个 token 之前;null = 该层末尾 */
  before: string | null
  /** zone === 'into' 时的目标目录 */
  into: string | null
  scrollDir: -1 | 0 | 1
  scrollRaf: number | null
  expandTimer: ReturnType<typeof setTimeout> | null
  expandPath: string | null
  detach: () => void
}

/** 目录行中间这一段是「移进去」,上下边缘才是排序。 */
const TREE_INTO_TOP = 0.28
const TREE_INTO_BOTTOM = 0.72
/** 指针停在折叠目录中间这么久,自动展开,方便继续往里拖 */
const TREE_EXPAND_MS = 550

/** 行相对列表内容的坐标。绝对定位的飞行层随内容一起滚,要用内容坐标。 */
function contentBox(
  list: HTMLElement,
  row: HTMLElement
): { x: number; y: number; w: number; h: number } {
  const listRect = list.getBoundingClientRect()
  const rowRect = row.getBoundingClientRect()
  return {
    x: rowRect.left - listRect.left,
    y: rowRect.top - listRect.top + list.scrollTop,
    w: rowRect.width,
    h: rowRect.height
  }
}

function findRailRow(
  list: HTMLElement,
  id: string,
  kind: DragKind,
  preferCopy: RailCopy | null = null
): HTMLElement | null {
  const attr = kind === 'note' ? 'data-note-id' : kind === 'folder' ? 'data-folder-path' : 'data-file-path'
  const matches: HTMLElement[] = []
  for (const row of list.querySelectorAll<HTMLElement>(`[${attr}]`)) {
    if (row.getAttribute(attr) === id) matches.push(row)
  }
  if (matches.length === 0) return null
  // 置顶笔记同一 id 会有两份,优先调用方指定的那一份;找不到再回退(DOM 顺序下是置顶副本)
  if (kind === 'note' && preferCopy !== null) {
    const hit = matches.find((row) => row.dataset.railCopy === preferCopy)
    if (hit !== undefined) return hit
  }
  return matches[0]
}

/** 行在列表视口外时,只滚这个容器把它带进来。不用 scrollIntoView,它会把整页一起滚。 */
function scrollRowIntoList(list: HTMLElement, row: HTMLElement): void {
  const box = list.getBoundingClientRect()
  const r = row.getBoundingClientRect()
  if (r.top < box.top || r.bottom > box.bottom) {
    list.scrollTop += r.top - box.top - (box.height - r.height) / 2
  }
}

/** 落点色块要贴住的那一行。根层是底部投放条,其余是目录行本身。 */
function findDropAnchor(list: HTMLElement, target: string): HTMLElement | null {
  if (target === '') return list.querySelector('.notes-rootdrop')
  for (const row of list.querySelectorAll<HTMLElement>('.notes-folder-row')) {
    if (row.dataset.folderPath === target) return row
  }
  return null
}

/** 等主动作持续到阈值再显示;提前结束就保持原图标 */
function useDelayedOpening(active: boolean, delayMs: number): boolean {
  const [shown, setShown] = useState(false)
  useLayoutEffect(() => {
    if (!active) {
      setShown(false)
      return
    }
    if (delayMs <= 0) {
      setShown(true)
      return
    }
    const id = setTimeout(() => setShown(true), delayMs)
    return () => clearTimeout(id)
  }, [active, delayMs])
  return active && shown
}

/** 底栏便签入口图标:未选中折角线框,选中实心翻角。两态同一 24 网格,切换不跳尺寸。 */
function StickyEntryIcon({ selected }: { selected: boolean }): React.JSX.Element {
  return (
    <i className="notes-folder-sticky" aria-hidden="true">
      <svg
        className="notes-folder-sticky-icon"
        data-sticky-icon={selected ? 'fold-solid' : 'fold'}
        viewBox="0 0 24 24"
        width="14"
        height="14"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {selected ? (
          // FA note-sticky 的实心翻角路径。线框墨迹还要往外扩半个描边(1.7),填充直接到自身边界;
          // 按 15.2+1.7 × 16.8+1.7 的墨迹外框放大,两态看起来才一样大
          <g transform="translate(3.55 1.42857) scale(0.0377232143 0.0412946429)">
            <path
              fill="currentColor"
              stroke="none"
              d="M64 80c-8.8 0-16 7.2-16 16l0 320c0 8.8 7.2 16 16 16l224 0 0-80c0-17.7 14.3-32 32-32l80 0 0-224c0-8.8-7.2-16-16-16L64 80zM288 480L64 480c-35.3 0-64-28.7-64-64L0 96C0 60.7 28.7 32 64 32l320 0c35.3 0 64 28.7 64 64l0 224 0 5.5c0 17-6.7 33.3-18.7 45.3l-90.5 90.5c-12 12-28.3 18.7-45.3 18.7l-5.5 0z"
            />
          </g>
        ) : (
          <>
            <path d="M6 3.6h12A1.6 1.6 0 0 1 19.6 5.2v9.6L13.6 20.4H6A1.6 1.6 0 0 1 4.4 18.8V5.2A1.6 1.6 0 0 1 6 3.6Z" />
            <path d="M13.6 20.4v-4.8a1.4 1.4 0 0 1 1.4-1.4h4.6" />
          </>
        )}
      </svg>
    </i>
  )
}

/** 行首图标槽:空闲显示类型图标,打开较慢才原位换成转圈 */
function RowIconSlot({
  opening,
  icon,
  kind
}: {
  opening: boolean
  icon: string
  kind: string
}): React.JSX.Element {
  const showSpinner = useDelayedOpening(opening, openingSpinnerDelay())
  return showSpinner ? (
    <i key="spin" className="fa-solid fa-circle-notch fa-spin notes-row-spin" aria-hidden="true" />
  ) : (
    <i key="icon" className={`fa-solid ${icon} notes-file-icon`} data-kind={kind} aria-hidden="true" />
  )
}

/** 笔记/文件行与目录行共用同一层悬停高亮 */
const ROW_SELECTOR = '.notes-row, .notes-folder-row'

/**
 * 行自身的状态底色优先于悬停高亮 —— 与旧 CSS 的层叠顺序一致
 * (`.selected` / 系统文件投放态都写在 `:hover` 之后)。
 * 这些底色是半透明的,不能只靠绘制顺序:高亮透上来就变成双层色。
 * 内部移动的落点色块自己画,不靠行背景,所以 `.drop-target` 也收起悬停层。
 * `.active` 不在这里判断:置顶笔记的两份副本都带 active,只有选中色块真正所在的那一份
 * 才该收起悬停层 —— 那需要元素身份,交给 paintRailHover 判。
 */
function hoverSuppressed(row: Element): boolean {
  return (
    row.classList.contains('opening') ||
    row.classList.contains('selected') ||
    row.classList.contains('drop-target') ||
    row.classList.contains('file-drop-target') ||
    row.classList.contains('dragging')
  )
}

/** 这一行是不是正在飞过去的那一项。目录的子项也藏住,避免子项先冒出来。 */
function landingOf(
  flight: { toId: string; kind: DragKind; copy: RailCopy | null } | null,
  id: string,
  kind: DragKind,
  copy: RailCopy | null = null
): boolean {
  if (flight === null) return false
  if (flight.kind === 'folder') return id === flight.toId || id.startsWith(`${flight.toId}/`)
  if (flight.kind !== kind || id !== flight.toId) return false
  // 置顶的笔记 / 文件都有两份:只藏真正在飞的那份
  return flight.copy === null || flight.copy === copy
}

/** 行的文档身份。笔记/文件各一个命名空间,路径里的冒号不会冲突。 */
function railRowKey(row: HTMLElement): string | null {
  if (row.dataset.noteId !== undefined) return `note:${row.dataset.noteId}`
  if (row.dataset.filePath !== undefined) return `file:${row.dataset.filePath}`
  return null
}

/**
 * 当前打开的文档在列表里的 key。opening 优先于 active —— 点击当帧只有 opening
 * 已经置上,active 要等读取完成。种类由 useActiveDocKind() 决定:笔记 ↔ 文件
 * 互切时另一个 store 的 active 会晚一帧才收掉,只看 active 会把色块带回旧文档。
 */
function railSelectionKey(
  kind: 'note' | 'file',
  ids: {
    currentId: string | null
    openingId: string | null
    activeFilePath: string | null
    openingFilePath: string | null
  }
): string | null {
  if (kind === 'file') {
    const path = ids.openingFilePath ?? ids.activeFilePath
    return path === null ? null : `file:${path}`
  }
  const id = ids.openingId ?? ids.currentId
  return id === null ? null : `note:${id}`
}

/** 按 key 找行。目标行可能没渲染(筛选/折叠),返回 null。 */
function findRailSelectionRow(
  list: HTMLElement,
  key: string,
  preferCopy: RailCopy | null = null
): HTMLElement | null {
  const rows = Array.from(list.querySelectorAll<HTMLElement>('.notes-row'))
  const matches = rows.filter((row) => railRowKey(row) === key)
  if (matches.length === 0) return null
  if (preferCopy !== null) {
    const hit = matches.find((row) => row.dataset.railCopy === preferCopy)
    if (hit !== undefined) return hit
  }
  return matches[0]
}

/** 正在编辑的目录名/文件名(新建或改名);null = 没有 */
interface NameEdit {
  mode: 'create' | 'rename'
  /** create 时是新建什么(笔记/文件 vs 目录);rename 时改的是目录、笔记还是文件 */
  kind: 'folder' | 'note' | 'file'
  /** 新建时的父目录 */
  parent: string
  /** 改名时的目标 id / 路径 */
  path: string
  /** 置顶笔记有两份副本:改名输入只出现在被点的那一份 */
  copy?: RailCopy
}

/** 新建文档时的默认完整文件名。后缀在同一格里,直接改即可。白板/图表各自用自己的后缀。 */
const NEW_DOC_NAME = '未命名.md'
const NEW_CANVAS_NAME = '未命名.excal'
const NEW_DRAWIO_NAME = '未命名.drawio'

/** 目录行上看到的笔记文件名。标题自己已经以 .md 结尾时不再补一份。 */
function noteRowFileName(title: string): string {
  return /\.md$/i.test(title) ? title : `${title}.md`
}

/**
 * 有扩展名时只选中最后一个点之前的主名,后缀留在选区外。
 * 没有点(或点在开头)则整段选中。只在输入框挂上时做一次。
 */
function selectFileStem(el: HTMLInputElement): void {
  const dot = el.value.lastIndexOf('.')
  const end = dot > 0 ? dot : el.value.length
  el.setSelectionRange(0, end)
}

/**
 * 行内的名字输入(改名 / 新建目录共用)。空名提交视为取消。
 * 目录把光标放到末尾;笔记与文件改名只选主名,后缀留在同一格里。
 */
function NameField({
  value,
  placeholder,
  onChange,
  onCommit,
  onCancel,
  select = 'end'
}: {
  value: string
  placeholder: string
  onChange(value: string): void
  onCommit(): void
  onCancel(): void
  select?: 'end' | 'stem'
}): React.JSX.Element {
  const ref = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (el === null) return
    el.focus()
    // 只在挂载时定位一次:每次重渲染都重选会把用户刚打的字吃掉
    if (select === 'stem') selectFileStem(el)
    else el.setSelectionRange(el.value.length, el.value.length)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return (
    <input
      ref={ref}
      className="notes-folder-input"
      value={value}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
      onBlur={onCommit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onCommit()
        if (e.key === 'Escape') onCancel()
      }}
    />
  )
}

/**
 * 新建文档(笔记 / 其他文件)的行内输入:一格就是完整文件名。
 * 挂上时只选中主名,直接打字换名字,后缀还在;要改类型就改同一格里的后缀。
 */
function CreateDocFields({
  name,
  placeholder,
  onName,
  onCommit,
  onCancel
}: {
  name: string
  placeholder: string
  onName(value: string): void
  onCommit(): void
  onCancel(): void
}): React.JSX.Element {
  const nameRef = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    const el = nameRef.current
    if (el === null) return
    el.focus()
    selectFileStem(el)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return (
    <div className="notes-create-fields">
      <input
        ref={nameRef}
        className="notes-folder-input notes-create-name"
        value={name}
        placeholder={placeholder}
        onChange={(e) => onName(e.target.value)}
        onBlur={onCommit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') onCommit()
          if (e.key === 'Escape') onCancel()
        }}
      />
    </div>
  )
}

export function NotesRail(): React.JSX.Element {
  const t = useT()
  const notes = useNotesStore((s) => s.notes)
  const folders = useNotesStore((s) => s.folders)
  const files = useNotesStore((s) => s.files)
  const expanded = useNotesStore((s) => s.expanded)
  const selectedFolder = useNotesStore((s) => s.selectedFolder)
  const calendarOpen = useNotesStore((s) => s.calendarOpen)
  const viewsOpen = useNotesViewsStore((s) => s.open)
  const loaded = useNotesStore((s) => s.loaded)
  const error = useNotesStore((s) => s.error)
  const truncated = useNotesStore((s) => s.truncated)
  const truncatedFiles = useNotesStore((s) => s.truncatedFiles)
  const query = useNotesStore((s) => s.query)
  const searchResults = useNotesStore((s) => s.searchResults)
  const refFilter = useNotesStore((s) => s.refFilter)
  const tagFilter = useNotesStore((s) => s.tagFilter)
  const currentId = useNotesStore((s) => s.currentId)
  const openingId = useNotesStore((s) => s.openingId)
  const draft = useNotesStore((s) => s.draft)
  // 文件是「同一时刻只开一个文档」的另一半:文件打开时笔记行不再高亮
  const activeFilePath = useFilesStore((s) => s.file?.path ?? null)
  const openingFilePath = useFilesStore((s) => s.openingPath)
  // 当前显示的是笔记还是文件。按最后一次点击同步切换,两个 store 的 active
  // 同时存在时,只有它能判断谁是最新选中的目标。
  const activeDocKind = useActiveDocKind()
  const leaveFile = useFilesStore((s) => s.leave)
  const dir = useNotesStore((s) => s.dir)
  const setQuery = useNotesStore((s) => s.setQuery)
  const pinnedCollapsed = useNotesStore((s) => s.pinnedCollapsed)
  const setPinnedCollapsed = useNotesStore((s) => s.setPinnedCollapsed)
  const filterByRef = useNotesStore((s) => s.filterByRef)
  const setTagFilter = useNotesStore((s) => s.setTagFilter)
  const toggleFolder = useNotesStore((s) => s.toggleFolder)
  const setSelectedFolder = useNotesStore((s) => s.setSelectedFolder)
  const setRailCollapsed = useNotesStore((s) => s.setRailCollapsed)
  // 左右拖拽调宽;拖到 50px 以下直接折叠(复用现有折叠状态与展开按钮)
  const { width, narrow, startResize, resetWidth, onResizeKeyDown } = useRailResize({
    storageKey: 'launcherNotesRailWidth',
    // 窄窗口保持原来的 200px 默认(与 notes.css 的 ≤860px 媒体查询一致)
    defaultWidth: window.innerWidth <= 860 ? 200 : 258,
    onCollapse: () => setRailCollapsed(true)
  })
  const createFolder = useNotesStore((s) => s.createFolder)
  const renameFolder = useNotesStore((s) => s.renameFolder)
  const removeFolder = useNotesStore((s) => s.removeFolder)
  const create = useNotesStore((s) => s.create)
  const createFile = useNotesStore((s) => s.createFile)
  const renameFile = useNotesStore((s) => s.renameFile)
  const moveNote = useNotesStore((s) => s.moveNote)
  const moving = useNotesStore((s) => s.moving)
  const moveLand = useNotesStore((s) => s.moveLand)
  const clearMoveLand = useNotesStore((s) => s.clearMoveLand)
  const showMoving = useDelayedOpening(moving, openingSpinnerDelay())
  const importPaths = useNotesStore((s) => s.importPaths)
  const removeFile = useNotesStore((s) => s.removeFile)
  const setPinned = useNotesStore((s) => s.setPinned)
  const pinnedFiles = useNotesStore((s) => s.pinnedFiles)
  const pinnedOrder = useNotesStore((s) => s.pinnedOrder)
  const treeOrder = useNotesStore((s) => s.treeOrder)
  const saveTreeOrder = useNotesStore((s) => s.saveTreeOrder)
  const setFilePinned = useNotesStore((s) => s.setFilePinned)
  const reorderPinned = useNotesStore((s) => s.reorderPinned)
  const renameNote = useNotesStore((s) => s.renameNote)
  const convertNoteToFile = useNotesStore((s) => s.convertNoteToFile)
  const remove = useNotesStore((s) => s.remove)

  const [edit, setEdit] = useState<NameEdit | null>(null)
  const [draftName, setDraftName] = useState('')
  /** 「新增」二级菜单:浮层挂在 body,这里只记触发按钮与落点目录 */
  const [newMenu, setNewMenu] = useState<{ anchor: HTMLElement; parent: string } | null>(null)
  /**
   * 用户实际点开的那一份副本。置顶笔记在置顶栏和目录树里各有一份,
   * 用 state 而不是 ref:点同一篇笔记的另一份时 store 会提前 return、不重渲染,
   * 只有这里变新对象才能把选中色块挪过去。
   */
  const [selectionTarget, setSelectionTarget] = useState<{ key: string; copy: RailCopy } | null>(null)
  /**
   * Enter 与 blur 可能在同一轮里各调一次 commitEdit:第二次拿着已经改过名的旧路径去提交,
   * 会白撞一次 not-found。用一个同步 ref 挡住(下一次 startEdit 才重新放开)。
   */
  const committingRef = useRef(false)
  /** 标签面板默认收起 —— 标签会越来越多,常驻铺开太占地方 */
  const [tagsOpen, setTagsOpen] = useState(false)
  // 滚动条只在滚动时露出来(见 .notes-rail-list 的 CSS)。停手约 0.9s 后自己隐去 ——
  // 常驻的滚动条在这么窄的一栏里很扎眼,而完全不要又让人不知道还能往下滚。
  // 拖拽:记住被拖的 id 与当前悬停的目标目录('' = 根层),用于高亮与合法性判断。
  // ⚠ 被拖的 id 用 ref 而不是只靠 state:dragstart → dragover 可能落在同一次事件循环里,
  //   那时 React 还没重渲染,state 仍是旧值 —— 合法性判断会误判成「没在拖」而拒绝放下。
  //   ref 是同步写入的,高亮另用 state(那个可以晚一帧)。
  const draggingRef = useRef<{ id: string; kind: DragKind; copy: RailCopy | null } | null>(null)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  /** 被拖的那一份副本;只有它进入 .dragging,置顶栏那份原样不动 */
  const [draggingCopy, setDraggingCopy] = useState<RailCopy | null>(null)
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  /**
   * 置顶区内部排序:插到哪一条之前(null = 放最后);只画插入线,不参与目录落点。
   * 锚点是混排顺序里的 token(`n:<id>` / `f:<path>`),笔记和各类型文件共用一条顺序。
   */
  const [pinDrop, setPinDrop] = useState<{ anchor: string | null } | null>(null)
  /** 目录树排序的插入线:画在哪一行的上沿或下沿 */
  const [treeDrop, setTreeDrop] = useState<{ token: string; edge: 'before' | 'after' } | null>(null)
  /** 正在进行中的置顶行指针拖拽(笔记行/文件行;按下就开始记,超过阈值才算真正拖动) */
  const pinSessionRef = useRef<PinDragSession | null>(null)
  const treeSessionRef = useRef<TreeDragSession | null>(null)
  /**
   * 拖过阈值之后松手,浏览器还会合成一次 click。它的 target 可能落在别的行、
   * 目录按钮甚至置顶区表头上,所以统一在 window 捕获阶段按时间窗吃掉。
   */
  const suppressClickUntilRef = useRef(0)
  // OS 文件拖入是**另一套**状态:null = 没在拖;'' = 根层;其余 = 目标目录
  const [fileDragTarget, setFileDragTarget] = useState<string | null>(null)
  const railRef = useRef<HTMLDivElement | null>(null)
  const [scrolling, setScrolling] = useState(false)
  /** 列表离开顶部。交界的渐变挂这个,不挂停手就摘掉的 scrolling。 */
  const [listScrolled, setListScrolled] = useState(false)
  const scrollTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(
    () => () => {
      if (scrollTimer.current !== null) clearTimeout(scrollTimer.current)
    },
    []
  )

  /*
   * 滚动条自己画,不用原生的。两个原因:
   *   ① 原生滚动条一出现就占掉槽位,内容会横向抽动一下 —— 自己画的用绝对定位,完全不影响布局;
   *   ② 原生滚动条只能贴在容器内侧,做不到「骑在 rail 右侧那条分割线上」。
   * 用 ref 直接改样式而不是走 state:滚动时每帧都 setState 会把整棵树重渲染一遍。
   */
  const listRef = useRef<HTMLDivElement | null>(null)
  const thumbRef = useRef<HTMLDivElement | null>(null)

  /*
   * 悬停高亮:整列只有一个色块,指针换行时从上一行滑到下一行。
   * 用 ref 直接改样式,不走 state —— 鼠标每换一行都重渲染整棵树太贵。
   */
  const hoverPillRef = useRef<HTMLDivElement | null>(null)
  const hoverRowRef = useRef<HTMLElement | null>(null)
  const hoverBoxRef = useRef<{ x: number; y: number; w: number; h: number } | null>(null)
  const hoverHideTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  /** 当前打开的文档在列表里的身份;null = 没有选中。 */
  const selectionKey = railSelectionKey(activeDocKind, {
    currentId,
    openingId,
    activeFilePath,
    openingFilePath
  })

  /*
   * 选中高亮:与悬停层同一套几何,但跟随「当前打开的文档」。
   * 目标只从 store 推导,不读 .active/.opening 类 —— 跨文档切换时行类会先出现
   * 「新文档的 opening 已清掉、active 还没落上」的空档。
   */
  const selectionPillRef = useRef<HTMLDivElement | null>(null)
  const selectionRef = useRef<{
    key: string
    el: HTMLElement
    box: { x: number; y: number; w: number; h: number }
  } | null>(null)
  /** 内部移动的落点色块。几何跟悬停层一样,目标一换就滑过去。 */
  const dropPillRef = useRef<HTMLDivElement | null>(null)
  const dropLabelRef = useRef<HTMLDivElement | null>(null)
  const dropBoxRef = useRef<{
    path: string
    x: number
    y: number
    w: number
    h: number
  } | null>(null)
  /** 松手时记下的旧行。旧行还在就重量一次:目标展开会把它挤动。 */
  const flightSourceRef = useRef<FlightSource | null>(null)
  /** 展开中的目录先收起。记下拿掉的路径,失败时按原路径放回,落地后按新路径放回。 */
  const foldRef = useRef<{
    fromId: string
    kind: DragKind
    copy: RailCopy | null
    parent: string
    paths: string[]
    height: number
    timer: ReturnType<typeof setTimeout>
  } | null>(null)
  const [foldingId, setFoldingId] = useState<string | null>(null)
  /** 正在滑向新位置的那一行。新行和它的子项先藏住,落地再显。 */
  const [flight, setFlight] = useState<{
    name: string
    iconClass: string
    iconKind: string | null
    toId: string
    kind: DragKind
    /** 真正在飞的副本;null = 目录/文件或未渲染,按无副本处理 */
    copy: RailCopy | null
    from: { x: number; y: number; w: number; h: number }
    to: { x: number; y: number; w: number; h: number }
  } | null>(null)
  const flightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** 飞行结束才放回的展开路径。减少动画时直接放回,不经过飞行。 */
  const reopenRef = useRef<string[] | null>(null)

  const hideRailSelection = (): void => {
    selectionRef.current = null
    const pill = selectionPillRef.current
    if (pill !== null) pill.dataset.visible = 'false'
  }

  const cancelRailHoverHide = (): void => {
    if (hoverHideTimer.current !== null) {
      clearTimeout(hoverHideTimer.current)
      hoverHideTimer.current = null
    }
  }

  const hideRailHover = (): void => {
    cancelRailHoverHide()
    hoverRowRef.current = null
    hoverBoxRef.current = null
    const pill = hoverPillRef.current
    if (pill !== null) pill.dataset.visible = 'false'
  }

  /**
   * 指针落在两行之间的缝里时先别收 —— 普通行间隔 1px、置顶行间隔 3px,
   * 还有置顶区到主列表十几 px 的分隔。等一小会儿,进了下一行就直接滑过去。
   */
  const scheduleRailHoverHide = (): void => {
    if (hoverHideTimer.current !== null) return
    hoverHideTimer.current = setTimeout(() => {
      hoverHideTimer.current = null
      hideRailHover()
    }, 120)
  }

  /** 把色块摆到某一行。行高、行距都不固定(普通/置顶/目录行各不同),所以每次量矩形。 */
  const paintRailHover = (row: HTMLElement): void => {
    const rowKey = railRowKey(row)
    // 置顶笔记有两份,只有选中色块真正贴住的那一份收起悬停层;
    // 另一份仍照常显示悬停底色。选中层还没画过(selectedEl 为空)时按 key 收起。
    const selectedEl = selectionRef.current?.el ?? null
    const selectedHere =
      rowKey !== null &&
      rowKey === selectionKey &&
      (selectedEl === null ||
        selectedEl === row ||
        selectedEl.dataset.railCopy === row.dataset.railCopy)
    if (
      draggingRef.current !== null ||
      hoverSuppressed(row) ||
      // rowKey 为 null 时不能比 —— 目录行的 key 也是 null。
      selectedHere
    ) {
      hideRailHover()
      return
    }

    const pill = hoverPillRef.current
    const list = listRef.current
    if (pill === null || list === null) return

    const listRect = list.getBoundingClientRect()
    const rowRect = row.getBoundingClientRect()
    // 绝对定位子元素以滚动容器的 padding box 为包含块、随内容一起滚动,
    // 所以要加上 scrollTop 才是内容坐标。
    const box = {
      x: rowRect.left - listRect.left,
      y: rowRect.top - listRect.top + list.scrollTop,
      w: rowRect.width,
      h: rowRect.height
    }
    hoverRowRef.current = row

    const shown = pill.dataset.visible === 'true'
    const last = hoverBoxRef.current
    if (
      shown &&
      last !== null &&
      last.x === box.x &&
      last.y === box.y &&
      last.w === box.w &&
      last.h === box.h
    ) {
      return
    }
    hoverBoxRef.current = box

    if (!shown) {
      pill.style.transition = 'none'
      pill.style.opacity = '0'
    }
    pill.style.width = `${box.w}px`
    pill.style.height = `${box.h}px`
    pill.style.transform = `translate3d(${box.x}px, ${box.y}px, 0)`
    pill.dataset.visible = 'true'
    if (!shown) {
      // 先把新位置落定,再恢复过渡与透明度:首次出现是原地淡入,
      // 而不是从上一行横穿整列滑过来。
      void pill.offsetWidth
      pill.style.transition = ''
      pill.style.opacity = ''
    }
  }

  useEffect(
    () => () => {
      if (hoverHideTimer.current !== null) clearTimeout(hoverHideTimer.current)
    },
    []
  )

  /*
   * 悬停期间行可能变高(行内改名输入)、变成活动/选中态,或列表重排;
   * 每次渲染后把底色重新贴到同一行。行被删掉(搜索过滤)则直接收掉。
   * 位置没变时 paintRailHover 会提前返回,不干扰正在进行的滑动过渡。
   */
  useLayoutEffect(() => {
    const row = hoverRowRef.current
    if (row === null) return
    if (!row.isConnected) {
      hideRailHover()
      return
    }
    paintRailHover(row)
  })

  /*
   * 选中色块:每次渲染后重新解析目标。切换文档时从当前位置滑到新行;
   * 同一篇文档被布局挪动、或旧行已经不在 DOM 里,就直接落位,不假装成切换。
   * 目标行被筛选/折叠掉则淡出,重新出现时原地淡入。
   */
  const paintRailSelection = (): void => {
    const pill = selectionPillRef.current
    const list = listRef.current
    if (pill === null || list === null) return

    if (selectionKey === null) {
      hideRailSelection()
      return
    }
    const prefer =
      selectionTarget !== null && selectionTarget.key === selectionKey ? selectionTarget.copy : null
    const row = findRailSelectionRow(list, selectionKey, prefer)
    if (row === null) {
      hideRailSelection()
      return
    }

    const listRect = list.getBoundingClientRect()
    const rowRect = row.getBoundingClientRect()
    const box = {
      x: rowRect.left - listRect.left,
      y: rowRect.top - listRect.top + list.scrollTop,
      w: rowRect.width,
      h: rowRect.height
    }

    const prev = selectionRef.current
    const shown = pill.dataset.visible === 'true'
    if (
      shown &&
      prev !== null &&
      prev.key === selectionKey &&
      Math.abs(prev.box.x - box.x) < 0.5 &&
      Math.abs(prev.box.y - box.y) < 0.5 &&
      Math.abs(prev.box.w - box.w) < 0.5 &&
      Math.abs(prev.box.h - box.h) < 0.5
    ) {
      prev.el = row
      return
    }

    const reveal = !shown || prev === null
    // 只有「选中从一个仍在 DOM 里的旧行移到另一行」才滑动。过滤/改名/删除
    // 让旧行断开,或同一行只是被布局挪动(搜索/展开/置顶/新建目录把行挤下去)
    // —— 直接落位,不要从已经不存在或没动过的位置滑过来。
    const slide =
      !reveal && prev !== null && prev.el.isConnected && prev.key !== selectionKey
    const instant = reveal || !slide

    if (instant) {
      pill.style.transition = 'none'
      if (reveal) pill.style.opacity = '0'
    }
    pill.style.width = `${box.w}px`
    pill.style.height = `${box.h}px`
    pill.style.transform = `translate3d(${box.x}px, ${box.y}px, 0)`
    pill.dataset.visible = 'true'
    if (instant) {
      // 先把新位置落定,再恢复过渡:首次出现是原地淡入,重排/断开是直接贴上。
      void pill.offsetWidth
      pill.style.transition = ''
      if (reveal) pill.style.opacity = ''
    }
    selectionRef.current = { key: selectionKey, el: row, box }
  }

  useLayoutEffect(() => {
    paintRailSelection()
  })

  /**
   * 落点色块贴住当前合法目标。第一次出现原地淡入;换成另一个文件夹时
   * 沿用 CSS 过渡滑过去。不合法或拖结束则淡出,不留在上一个文件夹上。
   */
  const paintRailDrop = (): void => {
    const pill = dropPillRef.current
    const label = dropLabelRef.current
    const list = listRef.current
    if (pill === null || label === null || list === null) return

    const hide = (): void => {
      pill.dataset.visible = 'false'
      label.dataset.visible = 'false'
      pill.style.opacity = ''
      label.style.opacity = ''
      dropBoxRef.current = null
    }

    if (dropTarget === null) {
      hide()
      return
    }
    const anchor = findDropAnchor(list, dropTarget)
    if (anchor === null) {
      hide()
      return
    }

    const listRect = list.getBoundingClientRect()
    const rowRect = anchor.getBoundingClientRect()
    const box = {
      path: dropTarget,
      x: rowRect.left - listRect.left,
      y: rowRect.top - listRect.top + list.scrollTop,
      w: rowRect.width,
      h: rowRect.height
    }
    const prev = dropBoxRef.current
    const shown = pill.dataset.visible === 'true'
    if (
      shown &&
      prev !== null &&
      prev.path === box.path &&
      Math.abs(prev.x - box.x) < 0.5 &&
      Math.abs(prev.y - box.y) < 0.5 &&
      Math.abs(prev.w - box.w) < 0.5 &&
      Math.abs(prev.h - box.h) < 0.5
    ) {
      return
    }

    const reveal = !shown || prev === null
    if (reveal) {
      pill.style.transition = 'none'
      label.style.transition = 'none'
      pill.style.opacity = '0'
      label.style.opacity = '0'
    }
    const place = (el: HTMLElement): void => {
      el.style.width = `${box.w}px`
      el.style.height = `${box.h}px`
      el.style.transform = `translate3d(${box.x}px, ${box.y}px, 0)`
    }
    place(pill)
    place(label)
    pill.dataset.visible = 'true'
    label.dataset.visible = 'true'
    if (reveal) {
      void pill.offsetWidth
      pill.style.transition = ''
      label.style.transition = ''
      pill.style.opacity = ''
      label.style.opacity = ''
    }
    dropBoxRef.current = box
  }

  useLayoutEffect(() => {
    paintRailDrop()
  })

  /**
   * 新行出现的那一帧播放。旧行还在就只重量起点:
   * 目标展开会把旧行挤动,起点必须是挤完之后的位置。
   */
  useLayoutEffect(() => {
    const source = flightSourceRef.current
    const list = listRef.current
    if (source === null || list === null) return

    const oldRow = findRailRow(list, source.fromId, source.kind, source.copy)
    if (oldRow !== null) {
      source.box = contentBox(list, oldRow)
      return
    }
    if (moveLand === null || moveLand.fromId !== source.fromId) return

    const reduced = prefersReducedMotion()
    // 落地优先量真实目录里的那一份:移动发生在树里,置顶栏那份只是快捷入口
    const row = findRailRow(list, moveLand.toId, moveLand.kind, 'tree')
    if (row === null) return
    const copy =
      row.dataset.railCopy === 'pinned' || row.dataset.railCopy === 'tree'
        ? row.dataset.railCopy
        : null
    scrollRowIntoList(list, row)
    const to = contentBox(list, row)
    const distance = Math.hypot(to.x - source.box.x, to.y - source.box.y)
    const reopen = reopenRef.current?.map((path) =>
      path === moveLand.fromId || path.startsWith(`${moveLand.fromId}/`)
        ? `${moveLand.toId}${path.slice(moveLand.fromId.length)}`
        : path
    )
    reopenRef.current = reopen ?? null
    flightSourceRef.current = null
    clearMoveLand()

    if (reduced || distance < FLIGHT_MIN_PX) {
      const paths = reopenRef.current
      reopenRef.current = null
      if (paths !== null) {
        const next = new Set(useNotesStore.getState().expanded)
        for (const path of paths) next.add(path)
        useNotesStore.setState({ expanded: next })
      }
      return
    }

    setFlight({
      name: source.name,
      iconClass: source.iconClass,
      iconKind: source.iconKind,
      toId: moveLand.toId,
      kind: moveLand.kind,
      copy,
      from: source.box,
      to
    })
  })

  /** 收起容器挂上的那一帧:从量好的高度收到 0。 */
  useLayoutEffect(() => {
    const node = listRef.current?.querySelector<HTMLElement>('.notes-rail-collapse') ?? null
    if (node === null || node.dataset.started === 'true') return
    node.dataset.started = 'true'
    void node.offsetHeight
    node.style.height = '0px'
  }, [foldingId])

  /** 飞行层挂上的那一帧:先放在旧坐标,强制重排,再滑到新坐标。 */
  useLayoutEffect(() => {
    const node = listRef.current?.querySelector<HTMLElement>('.notes-rail-flight') ?? null
    if (node === null || flight === null || node.dataset.flying === 'true') return
    node.dataset.flying = 'true'
    node.style.transition = 'none'
    node.style.width = `${flight.from.w}px`
    node.style.height = `${flight.from.h}px`
    node.style.transform = `translate3d(${flight.from.x}px, ${flight.from.y}px, 0)`
    void node.offsetWidth
    node.style.transition = ''
    node.style.width = `${flight.to.w}px`
    node.style.height = `${flight.to.h}px`
    node.style.transform = `translate3d(${flight.to.x}px, ${flight.to.y}px, 0)`

    let done = false
    const finish = (): void => {
      if (done) return
      done = true
      node.removeEventListener('transitionend', onEnd)
      if (flightTimerRef.current !== null) {
        clearTimeout(flightTimerRef.current)
        flightTimerRef.current = null
      }
      const reopen = reopenRef.current
      reopenRef.current = null
      setFlight(null)
      if (reopen !== null) {
        const next = new Set(useNotesStore.getState().expanded)
        for (const path of reopen) next.add(path)
        useNotesStore.setState({ expanded: next })
      }
    }
    const onEnd = (event: TransitionEvent): void => {
      if (event.target !== node || event.propertyName !== 'transform') return
      finish()
    }
    node.addEventListener('transitionend', onEnd)
    flightTimerRef.current = setTimeout(finish, FLIGHT_MS + 80)
  }, [flight])

  /** 移动失败:没有落地信息,把收起时拿掉的展开记录按原路径放回去。 */
  useEffect(() => {
    if (moving || moveLand !== null || flightSourceRef.current === null) return
    flightSourceRef.current = null
    const reopen = reopenRef.current
    reopenRef.current = null
    if (reopen === null) return
    const next = new Set(useNotesStore.getState().expanded)
    for (const path of reopen) next.add(path)
    useNotesStore.setState({ expanded: next })
  }, [moving, moveLand])

  const onListPointerMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (e.pointerType !== 'mouse') return
    const target = e.target as Element
    let row = target.closest<HTMLElement>(ROW_SELECTOR)
    if (row === null) {
      for (const dy of [-1, 1, -2, 2, -3, 3]) {
        row =
          document.elementFromPoint(e.clientX, e.clientY + dy)?.closest<HTMLElement>(ROW_SELECTOR) ??
          null
        if (row !== null) break
      }
    }
    if (row === null) {
      scheduleRailHoverHide()
      return
    }
    cancelRailHoverHide()
    paintRailHover(row)
  }

  const onListPointerLeave = (): void => {
    hideRailHover()
  }

  const syncThumb = useCallback((): void => {
    const el = listRef.current
    const thumb = thumbRef.current
    if (!el || !thumb) return
    const { scrollTop, scrollHeight, clientHeight } = el
    if (scrollHeight <= clientHeight + 1) {
      thumb.style.display = 'none'
      return
    }
    const height = Math.max(28, (clientHeight / scrollHeight) * clientHeight)
    const maxTop = clientHeight - height
    thumb.style.display = 'block'
    thumb.style.height = `${height}px`
    thumb.style.transform = `translateY(${
      maxTop <= 0 ? 0 : (scrollTop / (scrollHeight - clientHeight)) * maxTop
    }px)`
  }, [])

  const onListScroll = (): void => {
    syncThumb()
    const top = listRef.current?.scrollTop ?? 0
    setListScrolled(top > 0)
    // 拖拽中滚动(滚轮或贴边自动滚)后,插入线要按新位置重算,否则松手会落到别处
    const session = pinSessionRef.current
    if (session !== null && session.active) {
      retargetPinnedDrag(session, session.lastX, session.lastY)
    }
    const treeSession = treeSessionRef.current
    if (treeSession !== null && treeSession.active) {
      retargetTreeDrag(treeSession, treeSession.lastX, treeSession.lastY)
    }
    setScrolling(true)
    if (scrollTimer.current !== null) clearTimeout(scrollTimer.current)
    scrollTimer.current = setTimeout(() => setScrolling(false), 900)
  }

  const searching = query.trim() !== ''
  /** 筛选/搜索生效时摊平目录:否则深层命中会被折叠目录藏住 */
  const flat = searching || tagFilter !== null

  /**
   * 搜索词命中了哪些笔记的标签(id → 命中的标签名)。
   *
   * 标签行已经撤掉了 —— 标签会越来越多,铺一行既占地方又不好找。改成「边打字边联动」:
   * 由搜索框这个入口召回,而不是先点选再筛。规则本身在 lib/note-search.ts,有单测。
   * 完全在本地算:列表里本来就带着每篇的 tags,不必再问主进程一次。
   */
  const tagHits = useMemo(() => tagHitsOf(notes, query), [notes, query])
  const tagCounts = useMemo(() => aggregateTags(notes), [notes])
  // 便签目录的笔记不进左栏行,也不进顶部置顶区。点目录名才在主区看卡片
  const stickyDir = (useSettingsStore((s) => s.settings?.quickNoteDir) ?? '便签').trim()
  // 日记目录同样只有一行:点目录名进日历,不展开每天的笔记
  const dailyDir = resolveDailyDir(useSettingsStore((s) => s.settings?.dailyNoteDir))
  const isDailyFolder = (path: string): boolean => dailyDir !== '' && path === dailyDir
  // 卡片墙打开时才高亮。打开一篇笔记后 selectedFolder 可能还留着,不能跟着亮。
  const stickySelected =
    stickyDir !== '' &&
    selectedFolder === stickyDir &&
    draft === null &&
    activeDocKind !== 'file' &&
    !calendarOpen

  const visible = useMemo(() => {
    let list = searchResults ?? notes
    if (refFilter !== null) {
      list = list.filter((n) => n.refs.some((r) => r.type === refFilter.type && r.key === refFilter.key))
    }
    if (tagFilter !== null) list = list.filter((n) => noteHasTag(n, tagFilter))
    // 按**创建时间**排,不按 updated:updated 会被自动保存/切换笔记时的 flush 刷新,
    // 于是「点一下笔记,列表就重排一次」—— 排序键本身会变,顺序就不可能稳。
    // created 一旦写入就不再动,顺序稳定;置顶仍由 sortNotes 内部优先。
    return rankByTagHits(sortNotes(list, 'created'), tagHits)
  }, [notes, searchResults, refFilter, tagFilter, tagHits])

  /**
   * 置顶区的**一条混排顺序**:笔记与各类文件(.txt/.png/白板/图表/代码……)按用户拖出来的
   * `pinnedOrder` 交错显示,和它们来自哪个目录、是不是同一种文件无关。
   * 还没进顺序的置顶项(升级前的旧数据、外部改了 frontmatter)按「笔记在前、文件在后」补到末尾。
   */
  const pinnedEntries = useMemo(() => {
    const notesById = new Map(visible.filter((n) => n.pinned).map((n) => [n.id, n]))
    const filesByPath = new Map(files.map((f) => [f.path, f]))
    const out: PinnedEntry[] = []
    const seen = new Set<string>()
    for (const token of pinnedOrder) {
      const entry = parsePinnedToken(token)
      if (entry === null || seen.has(token)) continue
      seen.add(token)
      if (entry.kind === 'note') {
        const note = notesById.get(entry.id)
        // 便签不进左栏置顶区。卡片墙的顺序记在本机，不是这里的图钉
        if (note !== undefined && !isQuickNoteId(note.id, stickyDir)) out.push({ kind: 'note', note })
      } else {
        const file = filesByPath.get(entry.id)
        if (file !== undefined) out.push({ kind: 'file', file })
      }
    }
    for (const n of visible) {
      const token = pinnedToken('note', n.id)
      if (n.pinned && !seen.has(token)) {
        seen.add(token)
        out.push({ kind: 'note', note: n })
      }
    }
    for (const path of pinnedFiles) {
      const token = pinnedToken('file', path)
      if (seen.has(token)) continue
      const file = filesByPath.get(path)
      if (file === undefined) continue
      seen.add(token)
      out.push({ kind: 'file', file })
    }
    return out
  }, [visible, files, pinnedOrder, pinnedFiles, stickyDir])
  const unpinned = useMemo(
    () => visible.filter((n) => !n.pinned && !isQuickNoteId(n.id, stickyDir)),
    [visible, stickyDir]
  )
  // 目录树只用于「没在搜索」时。搜索时**必须摊平渲染**:
  // buildNoteTree 会按笔记的路径自动补出目录节点,而目录默认是折叠的 ——
  // 于是「命中一篇在目录里的笔记」会被塞进折叠的目录下面,界面上什么都看不到
  // (搜标签尤其明显:命中的笔记标题里根本没有搜索词,一旦被折叠就彻底没线索)。
  // 目录树包含置顶项:置顶只是顶部多一份快捷入口,不影响它在真实目录里的位置。
  // flat(搜索 / 标签筛选)仍只用 unpinned —— 结果是列表,同一条重复出现只会制造噪音。
  const tree = useMemo(
    () => buildNoteTree(visible, folders, files),
    [visible, folders, files]
  )

  // 内容或容器尺寸变化都要重算(展开目录、搜索出结果、窗口缩放)
  useEffect(() => {
    syncThumb()
    const el = listRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => syncThumb())
    ro.observe(el)
    return () => ro.disconnect()
  }, [syncThumb, visible, expanded, pinnedCollapsed, refFilter])

  const endDrag = (): void => {
    draggingRef.current = null
    setDraggingId(null)
    setDraggingCopy(null)
    setDropTarget(null)
    setPinDrop(null)
    setTreeDrop(null)
  }

  /** 记下松手时那一行的样子和位置。旧行拆掉之后,飞行层靠这份快照画。 */
  const captureFlightSource = (id: string, kind: DragKind, copy: RailCopy | null = null): void => {
    const list = listRef.current
    const row = list === null ? null : findRailRow(list, id, kind, copy)
    if (list === null || row === null) {
      flightSourceRef.current = null
      return
    }
    const icon = row.querySelector('i')
    flightSourceRef.current = {
      fromId: id,
      kind,
      copy,
      name: dragSourceName(row.querySelector('button, .notes-file-main')),
      iconClass: icon?.className ?? '',
      iconKind: icon?.getAttribute('data-kind') ?? null,
      box: contentBox(list, row)
    }
  }

  /**
   * 松手后真正把行移进目标目录。原生拖拽和置顶区的指针拖拽共用这一段:
   * 展开中的目录先收起再移动(换列表会把子项当帧拆掉,看不到收起),然后播飞行。
   */
  const commitDrop = (id: string, kind: DragKind, copy: RailCopy | null, parent: string): void => {
    if (moving || foldRef.current !== null) return

    // 展开中的目录先在原位收起,再移动。
    const openPaths =
      kind === 'folder'
        ? [...expanded].filter((path) => path === id || path.startsWith(`${id}/`))
        : []
    if (openPaths.length > 0 && !prefersReducedMotion()) {
      // 先量子项占的高度。提交之后它们不再占位,收起就没有高度可过渡。
      const list = listRef.current
      const row = list === null ? null : findRailRow(list, id, 'folder')
      let height = 0
      if (list !== null && row !== null) {
        const top = row.getBoundingClientRect().bottom
        let next = row.nextElementSibling
        while (next instanceof HTMLElement) {
          const child =
            next.dataset.folderPath?.startsWith(`${id}/`) === true ||
            next.dataset.noteId?.startsWith(`${id}/`) === true ||
            next.dataset.filePath?.startsWith(`${id}/`) === true
          if (!child) break
          height = next.getBoundingClientRect().bottom - top
          next = next.nextElementSibling
        }
      }
      // setExpanded 一次只动一个路径。子目录要一起收,否则收起的只是第一层。
      const folded = new Set(expanded)
      for (const path of openPaths) folded.delete(path)
      useNotesStore.setState({ expanded: folded })
      const timer = setTimeout(() => {
        const pending = foldRef.current
        if (pending === null || pending.fromId !== id) return
        foldRef.current = null
        setFoldingId(null)
        // 记下的是原路径。失败时按原路径放回;成功后 moveLand 到了再换成新路径。
        reopenRef.current = openPaths
        captureFlightSource(id, kind, pending.copy)
        void moveNote(id, parent, kind)
      }, FOLD_MS + 20)
      foldRef.current = { fromId: id, kind, copy, parent, paths: openPaths, height, timer }
      setFoldingId(id)
      return
    }
    captureFlightSource(id, kind, copy)
    void moveNote(id, parent, kind)
  }
  /** 指针拖拽的窗口监听器只挂一次;重渲染后要拿到最新的 commitDrop */
  const commitDropRef = useRef(commitDrop)
  commitDropRef.current = commitDrop

  const cancelFlight = (): void => {
    if (flightTimerRef.current !== null) {
      clearTimeout(flightTimerRef.current)
      flightTimerRef.current = null
    }
    flightSourceRef.current = null
    reopenRef.current = null
    setFlight(null)
  }

  /** 收起被取消(再次拖动、卸载):展开记录按原路径放回去,这次不移动。 */
  const cancelFold = (): void => {
    const pending = foldRef.current
    if (pending === null) return
    clearTimeout(pending.timer)
    foldRef.current = null
    setFoldingId(null)
    const restored = new Set(useNotesStore.getState().expanded)
    for (const path of pending.paths) restored.add(path)
    useNotesStore.setState({ expanded: restored })
  }

  useEffect(
    () => () => {
      const pending = foldRef.current
      if (pending !== null) clearTimeout(pending.timer)
      if (flightTimerRef.current !== null) clearTimeout(flightTimerRef.current)
    },
    []
  )

  /** 能不能把正在拖的那个放进 target 目录 */
  const canDropInto = (target: string): boolean => {
    const drag = draggingRef.current
    if (drag === null || moving) return false
    // 搜索/标签筛选把树摊平了,没有文件夹可接,不接受内部拖拽
    if (flat) return false
    if (drag.id === target || target.startsWith(`${drag.id}/`)) return false
    return parentOf(drag.id) !== target
  }

  /** 拖进来的是不是 OS 文件(内部笔记拖拽只带 text/plain) */
  const hasFiles = (e: React.DragEvent): boolean => e.dataTransfer.types.includes('Files')

  /**
   * 指针落在置顶区的哪条边界:返回要插到它之前的那一行的 token,全部在下半部则 null(末尾)。
   *
   * 所有行(笔记和各类文件)在同一条混排顺序里,拖动不受类型 / 来源目录限制。
   */
  const pinAnchorAt = (container: HTMLElement, clientY: number): string | null => {
    const rows = container.querySelectorAll<HTMLElement>(
      '.notes-row[data-rail-copy="pinned"]'
    )
    for (const row of rows) {
      const box = row.getBoundingClientRect()
      if (clientY < box.top + box.height / 2) {
        if (row.dataset.noteId !== undefined) return pinnedToken('note', row.dataset.noteId)
        if (row.dataset.filePath !== undefined) return pinnedToken('file', row.dataset.filePath)
        return null
      }
    }
    return null
  }

  /** 置顶区排序的落点:指针下是置顶区 / 目录 / 根投放条;顺带更新插入线与落点色块。 */
  const retargetPinnedDrag = (session: PinDragSession, x: number, y: number): void => {
    const clear = (): void => {
      session.zone = null
      session.anchor = null
      session.parent = null
      setPinDrop((cur) => (cur === null ? cur : null))
      setDropTarget((cur) => (cur === null ? cur : null))
    }
    const hit = document.elementFromPoint(x, y)
    if (hit === null) {
      clear()
      return
    }
    // 整个置顶区(笔记行 + 各类文件行)都是排序落点:只画插入线,不亮「移入目录」色块。
    // 锚点是混排顺序里的 token,不区分类型 —— 任意两行之间都能插。
    const pinnedZone = hit.closest<HTMLElement>('.notes-pinned')
    if (pinnedZone !== null) {
      const anchor = pinAnchorAt(pinnedZone, y)
      session.zone = 'pin'
      session.anchor = anchor
      session.parent = null
      setPinDrop((cur) => (cur !== null && cur.anchor === anchor ? cur : { anchor }))
      setDropTarget((cur) => (cur === null ? cur : null))
      return
    }
    // canDropInto 读 draggingRef:松手时要赶在 endDrag 之前判
    const folderRow = hit.closest<HTMLElement>('.notes-folder-row')
    const folderPath = folderRow?.dataset.folderPath ?? null
    const onRoot = folderRow === null && hit.closest('.notes-rootdrop') !== null
    const target = folderPath ?? (onRoot ? '' : null)
    if (target !== null && canDropInto(target)) {
      session.zone = 'drop'
      session.anchor = null
      session.parent = target
      setPinDrop((cur) => (cur === null ? cur : null))
      setDropTarget((cur) => (cur === target ? cur : target))
      return
    }
    clear()
  }

  /**
   * 贴边自动滚。原生拖拽由 Chromium 代劳;指针拖拽不滚动的话,
   * 视口外的目录永远拖不到 —— 这直接决定「还能不能把置顶文件拖进目录」。
   */
  const scrollPinnedDrag = (session: PinDragSession): void => {
    if (session.scrollRaf !== null) return
    session.scrollRaf = requestAnimationFrame(() => {
      session.scrollRaf = null
      const list = listRef.current
      if (list === null || pinSessionRef.current !== session || !session.active) return
      if (session.scrollDir === 0) return
      const before = list.scrollTop
      list.scrollTop = before + session.scrollDir * PIN_SCROLL_STEP
      // 到顶 / 到底:滚不动就别空转
      if (list.scrollTop === before) {
        session.scrollDir = 0
        return
      }
      // 指针没动,滚完也可能跨过一行:按最后的坐标重新算落点
      retargetPinnedDrag(session, session.lastX, session.lastY)
      scrollPinnedDrag(session)
    })
  }

  const updatePinScrollDir = (session: PinDragSession, x: number, y: number): void => {
    const list = listRef.current
    if (list === null) return
    const box = list.getBoundingClientRect()
    // 指针横向已经离开列表(拖到正文/编辑器)时不要替用户滚
    const inside = x >= box.left && x <= box.right
    if (!inside) {
      session.scrollDir = 0
      return
    }
    if (y < box.top + PIN_SCROLL_EDGE) session.scrollDir = -1
    else if (y > box.bottom - PIN_SCROLL_EDGE) session.scrollDir = 1
    else session.scrollDir = 0
    if (session.scrollDir !== 0) scrollPinnedDrag(session)
  }

  /** 收尾:拆卡片/监听,把落点提交给 store。commit=false 表示取消(Escape / 失焦)。 */
  const endPinPointerDrag = (session: PinDragSession, commit: boolean): void => {
    if (pinSessionRef.current !== session) return
    pinSessionRef.current = null
    session.detach()
    if (session.scrollRaf !== null) {
      cancelAnimationFrame(session.scrollRaf)
      session.scrollRaf = null
    }
    try {
      session.source.releasePointerCapture(session.pointerId)
    } catch {
      /* 已经释放过了 */
    }
    session.card?.remove()
    session.card = null
    document.body.classList.remove('notes-pin-dragging')
    // 没超过阈值:这次只是普通按下,后面的 click 照常打开文件
    if (!session.active) return
    // 拖过阈值后松手仍会合成一次 click,它的 target 可能是别的行 / 目录按钮 / 置顶表头
    // 只拦 rail 内的:拖到正文里松手后紧接着点编辑器,不该被吞掉
    const railBox = railRef.current?.getBoundingClientRect()
    const insideRail =
      railBox !== undefined &&
      session.lastX >= railBox.left &&
      session.lastX <= railBox.right &&
      session.lastY >= railBox.top &&
      session.lastY <= railBox.bottom
    if (insideRail) suppressClickUntilRef.current = performance.now() + 120
    // 落点用松手时的坐标现算,不依赖上一帧渲染出来的插入线 state
    if (commit) retargetPinnedDrag(session, session.lastX, session.lastY)
    const zone = commit ? session.zone : null
    const anchor = session.anchor
    const parent = session.parent
    endDrag()
    if (zone === 'pin') {
      // 混排顺序只有一条:锚点就是松手时那一行在数组里的位置(null → 末尾)。
      const order = useNotesStore.getState().pinnedOrder
      const toIndex = anchor === null ? order.length : order.indexOf(anchor)
      if (toIndex >= 0) reorderPinned(session.kind, session.id, toIndex)
      return
    }
    if (zone === 'drop' && parent !== null) {
      // 拖进目录:笔记与文件都用被拖条目自己的类型,不能一律当文件。
      commitDropRef.current(session.id, session.kind, 'pinned', parent)
    }
  }

  /**
   * 置顶行的起拖入口(笔记行和文件行共用)。
   *
   * 为什么不用原生 DnD:`dragstart` 在置顶行上不可靠(真实鼠标下根本不发火,
   * 端到端过去靠 CDP 注入 DragData 才绿),所以排序改走 pointer ——
   * 和点击/双击/Enter 同一条事件通道,松手位置也由自己算。
   * 按下只记录起点,超过阈值才真正接管,普通点击不受影响。
   */
  const beginPinPointerDrag = (
    e: React.PointerEvent<HTMLElement>,
    id: string,
    kind: 'note' | 'file'
  ): void => {
    // 触屏不接管:手指在列表上拖动应该是滚动
    if (e.button !== 0 || !e.isPrimary || e.pointerType === 'touch') return
    if (moving || flat || foldRef.current !== null) return
    if (pinSessionRef.current !== null) return
    const source = e.currentTarget
    const session: PinDragSession = {
      pointerId: e.pointerId,
      id,
      kind,
      source,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      active: false,
      card: null,
      zone: null,
      anchor: null,
      parent: null,
      scrollDir: 0,
      scrollRaf: null,
      detach: () => {}
    }
    pinSessionRef.current = session
    // 指针移出窗口后仍要收到 pointerup(window blur 另作兜底)
    try {
      source.setPointerCapture(e.pointerId)
    } catch {
      /* 捕获失败不影响主流程 */
    }

    const activate = (): void => {
      session.active = true
      cancelFlight()
      draggingRef.current = { id: session.id, kind: session.kind, copy: 'pinned' }
      setDraggingId(session.id)
      setDraggingCopy('pinned')
      setPinDrop(null)
      setDropTarget(null)
      hideRailHover()
      // draggable=false 之后换成指针拖,按下那一下仍可能选中标题文字
      window.getSelection()?.removeAllRanges()
      const card = buildDragCard(source, t(dragKindLabelKey(session.kind)))
      card.classList.add('notes-pin-drag-card')
      document.body.appendChild(card)
      session.card = card
      document.body.classList.add('notes-pin-dragging')
    }

    const moveCard = (): void => {
      if (session.card === null) return
      session.card.style.transform = `translate3d(${session.lastX + 14}px, ${session.lastY + 8}px, 0)`
    }

    const onMove = (ev: PointerEvent): void => {
      if (pinSessionRef.current !== session) return
      // 没有按键的移动是别处的悬停(比如鼠标在窗口上随手移动),不属于这次拖拽:
      // 跟着它走卡片会突然跳到窗口另一边。真按下时 buttons 一定非 0。
      if (ev.buttons === 0) return
      session.lastX = ev.clientX
      session.lastY = ev.clientY
      if (!session.active) {
        const dx = ev.clientX - session.startX
        const dy = ev.clientY - session.startY
        if (Math.hypot(dx, dy) < PIN_DRAG_THRESHOLD) return
        activate()
      }
      moveCard()
      retargetPinnedDrag(session, ev.clientX, ev.clientY)
      updatePinScrollDir(session, ev.clientX, ev.clientY)
    }
    const onUp = (ev: PointerEvent): void => {
      if (pinSessionRef.current !== session || ev.pointerId !== session.pointerId) return
      session.lastX = ev.clientX
      session.lastY = ev.clientY
      endPinPointerDrag(session, true)
    }
    const onCancel = (ev: PointerEvent): void => {
      if (pinSessionRef.current !== session || ev.pointerId !== session.pointerId) return
      endPinPointerDrag(session, false)
    }
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key !== 'Escape' || pinSessionRef.current !== session) return
      ev.preventDefault()
      ev.stopPropagation()
      endPinPointerDrag(session, false)
    }
    const onBlur = (): void => {
      if (pinSessionRef.current === session) endPinPointerDrag(session, false)
    }
    session.detach = (): void => {
      window.removeEventListener('pointermove', onMove, true)
      window.removeEventListener('pointerup', onUp, true)
      window.removeEventListener('pointercancel', onCancel, true)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('blur', onBlur)
    }
    window.addEventListener('pointermove', onMove, true)
    window.addEventListener('pointerup', onUp, true)
    window.addEventListener('pointercancel', onCancel, true)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('blur', onBlur)
  }

  const treeHide = {
    folder: (path: string): boolean => isStickyFolder(path) || isDailyFolder(path),
    note: (id: string): boolean => isDailyNote(id, dailyDir)
  }

  /** 某一层此刻显示出来的 token。没保存过顺序时就是默认顺序。 */
  const levelTokensOf = (
    root: NoteFolderNode,
    order: Record<string, string[]>,
    parent: string
  ): string[] => {
    const node = findFolder(root, parent)
    if (node === null) return []
    return orderTreeLevel(node, order[parent], treeHide).map((entry) => entry.token)
  }

  const isTreeRow = (row: HTMLElement): boolean => {
    if (row.classList.contains('notes-folder-row')) return true
    return row.classList.contains('notes-row') && row.dataset.railCopy === 'tree'
  }

  const treeRowToken = (row: HTMLElement): string | null => {
    if (row.dataset.folderPath !== undefined) return treeToken('folder', row.dataset.folderPath)
    if (row.dataset.noteId !== undefined) return treeToken('note', row.dataset.noteId)
    if (row.dataset.filePath !== undefined) return treeToken('file', row.dataset.filePath)
    return null
  }

  const treeRowParent = (row: HTMLElement): string => {
    if (row.dataset.folderPath !== undefined) return parentOf(row.dataset.folderPath)
    return row.dataset.dropFolder ?? ''
  }

  const treeRowId = (row: HTMLElement): string =>
    row.dataset.folderPath ?? row.dataset.noteId ?? row.dataset.filePath ?? ''

  /** 被拖的是目录时,它自己和子孙都不能当落点。 */
  const insideDraggedFolder = (session: TreeDragSession, row: HTMLElement): boolean => {
    if (session.kind !== 'folder') return false
    const id = treeRowId(row)
    return id === session.id || id.startsWith(`${session.id}/`)
  }

  const nextSiblingToken = (row: HTMLElement, parent: string, dragToken: string): string | null => {
    let next = row.nextElementSibling
    while (next instanceof HTMLElement) {
      if (isTreeRow(next) && treeRowParent(next) === parent) {
        const token = treeRowToken(next)
        if (token !== null && token !== dragToken) return token
      }
      next = next.nextElementSibling
    }
    return null
  }

  const lastSiblingToken = (list: HTMLElement, parent: string, dragToken: string): string | null => {
    const rows = [...list.querySelectorAll<HTMLElement>('.notes-folder-row, .notes-row[data-rail-copy="tree"]')]
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      const row = rows[i]
      if (treeRowParent(row) !== parent) continue
      const token = treeRowToken(row)
      if (token !== null && token !== dragToken) return token
    }
    return null
  }

  const clearTreeExpand = (session: TreeDragSession): void => {
    if (session.expandTimer !== null) {
      clearTimeout(session.expandTimer)
      session.expandTimer = null
    }
    session.expandPath = null
  }

  const scheduleTreeExpand = (session: TreeDragSession, path: string): void => {
    if (session.expandPath === path) return
    clearTreeExpand(session)
    if (useNotesStore.getState().expanded.has(path)) return
    session.expandPath = path
    session.expandTimer = setTimeout(() => {
      session.expandTimer = null
      if (treeSessionRef.current !== session || session.into !== path) return
      useNotesStore.getState().setExpanded(path, true)
    }, TREE_EXPAND_MS)
  }

  const paintTreeDrop = (parent: string, before: string | null, dragToken: string): void => {
    const list = listRef.current
    if (list === null) {
      setTreeDrop(null)
      return
    }
    if (before !== null) {
      setTreeDrop((cur) =>
        cur !== null && cur.token === before && cur.edge === 'before' ? cur : { token: before, edge: 'before' }
      )
      return
    }
    const last = lastSiblingToken(list, parent, dragToken)
    if (last === null) {
      setTreeDrop(null)
      return
    }
    setTreeDrop((cur) =>
      cur !== null && cur.token === last && cur.edge === 'after' ? cur : { token: last, edge: 'after' }
    )
  }

  /** 目录树拖动的落点。目录行中间是移入,行的上下边缘和笔记/文件行是排序。 */
  const retargetTreeDrag = (session: TreeDragSession, x: number, y: number): void => {
    const clear = (): void => {
      session.zone = null
      session.parent = null
      session.before = null
      session.into = null
      clearTreeExpand(session)
      setTreeDrop((cur) => (cur === null ? cur : null))
      setDropTarget((cur) => (cur === null ? cur : null))
    }
    const hit = document.elementFromPoint(x, y)
    if (hit === null) {
      clear()
      return
    }
    const dragToken = treeToken(session.kind, session.id)
    if (hit.closest('.notes-pinned') !== null) {
      clear()
      return
    }
    if (hit.closest('.notes-rootdrop') !== null && canDropInto('')) {
      session.zone = 'root'
      session.parent = null
      session.before = null
      session.into = null
      clearTreeExpand(session)
      setTreeDrop((cur) => (cur === null ? cur : null))
      setDropTarget((cur) => (cur === '' ? cur : ''))
      return
    }
    const row = hit.closest<HTMLElement>('.notes-folder-row, .notes-row')
    if (row !== null && isTreeRow(row)) {
      if (insideDraggedFolder(session, row) || treeRowToken(row) === dragToken) {
        clear()
        return
      }
      const box = row.getBoundingClientRect()
      const ratio = box.height <= 0 ? 0.5 : (y - box.top) / box.height
      const folderPath = row.dataset.folderPath
      if (
        folderPath !== undefined &&
        ratio >= TREE_INTO_TOP &&
        ratio <= TREE_INTO_BOTTOM &&
        canDropInto(folderPath)
      ) {
        session.zone = 'into'
        session.into = folderPath
        session.parent = null
        session.before = null
        setTreeDrop((cur) => (cur === null ? cur : null))
        setDropTarget((cur) => (cur === folderPath ? cur : folderPath))
        scheduleTreeExpand(session, folderPath)
        return
      }
      const parent = treeRowParent(row)
      const token = treeRowToken(row)
      if (token === null) {
        clear()
        return
      }
      // 目录行的中间若不能移入(已经在这个目录里,或拖的是它自己),不当成排序落点
      if (
        folderPath !== undefined &&
        ratio >= TREE_INTO_TOP &&
        ratio <= TREE_INTO_BOTTOM
      ) {
        clear()
        return
      }
      const before = ratio < 0.5 ? token : nextSiblingToken(row, parent, dragToken)
      session.zone = 'sort'
      session.parent = parent
      session.before = before
      session.into = null
      clearTreeExpand(session)
      setDropTarget((cur) => (cur === null ? cur : null))
      paintTreeDrop(parent, before, dragToken)
      return
    }
    // 列表空白处仍是移回根层。投放条只在「还不在根层」时出现,空白处同一条规则。
    const list = listRef.current
    if (list !== null && list.contains(hit) && canDropInto('')) {
      session.zone = 'root'
      session.parent = null
      session.before = null
      session.into = null
      clearTreeExpand(session)
      setTreeDrop((cur) => (cur === null ? cur : null))
      setDropTarget((cur) => (cur === '' ? cur : ''))
      return
    }
    clear()
  }

  const scrollTreeDrag = (session: TreeDragSession): void => {
    if (session.scrollRaf !== null) return
    session.scrollRaf = requestAnimationFrame(() => {
      session.scrollRaf = null
      const list = listRef.current
      if (list === null || treeSessionRef.current !== session || !session.active) return
      if (session.scrollDir === 0) return
      const before = list.scrollTop
      list.scrollTop = before + session.scrollDir * PIN_SCROLL_STEP
      if (list.scrollTop === before) {
        session.scrollDir = 0
        return
      }
      retargetTreeDrag(session, session.lastX, session.lastY)
      scrollTreeDrag(session)
    })
  }

  const updateTreeScrollDir = (session: TreeDragSession, x: number, y: number): void => {
    const list = listRef.current
    if (list === null) return
    const box = list.getBoundingClientRect()
    if (x < box.left || x > box.right) {
      session.scrollDir = 0
      return
    }
    if (y < box.top + PIN_SCROLL_EDGE) session.scrollDir = -1
    else if (y > box.bottom - PIN_SCROLL_EDGE) session.scrollDir = 1
    else session.scrollDir = 0
    if (session.scrollDir !== 0) scrollTreeDrag(session)
  }

  /**
   * 把一条放到某一层的指定位置。同层只改顺序;跨层先移动,再按新路径写入目标层顺序。
   * 目标层若还没有自定义顺序,先把当前显示顺序整层记下来,再插入。
   */
  const placeTreeItem = async (
    id: string,
    kind: DragKind,
    parent: string,
    before: string | null
  ): Promise<void> => {
    const from = parentOf(id)
    const token = treeToken(kind, id)
    if (from === parent) {
      const level = levelTokensOf(tree, treeOrder, parent)
      const next = insertTreeToken(level, token, before)
      if (next.length === level.length && next.every((item, i) => item === level[i])) return
      await saveTreeOrder({ ...treeOrder, [parent]: next })
      return
    }
    await moveNote(id, parent, kind)
    const land = useNotesStore.getState().moveLand
    if (land === null || land.fromId !== id) return
    const state = useNotesStore.getState()
    const rebuilt = buildNoteTree(sortNotes(state.notes, 'created'), state.folders, state.files)
    const newToken = treeToken(kind, land.toId)
    const shown = levelTokensOf(rebuilt, state.treeOrder, parent).filter((item) => item !== newToken)
    const next = insertTreeToken(shown, newToken, before === token ? null : before)
    await state.saveTreeOrder({ ...state.treeOrder, [parent]: next })
  }
  const placeTreeItemRef = useRef(placeTreeItem)
  placeTreeItemRef.current = placeTreeItem

  const endTreePointerDrag = (session: TreeDragSession, commit: boolean): void => {
    if (treeSessionRef.current !== session) return
    treeSessionRef.current = null
    session.detach()
    clearTreeExpand(session)
    if (session.scrollRaf !== null) {
      cancelAnimationFrame(session.scrollRaf)
      session.scrollRaf = null
    }
    try {
      session.source.releasePointerCapture(session.pointerId)
    } catch {
      /* 已经释放过了 */
    }
    session.card?.remove()
    session.card = null
    document.body.classList.remove('notes-tree-dragging')
    if (!session.active) return
    const railBox = railRef.current?.getBoundingClientRect()
    const insideRail =
      railBox !== undefined &&
      session.lastX >= railBox.left &&
      session.lastX <= railBox.right &&
      session.lastY >= railBox.top &&
      session.lastY <= railBox.bottom
    if (insideRail) suppressClickUntilRef.current = performance.now() + 120
    if (commit) retargetTreeDrag(session, session.lastX, session.lastY)
    const zone = commit ? session.zone : null
    const parent = session.parent
    const before = session.before
    const into = session.into
    setTreeDrop(null)
    endDrag()
    if (zone === 'into' && into !== null) {
      commitDropRef.current(session.id, session.kind, 'tree', into)
      return
    }
    if (zone === 'root') {
      commitDropRef.current(session.id, session.kind, 'tree', '')
      return
    }
    if (zone === 'sort' && parent !== null) {
      void placeTreeItemRef.current(session.id, session.kind, parent, before)
    }
  }

  const beginTreePointerDrag = (
    e: React.PointerEvent<HTMLElement>,
    id: string,
    kind: DragKind
  ): void => {
    if (e.button !== 0 || !e.isPrimary || e.pointerType === 'touch') return
    if (moving || flat || foldRef.current !== null || edit !== null) return
    if (pinSessionRef.current !== null || treeSessionRef.current !== null) return
    const source = e.currentTarget
    const session: TreeDragSession = {
      pointerId: e.pointerId,
      id,
      kind,
      source,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      active: false,
      card: null,
      zone: null,
      parent: null,
      before: null,
      into: null,
      scrollDir: 0,
      scrollRaf: null,
      expandTimer: null,
      expandPath: null,
      detach: () => {}
    }
    treeSessionRef.current = session
    try {
      source.setPointerCapture(e.pointerId)
    } catch {
      /* 捕获失败不影响主流程 */
    }

    const activate = (): void => {
      session.active = true
      cancelFlight()
      draggingRef.current = { id: session.id, kind: session.kind, copy: 'tree' }
      setDraggingId(session.id)
      setDraggingCopy('tree')
      setPinDrop(null)
      setTreeDrop(null)
      setDropTarget(null)
      hideRailHover()
      window.getSelection()?.removeAllRanges()
      const card = buildDragCard(source, t(dragKindLabelKey(session.kind)))
      card.classList.add('notes-tree-drag-card')
      document.body.appendChild(card)
      session.card = card
      document.body.classList.add('notes-tree-dragging')
    }

    const moveCard = (): void => {
      if (session.card === null) return
      session.card.style.transform = `translate3d(${session.lastX + 14}px, ${session.lastY + 8}px, 0)`
    }

    const onMove = (ev: PointerEvent): void => {
      if (treeSessionRef.current !== session) return
      if (ev.buttons === 0) return
      session.lastX = ev.clientX
      session.lastY = ev.clientY
      if (!session.active) {
        const dx = ev.clientX - session.startX
        const dy = ev.clientY - session.startY
        if (Math.hypot(dx, dy) < PIN_DRAG_THRESHOLD) return
        activate()
      }
      moveCard()
      retargetTreeDrag(session, ev.clientX, ev.clientY)
      updateTreeScrollDir(session, ev.clientX, ev.clientY)
    }
    const onUp = (ev: PointerEvent): void => {
      if (treeSessionRef.current !== session || ev.pointerId !== session.pointerId) return
      session.lastX = ev.clientX
      session.lastY = ev.clientY
      endTreePointerDrag(session, true)
    }
    const onCancel = (ev: PointerEvent): void => {
      if (treeSessionRef.current !== session || ev.pointerId !== session.pointerId) return
      endTreePointerDrag(session, false)
    }
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key !== 'Escape' || treeSessionRef.current !== session) return
      ev.preventDefault()
      ev.stopPropagation()
      endTreePointerDrag(session, false)
    }
    const onBlur = (): void => {
      if (treeSessionRef.current === session) endTreePointerDrag(session, false)
    }
    session.detach = (): void => {
      window.removeEventListener('pointermove', onMove, true)
      window.removeEventListener('pointerup', onUp, true)
      window.removeEventListener('pointercancel', onCancel, true)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('blur', onBlur)
    }
    window.addEventListener('pointermove', onMove, true)
    window.addEventListener('pointerup', onUp, true)
    window.addEventListener('pointercancel', onCancel, true)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('blur', onBlur)
  }

  /** 指针下最近一行的落点目录;行上的 data-drop-folder 由目录/笔记/文件行统一提供 */
  const fileDropPath = (e: React.DragEvent): string => {
    const hit = (e.target as Element | null)?.closest?.('[data-drop-folder]')
    return hit?.getAttribute('data-drop-folder') ?? ''
  }

  const onRailDragOver = (e: React.DragEvent): void => {
    if (!hasFiles(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
    const target = fileDropPath(e)
    setFileDragTarget((cur) => (cur === target ? cur : target))
  }

  const onRailDragLeave = (e: React.DragEvent): void => {
    if (!hasFiles(e)) return
    const next = e.relatedTarget as Node | null
    if (next !== null && railRef.current?.contains(next) === true) return
    setFileDragTarget(null)
  }

  const onRailDrop = (e: React.DragEvent): void => {
    if (!hasFiles(e)) return
    e.preventDefault()
    const target = fileDropPath(e)
    setFileDragTarget(null)
    const paths: string[] = []
    for (const file of [...e.dataTransfer.files]) {
      try {
        const path = window.launcher.filePath(file)
        if (path !== '') paths.push(path)
      } catch {
        // 从浏览器/聊天窗口拖来的合成 File 没有本地路径
      }
    }
    void importPaths(target, paths)
  }

  // 拖出窗口 / 在别处松手时浏览器不一定给 rail 发 dragleave,窗口级兜底
  useEffect(() => {
    const reset = (): void => setFileDragTarget(null)
    window.addEventListener('dragend', reset)
    window.addEventListener('drop', reset)
    return () => {
      window.removeEventListener('dragend', reset)
      window.removeEventListener('drop', reset)
    }
  }, [])

  /**
   * 指针拖拽松手后,浏览器还会合成一次 click。它的 target 可能是另一条文件行
   * (打开别的文件)、目录按钮(切换折叠)甚至置顶表头,所以统一在捕获阶段按时间窗吃掉,
   * 而不是在某一行的 onClick 里判 —— 那样既挡不住别的行,漏掉一次还会吃掉下一次正常点击。
   */
  useEffect(() => {
    const swallow = (e: MouseEvent): void => {
      if (performance.now() >= suppressClickUntilRef.current) return
      e.preventDefault()
      e.stopPropagation()
    }
    window.addEventListener('click', swallow, true)
    return () => window.removeEventListener('click', swallow, true)
  }, [])

  const loading = !loaded && notes.length === 0
  /** 首次使用:一篇笔记、一个目录都没有 */
  const isEmpty = !loading && notes.length === 0 && folders.length === 0 && files.length === 0
  const startEdit = (next: NameEdit, initial = ''): void => {
    committingRef.current = false
    setEdit(next)
    setDraftName(initial)
  }
  const cancelEdit = (): void => {
    committingRef.current = false
    setEdit(null)
    setDraftName('')
  }
  /** 根层与目录行的「新增」都开同一个二级菜单;再点同一颗按钮收起 */
  const openNewMenu = (event: React.MouseEvent<HTMLButtonElement>, parent: string): void => {
    event.stopPropagation()
    const anchor = event.currentTarget
    setNewMenu((prev) => (prev !== null && prev.anchor === anchor ? null : { anchor, parent }))
  }
  const pickNew = (kind: NewItemKind): void => {
    const parent = newMenu?.parent ?? ''
    setNewMenu(null)
    if (parent !== '') {
      setSelectedFolder(parent)
      useNotesStore.getState().setExpanded(parent, true)
    }
    if (kind === 'quick-note') {
      // 不在目录树里输文件名:小窗自己收内容,落点由设置 quickNoteDir 决定
      void window.launcher.quickNote.open()
      return
    }
    if (kind === 'daily') {
      void openTodayDaily()
      return
    }
    if (kind === 'folder') {
      startEdit({ mode: 'create', kind: 'folder', parent, path: '' })
      return
    }
    // 笔记/白板/图表共用一条创建链:输入框里给完整文件名,后缀可继续改
    const name =
      kind === 'note' ? NEW_DOC_NAME : kind === 'canvas' ? NEW_CANVAS_NAME : NEW_DRAWIO_NAME
    startEdit({ mode: 'create', kind: 'note', parent, path: '' }, name)
  }
  /**
   * 今天的日记:已存在就打开(绝不覆盖);不存在才按设置里的模板创建。
   * 目录/模板的规则收在 lib/daily-note.ts,日历的「新建当天日记」也走同一条路径。
   */
  const openTodayDaily = async (): Promise<void> => {
    try {
      const { id, templateMissing } = await openOrCreateDaily(todayDate(new Date()))
      if (templateMissing) {
        showToast(t('notes.daily.templateMissing'), '#fbbf24', 'fa-triangle-exclamation')
      }
      openNoteDoc(id)
    } catch (err) {
      showToast(cleanIpcErrorMessage(err), '#f87171', 'fa-circle-exclamation')
    }
  }
  /**
   * 新建文档:输入框里是完整文件名。
   * 没有扩展名,或是 md / markdown,走笔记;其余整段交给 createFile。
   * 末尾的点先去掉,否则 `笔记.` 会被当成没有类型。
   */
  const createDoc = async (parent: string, rawName: string): Promise<void> => {
    const trimmed = rawName.trim().replace(/\.+$/, '')
    if (trimmed === '') return
    const { base, ext } = splitFileExt(trimmed)
    const kind = ext.toLowerCase()
    if (kind === '' || kind === 'md' || kind === 'markdown') {
      const title = (kind === '' ? trimmed : base).trim()
      if (title === '') return
      await create(title, parent)
      return
    }
    const path = await createFile(parent, trimmed)
    if (path !== null) openFileDoc(path)
  }
  /**
   * 文件改名:先把打开中的缓冲落到旧路径,再按整段新名字改名。
   * 仍是普通文件时,打开中的文档跟着换路径。
   * 改成 .md 则变成笔记。这篇正打开时先清掉 dirty 再打开笔记,
   * 否则 leave 会按旧路径把文件写回来。
   */
  const renameFileDoc = async (path: string, name: string): Promise<void> => {
    const fstate = useFilesStore.getState()
    const wasOpen = fstate.file?.path === path || fstate.openingPath === path
    if (fstate.file?.path === path) {
      await fstate.flush()
      const pending = useFilesStore.getState()
      // 还没落盘(冲突或保存失败)就改名,会把没写下去的正文丢下
      if (pending.file?.path === path && (pending.dirty || pending.conflict !== null)) return
    }
    const stat = await renameFile(path, name)
    if (stat === null) return
    if (stat.ext === 'md') {
      if (wasOpen) {
        useFilesStore.setState({ dirty: false })
        openNoteDoc(stat.path.slice(0, -3))
      }
      return
    }
    useFilesStore.getState().repath(path, stat)
  }
  const commitEdit = (): void => {
    if (edit === null || committingRef.current) return
    committingRef.current = true
    const name = draftName.trim()
    const cur = edit
    setEdit(null)
    setDraftName('')
    if (cur.mode === 'create') {
      if (cur.kind === 'folder') {
        if (name !== '') void createFolder(cur.parent, name)
      } else void createDoc(cur.parent, name)
    } else if (name !== '') {
      if (cur.kind === 'note') {
        const note = notes.find((n) => n.id === cur.path)
        const shown = note === undefined ? name : noteRowFileName(note.title)
        if (name !== shown) {
          const { base, ext } = splitFileExt(name)
          const kind = ext.toLowerCase()
          // 去掉后缀或仍是 .md:还是改标题。全选后打一个新标题(没有点)也走这里。
          if (kind === '' || kind === 'md') {
            const title = (kind === '' ? name : base).trim()
            if (title !== '' && title !== note?.title) void renameNote(cur.path, title)
          } else {
            const wasOpen = currentId === cur.path
            void (async () => {
              const stat = await convertNoteToFile(cur.path, name)
              if (stat !== null && wasOpen) openFileDoc(stat.path)
            })()
          }
        }
      }
      else if (cur.kind === 'folder') {
        if (name !== baseNameOf(cur.path)) void renameFolder(cur.path, name)
      } else if (name !== baseNameOf(cur.path)) {
        void renameFileDoc(cur.path, name)
      }
    }
  }

  /** 目录行内的名字输入(改名 / 新建目录共用)。文件改名传 stem,只预选主名。 */
  const nameInput = (placeholder: string, select?: 'end' | 'stem'): React.JSX.Element => (
    <NameField
      value={draftName}
      placeholder={placeholder}
      onChange={setDraftName}
      onCommit={commitEdit}
      onCancel={cancelEdit}
      select={select}
    />
  )

  /** 新建文档的输入框(完整文件名,含后缀) */
  const createDocFields = (): React.JSX.Element => (
    <CreateDocFields
      name={draftName}
      placeholder={t('notes.field.fileNamePlaceholder')}
      onName={setDraftName}
      onCommit={commitEdit}
      onCancel={cancelEdit}
    />
  )

  /** 笔记行:只有名字。可拖拽;悬停露出置顶与删除。lane 标记这是置顶栏副本还是目录树里的那一份 */
  // 便签目录不再一篇一行。点目录名进主区的瀑布流，这里不打开编辑器。
  const isStickyFolder = (path: string): boolean => path === stickyDir

  const noteRow = (
    n: NoteMeta,
    depth: number,
    lane: RailCopy,
    pinDrop?: 'before' | 'after',
    sortDrop?: 'before' | 'after'
  ): React.JSX.Element => {
    const renaming =
      edit !== null &&
      edit.mode === 'rename' &&
      edit.kind === 'note' &&
      edit.path === n.id &&
      (edit.copy === undefined || edit.copy === lane)
    const opening = n.id === openingId
    const fileName = noteRowFileName(n.title)
    // 只有便签目录里的笔记能钉回桌面。别的笔记没有这个入口,
    // 列表里的图钉只负责收到「置顶」分组,两件事不混在一颗按钮上。
    const onDesktop = isQuickNoteId(n.id, stickyDir)
    return (
    <div
      key={`${lane}:${n.id}`}
      className={
        'notes-row' +
        (n.id === currentId && activeFilePath === null ? ' active' : '') +
        (opening ? ' opening' : '') +
        (draggingId === n.id && (draggingCopy === null || draggingCopy === lane) ? ' dragging' : '')
      }
      style={{ paddingLeft: rowPad(depth) }}
      data-landing={landingOf(flight, n.id, 'note', lane) ? 'true' : undefined}
      data-note-id={n.id}
      data-rail-copy={lane}
      data-pin-drop={pinDrop}
      data-tree-drop={sortDrop}
      data-drop-folder={parentOf(n.id)}
      // 点击热区放在整行:标题按钮只占内容区 16px,行的上下留白、左侧缩进、
      // 右侧留白和悬停动作浮层的背景都在按钮之外 —— 只挂在按钮上会「点了没反应」。
      // 改名时点别处只该失焦/提交,不能把笔记切走。
      // 拖拽源是名字按钮本身。目录树和置顶区都走指针拖拽,不再用原生 HTML5 拖拽。
      onClick={() => {
        if (renaming) return
        setSelectionTarget({ key: `note:${n.id}`, copy: lane })
        openNoteDoc(n.id)
      }}
    >
      <IndentGuides depth={depth} />
      {renaming ? (
        <span className="notes-row-rename">{nameInput(t('notes.field.fileNamePlaceholder'), 'stem')}</span>
      ) : (
        <button
          type="button"
          className="notes-row-main"
          draggable={false}
          title={opening ? t('notes.opening') : `${n.id} · ${relTime(n.updated, t)}`}
          aria-busy={opening || undefined}
          onPointerDown={
            lane === 'pinned'
              ? (e) => beginPinPointerDrag(e, n.id, 'note')
              : (e) => beginTreePointerDrag(e, n.id, 'note')
          }
        >
          <RowIconSlot opening={opening} icon="fa-file-lines" kind="markdown" />
          {n.pinned && <i className="fa-solid fa-thumbtack notes-row-pin" />}
          <span className="notes-row-title">{fileName}</span>
          {n.frontmatterIssues.length > 0 && (
            <i className="fa-solid fa-triangle-exclamation notes-row-warn" title={t('notes.fm.issues')} />
          )}
        </button>
      )}
      {tagHits.get(n.id) !== undefined && (
        <span className="notes-row-tagmatch" title={t('notes.row.tagMatch')}>
          #{tagHits.get(n.id)}
        </span>
      )}
      <span className="notes-row-acts" style={renaming ? { display: 'none' } : undefined}>
        <button
          type="button"
          title={t('notes.row.rename')}
          onClick={(e) => {
            e.stopPropagation()
            startEdit({ mode: 'rename', kind: 'note', parent: '', path: n.id, copy: lane }, fileName)
          }}
        >
          <i className="fa-solid fa-pen" />
        </button>
        <button
          type="button"
          title={n.pinned ? t('notes.row.unpin') : t('notes.row.pin')}
          onClick={(e) => {
            e.stopPropagation()
            void setPinned(n.id, !n.pinned)
          }}
        >
          <i className="fa-solid fa-thumbtack" />
        </button>
        {onDesktop && (
          <button
            type="button"
            data-pin-desktop="true"
            title={t('notes.row.pinDesktop')}
            onClick={(e) => {
              e.stopPropagation()
              void window.launcher.quickNote.pin(n.id).then((result) => {
                if (!result.ok) {
                  showToast(
                    result.message === 'not-found'
                      ? t('notes.row.pinDesktopMissing')
                      : result.message,
                    '#f87171',
                    'fa-circle-exclamation'
                  )
                }
              })
            }}
          >
            <i className="fa-solid fa-note-sticky" />
          </button>
        )}
        <button
          type="button"
          className="danger"
          title={t('notes.row.delete')}
          onClick={(e) => {
            e.stopPropagation()
            void (async () => {
              const ok = await confirmDangerous.request(
                t('notes.delete.message').replace('{NAME}', n.title)
              )
              if (ok) await remove(n.id)
            })()
          }}
        >
          <i className="fa-solid fa-trash-can" />
        </button>
      </span>
    </div>
    )
  }

  /** 文件行:单击在应用内打开;系统默认应用只在右上角页面里保留(白板/图表除外) */
  const fileRow = (
    f: NoteFileMeta,
    depth: number,
    lane: RailCopy = 'tree',
    pinDrop?: 'before' | 'after',
    sortDrop?: 'before' | 'after'
  ): React.JSX.Element => {
    const active = f.path === activeFilePath
    const opening = f.path === openingFilePath
    const kind = fileKind(f.ext, f.name)
    const pinned = pinnedFiles.includes(f.path)
    const renaming =
      edit !== null &&
      edit.mode === 'rename' &&
      edit.kind === 'file' &&
      edit.path === f.path &&
      (edit.copy === undefined || edit.copy === lane)
    return (
      <div
        key={`${lane}:file:${f.path}`}
        className={
          'notes-row notes-file-row' +
          (active ? ' active' : '') +
          (opening ? ' opening' : '') +
          (draggingId === f.path && (draggingCopy === null || draggingCopy === lane) ? ' dragging' : '')
        }
        style={{ paddingLeft: rowPad(depth) }}
        data-landing={landingOf(flight, f.path, 'file') ? 'true' : undefined}
        data-file-path={f.path}
        data-file-kind={kind}
        data-rail-copy={lane}
        data-pin-drop={pinDrop}
        data-tree-drop={sortDrop}
        data-drop-folder={parentOf(f.path)}
        title={f.path}
        // 整行热区(与笔记行一致):行的留白、缩进与悬停浮层都算点击范围
        // 改名时点别处只该提交,不能把文件切走
        onClick={() => {
          if (renaming) return
          openFileDoc(f.path)
        }}
      >
        <IndentGuides depth={depth} />
        {renaming ? (
          <span className="notes-file-rename">
            {nameInput(t('notes.field.fileNamePlaceholder'), 'stem')}
          </span>
        ) : (
          <div
            className="notes-row-main notes-file-main"
            role="button"
            tabIndex={0}
            draggable={false}
            title={t('notes.file.open')}
            aria-busy={opening || undefined}
            onPointerDown={
              lane === 'pinned'
                ? (e) => beginPinPointerDrag(e, f.path, 'file')
                : (e) => beginTreePointerDrag(e, f.path, 'file')
            }
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                openFileDoc(f.path)
              }
            }}
          >
            <RowIconSlot opening={opening} icon={noteFileIcon(f.ext, f.name)} kind={kind} />
            {pinned && <i className="fa-solid fa-thumbtack notes-row-pin" />}
            <span className="notes-row-title">{f.name}</span>
          </div>
        )}
        <span
          className="notes-row-acts"
          onClick={(e) => e.stopPropagation()}
          style={renaming ? { display: 'none' } : undefined}
        >
          <button
            type="button"
            data-file-action="rename"
            title={t('notes.file.rename')}
            onClick={(e) => {
              e.stopPropagation()
              startEdit({ mode: 'rename', kind: 'file', parent: '', path: f.path, copy: lane }, f.name)
            }}
          >
            <i className="fa-solid fa-pen" />
          </button>
          <button
            type="button"
            data-file-action="pin"
            title={pinned ? t('notes.row.unpin') : t('notes.row.pin')}
            onClick={(e) => {
              e.stopPropagation()
              setFilePinned(f.path, !pinned)
            }}
          >
            <i className="fa-solid fa-thumbtack" />
          </button>
          <button
            type="button"
            data-file-action="delete"
            className="danger"
            title={t('notes.file.delete')}
            onClick={(e) => {
              e.stopPropagation()
              void (async () => {
                const ok = await confirmDangerous.request(
                  t('notes.file.deleteMessage').replace('{NAME}', f.name)
                )
                if (!ok) return
                if (active) await leaveFile()
                await removeFile(f.path)
              })()
            }}
          >
            <i className="fa-solid fa-trash-can" />
          </button>
        </span>
      </div>
    )
  }

  /**
   * 递归铺目录。**刻意用命令式的 if + push,不写 `{isOpen && out.push(...)}`** ——
   * `Array.push` 返回的是新长度,那个表达式会算出一个数字并被 React 当文本渲染出来。
   */
  const sortDropOf = (token: string): 'before' | 'after' | undefined => {
    if (treeDrop === null || treeDrop.token !== token) return undefined
    return treeDrop.edge
  }

  const folderBranch = (node: NoteFolderNode, depth: number): React.JSX.Element[] => {
    const out: React.JSX.Element[] = []
    const entries = orderTreeLevel(node, treeOrder[node.path], treeHide)
    for (const entry of entries) {
      if (entry.kind === 'note') {
        out.push(noteRow(entry.note, depth, 'tree', undefined, sortDropOf(entry.token)))
        continue
      }
      if (entry.kind === 'file') {
        out.push(fileRow(entry.file, depth, 'tree', undefined, sortDropOf(entry.token)))
        continue
      }
      const f = entry.folder
      const folding = foldingId === f.path
      const isOpen = expanded.has(f.path) || folding
      const selected = selectedFolder === f.path
      const renaming = edit !== null && edit.mode === 'rename' && edit.path === f.path
      out.push(
        <div
          key={`f:${f.path}`}
          className={
            'notes-folder-row' +
            (selected ? ' selected' : '') +
            (dropTarget === f.path ? ' drop-target' : '') +
            (fileDragTarget === f.path ? ' file-drop-target' : '') +
            (draggingId === f.path ? ' dragging' : '')
          }
          style={{ paddingLeft: rowPad(depth) }}
          data-landing={landingOf(flight, f.path, 'folder') ? 'true' : undefined}
          data-folder-path={f.path}
          data-drop-folder={f.path}
          data-tree-drop={sortDropOf(entry.token)}
        >
          <IndentGuides depth={depth} />
          {renaming ? (
            <span className="notes-folder-rename">{nameInput(t('notes.folder.namePlaceholder'))}</span>
          ) : (
            <button
              type="button"
              className="notes-folder-name"
              draggable={false}
              aria-expanded={isOpen}
              onClick={() => {
                setSelectedFolder(f.path)
                toggleFolder(f.path)
              }}
              title={f.path}
              onPointerDown={(e) => beginTreePointerDrag(e, f.path, 'folder')}
            >
              <i
                className={isOpen && !folding ? 'fa-regular fa-folder-open' : 'fa-regular fa-folder'}
              />
              <span>{f.name}</span>
            </button>
          )}
          <span className="notes-folder-acts" style={renaming ? { display: 'none' } : undefined}>
            <button
              type="button"
              data-folder-act="new"
              title={t('notes.folder.newMenu')}
              aria-haspopup="menu"
              onClick={(event) => openNewMenu(event, f.path)}
            >
              <i className="fa-solid fa-plus" />
            </button>
            <button
              type="button"
              data-folder-act="rename"
              title={t('notes.folder.rename')}
              onClick={() => startEdit({ mode: 'rename', kind: 'folder', parent: '', path: f.path }, f.name)}
            >
              <i className="fa-solid fa-pen" />
            </button>
            <button
              type="button"
              className="danger"
              data-folder-act="delete"
              title={t('notes.folder.delete')}
              onClick={() => {
                void (async () => {
                  const ok = await confirmDangerous.request(
                    t('notes.folder.deleteMessage').replace('{NAME}', f.name)
                  )
                  if (ok) await removeFolder(f.path)
                })()
              }}
            >
              <i className="fa-solid fa-trash-can" />
            </button>
          </span>
        </div>
      )
      if (edit !== null && edit.mode === 'create' && edit.parent === f.path) {
        const creatingDoc = edit.kind === 'note'
        out.push(
          <div
            key={`ec:${f.path}`}
            className="notes-folder-edit"
            style={{ paddingLeft: rowPad(depth + 1) }}
          >
            {creatingDoc ? createDocFields() : nameInput(t('notes.folder.namePlaceholder'))}
          </div>
        )
      }
      if (folding) {
        out.push(
          <div
            key={`fold:${f.path}`}
            className="notes-rail-collapse"
            data-collapsing="true"
            style={{ height: foldRef.current?.fromId === f.path ? foldRef.current.height : 0 }}
          >
            {folderBranch(f, depth + 1)}
          </div>
        )
      } else if (isOpen) {
        out.push(...folderBranch(f, depth + 1))
      }
    }
    return out
  }

  const pinnedRef = useRef<HTMLDivElement | null>(null)

  return (
    <div
      ref={railRef}
      className={'notes-rail' + (narrow ? ' rail-narrow' : '')}
      style={{ width }}
      onDragOver={onRailDragOver}
      onDragLeave={onRailDragLeave}
      onDrop={onRailDrop}
    >
      {/* 一篇都没有时连搜索框一起收起来:没有东西可搜,摆在那儿只是噪音。
          (首启引导自己带顶部留白,所以这里不需要留占位。) */}
      {!isEmpty && (
        <div className="notes-rail-top">
          {/* search-wrap:全应用共用的搜索框原语(浅底/边框/聚焦环),rail 内只覆盖宽度 */}
          <div className="search-wrap notes-rail-search">
            <i className="fa-solid fa-magnifying-glass" />
            <input
              value={query}
              placeholder={t('notes.rail.search')}
              onChange={(e) => void setQuery(e.target.value)}
            />
            {searching && (
              <button type="button" className="notes-rail-clear" onClick={() => void setQuery('')}>
                <i className="fa-solid fa-xmark" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* 标签面板:默认收起,只占一行;展开后是限高滚动的 pill 墙 */}
      {!isEmpty && tagCounts.length > 0 && (
        <div className="notes-tag-panel">
          <button
            type="button"
            className="notes-tag-panel-hd"
            onClick={() => setTagsOpen((v) => !v)}
            title={tagsOpen ? t('notes.folder.collapse') : t('notes.folder.expand')}
          >
            <i className={tagsOpen ? 'fa-solid fa-caret-down' : 'fa-solid fa-caret-right'} />
            <i className="fa-solid fa-hashtag" />
            <span>{t('notes.tags.panelTitle')}</span>
            <span className="notes-tag-count">{tagCounts.length}</span>
          </button>
          {tagsOpen && (
            <div className="notes-tag-list">
              {tagCounts.map((tc) => (
                <button
                  key={tc.key}
                  type="button"
                  className={'notes-tag-pill' + (tagFilter === tc.key ? ' active' : '')}
                  onClick={() => setTagFilter(tagFilter === tc.key ? null : tc.key)}
                >
                  #{tc.tag}
                  <span className="notes-tag-count">{tc.count}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 当前筛选:与关联筛选一样用可清除的 chip 表达 */}
      {tagFilter !== null && (
        <div className="notes-rail-active">
          <span className="notes-rail-chip">
            <i className="fa-solid fa-hashtag" />
            {tagFilter}
            <button type="button" onClick={() => setTagFilter(null)} title={t('notes.tags.clear')}>
              <i className="fa-solid fa-xmark" />
            </button>
          </span>
        </div>
      )}

      {/* 只给关联留一行 —— 标签的选中态由它自己的高亮表达,不需要再复述一遍 */}
      {refFilter !== null && (
        <div className="notes-rail-active">
          <span className="notes-rail-chip">
            <i className="fa-solid fa-link" />
            {refTypeLabel(refFilter.type, t)} · {refFilter.label}
            <button type="button" onClick={() => filterByRef(null)}>
              <i className="fa-solid fa-xmark" />
            </button>
          </span>
        </div>
      )}

      <div className="notes-rail-listwrap" data-scrolled={listScrolled ? 'true' : undefined}>
      {/* 移动还没结束。同盘 rename 很快,超过约 200ms 才挂上,避免一闪。
          不做确定百分比:rename 没有字节进度可报,用户看到的等待是这次 IPC 加上随后的整棵重扫。 */}
      {showMoving && (
        <div className="notes-move-progress" role="status">
          <span>{t('notes.move.moving')}</span>
          <div className="notes-move-progress-track" aria-hidden="true">
            <div className="notes-move-progress-bar" />
          </div>
        </div>
      )}
      {/* OS 文件拖入的落点提示:骑在列表顶部,不参与命中检测 */}
      {fileDragTarget !== null && (
        <div className="notes-import-hint" aria-hidden="true">
          <i className="fa-solid fa-file-import" />
          <span>
            {fileDragTarget === ''
              ? t('notes.import.hintRoot')
              : t('notes.import.hint').replace('{NAME}', baseNameOf(fileDragTarget))}
          </span>
        </div>
      )}
      {/* 列表本身**不再是投放区**:以前整片空白都能接住拖拽,从目录里随手一拖就掉到最外层,
          太容易误触。根层投放改成下面那条只在拖拽时出现的明确投放条。 */}
      <div
        ref={listRef}
        className="notes-rail-list"
        data-dragging={draggingId !== null ? 'true' : undefined}
        onScroll={onListScroll}
        onPointerMove={onListPointerMove}
        onPointerLeave={onListPointerLeave}
      >
        <div ref={hoverPillRef} className="notes-rail-hover" aria-hidden="true" />
        <div ref={selectionPillRef} className="notes-rail-selection" aria-hidden="true" />
        <div ref={dropPillRef} className="notes-rail-drop" aria-hidden="true" />
        <div
          ref={dropLabelRef}
          className="notes-rail-drop-label"
          aria-hidden="true"
          data-drop-path={dropTarget === null ? undefined : dropTarget}
        >
          {dropTarget === null ? null : (
            <span>
              {dropTarget === ''
                ? t('notes.move.toRoot')
                : t('notes.move.into').replace('{NAME}', baseNameOf(dropTarget))}
            </span>
          )}
        </div>
        {flight !== null && (
          <div
            className="notes-rail-flight"
            data-to-path={flight.toId}
            aria-hidden="true"
          >
            <i className={flight.iconClass} data-kind={flight.iconKind ?? undefined} />
            <span>{flight.name}</span>
          </div>
        )}
        {error !== null && (
          <div className="notes-rail-error">
            <i className="fa-solid fa-triangle-exclamation" />
            <span>{error}</span>
          </div>
        )}
        {loading && <Skeleton rows={5} />}
        {/* 首次使用(既没有目录也没有笔记)时给一块更完整的引导:
            这里能做什么、怎么开始、以及「把已有目录放进来也能用」这条最容易被忽略的能力 */}
        {isEmpty && !searching && (
          <div className="notes-firstrun">
            <div className="notes-firstrun-icon">
              <i className="fa-regular fa-note-sticky" />
            </div>
            <div className="notes-firstrun-title">{t('notes.empty.title')}</div>
            <p className="notes-firstrun-hint">{t('notes.empty.hint')}</p>
            <p className="notes-firstrun-sub">{t('notes.empty.sub')}</p>
          </div>
        )}
        {!loading && flat && visible.length === 0 && (
          <EmptyState
            icon="fa-solid fa-magnifying-glass"
            text={tagFilter !== null ? t('notes.tagFilterEmpty') : t('notes.searchEmpty')}
          />
        )}

        {/* 置顶区:始终在列表最顶 —— 这是「置顶」二字唯一的兑现方式。
            笔记与各类文件共用一条混排顺序,可以任意交错、跨目录拖动。 */}
        {pinnedEntries.length > 0 && (
          <div className="notes-pinned" ref={pinnedRef}>
            <button
              type="button"
              className="notes-group-hd notes-pinned-hd"
              onClick={() => setPinnedCollapsed(!pinnedCollapsed)}
              title={pinnedCollapsed ? t('notes.folder.expand') : t('notes.folder.collapse')}
            >
              <i className={pinnedCollapsed ? 'fa-solid fa-caret-right' : 'fa-solid fa-caret-down'} />
              <i className="fa-solid fa-thumbtack" />
              <span>{t('notes.pinned.section')}</span>
              <span className="notes-group-count">{pinnedEntries.length}</span>
            </button>
            {!pinnedCollapsed && (
              // 类名沿用 `.notes-pinned-files`(样式与既有用例都按它定位);里面现在装的是
              // 笔记行和各类文件行混排的一整条列表。
              <div className="notes-pinned-files">
                {pinnedEntries.map((entry, i) => {
                  const token =
                    entry.kind === 'note'
                      ? pinnedToken('note', entry.note.id)
                      : pinnedToken('file', entry.file.path)
                  const last = i === pinnedEntries.length - 1
                  const drop =
                    pinDrop === null
                      ? undefined
                      : pinDrop.anchor === token
                        ? 'before'
                        : pinDrop.anchor === null && last
                          ? 'after'
                          : undefined
                  return entry.kind === 'note'
                    ? noteRow(entry.note, 0, 'pinned', drop)
                    : fileRow(entry.file, 0, 'pinned', drop)
                })}
              </div>
            )}
          </div>
        )}

        {flat ? unpinned.map((n) => noteRow(n, 0, 'tree')) : folderBranch(tree, 0)}

        {/* 新建目录只在这里出现:它是**根层**才需要的东西 ——
            子目录从目录行 hover 出来的按钮建,不需要再占一个常驻入口。 */}
        {/* 根层投放条:只在拖拽时出现,并明确写着「移到最外层」 */}
        {draggingId !== null && canDropInto('') && (
          <div className={'notes-rootdrop' + (dropTarget === '' ? ' active' : '')}>
            <i className="fa-solid fa-arrow-turn-up" />
            <span>{t('notes.move.toRoot')}</span>
          </div>
        )}

        {edit !== null && edit.mode === 'create' && edit.parent === '' ? (
          <div className="notes-folder-edit" style={{ paddingLeft: rowPad(0) }}>
            {edit.kind === 'note'
              ? createDocFields()
              : nameInput(t('notes.folder.namePlaceholder'))}
          </div>
        ) : (
          <div className={'notes-new-row' + (isEmpty ? ' prominent' : '')}>
            {/* 根层唯一的入口:类型收进二级菜单,不再按文件类型并排加按钮。
                它明确建在根层 —— 目录内的「新增」在目录行 hover 里。 */}
            <button
              type="button"
              className="notes-new-btn"
              data-new-menu="root"
              title={t('notes.new.title')}
              aria-label={t('notes.new.title')}
              aria-haspopup="menu"
              aria-expanded={newMenu !== null && newMenu.parent === ''}
              onClick={(event) => openNewMenu(event, '')}
            >
              <i className="fa-solid fa-plus" />
              <span>{t('notes.new.label')}</span>
              <i className="fa-solid fa-chevron-down notes-new-caret" aria-hidden="true" />
            </button>
          </div>
        )}

        {truncated > 0 && (
          <div className="notes-rail-truncated">{t('notes.truncated').replace('{N}', String(truncated))}</div>
        )}
        {truncatedFiles > 0 && (
          <div className="notes-rail-truncated">
            {t('notes.truncatedFiles').replace('{N}', String(truncatedFiles))}
          </div>
        )}
      </div>
      <div
        className="notes-rail-scrollbar"
        ref={thumbRef}
        data-scrolling={scrolling ? 'true' : undefined}
        aria-hidden="true"
      />
      </div>

      <div className="notes-rail-ft">
        {/* 今日仪表盘不再常驻底栏(太挤),入口收进 ⌘K 命令面板 */}
        {/* 日历是聚合视图,不是某一篇笔记 —— 和便签一样常驻,不依赖「新增」菜单 */}
        <button
          type="button"
          className="notes-rail-capture notes-rail-calendar"
          data-rail-calendar="true"
          data-active={calendarOpen ? 'true' : undefined}
          title={t('notes.calendar.rail')}
          aria-label={t('notes.calendar.rail')}
          aria-pressed={calendarOpen}
          onClick={() => openCalendarView()}
        >
          <i className="fa-regular fa-calendar" />
          <span>{t('notes.calendar.rail')}</span>
        </button>
        {/* 聚合视图(表格 / 看板):同样是常驻入口,不占「新增」菜单 */}
        <button
          type="button"
          className="notes-rail-capture"
          data-rail-views="true"
          data-active={viewsOpen ? 'true' : undefined}
          title={t('notes.views.rail')}
          aria-label={t('notes.views.rail')}
          aria-pressed={viewsOpen}
          onClick={() => openViewsView()}
        >
          <i className="fa-solid fa-table-columns" />
          <span>{t('notes.views.rail')}</span>
        </button>
        {/* 便签墙入口。快速新建小窗还在「新增」菜单、菜单栏与快捷键里,底栏不再重复 */}
        <button
          type="button"
          className="notes-rail-capture notes-rail-sticky"
          data-rail-sticky="true"
          data-active={stickySelected ? 'true' : undefined}
          title={stickyDir === '' ? t('notes.rail.quickNote') : stickyDir}
          aria-label={t('notes.rail.quickNote')}
          aria-pressed={stickySelected}
          onClick={() => openStickyWallView()}
        >
          <StickyEntryIcon selected={stickySelected} />
          <span>{t('notes.rail.quickNote')}</span>
        </button>
        <button
          type="button"
          className="notes-rail-dir"
          title={`${t('notes.rail.openDir')} · ${dir}`}
          aria-label={t('notes.rail.openDir')}
          onClick={() => void window.launcher.notes.reveal()}
        >
          <i className="fa-regular fa-folder-open" aria-hidden="true" />
        </button>
      </div>

      {/* 拖拽条:骑在 rail 的右边界上,不占布局宽度。拖到 <50px 会直接折叠。 */}
      <div
        className="rail-resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label={t('common.railResize')}
        title={t('common.railResize')}
        tabIndex={0}
        onPointerDown={startResize}
        onDoubleClick={resetWidth}
        onKeyDown={onResizeKeyDown}
      />

      {newMenu !== null && (
        <NotesNewMenu
          anchor={newMenu.anchor}
          onPick={pickNew}
          onClose={() => setNewMenu(null)}
        />
      )}
    </div>
  )
}

/** 服务侧反查用:统计某关联下有几篇笔记 */
export function countNotesForRef(refs: NoteMeta[], ref: NoteRef): number {
  return refs.filter((n) => n.refs.some((r) => r.type === ref.type && r.key === ref.key)).length
}

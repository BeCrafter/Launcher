// 笔记 store:列表 + 编辑缓冲 + 自动保存 + 冲突处理。
//
// 与其它三域最大的不同:笔记文件是**用户会在 Obsidian / iCloud / git 里同时改**的。
// 所以这里的核心不是 CRUD,而是「缓冲绝不静默丢失」:
//   · 保存失败 → toast + 保持 dirty,不丢缓冲;
//   · 磁盘被外部改过 → 出横幅让用户选,默认两边都不丢;
//   · 冲突未决时**暂停自动保存**,只由用户的显式选择恢复。

import { create } from 'zustand'
import {
  baseNameOf,
  joinNoteId,
  MAX_NOTE_PROPERTIES,
  type Note,
  type NoteFileMeta,
  type NoteFileStat,
  type NoteMeta,
  type NoteMetaPatch,
  type NoteRef
} from '@shared/notes'
import { slugifyNoteTitle } from '@shared/note-slug'
import { repairSourceSentinels } from '@shared/source-sentinel'
import { normalizeTag } from '../lib/note-tags'
import { dataSource } from '../data'
import { getCurrentLang, makeT } from '../i18n'
import { cleanIpcErrorMessage } from '../lib/ipc-error'
import { ancestorsOf, sortNotes } from '../lib/note-tree'
import { todayDate } from '../lib/notes-calendar'
import {
  dropPinnedTokenFolder,
  movePinnedFile,
  normalizePinnedOrder,
  pinnedFilesOf,
  pinnedToken,
  remapPinnedToken,
  remapPinnedTokenFolder,
  type PinnedKind
} from '../lib/pinned-files'
import { toggleTaskLine } from '../lib/note-task'
import { datePatchOf, propertyPatchOf, validateNoteDate, validatePropertyKey, validatePropertyValue } from '../lib/note-properties'
import { CHOICE } from '../lib/choice'
import { showToast } from '../lib/utils'
import { useFilesStore } from './files-store'
import { useNotesViewsStore } from './notes-views-store'
import { useSettingsStore } from './settings-store'

const t = (): ((k: string) => string) => makeT(getCurrentLang())

/** 尾沿去抖。**放在 store 而不是组件里**:切走模块会卸载组件,放组件里会把待保存的改动一起带走 */
const SAVE_DEBOUNCE_MS = 900

const VIEW_MODE_LS_KEY = 'launcherNotesViewMode'
/**
 * 日记的视图模式。和普通笔记分开存:普通笔记仍是「分栏 / 编辑 / 预览」,
 * 日记多一个「实时」并且默认就落在那里。两个偏好互不覆盖。
 */
const DAILY_VIEW_MODE_LS_KEY = 'launcherNotesDailyViewMode'
const RAIL_LS_KEY = 'launcherNotesRailCollapsed'
/** 编辑区与预览区是否联动滚动。默认开 —— 分栏的全部意义就是「同一处」 */
const SCROLL_SYNC_LS_KEY = 'launcherNotesScrollSync'
const EXPANDED_LS_KEY = 'launcherNotesExpandedFolders'
const PINNED_LS_KEY = 'launcherNotesPinnedCollapsed'
/**
 * 置顶区混排顺序:一个 `{ [笔记目录]: token[] }` 的 map,换目录不串。
 * token 是 `n:<笔记 id>` / `f:<文件路径>`,笔记和各类文件可以任意交错。
 */
const PINNED_ORDER_LS_KEY = 'launcherNotesPinnedOrder'
/**
 * 旧版只存文件的置顶列表。仅在首次加载/换目录时读来迁移进混排顺序;
 * 写的时候仍与它保持同步,方便回退旧版本。
 */
const PINNED_FILES_LS_KEY = 'launcherNotesPinnedFiles'

/**
 * 读整个目录 → 置顶列表的映射。解析失败一律当空:
 * 记不住顺序不是错误,不能影响笔记列表本身。
 */
function readPinnedMap(key: string): Record<string, string[]> {
  const raw = lsGet(key)
  if (raw === null) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {}
    const out: Record<string, string[]> = {}
    for (const [dir, value] of Object.entries(parsed)) {
      if (!Array.isArray(value)) continue
      out[dir] = value.filter((p): p is string => typeof p === 'string')
    }
    return out
  } catch {
    return {}
  }
}

function persistPinnedMap(key: string, dir: string, list: readonly string[]): void {
  const map = readPinnedMap(key)
  if (list.length === 0) delete map[dir]
  else map[dir] = [...list]
  lsSet(key, JSON.stringify(map))
}

function persistPinnedFilesMap(dir: string, pins: readonly string[]): void {
  persistPinnedMap(PINNED_FILES_LS_KEY, dir, pins)
}

/** 混排顺序是唯一真源;旧的文件列表跟着它派生,保持两份 key 一致 */
function persistPinnedOrder(dir: string, order: readonly string[]): void {
  persistPinnedMap(PINNED_ORDER_LS_KEY, dir, order)
  persistPinnedFilesMap(dir, filesFromOrder(order))
}

function readPinnedOrderForDir(dir: string): string[] {
  return readPinnedMap(PINNED_ORDER_LS_KEY)[dir] ?? []
}

/** 旧版只有文件置顶:迁移时按旧顺序读出来 */
function readLegacyPinnedFilesForDir(dir: string): string[] {
  return readPinnedMap(PINNED_FILES_LS_KEY)[dir] ?? []
}

/**
 * 当前置顶笔记的 id,按列表默认顺序(created)。
 * 升级前就置顶、还没进混排顺序的条目按这个顺序补到末尾 —— 用户看到的顺序不变。
 */
function pinnedNoteIds(notes: readonly NoteMeta[]): string[] {
  return sortNotes([...notes], 'created')
    .filter((n) => n.pinned)
    .map((n) => n.id)
}

/** 顺序里的文件路径 —— 旧的文件置顶接口仍按它工作 */
function filesFromOrder(order: readonly string[]): string[] {
  return pinnedFilesOf(order)
}

function sameOrder(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i])
}

function readExpanded(): Set<string> {
  const raw = lsGet(EXPANDED_LS_KEY)
  if (raw === null) return new Set()
  try {
    const arr = JSON.parse(raw) as unknown
    return Array.isArray(arr) ? new Set(arr.filter((x): x is string => typeof x === 'string')) : new Set()
  } catch {
    return new Set()
  }
}

/**
 * 实时是主界面。源码是第二种视图,分栏只是源码上的对照开关(左源码、右只读排版)。
 * 只读排版不再单独成一档。
 */
export type NotesViewMode = 'live' | 'edit' | 'split'
/** 日记没有「分栏」:光标行显示源码、其余行排版,叫「实时」,且默认就是实时 */
export type DailyViewMode = 'live' | 'edit' | 'preview'

/** 编辑缓冲:与 Note 的区别是它没有 body 之外的派生字段,且 revision 会被保存回写 */
export interface NoteDraft {
  id: string
  title: string
  body: string
  tags: string[]
  refs: NoteRef[]
  pinned: boolean
  /**
   * frontmatter 顶层单行标量属性(不含 owned 键与 date)。
   * 面板编辑后随自动保存以**最小差异**写回;`propertyBase` 是上次成功读写的快照。
   */
  properties: Record<string, string>
  propertyBase: Record<string, string>
  /** frontmatter 顶层 `date:`(合法 YYYY-MM-DD);'' = 没有 */
  date: string
  dateBase: string
  /** 展示用(「更新于 X」);保存成功后跟着服务端回写的值走 */
  updated: string
  revision: string
  frontmatterIssues: string[]
  refsUnparsed: boolean
  opaque: boolean
  /** frontmatter 围栏未闭合 → 不能改元数据 */
  unclosed: boolean
}

let saveTimer: ReturnType<typeof setTimeout> | null = null
/** 正在进行的保存:新的 flush 要等它落盘后再判一次,避免两次保存叠着写同一个文件 */
let inFlightSave: Promise<void> | null = null
/** 正在进行的改名:连点两篇时两条后台链可能同时走到这里,复用同一个请求 */
let syncInFlight: Promise<void> | null = null
/**
 * 打开请求的序号。只认最后一次点击的 read 结果 —— 前一次读得再慢,回来时也不能
 * 把用户后来选的笔记盖掉。放在模块级而不是 state:它不该触发任何渲染。
 */
let openSeq = 0

function clearTimer(): void {
  if (saveTimer !== null) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
}

/**
 * 改名 / 移动会改写磁盘上的白板引用。
 * 先把打开中的白板缓冲落盘:不落的话,改名回来后那次 900ms 的自动保存
 * 会拿旧链接盖掉刚改好的文件。返回 false 表示没落成(冲突或保存失败),调用方放弃这次操作。
 */
async function flushOpenCanvas(): Promise<boolean> {
  const before = useFilesStore.getState()
  if (before.file === null || before.file.kind !== 'canvas') return true
  if (before.dirty || before.saving) await useFilesStore.getState().flush()
  const after = useFilesStore.getState()
  if (after.file?.kind !== 'canvas') return true
  return !after.dirty && after.conflict === null
}

/** 主进程改写过打开中的白板 → 重读场景。其他的白板不重挂,视口不丢。 */
async function reloadRetargeted(paths: readonly string[] | undefined): Promise<void> {
  if (paths === undefined || paths.length === 0) return
  const file = useFilesStore.getState().file
  if (file === null) return
  await useFilesStore.getState().reloadIfRetargeted(file.path, paths)
}

/**
 * localStorage 兜底:渲染层里它总是可用,但测试环境(node,无 jsdom)没有 ——
 * 模块求值期直接取会让整块 store 起不来。顺带也挡住隐私模式/配额满这类异常:
 * 记不住「上次用哪种视图」不是错误,不该影响笔记本身。
 */
function lsGet(key: string): string | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage.getItem(key)
  } catch {
    return null
  }
}

function lsSet(key: string, value: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, value)
  } catch {
    /* 记不住偏好不是错误 */
  }
}

function readLs<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  const v = lsGet(key)
  return allowed.includes(v as T) ? (v as T) : fallback
}

/**
 * 上次打开的视图。旧版把「只预览」也写进同一个键,那个值现在回到实时:
 * 只读排版只出现在源码分栏的右栏,不再单独占一个按钮。
 */
function readViewMode(): NotesViewMode {
  const stored = lsGet(VIEW_MODE_LS_KEY)
  if (stored === 'edit' || stored === 'split' || stored === 'live') return stored
  return 'live'
}

interface NotesState {
  // 列表
  notes: NoteMeta[]
  /** 所有目录的 id(空目录也在内 —— 它是空目录唯一的痕迹) */
  folders: string[]
  /** 非 Markdown 文件(根层 assets/ 除外) */
  files: NoteFileMeta[]
  /** 置顶的文件行(目录相对路径,从混排顺序里派生);笔记的置顶在 frontmatter 里,不在这里 */
  pinnedFiles: string[]
  /** 置顶区混排顺序(tokens):`n:<笔记 id>` / `f:<文件路径>`,笔记与各类文件可任意交错 */
  pinnedOrder: string[]
  /**
   * 目录树自定义顺序:父目录路径(根层 '') → 这一层的 token。
   * 没有的层按默认顺序。写在笔记库的 `.launcher-notes-order.json` 里。
   */
  treeOrder: Record<string, string[]>
  /** 展开的目录(持久化:下次打开还在原来的位置) */
  expanded: Set<string>
  /** 当前选中的目录(「新建笔记」建在这里;'' = 根层) */
  selectedFolder: string
  /** 日历视图开着(主区整块月历,左栏目录树仍在) */
  calendarOpen: boolean
  /** 今日仪表盘开着(主区整块聚合页) */
  todayOpen: boolean
  /** 日历正在看的月份 `YYYY-MM`;'' = 还没打开过 */
  calendarMonth: string
  /** 日历选中的日期 `YYYY-MM-DD`;'' = 没有选中(切月后清空) */
  calendarSelected: string
  /**
   * 「待定的一天」:`YYYY-MM-DD` = 主区显示「这一天还没有日记」,
   * 等用户确认后才落盘。它只是视图状态,不是文档/草稿。
   */
  pendingDay: string | null
  dir: string
  loaded: boolean
  error: string | null
  truncated: number
  truncatedFiles: number
  query: string
  searchResults: NoteMeta[] | null
  refFilter: NoteRef | null
  /** 标签筛选(已 normalize 的 key);与 query / refFilter 取交集 */
  tagFilter: string | null
  railCollapsed: boolean
  /** 置顶区折叠 */
  pinnedCollapsed: boolean
  // 编辑
  currentId: string | null
  draft: NoteDraft | null
  /** 正在打开的笔记 id:目录行立即出转圈,正文区延迟出骨架层 */
  openingId: string | null
  /**
   * 每次真正切换到另一篇时 +1。编辑器据此复位滚动/选区/撤销栈 ——
   * 用 id 判断不行:改名会让 id 变,但那是同一篇文档,不该跳回顶部、清掉撤销。
   */
  docSession: number
  dirty: boolean
  saving: boolean
  savedAt: number
  /** 磁盘被外部改动,但本地有未保存的修改 → 只出横幅,不覆盖缓冲 */
  externalChanged: boolean
  /** 保存时撞上外部改动 → 交给用户裁决 */
  conflict: Note | null
  viewMode: NotesViewMode
  /** 日记的模式(live/edit/preview);与普通笔记的 viewMode 分开存 */
  dailyViewMode: DailyViewMode
  splitRatio: number
  /** 编辑区 ↔ 预览区联动滚动 */
  scrollSync: boolean

  load(): Promise<void>
  open(id: string): Promise<void>
  close(): Promise<void>
  /**
   * 切到别的文档(文件行)时用:先让挂起的打开作废,把缓冲交给后台保存;
   * 只有在等待期间没有新打开的笔记、也没有留存改动时才清空视图。
   * 保存失败会留下 draft(dirty),下次打开该笔记时仍能看到并继续保存 —— 绝不静默丢字。
   */
  leave(): Promise<void>
  setBody(v: string): void
  setTitle(v: string): void
  setTags(tags: string[]): void
  /** 写一条顶层标量属性(键已由 UI 校验;这里再做一次兜底) */
  setProperty(key: string, value: string): void
  /** 删除一条属性;保存时以 null 补丁写回 */
  deleteProperty(key: string): void
  /** 写 `date:`;'' = 清除。日历 / 今日仍按文件名日期优先 */
  setDate(value: string): void
  togglePin(): void
  /** 文件行的置顶(不写文件字节,按目录记在 localStorage) */
  setFilePinned(path: string, pinned: boolean): void
  /**
   * 在置顶区拖动任意一行(笔记 / 各类文件):把这一条挪到混排顺序的 toIndex 之前。
   * toIndex 按当前显示的混排顺序计,`order.length` 表示末尾。
   */
  reorderPinned(kind: PinnedKind, id: string, toIndex: number): void
  /** 整份替换目录树顺序并写入笔记库。失败时重新加载,不留下只在内存里的顺序。 */
  saveTreeOrder(folders: Record<string, string[]>): Promise<void>
  addRef(ref: NoteRef): void
  removeRef(ref: NoteRef): void
  toggleTask(line: number, next: boolean): void
  create(title?: string, parent?: string): Promise<void>
  /** 新建空文件(非 Markdown);成功返回文件相对路径,失败返回 null */
  createFile(parent: string, name: string): Promise<string | null>
  /**
   * 重命名文件。`name` 是完整新文件名(含扩展名)。
   * 成功返回服务端的权威元信息(路径已变),失败返回 null。
   */
  renameFile(path: string, name: string): Promise<NoteFileStat | null>
  createFolder(parent: string, name: string): Promise<void>
  removeFolder(id: string): Promise<void>
  renameFolder(id: string, name: string): Promise<void>
  toggleFolder(path: string): void
  setExpanded(path: string, open: boolean): void
  setSelectedFolder(path: string): void
  /**
   * 打开日历(主区月历)。先把开着的笔记交给后台保存,日历分支立刻渲染,
   * 首帧就用草稿覆盖标题/摘要/任务数 —— 不等自动保存。
   */
  openCalendar(): void
  closeCalendar(): void
  /**
   * 打开「今日」聚合页。与日历 / 聚合视图 / 待定日互斥;
   * 开着的笔记交给后台保存,首帧就能显示这一页。
   */
  openToday(): void
  closeToday(): void
  /** 切月清空选中,避免详情停在看不见的日期上 */
  setCalendarMonth(month: string): void
  selectCalendarDay(date: string): void
  /**
   * 进入「待定的一天」:相邻日没有日记文件时,先显示新建入口,不自动落盘。
   * 会先把开着的笔记交给后台保存(与 openCalendar 同一套路)。
   */
  openPendingDay(date: string): void
  clearPendingDay(): void
  remove(id: string): Promise<void>
  /** 一次移动还没结束:目录顶部出不确定进度,期间不再接第二次拖拽 */
  moving: boolean
  /**
   * 刚成功落地的那一次移动。和换列表的那次 set 写在一起,
   * 目录树才能在新行出现的同一帧从旧位置滑过去。播完由目录树清掉。
   */
  moveLand: { fromId: string; toId: string; kind: 'note' | 'folder' | 'file' } | null
  clearMoveLand(): void
  /** 跨目录移动(笔记、目录、文件共用);parent 为空串 = 根层 */
  moveNote(id: string, parent: string, kind: 'note' | 'folder' | 'file'): Promise<void>
  /** 把 OS 文件/文件夹原样复制进目标目录(空串 = 根层) */
  importPaths(target: string, paths: string[]): Promise<void>
  /** 用系统默认应用打开文件 */
  openFile(path: string): Promise<void>
  /** 删除文件(进系统废纸篓) */
  removeFile(path: string): Promise<void>
  /** 置顶/取消置顶(纯元数据,不动 updated) */
  setPinned(id: string, pinned: boolean): Promise<void>
  /** 就地改名(列表里直接改,不必先打开) */
  renameNote(id: string, title: string): Promise<void>
  /**
   * 把一篇笔记改成非 .md 文件。先落盘,再按 `${id}.md` 整段改名。
   * 成功返回新文件;失败返回 null(原笔记还在)。
   * 这篇正在打开时清掉 dirty,避免随后的 leave 按旧 id 把 .md 写回来。
   */
  convertNoteToFile(id: string, name: string): Promise<NoteFileStat | null>
  /**
   * 标题改了就把文件名跟着改(用户要求:改标题即改文件名,不需要再点一次)。
   * 只在**离开标题输入框**与**切换笔记**时调用 —— 边打字边改会让文件被反复重命名。
   */
  syncFileName(): Promise<void>
  scheduleSave(): void
  flush(): Promise<void>
  resolveConflict(choice: 'mine' | 'disk'): Promise<void>
  onExternalChange(ids: string[]): Promise<void>
  setQuery(q: string): Promise<void>
  setPinnedCollapsed(v: boolean): void
  filterByRef(ref: NoteRef | null): void
  /** 标签筛选;传 null 清除。key 会先 normalize */
  setTagFilter(tag: string | null): void
  setRailCollapsed(v: boolean): void
  setViewMode(m: NotesViewMode): void
  setDailyViewMode(m: DailyViewMode): void
  setSplitRatio(r: number): void
  toggleScrollSync(): void
}

function draftOf(note: Note, unclosed = false): NoteDraft {
  return {
    id: note.id,
    title: note.title,
    // 旧版本 bug 可能把实时档占位写进磁盘（`m0` + U+E000 方块）。
    // 所有打开笔记都经过这里：先自愈，预览 / 源码档也不会再显示坏字符，
    // 用户下次保存时修复结果随之落盘。
    body: repairSourceSentinels(note.body),
    tags: note.tags,
    refs: note.refs,
    pinned: note.pinned,
    properties: { ...(note.properties ?? {}) },
    propertyBase: { ...(note.properties ?? {}) },
    date: note.date ?? '',
    dateBase: note.date ?? '',
    updated: note.updated,
    revision: note.revision,
    frontmatterIssues: note.frontmatterIssues,
    refsUnparsed: note.refsUnparsed,
    opaque: note.opaque,
    unclosed
  }
}

/**
 * 改名撞名时问一次。返回 true = 用户选了「保留两者」,可以带 onConflict 重试。
 *
 * 为什么由 store 统一处理:`renameNote`(列表就地改名)与 `syncFileName`(标题栏失焦)是两条
 * 平行的写路径,询问逻辑放一处,两条路径行为才一致。
 */
async function askNameClash(suggested: string): Promise<boolean> {
  const picked = await CHOICE.request({
    header: t()('notes.clash.header'),
    title: t()('notes.clash.message').replace('{NAME}', suggested),
    options: [{ label: t()('notes.clash.keep'), value: 'keep' }]
  })
  return picked === 'keep'
}

function persistExpanded(set: Set<string>): void {
  lsSet(EXPANDED_LS_KEY, JSON.stringify([...set]))
}

/** 保存请求里带走的字段快照 —— 用它判断「保存期间用户又改了没有」 */
function snapshot(d: NoteDraft): string {
  // 属性按 key 排序:对象插入顺序不该让「没改」看起来像「改了」
  const props = Object.keys(d.properties)
    .sort()
    .map((k) => [k, d.properties[k]])
  return JSON.stringify([d.body, d.title, d.tags, d.pinned, d.refs, props, d.date])
}

/** 保存请求的 meta:owned 键照旧;属性 / date 只带与基线不同的部分 */
function metaOf(d: NoteDraft): NoteMetaPatch {
  const properties = propertyPatchOf(d.properties, d.propertyBase)
  const date = datePatchOf(d.date, d.dateBase)
  return {
    title: d.title,
    tags: d.tags,
    pinned: d.pinned,
    refs: d.refs,
    ...(properties === undefined ? {} : { properties }),
    ...(date === undefined ? {} : { date })
  }
}

export const useNotesStore = create<NotesState>((set, get) => {
  /** 结构性改动(建/删/改名)后重载列表 —— id 可能变了,不能只打补丁 */
  async function reload(patch?: { moveLand: NotesState['moveLand'] }): Promise<void> {
    const payload = await dataSource().notes.list()
    // 换目录(或首次加载)才重读取置顶;同一目录里以内存为准,改名/移动刚改好的路径不能被旧值盖回。
    const firstLoad = !get().loaded
    const dirChanged = payload.dir !== get().dir
    const storedOrder =
      firstLoad || dirChanged ? readPinnedOrderForDir(payload.dir) : get().pinnedOrder
    // 旧版只有文件置顶:新 key 空着而旧 key 有值时迁移一次,保持升级前的显示顺序。
    const legacyFiles =
      storedOrder.length === 0 && (firstLoad || dirChanged)
        ? readLegacyPinnedFilesForDir(payload.dir)
        : []
    // 列表被上限截断时看不到全部条目,传 null 表示「这一类无法判断」,原样保留。
    const pinnedOrder = normalizePinnedOrder(
      storedOrder,
      payload.truncated === 0 ? pinnedNoteIds(payload.notes) : null,
      payload.truncatedFiles === 0 ? payload.files.map((f) => f.path) : null,
      legacyFiles
    )
    if (!sameOrder(storedOrder, pinnedOrder)) persistPinnedOrder(payload.dir, pinnedOrder)
    set({
      notes: payload.notes,
      folders: payload.folders,
      files: payload.files,
      pinnedFiles: filesFromOrder(pinnedOrder),
      pinnedOrder,
      treeOrder: payload.order ?? {},
      dir: payload.dir,
      truncated: payload.truncated,
      truncatedFiles: payload.truncatedFiles,
      error: payload.error,
      loaded: true,
      ...(patch ?? {})
    })
    if (get().query.trim() !== '') await get().setQuery(get().query)
  }

  /**
   * 把改名/移动/拖动算好的新混排顺序落到 state 与 localStorage。
   * 必须在 reload() 之前调用:否则 normalize 会把已经失效的旧条目先删掉,迁移就丢了。
   */
  function applyPinnedOrder(next: string[]): void {
    const current = get().pinnedOrder
    if (sameOrder(current, next)) return
    persistPinnedOrder(get().dir, next)
    set({ pinnedOrder: next, pinnedFiles: filesFromOrder(next) })
  }

  /**
   * 保存成功只回写这一篇的元信息,不再整目录重扫。
   * 列表顺序由渲染层按 updated / pinned 现算,所以就地替换足够。
   */
  function patchNoteMeta(note: Note): void {
    const { body: _body, revision: _revision, ...meta } = note
    const notes = get().notes
    if (!notes.some((n) => n.id === meta.id)) {
      void reload() // 列表里没有(截断 / 刚被别处改动):退回完整扫描
      return
    }
    set({ notes: notes.map((n) => (n.id === meta.id ? meta : n)) })
  }

  return {
    notes: [],
    folders: [],
    files: [],
    pinnedFiles: [],
    pinnedOrder: [],
    treeOrder: {},
    expanded: readExpanded(),
    selectedFolder: '',
    calendarOpen: false,
    todayOpen: false,
    calendarMonth: '',
    calendarSelected: '',
    pendingDay: null,
    dir: '',
    loaded: false,
    error: null,
    truncated: 0,
    truncatedFiles: 0,
    query: '',
    searchResults: null,
    refFilter: null,
    tagFilter: null,
    railCollapsed: lsGet(RAIL_LS_KEY) === '1',
    pinnedCollapsed: lsGet(PINNED_LS_KEY) === '1',
    currentId: null,
    draft: null,
    openingId: null,
    docSession: 0,
    dirty: false,
    saving: false,
    savedAt: 0,
    externalChanged: false,
    conflict: null,
    moving: false,
    moveLand: null,
    viewMode: readViewMode(),
    dailyViewMode: readLs(DAILY_VIEW_MODE_LS_KEY, ['live', 'edit', 'preview'] as const, 'live'),
    splitRatio: 0.5,
    scrollSync: lsGet(SCROLL_SYNC_LS_KEY) !== '0',

    async load() {
      try {
        await reload()
      } catch (err) {
        set({ loaded: true, error: cleanIpcErrorMessage(err) })
      }
    },

    async open(id) {
      // 任何路径打开笔记都先退出日历 / 待定日 / 聚合视图:几个分支都在视图最前面
      useNotesViewsStore.getState().close()
      // 任何路径打开笔记都先退出日历/待定日/今日:这些分支都在视图最前面,否则会盖住编辑器
      // (反向链接、新建等直接调 store.open 的路径也要有这一层兜底)
      if (get().calendarOpen || get().pendingDay !== null || get().todayOpen) {
        set({ calendarOpen: false, pendingDay: null, todayOpen: false })
      }
      if (get().currentId === id) {
        // 正在打开别的笔记时点回当前这篇 = 取消挂起的打开
        if (get().openingId !== null) {
          openSeq += 1
          set({ openingId: null })
        }
        return
      }
      if (get().openingId === id) return // 同一篇的重复点击

      const prevId = get().draft?.id ?? null
      set({ openingId: id })
      const seq = ++openSeq
      const reading = dataSource().notes.read(id)

      // 上一篇的保存与标题改名放到后台:打开只等目标笔记的这一次读取。
      // flush 的同步段会把旧 draft 的快照交给 IPC,所以这里不 await 也不会丢内容。
      if (prevId !== null) {
        void (async () => {
          await get().flush()
          // 已经切走了就放弃改名(改完也不该回写草稿),留给下次打开该篇时同步
          if (get().draft?.id !== prevId) return
          await get().syncFileName()
        })()
      }

      try {
        const note = await reading
        if (seq !== openSeq) return // 后面又点了别的:这次结果作废
        if (!note) {
          showToast(t()('toast.noteMissing'), '#fbbf24', 'fa-triangle-exclamation')
          await reload()
          if (seq !== openSeq) return
          set({
            currentId: null,
            draft: null,
            dirty: false,
            conflict: null,
            externalChanged: false,
            openingId: null
          })
          return
        }
        // 自动展开祖先目录:否则从搜索结果点进一篇深层笔记,列表里看不见它在哪
        const cur = get().expanded
        let next = cur
        for (const a of ancestorsOf(id)) {
          if (next.has(a)) continue
          if (next === cur) next = new Set(cur)
          next.add(a)
        }
        // 读盘这几毫秒里用户可能又在上一篇里敲了字:别让切换把它吞掉,先交给后台保存
        if (prevId !== null && get().draft?.id === prevId && get().dirty) void get().flush()
        set({
          currentId: id,
          draft: draftOf(note),
          dirty: false,
          conflict: null,
          externalChanged: false,
          savedAt: Date.now(),
          expanded: next,
          openingId: null,
          docSession: get().docSession + 1
        })
        if (next !== cur) persistExpanded(next)
      } catch (err) {
        if (seq !== openSeq) return
        set({ openingId: null })
        showToast(cleanIpcErrorMessage(err), '#f87171', 'fa-circle-exclamation')
      }
    },

    async close() {
      openSeq += 1 // 挂起的 open 回来后不能再把笔记打开
      set({ openingId: null })
      await get().flush() // 已有保存在飞时,等它落盘再清缓冲
      clearTimer()
      set({
        currentId: null,
        draft: null,
        dirty: false,
        conflict: null,
        externalChanged: false,
        pendingDay: null
      })
    },

    async leave() {
      const seq = ++openSeq // 让挂起的 open 结果作废
      set({ openingId: null })
      await get().flush()
      clearTimer()
      // 等保存期间用户可能又打开了别的笔记或继续输入:两种情况下都不能清视图
      if (seq !== openSeq) return
      const s = get()
      if (s.dirty || s.saving || s.openingId !== null) return
      set({ currentId: null, draft: null, dirty: false, conflict: null, externalChanged: false })
    },

    setBody(v) {
      const d = get().draft
      if (!d) return
      if (d.body === v) return // 整篇回灌后的同文回调不该再标脏
      set({ draft: { ...d, body: v }, dirty: true })
      get().scheduleSave()
    },

    setTitle(v) {
      const d = get().draft
      if (!d) return
      set({ draft: { ...d, title: v }, dirty: true })
      get().scheduleSave()
    },

    setTags(tags) {
      const d = get().draft
      if (!d) return
      set({ draft: { ...d, tags }, dirty: true })
      get().scheduleSave()
    },

    setProperty(key, value) {
      const d = get().draft
      if (!d || d.opaque || d.unclosed) return
      const k = key.trim()
      const v = value.trim()
      // 形状 / 系统键 / 长度兜底;已存在的键不受「最多 12 条」限制
      if (!validatePropertyKey(k, {}).ok || !validatePropertyValue(v).ok) return
      const exists = Object.prototype.hasOwnProperty.call(d.properties, k)
      if (!exists && Object.keys(d.properties).length >= MAX_NOTE_PROPERTIES) return
      if (d.properties[k] === v) return
      set({ draft: { ...d, properties: { ...d.properties, [k]: v } }, dirty: true })
      get().scheduleSave()
    },

    deleteProperty(key) {
      const d = get().draft
      if (!d || !Object.prototype.hasOwnProperty.call(d.properties, key)) return
      const properties = { ...d.properties }
      delete properties[key]
      set({ draft: { ...d, properties }, dirty: true })
      get().scheduleSave()
    },

    setDate(value) {
      const d = get().draft
      if (!d || d.opaque || d.unclosed) return
      const v = value.trim()
      if (!validateNoteDate(v).ok || d.date === v) return
      set({ draft: { ...d, date: v }, dirty: true })
      get().scheduleSave()
    },

    togglePin() {
      const d = get().draft
      if (!d) return
      set({ draft: { ...d, pinned: !d.pinned }, dirty: true })
      get().scheduleSave()
    },

    addRef(ref) {
      const d = get().draft
      if (!d || d.refsUnparsed) return
      if (d.refs.some((r) => r.type === ref.type && r.key === ref.key)) return
      set({ draft: { ...d, refs: [...d.refs, ref] }, dirty: true })
      get().scheduleSave()
    },

    removeRef(ref) {
      const d = get().draft
      if (!d) return
      set({
        draft: { ...d, refs: d.refs.filter((r) => !(r.type === ref.type && r.key === ref.key)) },
        dirty: true
      })
      get().scheduleSave()
    },

    toggleTask(line, next) {
      const d = get().draft
      if (!d) return
      const body = toggleTaskLine(d.body, line, next)
      // 那一行已经不是任务项了(用户刚改过)→ 不动,给一句提示而不是猜
      if (body === null) {
        showToast(t()('notes.taskStale'), '#fbbf24', 'fa-triangle-exclamation')
        return
      }
      set({ draft: { ...d, body }, dirty: true })
      get().scheduleSave()
    },

    async create(title, parent) {
      await get().flush()
      try {
        const note = await dataSource().notes.create({
          title: title ?? '',
          body: '',
          // 默认建在根层。要建到某个目录里由调用方显式传 parent(目录行的按钮就是这么做的)——
          // 之前默认用 selectedFolder,是为了配合搜索框旁边那颗 +,那颗已经移除了
          parent: parent ?? ''
        })
        await reload()
        set({ currentId: null }) // 强制 open 生效
        await get().open(note.id)
        showToast(t()('toast.noteCreated'), '#4ade80', 'fa-circle-check')
      } catch (err) {
        showToast(cleanIpcErrorMessage(err), '#f87171', 'fa-circle-exclamation')
      }
    },

    async createFile(parent, name) {
      try {
        const outcome = await dataSource().notes.createFile({ parent, name })
        if (!outcome.ok) {
          showToast(
            outcome.kind === 'exists' ? t()('toast.fileExists') : outcome.message,
            '#f87171',
            'fa-circle-exclamation'
          )
          return null
        }
        const { file } = outcome
        // 展开父目录,新文件行才有地方显示
        if (file.path.lastIndexOf('/') >= 0) {
          const next = new Set(get().expanded)
          for (const a of ancestorsOf(file.path)) next.add(a)
          persistExpanded(next)
          set({ expanded: next })
        }
        await reload()
        showToast(t()('toast.fileCreated'), '#4ade80', 'fa-circle-check')
        return file.path
      } catch (err) {
        showToast(cleanIpcErrorMessage(err), '#f87171', 'fa-circle-exclamation')
        return null
      }
    },

    async renameFile(path, name) {
      try {
        if (!(await flushOpenCanvas())) return null
        const outcome = await dataSource().notes.renameFile({ path, name })
        if (!outcome.ok) {
          showToast(
            outcome.kind === 'exists' ? t()('toast.fileExists') : outcome.message,
            '#f87171',
            'fa-circle-exclamation'
          )
          return null
        }
        // 改完仍是文件才把 pin 带过去;改成 .md 就变成笔记,文件 pin 没有意义了。
        const token = pinnedToken('file', path)
        applyPinnedOrder(
          outcome.file.kind === 'markdown'
            ? get().pinnedOrder.filter((t) => t !== token)
            : remapPinnedToken(get().pinnedOrder, 'file', path, outcome.file.path)
        )
        await reload()
        // 这块文件被别人引用的白板若还开着,主进程已经改好了磁盘,得重读一遍场景
        await reloadRetargeted(outcome.retargeted)
        showToast(t()('toast.fileRenamed'), '#4ade80', 'fa-circle-check')
        return outcome.file
      } catch (err) {
        showToast(cleanIpcErrorMessage(err), '#f87171', 'fa-circle-exclamation')
        return null
      }
    },

    async createFolder(parent, name) {      try {
        const { id } = await dataSource().notes.createFolder({ parent, name })
        const next = new Set(get().expanded)
        for (const a of ancestorsOf(id)) next.add(a)
        next.add(id)
        persistExpanded(next)
        set({ expanded: next, selectedFolder: id, calendarOpen: false, todayOpen: false })
        await reload()
        showToast(t()('toast.folderCreated'), '#4ade80', 'fa-folder-plus')
      } catch (err) {
        showToast(cleanIpcErrorMessage(err), '#f87171', 'fa-circle-exclamation')
      }
    },

    async importPaths(target, paths) {
      if (paths.length === 0) {
        showToast(t()('notes.import.noPath'), '#fbbf24', 'fa-triangle-exclamation')
        return
      }
      try {
        const out = await dataSource().notes.import({ target, paths })
        if (!out.ok) {
          showToast(out.message, '#f87171', 'fa-circle-exclamation')
          return
        }
        // 展开目标目录:导入完总得让用户看见东西落在哪
        const next = new Set(get().expanded)
        if (target !== '') {
          for (const a of ancestorsOf(target)) next.add(a)
          next.add(target)
        }
        persistExpanded(next)
        set({ expanded: next, selectedFolder: target, calendarOpen: false, todayOpen: false })
        await reload()

        if (out.files === 0 && out.folders === 0) {
          showToast(t()('notes.import.noPath'), '#fbbf24', 'fa-triangle-exclamation')
          return
        }
        const partial = out.skipped > 0
        const msg = t()(partial ? 'notes.import.partial' : 'notes.import.done')
          .replace('{FILES}', String(out.files))
          .replace('{FOLDERS}', String(out.folders))
          .replace('{SKIPPED}', String(out.skipped))
        showToast(
          msg,
          partial ? '#fbbf24' : '#4ade80',
          partial ? 'fa-triangle-exclamation' : 'fa-file-import'
        )
      } catch (err) {
        showToast(cleanIpcErrorMessage(err), '#f87171', 'fa-circle-exclamation')
      }
    },

    async openFile(path) {
      try {
        const out = await dataSource().notes.openFile(path)
        if (!out.ok) showToast(out.message, '#f87171', 'fa-circle-exclamation')
      } catch (err) {
        showToast(cleanIpcErrorMessage(err), '#f87171', 'fa-circle-exclamation')
      }
    },

    async removeFile(path) {
      try {
        const out = await dataSource().notes.removeFile(path)
        if (!out.ok) {
          showToast(out.message, '#f87171', 'fa-circle-exclamation')
          return
        }
        applyPinnedOrder(get().pinnedOrder.filter((t) => t !== pinnedToken('file', path)))
        await reload()
        showToast(t()('toast.noteFileDeleted'), '#4ade80', 'fa-trash-can')
      } catch (err) {
        showToast(cleanIpcErrorMessage(err), '#f87171', 'fa-circle-exclamation')
      }
    },

    async removeFolder(id) {
      try {
        const out = await dataSource().notes.removeFolder(id)
        if (!out.ok) {
          showToast(out.kind === 'conflict' ? out.latest.title : out.message, '#f87171', 'fa-circle-exclamation')
          return
        }
        // 当前打开的笔记若在这个目录里,一并关掉(文件已经进废纸篓了)
        const cur = get().currentId
        if (cur !== null && (cur === id || cur.startsWith(`${id}/`))) {
          clearTimer()
          set({ currentId: null, draft: null, dirty: false, conflict: null, externalChanged: false })
        }
        if (get().selectedFolder === id || get().selectedFolder.startsWith(`${id}/`)) {
          set({ selectedFolder: '', calendarOpen: false, todayOpen: false })
        }
        applyPinnedOrder(dropPinnedTokenFolder(get().pinnedOrder, id))
        await reload()
        showToast(t()('toast.folderDeleted'), '#4ade80', 'fa-trash-can')
      } catch (err) {
        showToast(cleanIpcErrorMessage(err), '#f87171', 'fa-circle-exclamation')
      }
    },

    async renameFolder(id, name) {
      try {
        if (!(await flushOpenCanvas())) return
        const { id: next, retargeted } = await dataSource().notes.renameFolder({ id, name })
        applyPinnedOrder(remapPinnedTokenFolder(get().pinnedOrder, id, next))
        const cur = get().currentId
        // 打开中的笔记在改名后的目录里 → 它的 id 前缀也变了,得跟着换(否则下一次保存会 not-found)
        if (cur !== null && cur.startsWith(`${id}/`)) {
          const moved = `${next}${cur.slice(id.length)}`
          const d = get().draft
          if (d) set({ currentId: moved, draft: { ...d, id: moved } })
        }
        // 打开中的文件也跟着换路径(白板、代码都在这里)
        const fileNow = useFilesStore.getState().file
        if (fileNow !== null && fileNow.path.startsWith(`${id}/`)) {
          const nextPath = `${next}${fileNow.path.slice(id.length)}`
          const stat = await dataSource().notes.statFile(nextPath)
          if (stat !== null) useFilesStore.getState().repath(fileNow.path, stat)
        }
        if (get().selectedFolder === id) set({ selectedFolder: next, calendarOpen: false, todayOpen: false })
        await reload()
        await reloadRetargeted(retargeted)
        showToast(t()('toast.folderRenamed'), '#4ade80', 'fa-check')
      } catch (err) {
        showToast(cleanIpcErrorMessage(err), '#f87171', 'fa-circle-exclamation')
      }
    },

    toggleFolder(path) {
      const next = new Set(get().expanded)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      persistExpanded(next)
      set({ expanded: next })
    },

    setExpanded(path, open) {
      const next = new Set(get().expanded)
      if (open) next.add(path)
      else next.delete(path)
      persistExpanded(next)
      set({ expanded: next })
    },

    setSelectedFolder(path) {
      // 点任何目录都离开日历/待定日/聚合视图 —— 它们和目录选中不会同时存在
      useNotesViewsStore.getState().close()
      set({ selectedFolder: path, calendarOpen: false, pendingDay: null, todayOpen: false })
      // 便签目录是卡片墙，不是某一篇。点它时把开着的编辑器让出来
      const sticky = (useSettingsStore.getState().settings?.quickNoteDir ?? '便签').trim()
      if (path !== '' && path === sticky && (get().draft !== null || get().currentId !== null)) {
        void get().leave()
      }
    },

    openCalendar() {
      useNotesViewsStore.getState().close()
      const today = todayDate(new Date())
      const todayMonth = today.slice(0, 7)
      const month = get().calendarMonth === '' ? todayMonth : get().calendarMonth
      const kept = get().calendarSelected
      // 首次打开选中今天;之后保留用户选的那天,切过月就等用户再选
      const selected = kept !== '' && kept.slice(0, 7) === month ? kept : month === todayMonth ? today : ''
      set({
        calendarOpen: true,
        todayOpen: false,
        calendarMonth: month,
        calendarSelected: selected,
        selectedFolder: '',
        pendingDay: null
      })
      // 先把开着的笔记交给后台保存;日历分支会立刻渲染,首帧用草稿覆盖,不等保存
      if (get().draft !== null || get().currentId !== null) void get().leave()
    },

    closeCalendar() {
      set({ calendarOpen: false })
    },

    openToday() {
      useNotesViewsStore.getState().close()
      set({
        todayOpen: true,
        calendarOpen: false,
        pendingDay: null,
        selectedFolder: ''
      })
      // 与日历同序:先让开着的笔记在后台保存,今日页立刻渲染
      if (get().draft !== null || get().currentId !== null) void get().leave()
    },

    closeToday() {
      set({ todayOpen: false })
    },

    setCalendarMonth(month) {
      set({ calendarMonth: month, calendarSelected: '' })
    },

    selectCalendarDay(date) {
      set({ calendarSelected: date })
    },

    openPendingDay(date) {
      useNotesViewsStore.getState().close()
      set({ pendingDay: date, calendarOpen: false, todayOpen: false, selectedFolder: '' })
      // 无条件 leave:除了保存旧草稿,它还会 ++openSeq 作废挂起的 open ——
      // 否则上一篇读盘晚到会把待定视图盖掉。leave() 本身不清 pendingDay。
      void get().leave()
    },

    clearPendingDay() {
      set({ pendingDay: null })
    },

    async remove(id) {
      // 开着的笔记直接用草稿里的 revision;没开着的先读一次拿 revision
      // (rail 的删除按钮删的往往不是当前打开的那篇)
      const cur = get().currentId === id ? get().draft : null
      let revision = cur?.revision
      if (revision === undefined) {
        const note = await dataSource().notes.read(id)
        if (!note) {
          await reload()
          return
        }
        revision = note.revision
      }
      try {
        const out = await dataSource().notes.remove({ id, expectedRevision: revision })
        if (!out.ok) {
          if (out.kind === 'conflict') {
            set({ conflict: out.latest })
            showToast(t()('toast.noteConflict'), '#fbbf24', 'fa-triangle-exclamation')
            return
          }
          showToast(out.message, '#f87171', 'fa-circle-exclamation')
          return
        }
        if (get().currentId === id) {
          clearTimer()
          set({ currentId: null, draft: null, dirty: false, conflict: null, externalChanged: false })
        }
        await reload()
        showToast(t()('toast.noteDeleted'), '#4ade80', 'fa-trash-can')
      } catch (err) {
        showToast(cleanIpcErrorMessage(err), '#f87171', 'fa-circle-exclamation')
      }
    },

    async syncFileName() {
      // 连点两篇时两条后台链可能同时走到这里:复用同一个改名,避免第二次必然撞 revision
      if (syncInFlight !== null) {
        await syncInFlight
        return
      }
      const run = (async (): Promise<void> => {
        const d = get().draft
        if (!d || d.title.trim() === '') return
        // 标题算出来的文件名与当前文件名一致 → 什么都不用做(省掉一次无谓的写盘与 mtime 变动)
        if (slugifyNoteTitle(d.title) === baseNameOf(d.id)) return
        if (!(await flushOpenCanvas())) return
        try {
          let out = await dataSource().notes.rename({
            id: d.id,
            title: d.title,
            expectedRevision: d.revision
          })
          if (!out.ok && out.kind === 'name-taken') {
            // 已经切走:不弹「保留两者」,保留旧文件名,下次打开该篇再同步
            if (get().draft?.id !== d.id) return
            if (!(await askNameClash(out.suggested ?? d.title))) return
            out = await dataSource().notes.rename({
              id: d.id,
              title: d.title,
              expectedRevision: d.revision,
              onConflict: 'auto-rename'
            })
          }
          if (!out.ok) {
            // 改名失败不该打断编辑:冲突就出横幅,其余情况静默留着旧文件名
            if (out.kind === 'conflict' && get().draft?.id === d.id) set({ conflict: out.latest })
            return
          }
          if (!('note' in out)) return
          if (get().draft?.id !== d.id) {
            // 文件已经改名,但用户已经切到别的笔记:草稿一个字都不能动,只让列表跟上新 id
            await reload()
            await reloadRetargeted(out.retargeted)
            return
          }
          set({
            currentId: out.note.id,
            draft: draftOf(out.note, d.unclosed),
            dirty: false,
            conflict: null,
            externalChanged: false
          })
          await reload()
          await reloadRetargeted(out.retargeted)
          if (out.note.title !== d.title.trim()) {
            showToast(
              t()('toast.noteMovedRenamed').replace('{NAME}', out.note.title),
              '#fbbf24',
              'fa-triangle-exclamation'
            )
          }
        } catch (err) {
          showToast(cleanIpcErrorMessage(err), '#f87171', 'fa-circle-exclamation')
        }
      })()
      syncInFlight = run
      try {
        await run
      } finally {
        if (syncInFlight === run) syncInFlight = null
      }
    },

    async moveNote(id, parent, kind) {
      if (get().moving) return
      // 上一次的落地信息如果还在,这次失败会让目录树再飞一遍。先清掉,成功时再写。
      set({ moving: true, moveLand: null })
      try {
        // 被移的就是打开中的那份(或它的父目录):先等在飞的保存落盘。
        // 不落的话,缓冲里还没写出去的字会写到旧路径,等于丢在原处。
        const d = get().draft
        const openFile = useFilesStore.getState().file
        const movesNote = d !== null && (d.id === id || d.id.startsWith(`${id}/`))
        const movesFile = openFile !== null && (openFile.path === id || openFile.path.startsWith(`${id}/`))
        if (movesNote) await get().flush()
        if (movesFile) await useFilesStore.getState().flush()
        // 被移的是别的条目时,打开中的白板仍可能引用它 → 也要先把白板缓冲落盘
        if (!(await flushOpenCanvas())) return

        const out = await dataSource().notes.move({ id, parent, kind })
        if (!out.ok) {
          showToast(out.message, '#f87171', 'fa-circle-exclamation')
          return
        }
        // 置顶按路径走:文件移动用服务端返回的新路径(撞名会加序号),目录移动换前缀。
        if (kind === 'file') {
          applyPinnedOrder(
            remapPinnedToken(get().pinnedOrder, 'file', id, out.file?.path ?? out.id)
          )
        } else if (kind === 'folder') {
          // 目录里的笔记 id 和文件路径都换前缀,顺序保持原位
          applyPinnedOrder(remapPinnedTokenFolder(get().pinnedOrder, id, out.id))
        } else {
          applyPinnedOrder(remapPinnedToken(get().pinnedOrder, 'note', id, out.id))
        }
        // 打开中的笔记(或它所在的目录)被移动了 → id 前缀跟着换,否则下次保存会 not-found
        const freshDraft = get().draft
        if (freshDraft !== null && (freshDraft.id === id || freshDraft.id.startsWith(`${id}/`))) {
          const moved = `${out.id}${freshDraft.id.slice(id.length)}`
          set({ currentId: moved, draft: { ...freshDraft, id: moved } })
          // 撞名时服务端会连 frontmatter 的 title 一起改。草稿不同步的话,
          // 下次标题失焦 syncFileName 会认为「标题与文件名不符」而把文件改回去 —— 又撞名,
          // 于是陷入连锁重命名。所以这里必须从磁盘重读一遍。
          if (out.renamed !== undefined) {
            const fresh = await dataSource().notes.read(moved)
            if (fresh !== null) {
              set({ draft: { ...draftOf(fresh), unclosed: freshDraft.unclosed }, dirty: false })
            }
          }
        }
        // 打开中的文件(或它所在的目录)跟着换路径。元信息用服务端带回的,
        // 渲染层不自己拼;目录移动时只知道新前缀,要再 stat 一次。
        const fileNow = useFilesStore.getState().file
        if (fileNow !== null && (fileNow.path === id || fileNow.path.startsWith(`${id}/`))) {
          const nextPath = `${out.id}${fileNow.path.slice(id.length)}`
          const stat =
            out.file !== undefined && out.file.path === nextPath
              ? out.file
              : await dataSource().notes.statFile(nextPath)
          if (stat !== null) useFilesStore.getState().repath(fileNow.path, stat)
        }
        // 白板里的引用被主进程改写过了 → 这块还开着就重读场景
        await reloadRetargeted(out.retargeted)
        // 展开状态和选中目录按前缀一起换。
        // 再展开目标所在的每一层(不含被移项自己),折叠着的目标移完也看得见。
        const expanded = new Set<string>()
        for (const path of get().expanded) {
          if (path === id || path.startsWith(`${id}/`)) expanded.add(`${out.id}${path.slice(id.length)}`)
          else expanded.add(path)
        }
        for (const a of ancestorsOf(joinNoteId(parent, baseNameOf(out.id)))) expanded.add(a)
        const selected = get().selectedFolder
        const selectedFolder =
          selected === id || selected.startsWith(`${id}/`)
            ? `${out.id}${selected.slice(id.length)}`
            : selected
        persistExpanded(expanded)
        set({ expanded, selectedFolder })
        // 新行和落地信息必须同一次提交。分开写的话,新行会先出现一帧再飞。
        await reload({ moveLand: { fromId: id, toId: out.id, kind } })
        // 目标已有同名项 → 服务端不会覆盖,而是加序号;这件事必须说出来,
        // 否则用户会以为文件没动(名字变了却不吭声是最难排查的一类)
        if (out.renamed !== undefined) {
          showToast(
            t()('toast.noteMovedRenamed').replace('{NAME}', out.renamed.to),
            '#fbbf24',
            'fa-triangle-exclamation'
          )
          return
        }
        showToast(t()('toast.noteMoved'), '#4ade80', 'fa-folder-tree')
      } catch (err) {
        showToast(cleanIpcErrorMessage(err), '#f87171', 'fa-circle-exclamation')
      } finally {
        set({ moving: false })
      }
    },

    clearMoveLand() {
      if (get().moveLand !== null) set({ moveLand: null })
    },

    async renameNote(id, title) {
      try {
        if (!(await flushOpenCanvas())) return
        const note = await dataSource().notes.read(id)
        if (!note) {
          await reload()
          return
        }
        let out = await dataSource().notes.rename({ id, title, expectedRevision: note.revision })
        if (!out.ok && out.kind === 'name-taken') {
          if (!(await askNameClash(out.suggested ?? title))) return // 用户取消 → 保持原名
          out = await dataSource().notes.rename({
            id,
            title,
            expectedRevision: note.revision,
            onConflict: 'auto-rename'
          })
        }
        if (!out.ok) {
          if (out.kind === 'conflict') set({ conflict: out.latest })
          else showToast(out.message, '#f87171', 'fa-circle-exclamation')
          return
        }
        if (!('note' in out)) return
        const next = out.note
        // 置顶顺序按 id 记:改名换了 id,把这一条原位换掉(等 reload 处理会被补到末尾)
        applyPinnedOrder(remapPinnedToken(get().pinnedOrder, 'note', id, next.id))
        // 打开中的就是这篇 → 草稿跟着换成新 id / 新标题(否则下一次保存会 not-found)
        const d = get().draft
        if (d !== null && d.id === id) {
          set({ currentId: next.id, draft: { ...draftOf(next), unclosed: d.unclosed }, dirty: false })
        }
        await reload()
        // 白板里指向这篇笔记的引用已经改好了,打开着的白板要重读场景
        await reloadRetargeted(out.retargeted)
        // 目标名已被占用时服务端会加序号,并把标题一起改成带序号的名字 —— 必须说出来
        if (next.title !== title.trim()) {
          showToast(
            t()('toast.noteMovedRenamed').replace('{NAME}', next.title),
            '#fbbf24',
            'fa-triangle-exclamation'
          )
          return
        }
        showToast(t()('toast.noteRenamed'), '#4ade80', 'fa-check')
      } catch (err) {
        showToast(cleanIpcErrorMessage(err), '#f87171', 'fa-circle-exclamation')
      }
    },

    async convertNoteToFile(id, name) {
      if (get().draft?.id === id) {
        await get().flush()
        const pending = get()
        // 还没落盘(冲突或保存失败)就搬,会把没写下去的正文丢下
        if (pending.draft?.id === id && (pending.dirty || pending.conflict !== null)) return null
      }
      const stat = await get().renameFile(`${id}.md`, name)
      if (stat === null) return null
      if (get().draft?.id === id) set({ dirty: false })
      return stat
    },

    async setPinned(id, pinned) {
      try {
        const note = await dataSource().notes.read(id)
        if (!note) {
          await reload()
          return
        }
        const out = await dataSource().notes.save({
          id,
          body: note.body,
          expectedRevision: note.revision,
          meta: { pinned },
          // 置顶不该把 updated 推到当前时间 —— 否则取消置顶时那篇会突然跳到最前
          touchUpdated: false
        })
        if (!out.ok) {
          if (out.kind === 'conflict') set({ conflict: out.latest })
          else showToast(out.message, '#f87171', 'fa-circle-exclamation')
          return
        }
        const d = get().draft
        if (d !== null && d.id === id && 'note' in out) {
          set({ draft: { ...d, pinned, revision: out.note.revision } })
        }
        // 新置顶放最前、取消置顶就移出混排顺序;必须在 reload 之前写进内存,
        // 否则 reload 会拿着拖动前的旧顺序把这次操作盖回去。
        const token = pinnedToken('note', id)
        applyPinnedOrder(
          pinned
            ? [token, ...get().pinnedOrder.filter((t) => t !== token)]
            : get().pinnedOrder.filter((t) => t !== token)
        )
        await reload()
        showToast(
          t()(pinned ? 'toast.notePinned' : 'toast.noteUnpinned'),
          '#4ade80',
          'fa-thumbtack'
        )
      } catch (err) {
        showToast(cleanIpcErrorMessage(err), '#f87171', 'fa-circle-exclamation')
      }
    },

    setFilePinned(path, pinned) {
      const token = pinnedToken('file', path)
      const current = get().pinnedOrder
      if (current.includes(token) === pinned) return
      if (!get().files.some((f) => f.path === path)) return
      // 新 pin 放最前;之后用户可以在置顶区把笔记和各类文件混排拖动。
      applyPinnedOrder(pinned ? [token, ...current] : current.filter((t) => t !== token))
      showToast(
        t()(pinned ? 'toast.notePinned' : 'toast.noteUnpinned'),
        '#4ade80',
        'fa-thumbtack'
      )
    },

    reorderPinned(kind, id, toIndex) {
      // 纯界面顺序,不写任何文件字节;条目已经不在顺序里就什么也不做。
      applyPinnedOrder(movePinnedFile(get().pinnedOrder, pinnedToken(kind, id), toIndex))
    },

    async saveTreeOrder(folders) {
      // 先改内存,拖完立刻看到新顺序;写盘失败再整表重载,不留下只在这一次会话里的顺序。
      set({ treeOrder: folders })
      try {
        const written = await dataSource().notes.saveOrder(folders)
        set({ treeOrder: written })
      } catch (err) {
        showToast(cleanIpcErrorMessage(err), '#f87171', 'fa-circle-exclamation')
        await reload()
      }
    },

    scheduleSave() {
      if (get().conflict !== null) return // 冲突未决:暂停自动保存,等用户裁决
      clearTimer()
      saveTimer = setTimeout(() => {
        saveTimer = null
        void get().flush()
      }, SAVE_DEBOUNCE_MS)
    },

    async flush() {
      // 已有保存在飞:等它落盘后再判一次 —— 期间用户可能又改了,也可能已经换了笔记。
      // 不能直接 return:否则这次改动就永远没人保存了。
      if (inFlightSave !== null) {
        await inFlightSave
        return get().flush()
      }
      clearTimer()
      const { draft, dirty, conflict, saving } = get()
      if (!draft || !dirty || conflict !== null || saving) return

      const sent = snapshot(draft)
      set({ saving: true })
      const run = (async (): Promise<void> => {
        try {
          const out = await dataSource().notes.save({
            id: draft.id,
            body: draft.body,
            expectedRevision: draft.revision,
            meta: metaOf(draft)
          })

          if (out.ok && 'note' in out) {
            // 保存期间用户又改了 → 回写 revision 但**保持 dirty**,再排一次;
            // 已经切到别的笔记 → 只更新列表,绝不碰当前缓冲(否则会清掉新笔记的 dirty)。
            const cur = get().draft
            const current = cur !== null && cur.id === draft.id
            const stillDirty = current && snapshot(cur) !== sent
            if (current) {
              set({
                draft: {
                  ...cur,
                  revision: out.note.revision,
                  updated: out.note.updated,
                  // 以磁盘回读的结果作新基线:日期可能被规范化,属性可能被截断
                  propertyBase: { ...(out.note.properties ?? {}) },
                  dateBase: out.note.date ?? ''
                },
                dirty: stillDirty,
                savedAt: Date.now(),
                externalChanged: false
              })
            }
            set({ saving: false })
            patchNoteMeta(out.note)
            if (get().query.trim() !== '') await get().setQuery(get().query)
            if (stillDirty) get().scheduleSave()
            else if (!current && get().dirty) get().scheduleSave() // 切走后新笔记又输入了
            return
          }

          if (!out.ok && out.kind === 'conflict') {
            // 暂停自动保存,出横幅让用户选;缓冲一个字都不动。
            // 已经切走时不能把旧笔记的 latest 挂到新笔记的裁决上。
            set({ saving: false })
            if (get().draft?.id === draft.id) set({ conflict: out.latest })
            else showToast(t()('toast.noteConflict'), '#fbbf24', 'fa-triangle-exclamation')
            return
          }

          set({ saving: false })
          if (!out.ok) showToast(out.message, '#f87171', 'fa-circle-exclamation')
        } catch (err) {
          // 失败保持 dirty:绝不静默丢缓冲
          set({ saving: false })
          showToast(cleanIpcErrorMessage(err), '#f87171', 'fa-circle-exclamation')
        }
      })()

      inFlightSave = run
      try {
        await run
      } finally {
        if (inFlightSave === run) inFlightSave = null
      }
    },

    async resolveConflict(choice) {
      const { conflict, draft } = get()
      if (!conflict || !draft) return

      if (choice === 'disk') {
        set({
          draft: { ...draftOf(conflict), unclosed: draft.unclosed },
          dirty: false,
          conflict: null,
          externalChanged: false,
          savedAt: Date.now()
        })
        showToast(t()('toast.noteReloaded'), '#60a5fa', 'fa-rotate')
        return
      }

      // 保留我的版本:以磁盘最新 revision 为基准强制覆盖(写前服务端会立刻重读,窗口极小)
      set({ conflict: null, saving: true })
      try {
        const out = await dataSource().notes.save({
          id: draft.id,
          body: draft.body,
          expectedRevision: conflict.revision,
          force: true,
          meta: metaOf(draft)
        })
        if (out.ok && 'note' in out) {
          set({
            draft: {
              ...draft,
              revision: out.note.revision,
              updated: out.note.updated,
              propertyBase: { ...(out.note.properties ?? {}) },
              dateBase: out.note.date ?? ''
            },
            dirty: false,
            saving: false
          })
          await reload()
          showToast(t()('toast.noteSaved'), '#4ade80', 'fa-circle-check')
          return
        }
        set({ saving: false, dirty: true })
        if (!out.ok) {
          // 强制覆盖仍撞上并发改动(极端窗口)→ 重新出横幅,不静默
          if (out.kind === 'conflict') set({ conflict: out.latest })
          else showToast(out.message, '#f87171', 'fa-circle-exclamation')
        }
      } catch (err) {
        set({ saving: false, dirty: true })
        showToast(cleanIpcErrorMessage(err), '#f87171', 'fa-circle-exclamation')
      }
    },

    async onExternalChange(ids) {
      await reload()
      const { currentId, dirty } = get()
      if (currentId === null || !ids.includes(currentId)) return

      if (dirty) {
        // 本地有未保存的改动 → 只提示,不覆盖缓冲
        set({ externalChanged: true })
        return
      }
      const note = await dataSource().notes.read(currentId)
      if (!note) return
      // 读盘期间可能已经切到别的笔记 / 开始打开新的 / 又输入了:这次回填作废
      if (get().currentId !== currentId || get().openingId !== null || get().dirty) return
      set({
        draft: draftOf(note, get().draft?.unclosed ?? false),
        dirty: false,
        externalChanged: false,
        savedAt: Date.now()
      })
      showToast(t()('toast.noteReloaded'), '#60a5fa', 'fa-rotate')
    },

    async setQuery(q) {
      set({ query: q })
      if (q.trim() === '') {
        set({ searchResults: null })
        return
      }
      try {
        const hits = await dataSource().notes.search(q)
        // 期间用户又改了输入 → 丢弃这次结果,避免旧结果盖住新输入
        if (get().query !== q) return
        set({ searchResults: hits })
      } catch {
        set({ searchResults: [] })
      }
    },

    setPinnedCollapsed(v) {
      lsSet(PINNED_LS_KEY, v ? '1' : '0')
      set({ pinnedCollapsed: v })
    },
    filterByRef(ref) {
      set({ refFilter: ref })
    },
    setTagFilter(tag) {
      set({ tagFilter: tag === null ? null : normalizeTag(tag) })
    },
    setRailCollapsed(v) {
      lsSet(RAIL_LS_KEY, v ? '1' : '0')
      set({ railCollapsed: v })
    },
    setViewMode(m) {
      lsSet(VIEW_MODE_LS_KEY, m)
      set({ viewMode: m })
    },
    setDailyViewMode(m) {
      lsSet(DAILY_VIEW_MODE_LS_KEY, m)
      set({ dailyViewMode: m })
    },
    setSplitRatio(r) {
      set({ splitRatio: Math.min(0.75, Math.max(0.25, r)) })
    },
    toggleScrollSync() {
      const v = !get().scrollSync
      lsSet(SCROLL_SYNC_LS_KEY, v ? '1' : '0')
      set({ scrollSync: v })
    }
  }
})

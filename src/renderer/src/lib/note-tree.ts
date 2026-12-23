// 笔记列表的树与排序(纯函数)。
//
// 目录必须**单独**从 payload 拿:`folders` 是空目录唯一的痕迹 —— 只按笔记 id 反推的话,
// 用户刚建的空目录会在下一次刷新时凭空消失。

import type { NoteFileMeta, NoteMeta } from '@shared/notes'
import { parentOf } from '@shared/notes'

export interface NoteFolderNode {
  /** 显示名(路径最后一段);根节点为空串 */
  name: string
  /** 相对路径;根节点为空串 */
  path: string
  folders: NoteFolderNode[]
  notes: NoteMeta[]
  /** 非 Markdown 文件,按名称排序;根层 assets/ 不会出现在 payload 里 */
  files: NoteFileMeta[]
}

export type NotesSortKey = 'updated' | 'created' | 'title'

/**
 * 排序:**置顶永远在前**,其余按给定键。
 * 置顶如果只在「按更新」下恰好排第一,那它就不是置顶,只是碰巧。
 */
export function sortNotes(list: NoteMeta[], sort: NotesSortKey): NoteMeta[] {
  /**
   * 排序键后面都跟一个**决胜键** `id`。
   *
   * 为什么必须要有:created 只精确到秒,同一秒里建出来的几篇会完全并列;
   * 并列时 JS 的稳定排序会退回「输入顺序」,而输入顺序来自主进程按 mtime 的排序 ——
   * 那个值一保存就变,于是「点一下笔记,列表就重排一次」。
   * 有了决胜键,顺序是彻底确定的,与输入顺序无关。
   */
  const byKey = (a: NoteMeta, b: NoteMeta): number => {
    const tie = a.id.localeCompare(b.id)
    if (sort === 'title') return a.title.localeCompare(b.title, 'zh') || tie
    if (sort === 'created') return b.created.localeCompare(a.created) || tie
    return b.updated.localeCompare(a.updated) || tie
  }
  return [...list].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
    return byKey(a, b)
  })
}

/** 建树:先按 folders 把目录骨架铺出来(含中间层),再把笔记/文件挂到各自的父目录 */
export function buildNoteTree(
  notes: NoteMeta[],
  folders: string[],
  files: NoteFileMeta[] = []
): NoteFolderNode {
  const root: NoteFolderNode = { name: '', path: '', folders: [], notes: [], files: [] }
  const byPath = new Map<string, NoteFolderNode>([['', root]])

  const ensure = (path: string): NoteFolderNode => {
    const hit = byPath.get(path)
    if (hit) return hit
    const node: NoteFolderNode = {
      name: path.slice(path.lastIndexOf('/') + 1),
      path,
      folders: [],
      notes: [],
      files: []
    }
    byPath.set(path, node)
    ensure(parentOf(path)).folders.push(node)
    return node
  }

  for (const f of folders) ensure(f)
  for (const n of notes) ensure(parentOf(n.id)).notes.push(n)
  for (const f of files) ensure(parentOf(f.path)).files.push(f)

  const order = (node: NoteFolderNode): void => {
    node.folders.sort((a, b) => a.name.localeCompare(b.name, 'zh'))
    node.files.sort((a, b) => a.name.localeCompare(b.name, 'zh') || a.path.localeCompare(b.path))
    for (const f of node.folders) order(f)
  }
  order(root)
  return root
}

/** 目录树一层里的一项:子目录、笔记、文件混在同一条顺序里 */
export type TreeLevelEntry =
  | { kind: 'folder'; token: string; folder: NoteFolderNode }
  | { kind: 'note'; token: string; note: NoteMeta }
  | { kind: 'file'; token: string; file: NoteFileMeta }

export function treeToken(kind: 'folder' | 'note' | 'file', id: string): string {
  return `${kind === 'folder' ? 'd' : kind === 'note' ? 'n' : 'f'}:${id}`
}

/**
 * 一层的显示顺序。
 *
 * 没有保存顺序:目录(按名称)、笔记(按传入顺序,调用方已按创建时间排好)、文件(按名称),和以前一样。
 * 有保存顺序:不在顺序里的条目排在最上面(它们之间仍按默认顺序),其余按保存的顺序;
 * 顺序里已经不存在的条目丢掉。便签、日记这类不在树里显示的条目由调用方先过滤掉。
 */
export function orderTreeLevel(
  node: NoteFolderNode,
  saved: readonly string[] | undefined,
  hide: { folder?: (path: string) => boolean; note?: (id: string) => boolean } = {}
): TreeLevelEntry[] {
  const defaults: TreeLevelEntry[] = [
    ...node.folders
      .filter((f) => hide.folder?.(f.path) !== true)
      .map((folder): TreeLevelEntry => ({ kind: 'folder', token: treeToken('folder', folder.path), folder })),
    ...node.notes
      .filter((n) => hide.note?.(n.id) !== true)
      .map((note): TreeLevelEntry => ({ kind: 'note', token: treeToken('note', note.id), note })),
    ...node.files.map((file): TreeLevelEntry => ({ kind: 'file', token: treeToken('file', file.path), file }))
  ]
  if (saved === undefined) return defaults
  const byToken = new Map(defaults.map((e) => [e.token, e]))
  const placed = new Set<string>()
  const ordered: TreeLevelEntry[] = []
  for (const token of saved) {
    const hit = byToken.get(token)
    if (hit === undefined || placed.has(token)) continue
    placed.add(token)
    ordered.push(hit)
  }
  return [...defaults.filter((e) => !placed.has(e.token)), ...ordered]
}

/**
 * 把 token 插到某一层顺序的指定位置。
 * `before` 是要插到它前面的 token;null = 放到末尾。token 原来在这一层里就先拿掉再插。
 */
export function insertTreeToken(level: readonly string[], token: string, before: string | null): string[] {
  const rest = level.filter((t) => t !== token)
  // 插到自己前面等于没动:不要把它甩到末尾
  if (before === token) return [...level]
  if (before === null) return [...rest, token]
  const at = rest.indexOf(before)
  if (at < 0) return [...rest, token]
  return [...rest.slice(0, at), token, ...rest.slice(at)]
}

/** 某个 id 的所有祖先目录(不含自身):`a/b/c` → `['a', 'a/b']` */
export function ancestorsOf(id: string): string[] {
  const out: string[] = []
  let cur = parentOf(id)
  while (cur !== '') {
    out.unshift(cur)
    cur = parentOf(cur)
  }
  return out
}

/** 按路径找节点;找不到返回 null */
export function findFolder(root: NoteFolderNode, path: string): NoteFolderNode | null {
  if (path === '') return root
  const segs = path.split('/')
  let cur: NoteFolderNode | undefined = root
  for (const seg of segs) {
    cur = cur.folders.find((f) => f.name === seg)
    if (!cur) return null
  }
  return cur
}

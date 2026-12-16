// 局部知识图谱:以当前笔记为中心,按 `[[链接]]` 抽 1–2 跳的关系。
//
// 约束(与路线图一致):
//   · 只读 —— 链接来自扫描时已经抽好的 NoteMeta.links,不在正文上另建索引,也不落盘;
//   · 只画**能解析到真实笔记**的边;未解析的链接只计数,不画悬空节点(点了也没地方去);
//   · 入链与出链都算关系 —— 「谁提到我」和「我提到谁」都是导航;
//   · 上限内优先保留 1 跳,2 跳按最近更新排序,避免一篇枢纽笔记把图撑爆。

import { baseNameOf, type NoteMeta } from '@shared/notes'
import { buildWikiIndex, resolveWikiTarget } from '@shared/wikilinks'

/** 一次最多画这么多邻居(不含中心)。再多的折叠为「另有 N 篇」 */
export const NOTE_GRAPH_NODE_MAX = 24

export type NoteGraphRel = 'out' | 'in' | 'both' | 'link'

export interface NoteGraphNode {
  id: string
  title: string
  depth: 1 | 2
  /**
   * 与中心的直接关系。1 跳节点是 out / in / both;
   * 2 跳节点只通过别的笔记连到中心,记作 link。
   */
  rel: NoteGraphRel
}

export interface NoteGraphEdge {
  from: string
  to: string
  /** 这条边是否直接挨着中心(1 跳实线;2 跳虚线) */
  near: boolean
}

export interface NoteGraph {
  center: NoteGraphNode
  nodes: NoteGraphNode[]
  edges: NoteGraphEdge[]
  /** 超过上限、没有画出来的邻居数 */
  hidden: number
  /** 当前笔记里解析不到目标笔记的链接数(别名重复不算,按条计) */
  unresolved: number
}

function titleOf(note: Pick<NoteMeta, 'id' | 'title'>): string {
  return note.title.trim() === '' ? baseNameOf(note.id) : note.title
}

/** 邻接表:源笔记 → 目标笔记。同一对只留一条边。 */
function adjacency(notes: NoteMeta[]): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>()
  if (notes.length === 0) return map
  const index = buildWikiIndex(notes)
  const add = (from: string, to: string): void => {
    if (from === to) return
    let set = map.get(from)
    if (set === undefined) {
      set = new Set()
      map.set(from, set)
    }
    set.add(to)
  }
  for (const note of notes) {
    for (const link of note.links ?? []) {
      const hit = resolveWikiTarget(index, link.target, note.id)
      if (hit !== null) add(note.id, hit.id)
    }
  }
  return map
}

function reverseOf(adj: Map<string, Set<string>>): Map<string, Set<string>> {
  const rev = new Map<string, Set<string>>()
  for (const [from, targets] of adj) {
    for (const to of targets) {
      let set = rev.get(to)
      if (set === undefined) {
        set = new Set()
        rev.set(to, set)
      }
      set.add(from)
    }
  }
  return rev
}

function neighbors(adj: Map<string, Set<string>>, rev: Map<string, Set<string>>, id: string): Set<string> {
  const out = new Set<string>(adj.get(id) ?? [])
  for (const from of rev.get(id) ?? []) out.add(from)
  return out
}

/**
 * 构建局部图。当前笔记不存在时返回 null(调用方据此不渲染)。
 *
 * `hops` 只接受 1 / 2;传别的值按 1 处理,绝不因为外部状态脏了而把整篇预览打挂。
 */
export function buildNoteGraph(
  notes: NoteMeta[],
  currentId: string,
  hops: 1 | 2,
  max = NOTE_GRAPH_NODE_MAX
): NoteGraph | null {
  if (currentId === '') return null
  const byId = new Map(notes.map((note) => [note.id, note]))
  const current = byId.get(currentId)
  if (current === undefined) return null

  const adj = adjacency(notes)
  const rev = reverseOf(adj)
  const limit = Math.max(0, Math.floor(max))

  const direct = neighbors(adj, rev, currentId)
  const directNodes: NoteGraphNode[] = []
  for (const id of direct) {
    const note = byId.get(id)
    if (note === undefined) continue
    const outgoing = adj.get(currentId)?.has(id) === true
    const incoming = rev.get(currentId)?.has(id) === true
    directNodes.push({
      id,
      title: titleOf(note),
      depth: 1,
      rel: outgoing && incoming ? 'both' : outgoing ? 'out' : 'in'
    })
  }

  // 1 跳:出 + 入 优先,再按最近更新(同 collectBacklinks 的时间序),最后用 id 保证稳定
  directNodes.sort((a, b) => {
    const av = byId.get(a.id)?.updated ?? ''
    const bv = byId.get(b.id)?.updated ?? ''
    if (av !== bv) {
      if (av === '') return 1
      if (bv === '') return -1
      return av < bv ? 1 : -1
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })

  const nodes = directNodes.slice(0, limit)
  let hidden = directNodes.length - nodes.length

  if (hops === 2 && nodes.length < limit) {
    const first = new Set(nodes.map((node) => node.id))
    const second: NoteGraphNode[] = []
    const seen = new Set<string>()
    for (const one of nodes) {
      for (const id of neighbors(adj, rev, one.id)) {
        if (id === currentId || first.has(id) || seen.has(id)) continue
        const note = byId.get(id)
        if (note === undefined) continue
        seen.add(id)
        second.push({ id, title: titleOf(note), depth: 2, rel: 'link' })
      }
    }
    second.sort((a, b) => {
      const av = byId.get(a.id)?.updated ?? ''
      const bv = byId.get(b.id)?.updated ?? ''
      if (av !== bv) {
        if (av === '') return 1
        if (bv === '') return -1
        return av < bv ? 1 : -1
      }
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
    })
    const room = limit - nodes.length
    const extra = second.slice(0, room)
    nodes.push(...extra)
    hidden += second.length - extra.length
  }

  const shown = new Set(nodes.map((node) => node.id))
  shown.add(currentId)
  const edges: NoteGraphEdge[] = []
  const edgeSeen = new Set<string>()
  for (const from of shown) {
    for (const to of adj.get(from) ?? []) {
      if (!shown.has(to)) continue
      const key = `${from}\u0000${to}`
      if (edgeSeen.has(key)) continue
      edgeSeen.add(key)
      edges.push({ from, to, near: from === currentId || to === currentId })
    }
  }

  // 未解析计数只看当前笔记:这是用户在这篇里最需要知道「有链接没落地」
  let unresolved = 0
  if ((current.links?.length ?? 0) > 0) {
    const index = buildWikiIndex(notes)
    for (const link of current.links ?? []) {
      if (resolveWikiTarget(index, link.target, current.id) === null) unresolved++
    }
  }

  return {
    center: { id: currentId, title: titleOf(current), depth: 1, rel: 'both' },
    nodes,
    edges,
    hidden,
    unresolved
  }
}

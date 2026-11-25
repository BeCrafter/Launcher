// 反向链接:从列表里反查「谁用 [[…]] 链接到当前笔记」。
//
// 链接只存在 NoteMeta.links(扫库时抽出的出站快照),这里不读正文。
// 目标解析复用 buildWikiIndex / resolveWikiTarget —— 和点击 wikilink 时同一套规则,
// 所以「预览里能点进去的链接」才会出现在这里,改 title / 移动目录后两边一起变。

import type { NoteMeta } from '@shared/notes'
import { buildWikiIndex, resolveWikiTarget } from '@shared/wikilinks'

/** 文末最多列这么多行;计数仍显示真实总数 */
export const BACKLINK_ROW_MAX = 30

export interface BacklinkSource {
  id: string
  title: string
  /** 来源笔记里包含链接的那一行 */
  snippet: string
}

export interface BacklinkListing {
  /** 真实来源篇数(可能大于 sources.length) */
  total: number
  /** 实际渲染的行,最多 BACKLINK_ROW_MAX 条 */
  sources: BacklinkSource[]
}

/**
 * 返回链接到 `currentId` 的来源笔记(一篇来源只出一行,取第一条命中的摘要)。
 * 指向自己、未解析、指向别篇的都不算。
 */
export function collectBacklinks(notes: NoteMeta[], currentId: string): BacklinkListing {
  if (currentId === '') return { total: 0, sources: [] }
  const index = buildWikiIndex(notes)
  const hits: Array<{ note: NoteMeta; snippet: string }> = []
  for (const note of notes) {
    if (note.id === currentId) continue
    const links = note.links
    if (links === undefined || links.length === 0) continue
    // 同一篇里可能有多条指向本文的链接(不同写法),只取第一条命中的摘要
    const hit = links.find(
      (link) => resolveWikiTarget(index, link.target, note.id)?.id === currentId
    )
    if (hit === undefined) continue
    hits.push({ note, snippet: hit.snippet })
  }
  hits.sort((a, b) => {
    // updated 是 ISO 本地时间,字符串序即时间序;没有 updated 的排最后,再按 id 保证稳定
    const av = a.note.updated
    const bv = b.note.updated
    if (av !== bv) {
      if (av === '') return 1
      if (bv === '') return -1
      return av < bv ? 1 : -1
    }
    return a.note.id < b.note.id ? -1 : a.note.id > b.note.id ? 1 : 0
  })
  return {
    total: hits.length,
    sources: hits.slice(0, BACKLINK_ROW_MAX).map(({ note, snippet }) => ({
      id: note.id,
      title: note.title === '' ? note.id : note.title,
      snippet
    }))
  }
}

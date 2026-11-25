// 预览文末的「链接到这篇」。
//
// 只做展示:来源由 collectBacklinks 从列表里反查得到,点击复用笔记 store 的 open
// (它会先保存当前笔记再切换)。没有来源时整块不出现,不给空状态占位。

import type { ReactElement } from 'react'
import { useT } from '../../hooks/useT'
import type { BacklinkListing } from '../../lib/note-backlinks'

export function NoteBacklinks({
  listing,
  onOpen
}: {
  listing: BacklinkListing
  onOpen: (id: string) => void
}): ReactElement | null {
  const t = useT()
  const { total, sources } = listing
  if (total === 0) return null
  return (
    <section
      className="note-backlinks"
      data-note-backlinks=""
      aria-label={t('notes.backlinks.title')}
    >
      <div className="note-backlinks-head">
        <span>{t('notes.backlinks.title')}</span>
        <b>{total}</b>
      </div>
      <ul className="note-backlinks-list">
        {sources.map((source) => (
          <li key={source.id}>
            <button
              type="button"
              className="note-backlink"
              data-backlink={source.id}
              title={t('notes.backlinks.open')}
              onClick={() => onOpen(source.id)}
            >
              <span className="note-backlink-arr" aria-hidden="true">
                ↗
              </span>
              <span className="note-backlink-title">{source.title}</span>
              <small className="note-backlink-snippet">{source.snippet}</small>
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

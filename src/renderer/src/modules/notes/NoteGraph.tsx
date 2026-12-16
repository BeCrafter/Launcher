// 预览文末的「关系图」:当前笔记周围 1–2 跳的 [[链接]] 导航。
//
// 为什么放在正文末尾而不是再开一个面板:关系图是「读完这一篇之后想去哪」,
// 和反向链接是同一类收尾动作;自动出现、不占编辑宽度,也不需要新的开关。
// 没有可去的邻居时整块不出现(与 NoteBacklinks 的约定一致)。

import { useMemo, useState, type KeyboardEvent } from 'react'
import type { NoteMeta } from '@shared/notes'
import { useT } from '../../hooks/useT'
import { buildNoteGraph, type NoteGraphNode } from '../../lib/note-graph'

const VIEW_W = 760
const VIEW_H = 380
const CX = VIEW_W / 2
const CY = VIEW_H / 2
const RING_1 = 104
const RING_2 = 158
const LABEL_MAX = 12

function shortTitle(title: string): string {
  const chars = Array.from(title)
  return chars.length <= LABEL_MAX ? title : `${chars.slice(0, LABEL_MAX - 1).join('')}…`
}

interface Placed extends NoteGraphNode {
  x: number
  y: number
  angle: number
}

/** 确定性环布局:1 跳内环、2 跳外环,从正上方顺时针排。同样的输入永远得到同一张图。 */
function placeNodes(nodes: NoteGraphNode[]): Placed[] {
  const one = nodes.filter((node) => node.depth === 1)
  const two = nodes.filter((node) => node.depth === 2)
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const out: Placed[] = []
  for (const [ring, radius] of [
    [one, RING_1],
    [two, RING_2]
  ] as const) {
    ring.forEach((node, index) => {
      const angle = -Math.PI / 2 + (index * Math.PI * 2) / Math.max(1, ring.length)
      out.push({
        ...byId.get(node.id)!,
        x: CX + Math.cos(angle) * radius,
        y: CY + Math.sin(angle) * radius,
        angle
      })
    })
  }
  return out
}

function labelAnchor(angle: number): 'start' | 'middle' | 'end' {
  const dx = Math.cos(angle)
  if (dx > 0.25) return 'start'
  if (dx < -0.25) return 'end'
  return 'middle'
}

function labelOffset(angle: number): { dx: number; dy: number } {
  const anchor = labelAnchor(angle)
  const dx = anchor === 'start' ? 13 : anchor === 'end' ? -13 : 0
  const dy = anchor === 'middle' ? (Math.sin(angle) > 0 ? 17 : -17) : 0
  return { dx, dy }
}

export function NoteGraph({
  notes,
  currentId,
  onOpen
}: {
  notes: NoteMeta[]
  currentId: string
  onOpen: (id: string) => void
}): React.JSX.Element | null {
  const t = useT()
  const [hops, setHops] = useState<1 | 2>(1)
  const graph = useMemo(() => buildNoteGraph(notes, currentId, hops), [notes, currentId, hops])

  const placed = useMemo(() => (graph === null ? [] : placeNodes(graph.nodes)), [graph])
  const center = graph?.center ?? null
  if (graph === null || center === null || graph.nodes.length === 0) return null

  const byId = new Map(placed.map((node) => [node.id, node]))
  const centerById = new Map([[center.id, { x: CX, y: CY }]])

  const activate = (id: string): void => {
    onOpen(id)
  }

  const onKeyDown = (event: KeyboardEvent<SVGGElement>, id: string): void => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    activate(id)
  }

  return (
    <section
      className="note-graph"
      data-note-graph=""
      data-hops={hops}
      aria-label={t('notes.graph.title')}
    >
      <div className="note-graph-head">
        <span className="note-graph-title">{t('notes.graph.title')}</span>
        <b className="note-graph-count">{graph.nodes.length}</b>
        <div className="note-graph-hops" role="group" aria-label={t('notes.graph.hopsLabel')}>
          {([1, 2] as const).map((n) => (
            <button
              key={n}
              type="button"
              data-graph-hops={n}
              aria-pressed={hops === n}
              onClick={() => setHops(n)}
            >
              {t(n === 1 ? 'notes.graph.hop1' : 'notes.graph.hop2')}
            </button>
          ))}
        </div>
      </div>

      <div className="note-graph-canvas">
        <svg
          className="note-graph-svg"
          viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
          role="group"
          aria-label={t('notes.graph.canvas').replace('{NAME}', center.title)}
        >
          <g className="note-graph-edges" aria-hidden="true">
            {graph.edges.map((edge) => {
              const from = edge.from === center.id ? centerById.get(edge.from) : byId.get(edge.from)
              const to = edge.to === center.id ? centerById.get(edge.to) : byId.get(edge.to)
              if (from === undefined || to === undefined) return null
              return (
                <line
                  key={`${edge.from}->${edge.to}`}
                  x1={from.x}
                  y1={from.y}
                  x2={to.x}
                  y2={to.y}
                  className={edge.near ? 'note-graph-edge near' : 'note-graph-edge far'}
                  data-graph-edge={`${edge.from}->${edge.to}`}
                />
              )
            })}
          </g>

          <g className="note-graph-center" data-graph-center={center.id}>
            <circle cx={CX} cy={CY} r={15} />
            <text x={CX} y={CY} textAnchor="middle" dominantBaseline="middle">
              {shortTitle(center.title)}
            </text>
            <title>{center.title}</title>
          </g>

          {placed.map((node) => {
            const anchor = labelAnchor(node.angle)
            const offset = labelOffset(node.angle)
            return (
              <g
                key={node.id}
                className={`note-graph-node depth-${node.depth} rel-${node.rel}`}
                data-graph-node={node.id}
                data-depth={node.depth}
                data-rel={node.rel}
                role="button"
                tabIndex={0}
                aria-label={t('notes.graph.open').replace('{NAME}', node.title)}
                onClick={() => activate(node.id)}
                onKeyDown={(event) => onKeyDown(event, node.id)}
              >
                <circle cx={node.x} cy={node.y} r={node.depth === 1 ? 9 : 7} />
                <text
                  x={node.x + offset.dx}
                  y={node.y + offset.dy}
                  textAnchor={anchor}
                  dominantBaseline="middle"
                >
                  {shortTitle(node.title)}
                </text>
                <title>{node.title}</title>
              </g>
            )
          })}
        </svg>
      </div>

      <div className="note-graph-foot">
        <span>{t('notes.graph.hint')}</span>
        {graph.hidden > 0 && (
          <span className="note-graph-more" data-graph-hidden>
            {t('notes.graph.hidden').replace('{N}', String(graph.hidden))}
          </span>
        )}
        {graph.unresolved > 0 && (
          <span className="note-graph-more" data-graph-unresolved>
            {t('notes.graph.unresolved').replace('{N}', String(graph.unresolved))}
          </span>
        )}
      </div>
    </section>
  )
}

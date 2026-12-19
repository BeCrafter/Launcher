// 便签目录的聚合页。卡片只读:标题加正文走主窗口的预览渲染,这一页只排序和置顶。
// 改正文只有「钉到桌面」,打开置顶小窗。这一页的置顶是卡片顺序,记在本机,不写进文件,
// 也不复用左栏的 note.pinned。小窗还在桌面上的那几张临时排到最前,并标成已钉,收起后回到原位。

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { IPC_EVENTS, isQuickNoteId } from '@shared/ipc'
import type { Note, NoteMeta } from '@shared/notes'
import { useT } from '../../hooks/useT'
import { highlightCodeNodes } from '../../lib/code-highlight'
import { renderMarkdown } from '../../lib/markdown'
import { resolvePreviewSrc } from '../../lib/note-asset'
import { quickNoteDisplayTitle } from '../../lib/quick-note-live'
import {
  desktopFirst,
  EMPTY_STICKY_ORDER,
  clampStickyViewport,
  orderStickyIds,
  packStickyColumns,
  retainStickyMounted,
  stickySlotsInView,
  toggleStickyPin,
  type StickyPack,
  type StickyWallOrder
} from '../../lib/sticky-wall'
import { confirmDangerous } from '../../lib/elevation'
import { showToast } from '../../lib/utils'
import { useNotesStore } from '../../state/notes-store'
import { MathBlock } from './MathBlock'
import { MermaidBlock } from './MermaidBlock'

const ORDER_KEY = 'launcherStickyWallOrder'
const DRAG_THRESHOLD = 4
const MOVE_MS = 180
const LEAVE_MS = 160
const EASE = 'cubic-bezier(0.2, 0.7, 0.3, 1)'
/** 一次只量这么多张还没量过的卡片，避免打开墙就把所有正文都画出来 */
const MEASURE_BATCH = 12
/** 还没量到高度时先占这么高，量完再让给真正的高度 */
const PLACEHOLDER_HEIGHT = 160

function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index])
}

function readIdList(payload: unknown): string[] | null {
  if (!Array.isArray(payload)) return null
  return payload.filter((id): id is string => typeof id === 'string')
}

/** 拖拽只改同一组里的相对顺序。桌面临时抽到前面的位置不写回保存的顺序 */
function rewriteGroup(group: readonly string[], visual: readonly string[], onDesktop: (id: string) => boolean): string[] {
  const next = group.slice()
  const want = new Set(group)
  for (const desktop of [true, false]) {
    const slots: number[] = []
    group.forEach((id, index) => {
      if (onDesktop(id) === desktop) slots.push(index)
    })
    const order = visual.filter((id) => want.has(id) && onDesktop(id) === desktop)
    if (order.length !== slots.length) return group.slice()
    slots.forEach((slot, index) => {
      next[slot] = order[index]
    })
  }
  return next
}

/** 从当前顺序里挪一张。toIndex 是挪走之前的下标，等于长度表示末尾 */
function reorderIds(ids: readonly string[], fromId: string, toIndex: number): string[] | null {
  const from = ids.indexOf(fromId)
  if (from < 0 || toIndex < 0 || toIndex > ids.length || toIndex === from || toIndex === from + 1) return null
  const next = ids.slice()
  const [moved] = next.splice(from, 1)
  next.splice(toIndex > from ? toIndex - 1 : toIndex, 0, moved)
  return next
}

interface Card {
  id: string
  title: string
  body: string
}

function readOrders(): Record<string, StickyWallOrder> {
  try {
    const raw = localStorage.getItem(ORDER_KEY)
    if (raw === null) return {}
    const parsed = JSON.parse(raw) as unknown
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {}
    const out: Record<string, StickyWallOrder> = {}
    for (const [dir, value] of Object.entries(parsed)) {
      if (typeof value !== 'object' || value === null) continue
      const row = value as { pinned?: unknown; rest?: unknown }
      out[dir] = {
        pinned: Array.isArray(row.pinned) ? row.pinned.filter((id): id is string => typeof id === 'string') : [],
        rest: Array.isArray(row.rest) ? row.rest.filter((id): id is string => typeof id === 'string') : []
      }
    }
    return out
  } catch {
    return {}
  }
}

function writeOrder(dir: string, order: StickyWallOrder): void {
  try {
    const map = readOrders()
    if (order.pinned.length === 0 && order.rest.length === 0) delete map[dir]
    else map[dir] = order
    localStorage.setItem(ORDER_KEY, JSON.stringify(map))
  } catch {
    /* 记不住顺序不是错误 */
  }
}

export function StickyWall({ dir }: { dir: string }): React.JSX.Element {
  const t = useT()
  const notesDir = useNotesStore((s) => s.dir)
  const notes = useNotesStore((s) => s.notes)
  const stickies = useMemo(
    () => notes.filter((note) => isQuickNoteId(note.id, dir) && !note.tooLarge && !note.opaque),
    [notes, dir]
  )
  const [order, setOrder] = useState<StickyWallOrder>(() => readOrders()[notesDir] ?? EMPTY_STICKY_ORDER)
  const [bodies, setBodies] = useState<Map<string, Card>>(new Map())
  const [drop, setDrop] = useState<{ id: string; place: 'before' | 'after' } | null>(null)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [leavingId, setLeavingId] = useState<string | null>(null)
  /** 拖拽过程中的预览顺序。松手才写进 order，Escape 丢掉 */
  const [preview, setPreview] = useState<string[] | null>(null)
  /** 小窗此刻还在桌面上的笔记。只影响这一页的顺序和标识，不写进 order */
  const [desktopIds, setDesktopIds] = useState<readonly string[]>([])
  /** 量过的卡片高度。没量过的先按占位高度排，量完再收紧 */
  const [heights, setHeights] = useState<ReadonlyMap<string, number>>(() => new Map())
  /** 已经滚到附近、可以画出来的卡片。往下滚过之后，往回滚不拆掉 */
  const [mounted, setMounted] = useState<ReadonlySet<string>>(() => new Set())
  /** 只在 scrollTop 离开 0 之后才只增不减。打开时容器会先被内容撑高，那时多挂的要能卸掉 */
  const scrolledRef = useRef(false)
  const wallRef = useRef<HTMLDivElement | null>(null)
  const measureRef = useRef<HTMLDivElement | null>(null)
  const rectsRef = useRef<Map<string, { left: number; top: number }> | null>(null)
  const seenRef = useRef<Set<string>>(new Set())
  const removeNote = useNotesStore((s) => s.remove)

  useEffect(() => {
    setOrder(readOrders()[notesDir] ?? EMPTY_STICKY_ORDER)
  }, [notesDir])

  useEffect(() => {
    let alive = true
    void window.launcher.quickNote.openIds().then((ids) => {
      if (alive) setDesktopIds(ids)
    })
    const off = window.launcher.onEvent(IPC_EVENTS.quickNoteDesktop, (payload) => {
      const ids = readIdList(payload)
      if (ids !== null) setDesktopIds(ids)
    })
    return () => {
      alive = false
      off()
    }
  }, [])

  useEffect(() => {
    let alive = true
    const ids = stickies.map((note) => note.id)
    void Promise.all(ids.map((id) => window.launcher.notes.read(id))).then((read) => {
      if (!alive) return
      const next = new Map<string, Card>()
      read.forEach((note, index) => {
        if (note === null) return
        next.set(ids[index], cardOf(note))
      })
      setBodies(next)
    })
    return () => {
      alive = false
    }
  }, [stickies])

  const ordered = useMemo(() => {
    const byId = new Map(stickies.map((note) => [note.id, note]))
    return orderStickyIds(
      stickies.map((note) => note.id),
      order
    )
      .map((id) => byId.get(id))
      .filter((note): note is NoteMeta => note !== undefined)
  }, [stickies, order])

  const shown = useMemo(() => {
    const byId = new Map(ordered.map((note) => [note.id, note]))
    const base = preview ?? ordered.map((note) => note.id)
    return desktopFirst(base, desktopIds)
      .map((id) => byId.get(id))
      .filter((note): note is NoteMeta => note !== undefined)
  }, [ordered, preview, desktopIds])

  const shownKey = shown.map((note) => note.id).join('\n')
  const [pack, setPack] = useState<StickyPack | null>(null)

  const measurePending = useCallback((): void => {
    const box = measureRef.current
    if (box === null) return
    const found = new Map<string, number>()
    box.querySelectorAll<HTMLElement>('[data-sticky-measure]').forEach((el) => {
      const id = el.dataset.stickyMeasure
      if (id === undefined) return
      const height = el.offsetHeight
      if (height > 0) found.set(id, height)
    })
    if (found.size === 0) return
    setHeights((current) => {
      let changed = false
      const next = new Map(current)
      for (const [id, height] of found) {
        if (next.get(id) !== height) {
          next.set(id, height)
          changed = true
        }
      }
      return changed ? next : current
    })
  }, [])

  useLayoutEffect(() => {
    const wall = wallRef.current
    if (wall === null || shown.length === 0) {
      setPack(null)
      return
    }
    const width = wall.clientWidth
    const next = packStickyColumns(
      width,
      shown.map((note) => heights.get(note.id) ?? PLACEHOLDER_HEIGHT)
    )
    setPack((current) => (samePack(current, next) ? current : next))
    measurePending()
  }, [shownKey, heights, measurePending, shown])

  useEffect(() => {
    const wall = wallRef.current
    const host = wall?.closest('.sticky-wall-host')
    if (wall === null || !(host instanceof HTMLElement)) return
    const reveal = (): void => {
      if (pack === null) return
      if (host.scrollTop > 0) scrolledRef.current = true
      const parent = host.parentElement
      const view = clampStickyViewport(
        host.clientHeight > 0 ? host.clientHeight : host.getBoundingClientRect().height,
        parent instanceof HTMLElement ? parent.clientHeight : 0,
        window.innerHeight
      )
      const indexes = stickySlotsInView(
        pack.slots.map((slot) => slot.top),
        shown.map((note) => heights.has(note.id)),
        host.scrollTop,
        view
      )
      const fresh = indexes.map((index) => shown[index]?.id).filter((id): id is string => id !== undefined)
      if (fresh.length === 0) return
      const pinned = scrolledRef.current
      setMounted((current) => {
        const next = retainStickyMounted([...current], fresh, pinned)
        if (next.length === current.size && next.every((id) => current.has(id))) return current
        return new Set(next)
      })
    }
    reveal()
    host.addEventListener('scroll', reveal, { passive: true })
    const observer = new ResizeObserver(reveal)
    observer.observe(host)
    return () => {
      host.removeEventListener('scroll', reveal)
      observer.disconnect()
    }
  }, [shown, pack, heights])

  useLayoutEffect(() => {
    const wall = wallRef.current
    if (wall === null || pack === null) return
    const prev = rectsRef.current
    const reduce = prefersReducedMotion()
    if (prev !== null && !reduce) {
      wall.querySelectorAll<HTMLElement>('[data-sticky-card]').forEach((el) => {
        const id = el.dataset.stickyCard ?? ''
        const first = prev.get(id)
        if (first === undefined) return
        const last = { left: el.offsetLeft, top: el.offsetTop }
        const dx = first.left - last.left
        const dy = first.top - last.top
        if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return
        el.animate(
          [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }],
          { duration: MOVE_MS, easing: EASE }
        )
      })
    }
    wall.querySelectorAll<HTMLElement>('[data-sticky-card]').forEach((el) => {
      const id = el.dataset.stickyCard ?? ''
      if (seenRef.current.has(id) || reduce) return
      seenRef.current.add(id)
      el.animate(
        [
          { opacity: 0, transform: 'scale(0.96)' },
          { opacity: 1, transform: 'none' }
        ],
        { duration: MOVE_MS, easing: EASE }
      )
    })
    const next = new Map<string, { left: number; top: number }>()
    wall.querySelectorAll<HTMLElement>('[data-sticky-card]').forEach((el) => {
      const id = el.dataset.stickyCard
      if (id !== undefined) next.set(id, { left: el.offsetLeft, top: el.offsetTop })
    })
    rectsRef.current = next
    // mounted 也要进依赖:滚动后才挂上的卡片不会改 shown/pack,
    // 不在这里再跑一遍,它出现时就没有淡入
  }, [shownKey, pack, mounted])

  // 打开时先按占位高度挂了一批,量完真实高度又卸掉一部分。seenRef 要跟着卸:
  // 否则这些卡片真正滚出来时被当成「已经淡入过」,出现时是硬切出来的
  useEffect(() => {
    for (const id of [...seenRef.current]) {
      if (!mounted.has(id)) seenRef.current.delete(id)
    }
  }, [mounted])

  const unmeasured = shown
    .filter((note) => bodies.has(note.id) && !heights.has(note.id))
    .slice(0, MEASURE_BATCH)
  const unmeasuredKey = unmeasured.map((note) => note.id).join('\n')

  useEffect(() => {
    const wall = wallRef.current
    if (wall === null) return
    const observer = new ResizeObserver((entries) => {
      const found = new Map<string, number>()
      for (const entry of entries) {
        const el = entry.target
        if (!(el instanceof HTMLElement)) continue
        const id = el.dataset.stickyCard ?? el.dataset.stickyMeasure
        if (id === undefined) continue
        // 入场动画只动 transform,不影响布局尺寸,首轮回调也要收下:
        // 测量节点和真实卡片差几像素时,靠它把高度纠正回来
        const height = el.offsetHeight
        if (height > 0) found.set(id, height)
      }
      if (found.size === 0) return
      setHeights((current) => {
        let changed = false
        const next = new Map(current)
        for (const [id, height] of found) {
          if (Math.abs((next.get(id) ?? 0) - height) < 1) continue
          next.set(id, height)
          changed = true
        }
        return changed ? next : current
      })
    })
    wall.querySelectorAll<HTMLElement>('[data-sticky-card]').forEach((el) => observer.observe(el))
    // 测量节点里的卡片也要看:图片、图表异步撑高时,卡片挂载之前就能拿到新高度
    measureRef.current
      ?.querySelectorAll<HTMLElement>('[data-sticky-measure]')
      .forEach((el) => observer.observe(el))
    return () => observer.disconnect()
  }, [shownKey, mounted, unmeasuredKey])

  const commit = useCallback(
    (next: StickyWallOrder) => {
      setOrder(next)
      writeOrder(notesDir, next)
    },
    [notesDir]
  )

  const onPointerDown = (event: React.PointerEvent<HTMLElement>, id: string): void => {
    if (event.button !== 0 || !event.isPrimary || event.pointerType === 'touch') return
    if ((event.target as Element | null)?.closest('button') !== null) return
    const article = event.currentTarget.closest('article')
    if (!(article instanceof HTMLElement)) return
    const startX = event.clientX
    const startY = event.clientY
    const savedIds = ordered.map((note) => note.id)
    const origin = shown.map((note) => note.id)
    const pinnedSet = new Set(order.pinned)
    const desktopSet = new Set(desktopIds)
    const visual = origin.slice()
    const sameBand = (other: string): boolean =>
      pinnedSet.has(other) === pinnedSet.has(id) && desktopSet.has(other) === desktopSet.has(id)
    let active = false
    let ghost: HTMLElement | null = null

    // 按矩形命中，不用 elementFromPoint。静默验收把窗口缩成 1×1，
    // 点测只认那一个像素，卡片的布局坐标却还是原来的
    const cardAt = (x: number, y: number): { el: HTMLElement; place: 'before' | 'after' } | null => {
      const wall = wallRef.current
      if (wall === null || pack === null) return null
      const host = wall.closest('.sticky-wall-host')
      if (!(host instanceof HTMLElement)) return null
      const wallBox = wall.getBoundingClientRect()
      const localX = x - wallBox.left + host.scrollLeft
      const localY = y - wallBox.top + host.scrollTop
      // 跟手克隆盖住原卡，elementFromPoint 和矩形都会点到它。按已经排好的格子算
      let found = -1
      shown.forEach((note, index) => {
        if (note.id === id) return
        const slot = pack.slots[index]
        if (slot === undefined) return
        const height = heights.get(note.id) ?? PLACEHOLDER_HEIGHT
        if (
          localX >= slot.left &&
          localX <= slot.left + pack.cardWidth &&
          localY >= slot.top &&
          localY <= slot.top + height
        ) {
          found = index
        }
      })
      if (found < 0) return null
      const slot = pack.slots[found]
      const el = wall.querySelector<HTMLElement>(`[data-sticky-card="${CSS.escape(shown[found].id)}"]`)
      if (el === null || slot === undefined) return null
      return { el, place: localX < slot.left + pack.cardWidth / 2 ? 'before' : 'after' }
    }

    const fly = (targetId: string): Promise<void> => {
      const slot = wallRef.current?.querySelector<HTMLElement>(
        `[data-sticky-card="${CSS.escape(targetId)}"]`
      )
      if (ghost === null || slot === undefined || slot === null || prefersReducedMotion()) return Promise.resolve()
      const box = slot.getBoundingClientRect()
      const node = ghost
      const from = node.getBoundingClientRect()
      return new Promise((resolve) => {
        requestAnimationFrame(() => {
          node.style.transition = `transform ${MOVE_MS}ms ${EASE}`
          node.style.transform = `translate3d(${box.left - from.left}px, ${box.top - from.top}px, 0)`
          window.setTimeout(resolve, MOVE_MS)
        })
      })
    }

    const onMove = (ev: PointerEvent): void => {
      // 只挡真鼠标松开后的悬停。页面里派发的指针事件不带 buttons，不能据此丢掉
      if (ev instanceof MouseEvent && ev.buttons === 0) return
      if (!active) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < DRAG_THRESHOLD) return
        active = true
        setDraggingId(id)
        ghost = article.cloneNode(true) as HTMLElement
        ghost.classList.add('sticky-wall-ghost')
        ghost.style.width = `${article.getBoundingClientRect().width}px`
        // 原卡是绝对定位，克隆会把 left / top 带过来，跟手位移就偏了
        ghost.style.left = '0'
        ghost.style.top = '0'
        document.body.appendChild(ghost)
        window.getSelection()?.removeAllRanges()
      }
      if (ghost !== null) {
        ghost.style.transition = ''
        ghost.style.transform = `translate3d(${ev.clientX + 12}px, ${ev.clientY + 8}px, 0)`
      }
      const hit = cardAt(ev.clientX, ev.clientY)
      const targetId = hit?.el.dataset.stickyCard ?? ''
      if (hit === null || !sameBand(targetId)) {
        setDrop(null)
        return
      }
      const place = hit.place
      setDrop({ id: targetId, place })
      const index = visual.indexOf(targetId)
      if (index < 0) return
      const next = reorderIds(visual, id, place === 'before' ? index : index + 1)
      if (next === null || sameIds(next, visual)) return
      visual.splice(0, visual.length, ...next)
      setPreview(next)
    }
    const finish = (commitDrop: boolean): void => {
      window.removeEventListener('pointermove', onMove, true)
      window.removeEventListener('pointerup', onUp, true)
      window.removeEventListener('pointercancel', onCancel, true)
      window.removeEventListener('keydown', onKey, true)
      void (async () => {
        if (active && !sameIds(visual, origin)) {
          if (commitDrop) {
            const onDesktop = (item: string): boolean => desktopSet.has(item)
            commit({
              pinned: rewriteGroup(
                savedIds.filter((item) => pinnedSet.has(item)),
                visual,
                onDesktop
              ),
              rest: rewriteGroup(
                savedIds.filter((item) => !pinnedSet.has(item)),
                visual,
                onDesktop
              )
            })
          }
          setPreview(null)
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
          if (!prefersReducedMotion()) await fly(id)
        } else {
          setPreview(null)
        }
        ghost?.remove()
        setDraggingId(null)
        setDrop(null)
      })()
    }
    const onUp = (): void => finish(true)
    const onCancel = (): void => finish(false)
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key !== 'Escape') return
      ev.preventDefault()
      finish(false)
    }
    window.addEventListener('pointermove', onMove, true)
    window.addEventListener('pointerup', onUp, true)
    window.addEventListener('pointercancel', onCancel, true)
    window.addEventListener('keydown', onKey, true)
  }

  const pinDesktop = (id: string): void => {
    void window.launcher.quickNote.pin(id).then((result) => {
      if (!result.ok) {
        showToast(
          result.message === 'not-found' ? t('notes.row.pinDesktopMissing') : result.message,
          '#f87171',
          'fa-circle-exclamation'
        )
      }
    })
  }

  const unpinDesktop = (id: string): void => {
    void window.launcher.quickNote.unpin(id).then((result) => {
      // not-pinned:手上这一列已经同步过了,再弹错只会吓人
      if (!result.ok && result.message !== 'not-pinned') {
        showToast(result.message, '#f87171', 'fa-circle-exclamation')
      }
    })
  }

  const onDelete = (id: string, title: string): void => {
    void (async () => {
      const ok = await confirmDangerous.request(t('notes.delete.message').replace('{NAME}', title))
      if (!ok) return
      if (!prefersReducedMotion()) {
        setLeavingId(id)
        await new Promise((resolve) => window.setTimeout(resolve, LEAVE_MS))
      }
      await removeNote(id)
      setLeavingId((current) => (current === id ? null : current))
    })()
  }

  return (
    <div className="sticky-wall-wrap">
      <div className="sticky-wall-bar">
        <button type="button" data-sticky-new onClick={() => void window.launcher.quickNote.open()}>
          <i className="fa-solid fa-plus" />
          <span>{t('notes.stickyWall.new')}</span>
        </button>
      </div>
      <div
        className="sticky-wall"
        data-sticky-wall
        data-sticky-cols={pack?.columns ?? undefined}
        ref={wallRef}
        style={pack === null ? undefined : { height: pack.height }}
      >
      {shown.length === 0 ? (
        <div className="sticky-wall-empty">{t('notes.stickyWall.empty')}</div>
      ) : (
        shown.map((note, index) => {
          if (!mounted.has(note.id)) return null
          const card = bodies.get(note.id)
          const pinned = order.pinned.includes(note.id)
          const onDesktop = desktopIds.includes(note.id)
          const title = card?.title || quickNoteDisplayTitle(note.title) || note.title
          const slot = pack?.slots[index]
          return (
            <article
              key={note.id}
              className={
                'sticky-wall-card' +
                (draggingId === note.id ? ' dragging' : '') +
                (leavingId === note.id ? ' leaving' : '')
              }
              data-sticky-card={note.id}
              data-sticky-pinned={pinned ? 'true' : 'false'}
              data-sticky-desktop={onDesktop ? 'true' : 'false'}
              data-sticky-drop={drop?.id === note.id ? drop.place : undefined}
              style={
                slot === undefined || pack === null
                  ? undefined
                  : { left: slot.left, top: slot.top, width: pack.cardWidth }
              }
            >
              <header
                className="sticky-wall-card-hd"
                onPointerDown={(event) => onPointerDown(event, note.id)}
              >
                <span className="sticky-wall-card-title">{title}</span>
                <span className="sticky-wall-card-acts">
                  <button
                    type="button"
                    data-sticky-pin
                    aria-pressed={pinned}
                    title={pinned ? t('notes.stickyWall.unpin') : t('notes.stickyWall.pin')}
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={() =>
                      commit(
                        toggleStickyPin(
                          stickies.map((item) => item.id),
                          order,
                          note.id
                        )
                      )
                    }
                  >
                    <i className="fa-solid fa-thumbtack" />
                  </button>
                  <button
                    type="button"
                    data-pin-desktop="true"
                    aria-pressed={onDesktop}
                    title={onDesktop ? t('notes.row.unpinDesktop') : t('notes.row.pinDesktop')}
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={() => (onDesktop ? unpinDesktop(note.id) : pinDesktop(note.id))}
                  >
                    <i className="fa-solid fa-note-sticky" />
                  </button>
                  <button
                    type="button"
                    data-sticky-delete
                    title={t('notes.row.delete')}
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={() => onDelete(note.id, title)}
                  >
                    <i className="fa-solid fa-trash-can" />
                  </button>
                </span>
              </header>
              <div className="sticky-wall-card-body notes-preview-body md-scope">
                {card === undefined
                  ? null
                  : renderMarkdown(card.body, `sticky-${note.id}`, {
                      extended: true,
                      anchors: true,
                      highlight: highlightCodeNodes,
                      resolveImage: resolvePreviewSrc,
                      resolveEmbed: resolvePreviewSrc,
                      copyCodeLabel: t('common.copy'),
                      copyCodeDoneLabel: t('common.copied'),
                      renderMath: (tex, display) => <MathBlock tex={tex} display={display} />,
                      renderDiagram: (block) => <MermaidBlock code={block.code} />
                    })}
              </div>
            </article>
          )
        })
      )}
      </div>
      {unmeasured.length === 0 ? null : (
        <div
          className="sticky-wall-measure"
          ref={measureRef}
          aria-hidden="true"
          style={pack === null ? undefined : { width: pack.cardWidth }}
        >
          {unmeasured.map((note) => {
            const card = bodies.get(note.id)
            if (card === undefined) return null
            return (
              <article key={note.id} className="sticky-wall-card" data-sticky-measure={note.id}>
                <header className="sticky-wall-card-hd">
                  <span className="sticky-wall-card-title">{card.title}</span>
                </header>
                <div className="sticky-wall-card-body notes-preview-body md-scope">
                  {renderMarkdown(card.body, `sticky-measure-${note.id}`, {
                    extended: true,
                    anchors: true,
                    highlight: highlightCodeNodes,
                    resolveImage: resolvePreviewSrc,
                    resolveEmbed: resolvePreviewSrc,
                    copyCodeLabel: t('common.copy'),
                    copyCodeDoneLabel: t('common.copied'),
                    renderMath: (tex, display) => <MathBlock tex={tex} display={display} />,
                    renderDiagram: (block) => <MermaidBlock code={block.code} />
                  })}
                </div>
              </article>
            )
          })}
        </div>
      )}
    </div>
  )
}

function samePack(current: StickyPack | null, next: StickyPack): boolean {
  if (current === null) return false
  if (
    current.columns !== next.columns ||
    current.height !== next.height ||
    Math.abs(current.cardWidth - next.cardWidth) > 0.5 ||
    current.slots.length !== next.slots.length
  ) {
    return false
  }
  return current.slots.every((slot, index) => {
    const other = next.slots[index]
    return (
      other !== undefined &&
      slot.column === other.column &&
      Math.abs(slot.left - other.left) < 0.5 &&
      Math.abs(slot.top - other.top) < 0.5
    )
  })
}

function cardOf(note: Note): Card {
  const title = quickNoteDisplayTitle(note.title) || note.title
  return { id: note.id, title, body: note.body.trim() === '' ? title : `${title}\n\n${note.body}` }
}

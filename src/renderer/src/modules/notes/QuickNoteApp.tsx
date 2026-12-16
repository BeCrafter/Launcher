// 快速便签小窗的界面:第一行当标题,其余当正文。
// 非空内容自动保存,窗口一直置顶;Esc / 关闭才收起。空内容不落盘。
// 拆分与落盘都在主进程(quickNote:save),这里只负责输入、外观与焦点。
//
// 外观分两层:设置里的一套共用默认,和这篇 frontmatter 里的色板 / 深浅覆盖。
// 透明度只有共用这一档。都不动主应用的 theme。

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  IPC_EVENTS,
  type QuickNoteMoveInput,
  type QuickNotePinPayload,
  type QuickNoteResizeInput,
  type QuickNoteSaveInput,
  type ServicesListPayload
} from '@shared/ipc'
import {
  QUICK_NOTE_SHADES,
  QUICK_NOTE_THEMES,
  quickNotePalette,
  resolveQuickNoteShade,
  type QuickNoteResolvedShade,
  type QuickNoteShade,
  type QuickNoteThemeId
} from '@shared/quick-note-appearance'
import { QUICK_NOTE_MOTION_MS } from '@shared/quick-note-motion'
import { useT } from '../../hooks/useT'
import { hasServiceFence } from '../../lib/service-card'
import { useAgentsStore } from '../../state/agents-store'
import { useCronStore } from '../../state/cron-store'
import { useServicesStore } from '../../state/services-store'
import { useSettingsStore } from '../../state/settings-store'
import { quickNoteDisplayTitle } from '../../lib/quick-note-live'
import { QuickNoteEditor } from './QuickNoteEditor'
import { QuickNoteOpacitySlider } from './QuickNoteOpacitySlider'

const SAVE_DELAY_MS = 600

interface SavedNote {
  id: string
  revision: string
  text: string
  theme: NoteOverride
  shade: NoteOverride
}

/** 空串 = 这篇明确跟随共用;undefined = 还没从文件里读到覆盖 */
type NoteOverride = string | '' | undefined

function systemIsDark(): boolean {
  return window.matchMedia !== undefined && window.matchMedia('(prefers-color-scheme: dark)').matches
}

/** 用户在系统里关了动效:窗口也不做形变,一次到位 */
function prefersReducedMotion(): boolean {
  return window.matchMedia !== undefined && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

export function QuickNoteApp(): React.JSX.Element {
  const t = useT()
  const settings = useSettingsStore((s) => s.settings)
  const [text, setText] = useState('')
  // 便签里也能贴服务卡片:有 ```service 围栏时自己订服务推送、并保持主进程的端口扫描。
  // 这个小窗不走 bootstrap(那边常驻订阅是为整个主窗口),不自己订的话卡片永远停在初始空数据。
  const hasServiceCard = hasServiceFence(text)
  useEffect(() => {
    if (!hasServiceCard) return
    const off = window.launcher.onEvent(IPC_EVENTS.servicesUpdated, (payload) => {
      if (payload) useServicesStore.getState().applyPayload(payload as ServicesListPayload)
    })
    void useServicesStore.getState().load().catch(() => {})
    // 便签不走 bootstrap:启动项 / 定时任务也要自己拉一次,否则 agent / cron 卡片会误报「未找到」
    void useAgentsStore.getState().load().catch(() => {})
    void useCronStore.getState().load().catch(() => {})
    void useServicesStore.getState().setActive(true).catch(() => {})
    return () => {
      off()
      void useServicesStore.getState().setActive(false).catch(() => {})
    }
  }, [hasServiceCard])
  const [error, setError] = useState<string | null>(null)
  /** 收起成一条。只活在这张窗里,不写进文件;销毁后再钉上来仍是展开的 */
  const [collapsed, setCollapsed] = useState(false)
  const [saved, setSaved] = useState<SavedNote | null>(null)
  /** 这篇自己的色板 / 深浅。空串 = 跟随共用 */
  const [noteTheme, setNoteTheme] = useState<NoteOverride>(undefined)
  const [noteShade, setNoteShade] = useState<NoteOverride>(undefined)
  const [panelOpen, setPanelOpen] = useState(false)
  const panelOpenRef = useRef(false)
  const [systemDark, setSystemDark] = useState(systemIsDark)
  const rootRef = useRef<HTMLDivElement>(null)
  const textRef = useRef(text)
  const savedRef = useRef(saved)
  const savingRef = useRef(false)
  /** 保存进行中正文又变了:这一笔结束后补一次,不并发 */
  const dirtyRef = useRef(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const noteThemeRef = useRef(noteTheme)
  const noteShadeRef = useRef(noteShade)
  /** 最近一次失败的正文。同一段不再按节拍重试,改一个字或 ⌘↩ 才再保 */
  const failedTextRef = useRef<string | null>(null)
  /** 拖动中的透明度只预览这一张窗;这个标记挡住拖动期间从别处来的设置回声 */
  const opacityPreviewingRef = useRef(false)
  /** 鼠标在顶栏上。条的高度不变,只换背景和按钮 */
  const [chromeHover, setChromeHover] = useState(false)
  /** 指针在不在这一张窗里。收起条静置半透明,悬停恢复成设置透明度 */
  const [hovered, setHovered] = useState(false)
  const hoveredRef = useRef(false)
  /** 最后一次指针位置。窗口尺寸变了(收起)时按它重算还在不在窗内 */
  const pointerRef = useRef<{ x: number; y: number } | null>(null)
  /** 正在拖窗。只用来把光标切成 grabbing */
  const [dragging, setDragging] = useState(false)
  const dragRef = useRef<{ edge: QuickNoteResizeInput['edge']; x: number; y: number } | null>(null)
  /** 顶栏按下后的拖窗。用指针捕获,移出窗口也能继续跟 */
  const moveRef = useRef<MoveState | null>(null)
  /** 离开 90ms 再收,避免在按钮间隙里一闪一闪 */
  const chromeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** 拖过标题之后,紧接着的 click 不要展开 */
  const suppressTitleClickRef = useRef(false)
  const collapsedRef = useRef(false)
  collapsedRef.current = collapsed

  textRef.current = text
  savedRef.current = saved
  noteThemeRef.current = noteTheme
  noteShadeRef.current = noteShade
  panelOpenRef.current = panelOpen

  const appearanceMatches =
    saved !== null && saved.theme === noteTheme && saved.shade === noteShade
  const synced = saved !== null && saved.text === text && appearanceMatches
  // 成功是默认状态,不再闪「保存中 / 已保存」。只有失败才占底栏
  const status = error !== null ? 'error' : synced ? 'saved' : 'idle'

  const focusInput = useCallback((): void => {
    const el = rootRef.current?.querySelector<HTMLElement>('[data-quick-note-input]')
    el?.focus()
  }, [])

  const clearTimer = useCallback((): void => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  const hide = useCallback((): void => {
    void window.launcher.quickNote.hide()
  }, [])

  const appearanceOf = useCallback((): Pick<QuickNoteSaveInput, 'stickyTheme' | 'stickyShade'> => {
    const theme = noteThemeRef.current
    const shade = noteShadeRef.current
    return {
      ...(theme !== undefined ? { stickyTheme: theme } : {}),
      ...(shade !== undefined ? { stickyShade: shade } : {})
    }
  }, [])

  const save = useCallback(async (): Promise<boolean> => {
    clearTimer()
    const current = textRef.current
    if (current.trim() === '') return true
    const known = savedRef.current
    const theme = noteThemeRef.current
    const shade = noteShadeRef.current
    if (
      known !== null &&
      known.text === current &&
      known.theme === theme &&
      known.shade === shade
    ) {
      return true
    }
    if (savingRef.current) {
      dirtyRef.current = true
      return false
    }
    savingRef.current = true
    setError(null)
    const sent = current
    try {
      const result = await window.launcher.quickNote.save({
        text: sent,
        ...(known === null ? {} : { id: known.id, expectedRevision: known.revision }),
        ...appearanceOf()
      })
      if (result.ok) {
        failedTextRef.current = null
        // 保存期间正文或外观又变了:记下新 revision,但不要把旧的那一笔当成已保存
        const latest = textRef.current
        const themeNow = noteThemeRef.current
        const shadeNow = noteShadeRef.current
        const next = { id: result.id, revision: result.revision, text: sent, theme, shade }
        savedRef.current = next
        setSaved(next)
        if (latest !== sent || themeNow !== theme || shadeNow !== shade) dirtyRef.current = true
        return latest === sent && themeNow === theme && shadeNow === shade
      }
      failedTextRef.current = sent
      setError(`${t('notes.quickNote.failed')}：${result.message}`)
      return false
    } catch (err) {
      failedTextRef.current = sent
      setError(`${t('notes.quickNote.failed')}：${err instanceof Error ? err.message : String(err)}`)
      return false
    } finally {
      savingRef.current = false
      if (dirtyRef.current) {
        dirtyRef.current = false
        void save()
      }
    }
  }, [appearanceOf, clearTimer, t])

  const scheduleSave = useCallback((): void => {
    clearTimer()
    const current = textRef.current
    if (current.trim() === '') return
    const known = savedRef.current
    if (
      known !== null &&
      known.text === current &&
      known.theme === noteThemeRef.current &&
      known.shade === noteShadeRef.current
    ) {
      return
    }
    if (failedTextRef.current === current) return
    timerRef.current = setTimeout(() => {
      timerRef.current = null
      void save()
    }, SAVE_DELAY_MS)
  }, [clearTimer, save])

  const dismiss = useCallback(async (): Promise<void> => {
    clearTimer()
    const current = textRef.current
    const known = savedRef.current
    const pending = current.trim() !== '' && (known === null || known.text !== current)
    if (!pending) {
      hide()
      return
    }
    const ok = await save()
    if (ok) hide()
  }, [clearTimer, hide, save])

  useEffect(() => {
    let cancelled = false
    void window.launcher.quickNote.pending().then((payload: QuickNotePinPayload | null) => {
      if (cancelled || payload === null) return
      setText(payload.text)
      textRef.current = payload.text
      const next = {
        id: payload.id,
        revision: payload.revision,
        text: payload.text,
        theme: payload.stickyTheme,
        shade: payload.stickyShade
      }
      savedRef.current = next
      setSaved(next)
      if (payload.stickyTheme !== undefined) setNoteTheme(payload.stickyTheme)
      if (payload.stickyShade !== undefined) setNoteShade(payload.stickyShade)
      focusInput()
    })
    focusInput()
    const offShown = window.launcher.onEvent(IPC_EVENTS.quickNoteShown, () => {
      setError(null)
      if (!panelOpenRef.current && !collapsedRef.current) focusInput()
    })
    const offScheme = window.launcher.onEvent(IPC_EVENTS.quickNoteScheme, () => {
      setSystemDark(systemIsDark())
    })
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const onMedia = (): void => setSystemDark(media.matches)
    media.addEventListener('change', onMedia)
    // 外观面板打开时输入框不在树上,Esc / ⌘↩ 挂在窗口上,不跟着输入框走
    const onWindowKey = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        event.preventDefault()
        failedTextRef.current = null
        void save()
        return
      }
      if (event.key !== 'Escape') return
      if (panelOpenRef.current) {
        event.preventDefault()
        setPanelOpen(false)
        return
      }
      // 多张便签叠在一起时,按键可能落到已经失焦的那张上。只收起正在用的这张
      if (document.hasFocus() !== true) return
      event.preventDefault()
      void dismiss()
    }
    window.addEventListener('keydown', onWindowKey)
    return () => {
      cancelled = true
      offShown()
      offScheme()
      media.removeEventListener('change', onMedia)
      window.removeEventListener('keydown', onWindowKey)
      clearTimer()
    }
  }, [clearTimer, dismiss, focusInput, save])

  const sharedTheme: QuickNoteThemeId = settings?.quickNoteTheme ?? 'violet'
  const sharedShade: QuickNoteShade = settings?.quickNoteShade ?? 'system'
  const opacity = settings?.quickNoteOpacity ?? 1
  const theme: QuickNoteThemeId =
    noteTheme !== undefined && noteTheme !== '' && (QUICK_NOTE_THEMES as readonly string[]).includes(noteTheme)
      ? (noteTheme as QuickNoteThemeId)
      : sharedTheme
  const shadeMode: QuickNoteShade =
    noteShade !== undefined && noteShade !== '' && (QUICK_NOTE_SHADES as readonly string[]).includes(noteShade)
      ? (noteShade as QuickNoteShade)
      : sharedShade
  const shade: QuickNoteResolvedShade = resolveQuickNoteShade(shadeMode, systemDark)
  const palette = quickNotePalette(theme, shade)
  const themeSource = noteTheme !== undefined && noteTheme !== '' ? 'note' : 'shared'
  const shadeSource = noteShade !== undefined && noteShade !== '' ? 'note' : 'shared'

  useEffect(() => {
    if (opacityPreviewingRef.current) return
    void window.launcher.quickNote.setChrome({ opacity })
  }, [opacity])

  const setFrame = useCallback((want: boolean): void => {
    setCollapsed(want)
    if (want) setPanelOpen(false)
    void window.launcher.quickNote.frame({ collapsed: want, animate: !prefersReducedMotion() })
  }, [])

  const openChrome = useCallback((): void => {
    if (chromeTimerRef.current !== null) {
      clearTimeout(chromeTimerRef.current)
      chromeTimerRef.current = null
    }
    setChromeHover(true)
  }, [])

  const closeChromeSoon = useCallback((): void => {
    // 拖动中不收起:条上的按钮不该在跟手时消失
    if (moveRef.current?.started === true) return
    if (chromeTimerRef.current !== null) return
    chromeTimerRef.current = setTimeout(() => {
      chromeTimerRef.current = null
      setChromeHover(false)
    }, CHROME_CLOSE_DELAY_MS)
  }, [])

  const closeChromeNow = useCallback((): void => {
    if (chromeTimerRef.current !== null) {
      clearTimeout(chromeTimerRef.current)
      chromeTimerRef.current = null
    }
    setChromeHover(false)
  }, [])

  /** 指针进出只上报变化。收起条静置时主进程据此把它变淡或调回设置透明度 */
  const reportHover = useCallback((next: boolean): void => {
    if (hoveredRef.current === next) return
    hoveredRef.current = next
    setHovered(next)
    const api = window.launcher.quickNote
    if (typeof api.hover === 'function') api.hover(next)
  }, [])

  useEffect(() => {
    // 顶栏是浮在正文上的透明层:正文从窗口顶部就开始,不再为它空出 30px。
    // 顶部 8px 感应条和右上角药丸都算「工具栏区域」:指针进任一区域就打开。
    // 指针落到正文里就收起 —— 否则第一行会被药丸盖住,点不进编辑器。
    // 药丸里要算「已打开」,不能只在感应条上打开,否则从正文直接移到药丸上点不上。
    const inside = (rect: DOMRect | undefined, event: MouseEvent): boolean =>
      rect !== undefined &&
      event.clientX >= rect.left &&
      event.clientX <= rect.right &&
      event.clientY >= rect.top &&
      event.clientY <= rect.bottom
    const syncChrome = (event: MouseEvent): void => {
      const root = rootRef.current
      if (root === null) return
      if (root.getAttribute('data-quick-note-collapsed') === 'true') {
        // 收起条整条就是标题,按钮常显,不需要这套判断
        openChrome()
        return
      }
      const sensor = root.querySelector('.quick-note-sensor')?.getBoundingClientRect()
      const actions = root.querySelector('.quick-note-actions')?.getBoundingClientRect()
      if (inside(sensor, event) || inside(actions, event)) {
        openChrome()
        return
      }
      closeChromeSoon()
    }
    const onMove = (event: MouseEvent): void => {
      pointerRef.current = { x: event.clientX, y: event.clientY }
      reportHover(true)
      syncChrome(event)
      const drag = dragRef.current
      if (drag === null) return
      // 用视口坐标。静默跑的 CDP 鼠标改的是 clientX,screenX 可能不动
      const dx = event.clientX - drag.x
      const dy = event.clientY - drag.y
      drag.x = event.clientX
      drag.y = event.clientY
      void window.launcher.quickNote.resize({ edge: drag.edge, dx, dy })
    }
    const onEnter = (): void => reportHover(true)
    const onUp = (): void => {
      dragRef.current = null
    }
    const onLeave = (event: MouseEvent): void => {
      // 只在指针离开这张窗时立刻收起。进入拖拽区不再误触发:整条已经是 no-drag
      if (event.relatedTarget !== null) return
      reportHover(false)
      closeChromeNow()
    }
    // 收起后窗口变矮,指针可能已经在窗外(系统不一定补发 mouseleave)。按最后坐标重算
    const onResize = (): void => {
      const at = pointerRef.current
      if (at === null) return
      reportHover(at.x >= 0 && at.y >= 0 && at.x < window.innerWidth && at.y < window.innerHeight)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    window.addEventListener('resize', onResize)
    document.documentElement.addEventListener('mouseenter', onEnter)
    document.documentElement.addEventListener('mouseleave', onLeave)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      window.removeEventListener('resize', onResize)
      document.documentElement.removeEventListener('mouseenter', onEnter)
      document.documentElement.removeEventListener('mouseleave', onLeave)
      if (chromeTimerRef.current !== null) {
        clearTimeout(chromeTimerRef.current)
        chromeTimerRef.current = null
      }
    }
  }, [closeChromeNow, closeChromeSoon, openChrome, reportHover])

  // 窗口重新露出时指针未必还在条上:先按未悬停算,等真实的 mousemove 再切回来
  useEffect(() => {
    return window.launcher.onEvent(IPC_EVENTS.quickNoteShown, () => reportHover(false))
  }, [reportHover])

  /** 把本帧的最新光标交给主进程。旧 main 没有这个协议时退回 window.moveBy */
  const flushMove = (state: MoveState): void => {
    if (state.pending === null) return
    const next = state.pending
    state.pending = null
    const api = window.launcher.quickNote
    if (typeof api.move === 'function') {
      api.move({ phase: 'move', x: next.x, y: next.y })
      return
    }
    const prev = state.sent ?? state.start
    const dx = Math.round(next.x - prev.x)
    const dy = Math.round(next.y - prev.y)
    state.sent = next
    if (dx === 0 && dy === 0) return
    window.moveBy(dx, dy)
  }

  const startMove = (event: React.PointerEvent<HTMLElement>): void => {
    if (event.button !== 0) return
    const target = event.target
    if (!(target instanceof Element)) return
    if (target.closest('.quick-note-appearance, .quick-note-collapse, .quick-note-close') !== null) return
    suppressTitleClickRef.current = false
    const cursor = { x: event.screenX, y: event.screenY }
    // 顶部感应条是专门的拖窗把手,按下就捕获,指针往哪走都还收得到 move;
    // 收起后的标题按钮不能这样,否则 mouseup 被改派,click 永远落不到标题上。
    const sensorPress = target.closest('.quick-note-sensor') !== null
    moveRef.current = {
      pointerId: event.pointerId,
      start: cursor,
      cursor,
      lastScreen: cursor,
      lastClient: { x: event.clientX, y: event.clientY },
      total: 0,
      started: false,
      captured: false,
      fromTitle: target.closest('[data-quick-note-title]') !== null,
      raf: null,
      pending: null,
      sent: null
    }
    if (sensorPress) {
      try {
        event.currentTarget.setPointerCapture(event.pointerId)
        moveRef.current.captured = true
      } catch {
        // 合成事件上偶尔不支持捕获:窗口级 mousemove 仍能补
      }
    }
  }

  const movePointer = (event: React.PointerEvent<HTMLElement>): void => {
    const state = moveRef.current
    if (state === null || event.pointerId !== state.pointerId) return
    const screen = { x: event.screenX, y: event.screenY }
    const client = { x: event.clientX, y: event.clientY }
    const screenMoved = screen.x !== state.lastScreen.x || screen.y !== state.lastScreen.y
    // 窗口跟着光标走时 screen 坐标最准;静默跑的 CDP 只动 client,这时按 client 增量推虚拟光标
    const next = screenMoved
      ? screen
      : {
          x: state.cursor.x + (client.x - state.lastClient.x),
          y: state.cursor.y + (client.y - state.lastClient.y)
        }
    const prev = state.cursor
    state.cursor = next
    state.lastScreen = screen
    state.lastClient = client
    state.total += Math.hypot(next.x - prev.x, next.y - prev.y)
    if (!state.started) {
      if (state.total <= TITLE_DRAG_THRESHOLD) return
      state.started = true
      setDragging(true)
      // 标题上的拖动等确认超过阈值再捕获:pointerup 移出窗口也能收到,
      // 而短按的 click 不受影响
      if (!state.captured) {
        try {
          event.currentTarget.setPointerCapture(event.pointerId)
          state.captured = true
        } catch {
          // 合成事件上偶尔不支持捕获:窗口级 mousemove 仍能补
        }
      }
      const api = window.launcher.quickNote
      if (typeof api.move === 'function') {
        api.move({ phase: 'start', x: state.start.x, y: state.start.y })
      } else {
        state.sent = state.start
      }
    }
    state.pending = next
    if (state.raf !== null) return
    state.raf = requestAnimationFrame(() => {
      state.raf = null
      flushMove(state)
    })
  }

  const endMove = (event: React.PointerEvent<HTMLElement>): void => {
    const state = moveRef.current
    if (state === null || event.pointerId !== state.pointerId) return
    moveRef.current = null
    if (state.raf !== null) {
      cancelAnimationFrame(state.raf)
      state.raf = null
    }
    if (state.started) {
      flushMove(state)
      setDragging(false)
      const api = window.launcher.quickNote
      if (typeof api.move === 'function') {
        api.move({ phase: 'end', x: state.cursor.x, y: state.cursor.y })
      }
    }
    if (state.fromTitle && state.total > TITLE_DRAG_THRESHOLD) {
      suppressTitleClickRef.current = true
    }
    if (state.captured) {
      try {
        event.currentTarget.releasePointerCapture(event.pointerId)
      } catch {
        // 已经释放
      }
    }
  }

  const startResize = (edge: QuickNoteResizeInput['edge'], event: React.MouseEvent): void => {
    event.preventDefault()
    dragRef.current = { edge, x: event.clientX, y: event.clientY }
  }

  // 面板关掉、或从收起条展开后,输入框才重新挂上,焦点要补回去
  useEffect(() => {
    if (!panelOpen && !collapsed) focusInput()
  }, [panelOpen, collapsed, focusInput])

  const setShared = (patch: { quickNoteTheme?: QuickNoteThemeId; quickNoteShade?: QuickNoteShade }): void => {
    useSettingsStore.getState().set(patch)
  }

  // 滑块自己按帧发预览消息,这里只负责挡住设置回声,不做任何 setState
  const previewOpacity = useCallback((): void => {
    opacityPreviewingRef.current = true
  }, [])

  const commitOpacity = useCallback((value: number): void => {
    opacityPreviewingRef.current = false
    const current = useSettingsStore.getState().settings?.quickNoteOpacity
    if (current === value) return
    useSettingsStore.getState().set({ quickNoteOpacity: value })
  }, [])

  /** 空窗还没有正文,外观变了也得落盘,否则关掉再钉上来就丢了 */
  const persistAppearance = (): void => {
    failedTextRef.current = null
    if (textRef.current.trim() === '') return
    scheduleSave()
  }

  const chooseNoteTheme = (value: QuickNoteThemeId | ''): void => {
    setNoteTheme(value)
    noteThemeRef.current = value
    persistAppearance()
  }

  const chooseNoteShade = (value: QuickNoteShade | ''): void => {
    setNoteShade(value)
    noteShadeRef.current = value
    persistAppearance()
  }

  const title = quickNoteDisplayTitle(text.split('\n', 1)[0].trim())
  const titleShown = title === '' ? t('notes.quickNote.title') : title
  // 失败留到下一次改正文或保存成功。成功不再占底栏
  const showStatus = error !== null

  const swatch = (id: QuickNoteThemeId): string => quickNotePalette(id, shade).accent

  return (
    <div
      ref={rootRef}
      className="quick-note"
      data-quick-note="true"
      data-quick-note-pinned={synced ? 'true' : 'false'}
      data-quick-note-status={status}
      data-quick-note-collapsed={collapsed ? 'true' : 'false'}
      data-quick-note-panel={panelOpen ? 'open' : 'closed'}
      data-quick-note-chrome={chromeHover || panelOpen ? 'open' : 'closed'}
      data-quick-note-hover={hovered ? 'true' : 'false'}
      data-quick-note-dragging={dragging ? 'true' : 'false'}
      data-quick-note-theme={theme}
      data-quick-note-shade={shade}
      data-quick-note-theme-source={themeSource}
      data-quick-note-shade-source={shadeSource}
      data-quick-note-opacity={String(opacity)}
      style={
        {
          '--qn-motion': `${QUICK_NOTE_MOTION_MS}ms`,
          '--bg': palette.bg,
          '--surface': palette.surface,
          '--surface3': palette.surface3,
          '--border': palette.border,
          '--border2': palette.border2,
          '--text': palette.text,
          '--muted': palette.muted,
          '--dim': palette.dim,
          '--accent': palette.accent,
          '--accent2': palette.accent2,
          '--hover': palette.hover,
          '--panel': palette.panel,
          '--red': palette.red
        } as React.CSSProperties
      }
      onMouseDown={(event) => {
        if (!panelOpen) return
        const target = event.target
        if (!(target instanceof Node)) return
        if (rootRef.current?.querySelector('[data-quick-note-appearance-panel]')?.contains(target) === true) return
        if (rootRef.current?.querySelector('[data-quick-note-appearance]')?.contains(target) === true) return
        setPanelOpen(false)
      }}
    >
      {/* 标题和药丸里的按钮始终挂着,收起 / 展开只切样式:
          display 级卸载会让 CSS 过渡没有起点,药丸就会「突然多一块、突然少一块」 */}
      <header
        className="quick-note-head"
        onPointerDown={startMove}
        onPointerMove={movePointer}
        onPointerUp={endMove}
        onPointerCancel={endMove}
      >
        <span
          className="quick-note-sensor"
          data-quick-note-drag="true"
          aria-hidden="true"
          onMouseEnter={openChrome}
        />
        <button
          type="button"
          className="quick-note-title"
          data-quick-note-title="true"
          title={titleShown}
          tabIndex={collapsed ? 0 : -1}
          aria-hidden={collapsed ? undefined : true}
          onClick={() => {
            // 展开态它只是淡出的残影,不接点击
            if (!collapsed) return
            if (suppressTitleClickRef.current) {
              suppressTitleClickRef.current = false
              return
            }
            setFrame(false)
          }}
        >
          {titleShown}
        </button>
        <span className="quick-note-actions">
          <span className="quick-note-drag-dots" aria-hidden="true">
            <DragDotsIcon />
          </span>
          <button
            type="button"
            className="quick-note-appearance"
            data-quick-note-appearance="true"
            aria-label={t('notes.quickNote.appearance')}
            aria-expanded={panelOpen}
            aria-hidden={collapsed ? true : undefined}
            tabIndex={collapsed ? -1 : 0}
            title={t('notes.quickNote.appearance')}
            onClick={() => setPanelOpen((open) => !open)}
          >
            <AppearanceIcon />
          </button>
          {/* 图钉排在收起按钮左边:收起条上只剩收起按钮,它始终占最右一格,
              展开 / 收起两个场景下这个按钮位置不变,动画里不会横向跳一格 */}
          <button
            type="button"
            className="quick-note-close"
            aria-label={t('notes.quickNote.close')}
            aria-hidden={collapsed ? true : undefined}
            tabIndex={collapsed ? -1 : 0}
            title={t('notes.quickNote.close')}
            onClick={() => void dismiss()}
          >
            <PinIcon />
          </button>
          <button
            type="button"
            className="quick-note-collapse"
            data-quick-note-collapse="true"
            aria-label={collapsed ? t('notes.quickNote.expand') : t('notes.quickNote.collapse')}
            title={collapsed ? t('notes.quickNote.expand') : t('notes.quickNote.collapse')}
            onClick={() => setFrame(!collapsed)}
          >
            <CollapseIcon collapsed={collapsed} />
          </button>
        </span>
      </header>
      {panelOpen ? (
        <div
          className="quick-note-panel"
          data-quick-note-appearance-panel="true"
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
        >
          <section className="quick-note-panel-sec">
            <span className="quick-note-panel-label">{t('notes.quickNote.thisNote')}</span>
            <div className="quick-note-swatches">
              <button
                type="button"
                className="quick-note-follow"
                data-qn-theme-option="shared"
                aria-pressed={noteTheme === undefined || noteTheme === ''}
                onClick={() => chooseNoteTheme('')}
              >
                {t('notes.quickNote.followShared')}
              </button>
              {QUICK_NOTE_THEMES.map((id) => (
                <button
                  key={id}
                  type="button"
                  className="quick-note-swatch"
                  data-qn-theme-option={id}
                  aria-pressed={noteTheme === id}
                  aria-label={t(`notes.quickNote.theme.${id}`)}
                  title={t(`notes.quickNote.theme.${id}`)}
                  style={{ background: swatch(id) }}
                  onClick={() => chooseNoteTheme(id)}
                />
              ))}
            </div>
            <div className="quick-note-shades">
              <button
                type="button"
                data-qn-shade="shared"
                aria-pressed={noteShade === undefined || noteShade === ''}
                onClick={() => chooseNoteShade('')}
              >
                {t('notes.quickNote.followShared')}
              </button>
              {QUICK_NOTE_SHADES.map((id) => (
                <button
                  key={id}
                  type="button"
                  data-qn-shade={id}
                  aria-pressed={noteShade === id}
                  onClick={() => chooseNoteShade(id)}
                >
                  {t(`notes.quickNote.shade.${id}`)}
                </button>
              ))}
            </div>
          </section>
          <section className="quick-note-panel-sec">
            <span className="quick-note-panel-label">{t('notes.quickNote.allNotes')}</span>
            <div className="quick-note-swatches">
              {QUICK_NOTE_THEMES.map((id) => (
                <button
                  key={id}
                  type="button"
                  className="quick-note-swatch"
                  data-qn-shared-theme={id}
                  aria-pressed={sharedTheme === id}
                  aria-label={t(`notes.quickNote.theme.${id}`)}
                  title={t(`notes.quickNote.theme.${id}`)}
                  style={{ background: quickNotePalette(id, resolveQuickNoteShade(sharedShade, systemDark)).accent }}
                  onClick={() => setShared({ quickNoteTheme: id })}
                />
              ))}
            </div>
            <div className="quick-note-shades">
              {QUICK_NOTE_SHADES.map((id) => (
                <button
                  key={id}
                  type="button"
                  data-qn-shared-shade={id}
                  aria-pressed={sharedShade === id}
                  onClick={() => setShared({ quickNoteShade: id })}
                >
                  {t(`notes.quickNote.shade.${id}`)}
                </button>
              ))}
            </div>
            <label className="quick-note-opacity">
              <span>{t('notes.quickNote.opacity')}</span>
              <QuickNoteOpacitySlider
                value={opacity}
                onPreview={previewOpacity}
                onCommit={commitOpacity}
              />
            </label>
          </section>
        </div>
      ) : (
        <QuickNoteEditor
          value={text}
          placeholder={t('notes.quickNote.placeholder')}
          focusOnMount={!panelOpen}
          inert={collapsed}
          onChange={(next) => {
            setText(next)
            textRef.current = next
            if (error !== null) setError(null)
            if (failedTextRef.current !== null && failedTextRef.current !== next) failedTextRef.current = null
            scheduleSave()
          }}
        />
      )}
      {showStatus && error !== null ? (
        <footer className="quick-note-foot">
          <span className="quick-note-error" data-quick-note-error="true" role="alert">
            {error}
          </span>
        </footer>
      ) : null}
      {collapsed
        ? null
        : RESIZE_EDGES.map((edge) => (
            <div
              key={edge}
              className="quick-note-edge"
              data-edge={edge}
              onMouseDown={(event) => startResize(edge, event)}
            />
          ))}
    </div>
  )
}

/** 没超过这个距离仍算点击(收起后点标题展开) */
const TITLE_DRAG_THRESHOLD = 4
/** 指针离开顶栏后晚一点再收,避免在按钮间隙里一闪一闪 */
const CHROME_CLOSE_DELAY_MS = 90

/** 顶栏上按住拖窗的状态。坐标存屏幕坐标,主进程按「当前 - 起点」绝对换算。 */
interface MoveState {
  pointerId: number
  start: { x: number; y: number }
  cursor: { x: number; y: number }
  lastScreen: { x: number; y: number }
  lastClient: { x: number; y: number }
  total: number
  started: boolean
  /** 拖动开始后才捕获指针。按下就捕获会让短按的 click 落不到标题上 */
  captured: boolean
  fromTitle: boolean
  raf: number | null
  pending: { x: number; y: number } | null
  /** 旧 main 没有 move 协议时,window.moveBy 用上一次发出的坐标算增量 */
  sent: { x: number; y: number } | null
}

const RESIZE_EDGES: QuickNoteResizeInput['edge'][] = [
  'top',
  'right',
  'bottom',
  'left',
  'top-left',
  'top-right',
  'bottom-left',
  'bottom-right'
]

/** 六点拖动手柄:2 列 × 3 行。放在药丸最左边,提示整条可以按住拖 */
function DragDotsIcon(): React.JSX.Element {
  const xs = [3.5, 8.5]
  const ys = [3, 7, 11]
  return (
    <svg viewBox="0 0 12 14" width="12" height="14" aria-hidden="true">
      {ys.map((y) =>
        xs.map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.2" fill="currentColor" />)
      )}
    </svg>
  )
}

/** 图钉。点它仍是收起这张窗,不是另一套置顶开关。便签入口没有 Font Awesome */
function PinIcon(): React.JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path
        d="M13.7336 3.293C13.9211 3.1054 14.1754 3.0001 14.4407 3.0001C14.7059 3.0001 14.9602 3.1054 15.1478 3.293L20.707 8.8522C20.8946 9.0398 20.9999 9.2941 20.9999 9.5593C20.9999 9.8246 20.8946 10.0789 20.707 10.2664L19.3319 11.6416C19.1443 11.8292 18.89 11.9345 18.6248 11.9345C18.3595 11.9345 18.1052 11.8292 17.9176 11.6416L16.8814 10.6054L14.5233 12.9635C14.3358 13.151 14.2304 13.4053 14.2304 13.6706C14.2304 13.7692 14.245 13.8672 14.2737 13.9616C14.8295 15.7886 15.1207 17.6858 15.1385 19.5954C15.1386 19.5985 15.1386 19.6017 15.1386 19.6048C15.1386 19.87 15.0332 20.1243 14.8457 20.3119L14.4504 20.7072C14.2629 20.8947 14.0085 21.0001 13.7433 21.0001C13.4781 21.0001 13.2237 20.8947 13.0362 20.7072L3.2928 10.9638C3.1053 10.7763 2.9999 10.5219 2.9999 10.2567C2.9999 9.9915 3.1053 9.7371 3.2928 9.5496L3.6881 9.1543C3.8757 8.9668 4.13 8.8614 4.3952 8.8614C4.3983 8.8614 4.4015 8.8614 4.4046 8.8615C6.3142 8.8793 8.2114 9.1705 10.0384 9.7263C10.1328 9.755 10.2308 9.7696 10.3294 9.7696C10.5947 9.7696 10.849 9.6642 11.0365 9.4767L13.3946 7.1186L12.3584 6.0824C12.1708 5.8948 12.0655 5.6405 12.0655 5.3752C12.0655 5.11 12.1708 4.8557 12.3584 4.6681L13.7336 3.293ZM8.1645 15.8355L3.9804 20.0196"
        fill="none"
      />
    </svg>
  )
}

function CollapseIcon({ collapsed: folded }: { collapsed: boolean }): React.JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
      {folded ? (
        <path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      ) : (
        <path d="M6 15l6-6 6 6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      )}
    </svg>
  )
}

/** 外观:半圈实心圆。与收起 / 图钉同一套 14px 线宽,不用字号字符 */
function AppearanceIcon(): React.JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
      <circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" strokeWidth="1.8" />
      <path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor" />
    </svg>
  )
}

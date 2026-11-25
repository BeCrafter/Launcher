// 透明度滑块。拖动的每一帧最多发一条预览消息,拖动中不触发 React 渲染。
//
// 不用受控 value:React 按帧改 input.value 时,两次 rAF 之间可能把原生 thumb
// 回写成上一帧的位置,手感会「追不上指针」。非受控让浏览器自己跟指针,
// 松手 / 键盘抬起 / 失焦 / 面板关掉时才提交一次设置。

import { useEffect, useRef } from 'react'
import {
  QUICK_NOTE_OPACITY_MAX,
  QUICK_NOTE_OPACITY_MIN,
  QUICK_NOTE_OPACITY_STEP,
  clampQuickNoteOpacity
} from '@shared/quick-note-appearance'

interface QuickNoteOpacitySliderProps {
  /** 已经落盘的设置值。外部变化时同步到滑块;拖动中不抢 */
  value: number
  /** 每帧的预览值。父组件只记一个「正在拖」的标记,不 setState */
  onPreview: (value: number) => void
  /** 松手 / 键盘抬起 / 失焦 / 卸载:一次手势只调一次 */
  onCommit: (value: number) => void
}

export function QuickNoteOpacitySlider({
  value,
  onPreview,
  onCommit
}: QuickNoteOpacitySliderProps): React.JSX.Element {
  const inputRef = useRef<HTMLInputElement>(null)
  /** 父组件的回调固定挂在这里,卸载兜底就不用跟着 prop 身份重跑 */
  const callbacksRef = useRef({ onPreview, onCommit })
  callbacksRef.current = { onPreview, onCommit }
  /** 本次手势是否已经开始 */
  const activeRef = useRef(false)
  /** 还没发出去的最新值 */
  const pendingRef = useRef<number | null>(null)
  /** 本次手势最后的值,提交时用 */
  const latestRef = useRef<number | null>(null)
  /** 已经发给主进程的值。同一个值不重复发 */
  const lastSentRef = useRef(value)
  const rafRef = useRef<number | null>(null)

  const emit = (next: number): void => {
    if (lastSentRef.current === next) return
    lastSentRef.current = next
    callbacksRef.current.onPreview(next)
    // 高频、单向:和 move / hover 一样发完即走,不等回执
    window.launcher.quickNote.setChrome({ opacity: next })
  }

  const cancelFrame = (): void => {
    if (rafRef.current === null) return
    cancelAnimationFrame(rafRef.current)
    rafRef.current = null
  }

  /** 把排队中的值立刻发出去。pointerup 可能早于 rAF,提交前必须先补这一下 */
  const flush = (): void => {
    cancelFrame()
    const next = pendingRef.current
    pendingRef.current = null
    if (next !== null) emit(next)
  }

  const commit = (): void => {
    if (!activeRef.current) return
    flush()
    const next = latestRef.current
    activeRef.current = false
    latestRef.current = null
    if (next !== null) callbacksRef.current.onCommit(next)
  }

  // 设置从别处变了:空闲时同步到滑块。拖动中由本地手势说了算
  useEffect(() => {
    if (activeRef.current) return
    lastSentRef.current = value
    if (inputRef.current !== null) inputRef.current.value = String(value)
  }, [value])

  // 面板被关掉时组件直接卸载:把还没落地的这一下补发并提交,不能丢
  useEffect(() => {
    return () => {
      cancelFrame()
      const next = latestRef.current
      if (!activeRef.current || next === null) return
      activeRef.current = false
      pendingRef.current = null
      emit(next)
      callbacksRef.current.onCommit(next)
    }
    // 只在卸载时跑一次;回调与手势状态都走 ref
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const onInput = (event: React.FormEvent<HTMLInputElement>): void => {
    const next = clampQuickNoteOpacity(Number(event.currentTarget.value))
    activeRef.current = true
    latestRef.current = next
    pendingRef.current = next
    if (rafRef.current !== null) return
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null
      const queued = pendingRef.current
      pendingRef.current = null
      if (queued !== null) emit(queued)
    })
  }

  return (
    <input
      ref={inputRef}
      type="range"
      data-qn-opacity="true"
      min={QUICK_NOTE_OPACITY_MIN}
      max={QUICK_NOTE_OPACITY_MAX}
      step={QUICK_NOTE_OPACITY_STEP}
      defaultValue={value}
      onInput={onInput}
      onPointerDown={(event) => {
        // 拖出滑块或窗口再松手也要收到 pointerup,否则这次拖动不会提交
        try {
          event.currentTarget.setPointerCapture(event.pointerId)
        } catch {
          // 合成事件偶尔不支持捕获:还有 blur 和卸载兜底
        }
      }}
      onPointerUp={commit}
      onPointerCancel={commit}
      onLostPointerCapture={commit}
      onKeyUp={commit}
      onBlur={commit}
    />
  )
}

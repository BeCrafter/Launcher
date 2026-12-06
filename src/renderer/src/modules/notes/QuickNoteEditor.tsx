// 便签小窗的正文。CodeMirror 6,但不是主编辑器那套源码模式:
// 光标所在行显示 Markdown 源码,其余行把记号藏起来并排版。
// 文件仍存源码。不带块手柄、选区浮条、大纲。
//
// 实时排版的实现已抽到 lib/editor-live.ts,与日记的主编辑器共用。

import { useEffect, useRef } from 'react'
import { EditorSelection, EditorState, Prec } from '@codemirror/state'
import { EditorView, keymap, placeholder as placeholderExt } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { markdown, insertNewlineContinueMarkup } from '@codemirror/lang-markdown'
import { handleTab, installTabFocusGuard } from '../../lib/editor-tab'
import { continueOnEnter, createLiveExtensions } from '../../lib/editor-live'

interface QuickNoteEditorProps {
  value: string
  onChange: (value: string) => void
  placeholder: string
  /** 每次挂载都从末尾开始。外观面板关掉后组件重建,光标回到末尾 */
  focusOnMount: boolean
  /** 收起时整块不可聚焦、不可键入;编辑器不卸载,展开时省一次重建 */
  inert?: boolean
}

/** 便签编辑器实例:外观面板开关会重建组件,这里只需要「当前挂载的那个」 */
const viewRef = { current: null as EditorView | null }

export function QuickNoteEditor({ value, onChange, placeholder, focusOnMount, inert }: QuickNoteEditorProps): React.JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  useEffect(() => {
    const view = viewRef.current
    if (view === null || view.state.doc.toString().replace(/\n+$/, '') === value) return
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: value },
      selection: EditorSelection.cursor(value.length)
    })
  }, [value])

  useEffect(() => {
    const host = hostRef.current
    if (host === null) return
    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: value,
        extensions: [
          history(),
          markdown(),
          createLiveExtensions(),
          placeholderExt(placeholder),
          EditorView.lineWrapping,
          Prec.highest(
            keymap.of([
              { key: 'Enter', run: (view) => continueOnEnter(view) || insertNewlineContinueMarkup(view) },
              { key: 'Tab', run: (view) => handleTab(view, 'in'), shift: (view) => handleTab(view, 'out') }
            ])
          ),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) onChangeRef.current(update.state.doc.toString().replace(/\n+$/, ''))
          }),
          EditorView.contentAttributes.of({ 'data-quick-note-input': 'true', spellcheck: 'false' })
        ]
      })
    })
    viewRef.current = view
    const removeTabGuard = installTabFocusGuard(view)
    const scroller = view.scrollDOM
    let scrollTimer: ReturnType<typeof setTimeout> | null = null
    const onScroll = (): void => {
      host.classList.add('is-scrolling')
      if (scrollTimer !== null) clearTimeout(scrollTimer)
      scrollTimer = setTimeout(() => host.classList.remove('is-scrolling'), 600)
    }
    scroller.addEventListener('scroll', onScroll)
    // CodeMirror 在行尾按回车会留下结尾换行,便签的标题/正文切分不认这个
    ;(host as HTMLElement & { quickNoteDoc?: () => string }).quickNoteDoc = () =>
      view.state.doc.toString().replace(/\n+$/, '')
    if (focusOnMount) {
      view.focus()
      view.dispatch({ selection: EditorSelection.cursor(view.state.doc.length) })
    }
    return () => {
      scroller.removeEventListener('scroll', onScroll)
      if (scrollTimer !== null) clearTimeout(scrollTimer)
      removeTabGuard()
      view.destroy()
      viewRef.current = null
    }
    // 只在挂载时建一次。外观面板关掉后组件重建,带上当时的正文
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return <div ref={hostRef} className="quick-note-editor md-live" inert={inert === true} />
}

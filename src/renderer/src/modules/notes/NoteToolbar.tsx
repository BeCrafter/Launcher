// 笔记底部工具条:左边是排版按钮,右边是字数或使用提示。
//
// 为什么放在底部而不是顶部:顶部两行已经是「我在哪(路径)+ 这篇挂着什么(关联/标签)」,
// 再往上堆排版按钮会把它挤乱。底部这条更像状态栏 —— 常驻、不抢注意力,需要时才低头看。
//
// **纯预览时整条不渲染**(由调用方决定):排版按钮只对编辑有意义,而留一条只剩字数的空条更怪。
//
// 两个带浮层的按钮(表格 / 网页嵌入)不用 handle:它们要先问用户「多大的表」「嵌哪个地址」,
// 插入时机在用户点确认之后。

import { useEffect, useRef, useState, type RefObject } from 'react'
import { useT } from '../../hooks/useT'
import { useNotesStore } from '../../state/notes-store'
import { Icon } from '../../components/ui/Icon'
import type { IconName } from '../../lib/icon-paths'
import { dataSource } from '../../data'
import { cleanIpcErrorMessage } from '../../lib/ipc-error'
import { encodeNoteAssetPath } from '../../lib/note-asset'
import { tableSkeleton } from '../../lib/note-table'
import { CALLOUT_ICON_NAMES } from '../../lib/block-icons'
import { CALLOUT_KINDS, type CalloutKind } from '../../lib/markdown'
import { rememberLiveSelection } from '../../lib/live-format'
import type { HeadingLevel, ListMarker, NoteEditorHandle } from './NoteEditor'
import { HEADING_LEVELS } from './NoteEditor'
import type { MilkdownHost } from './milkdown/host'
import type { MilkAction } from './milkdown/commands'

interface FormatAction {
  id: string
  icon: IconName
  labelKey: string
  /** 显示在 tooltip 里的快捷键;没有就不显示 */
  shortcut?: string
  run: (h: NoteEditorHandle) => void
  /** 实时档走编辑器命令。没有的话仍走源码档的 run。 */
  live?: MilkAction
  /** true = 与前一个之间画一道分隔 */
  groupStart?: boolean
}

const FORMATS: FormatAction[] = [
  { id: 'bold', icon: 'bold', labelKey: 'notes.fmt.bold', shortcut: '⌘B', run: (h) => h.wrapSelection('**'), live: { kind: 'mark', name: 'bold' } },
  { id: 'italic', icon: 'italic', labelKey: 'notes.fmt.italic', shortcut: '⌘I', run: (h) => h.wrapSelection('*'), live: { kind: 'mark', name: 'italic' } },
  { id: 'code', icon: 'code', labelKey: 'notes.fmt.code', run: (h) => h.wrapSelection('`'), live: { kind: 'mark', name: 'code' } },
  { id: 'highlight', icon: 'highlighter', labelKey: 'notes.fmt.highlight', run: (h) => h.wrapSelection('=='), live: { kind: 'wrap', before: '==' } },
  { id: 'link', icon: 'link', labelKey: 'notes.fmt.link', shortcut: '⌘K', run: (h) => h.wrapSelection('[', '](https://)'), live: { kind: 'link' } },
  { id: 'heading', icon: 'heading', labelKey: 'notes.fmt.heading', groupStart: true, run: (h) => h.prefixLines('## ') },
  { id: 'list', icon: 'list', labelKey: 'notes.fmt.list', run: (h) => h.setListStyle('- ') },
  { id: 'indent', icon: 'indent-increase', labelKey: 'notes.fmt.indent', run: (h) => h.indentBlock('in'), live: { kind: 'indent', dir: 'in' } },
  { id: 'outdent', icon: 'indent-decrease', labelKey: 'notes.fmt.outdent', run: (h) => h.indentBlock('out'), live: { kind: 'indent', dir: 'out' } },
  { id: 'codeBlock', icon: 'square-code', labelKey: 'notes.fmt.codeBlock', groupStart: true, run: (h) => h.insertBlock('```\n\n```', 4), live: { kind: 'codeBlock' } },
  // 图片按钮单独渲染(浮层选图 / 贴链接)。这里的 run 只是类型占位,不会走到。
  { id: 'image', icon: 'image', labelKey: 'notes.fmt.image', run: (h) => h.wrapSelection('![', '](assets/)') },
  { id: 'rule', icon: 'minus', labelKey: 'notes.fmt.rule', run: (h) => h.insertRule(), live: { kind: 'rule' } },
  {
    id: 'details',
    icon: 'square-chevron-down',
    labelKey: 'notes.fmt.details',
    groupStart: true,
    // 源码档从空标题、空正文开始；实时档走 insertDetails，光标直接落在标题上。
    run: (h) => h.insertBlock('<details>\n<summary></summary>\n\n\n</details>', 19),
    live: { kind: 'details' }
  },
  { id: 'sub', icon: 'subscript', labelKey: 'notes.fmt.sub', groupStart: true, run: (h) => h.wrapSelection('~'), live: { kind: 'wrap', before: '~' } },
  { id: 'sup', icon: 'superscript', labelKey: 'notes.fmt.sup', run: (h) => h.wrapSelection('^'), live: { kind: 'wrap', before: '^' } },
  {
    id: 'math',
    icon: 'sigma',
    labelKey: 'notes.fmt.math',
    // 插到文末并与上文隔开:光标可能停在标题行,直接插会把 $$ 粘进行首。
    // 实时档没有单独的公式命令,落到藏着的源码编辑器。
    run: (h) => h.insertBlockBefore(Number.MAX_SAFE_INTEGER, '$$\n\n$$', 3)
  }
]

/**
 * 对齐按钮。段落没有标准对齐语法，源码档用 `<div align>` 包住选中的行。
 * 左对齐是拆掉这层。表格列的 `:--` 另走表格自己的菜单。
 */
const ALIGNS: { id: 'left' | 'center' | 'right'; icon: IconName; labelKey: string }[] = [
  { id: 'left', icon: 'align-left', labelKey: 'notes.fmt.alignLeft' },
  { id: 'center', icon: 'align-center', labelKey: 'notes.fmt.alignCenter' },
  { id: 'right', icon: 'align-right', labelKey: 'notes.fmt.alignRight' }
]

const TABLE_MAX = 8

/** 表格尺寸选择器:拖选行列。比「填两个数字」快,也比「先插一个 3×3 再删」省事 */
const holdSelection = (e: React.MouseEvent): void => {
  rememberLiveSelection()
  e.preventDefault()
}

/** 实时档的选区在 ProseMirror 里。点底栏之前先留一份，按钮才套得到。 */
let liveKeeper: { keepSelection(): void } | null = null

function holdLive(e: React.MouseEvent): void {
  liveKeeper?.keepSelection()
  holdSelection(e)
}

function TablePicker({
  onPick,
  onClose
}: {
  onPick: (rows: number, cols: number) => void
  onClose: () => void
}): React.JSX.Element {
  const t = useT()
  const [size, setSize] = useState({ r: 0, c: 0 })
  const boxRef = useRef<HTMLDivElement | null>(null)

  // 点到别处就收起来。用 pointerdown 而不是 click:后者要等鼠标抬起,
  // 期间工具栏上的其它按钮会被这一层挡住一次
  useEffect(() => {
    const onDown = (e: PointerEvent): void => {
      if (!boxRef.current?.contains(e.target as Node)) onClose()
    }
    window.addEventListener('pointerdown', onDown)
    return () => window.removeEventListener('pointerdown', onDown)
  }, [onClose])

  return (
    <div className="notes-table-picker" ref={boxRef} role="dialog" aria-label={t('notes.fmt.table')}>
      <div className="notes-table-grid" onMouseLeave={() => setSize({ r: 0, c: 0 })}>
        {Array.from({ length: TABLE_MAX }, (_, r) => (
          <div key={r} className="notes-table-grid-row">
            {Array.from({ length: TABLE_MAX }, (_, c) => (
              <button
                key={c}
                type="button"
                tabIndex={-1}
                className={'notes-table-cell' + (r < size.r && c < size.c ? ' on' : '')}
                onMouseEnter={() => setSize({ r: r + 1, c: c + 1 })}
                onFocus={() => setSize({ r: r + 1, c: c + 1 })}
                onMouseDown={holdLive}
                onClick={() => onPick(r + 1, c + 1)}
                aria-label={`${r + 1} × ${c + 1}`}
              />
            ))}
          </div>
        ))}
      </div>
      <div className="notes-table-size">
        {size.r > 0
          ? t('notes.table.size').replace('{R}', String(size.r)).replace('{C}', String(size.c))
          : t('notes.table.pick')}
      </div>
    </div>
  )
}

/**
 * 引用样式选择器:普通引用 + 五种提示块,与块菜单里那排引用样式**同源**
 * (图标都出自 `CALLOUT_ICON_NAMES`)。往上开 —— 工具条贴着窗口底边,往下开会被切掉。
 */
function QuotePicker({
  onPick,
  onClose
}: {
  onPick: (kind: CalloutKind | null) => void
  onClose: () => void
}): React.JSX.Element {
  const t = useT()
  const boxRef = useRef<HTMLDivElement | null>(null)

  // 与 TablePicker 同一套关法:pointerdown 比 click 早一层,别处按下立即收起
  useEffect(() => {
    const onDown = (e: PointerEvent): void => {
      if (!boxRef.current?.contains(e.target as Node)) onClose()
    }
    window.addEventListener('pointerdown', onDown)
    return () => window.removeEventListener('pointerdown', onDown)
  }, [onClose])

  const plain = t('notes.fmt.quote')
  return (
    <div className="notes-quote-picker" ref={boxRef} role="dialog" aria-label={t('notes.blockMenu.quoteStyle')}>
      <button type="button" title={plain} aria-label={plain} onMouseDown={holdLive} onClick={() => onPick(null)}>
        <Icon name="text-quote" />
      </button>
      {CALLOUT_KINDS.map((kind) => {
        const label = t(`notes.callout.${kind}`)
        return (
          <button
            key={kind}
            type="button"
            title={label}
            aria-label={label}
            onMouseDown={holdLive}
            onClick={() => onPick(kind)}
          >
            <Icon name={CALLOUT_ICON_NAMES[kind]} />
          </button>
        )
      })}
    </div>
  )
}

/**
 * 标题级别选择器。工具栏的 H 按钮不再固定写二级 —— 打开这一排 H1–H7,
 * 与块菜单里那排层级按钮同一份数据(`HEADING_LEVELS`)。
 * 往上开:工具条贴着窗口底边,往下开会被切掉。
 */
function HeadingPicker({
  onPick,
  onClose
}: {
  onPick: (level: HeadingLevel) => void
  onClose: () => void
}): React.JSX.Element {
  const t = useT()
  const boxRef = useRef<HTMLDivElement | null>(null)

  // 与 TablePicker / QuotePicker 同一套关法
  useEffect(() => {
    const onDown = (e: PointerEvent): void => {
      if (!boxRef.current?.contains(e.target as Node)) onClose()
    }
    window.addEventListener('pointerdown', onDown)
    return () => window.removeEventListener('pointerdown', onDown)
  }, [onClose])

  return (
    <div className="notes-heading-picker" ref={boxRef} role="dialog" aria-label={t('notes.fmt.headingLevels')}>
      {HEADING_LEVELS.map((level) => {
        const label = t(`notes.insert.heading${level}`)
        return (
          <button key={level} type="button" title={label} aria-label={label} onMouseDown={holdLive} onClick={() => onPick(level)}>
            H{level}
          </button>
        )
      })}
    </div>
  )
}

/**
 * 列表样式选择器:无序 / 有序 / 任务,三种类型互斥。
 * 与块菜单里那排列表按钮同一组图标与标签 —— 同一个动作不该在两种地方长得不一样。
 */
function ListPicker({
  onPick,
  onClose
}: {
  onPick: (marker: ListMarker) => void
  onClose: () => void
}): React.JSX.Element {
  const t = useT()
  const boxRef = useRef<HTMLDivElement | null>(null)

  // 与 TablePicker / QuotePicker / HeadingPicker 同一套关法
  useEffect(() => {
    const onDown = (e: PointerEvent): void => {
      if (!boxRef.current?.contains(e.target as Node)) onClose()
    }
    window.addEventListener('pointerdown', onDown)
    return () => window.removeEventListener('pointerdown', onDown)
  }, [onClose])

  const options: { marker: ListMarker; icon: IconName; labelKey: string }[] = [
    { marker: '- ', icon: 'list', labelKey: 'notes.fmt.list' },
    { marker: '1. ', icon: 'list-ordered', labelKey: 'notes.blockMenu.orderedList' },
    { marker: '- [ ] ', icon: 'square-check-big', labelKey: 'notes.fmt.task' }
  ]
  return (
    <div className="notes-list-picker" ref={boxRef} role="dialog" aria-label={t('notes.blockMenu.listStyle')}>
      {options.map((option) => {
        const label = t(option.labelKey)
        return (
          <button
            key={option.marker}
            type="button"
            title={label}
            aria-label={label}
            onMouseDown={holdLive}
            onClick={() => onPick(option.marker)}
          >
            <Icon name={option.icon} />
          </button>
        )
      })}
    </div>
  )
}

/**
 * 图片入口:三种加图方式放在同一个浮层里 —— 拖入 / 粘贴、本地选文件、贴链接。
 *
 * 以前这颗按钮直接把 `![](assets/)` 套到选区上:没选区时只是插一段空地址,
 * 光标还会因为行内图片节点不占文字而跳到别处。现在按钮只开浮层,真正插入
 * 发生在用户选好图 / 贴好链接之后,写回也按图片节点单独对光标。
 *
 * 图片落到笔记库的 assets/ —— 与源码档的粘贴 / 拖入同一个位置(saveAsset),
 * 不是每篇笔记各建一个目录:预览协议只从笔记根目录的 assets/ 取附件。
 */
function ImagePicker({
  onPick,
  onClose
}: {
  onPick: (sources: readonly string[]) => void
  onClose: () => void
}): React.JSX.Element {
  const t = useT()
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const boxRef = useRef<HTMLDivElement | null>(null)
  const urlRef = useRef<HTMLInputElement | null>(null)
  const fileRef = useRef<HTMLInputElement | null>(null)

  // 与 TablePicker 同一套关法:别处按下立即收起
  useEffect(() => {
    const onDown = (e: PointerEvent): void => {
      if (!boxRef.current?.contains(e.target as Node)) onClose()
    }
    window.addEventListener('pointerdown', onDown)
    return () => window.removeEventListener('pointerdown', onDown)
  }, [onClose])

  // 焦点放在链接输入框:⌘V 贴图片文件时事件冒泡到面板(存本地),
  // 贴文字链接时直接落进输入框 —— 两种「粘贴」都不用先点一下。
  useEffect(() => {
    urlRef.current?.focus()
  }, [])

  const save = async (files: readonly File[]): Promise<void> => {
    const images = files.filter((file) => file.type.startsWith('image/'))
    if (images.length === 0) return
    setBusy(true)
    setError(null)
    try {
      const sources: string[] = []
      for (const file of images) {
        const data = await file.arrayBuffer()
        const { relPath } = await dataSource().notes.saveAsset({
          fileName: file.name !== '' ? file.name : 'pasted.png',
          data
        })
        sources.push(relPath)
      }
      onPick(sources)
    } catch (err) {
      setError(cleanIpcErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const submitUrl = (): void => {
    const value = url.trim()
    if (value === '') return
    onPick([value])
  }

  /** 面板本身可以贴、可以拖;粘的是文字(链接)时不拦,让它落到输入框里。 */
  const onPaste = (e: React.ClipboardEvent): void => {
    const files = [...e.clipboardData.files]
    if (!files.some((file) => file.type.startsWith('image/'))) return
    e.preventDefault()
    void save(files)
  }

  return (
    <div
      ref={boxRef}
      className={'notes-image-picker' + (dragging ? ' dragging' : '')}
      role="dialog"
      aria-label={t('notes.fmt.image')}
      tabIndex={-1}
      onPaste={onPaste}
      onDragOver={(e) => {
        e.preventDefault()
        setDragging(true)
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault()
        setDragging(false)
        void save([...e.dataTransfer.files])
      }}
    >
      <button
        type="button"
        className="notes-image-drop"
        disabled={busy}
        onMouseDown={holdLive}
        onClick={() => fileRef.current?.click()}
      >
        <Icon name="image" />
        <span>{busy ? t('notes.image.saving') : t('notes.image.drop')}</span>
        <span className="notes-image-sub">{t('notes.image.paste')}</span>
      </button>
      <div className="notes-image-link">
        <input
          ref={urlRef}
          type="url"
          value={url}
          placeholder={t('notes.image.link')}
          aria-label={t('notes.image.link')}
          dir="ltr"
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              submitUrl()
            }
          }}
        />
        <button
          type="button"
          className="notes-image-insert"
          disabled={busy || url.trim() === ''}
          onMouseDown={holdLive}
          onClick={submitUrl}
        >
          {t('notes.image.insert')}
        </button>
      </div>
      {error !== null && <div className="notes-image-error">{error}</div>}
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(e) => {
          const files = [...(e.target.files ?? [])]
          e.target.value = ''
          void save(files)
        }}
      />
    </div>
  )
}

/** 生成 GFM 表格骨架。表头给占位名,空表头在预览里是一片看不出边界的格子 */export function NoteToolbar({
  handleRef,
  body,
  onDiagram,
  onEmbed,
  liveHost = null
}: {
  handleRef: RefObject<NoteEditorHandle | null>
  body: string
  /** 图表不走 handle:它要开对话框,插入时机在用户点「插入」之后 */
  onDiagram: () => void
  onEmbed: () => void
  /** 实时档的编辑器。给了就走它的命令，源码档不传。 */
  liveHost?: MilkdownHost | null
}): React.JSX.Element {
  const t = useT()
  const viewMode = useNotesStore((s) => s.viewMode)
  const scrollSync = useNotesStore((s) => s.scrollSync)
  const setViewMode = useNotesStore((s) => s.setViewMode)
  const toggleScrollSync = useNotesStore((s) => s.toggleScrollSync)
  const empty = body.trim() === ''
  const [tableOpen, setTableOpen] = useState(false)
  const [quoteOpen, setQuoteOpen] = useState(false)
  const [headingOpen, setHeadingOpen] = useState(false)
  const [listOpen, setListOpen] = useState(false)
  const [imageOpen, setImageOpen] = useState(false)

  const live = (action: MilkAction): boolean => liveHost !== null && liveHost.run(action)
  liveKeeper = liveHost

  const applyQuote = (kind: CalloutKind | null): void => {
    setQuoteOpen(false)
    if (live({ kind: 'quote', callout: kind })) return
    handleRef.current?.applyQuote(kind)
  }

  const applyHeading = (level: HeadingLevel): void => {
    setHeadingOpen(false)
    if (live({ kind: 'heading', level })) return
    handleRef.current?.setHeadingSelection(level)
  }

  const applyList = (marker: ListMarker): void => {
    setListOpen(false)
    if (live({ kind: 'list', marker })) return
    handleRef.current?.setListStyle(marker)
  }

  const run = (a: FormatAction): void => {
    if (a.live !== undefined && live(a.live)) return
    const handle = handleRef.current
    if (handle === null) return
    a.run(handle)
  }

  /**
   * 图片浮层交回地址(本地保存后的相对路径,或用户贴的链接)。
   * 实时档走图片改写(写回整篇);源码档插在 CodeMirror 的光标处。
   * 多张图逐张插 —— 每插一张光标都在图片右侧,下一张自然接在后面。
   */
  const insertImages = (sources: readonly string[]): void => {
    setImageOpen(false)
    for (const src of sources) {
      if (live({ kind: 'image', url: src })) continue
      const target = /^(?:[a-z][a-z0-9+.-]*:|\/|~)/i.test(src) ? src : encodeNoteAssetPath(src)
      handleRef.current?.insertBlock(`![](${target})`)
    }
  }

  const insertTable = (rows: number, cols: number): void => {
    setTableOpen(false)
    if (live({ kind: 'table', rows, cols, colName: (i) => t('notes.table.col').replace('{N}', String(i)) })) return
    handleRef.current?.insertBlock(tableSkeleton(rows, cols, (i) => t('notes.table.col').replace('{N}', String(i))))
  }

  return (
    <div className="notes-toolbar">
      <div className="notes-toolbar-fmt">
        {FORMATS.map((a) => {
          if (a.id === 'heading') {
            // 标题不是「一律二级」:点开选 H1–H10(与块菜单同一份层级列表)
            return (
              <div key={a.id} className="notes-fmt-group group-start">
                <button
                  type="button"
                  className={'notes-fmt-btn' + (headingOpen ? ' active' : '')}
                  title={t('notes.fmt.headingLevels')}
                  aria-label={t('notes.fmt.headingLevels')}
                  aria-expanded={headingOpen}
                  onMouseDown={holdLive}
                  onClick={() => setHeadingOpen((v) => !v)}
                >
                  <Icon name={a.icon} />
                </button>
                {headingOpen && <HeadingPicker onPick={applyHeading} onClose={() => setHeadingOpen(false)} />}
              </div>
            )
          }
          if (a.id === 'image') {
            // 图片不是「往选区里套一对括号」:点开选图 / 贴图 / 贴链接
            return (
              <div key={a.id} className="notes-fmt-group">
                <button
                  type="button"
                  className={'notes-fmt-btn' + (imageOpen ? ' active' : '')}
                  title={t('notes.fmt.image')}
                  aria-label={t('notes.fmt.image')}
                  aria-expanded={imageOpen}
                  onMouseDown={holdLive}
                  onClick={() => setImageOpen((v) => !v)}
                >
                  <Icon name={a.icon} />
                </button>
                {imageOpen && <ImagePicker onPick={insertImages} onClose={() => setImageOpen(false)} />}
              </div>
            )
          }
          if (a.id === 'list') {
            // 列表也不再固定无序:点开选无序 / 有序 / 任务
            return (
              <div key={a.id} className="notes-fmt-group">
                <button
                  type="button"
                  className={'notes-fmt-btn' + (listOpen ? ' active' : '')}
                  title={t('notes.blockMenu.listStyle')}
                  aria-label={t('notes.blockMenu.listStyle')}
                  aria-expanded={listOpen}
                  onMouseDown={holdLive}
                  onClick={() => setListOpen((v) => !v)}
                >
                  <Icon name={a.icon} />
                </button>
                {listOpen && <ListPicker onPick={applyList} onClose={() => setListOpen(false)} />}
              </div>
            )
          }
          return (
            <button
              key={a.id}
              type="button"
              className={'notes-fmt-btn' + (a.groupStart === true ? ' group-start' : '')}
              title={a.shortcut !== undefined ? `${t(a.labelKey)} · ${a.shortcut}` : t(a.labelKey)}
              aria-label={t(a.labelKey)}
              onMouseDown={holdLive}
              onClick={() => run(a)}
            >
              <Icon name={a.icon} />
            </button>
          )
        })}
        {ALIGNS.map((a, i) => (
          <button
            key={a.id}
            type="button"
            className={'notes-fmt-btn' + (i === 0 ? ' group-start' : '')}
            title={t(a.labelKey)}
            aria-label={t(a.labelKey)}
            onMouseDown={holdLive}
            onClick={() => run({ id: a.id, icon: a.icon, labelKey: a.labelKey, live: { kind: 'align', dir: a.id }, run: (h) => h.alignBlock(a.id) })}
          >
            <Icon name={a.icon} />
          </button>
        ))}
        {/* 引用样式:与表格按钮同构 —— 带浮层,点开选普通引用或提示块 */}
        <div className="notes-fmt-group group-start">
          <button
            type="button"
            className={'notes-fmt-btn' + (quoteOpen ? ' active' : '')}
            title={t('notes.fmt.quote')}
            aria-label={t('notes.fmt.quote')}
            aria-expanded={quoteOpen}
            onMouseDown={holdLive}
            onClick={() => setQuoteOpen((v) => !v)}
          >
            <Icon name="text-quote" />
          </button>
          {quoteOpen && <QuotePicker onPick={applyQuote} onClose={() => setQuoteOpen(false)} />}
        </div>
        <div className="notes-fmt-group group-start">
          <button
            type="button"
            className={'notes-fmt-btn' + (tableOpen ? ' active' : '')}
            title={t('notes.fmt.table')}
            aria-label={t('notes.fmt.table')}
            aria-expanded={tableOpen}
            onMouseDown={holdLive}
            onClick={() => setTableOpen((v) => !v)}
          >
            <Icon name="table" />
          </button>
          {tableOpen && <TablePicker onPick={insertTable} onClose={() => setTableOpen(false)} />}
        </div>
        <div className="notes-fmt-group">
          <button
            type="button"
            className="notes-fmt-btn"
            title={t('notes.fmt.embed')}
            aria-label={t('notes.fmt.embed')}
            onMouseDown={holdLive}
            onClick={onEmbed}
          >
            <Icon name="globe" />
          </button>
          <button
            type="button"
            className="notes-fmt-btn"
            title={t('notes.fmt.diagram')}
            aria-label={t('notes.fmt.diagram')}
            onMouseDown={holdLive}
            onClick={onDiagram}
          >
            <Icon name="workflow" />
          </button>
        </div>
      </div>
      <span className="notes-toolbar-spacer" />
      {/* 分栏是源码的布局，不是笔记的属性。只在源码下出现，放在字数左边。 */}
      {viewMode !== 'live' && (
        <span className="notes-toolbar-layout">
          <button
            type="button"
            className={'notes-layout-btn' + (viewMode === 'split' ? ' active' : '')}
            title={t('notes.mode.split')}
            aria-label={t('notes.mode.split')}
            aria-pressed={viewMode === 'split'}
            onMouseDown={holdLive}
            onClick={() => setViewMode(viewMode === 'split' ? 'edit' : 'split')}
          >
            <i className="fa-solid fa-table-columns" />
          </button>
          {viewMode === 'split' && (
            <button
              type="button"
              className={'notes-sync-btn' + (scrollSync ? ' active' : '')}
              title={scrollSync ? t('notes.sync.on') : t('notes.sync.off')}
              aria-label={t('notes.sync.label')}
              aria-pressed={scrollSync}
              onMouseDown={holdLive}
              onClick={toggleScrollSync}
            >
              <i className={scrollSync ? 'fa-solid fa-link' : 'fa-solid fa-link-slash'} />
            </button>
          )}
        </span>
      )}
      {empty ? (
        // 空笔记时字数没有意义,不如换成一句「这里能做什么」
        <span className="notes-toolbar-hint">{t('notes.fmt.hint')}</span>
      ) : (
        <span className="notes-toolbar-count">{t('notes.fmt.chars').replace('{N}', String(body.length))}</span>
      )}
    </div>
  )
}

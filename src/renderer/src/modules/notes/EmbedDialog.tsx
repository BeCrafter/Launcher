// 网页嵌入对话框。
//
// 两条路径,代价完全不同,所以界面上必须说清楚:
//   · 相对路径(assets/report.html)→ 走笔记目录的自定义协议,**不发任何网络请求**;
//   · http(s) 地址 → 预览会**直接去那个地址取页面**。
// 后者是用户明确要的能力(见 docs/help.md),但它与「本地优先、无遥测」是冲突的,
// 所以提示写在输入框下面,而不是藏在文档里。

import { useEffect, useRef, useState } from 'react'
import { useT } from '../../hooks/useT'
import { Modal } from '../../components/Modal'

const HEIGHTS = [240, 380, 520, 720] as const

export function EmbedDialog({
  open,
  initial = null,
  onClose,
  onInsert
}: {
  open: boolean
  /**
   * 编辑已有嵌入时带进来的地址与高度；null = 新建。
   * 高度可能是拖角柄拖出来的任意值，不在预设里也要回显。
   */
  initial?: { url: string; height: number | null } | null
  onClose: () => void
  onInsert: (spec: { url: string; height: number | null }) => void
}): React.JSX.Element | null {
  const t = useT()
  const [url, setUrl] = useState('')
  const [height, setHeight] = useState<number | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)

  // 每次打开都按初始值重来:新建清空，编辑带回当前地址 / 高度
  useEffect(() => {
    if (!open) return
    setUrl(initial?.url ?? '')
    setHeight(initial?.height ?? null)
    requestAnimationFrame(() => inputRef.current?.focus())
  }, [open, initial?.url, initial?.height])

  if (!open) return null

  const editing = initial !== null
  const trimmed = url.trim()
  const remote = /^https?:\/\//i.test(trimmed)
  // 拖出来的高度不在预设档里:补一个当前值的按钮，否则打开编辑框看不出它定过多高。
  const heights =
    height !== null && !(HEIGHTS as readonly number[]).includes(height)
      ? [...HEIGHTS, height].sort((a, b) => a - b)
      : [...HEIGHTS]

  const submit = (): void => {
    if (trimmed === '') return
    onInsert({ url: trimmed, height })
    onClose()
  }

  return (
    <Modal id="embedDialog" open={open} onClose={onClose}>
      <div className="modal-box embed-box">
        <div className="modal-hdr">
          <span className="modal-title">
            <i className="fa-solid fa-globe" style={{ color: 'var(--accent2)', marginRight: 7 }} />
            <span>{t(editing ? 'notes.embed.editTitle' : 'notes.embed.title')}</span>
          </span>
          <button className="modal-close" onClick={onClose} aria-label={t('common.close')}>
            <i className="fa-solid fa-xmark" />
          </button>
        </div>

        <div className="modal-body embed-body">
          <label className="embed-label" htmlFor="embed-url">
            {t('notes.embed.url')}
          </label>
          <input
            id="embed-url"
            ref={inputRef}
            className="embed-input"
            value={url}
            spellCheck={false}
            placeholder={t('notes.embed.urlPlaceholder')}
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') submit()
            }}
          />

          <label className="embed-label">{t('notes.embed.height')}</label>
          <div className="embed-heights">
            <button
              type="button"
              className={'embed-height' + (height === null ? ' active' : '')}
              onClick={() => setHeight(null)}
            >
              {t('notes.embed.heightAuto')}
            </button>
            {heights.map((h) => (
              <button
                key={h}
                type="button"
                className={'embed-height' + (height === h ? ' active' : '')}
                onClick={() => setHeight(h)}
              >
                {h}px
              </button>
            ))}
          </div>

          {/* 远程地址那条路会发网络请求 —— 说在明面上 */}
          <div className={'embed-hint' + (remote ? ' warn' : '')}>
            <i className={'fa-solid ' + (remote ? 'fa-tower-broadcast' : 'fa-hard-drive')} />
            <span>{t('notes.embed.hint')}</span>
          </div>
        </div>

        <div className="modal-footer">
          <button className="d-btn" onClick={onClose}>
            <span>{t('common.cancel')}</span>
          </button>
          <button className="d-btn accent" disabled={trimmed === ''} onClick={submit}>
            <i className="fa-solid fa-check" />{' '}
            <span>{t(editing ? 'notes.embed.save' : 'notes.embed.insert')}</span>
          </button>
        </div>
      </div>
    </Modal>
  )
}

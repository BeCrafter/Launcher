// 对齐包裹块里正文的编辑框。
//
// 对齐块在实时档里是预览画出来的只读一块（标签行 + 排好的正文），正文本身仍是
// Markdown。这里用源码框编辑「两个标签之间」的内容，保存时只换中间那几行，
// 开 / 闭标签与方向留给底栏的对齐按钮。

import { useEffect, useRef, useState } from 'react'
import { useT } from '../../hooks/useT'
import { Modal } from '../../components/Modal'

export function AlignDialog({
  open,
  initial = null,
  onClose,
  onSave
}: {
  open: boolean
  initial?: { inner: string } | null
  onClose: () => void
  onSave: (inner: string) => void
}): React.JSX.Element | null {
  const t = useT()
  const [inner, setInner] = useState('')
  const areaRef = useRef<HTMLTextAreaElement | null>(null)

  useEffect(() => {
    if (!open) return
    setInner(initial?.inner ?? '')
    requestAnimationFrame(() => {
      areaRef.current?.focus()
      areaRef.current?.select()
    })
  }, [open, initial?.inner])

  if (!open) return null

  const submit = (): void => {
    onSave(inner)
    onClose()
  }

  return (
    <Modal id="alignDialog" open={open} onClose={onClose}>
      <div className="modal-box embed-box align-box">
        <div className="modal-hdr">
          <span className="modal-title">
            <i
              className="fa-solid fa-align-center"
              style={{ color: 'var(--accent2)', marginRight: 7 }}
            />
            <span>{t('notes.align.editTitle')}</span>
          </span>
          <button className="modal-close" onClick={onClose} aria-label={t('common.close')}>
            <i className="fa-solid fa-xmark" />
          </button>
        </div>

        <div className="modal-body embed-body">
          <label className="embed-label" htmlFor="align-inner">
            {t('notes.align.body')}
          </label>
          <textarea
            id="align-inner"
            ref={areaRef}
            className="embed-input align-input"
            rows={8}
            spellCheck={false}
            value={inner}
            onChange={(e) => setInner(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit()
            }}
          />
          <div className="embed-hint">
            <i className="fa-solid fa-align-center" />
            <span>{t('notes.align.hint')}</span>
          </div>
        </div>

        <div className="modal-footer">
          <button className="d-btn" onClick={onClose}>
            <span>{t('common.cancel')}</span>
          </button>
          <button className="d-btn accent" onClick={submit}>
            <i className="fa-solid fa-check" /> <span>{t('notes.align.save')}</span>
          </button>
        </div>
      </div>
    </Modal>
  )
}

// 块级公式的编辑框。
//
// 公式没有「围栏语言 + 正文」之外的界面,Milkdown / 预览里画出来就是一张图。
// 这里给一个最小对话框:每个字符都直接写回 ` ```math ` 围栏或 `$$…$$` 块,
// 下面实时预览 TeX 渲染结果 —— 语法错了 MathBlock 自己会把原文和报错摆出来。

import { useEffect, useRef, useState } from 'react'
import { useT } from '../../hooks/useT'
import { Modal } from '../../components/Modal'
import { MathBlock } from './MathBlock'

export function MathDialog({
  open,
  initial = null,
  onClose,
  onSave
}: {
  open: boolean
  /** 正在编辑的那段公式的 TeX 源码;null = 没打开 */
  initial?: { tex: string } | null
  onClose: () => void
  onSave: (tex: string) => void
}): React.JSX.Element | null {
  const t = useT()
  const [tex, setTex] = useState('')
  const areaRef = useRef<HTMLTextAreaElement | null>(null)

  useEffect(() => {
    if (!open) return
    setTex(initial?.tex ?? '')
    requestAnimationFrame(() => {
      areaRef.current?.focus()
      areaRef.current?.select()
    })
  }, [open, initial?.tex])

  if (!open) return null

  const value = tex.trim()
  const submit = (): void => {
    if (value === '') return
    onSave(tex)
    onClose()
  }

  return (
    <Modal id="mathDialog" open={open} onClose={onClose}>
      <div className="modal-box embed-box math-box">
        <div className="modal-hdr">
          <span className="modal-title">
            <i
              className="fa-solid fa-square-root-variable"
              style={{ color: 'var(--accent2)', marginRight: 7 }}
            />
            <span>{t('notes.math.editTitle')}</span>
          </span>
          <button className="modal-close" onClick={onClose} aria-label={t('common.close')}>
            <i className="fa-solid fa-xmark" />
          </button>
        </div>

        <div className="modal-body embed-body">
          <label className="embed-label" htmlFor="math-tex">
            {t('notes.math.tex')}
          </label>
          <textarea
            id="math-tex"
            ref={areaRef}
            className="embed-input math-input"
            rows={6}
            spellCheck={false}
            value={tex}
            placeholder={'E = mc^2'}
            onChange={(e) => setTex(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit()
            }}
          />
          <div className="math-preview" aria-live="polite">
            {value === '' ? (
              <span className="math-preview-empty">{t('notes.math.empty')}</span>
            ) : (
              <MathBlock tex={tex} display />
            )}
          </div>
        </div>

        <div className="modal-footer">
          <button className="d-btn" onClick={onClose}>
            <span>{t('common.cancel')}</span>
          </button>
          <button className="d-btn accent" disabled={value === ''} onClick={submit}>
            <i className="fa-solid fa-check" /> <span>{t('notes.math.save')}</span>
          </button>
        </div>
      </div>
    </Modal>
  )
}

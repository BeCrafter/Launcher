// 预览里的 mermaid 代码块。
//
// 三件事在这里收口:
//   · **异步渲染 + 缓存** —— 预览每敲一个字就整篇重渲染,同一张图不能被反复重画;
//     缓存键带上主题,深浅色切换会自然失效重画。
//   · **注入** —— mermaid 只给 SVG 字符串,注入是躲不开的。这里用 ref + innerHTML,
//     而不是 React 的 dangerouslySetInnerHTML:React 全程不知道这棵子树存在,
//     也就没有任何人能把用户输入送进来。净化在 lib/mermaid-render.ts 里做(两道闸)。
//   · **失败要说人话** —— 语法错了就把 mermaid 的报错和源码一起摆出来,
//     而不是留一块空白让人以为图丢了。

import { useEffect, useMemo, useRef, useState } from 'react'
import { useT } from '../../hooks/useT'
import { useEffectiveTheme } from '../../hooks/useEffectiveTheme'
import { renderMermaid, type MermaidResult } from '../../lib/mermaid-render'
import { isMermaidGantt, parseMermaidGantt } from '../../lib/mermaid-gantt'
import { showToast } from '../../lib/utils'
import { useLightboxStore } from '../../state/lightbox-store'
import { GanttView } from './GanttView'

/** 源码 + 主题 → 结果。跨组件实例共享,所以放在模块级而不是 useRef。 */
const CACHE_MAX = 32
const cache = new Map<string, MermaidResult>()

function cacheKey(code: string, theme: string): string {
  return `${theme}\u0000${code}`
}

function cacheGet(key: string): MermaidResult | undefined {
  const hit = cache.get(key)
  if (hit === undefined) return undefined
  cache.delete(key)
  cache.set(key, hit)
  return hit
}

function cacheSet(key: string, value: MermaidResult): void {
  cache.set(key, value)
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string)
}

/** 把 SVG 灌进容器。容器由 React 渲染但内容不由 React 管 —— 见文件头注释。 */
function useSvg(
  hostRef: React.RefObject<HTMLDivElement | null>,
  svg: string | null,
  active: boolean
): void {
  // active 必须进依赖:切到交互甘特时静态容器会卸载(hostRef 变 null,清理把内容清掉),
  // 切回来是同一次 svg 值 —— 只看 [svg] 的话 effect 不会再跑,静态图就空了。
  useEffect(() => {
    const host = hostRef.current
    if (host === null) return
    host.innerHTML = active ? (svg ?? '') : ''
    return () => {
      host.innerHTML = ''
    }
  }, [hostRef, svg, active])
}

export function MermaidBlock({
  code,
  onEdit,
  onUpdateSource
}: {
  code: string
  /** 不传 = 只读(帮助页/AI 消息之类的场合)。传了才出现「编辑」 */
  onEdit?: (code: string) => void
  /** 传了才出现「编辑排期」:静态 SVG 与交互甘特之间切换,改动回写源码 */
  onUpdateSource?: (code: string) => void
}): React.JSX.Element {
  const t = useT()
  const theme = useEffectiveTheme()
  const key = cacheKey(code, theme)
  const [view, setView] = useState<'chart' | 'gantt'>('chart')
  const isGantt = useMemo(() => isMermaidGantt(code), [code])
  const gantt = useMemo(
    () => (view === 'gantt' && isGantt ? parseMermaidGantt(code) : null),
    [view, isGantt, code]
  )

  // 命中缓存时同步拿到结果 —— 否则每敲一个字都会先闪一下「渲染中」
  const cached = useMemo(() => cacheGet(key), [key])
  const [async_, setAsync] = useState<{ key: string; result: MermaidResult } | null>(null)
  const result = cached ?? (async_?.key === key ? async_.result : null)

  const hostRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (cached !== undefined) return
    let alive = true
    void renderMermaid(code, theme).then((r) => {
      cacheSet(key, r)
      if (alive) setAsync({ key, result: r })
    })
    return () => {
      alive = false
    }
  }, [key, code, theme, cached])

  useSvg(hostRef, result?.svg ?? null, gantt === null)

  const copy = (): void => {
    void navigator.clipboard
      .writeText(code)
      .then(() => showToast(t('notes.diagram.copied'), '#60a5fa', 'fa-clipboard-check'))
      .catch(() => showToast(t('notes.diagram.copyFailed'), '#f87171', 'fa-circle-exclamation'))
  }

  // 正文图与工具条按钮同一个入口:全屏查看器负责缩放/拖动,本组件不再自带遮罩
  const openSvg = (): void => {
    if (result?.svg == null) return
    useLightboxStore.getState().open({
      kind: 'svg',
      svg: result.svg,
      label: t('lightbox.diagram')
    })
  }

  return (
    <div className="md-mermaid">
      <div className="md-mermaid-tools">
        <button type="button" title={t('notes.diagram.copy')} onClick={copy}>
          <i className="fa-regular fa-copy" />
        </button>
        {isGantt && onUpdateSource && (
          <button
            type="button"
            className="md-mermaid-gantt-toggle"
            data-gantt-toggle
            data-active={view === 'gantt' ? 'true' : undefined}
            title={view === 'gantt' ? t('notes.gantt.toChart') : t('notes.gantt.toGantt')}
            aria-pressed={view === 'gantt'}
            onClick={() => setView((current) => (current === 'gantt' ? 'chart' : 'gantt'))}
          >
            <i className={view === 'gantt' ? 'fa-solid fa-image' : 'fa-solid fa-timeline'} />
          </button>
        )}
        {result?.svg != null && (
          <button type="button" title={t('notes.diagram.zoom')} onClick={openSvg}>
            <i className="fa-solid fa-up-right-and-down-left-from-center" />
          </button>
        )}
        {onEdit && (
          <button type="button" title={t('notes.diagram.edit')} onClick={() => onEdit(code)}>
            <i className="fa-solid fa-pen" />
          </button>
        )}
      </div>

      {gantt !== null ? (
        <GanttView code={code} model={gantt} onCommit={onUpdateSource} />
      ) : (
        <>
          {result === null && (
            <div className="md-mermaid-state">
              <i className="fa-solid fa-spinner fa-spin" />
              <span>{t('notes.diagram.rendering')}</span>
            </div>
          )}

          {result !== null && result.error !== null && (
            <div className="md-mermaid-error">
              <div className="md-mermaid-error-hd">
                <i className="fa-solid fa-triangle-exclamation" />
                <span>{t('notes.diagram.error')}</span>
              </div>
              <div className="md-mermaid-error-msg">{result.error}</div>
              <pre className="md-code md-mermaid-error-src">
                <code>{code}</code>
              </pre>
            </div>
          )}

          {/* 有图才挂这个容器:空容器会把 SVG 的宽度撑成 0,后续布局会跳 */}
          {result?.svg != null && (
            <div className="md-mermaid-canvas" onClick={openSvg}>
              <div className="md-mermaid-svg" ref={hostRef} />
            </div>
          )}
        </>
      )}
    </div>
  )
}

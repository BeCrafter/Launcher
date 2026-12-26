// 全局 Toast(单条;色值映射表逐字保留自 demo utils.js showToast)
import { useUiStore } from '../../state/ui-store'

function resolveColor(color: string | undefined, isLight: boolean): string {
  const map: Record<string, string> = {
    '#60a5fa': 'var(--blue)',
    '#4ade80': 'var(--green)',
    '#22d3ee': 'var(--cyan)',
    '#f87171': 'var(--red)',
    '#ef8080': 'var(--red)',
    '#fbbf24': 'var(--yellow)',
    '#eec04d': 'var(--yellow)',
    '#f59e0b': 'var(--yellow)',
    '#facc15': 'var(--yellow)',
    '#fb923c': 'var(--orange)',
    '#f97316': 'var(--brew)',
    '#a78bfa': 'var(--accent2)',
    '#2997ff': 'var(--accent2)',
    '#38a3f1': 'var(--accent2)',
    accent: 'var(--accent2)',
    '#8888aa': 'var(--muted)',
    '#888888': 'var(--muted)',
    '#888': 'var(--muted)'
  }
  return (color && map[color]) || color || (isLight ? 'var(--green-ink)' : 'var(--green-ink)')
}

export function Toast(): React.JSX.Element {
  const toast = useUiStore((s) => s.toast)
  const isLight = document.body.classList.contains('light-theme')
  return (
    <div id="toast" className={toast ? 'show' : ''}>
      <i
        className={`fa-solid ${toast?.icon ?? 'fa-check-circle'}`}
        id="toastIcon"
        style={{ color: resolveColor(toast?.color, isLight) }}
      />
      <span id="toastMsg">{toast?.msg ?? ''}</span>
    </div>
  )
}

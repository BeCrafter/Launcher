// 主题三卡选择器 + 主题色系选择器（深浅与色系构成两个独立正交维度，每套色系各自携带完整的浅/深表面与文字规格）
import {
  APP_ACCENT_COLORS,
  DEFAULT_ACCENT_COLOR,
  themePalette,
  type AppAccentColor,
  type ThemePalette
} from '@shared/accent-theme'
import type { ThemeMode } from '@shared/settings'
import { useT } from '../../hooks/useT'
import { useSettingsStore } from '../../state/settings-store'
import { fmt } from '../../i18n'
import { showToast } from '../../lib/utils'

function ThemeThumb({
  mode,
  lightPal,
  darkPal
}: {
  mode: ThemeMode
  lightPal: ThemePalette
  darkPal: ThemePalette
}): React.JSX.Element {
  const renderWindow = (shade: 'light' | 'dark', pal: ThemePalette): React.JSX.Element => (
    <div
      className={`theme-thumb-scene is-${shade}`}
      style={{
        background:
          shade === 'light'
            ? `linear-gradient(145deg, ${pal.editorBg} 0%, ${pal.bg} 62%, ${pal.surface3} 100%)`
            : `linear-gradient(145deg, ${pal.surface2} 0%, ${pal.bg} 62%, ${pal.editorBg} 100%)`
      }}
    >
      <div className="theme-thumb-win" style={{ background: pal.surface, borderColor: pal.border2 }}>
        <div className="theme-thumb-side" style={{ background: pal.surface2, borderRightColor: pal.border }}>
          <div className="theme-thumb-dots">
            <span />
            <span />
            <span />
          </div>
          <div className="theme-thumb-nav is-active" style={{ background: pal.accent }} />
          <div className="theme-thumb-nav" style={{ background: pal.border2 }} />
          <div className="theme-thumb-nav short" style={{ background: pal.border2 }} />
        </div>
        <div className="theme-thumb-main">
          <div className="theme-thumb-line title" style={{ background: pal.muted }} />
          <div className="theme-thumb-line" style={{ background: pal.border2 }} />
          <div className="theme-thumb-line short" style={{ background: pal.border2 }} />
          <div className="theme-thumb-pill" style={{ background: pal.accent }} />
        </div>
      </div>
    </div>
  )

  if (mode === 'system') {
    return (
      <div className="theme-card-preview preview-system" aria-hidden="true">
        <div className="theme-split-half is-left">{renderWindow('light', lightPal)}</div>
        <div className="theme-split-half is-right">{renderWindow('dark', darkPal)}</div>
        <div className="theme-split-seam" />
      </div>
    )
  }

  return (
    <div className={`theme-card-preview preview-${mode}`} aria-hidden="true">
      {renderWindow(mode, mode === 'light' ? lightPal : darkPal)}
    </div>
  )
}

const MODES: ThemeMode[] = ['system', 'light', 'dark']

export function ThemeCards(): React.JSX.Element {
  const t = useT()
  const theme = useSettingsStore((s) => s.settings?.theme ?? 'system')
  const accentColor: AppAccentColor = useSettingsStore((s) => s.settings?.accentColor ?? DEFAULT_ACCENT_COLOR)
  const set = useSettingsStore((s) => s.set)

  const lightPal = themePalette(accentColor, 'light')
  const darkPal = themePalette(accentColor, 'dark')

  const onPickTheme = (id: ThemeMode): void => {
    set({ theme: id })
    showToast(fmt(t('toast.themeSwitched'), { N: t('settings.theme.' + id) }), 'accent', 'fa-palette')
  }

  const onPickAccent = (id: AppAccentColor): void => {
    set({ accentColor: id })
    showToast(fmt(t('toast.accentSwitched'), { N: t('settings.accent.' + id) }), 'accent', 'fa-droplet')
  }

  const previewShade =
    theme === 'light'
      ? 'light'
      : theme === 'dark'
        ? 'dark'
        : document.body.classList.contains('light-theme')
          ? 'light'
          : 'dark'

  return (
    <>
      <div className="theme-cards-grid">
        {MODES.map((id) => (
          <div
            key={id}
            className={`theme-card-item${theme === id ? ' selected' : ''}`}
            data-theme-card={id}
            onClick={() => onPickTheme(id)}
          >
            <ThemeThumb mode={id} lightPal={lightPal} darkPal={darkPal} />
            <div className="theme-card-footer">
              <div>
                <div className="theme-card-label">{t('settings.theme.' + id)}</div>
                <div className="theme-card-sub">{t('settings.theme.' + id + 'Sub')}</div>
              </div>
              <i className="fa-solid fa-circle-check theme-check-icon" />
            </div>
          </div>
        ))}
      </div>

      <div className="accent-picker-row" data-accent-picker="true">
        <div className="accent-picker-meta">
          <div className="accent-picker-label">{t('settings.accent.label')}</div>
          <div className="accent-picker-hint">{t('settings.accent.hint')}</div>
        </div>
        <div className="accent-swatches" role="group" aria-label={t('settings.accent.label')}>
          {APP_ACCENT_COLORS.map((id) => {
            const pal = themePalette(id, previewShade)
            const active = accentColor === id
            return (
              <button
                key={id}
                type="button"
                className={`accent-swatch-btn${active ? ' selected' : ''}`}
                data-accent-option={id}
                aria-pressed={active}
                title={t('settings.accent.' + id)}
                onClick={() => onPickAccent(id)}
              >
                <span
                  className="accent-swatch-dot"
                  style={{
                    background: `linear-gradient(135deg, ${pal.accent} 55%, ${pal.bg} 55%)`
                  }}
                />
                <span className="accent-swatch-name">{t('settings.accent.' + id)}</span>
              </button>
            )
          })}
        </div>
      </div>
    </>
  )
}

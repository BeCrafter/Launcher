// 设置页(六 pane + tab 导航 + 页脚)
import { useEffect, useState } from 'react'
import { UPGRADE_COMMAND } from '@shared/ipc'
import { baseNameOf } from '@shared/notes'
import { TABLE_BORDERS, type TableBorder } from '@shared/note-table-style'
import { useT } from '../../hooks/useT'
import { useAppInfo } from '../../hooks/useAppInfo'
import { useSettingsStore } from '../../state/settings-store'
import { useNotesStore } from '../../state/notes-store'
import { useUpdateStore } from '../../state/update-store'
import { showToast } from '../../lib/utils'
import { openExternal } from '../../lib/utils'
import { SettingsSection, SettingsRow, SettingsHero } from './SettingsBits'
import { UpdatePanel } from './UpdatePanel'
import { ThemeCards } from './ThemeCards'
import { AiPane } from './AiPane'
import { NotesSyncPane } from './NotesSyncPane'
import { DailyTemplatePicker } from './DailyTemplatePicker'
import { useSettingsNav } from '../../state/settings-nav-store'
import { Toggle } from '../../components/ui/Toggle'
import { GITHUB_REPO_URL } from '@shared/constants'

// macOS 系统设置「登录项」面板(main 侧 url-guard 白名单放行)
const MACOS_LOGIN_ITEMS_URL = 'x-apple.systempreferences:com.apple.LoginItems-Settings.extension'

const TABS = [
  { id: 'general', icon: 'fa-solid fa-sliders', labelKey: 'settings.tab.general' },
  { id: 'launchd', icon: 'fa-solid fa-rocket', labelKey: 'settings.tab.launchd' },
  { id: 'editor', icon: 'fa-solid fa-code', labelKey: 'settings.tab.editor' },
  { id: 'notes', icon: 'fa-regular fa-note-sticky', labelKey: 'settings.tab.notes' },
  { id: 'security', icon: 'fa-solid fa-shield-halved', labelKey: 'settings.tab.security' },
  { id: 'about', icon: 'fa-solid fa-circle-info', labelKey: 'settings.tab.about' },
  // AI 助手排在登录项之前(用户要求;登录项是低频只读说明页)
  { id: 'ai', icon: 'fa-solid fa-wand-magic-sparkles', labelKey: 'settings.tab.ai' },
  { id: 'login', icon: 'fa-solid fa-right-to-bracket', labelKey: 'settings.tab.login' }
] as const

type TabId = (typeof TABS)[number]['id']

/** 目录输入:失焦或回车才应用。边打字边应用会在半截路径上反复切目录 + 触发 flush。 */
function NotesDirInput({
  value,
  placeholder,
  onApply
}: {
  value: string
  placeholder: string
  onApply: (v: string) => void
}): React.JSX.Element {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  const commit = (): void => {
    if (draft.trim() !== value.trim()) onApply(draft.trim())
  }
  return (
    <input
      className="f-input mono"
      type="text"
      value={draft}
      placeholder={placeholder}
      style={{ maxWidth: 260, fontSize: 11 }}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit()
      }}
    />
  )
}

/** Electron accelerator → macOS 键帽写法(纯展示;编辑在 config.json 里) */
function shortcutLabel(accelerator: string): string {
  if (accelerator.trim() === '') return '—'
  return accelerator
    .replace(/CommandOrControl|CmdOrCtrl/gi, '⌘')
    .replace(/Command|Cmd/gi, '⌘')
    .replace(/Control|Ctrl/gi, '⌃')
    .replace(/Alt|Option/gi, '⌥')
    .replace(/Shift/gi, '⇧')
    .replace(/\+/g, '')
}

export function SettingsView(): React.JSX.Element {
  const t = useT()
  const info = useAppInfo()
  // tab 提到共享 store:AI 页的引擎 chip / 引导卡要能直接跳到 AI 面板
  const tab = useSettingsNav((s) => s.tab)
  const setTab = useSettingsNav((s) => s.setTab)
  const updatePhase = useUpdateStore((s) => s.state?.phase ?? 'idle')
  // main 决定此刻能不能发起检查(下载中/待重启等阶段再查会打断现有流程)
  const canCheck = useUpdateStore((s) => s.state?.canCheck ?? true)
  const checkUpdate = useUpdateStore((s) => s.check)
  const settings = useSettingsStore((s) => s.settings)
  // 生效目录(设置里为空时是默认路径):由 main 算,渲染层不自己拼 —— 两边算法必须同源
  const notesDir = useNotesStore((s) => s.dir)
  const set = useSettingsStore((s) => s.set)
  // 日记模板选择器:打开时按需拉一次笔记列表(见 DailyTemplatePicker)
  const [templatePickerOpen, setTemplatePickerOpen] = useState(false)

  if (!settings) return <div className="settings-layout" />

  const savedToast = (): void => showToast(t('toast.prefsSaved'), '#4ade80', 'fa-check')
  const checking = updatePhase === 'checking'

  return (
    <div className="settings-layout">
      <div className="settings-tab-nav">
        {TABS.map((tb) => (
          <button
            key={tb.id}
            className={`set-nav-btn${tab === tb.id ? ' active' : ''}`}
            onClick={() => setTab(tb.id)}
          >
            <i className={tb.icon} />
            <span>{t(tb.labelKey)}</span>
          </button>
        ))}
      </div>

      <div className="settings-content-wrap">
        <div className="settings-inner">
          {tab === 'general' && (
            <div className="settings-pane active" id="sp-general">
              <SettingsHero title={t('settings.general.title')} subtitle={t('settings.general.subtitle')} />
              <SettingsSection
                icon="fa-solid fa-palette"
                title={t('settings.general.themeSectionTitle')}
                desc={t('settings.general.themeSectionDesc')}
              >
                <div className="settings-body">
                  <ThemeCards />
                </div>
              </SettingsSection>
              <SettingsSection
                icon="fa-solid fa-language"
                title={t('settings.general.langSectionTitle')}
                desc={t('settings.general.langSectionDesc')}
              >
                <SettingsRow
                  title={t('settings.general.lang.rowTitle')}
                  descKey="settings.general.lang.rowDesc"
                  control={
                    <select
                      className="settings-select"
                      id="languageSelect"
                      value={settings.language}
                      onChange={(e) => {
                        set({ language: e.target.value as typeof settings.language })
                        showToast(t('toast.languageUpdated'), '#60a5fa', 'fa-language')
                      }}
                    >
                      <option value="zh-CN">{t('settings.general.lang.zhCN')}</option>
                      <option value="en-US">English (US)</option>
                    </select>
                  }
                />
              </SettingsSection>
              <SettingsSection
                icon="fa-solid fa-desktop"
                title={t('settings.general.desktopSectionTitle')}
                desc={t('settings.general.desktopSectionDesc')}
              >
                <SettingsRow
                  title={t('settings.general.autoLaunch.rowTitle')}
                  descKey="settings.general.autoLaunch.rowDesc"
                  control={
                    <Toggle
                      checked={settings.launchAtLogin}
                      onChange={(v) => {
                        set({ launchAtLogin: v })
                        savedToast()
                      }}
                    />
                  }
                />
                <SettingsRow
                  title={t('settings.general.menubarResident.rowTitle')}
                  descKey="settings.general.menubarResident.rowDesc"
                  control={
                    <Toggle
                      checked={settings.menubarOnly}
                      onChange={(v) => {
                        set({ menubarOnly: v })
                        savedToast()
                      }}
                    />
                  }
                />
                <SettingsRow
                  title={t('settings.general.trayIcon.rowTitle')}
                  descKey="settings.general.trayIcon.rowDesc"
                  control={
                    <Toggle
                      checked={settings.trayVisible}
                      onChange={(v) => {
                        set({ trayVisible: v })
                        savedToast()
                      }}
                    />
                  }
                />
                <SettingsRow
                  title={t('settings.general.trayMotion.rowTitle')}
                  descKey="settings.general.trayMotion.rowDesc"
                  control={
                    <Toggle
                      checked={settings.trayMotion}
                      disabled={!settings.trayVisible}
                      onChange={(v) => {
                        set({ trayMotion: v })
                        savedToast()
                      }}
                    />
                  }
                />
                <SettingsRow
                  title={t('settings.general.dockIcon.rowTitle')}
                  descKey="settings.general.dockIcon.rowDesc"
                  control={
                    <Toggle
                      checked={settings.dockVisible}
                      onChange={(v) => {
                        set({ dockVisible: v })
                        savedToast()
                      }}
                    />
                  }
                />
                <SettingsRow
                  title={t('settings.general.menubarBadge.rowTitle')}
                  descKey="settings.general.menubarBadge.rowDesc"
                  control={
                    <Toggle
                      checked={settings.menubarBadge}
                      onChange={(v) => {
                        set({ menubarBadge: v })
                        savedToast()
                      }}
                    />
                  }
                />
              </SettingsSection>
            </div>
          )}

          {tab === 'launchd' && (
            <div className="settings-pane active" id="sp-launchd">
              <SettingsHero title={t('settings.launchd.title')} subtitle={t('settings.launchd.subtitle')} />
              <SettingsSection
                icon="fa-solid fa-gear"
                title={t('settings.launchd.fseventsSectionTitle')}
                desc={t('settings.launchd.fseventsSectionDesc')}
              >
                <SettingsRow
                  title={t('settings.launchd.fseventsActive.rowTitle')}
                  descKey="settings.launchd.fseventsActive.rowDesc"
                  control={
                    <Toggle
                      checked={settings.fseventsActive}
                      onChange={(v) => {
                        set({ fseventsActive: v })
                        savedToast()
                      }}
                    />
                  }
                />
              </SettingsSection>
              <SettingsSection
                icon="fa-solid fa-bolt"
                title={t('settings.launchd.execSectionTitle')}
                desc={t('settings.launchd.execSectionDesc')}
              >
                <SettingsRow
                  title={t('settings.launchd.cmdTimeout.rowTitle')}
                  descKey="settings.launchd.cmdTimeout.rowDesc"
                  control={
                    <select
                      className="settings-select"
                      value={String(settings.cmdTimeout)}
                      onChange={(e) => {
                        set({ cmdTimeout: Number(e.target.value) })
                        savedToast()
                      }}
                    >
                      <option value="3000">{t('settings.launchd.cmdTimeout.3s')}</option>
                      <option value="5000">{t('settings.launchd.cmdTimeout.5s')}</option>
                      <option value="10000">{t('settings.launchd.cmdTimeout.10s')}</option>
                    </select>
                  }
                />
                <SettingsRow
                  title={t('settings.launchd.cronLogRetain.rowTitle')}
                  descKey="settings.launchd.cronLogRetain.rowDesc"
                  control={
                    <select
                      className="settings-select"
                      value={String(settings.cronLogRetainDays)}
                      onChange={(e) => {
                        set({ cronLogRetainDays: Number(e.target.value) })
                        savedToast()
                      }}
                    >
                      <option value="1">{t('settings.launchd.cronLogRetain.1d')}</option>
                      <option value="3">{t('settings.launchd.cronLogRetain.3d')}</option>
                      <option value="7">{t('settings.launchd.cronLogRetain.7d')}</option>
                      <option value="14">{t('settings.launchd.cronLogRetain.14d')}</option>
                    </select>
                  }
                />
                <SettingsRow
                  title={t('settings.launchd.agentLogMax.rowTitle')}
                  descKey="settings.launchd.agentLogMax.rowDesc"
                  control={
                    <select
                      className="settings-select"
                      value={String(settings.agentLogMaxMB)}
                      onChange={(e) => {
                        set({ agentLogMaxMB: Number(e.target.value) })
                        savedToast()
                      }}
                    >
                      <option value="0">{t('settings.launchd.agentLogMax.off')}</option>
                      <option value="5">5 MB</option>
                      <option value="10">10 MB</option>
                      <option value="25">25 MB</option>
                      <option value="50">50 MB</option>
                    </select>
                  }
                />
                <SettingsRow
                  title={t('settings.launchd.agentLogKeep.rowTitle')}
                  descKey="settings.launchd.agentLogKeep.rowDesc"
                  control={
                    <select
                      className="settings-select"
                      value={String(settings.agentLogKeep)}
                      onChange={(e) => {
                        set({ agentLogKeep: Number(e.target.value) })
                        savedToast()
                      }}
                    >
                      {[1, 2, 3, 5].map((n) => (
                        <option key={n} value={n}>
                          {n}
                        </option>
                      ))}
                    </select>
                  }
                />
              </SettingsSection>
            </div>
          )}

          {tab === 'editor' && (
            <div className="settings-pane active" id="sp-editor">
              <SettingsHero title={t('settings.editor.title')} subtitle={t('settings.editor.subtitle')} />
              <SettingsSection
                icon="fa-solid fa-code"
                title={t('settings.editor.sectionTitle')}
                desc={t('settings.editor.sectionDesc')}
              >
                <SettingsRow
                  title={t('settings.editor.labelPrefix.rowTitle')}
                  descKey="settings.editor.labelPrefix.rowDesc"
                  control={
                    <input
                      className="f-input mono"
                      type="text"
                      value={settings.labelPrefix}
                      style={{ maxWidth: 180, fontSize: 11 }}
                      onChange={(e) => set({ labelPrefix: e.target.value })}
                    />
                  }
                />
                <SettingsRow
                  title={t('settings.editor.xmlIndent.rowTitle')}
                  descKey="settings.editor.xmlIndent.rowDesc"
                  control={
                    <select
                      className="settings-select"
                      value={settings.xmlIndent}
                      onChange={(e) => {
                        set({ xmlIndent: e.target.value as typeof settings.xmlIndent })
                        savedToast()
                      }}
                    >
                      <option value="2">{t('settings.editor.xmlIndent.2spaces')}</option>
                      <option value="4">{t('settings.editor.xmlIndent.4spaces')}</option>
                      <option value="tab">{t('settings.editor.xmlIndent.tab')}</option>
                    </select>
                  }
                />
              </SettingsSection>
            </div>
          )}

          {tab === 'notes' && (
            <div className="settings-pane active" id="sp-notes">
              <SettingsHero title={t('settings.notes.title')} subtitle={t('settings.notes.subtitle')} />
              <SettingsSection
                icon="fa-regular fa-folder-open"
                title={t('settings.notes.dir.sectionTitle')}
                desc={t('settings.notes.dir.sectionDesc')}
              >
                <SettingsRow
                  title={t('settings.notes.dir.rowTitle')}
                  descKey="settings.notes.dir.rowDesc"
                  control={
                    <NotesDirInput
                      value={settings.notesDir}
                      placeholder={notesDir}
                      onApply={(v) => {
                        void (async () => {
                          // 先把当前缓冲存到**旧**目录,再切;否则 flush 会打到新目录去
                          await useNotesStore.getState().flush()
                          await useNotesStore.getState().close()
                          set({ notesDir: v })
                          await useNotesStore.getState().load()
                          showToast(t('toast.notesDirChanged'), '#60a5fa', 'fa-folder-open')
                        })()
                      }}
                    />
                  }
                />
                <SettingsRow
                  title={t('settings.notes.effective.rowTitle')}
                  desc={notesDir}
                  control={
                    <>
                      <button
                        className="d-btn"
                        type="button"
                        onClick={() => set({ notesDir: '' })}
                        disabled={settings.notesDir === ''}
                      >
                        <span>{t('settings.notes.dir.reset')}</span>
                      </button>
                      <button
                        className="d-btn"
                        type="button"
                        onClick={() => void window.launcher.notes.reveal()}
                      >
                        <span>{t('settings.notes.dir.open')}</span>
                      </button>
                    </>
                  }
                />
              </SettingsSection>
              <SettingsSection
                icon="fa-solid fa-table"
                title={t('settings.notes.table.sectionTitle')}
                desc={t('settings.notes.table.sectionDesc')}
              >
                <SettingsRow
                  title={t('settings.notes.table.border')}
                  control={
                    <select
                      className="settings-select"
                      value={settings.notesTableBorder}
                      onChange={(e) => set({ notesTableBorder: e.target.value as TableBorder })}
                    >
                      {TABLE_BORDERS.map((b) => (
                        <option key={b} value={b}>
                          {t(`settings.notes.table.border.${b}`)}
                        </option>
                      ))}
                    </select>
                  }
                />
                <SettingsRow
                  title={t('settings.notes.table.color')}
                  desc={settings.notesTableBorderColor === '' ? t('settings.notes.table.color.follow') : undefined}
                  control={
                    <>
                      {/* 色块是当前值的样子;点它清空 = 回到跟主题 */}
                      <span
                        className="settings-swatch"
                        style={{
                          background:
                            settings.notesTableBorderColor === ''
                              ? 'var(--border)'
                              : settings.notesTableBorderColor
                        }}
                      />
                      <input
                        className="settings-color-input"
                        value={settings.notesTableBorderColor}
                        placeholder={t('settings.notes.table.color.follow')}
                        spellCheck={false}
                        onChange={(e) => set({ notesTableBorderColor: e.target.value })}
                      />
                      <button
                        className="d-btn"
                        type="button"
                        disabled={settings.notesTableBorderColor === ''}
                        onClick={() => set({ notesTableBorderColor: '' })}
                      >
                        <span>{t('settings.notes.table.color.follow')}</span>
                      </button>
                    </>
                  }
                />
              </SettingsSection>
              <SettingsSection
                icon="fa-solid fa-bolt"
                title={t('settings.notes.quickNote.sectionTitle')}
                desc={t('settings.notes.quickNote.sectionDesc')}
              >
                <SettingsRow
                  title={t('settings.notes.quickNote.enabled')}
                  descKey="settings.notes.quickNote.enabledDesc"
                  control={
                    <span data-setting="quickNoteEnabled">
                      <Toggle
                        checked={settings.quickNoteEnabled}
                        onChange={(v) => {
                          set({ quickNoteEnabled: v })
                          savedToast()
                        }}
                      />
                    </span>
                  }
                />
                <SettingsRow
                  title={t('settings.notes.quickNote.shortcut')}
                  descKey="settings.notes.quickNote.shortcutDesc"
                  control={<span className="tag">{shortcutLabel(settings.quickNoteShortcut)}</span>}
                />
                <SettingsRow
                  title={t('settings.notes.quickNote.dir')}
                  desc={t('settings.notes.quickNote.dirDesc').replace(
                    '{DIR}',
                    settings.quickNoteDir === '' ? '—' : settings.quickNoteDir
                  )}
                />
              </SettingsSection>
              <SettingsSection
                icon="fa-regular fa-calendar"
                title={t('settings.notes.daily.sectionTitle')}
                desc={t('settings.notes.daily.sectionDesc')}
              >
                <SettingsRow
                  title={t('settings.notes.daily.dir')}
                  descKey="settings.notes.daily.dirDesc"
                  control={
                    <span data-setting="dailyNoteDir">
                      <NotesDirInput
                        value={settings.dailyNoteDir}
                        placeholder={t('settings.notes.daily.dirPlaceholder')}
                        onApply={(v) => {
                          set({ dailyNoteDir: v })
                          savedToast()
                        }}
                      />
                    </span>
                  }
                />
                <SettingsRow
                  title={t('settings.notes.daily.template')}
                  desc={
                    settings.dailyNoteTemplate === ''
                      ? t('settings.notes.daily.templateDescEmpty')
                      : t('settings.notes.daily.templateDesc')
                  }
                  control={
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span
                        className="tag"
                        data-setting="dailyNoteTemplate"
                        title={settings.dailyNoteTemplate}
                      >
                        {settings.dailyNoteTemplate === ''
                          ? t('settings.notes.daily.none')
                          : baseNameOf(settings.dailyNoteTemplate)}
                      </span>
                      <button
                        className="d-btn"
                        type="button"
                        data-daily-template-pick=""
                        onClick={() => setTemplatePickerOpen(true)}
                      >
                        <span>{t('settings.notes.daily.pick')}</span>
                      </button>
                      {settings.dailyNoteTemplate !== '' && (
                        <button
                          className="d-btn"
                          type="button"
                          data-daily-template-clear=""
                          onClick={() => {
                            set({ dailyNoteTemplate: '' })
                            savedToast()
                          }}
                        >
                          <span>{t('settings.notes.daily.clear')}</span>
                        </button>
                      )}
                    </div>
                  }
                />
                <DailyTemplatePicker
                  open={templatePickerOpen}
                  current={settings.dailyNoteTemplate}
                  onPick={(id) => {
                    set({ dailyNoteTemplate: id })
                    savedToast()
                  }}
                  onClose={() => setTemplatePickerOpen(false)}
                />
              </SettingsSection>
              <NotesSyncPane />
              <SettingsSection
                icon="fa-solid fa-circle-info"
                title={t('settings.notes.hint.sectionTitle')}
                desc={t('settings.notes.hint.body')}
              />
            </div>
          )}
          {tab === 'security' && (
            <div className="settings-pane active" id="sp-security">
              <SettingsHero title={t('settings.security.title')} subtitle={t('settings.security.subtitle')} />
              <SettingsSection
                icon="fa-solid fa-shield-halved"
                title={t('settings.security.sectionTitle')}
                desc={t('settings.security.sectionDesc')}
              >
                <SettingsRow
                  title={t('settings.security.authCache.rowTitle')}
                  descKey="settings.security.authCache.rowDesc"
                  control={
                    <select
                      className="settings-select"
                      value={String(settings.authCacheMin)}
                      onChange={(e) => {
                        set({ authCacheMin: Number(e.target.value) })
                        savedToast()
                      }}
                    >
                      <option value="0">{t('settings.security.authCache.always')}</option>
                      <option value="5">{t('settings.security.authCache.5min')}</option>
                      <option value="15">{t('settings.security.authCache.15min')}</option>
                    </select>
                  }
                />
                <SettingsRow
                  title={t('settings.security.confirmDangerous.rowTitle')}
                  descKey="settings.security.confirmDangerous.rowDesc"
                  control={
                    <Toggle
                      checked={settings.confirmDangerous}
                      onChange={(v) => {
                        set({ confirmDangerous: v })
                        savedToast()
                      }}
                    />
                  }
                />
              </SettingsSection>
            </div>
          )}

          {tab === 'about' && (
            <div className="settings-pane active" id="sp-about">
              <SettingsHero title={t('settings.about.title')} subtitle={t('settings.about.subtitle')} />
              <SettingsSection
                icon="fa-solid fa-circle-info"
                title={t('settings.about.sectionTitle')}
                desc={t('settings.about.sectionDesc')}
              >
                <SettingsRow
                  title={t('settings.about.version.rowTitle')}
                  desc={info ? `Launcher v${info.version}` : ''}
                  control={
                    <button
                      className="d-btn blue"
                      type="button"
                      disabled={!canCheck}
                      onClick={() => void checkUpdate()}
                    >
                      <i className={`fa-solid fa-arrows-rotate${checking ? ' fa-spin' : ''}`} />
                      <span>{checking ? t('settings.about.btn.checking') : t('settings.about.btn.checkUpdates')}</span>
                    </button>
                  }
                />
                <SettingsRow
                  title={t('settings.about.autoCheck.rowTitle')}
                  descKey="settings.about.autoCheck.rowDesc"
                  control={
                    <span data-setting="autoUpdateCheck">
                      <Toggle
                        checked={settings.autoUpdateCheck}
                        onChange={(v) => {
                          set({ autoUpdateCheck: v })
                          savedToast()
                        }}
                      />
                    </span>
                  }
                />
                <UpdatePanel />
                <SettingsRow
                  title={t('settings.about.installChannel.rowTitle')}
                  descKey="settings.about.installChannel.rowDesc"
                  control={
                    <span
                      className={`tag ${
                        info?.installChannel === 'brew'
                          ? 'brew'
                          : info?.installChannel === 'npm'
                            ? 'blue'
                            : 'dim'
                      }`}
                      title={UPGRADE_COMMAND[info?.installChannel ?? 'manual']}
                    >
                      {t(`settings.about.installChannel.${info?.installChannel ?? 'manual'}`)}
                    </span>
                  }
                />
                <SettingsRow
                  title={t('settings.about.arch.rowTitle')}
                  descKey="settings.about.arch.rowDesc"
                  control={<span className="tag purple">macOS 13.0+</span>}
                />
                <SettingsRow
                  title={t('settings.about.license.rowTitle')}
                  descKey="settings.about.license.rowDesc"
                  control={
                    <button
                      className="d-btn"
                      type="button"
                      title={t('settings.about.openRepo')}
                      onClick={() => openExternal(GITHUB_REPO_URL)}
                    >
                      <i className="fa-brands fa-github" />
                      GitHub
                    </button>
                  }
                />
              </SettingsSection>
            </div>
          )}

          {tab === 'login' && (
            <div className="settings-pane active" id="sp-login">
              <SettingsHero title={t('settings.login.title')} subtitle={t('settings.login.subtitle')} />
              <SettingsSection
                icon="fa-solid fa-right-to-bracket"
                title={t('settings.login.sectionTitle')}
                desc={t('settings.login.sectionDesc')}
              >
                <div
                  style={{
                    background: 'rgba(96,165,250,0.06)',
                    border: '1px solid rgba(96,165,250,0.2)',
                    borderRadius: 10,
                    padding: '14px 16px',
                    margin: '6px 0 12px'
                  }}
                >
                  <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--blue-ink)', marginBottom: 6 }}>
                    <i className="fa-solid fa-circle-info" style={{ marginRight: 6 }} />
                    <span>{t('settings.login.coreDiff')}</span>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                    <div style={{ display: 'flex', gap: 10, fontSize: 11.5 }}>
                      <span style={{ color: 'var(--green-ink)', fontWeight: 700, minWidth: 76 }}>LaunchAgent</span>
                      <span style={{ color: 'var(--muted)' }}>{t('settings.login.launchagentDesc')}</span>
                    </div>
                    <div style={{ display: 'flex', gap: 10, fontSize: 11.5 }}>
                      <span style={{ color: 'var(--blue-ink)', fontWeight: 700, minWidth: 76 }}>{t('settings.login.itemLabel')}</span>
                      <span style={{ color: 'var(--muted)' }}>{t('settings.login.loginitemDesc')}</span>
                    </div>
                  </div>
                </div>
                <SettingsRow
                  title={t('settings.login.openSettings.rowTitle')}
                  descKey="settings.login.openSettings.rowDesc"
                  control={
                    <button
                      className="d-btn accent"
                      type="button"
                      onClick={() => {
                        showToast(t('toast.openSysSettings'), '#60a5fa', 'fa-arrow-up-right-from-square')
                        openExternal(MACOS_LOGIN_ITEMS_URL)
                      }}
                    >
                      <i className="fa-solid fa-arrow-up-right-from-square" />
                      <span>{t('settings.login.btn.openSettings')}</span>
                    </button>
                  }
                />
              </SettingsSection>
            </div>
          )}

          {tab === 'ai' && <AiPane />}

          <div className="settings-footer">
            <span style={{ fontSize: 10.5, color: 'var(--dim)' }}>
              <i className="fa-solid fa-circle-check" style={{ color: 'var(--green-ink)', marginRight: 5 }} />
              <span>{t('settings.footer.hint')}</span>
            </span>
            <span style={{ fontSize: 10.5, color: 'var(--dim)' }}>
              {info ? `Launcher v${info.version}` : ''}
            </span>
          </div>
        </div>
      </div>
    </div>
  )
}

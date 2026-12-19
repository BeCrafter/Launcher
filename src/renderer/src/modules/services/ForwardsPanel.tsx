// 端口转发面板:规则列表 + 新建/编辑弹窗 + 场景说明
// 规则存在设置里,运行态来自 main;每条都要用户显式启动,不自动运行。
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useT, useFmt } from '../../hooks/useT'
import { useForwardsStore, forwardStateOf } from '../../state/forwards-store'
import { Modal } from '../../components/Modal'
import { ActBtn } from '../../components/ui/ActBtn'
import { Skeleton } from '../../components/ui/Skeleton'
import { showToast, openExternal, copyText } from '../../lib/utils'
import { dataSource } from '../../data'
import { confirmDangerous } from '../../lib/elevation'
import { isOpenableUrl } from '../../lib/svc-override'
import {
  createForwardRule,
  describeForwardRule,
  forwardRuleErrors,
  forwardUsageScenarios,
  isForwardHost,
  type ForwardBindAddress,
  type ForwardField,
  type ForwardKind,
  type PortForwardRule
} from '@shared/forwards'
import { classifySshFailure, type ParsedSshG, type SshHostCheckResult } from '@shared/ssh-hosts'
import { ForwardsGuide } from './ForwardsGuide'

interface Draft {
  mode: 'create' | 'edit'
  id: string | null
  rule: PortForwardRule
}

function actionError(err: unknown, t: (k: string) => string): string {
  const msg = err instanceof Error ? err.message : String(err)
  if (msg.includes('FORWARD_RUNNING')) return t('forwards.err.running')
  if (msg.includes('FORWARD_LIMIT')) return t('forwards.err.limit')
  if (msg.includes('FORWARD_INVALID')) return t('forwards.err.invalid')
  return msg
}

interface RuntimeErrorInfo {
  title: string
  hint: string
  raw: string
}

function runtimeErrorInfo(
  error: string,
  host: string,
  t: (k: string) => string,
  fmt: (tpl: string, vars: Record<string, string | number>) => string
): RuntimeErrorInfo {
  if (error.startsWith('ERR_PORT_IN_USE')) {
    return { title: t('forwards.runErr.portInUse'), hint: t('forwards.runErr.portInUseHint'), raw: '' }
  }
  if (error.startsWith('ERR_INVALID')) {
    return { title: t('forwards.err.invalid'), hint: t('forwards.runErr.invalidHint'), raw: '' }
  }
  const category = classifySshFailure(error)
  if (category === 'port-in-use') {
    return { title: t('forwards.runErr.portInUse'), hint: t('forwards.runErr.portInUseHint'), raw: error.trim() }
  }
  if (category === 'remote-forward') {
    return { title: t('forwards.runErr.remoteForward'), hint: t('forwards.runErr.remoteForwardHint'), raw: error.trim() }
  }
  if (category === 'hostkey-unknown' || category === 'hostkey-changed') {
    return {
      title: sshCheckCopy(category, t).title,
      hint: fmt(t('forwards.err.hostHint'), { HOST: host }),
      raw: error.trim()
    }
  }
  const copy = sshCheckCopy(category, t)
  return { title: copy.title, hint: copy.hint, raw: error.trim() }
}

function sshCheckCopy(category: SshHostCheckResult['category'], t: (k: string) => string): { title: string; hint: string } {
  switch (category) {
    case 'ok':
      return { title: t('forwards.ssh.ok'), hint: t('forwards.ssh.okHint') }
    case 'hostkey-unknown':
      return { title: t('forwards.ssh.hostkeyUnknown'), hint: t('forwards.ssh.hostkeyUnknownHint') }
    case 'hostkey-changed':
      return { title: t('forwards.ssh.hostkeyChanged'), hint: t('forwards.ssh.hostkeyChangedHint') }
    case 'auth':
      return { title: t('forwards.ssh.auth'), hint: t('forwards.ssh.authHint') }
    case 'network':
      return { title: t('forwards.ssh.network'), hint: t('forwards.ssh.networkHint') }
    case 'timeout':
      return { title: t('forwards.ssh.timeout'), hint: t('forwards.ssh.timeoutHint') }
    case 'ssh-missing':
      return { title: t('forwards.ssh.missing'), hint: t('forwards.ssh.missingHint') }
    case 'port-in-use':
      return { title: t('forwards.runErr.portInUse'), hint: t('forwards.runErr.portInUseHint') }
    case 'remote-forward':
      return { title: t('forwards.runErr.remoteForward'), hint: t('forwards.runErr.remoteForwardHint') }
    default:
      return { title: t('forwards.ssh.other'), hint: t('forwards.ssh.otherHint') }
  }
}

function ErrorHint({ error, host }: { error: string; host: string }): React.JSX.Element {
  const t = useT()
  const fmt = useFmt()
  const [open, setOpen] = useState(false)
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const info = runtimeErrorInfo(error, host, t, fmt)

  const cancelClose = (): void => {
    if (closeTimer.current !== null) {
      clearTimeout(closeTimer.current)
      closeTimer.current = null
    }
  }
  const scheduleClose = (): void => {
    cancelClose()
    closeTimer.current = setTimeout(() => {
      closeTimer.current = null
      setOpen(false)
    }, 160)
  }
  useEffect(() => cancelClose, [])

  return (
    <span
      className="pf-error-wrap"
      onMouseEnter={() => {
        cancelClose()
        setOpen(true)
      }}
      onMouseLeave={scheduleClose}
      onFocus={() => {
        cancelClose()
        setOpen(true)
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false)
      }}
    >
      <button
        type="button"
        className="pf-error-trigger"
        aria-label={t('forwards.err.show')}
        aria-expanded={open}
        onClick={() => {
          cancelClose()
          setOpen(true)
        }}
      >
        <i className="fa-solid fa-circle-exclamation" aria-hidden="true" />
      </button>
      {open && (
        <div className="pf-error-pop" role="tooltip" onMouseEnter={cancelClose}>
          <div className="pf-error-pop-head">
            <i className="fa-solid fa-circle-exclamation" aria-hidden="true" />
            <span>{info.title}</span>
          </div>
          <div className="pf-error-pop-hint">{info.hint}</div>
          {info.raw && (
            <details className="pf-error-more">
              <summary>{t('forwards.runErr.raw')}</summary>
              <pre className="pf-error-pop-raw">{info.raw}</pre>
            </details>
          )}
        </div>
      )}
    </span>
  )
}
/** 说明默认收起，悬停、聚焦或点击图标时再展开。按钮不放进 label，点图标不会改勾选。 */
function CheckHint({
  id,
  label,
  text,
  placement = 'up',
  align = 'start'
}: {
  id: string
  label: string
  text: string
  placement?: 'up' | 'down'
  align?: 'start' | 'end'
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const cancelClose = (): void => {
    if (closeTimer.current !== null) {
      clearTimeout(closeTimer.current)
      closeTimer.current = null
    }
  }
  const scheduleClose = (): void => {
    cancelClose()
    closeTimer.current = setTimeout(() => {
      closeTimer.current = null
      setOpen(false)
    }, 160)
  }
  useEffect(() => cancelClose, [])

  return (
    <span
      className="pf-check-hint"
      onMouseEnter={() => {
        cancelClose()
        setOpen(true)
      }}
      onMouseLeave={scheduleClose}
      onFocus={() => {
        cancelClose()
        setOpen(true)
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') setOpen(false)
      }}
    >
      <button
        type="button"
        id={id}
        className="pf-check-hint-btn"
        aria-label={label}
        aria-expanded={open}
        aria-describedby={open ? `${id}-tip` : undefined}
        onClick={() => {
          cancelClose()
          setOpen(true)
        }}
      >
        <i className="fa-solid fa-circle-info" aria-hidden="true" />
      </button>
      {open && (
        <span
          id={`${id}-tip`}
          className={`pf-check-hint-pop${placement === 'down' ? ' down' : ''}${align === 'end' ? ' end' : ''}`}
          role="tooltip"
          onMouseEnter={cancelClose}
        >
          {text}
        </span>
      )}
    </span>
  )
}

const USAGE_KIND_ICON: Record<ForwardKind, string> = {
  local: 'fa-solid fa-arrow-right-to-bracket',
  socks: 'fa-solid fa-globe',
  remote: 'fa-solid fa-tower-broadcast'
}

const USAGE_ICON: Record<string, string> = {
  'local.client': 'fa-solid fa-plug',
  'local.http': 'fa-solid fa-globe',
  'local.postgres': 'fa-solid fa-database',
  'local.mysql': 'fa-solid fa-database',
  'local.redis': 'fa-solid fa-database',
  'socks.curl': 'fa-solid fa-terminal',
  'socks.browser': 'fa-solid fa-globe',
  'socks.env': 'fa-solid fa-terminal',
  'socks.test': 'fa-solid fa-location-dot',
  'socks.ssh': 'fa-solid fa-terminal',
  'remote.server': 'fa-solid fa-server',
  'remote.viaSsh': 'fa-solid fa-terminal',
  'remote.client': 'fa-solid fa-plug',
  'remote.lan': 'fa-solid fa-network-wired'
}

interface UsagePos {
  top?: number
  bottom?: number
  left: number
  maxHeight: number
}

function UsageHint({ rule }: { rule: PortForwardRule }): React.JSX.Element {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<UsagePos | null>(null)
  const [copied, setCopied] = useState<string | null>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const scenarios = forwardUsageScenarios(rule)

  const place = (): void => {
    const btn = btnRef.current
    if (!btn) return
    const rect = btn.getBoundingClientRect()
    const margin = 12
    const width = Math.min(520, window.innerWidth - margin * 2)
    const left = Math.max(margin, Math.min(rect.right - width, window.innerWidth - width - margin))
    const below = window.innerHeight - rect.bottom - 16
    const above = rect.top - 16
    const useBelow = below >= 220 || below >= above
    const raw = useBelow ? below : above
    const maxHeight = Math.min(560, window.innerHeight * 0.7, Math.max(160, raw))
    setPos(
      useBelow
        ? { top: rect.bottom + 8, left, maxHeight }
        : { bottom: window.innerHeight - rect.top + 8, left, maxHeight }
    )
  }

  useEffect(() => {
    if (!open) return
    place()
    const onResize = (): void => place()
    const onScroll = (e: Event): void => {
      if (panelRef.current && e.target instanceof Node && panelRef.current.contains(e.target)) return
      place()
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      setOpen(false)
      btnRef.current?.focus()
    }
    const onDown = (e: MouseEvent): void => {
      const target = e.target as Node | null
      if (target && (panelRef.current?.contains(target) || btnRef.current?.contains(target))) return
      setOpen(false)
    }
    window.addEventListener('resize', onResize)
    window.addEventListener('scroll', onScroll, true)
    document.addEventListener('keydown', onKey)
    document.addEventListener('mousedown', onDown)
    return () => {
      window.removeEventListener('resize', onResize)
      window.removeEventListener('scroll', onScroll, true)
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('mousedown', onDown)
    }
  }, [open])

  useEffect(
    () => () => {
      if (copyTimer.current) clearTimeout(copyTimer.current)
    },
    []
  )

  const copy = async (key: string, cmd: string): Promise<void> => {
    const ok = await copyText(cmd)
    if (!ok) {
      showToast(t('forwards.usage.copyFailed'), '#f87171', 'fa-circle-exclamation')
      return
    }
    setCopied(key)
    if (copyTimer.current) clearTimeout(copyTimer.current)
    copyTimer.current = setTimeout(() => setCopied(null), 1500)
  }

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className="pf-usage-trigger"
        aria-expanded={open}
        aria-controls={`pf-usage-${rule.id}`}
        onClick={() => setOpen((v) => !v)}
      >
        <i className="fa-solid fa-circle-question" aria-hidden="true" />
        {t('forwards.usage.button')}
      </button>
      {open &&
        pos &&
        createPortal(
          <div
            ref={panelRef}
            id={`pf-usage-${rule.id}`}
            className="pf-usage-panel"
            data-kind={rule.kind}
            role="dialog"
            aria-label={t('forwards.usage.title')}
            style={{ top: pos.top, bottom: pos.bottom, left: pos.left, maxHeight: pos.maxHeight }}
          >
            <div className="pf-usage-head">
              <span className="pf-usage-head-icon" aria-hidden="true">
                <i className={USAGE_KIND_ICON[rule.kind]} />
              </span>
              <div className="pf-usage-head-text">
                <div className="pf-usage-head-title">{t('forwards.usage.title')}</div>
                <div className="pf-usage-head-summary">{describeForwardRule(rule)}</div>
              </div>
              <button
                type="button"
                className="modal-close"
                aria-label={t('forwards.usage.close')}
                onClick={() => {
                  setOpen(false)
                  btnRef.current?.focus()
                }}
              >
                <i className="fa-solid fa-xmark" />
              </button>
            </div>
            <div className="pf-usage-body">
              {scenarios.map((s) => (
                <div className="pf-usage-row" key={s.id}>
                  <span className="pf-usage-row-icon" aria-hidden="true">
                    <i className={USAGE_ICON[s.id] ?? 'fa-solid fa-terminal'} />
                  </span>
                  <div className="pf-usage-row-body">
                    <div className="pf-usage-row-title">{t(`forwards.usage.${s.id}.title`)}</div>
                    <div className="pf-usage-row-note">{t(`forwards.usage.${s.id}.note`)}</div>
                    {s.commands.map((cmd, i) => {
                      const key = `${s.id}:${i}`
                      const isCopied = copied === key
                      return (
                        <div
                          key={key}
                          className={`pf-usage-cmd${isCopied ? ' copied' : ''}`}
                          onClick={() => void copy(key, cmd)}
                        >
                          <code>{cmd}</code>
                          <button
                            type="button"
                            className="pf-usage-copy"
                            aria-label={t('forwards.usage.copy')}
                            title={t('forwards.usage.copy')}
                            onClick={(e) => {
                              e.stopPropagation()
                              void copy(key, cmd)
                            }}
                          >
                            <i className={isCopied ? 'fa-solid fa-check' : 'fa-regular fa-copy'} />
                            <span>{isCopied ? t('forwards.usage.copied') : t('forwards.usage.copy')}</span>
                          </button>
                        </div>
                      )
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>,
          document.body
        )}
    </>
  )
}

function ruleInput(rule: PortForwardRule): Omit<PortForwardRule, 'id'> {
  return {
    label: rule.label,
    kind: rule.kind,
    sshHost: rule.sshHost,
    localPort: rule.localPort,
    bindAddress: rule.bindAddress,
    remoteHost: rule.remoteHost,
    remotePort: rule.remotePort,
    remoteBindAddress: rule.remoteBindAddress,
    autoStart: rule.autoStart === true,
    reconnect: rule.reconnect === true
  }
}

export function ForwardsPanel({
  guideOpen = false,
  onGuideClose = () => {}
}: {
  guideOpen?: boolean
  onGuideClose?: () => void
} = {}): React.JSX.Element {
  const t = useT()
  const fmt = useFmt()
  const rules = useForwardsStore((s) => s.rules)
  const states = useForwardsStore((s) => s.states)
  const loaded = useForwardsStore((s) => s.loaded)
  const composeKind = useForwardsStore((s) => s.composeKind)

  const [draft, setDraft] = useState<Draft | null>(null)
  const [fieldErrors, setFieldErrors] = useState<ForwardField[]>([])
  const [busyId, setBusyId] = useState<string | null>(null)
  const [sshHosts, setSshHosts] = useState<string[]>([])
  const [hostInfo, setHostInfo] = useState<ParsedSshG | null>(null)
  const [hostInfoFor, setHostInfoFor] = useState('')
  const [checking, setChecking] = useState(false)
  const [checkResult, setCheckResult] = useState<SshHostCheckResult | null>(null)
  const [checkError, setCheckError] = useState<string | null>(null)

  useEffect(() => {
    void useForwardsStore.getState().load().catch((err) => {
      console.error('[forwards] load', err)
    })
    void dataSource()
      .forwards.sshHosts()
      .then(setSshHosts)
      .catch(() => {})
  }, [])

  const draftHost = draft?.rule.sshHost.trim() ?? ''
  useEffect(() => {
    setCheckResult(null)
    setCheckError(null)
    if (!draftHost) {
      setHostInfo(null)
      setHostInfoFor('')
      return
    }
    let cancelled = false
    const timer = setTimeout(() => {
      void dataSource()
        .forwards.resolveSshHost(draftHost)
        .then((info) => {
          if (cancelled) return
          setHostInfo(info)
          setHostInfoFor(draftHost)
        })
        .catch(() => {
          if (cancelled) return
          setHostInfo(null)
          setHostInfoFor(draftHost)
        })
    }, 300)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [draftHost])

  const loading = !loaded && rules.length === 0

  const openCreate = (kind: ForwardKind = 'local'): void => {
    setFieldErrors([])
    setCheckResult(null)
    setCheckError(null)
    setHostInfo(null)
    setHostInfoFor('')
    setDraft({ mode: 'create', id: null, rule: createForwardRule(kind) })
  }

  // 顶栏「新建规则」不在这个组件里，用 store 传一次请求过来
  useEffect(() => {
    if (!composeKind) return
    openCreate(composeKind)
    useForwardsStore.getState().requestCompose(null)
    // 只响应这一次请求；openCreate 读的是当次渲染的 setter
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [composeKind])
  const openEdit = (rule: PortForwardRule): void => {
    setFieldErrors([])
    setCheckResult(null)
    setCheckError(null)
    setHostInfo(null)
    setHostInfoFor('')
    setDraft({ mode: 'edit', id: rule.id, rule: { ...rule } })
  }

  const patchDraft = (patch: Partial<PortForwardRule>): void => {
    setDraft((d) => (d ? { ...d, rule: { ...d.rule, ...patch } } : d))
  }

  const changeKind = (kind: ForwardKind): void => {
    setDraft((d) => {
      if (!d) return d
      const defaults = createForwardRule(kind)
      const rule = { ...d.rule, kind }
      if (kind === 'socks') rule.remotePort = 0
      else if (d.rule.remotePort === 0) rule.remotePort = defaults.remotePort
      return { ...d, rule }
    })
    setFieldErrors([])
  }

  const onTestHost = async (): Promise<void> => {
    if (!draft) return
    const host = draft.rule.sshHost.trim()
    if (!isForwardHost(host)) {
      setCheckResult(null)
      setCheckError(t('forwards.err.field.sshHost'))
      return
    }
    setChecking(true)
    setCheckError(null)
    setCheckResult(null)
    try {
      const result = await dataSource().forwards.checkSshHost(host)
      setCheckResult(result)
    } catch (err) {
      setCheckError(err instanceof Error ? err.message : String(err))
    } finally {
      setChecking(false)
    }
  }

  const submitDraft = async (): Promise<void> => {
    if (!draft) return
    const candidate: PortForwardRule = {
      ...draft.rule,
      id: draft.id ?? 'new',
      sshHost: draft.rule.sshHost.trim(),
      remoteHost: draft.rule.remoteHost.trim(),
      label: draft.rule.label.trim()
    }
    const errs = forwardRuleErrors(candidate)
    if (errs.length > 0) {
      setFieldErrors(errs)
      return
    }
    try {
      if (draft.mode === 'create') await useForwardsStore.getState().add(ruleInput(candidate))
      else await useForwardsStore.getState().update(candidate)
      setDraft(null)
      setFieldErrors([])
    } catch (err) {
      setFieldErrors([])
      showToast(fmt(t('forwards.toast.actionFailed'), { M: actionError(err, t) }), '#f87171', 'fa-circle-exclamation')
    }
  }

  const onStart = async (rule: PortForwardRule): Promise<void> => {
    const bindAll = (rule.kind === 'remote' ? rule.remoteBindAddress : rule.bindAddress) === '0.0.0.0'
    if (bindAll) {
      const ok = await confirmDangerous.request(
        rule.kind === 'remote' ? t('forwards.confirm.bindRemote') : t('forwards.confirm.bindLocal')
      )
      if (!ok) return
    }
    setBusyId(rule.id)
    try {
      await useForwardsStore.getState().start(rule.id)
    } catch (err) {
      showToast(fmt(t('forwards.toast.startFailed'), { M: actionError(err, t) }), '#f87171', 'fa-circle-exclamation')
    } finally {
      setBusyId(null)
    }
  }

  const onStop = async (rule: PortForwardRule): Promise<void> => {
    setBusyId(rule.id)
    try {
      await useForwardsStore.getState().stop(rule.id)
    } catch (err) {
      showToast(fmt(t('forwards.toast.actionFailed'), { M: actionError(err, t) }), '#f87171', 'fa-circle-exclamation')
    } finally {
      setBusyId(null)
    }
  }

  const onDelete = async (rule: PortForwardRule): Promise<void> => {
    const name = rule.label || describeForwardRule(rule)
    const ok = await confirmDangerous.request(fmt(t('forwards.confirm.delete'), { N: name }))
    if (!ok) return
    setBusyId(rule.id)
    try {
      await useForwardsStore.getState().remove(rule.id)
    } catch (err) {
      showToast(fmt(t('forwards.toast.actionFailed'), { M: actionError(err, t) }), '#f87171', 'fa-circle-exclamation')
    } finally {
      setBusyId(null)
    }
  }

  const onOpenLocal = (rule: PortForwardRule): void => {
    const url = `http://127.0.0.1:${rule.localPort}`
    if (!isOpenableUrl(url)) {
      showToast(t('toast.svcUrlInvalid'), '#f87171', 'fa-circle-exclamation')
      return
    }
    showToast(fmt(t('toast.svcUrlOpening'), { U: url }), '#60a5fa', 'fa-arrow-up-right-from-square')
    openExternal(url)
  }

  const fieldErr = (field: ForwardField): string | null =>
    fieldErrors.includes(field) ? t(`forwards.err.field.${field}`) : null

  const noRules = !loading && rules.length === 0

  return (
    <div className="pf-panel" id="forwardsPanel">
      <div className="list-container" id="pfList">
        {loading ? (
          <Skeleton rows={4} />
        ) : (
          rules.map((rule) => {
            const state = forwardStateOf(states, rule.id)
            const running =
              state.status === 'running' || state.status === 'starting' || state.status === 'reconnecting'
            const busy = busyId === rule.id
            return (
              <div key={rule.id} className={`svc-col-card pf-card pf-status-${state.status}`} data-forward-id={rule.id}>
                <div className="svc-r1">
                  <span className={`pf-dot pf-dot-${state.status}`} />
                  <span className={`pf-kind-badge pf-kind-${rule.kind}`}>{t(`forwards.kind.${rule.kind}`)}</span>
                  <span className="svc-name">{rule.label || describeForwardRule(rule)}</span>
                  <span className={`pf-status-pill pf-status-pill-${state.status}`}>
                    {t(`forwards.status.${state.status}`)}
                  </span>
                  {state.status === 'error' && state.error && <ErrorHint error={state.error} host={rule.sshHost} />}
                  {state.status === 'running' && <UsageHint rule={rule} />}
                  {state.pid !== null && <span className="tag blue">{fmt(t('forwards.pid'), { P: state.pid })}</span>}
                  <div className="row-actions">
                    {running ? (
                      <ActBtn
                        icon="fa-solid fa-stop"
                        opts={{ cls: 'red', title: t('forwards.act.stop'), disabled: busy, onPress: () => void onStop(rule) }}
                      />
                    ) : (
                      <ActBtn
                        icon="fa-solid fa-play"
                        opts={{ cls: 'green', title: t('forwards.act.start'), disabled: busy, onPress: () => void onStart(rule) }}
                      />
                    )}
                    {rule.kind === 'local' && state.status === 'running' && (
                      <ActBtn
                        icon="fa-solid fa-arrow-up-right-from-square"
                        opts={{ title: t('forwards.act.open'), onPress: () => onOpenLocal(rule) }}
                      />
                    )}
                    <ActBtn
                      icon="fa-solid fa-pen"
                      opts={{
                        title: running ? t('forwards.err.running') : t('forwards.act.edit'),
                        disabled: busy || running,
                        onPress: () => openEdit(rule)
                      }}
                    />
                    <ActBtn
                      icon="fa-solid fa-trash"
                      opts={{
                        cls: 'red',
                        title: running ? t('forwards.err.running') : t('forwards.act.delete'),
                        disabled: busy || running,
                        onPress: () => void onDelete(rule)
                      }}
                    />
                  </div>
                </div>
                {rule.label && <div className="svc-cmd">{describeForwardRule(rule)}</div>}
              </div>
            )
          })
        )}

        {noRules && <ForwardsGuide open bare onUseScenario={(kind) => openCreate(kind)} />}
      </div>

      {rules.length > 0 && guideOpen && (
        <>
          <div className="pf-guide-scrim" onClick={onGuideClose} />
          <div className="pf-guide-popover" id="pfGuidePopover">
            <ForwardsGuide
              open
              bare
              onUseScenario={(kind) => {
                onGuideClose()
                openCreate(kind)
              }}
            />
          </div>
        </>
      )}

      <Modal id="pfEditModal" open={!!draft} onClose={() => setDraft(null)}>
        {draft && (
          <div className="modal-box pf-form-box" style={{ width: 520 }}>
            <div className="modal-hdr">
              <span className="modal-title">
                <i className="fa-solid fa-arrows-left-right-to-line" style={{ color: 'var(--accent2)', marginRight: 7 }} />
                <span>{draft.mode === 'create' ? t('forwards.form.title.create') : t('forwards.form.title.edit')}</span>
              </span>
              <button className="modal-close" type="button" onClick={() => setDraft(null)}>
                <i className="fa-solid fa-xmark" />
              </button>
            </div>
            <div className="modal-body pf-form-body">
              <label className="pf-field">
                <span className="pf-field-label">{t('forwards.field.label')}</span>
                <input
                  id="pfFieldLabel"
                  className="f-input"
                  type="text"
                  value={draft.rule.label}
                  placeholder={t('forwards.field.labelPlaceholder')}
                  autoFocus
                  onChange={(e) => patchDraft({ label: e.target.value })}
                />
                {fieldErr('label') && <span className="pf-field-error">{fieldErr('label')}</span>}
              </label>

              <div className="pf-field">
                <span className="pf-field-label pf-host-label">
                  {t('forwards.field.sshHost')}
                  <CheckHint
                    id="pfHostHint"
                    label={t('forwards.field.sshHost')}
                    text={t('forwards.field.sshHostHint')}
                    placement="down"
                  />
                </span>
                <div className="pf-host-row">
                  <input
                    id="pfFieldHost"
                    className="f-input"
                    type="text"
                    list="pfSshHostOptions"
                    value={draft.rule.sshHost}
                    placeholder={t('forwards.field.sshHostPlaceholder')}
                    onChange={(e) => patchDraft({ sshHost: e.target.value })}
                  />
                  <datalist id="pfSshHostOptions">
                    {sshHosts.map((h) => (
                      <option key={h} value={h} />
                    ))}
                  </datalist>
                  <div className="pf-host-tools">
                    <button type="button" className="d-btn" disabled={checking} onClick={() => void onTestHost()}>
                      <i className={checking ? 'fa-solid fa-spinner fa-spin' : 'fa-solid fa-plug'} />
                      {checking ? t('forwards.ssh.testing') : t('forwards.ssh.test')}
                    </button>
                  </div>
                </div>
                {hostInfoFor === draftHost && hostInfo && (
                  <span className="pf-host-summary">
                    {hostInfo.user ? `${hostInfo.user}@` : ''}
                    {hostInfo.hostname || draftHost}:{hostInfo.port}
                    {hostInfo.proxyJump && ` · ${fmt(t('forwards.ssh.viaJump'), { J: hostInfo.proxyJump })}`}
                    {hostInfo.hasProxyCommand && ` · ${t('forwards.ssh.usesProxyCommand')}`}
                  </span>
                )}
                {checkError && <span className="pf-field-error">{checkError}</span>}
                {checkResult && (
                  <div className={`pf-ssh-check ${checkResult.ok ? 'ok' : 'fail'}`}>
                    <div className="pf-ssh-check-title">
                      <i className={checkResult.ok ? 'fa-solid fa-circle-check' : 'fa-solid fa-circle-exclamation'} />
                      {sshCheckCopy(checkResult.category, t).title}
                    </div>
                    <div className="pf-ssh-check-hint">{sshCheckCopy(checkResult.category, t).hint}</div>
                    {!checkResult.ok && (
                      <div className="pf-ssh-agent">
                        {!checkResult.agent.available
                          ? t('forwards.ssh.agentOff')
                          : checkResult.agent.keys === 0
                            ? t('forwards.ssh.agentNone')
                            : fmt(t('forwards.ssh.agentKeys'), { N: checkResult.agent.keys ?? 0 })}
                      </div>
                    )}
                    {!checkResult.ok &&
                      (checkResult.category === 'hostkey-unknown' || checkResult.category === 'hostkey-changed') && (
                        <div className="pf-ssh-cmd">
                          <code>ssh {draftHost}</code>
                          <button
                            type="button"
                            className="d-btn"
                            onClick={() => {
                              void copyText(`ssh ${draftHost}`)
                              showToast(t('forwards.ssh.copied'), '#22d3ee', 'fa-copy')
                            }}
                          >
                            <i className="fa-solid fa-copy" /> {t('forwards.ssh.copyCommand')}
                          </button>
                        </div>
                      )}
                    {!checkResult.ok && checkResult.stderr && <pre className="pf-ssh-raw">{checkResult.stderr}</pre>}
                  </div>
                )}
                {fieldErr('sshHost') && <span className="pf-field-error">{fieldErr('sshHost')}</span>}
              </div>

              <div className="pf-field">
                <span className="pf-field-label">{t('forwards.field.kind')}</span>
                <div className="pf-kind-seg" role="radiogroup" aria-label={t('forwards.field.kind')}>
                  {(['local', 'remote', 'socks'] as const).map((k) => (
                    <button
                      key={k}
                      type="button"
                      role="radio"
                      aria-checked={draft.rule.kind === k}
                      data-kind={k}
                      className={draft.rule.kind === k ? 'on' : ''}
                      onClick={() => changeKind(k)}
                    >
                      {t(`forwards.kind.${k}`)}
                    </button>
                  ))}
                </div>
              </div>

              {draft.rule.kind === 'remote' ? (
                <>
                  <div className="pf-row2">
                    <label className="pf-field">
                      <span className="pf-field-label">{t('forwards.field.remoteBindAddress')}</span>
                      <select
                        id="pfFieldBind"
                        className="f-input"
                        value={draft.rule.remoteBindAddress}
                        onChange={(e) => patchDraft({ remoteBindAddress: e.target.value as ForwardBindAddress })}
                      >
                        <option value="127.0.0.1">{t('forwards.bind.loopback')}</option>
                        <option value="0.0.0.0">{t('forwards.bind.remoteAll')}</option>
                      </select>
                    </label>
                    <label className="pf-field">
                      <span className="pf-field-label">{t('forwards.field.remotePortListen')}</span>
                      <input
                        id="pfFieldRemotePort"
                        className="f-input"
                        type="number"
                        min={1}
                        max={65535}
                        value={draft.rule.remotePort || ''}
                        onChange={(e) => patchDraft({ remotePort: e.target.value === '' ? 0 : Number(e.target.value) })}
                      />
                      {fieldErr('remotePort') && <span className="pf-field-error">{fieldErr('remotePort')}</span>}
                    </label>
                  </div>
                  <div className="pf-row2">
                    <label className="pf-field">
                      <span className="pf-field-label">{t('forwards.field.remoteHostLocal')}</span>
                      <input
                        id="pfFieldRemoteHost"
                        className="f-input"
                        type="text"
                        value={draft.rule.remoteHost}
                        onChange={(e) => patchDraft({ remoteHost: e.target.value })}
                      />
                      {fieldErr('remoteHost') && <span className="pf-field-error">{fieldErr('remoteHost')}</span>}
                    </label>
                    <label className="pf-field">
                      <span className="pf-field-label">{t('forwards.field.localPortTarget')}</span>
                      <input
                        id="pfFieldLocalPort"
                        className="f-input"
                        type="number"
                        min={1}
                        max={65535}
                        value={draft.rule.localPort || ''}
                        onChange={(e) => patchDraft({ localPort: e.target.value === '' ? 0 : Number(e.target.value) })}
                      />
                      {fieldErr('localPort') && <span className="pf-field-error">{fieldErr('localPort')}</span>}
                    </label>
                  </div>
                  <p className="pf-form-hint">{t('forwards.form.hint.remote')}</p>
                </>
              ) : (
                <>
                  <div className="pf-row2">
                    <label className="pf-field">
                      <span className="pf-field-label">{t('forwards.field.bindAddress')}</span>
                      <select
                        id="pfFieldBind"
                        className="f-input"
                        value={draft.rule.bindAddress}
                        onChange={(e) => patchDraft({ bindAddress: e.target.value as ForwardBindAddress })}
                      >
                        <option value="127.0.0.1">{t('forwards.bind.loopback')}</option>
                        <option value="0.0.0.0">{t('forwards.bind.all')}</option>
                      </select>
                    </label>
                    <label className="pf-field">
                      <span className="pf-field-label">{t('forwards.field.localPortListen')}</span>
                      <input
                        id="pfFieldLocalPort"
                        className="f-input"
                        type="number"
                        min={1}
                        max={65535}
                        value={draft.rule.localPort || ''}
                        onChange={(e) => patchDraft({ localPort: e.target.value === '' ? 0 : Number(e.target.value) })}
                      />
                      {fieldErr('localPort') && <span className="pf-field-error">{fieldErr('localPort')}</span>}
                    </label>
                  </div>
                  {draft.rule.kind === 'local' && (
                    <>
                      <div className="pf-row2">
                        <label className="pf-field">
                          <span className="pf-field-label">{t('forwards.field.remoteHostTarget')}</span>
                          <input
                            id="pfFieldRemoteHost"
                            className="f-input"
                            type="text"
                            value={draft.rule.remoteHost}
                            onChange={(e) => patchDraft({ remoteHost: e.target.value })}
                          />
                          {fieldErr('remoteHost') && <span className="pf-field-error">{fieldErr('remoteHost')}</span>}
                        </label>
                        <label className="pf-field">
                          <span className="pf-field-label">{t('forwards.field.remotePortTarget')}</span>
                          <input
                            id="pfFieldRemotePort"
                            className="f-input"
                            type="number"
                            min={1}
                            max={65535}
                            value={draft.rule.remotePort || ''}
                            onChange={(e) => patchDraft({ remotePort: e.target.value === '' ? 0 : Number(e.target.value) })}
                          />
                          {fieldErr('remotePort') && <span className="pf-field-error">{fieldErr('remotePort')}</span>}
                        </label>
                      </div>
                      <p className="pf-form-hint">{t('forwards.form.hint.local')}</p>
                    </>
                  )}
                  {draft.rule.kind === 'socks' && <p className="pf-form-hint">{t('forwards.form.hint.socks')}</p>}
                </>
              )}

              <div className="pf-check-options">
                <div className="pf-check-row">
                  <label className="pf-check">
                    <input
                      id="pfAutoStart"
                      type="checkbox"
                      checked={draft.rule.autoStart}
                      onChange={(e) => patchDraft({ autoStart: e.target.checked })}
                    />
                    <span className="pf-check-title">{t('forwards.field.autoStart')}</span>
                  </label>
                  <CheckHint id="pfAutoStartHint" label={t('forwards.field.autoStart')} text={t('forwards.field.autoStartHint')} />
                </div>
                <div className="pf-check-row">
                  <label className="pf-check">
                    <input
                      id="pfReconnect"
                      type="checkbox"
                      checked={draft.rule.reconnect}
                      onChange={(e) => patchDraft({ reconnect: e.target.checked })}
                    />
                    <span className="pf-check-title">{t('forwards.field.reconnect')}</span>
                  </label>
                  <CheckHint id="pfReconnectHint" label={t('forwards.field.reconnect')} text={t('forwards.field.reconnectHint')} />
                </div>
              </div>
            </div>
            <div className="modal-footer">
              <button type="button" className="d-btn" onClick={() => setDraft(null)}>
                {t('common.cancel')}
              </button>
              <button type="button" className="d-btn accent" id="pfSaveBtn" onClick={() => void submitDraft()}>
                {t('common.save')}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  )
}

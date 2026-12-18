// 端口转发面板:规则列表 + 新建/编辑弹窗 + 场景说明
// 规则存在设置里,运行态来自 main;每条都要用户显式启动,不自动运行。
import { useEffect, useState } from 'react'
import { useT, useFmt } from '../../hooks/useT'
import { useForwardsStore, forwardStateOf } from '../../state/forwards-store'
import { Modal } from '../../components/Modal'
import { ActBtn } from '../../components/ui/ActBtn'
import { Skeleton } from '../../components/ui/Skeleton'
import { showToast, openExternal } from '../../lib/utils'
import { confirmDangerous } from '../../lib/elevation'
import { isOpenableUrl } from '../../lib/svc-override'
import {
  createForwardRule,
  describeForwardRule,
  forwardRuleErrors,
  FORWARD_KINDS,
  type ForwardBindAddress,
  type ForwardField,
  type ForwardKind,
  type PortForwardRule
} from '@shared/forwards'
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

function runtimeError(error: string, t: (k: string) => string): string {
  if (error.startsWith('ERR_PORT_IN_USE')) return t('forwards.err.portInUse')
  if (error.startsWith('ERR_INVALID')) return t('forwards.err.invalid')
  return error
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
    remoteBindAddress: rule.remoteBindAddress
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

  useEffect(() => {
    void useForwardsStore.getState().load().catch((err) => {
      console.error('[forwards] load', err)
    })
  }, [])

  const loading = !loaded && rules.length === 0

  const openCreate = (kind: ForwardKind = 'local'): void => {
    setFieldErrors([])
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
            const running = state.status === 'running' || state.status === 'starting'
            const busy = busyId === rule.id
            return (
              <div key={rule.id} className={`svc-col-card pf-card pf-status-${state.status}`} data-forward-id={rule.id}>
                <div className="svc-r1">
                  <span className={`pf-dot pf-dot-${state.status}`} />
                  <span className={`pf-kind-badge pf-kind-${rule.kind}`}>{t(`forwards.kind.${rule.kind}`)}</span>
                  <span className="svc-name">{rule.label || describeForwardRule(rule)}</span>
                  <span className="tag dim">{t(`forwards.status.${state.status}`)}</span>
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
                {state.status === 'error' && state.error && (
                  <div className="pf-card-error">
                    <pre className="pf-error-text">{runtimeError(state.error, t)}</pre>
                    <div className="pf-error-hint">{fmt(t('forwards.err.hostHint'), { HOST: rule.sshHost })}</div>
                  </div>
                )}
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
                <span className="pf-field-label">{t('forwards.field.kind')}</span>
                <select
                  className="f-input"
                  value={draft.rule.kind}
                  onChange={(e) => changeKind(e.target.value as ForwardKind)}
                >
                  {FORWARD_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {t(`forwards.kind.${k}`)}
                    </option>
                  ))}
                </select>
              </label>

              <label className="pf-field">
                <span className="pf-field-label">{t('forwards.field.sshHost')}</span>
                <input
                  className="f-input"
                  type="text"
                  value={draft.rule.sshHost}
                  placeholder={t('forwards.field.sshHostPlaceholder')}
                  autoFocus
                  onChange={(e) => patchDraft({ sshHost: e.target.value })}
                />
                {fieldErr('sshHost') && <span className="pf-field-error">{fieldErr('sshHost')}</span>}
              </label>

              <label className="pf-field">
                <span className="pf-field-label">{t('forwards.field.label')}</span>
                <input
                  className="f-input"
                  type="text"
                  value={draft.rule.label}
                  placeholder={t('forwards.field.labelPlaceholder')}
                  onChange={(e) => patchDraft({ label: e.target.value })}
                />
                {fieldErr('label') && <span className="pf-field-error">{fieldErr('label')}</span>}
              </label>

              {draft.rule.kind === 'remote' ? (
                <>
                  <div className="pf-row2">
                    <label className="pf-field">
                      <span className="pf-field-label">{t('forwards.field.remoteBindAddress')}</span>
                      <select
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
                      <span className="pf-field-label">{t('forwards.field.localPortListen')}</span>
                      <input
                        className="f-input"
                        type="number"
                        min={1}
                        max={65535}
                        value={draft.rule.localPort || ''}
                        onChange={(e) => patchDraft({ localPort: e.target.value === '' ? 0 : Number(e.target.value) })}
                      />
                      {fieldErr('localPort') && <span className="pf-field-error">{fieldErr('localPort')}</span>}
                    </label>
                    <label className="pf-field">
                      <span className="pf-field-label">{t('forwards.field.bindAddress')}</span>
                      <select
                        className="f-input"
                        value={draft.rule.bindAddress}
                        onChange={(e) => patchDraft({ bindAddress: e.target.value as ForwardBindAddress })}
                      >
                        <option value="127.0.0.1">{t('forwards.bind.loopback')}</option>
                        <option value="0.0.0.0">{t('forwards.bind.all')}</option>
                      </select>
                    </label>
                  </div>
                  {draft.rule.kind === 'local' && (
                    <>
                      <div className="pf-row2">
                        <label className="pf-field">
                          <span className="pf-field-label">{t('forwards.field.remoteHostTarget')}</span>
                          <input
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

// 端口转发场景说明。没有规则时它就是这一页的内容；有规则时收成一行，点开再看。
// 流向用真实字号的节点，不用会随卡片缩成几像素的 SVG 文字。
import { useEffect, useRef, useState } from 'react'
import { useT } from '../../hooks/useT'
import type { ForwardKind } from '@shared/forwards'

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  })
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    const onChange = (): void => setReduced(mq.matches)
    mq.addEventListener?.('change', onChange)
    return () => mq.removeEventListener?.('change', onChange)
  }, [])
  return reduced
}

function useInView<T extends Element>(): { ref: React.RefObject<T | null>; inView: boolean } {
  const ref = useRef<T | null>(null)
  const [inView, setInView] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el || typeof IntersectionObserver === 'undefined') {
      setInView(true)
      return
    }
    const ob = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        setInView(true)
        ob.disconnect()
      }
    })
    ob.observe(el)
    return () => ob.disconnect()
  }, [])
  return { ref, inView }
}

interface FlowEnd {
  /** 大号显示的端口数字 */
  port?: string
  /** 没有端口时大号显示的文字(如「任意目标」) */
  textKey?: string
  /** 下面一行小字 */
  subKey: string
}

interface Flow {
  from: FlowEnd
  to: FlowEnd
  /** 谁发起连接：本地/SOCKS 是本机,远程转发是远端 */
  origin: 'local' | 'remote'
  flag: '-L' | '-D' | '-R'
  /** 命令里的端口部分；第二个端口为空时是 SOCKS 这种不带目标的写法 */
  spec: { first: string; second?: string }
  host: string
}

const FLOW: Record<ForwardKind, Flow> = {
  local: {
    from: { port: '15432', subKey: 'forwards.hero.localFrom' },
    to: { port: '5432', subKey: 'forwards.hero.localTo' },
    origin: 'local',
    flag: '-L',
    spec: { first: '15432', second: '5432' },
    host: 'my-server'
  },
  socks: {
    from: { port: '1080', subKey: 'forwards.hero.socksFrom' },
    to: { textKey: 'forwards.diagram.socks.target', subKey: 'forwards.diagram.socksResolve' },
    origin: 'local',
    flag: '-D',
    spec: { first: '1080' },
    host: 'my-server'
  },
  remote: {
    from: { port: '8080', subKey: 'forwards.hero.remoteFrom' },
    to: { port: '3000', subKey: 'forwards.hero.remoteTo' },
    origin: 'remote',
    flag: '-R',
    spec: { first: '8080', second: '3000' },
    host: 'my-server'
  }
}

const KIND_ICON: Record<ForwardKind, string> = {
  local: 'fa-solid fa-arrow-right-to-bracket',
  socks: 'fa-solid fa-globe',
  remote: 'fa-solid fa-tower-broadcast'
}

function PointView({ end, align }: { end: FlowEnd; align: 'left' | 'right' }): React.JSX.Element {
  const t = useT()
  return (
    <div className={align === 'right' ? 'pf-point pf-point-right' : 'pf-point'}>
      {end.port ? (
        <span className="pf-point-num">{end.port}</span>
      ) : (
        <span className="pf-point-text">{t(end.textKey ?? '')}</span>
      )}
      <span className="pf-point-sub">{t(end.subKey)}</span>
    </div>
  )
}

function ForwardFlow({ kind, animate }: { kind: ForwardKind; animate: boolean }): React.JSX.Element {
  const t = useT()
  const flow = FLOW[kind]
  const cmd = `ssh -N ${flow.flag} ${flow.spec.first}${flow.spec.second ? `:127.0.0.1:${flow.spec.second}` : ''} ${flow.host}`
  return (
    <div className="pf-flow">
      <span className="pf-flow-meta">
        <i className="fa-solid fa-arrow-right-long" aria-hidden="true" />
        {t(flow.origin === 'remote' ? 'forwards.diagram.fromRemote' : 'forwards.diagram.fromLocal')}
      </span>
      <div className={`pf-route${animate ? ' pf-diagram-run' : ' pf-diagram-static'}`}>
        <PointView end={flow.from} align="left" />
        <div className="pf-track" aria-hidden="true">
          <span className="pf-track-line">{animate && <i className="pf-diagram-packet" />}</span>
          <span className="pf-track-tag">
            <i className="fa-solid fa-right-left" /> {t('forwards.diagram.relay')}
          </span>
        </div>
        <PointView end={flow.to} align="right" />
      </div>
      <code className="pf-cmd" title={t('forwards.diagram.tunnel')}>
        <span className="pf-cmd-prompt">$</span> ssh -N <span className="pf-cmd-flag">{flow.flag}</span>{' '}
        <span className="pf-cmd-port">{flow.spec.first}</span>
        {flow.spec.second ? (
          <>
            :127.0.0.1:<span className="pf-cmd-port">{flow.spec.second}</span>
          </>
        ) : null}{' '}
        <span className="pf-cmd-host">{flow.host}</span>
      </code>
    </div>
  )
}

interface Scenario {
  kind: ForwardKind
  titleKey: string
  problemKey: string
  exampleKey: string
  hintKey: string
}

const SCENARIOS: Scenario[] = [
  {
    kind: 'local',
    titleKey: 'forwards.guide.local.title',
    problemKey: 'forwards.guide.local.problem',
    exampleKey: 'forwards.guide.local.example',
    hintKey: 'forwards.guide.local.hint'
  },
  {
    kind: 'socks',
    titleKey: 'forwards.guide.socks.title',
    problemKey: 'forwards.guide.socks.problem',
    exampleKey: 'forwards.guide.socks.example',
    hintKey: 'forwards.guide.socks.hint'
  },
  {
    kind: 'remote',
    titleKey: 'forwards.guide.remote.title',
    problemKey: 'forwards.guide.remote.problem',
    exampleKey: 'forwards.guide.remote.example',
    hintKey: 'forwards.guide.remote.hint'
  }
]

function ScenarioCard({
  scenario,
  animate,
  onUse
}: {
  scenario: Scenario
  animate: boolean
  onUse: () => void
}): React.JSX.Element {
  const t = useT()
  const [hovered, setHovered] = useState(false)
  const detailId = `pf-detail-${scenario.kind}`

  return (
    <article
      className={`pf-guide-card${hovered ? ' is-open' : ''}`}
      data-kind={scenario.kind}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <header className="pf-guide-card-head">
        <span className="pf-guide-icon" aria-hidden="true">
          <i className={KIND_ICON[scenario.kind]} />
        </span>
        <div className="pf-guide-card-heading">
          <span className="pf-guide-kind">{t(`forwards.kind.${scenario.kind}`)}</span>
          <h3 className="pf-guide-card-title">{t(scenario.titleKey)}</h3>
        </div>
      </header>
      <ForwardFlow kind={scenario.kind} animate={animate} />
      <div className="pf-guide-actions">
        <button type="button" className="d-btn accent pf-guide-use" onClick={onUse}>
          <i className="fa-solid fa-plus" /> {t('forwards.newFromScenario')}
        </button>
      </div>
      <div id={detailId} className={`pf-guide-detail${hovered ? ' open' : ''}`} aria-hidden={!hovered}>
        <div className="pf-guide-detail-clip">
          <div className="pf-guide-detail-panel">
            <p className="pf-guide-problem">{t(scenario.problemKey)}</p>
            <p className="pf-guide-example">{t(scenario.exampleKey)}</p>
            <p className="pf-guide-hint">{t(scenario.hintKey)}</p>
          </div>
        </div>
      </div>
    </article>
  )
}

export function ForwardsGuide({
  open,
  bare = false,
  onUseScenario
}: {
  open: boolean
  /** 没有规则时说明就是页面本身，不再套一层「收起」 */
  bare?: boolean
  onUseScenario: (kind: ForwardKind) => void
}): React.JSX.Element {
  const t = useT()
  const reduced = useReducedMotion()
  const { ref, inView } = useInView<HTMLDivElement>()
  const animate = inView && !reduced && open

  return (
    <section className={`pf-guide${bare ? ' pf-guide-bare' : ''}`} id="pfGuide" ref={ref}>
      {open && (
        <>
          <div className="pf-guide-cards">
            {SCENARIOS.map((s) => (
              <ScenarioCard key={s.kind} scenario={s} animate={animate} onUse={() => onUseScenario(s.kind)} />
            ))}
          </div>
          <ul className="pf-notes">
            <li>{t('forwards.guide.note.ssh')}</li>
            <li>{t('forwards.guide.note.noAuto')}</li>
            <li>{t('forwards.guide.note.loopback')}</li>
            <li>{t('forwards.guide.note.stop')}</li>
          </ul>
        </>
      )}
    </section>
  )
}

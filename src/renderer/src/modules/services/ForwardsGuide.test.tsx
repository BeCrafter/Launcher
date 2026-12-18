import { fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ForwardsGuide } from './ForwardsGuide'

class ActiveIntersectionObserver {
  private cb: (entries: { isIntersecting: boolean }[]) => void
  constructor(cb: (entries: { isIntersecting: boolean }[]) => void) {
    this.cb = cb
  }
  observe(): void {
    this.cb([{ isIntersecting: true }])
  }
  disconnect(): void {}
  unobserve(): void {}
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('ForwardsGuide', () => {
  it('收起时不渲染场景;展开后三张场景卡与示例一致', () => {
    const { container, rerender } = render(<ForwardsGuide open={false} onUseScenario={() => {}} />)
    expect(container.querySelectorAll('.pf-guide-card')).toHaveLength(0)

    rerender(<ForwardsGuide open onUseScenario={() => {}} />)
    const cards = [...container.querySelectorAll('.pf-guide-card')]
    expect(cards.map((c) => c.getAttribute('data-kind'))).toEqual(['local', 'socks', 'remote'])
    for (const card of cards) expect(card.textContent).toContain('转发服务')
    // 发起方向是本机/远端最直观的区别
    expect(cards[0].textContent).toContain('由这台电脑发起')
    expect(cards[1].textContent).toContain('由这台电脑发起')
    expect(cards[2].textContent).toContain('由远端发起')
    expect(cards[1].textContent).toContain('由服务器解析')
    // 三种转发的 ssh 标记各不相同，命令里要如实写出来
    expect(cards[0].textContent).toContain('-L')
    expect(cards[1].textContent).toContain('-D')
    expect(cards[2].textContent).toContain('-R')
    expect(cards[0].textContent).toContain('15432')
    expect(cards[0].textContent).toContain('5432')
    expect(cards[1].textContent).toContain('socks5-hostname')
    expect(cards[2].textContent).toContain('8080')
    expect(cards[2].textContent).toContain('3000')
  })

  it('默认精简展示;悬停时详情浮层在卡片下方展开,移开后收起', () => {
    const { container } = render(<ForwardsGuide open onUseScenario={() => {}} />)
    const card = container.querySelectorAll<HTMLElement>('.pf-guide-card')[0]
    const detail = card.querySelector<HTMLElement>('.pf-guide-detail')!
    // 浮层直接挂在卡片上，贴着卡片底部延伸
    expect(detail.parentElement).toBe(card)
    expect(card.querySelector('.pf-guide-more')).toBeNull()
    expect(detail.classList.contains('open')).toBe(false)
    expect(detail.getAttribute('aria-hidden')).toBe('true')

    fireEvent.mouseEnter(card)
    expect(detail.classList.contains('open')).toBe(true)
    expect(detail.getAttribute('aria-hidden')).toBe('false')

    fireEvent.mouseLeave(card)
    expect(detail.classList.contains('open')).toBe(false)
  })

  it('点「用这个场景新建」把对应类型回传', () => {
    const onUse = vi.fn()
    const { container } = render(<ForwardsGuide open onUseScenario={onUse} />)
    const btns = container.querySelectorAll<HTMLButtonElement>('.pf-guide-use')
    fireEvent.click(btns[0])
    fireEvent.click(btns[1])
    fireEvent.click(btns[2])
    expect(onUse.mock.calls.map((c) => c[0])).toEqual(['local', 'socks', 'remote'])
  })

  it('进入视口且允许动效时渲染数据点;reduced-motion 下挂静态类且不渲染动画点', () => {
    vi.stubGlobal('IntersectionObserver', ActiveIntersectionObserver)
    const first = render(<ForwardsGuide open onUseScenario={() => {}} />)
    expect(first.container.querySelectorAll('.pf-diagram-packet').length).toBeGreaterThan(0)
    expect(first.container.querySelector('.pf-diagram-run')).not.toBeNull()
    first.unmount()

    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('prefers-reduced-motion'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {}
    }))
    const second = render(<ForwardsGuide open onUseScenario={() => {}} />)
    expect(second.container.querySelectorAll('.pf-diagram-packet')).toHaveLength(0)
    expect(second.container.querySelectorAll('.pf-diagram-static')).toHaveLength(3)
    expect(second.container.querySelector('.pf-diagram-run')).toBeNull()
  })
})

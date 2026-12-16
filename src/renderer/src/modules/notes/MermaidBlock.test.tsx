import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useLightboxStore } from '../../state/lightbox-store'
import { MermaidBlock } from './MermaidBlock'

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><circle r="4" cx="4" cy="4" /></svg>'

vi.mock('../../lib/mermaid-render', () => ({
  renderMermaid: vi.fn(async () => ({ svg: SVG, error: null }))
}))

async function renderReady(): Promise<HTMLElement> {
  const view = render(<MermaidBlock code="graph TD; A-->B" />)
  await waitFor(() => expect(view.container.querySelector('.md-mermaid-canvas')).not.toBeNull())
  return view.container
}

describe('MermaidBlock', () => {
  it('点击正文图表打开共享 lightbox', async () => {
    const container = await renderReady()
    const canvas = container.querySelector('.md-mermaid-canvas') as HTMLElement

    fireEvent.click(canvas)

    expect(useLightboxStore.getState().item).toEqual({
      kind: 'svg',
      svg: SVG,
      label: '图表'
    })
  })

  it('工具条「放大查看」走同一个入口', async () => {
    await renderReady()

    fireEvent.click(screen.getByTitle('放大查看'))

    expect(useLightboxStore.getState().item).toMatchObject({ kind: 'svg', svg: SVG })
  })

  it('复制按钮不触发查看器', async () => {
    await renderReady()

    fireEvent.click(screen.getByTitle('复制源码'))

    expect(useLightboxStore.getState().item).toBeNull()
  })

  it('甘特默认静态图，点「编辑排期」才进入交互层', async () => {
    const code = 'gantt\n    dateFormat YYYY-MM-DD\n    A :a, 2026-01-01, 2d'
    const view = render(<MermaidBlock code={code} onUpdateSource={() => {}} />)
    await waitFor(() => expect(view.container.querySelector('.md-mermaid-canvas')).not.toBeNull())
    expect(view.container.querySelector('[data-gantt]')).toBeNull()

    fireEvent.click(screen.getByTitle('编辑排期'))
    expect(view.container.querySelector('[data-gantt]')).not.toBeNull()
    expect(view.container.querySelector('.md-mermaid-canvas')).toBeNull()

    fireEvent.click(screen.getByTitle('切回静态图'))
    expect(view.container.querySelector('[data-gantt]')).toBeNull()
    await waitFor(() => expect(view.container.querySelector('.md-mermaid-canvas')).not.toBeNull())
    // 静态 SVG 容器在交互层期间卸载过,切回来必须重新灌回内容(不是一块空画布)
    await waitFor(() =>
      expect(view.container.querySelector('.md-mermaid-svg svg')).not.toBeNull()
    )
  })

  it('非甘特图不出现「编辑排期」', async () => {
    const view = render(<MermaidBlock code="graph TD; A-->B" onUpdateSource={() => {}} />)
    await waitFor(() => expect(view.container.querySelector('.md-mermaid-canvas')).not.toBeNull())
    expect(view.container.querySelector('[data-gantt-toggle]')).toBeNull()
  })

  it('没有回写入口时甘特保持只读、不显示切换按钮', async () => {
    const view = render(
      <MermaidBlock code={'gantt\n    dateFormat YYYY-MM-DD\n    A :a, 2026-01-01, 2d'} />
    )
    await waitFor(() => expect(view.container.querySelector('.md-mermaid-canvas')).not.toBeNull())
    expect(view.container.querySelector('[data-gantt-toggle]')).toBeNull()
  })
})

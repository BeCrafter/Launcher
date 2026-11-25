import { render, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { MathBlock } from './MathBlock'

vi.mock('../../lib/math-render', () => ({
  renderMathHtml: vi.fn(async (tex: string) =>
    tex.includes('bad')
      ? { html: null, error: 'parse error' }
      : { html: '<span class="katex">ok</span>', error: null }
  )
}))

describe('MathBlock', () => {
  it('成功时把净化后的 HTML 注入块级容器', async () => {
    const view = render(<MathBlock tex="a^2" display />)
    await waitFor(() => expect(view.container.querySelector('.md-math .katex')).not.toBeNull())
    expect(view.container.querySelector('.md-math-block')).toBeNull()
    expect(view.container.querySelector('.md-math')?.textContent).toBe('ok')
  })

  it('行内公式用 span', async () => {
    const view = render(<MathBlock tex="a^2" display={false} />)
    await waitFor(() => expect(view.container.querySelector('span.md-math-inline')).not.toBeNull())
  })

  it('失败时显示错误态和原文', async () => {
    const view = render(<MathBlock tex="bad" display />)
    await waitFor(() => expect(view.container.querySelector('.md-math-error')).not.toBeNull())
    expect(view.container.querySelector('.md-math-error')?.textContent).toContain('bad')
    expect(view.container.querySelector('.katex')).toBeNull()
  })
})

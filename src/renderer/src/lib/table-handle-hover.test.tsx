// 行 / 列拖动手柄只在指针进入表格**外侧留白**时显形。
//
// 早先的实现是「指针落在表里任何一格，就给所在行 / 列的手柄加 .show」，
// 于是鼠标还在格子里，左右 / 上方两枚手柄连同行 / 列高亮框就先冒出来了（用户报过）。
// 手柄本身在留白里 pointer-events: auto、靠 :hover 就能显形，所以这里守住：
//   · 指针在格子上 → 任何手柄都不带 show、也没有高亮框；
//   · 指针移到手柄上（留白）→ 高亮框照常出现。

import { fireEvent, render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { renderMarkdown } from './markdown'

const SRC = '| a | b |\n|---|---|\n| 1 | 2 |'

function renderTable(): HTMLElement {
  const { container } = render(
    <>{renderMarkdown(SRC, 't', { extended: true, onEditTable: () => {} })}</>
  )
  return container
}

describe('表格行 / 列手柄的显形时机', () => {
  it('指针落在格子里：手柄不显形，也不画行 / 列高亮框', () => {
    const container = renderTable()
    const cell = container.querySelector('tbody td')
    expect(cell).not.toBeNull()

    fireEvent.pointerMove(cell!, { clientX: 10, clientY: 10 })

    const handles = container.querySelectorAll(
      '.md-table-row-handle, .md-table-col-handle'
    )
    expect(handles.length).toBeGreaterThan(0)
    for (const handle of handles) expect(handle.classList.contains('show')).toBe(false)
    expect(container.querySelector('.md-table-hover-frame')).toBeNull()
  })

  it('指针移到手柄上（外侧留白）：高亮框照常出现', () => {
    const container = renderTable()
    const handles = container.querySelectorAll('.md-table-row-handle')
    // 第一把是表头上那把锁，第二把才是第一行数据
    fireEvent.pointerOver(handles[1]!)
    expect(container.querySelector('.md-table-hover-frame')).not.toBeNull()

    fireEvent.pointerOut(handles[1]!)
    expect(container.querySelector('.md-table-hover-frame')).toBeNull()
  })
})

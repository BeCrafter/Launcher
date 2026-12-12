import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_FIND_OPTIONS, findMatches, type FindOptions } from './note-find'
import {
  alignByLine,
  clearHighlights,
  collectGroups,
  isSyntaxOnlyMatch,
  lineOfOffset,
  paintHighlights,
  rangeForOffsets,
  renderedMatches,
  revealSourceLine,
  type HighlightRegistry
} from './dom-find'

const OPTS: FindOptions = { ...DEFAULT_FIND_OPTIONS }

function mount(html: string): HTMLElement {
  document.body.innerHTML = html
  return document.body.firstElementChild as HTMLElement
}

function groupText(root: HTMLElement): string[] {
  return collectGroups(root).map((group) => group.text)
}

class MemoryHighlight {
  readonly ranges: Range[]
  constructor(...ranges: Range[]) {
    this.ranges = ranges
  }
  get size(): number {
    return this.ranges.length
  }
}

function registry(): { reg: HighlightRegistry; store: Map<string, MemoryHighlight> } {
  const store = new Map<string, MemoryHighlight>()
  return {
    store,
    reg: {
      set: (name, highlight) => {
        store.set(name, highlight as MemoryHighlight)
      },
      delete: (name) => {
        store.delete(name)
      }
    }
  }
}

describe('collectGroups', () => {
  it('跨内联边界拼成一段,Range 起止落在两个文本节点', () => {
    const root = mount('<div><p data-line="3">lo <strong>wo</strong></p></div>')
    const groups = collectGroups(root)
    expect(groups).toHaveLength(1)
    expect(groups[0].text).toBe('lo wo')
    expect(groups[0].line).toBe(3)
    const range = rangeForOffsets(groups[0], 0, 5)
    expect(range).not.toBeNull()
    expect(range?.toString()).toBe('lo wo')
    expect(range?.startContainer).toBe(groups[0].segments[0].node)
    expect(range?.endContainer).toBe(groups[0].segments[1].node)
  })

  it('跳过隐藏源码记号,但保留它后面的可见字', () => {
    const root = mount('<div><p data-line="1"><span class="md-src-hidden">**</span>粗体</p></div>')
    const groups = collectGroups(root)
    expect(renderedMatches(groups, '**', OPTS)).toHaveLength(0)
    expect(renderedMatches(groups, '粗体', OPTS)).toHaveLength(1)
  })

  it('嵌套 data-line 不重复计数,行号取最近祖先', () => {
    const root = mount(`<div>
      <blockquote data-line="2"><p data-line="3">甲</p></blockquote>
      <table data-line="5"><tr><td data-line="6">乙</td></tr></table>
    </div>`)
    const groups = collectGroups(root)
    expect(groups.map((group) => group.text)).toEqual(['甲', '乙'])
    expect(groups.map((group) => group.line)).toEqual([3, 6])
  })

  it('表格格子按行拆开,正文行的字不被表头那一行占掉', () => {
    const root = mount(
      '<div><p data-line="2">alpha</p><div class="md-table-block" data-line="4"><table><thead><tr><th>名</th><th>值</th></tr></thead><tbody><tr><td>alpha</td><td>beta</td></tr></tbody></table></div></div>'
    )
    const groups = collectGroups(root)
    expect(groups.map((group) => group.text)).toEqual(['alpha', '名', '值', 'alpha', 'beta'])
    expect(groups.map((group) => group.line)).toEqual([2, 4, 4, 6, 6])
    expect(renderedMatches(groups, 'alphabeta', OPTS)).toHaveLength(0)
    const body = ['前言', '', 'alpha', '', '| 名 | 值 |', '| --- | --- |', '| alpha | beta |'].join('\n')
    const source = findMatches(body, 'alpha', OPTS).matches
    const paired = alignByLine(body, source, renderedMatches(groups, 'alpha', OPTS))
    expect(paired.map((item) => item?.range.toString() ?? null)).toEqual(['alpha', 'alpha'])
    expect(paired.map((item) => item?.line ?? null)).toEqual([2, 6])
  })

  it('界面文字不参与:代码栏、提示块标签、测量层、按钮', () => {
    const root = mount(`<div>
      <p data-line="1">正文</p>
      <div class="md-code-bar">typescript</div>
      <span class="md-callout-label">NOTE</span>
      <div class="cm-measure">测量</div>
      <button>复制</button>
    </div>`)
    expect(groupText(root)).toEqual(['正文'])
  })

  it('<br> 与 .cm-line 之间插合成换行,两行不粘成一个词', () => {
    const root = mount('<div><p data-line="1">foo<br>bar</p><pre data-line="2"><div class="cm-line">aaa</div><div class="cm-line">bbb</div></pre></div>')
    const groups = collectGroups(root)
    expect(groups.map((group) => group.text)).toEqual(['foo\nbar', 'aaa\nbbb'])
    expect(renderedMatches(groups, 'foobar', OPTS)).toHaveLength(0)
    expect(renderedMatches(groups, 'foo', OPTS)).toHaveLength(1)
  })

  it('跳过的按钮不吞掉后面那个块的换行', () => {
    const root = mount('<div><p data-line="1">甲</p><button>复制</button><p data-line="2">乙</p></div>')
    const groups = collectGroups(root)
    expect(groups).toHaveLength(2)
    expect(groups[1].text.startsWith('\n')).toBe(false)
  })
})

describe('alignByLine', () => {
  it('链接目的地里的命中不占可见文字的高亮', () => {
    const body = '[x](https://alpha.com) alpha\n别处的 alpha'
    expect(isSyntaxOnlyMatch(body, body.indexOf('alpha'), body.indexOf('alpha') + 5)).toBe(true)
    const source = [
      { from: body.indexOf('alpha'), to: body.indexOf('alpha') + 5 },
      { from: body.indexOf(' alpha') + 1, to: body.indexOf(' alpha') + 6 },
      { from: body.lastIndexOf('alpha'), to: body.lastIndexOf('alpha') + 5 }
    ]
    const root = mount('<div><p data-line="0">x alpha</p><p data-line="1">别处的 alpha</p></div>')
    const rendered = renderedMatches(collectGroups(root), 'alpha', OPTS)
    const paired = alignByLine(body, source, rendered)
    expect(paired[0]).toBeNull()
    expect(paired[1]?.range.toString()).toBe('alpha')
    expect(paired[2]?.range.toString()).toBe('alpha')
    expect(paired[1]?.line).toBe(0)
    expect(paired[2]?.line).toBe(1)
  })

  it('HTML 标签里的命中不算可高亮', () => {
    const body = '前文 <span class="alpha">后文'
    const from = body.indexOf('alpha')
    expect(isSyntaxOnlyMatch(body, from, from + 5)).toBe(true)
    expect(isSyntaxOnlyMatch(body, 0, 2)).toBe(false)
  })
})

describe('paintHighlights', () => {
  it('配对项进 notes-find-match,活动项单独一组,断开的 Range 不注册', () => {
    const root = mount('<div><p data-line="0">alpha</p><p data-line="1">beta</p></div>')
    const groups = collectGroups(root)
    const first = rangeForOffsets(groups[0], 0, 5)
    const second = rangeForOffsets(groups[1], 0, 4)
    expect(first).not.toBeNull()
    expect(second).not.toBeNull()
    const detached = root.ownerDocument.createRange()
    const gone = root.ownerDocument.createTextNode('走了')
    detached.setStart(gone, 0)
    detached.setEnd(gone, 1)
    const { reg, store } = registry()
    paintHighlights(
      [
        { text: 'alpha', line: 0, range: first as Range },
        null,
        { text: 'beta', line: 1, range: second as Range },
        { text: '走了', line: 2, range: detached }
      ],
      2,
      reg,
      MemoryHighlight
    )
    expect(store.get('notes-find-match')?.ranges.map((range) => range.toString())).toEqual(['alpha', 'beta'])
    expect(store.get('notes-find-active')?.ranges.map((range) => range.toString())).toEqual(['beta'])
    clearHighlights(reg)
    expect(store.size).toBe(0)
  })

  it('没有 Highlight 构造器时不抛', () => {
    expect(() => paintHighlights([], 0, null, null)).not.toThrow()
  })
})

describe('行号与滚动', () => {
  it('lineOfOffset 数的是偏移之前的换行', () => {
    expect(lineOfOffset('a\nb\nc', 0)).toBe(0)
    expect(lineOfOffset('a\nb\nc', 2)).toBe(1)
    expect(lineOfOffset('a\nb\nc', 4)).toBe(2)
  })

  it('revealSourceLine 滚到最后一个不大于目标的行锚', () => {
    const root = mount('<div><p data-line="1">甲</p><p data-line="4">乙</p><p data-line="9">丙</p></div>')
    const scrolled: Element[] = []
    for (const node of root.querySelectorAll('[data-line]')) {
      node.scrollIntoView = vi.fn(() => scrolled.push(node))
    }
    revealSourceLine(root, 6)
    expect(scrolled).toHaveLength(1)
    expect(scrolled[0].getAttribute('data-line')).toBe('4')
  })
})

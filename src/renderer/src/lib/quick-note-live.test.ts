import { describe, expect, it } from 'vitest'
import {
  closedFences,
  detailsBlocks,
  detailsSourceLines,
  isRichFence,
  mathBlocks,
  planLiveLine,
  quickNoteDisplayTitle,
  quoteBlocks,
  rawMarkdownLines
} from './quick-note-live'

describe('planLiveLine', () => {
  it('光标在行内时不藏记号', () => {
    expect(planLiveLine('# 标题', { active: true, raw: false }).spans).toEqual([])
  })

  it('标题藏起井号并标层级', () => {
    const plan = planLiveLine('## 小节', { active: false, raw: false })
    expect(plan.lineClass).toBe('qn-h2')
    expect(plan.spans).toContainEqual({ from: 0, to: 3, kind: 'hide' })
  })

  it('粗体、行内代码和链接只留文字', () => {
    const plan = planLiveLine('**粗** 和 `码` 加 [站](https://a.test)', { active: false, raw: false })
    const kinds = plan.spans.map((span) => span.kind)
    expect(kinds).toEqual(['hide', 'strong', 'hide', 'hide', 'code', 'hide', 'hide', 'link', 'hide'])
  })

  it('任务换成勾选,引用藏起前缀', () => {
    const task = planLiveLine('- [x] 买奶', { active: false, raw: false })
    expect(task.spans[0]).toMatchObject({
      kind: 'task',
      checked: true,
      label: '☑ ',
      // 只标出 `[x]` 本体,点击时替换这一段,不碰列表记号和行尾空格
      markFrom: 2,
      markTo: 5
    })
    const unchecked = planLiveLine('  - [ ] 写周报', { active: false, raw: false })
    expect(unchecked.spans[0]).toMatchObject({ checked: false, markFrom: 4, markTo: 7 })
    const quote = planLiveLine('> 引用', { active: false, raw: false })
    expect(quote.lineClass).toBe('qn-quote')
    expect(quote.spans[0]).toEqual({ from: 0, to: 2, kind: 'hide' })
  })

  it('代码块和表格整行留源码', () => {
    const raw = rawMarkdownLines(['```js', '**不渲染**', '```', '| a |', '$$', 'x', '$$'])
    expect(raw).toEqual([true, true, true, true, true, true, true])
    expect(planLiveLine('**不渲染**', { active: false, raw: true }).spans).toEqual([])
  })

  it('上标下标藏起记号,删除线仍优先', () => {
    const sub = planLiveLine('H~2~O', { active: false, raw: false })
    expect(sub.spans).toEqual([
      { from: 1, to: 2, kind: 'hide' },
      { from: 2, to: 3, kind: 'sub' },
      { from: 3, to: 4, kind: 'hide' }
    ])
    const sup = planLiveLine('x^2^', { active: false, raw: false })
    expect(sup.spans.map((span) => span.kind)).toEqual(['hide', 'sup', 'hide'])
    const strike = planLiveLine('~~划掉~~', { active: false, raw: false })
    expect(strike.spans.map((span) => span.kind)).toEqual(['hide', 'strike', 'hide'])
    expect(planLiveLine('2 ~ 3 ~ 4', { active: false, raw: false }).spans).toEqual([])
  })

  it('分隔线整行换成横线', () => {
    expect(planLiveLine('---', { active: false, raw: false }).spans).toEqual([{ from: 0, to: 3, kind: 'rule' }])
    expect(planLiveLine('---', { active: true, raw: false }).spans).toEqual([])
  })

  it('双链显示别名或目标,括号藏起来', () => {
    const named = planLiveLine('看 [[采购|牛奶]]', { active: false, raw: false })
    expect(named.spans).toEqual([{ from: 2, to: 11, kind: 'wiki', label: '牛奶' }])
    const plain = planLiveLine('[[采购]]', { active: false, raw: false })
    expect(plain.spans).toEqual([{ from: 0, to: 6, kind: 'wiki', label: '采购' }])
    expect(planLiveLine('[[#标题]]', { active: false, raw: false }).spans).toEqual([])
  })

  it('闭合围栏给出正文,光标在块内时调用方不替换', () => {
    expect(closedFences(['前文', '```js', 'const a = 1', '```', '后'])).toEqual([
      { fromLine: 2, toLine: 4, text: 'const a = 1', lang: 'js' }
    ])
    expect(closedFences(['```', '还没关'])).toEqual([])
  })

  it('标题栏只留文字,井号加粗代码和链接记号不出来', () => {
    expect(quickNoteDisplayTitle('# 标题')).toBe('标题')
    expect(quickNoteDisplayTitle('## **粗** 和 `码`')).toBe('粗 和 码')
    expect(quickNoteDisplayTitle('[[采购|牛奶]]')).toBe('牛奶')
    expect(quickNoteDisplayTitle('- [x] 买奶')).toBe('买奶')
    expect(quickNoteDisplayTitle('> 引用')).toBe('引用')
    expect(quickNoteDisplayTitle('H~2~O 与 x^2^')).toBe('H2O 与 x2')
    expect(quickNoteDisplayTitle('[站](https://a.test)')).toBe('站')
    expect(quickNoteDisplayTitle('---')).toBe('')
    expect(quickNoteDisplayTitle('没有记号')).toBe('没有记号')
  })

  it('折叠块认出摘要和默认展开,块内行不再当普通正文', () => {
    const lines = ['<details open>', '<summary>更多</summary>', '里面', '</details>']
    expect(detailsBlocks(lines)).toEqual([
      { fromLine: 1, toLine: 4, summary: '更多', open: true, bodyFromLine: 3, bodyToLine: 3 }
    ])
    expect(detailsSourceLines(lines)).toEqual([true, true, true, true])
    expect(detailsBlocks(['<details><summary>一行</summary>'])).toEqual([
      { fromLine: 1, toLine: 1, summary: '一行', open: false, bodyFromLine: 0, bodyToLine: 0 }
    ])
    expect(detailsBlocks(['<details>', '没关上'])).toEqual([])
  })
})

describe('行内与整块渲染的识别', () => {
  it('高亮、粗斜体与嵌套强调都藏起记号', () => {
    expect(planLiveLine('==高亮==', { active: false, raw: false }).spans).toEqual([
      { from: 0, to: 2, kind: 'hide' },
      { from: 2, to: 4, kind: 'highlight' },
      { from: 4, to: 6, kind: 'hide' }
    ])
    expect(planLiveLine('***粗斜***', { active: false, raw: false }).spans.map((s) => s.kind)).toEqual([
      'hide',
      'bi',
      'hide'
    ])
    // 里层斜体现在也被单独标出,不会把星号留在正文里
    expect(planLiveLine('**粗 *斜* 体**', { active: false, raw: false }).spans.map((s) => s.kind)).toEqual([
      'hide',
      'strong',
      'hide',
      'em',
      'hide',
      'hide'
    ])
  })

  it('角括号 autolink 只留地址', () => {
    const spans = planLiveLine('<https://a.test>', { active: false, raw: false }).spans
    expect(spans).toEqual([
      { from: 0, to: 1, kind: 'hide' },
      { from: 1, to: 15, kind: 'link' },
      { from: 15, to: 16, kind: 'hide' }
    ])
  })

  it('转义只藏反斜杠,星号按字面量留下', () => {
    expect(planLiveLine('\\*星\\*', { active: false, raw: false }).spans).toEqual([
      { from: 0, to: 1, kind: 'hide' },
      { from: 3, to: 4, kind: 'hide' }
    ])
  })

  it('行内公式带出 TeX,货币不算公式', () => {
    expect(planLiveLine('$a+b$', { active: false, raw: false }).spans).toEqual([
      { from: 0, to: 5, kind: 'math', tex: 'a+b', display: false }
    ])
    expect(planLiveLine('$$x^2$$', { active: false, raw: false }).spans).toEqual([
      { from: 0, to: 7, kind: 'math', tex: 'x^2', display: true }
    ])
    expect(planLiveLine('$5 and $10', { active: false, raw: false }).spans).toEqual([])
  })

  it('图片与附件 wiki 嵌入带出地址,笔记嵌入保持源码', () => {
    expect(planLiveLine('![图](assets/a b.png)', { active: false, raw: false }).spans).toEqual([
      { from: 0, to: 20, kind: 'image', src: 'assets/a b.png', alt: '图' }
    ])
    expect(planLiveLine('![[sample.png]]', { active: false, raw: false }).spans).toEqual([
      { from: 0, to: 15, kind: 'image', src: 'assets/sample.png', alt: 'sample.png' }
    ])
    expect(planLiveLine('![[sample.png|300]]', { active: false, raw: false }).spans).toEqual([
      { from: 0, to: 19, kind: 'image', src: 'assets/sample.png', alt: '|300' }
    ])
    expect(planLiveLine('![[另一篇笔记]]', { active: false, raw: false }).spans).toEqual([])
  })

  it('$$ 公式块识别整行与独立围栏两种写法,未闭合不吃正文', () => {
    expect(mathBlocks(['$$', 'x^2', '$$'])).toEqual([{ fromLine: 1, toLine: 3, tex: 'x^2' }])
    expect(mathBlocks(['$$x$$'])).toEqual([{ fromLine: 1, toLine: 1, tex: 'x' }])
    expect(mathBlocks(['$$', '没关'])).toEqual([])
    expect(mathBlocks(['行内 $x$ 不算块'])).toEqual([])
  })

  it('连续的引用行合成一块,空行断开', () => {
    expect(quoteBlocks(['> a', '> b', '', '> c'])).toEqual([
      { fromLine: 1, toLine: 2 },
      { fromLine: 4, toLine: 4 }
    ])
    expect(quoteBlocks(['普通', '  > 缩进引用'])).toEqual([{ fromLine: 2, toLine: 2 }])
  })

  it('只有图表 / 公式 / 嵌入 / 服务卡片围栏走预览渲染', () => {
    for (const lang of ['mermaid', 'math', 'embed', 'service']) {
      expect(isRichFence(lang)).toBe(true)
    }
    // 旧的 ```table 不再整块换预览，和普通代码围栏一样。
    for (const lang of ['js', 'ts', 'python', 'table', '']) {
      expect(isRichFence(lang)).toBe(false)
    }
  })
})

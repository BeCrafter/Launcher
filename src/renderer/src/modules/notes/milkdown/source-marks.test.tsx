import { describe, expect, it } from 'vitest'
import { SOURCE_MARK, holdSourceMarks, releaseSourceMarks } from './source-marks'

const M = SOURCE_MARK

const roundTrip = (markdown: string): string => releaseSourceMarks(holdSourceMarks(markdown).text, [])

describe('source marks', () => {
  it('提示块原字写回', () => {
    expect(roundTrip('> [!NOTE]\n> 正文\n')).toBe('> [!NOTE]\n> 正文\n')
    expect(roundTrip('> [!note] 标题\n> 正文')).toBe('> [!NOTE] 标题\n> 正文')
  })

  it('高亮、上下标原字写回', () => {
    expect(roundTrip('==高亮== 与 H~2~O 与 x^2^')).toBe('==高亮== 与 H~2~O 与 x^2^')
    expect(roundTrip('~~删除~~ 不是下标')).toBe('~~删除~~ 不是下标')
  })

  it('代码段里的记号不动', () => {
    expect(roundTrip('`==不是高亮==` 与 `x^2^`')).toBe('`==不是高亮==` 与 `x^2^`')
    expect(holdSourceMarks('`==不是高亮==`').text).toBe('`==不是高亮==`')
  })

  it('改了占位里的字，写回的是新字', () => {
    const { text } = holdSourceMarks('==旧==')
    expect(releaseSourceMarks(text.replace('旧', '新'), [])).toBe('==新==')
  })

  it('表格里带 <br> 的格子整格写回，围栏不被压成行内代码', () => {
    const table = [
      '| 类型 | 内容 |',
      '|---|---|',
      '| 代码块 | ```bash<br>lsof -i :8080<br>``` |',
      '| 流程图 | ```mermaid<br>flowchart LR<br>A --> B<br>``` |',
      '| 列表 | - 甲<br>- 乙 |',
      '| 嵌套表格 | \\| a \\| b \\|<br>\\|---\\|---\\|<br>\\| 1 \\| 2 \\| |',
      '| 换行 | 第一行<br>第二行 |',
      ''
    ].join('\n')
    const { text } = holdSourceMarks(table)
    // 占位里不能再出现反引号 / 竖线，否则 remark 还是会把它们当语法。
    expect(text).not.toContain('```')
    expect(text).not.toContain('<br>')
    expect(roundTrip(table)).toBe(table)
  })

  it('围栏代码块里的表格行不动', () => {
    const src = ['```md', '| a | b |', '|---|---|', '| 1<br>2 | 3 |', '```'].join('\n')
    expect(holdSourceMarks(src).text).toBe(src)
  })

  it('提示块标题里的行内记号是平级占位，不再嵌进 c 的原文', () => {
    const src = '> [!TIP] 标题、==高亮=='
    const { text } = holdSourceMarks(src)
    expect(text).toBe(`> ${M}c0${M}[!TIP] ${M}标题、${M}m1${M}高亮${M}`)
    expect(text).not.toContain(`${M}c0${M}[!TIP] 标题`)
    expect(releaseSourceMarks(text, [])).toBe(src)
  })

  it('旧版写坏的标题（残片缺开头记号）打开即自愈并原样往返', () => {
    const broken = `> [!TIP] 正文里可以有列表、m0${M}代码块${M}、图片${M}、==高亮试==`
    expect(releaseSourceMarks(holdSourceMarks(broken).text, [])).toBe(
      '> [!TIP] 正文里可以有列表、==代码块==、图片、==高亮试=='
    )
  })

  it('写回时绝不带出哨兵字符', () => {
    expect(releaseSourceMarks(`甲${M}乙`, [])).toBe('甲乙')
    expect(roundTrip('==高亮==')).not.toContain(M)
  })

  it('普通表格行照旧，只收行内记号', () => {
    const src = ['| 甲 | ==高亮== |', '|---|---|', '| 1 | 2 |'].join('\n')
    expect(roundTrip(src)).toBe(src)
  })
})

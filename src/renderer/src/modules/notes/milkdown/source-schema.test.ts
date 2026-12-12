import { describe, expect, it } from 'vitest'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import { escapeReferenceDefinitions, neutralizeSetext, remarkLiveSource, sourceHeadingLines } from './source-schema'

interface Node {
  type: string
  value?: string
  depth?: number
  children?: Node[]
}

/** 走和实时档同一条解析路径：先转义定义行、收掉 Setext，再跑 remark + 方言插件。 */
function parseTree(input: string): Node[] {
  const text = neutralizeSetext(escapeReferenceDefinitions(input))
  const processor = unified().use(remarkParse).use(remarkGfm)
  // 插件的 MdNode 是自己的窄类型,unified 的 Pluggable 类型对不上;运行时是同一个函数。
  processor.use(remarkLiveSource as never)
  const tree = processor.parse(text) as unknown as Node
  ;(processor as unknown as { runSync: (tree: Node, text: string) => unknown }).runSync(
    tree,
    text
  )
  return tree.children ?? []
}

describe('remarkLiveSource', () => {
  it('ATX 标题原样保留', () => {
    expect(parseTree('# 标题')[0]).toMatchObject({ type: 'heading', depth: 1 })
  })

  it('`===` 下划线标题还原成段落里的下一行文字', () => {
    const [block] = parseTree('标题\n===')
    expect(block.type).toBe('paragraph')
    expect(block.children?.[0].value).toBe('标题\n===')
  })

  it('`---` 下划线标题还原成段落 + 分隔线', () => {
    const blocks = parseTree('标题\n---')
    expect(blocks.map((block) => block.type)).toEqual(['paragraph', 'thematicBreak'])
  })

  it('引用里的 `---` 仍留在引用里', () => {
    const blocks = parseTree('> 标题\n> ---')
    expect(blocks[0].type).toBe('blockquote')
    expect(blocks[0].children?.map((block) => block.type)).toEqual([
      'paragraph',
      'thematicBreak'
    ])
  })

  it('真正的分隔线、列表、ATX 标题不受影响', () => {
    expect(neutralizeSetext('正文\n\n---')).toBe('正文\n\n---')
    expect(neutralizeSetext('- 项\n  ---')).toBe('- 项\n  ---')
    expect(neutralizeSetext('# 标题\n---')).toBe('# 标题\n---')
    expect(neutralizeSetext('```\n标题\n===\n```')).toBe('```\n标题\n===\n```')
  })

  it('折叠块正文末尾多出来的空行还原成空段落', () => {
    const source = [
      '# 折叠',
      '',
      '<details open>',
      '<summary>标题</summary>',
      '',
      '第一行。',
      '',
      '',
      '</details>'
    ].join('\n')
    const block = parseTree(source).find((node) => node.type === 'detailsBlock')
    expect(block?.children?.map((child) => child.type)).toEqual(['paragraph', 'paragraph'])
    expect(block?.children?.[1].children).toEqual([])
  })

  it('折叠块正文中间多出来的空行也还原成空段落,常规空行不补', () => {
    const source = [
      '<details>',
      '<summary>标题</summary>',
      '',
      '第一段。',
      '',
      '',
      '第二段。',
      '',
      '</details>'
    ].join('\n')
    const block = parseTree(source).find((node) => node.type === 'detailsBlock')
    expect(block?.children?.map((child) => child.type)).toEqual([
      'paragraph',
      'paragraph',
      'paragraph'
    ])
    expect(block?.children?.[1].children).toEqual([])
    expect(block?.children?.[2].children?.[0].value).toBe('第二段。')
  })

  it('零宽空行（LIVE_GAP）还原成空段落，零宽字符不进文档', () => {
    const blocks = parseTree('甲段。\n\n​\n\n乙段。')
    expect(blocks.map((block) => block.type)).toEqual(['paragraph', 'paragraph', 'paragraph'])
    expect(blocks[1].children).toEqual([])
  })

  it('零宽空行在引用里也还原成空段落', () => {
    const [quote] = parseTree('> 甲段。\n>\n> ​')
    expect(quote.type).toBe('blockquote')
    expect(quote.children?.map((block) => block.type)).toEqual(['paragraph', 'paragraph'])
    expect(quote.children?.[1].children).toEqual([])
  })

  it('正文里夹着的零宽字符不动', () => {
    const [block] = parseTree('甲​乙')
    expect(block.children?.[0].value).toBe('甲​乙')
  })

  it('裸网址与引用式链接还原成文字,显式链接与尖括号链接不动', () => {
    const [block] = parseTree(
      '裸 https://example.com 与 [参考][ref]，[文字](https://a.test) 与 <https://b.test>'
    )
    const children = block.children ?? []
    expect(children[1].value).toBe('https://example.com')
    expect(JSON.stringify(children)).toContain('[参考][ref]')
    const links = children.filter((child) => child.type === 'link')
    expect(links).toHaveLength(2)
    expect(JSON.stringify(links)).toContain('https://a.test')
    expect(JSON.stringify(links)).toContain('https://b.test')
  })

  it('脚注引用还原成原文', () => {
    const blocks = parseTree('脚注[^1]。\n\n[^1]: 说明')
    expect(blocks[0].type).toBe('paragraph')
    expect(blocks[0].children?.[0].value).toBe('脚注[^1]。')
    expect(JSON.stringify(blocks[0])).not.toContain('footnoteReference')
    expect(blocks[1]?.type).toBe('paragraph')
    expect(JSON.stringify(blocks[1])).toContain('[^1]: 说明')
  })
})

describe('sourceHeadingLines', () => {
  it('按预览目录的口径给出标题的源码行', () => {
    expect(sourceHeadingLines(['# 开头', '', '正文。', '', '## 第二节'].join('\n'))).toEqual([0, 4])
  })

  it('围栏里的 # 不算标题,行号也不被前面的块带偏', () => {
    const source = [
      '# 开头',
      '',
      '```bash',
      '# 不是标题',
      '```',
      '',
      '## 第二节'
    ].join('\n')
    expect(sourceHeadingLines(source)).toEqual([0, 6])
  })

  it('多行样式注释、表格与折叠块里的标题都不算节', () => {
    const source = [
      '# 开头',
      '',
      '<!-- table:',
      '  border=thin',
      '-->',
      '| 甲 | 乙 |',
      '|---|---|',
      '| 1 | 2 |',
      '',
      '<details>',
      '<summary>点</summary>',
      '',
      '### 藏在折叠里',
      '',
      '</details>',
      '',
      '## 真正的第二节'
    ].join('\n')
    expect(sourceHeadingLines(source)).toEqual([0, 16])
  })
})

describe('escapeReferenceDefinitions', () => {
  it('引用式链接的定义行转义,引用处就不会变成链接', () => {
    expect(escapeReferenceDefinitions('[ref]: https://example.com')).toBe(
      '\\[ref]: https://example.com'
    )
    expect(escapeReferenceDefinitions('[中文 标签]: /notes/a.md')).toBe(
      '\\[中文 标签]: /notes/a.md'
    )
  })

  it('脚注定义也一样', () => {
    expect(escapeReferenceDefinitions('[^1]: 说明')).toBe('\\[^1]: 说明')
  })

  it('引用块里的定义行保留前缀', () => {
    expect(escapeReferenceDefinitions('> [ref]: https://example.com')).toBe(
      '> \\[ref]: https://example.com'
    )
  })

  it('普通方括号、行内链接、围栏里的行都不动', () => {
    expect(escapeReferenceDefinitions('[普通文字] 和 [链接](https://a.test)')).toBe(
      '[普通文字] 和 [链接](https://a.test)'
    )
    expect(escapeReferenceDefinitions('```\n[ref]: https://example.com\n```')).toBe(
      '```\n[ref]: https://example.com\n```'
    )
  })
})

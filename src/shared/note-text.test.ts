import { describe, expect, it } from 'vitest'
import { EXCERPT_MAX } from './notes'
import { countTasks, excerptOf } from './note-text'

describe('excerptOf', () => {
  it('跳过标题、空行和图片行,取第一行有效正文', () => {
    expect(excerptOf('# 标题\n\n![](assets/a.png)\n\n今天先做这个\n第二行')).toBe('今天先做这个')
  })

  it('去掉列表、引用前缀', () => {
    expect(excerptOf('> - 引用里的一条')).toBe('引用里的一条')
    expect(excerptOf('1. 第一步')).toBe('第一步')
  })

  it('围栏代码里的内容不算摘录', () => {
    expect(excerptOf('```\nconsole.log(1)\n```\n真正的第一行')).toBe('真正的第一行')
  })

  it('截断到 EXCERPT_MAX', () => {
    expect(excerptOf('x'.repeat(EXCERPT_MAX + 20))).toHaveLength(EXCERPT_MAX)
  })

  it('没有有效正文时为空串', () => {
    expect(excerptOf('# 只有标题\n\n')).toBe('')
  })
})

describe('countTasks', () => {
  it('统计未完成/已完成,三种列表标记都认', () => {
    expect(countTasks('- [ ] a\n* [x] b\n1. [X] c\n  - [ ] d')).toEqual({ done: 2, total: 4 })
  })

  it('引用里的任务也算', () => {
    expect(countTasks('> - [ ] 引用里的任务')).toEqual({ done: 0, total: 1 })
  })

  it('围栏代码里的任务只是示例,不算', () => {
    expect(countTasks('```md\n- [ ] 示例\n- [x] 示例\n```\n- [ ] 真的')).toEqual({
      done: 0,
      total: 1
    })
  })

  it('普通列表项和正文不算任务', () => {
    expect(countTasks('- 普通项\n[ ] 不在列表里\n[-] 不是任务')).toEqual({ done: 0, total: 0 })
  })

  it('列表项里的链接不算任务', () => {
    expect(countTasks('- [ ](https://example.com)\n- [x](https://example.com)')).toEqual({
      done: 0,
      total: 0
    })
  })

  it('容忍空框里的空白和大小写', () => {
    expect(countTasks('- [  ] a\n- [x] b')).toEqual({ done: 1, total: 2 })
  })
})

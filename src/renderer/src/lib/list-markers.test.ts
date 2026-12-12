import { describe, expect, it } from 'vitest'
import { decimalizeListMarkers, formatListMarkers } from './list-markers'

describe('decimalizeListMarkers', () => {
  it('把嵌套的字母 / 罗马层级写成十进制，交给 GFM 解析', () => {
    expect(decimalizeListMarkers('1. 甲\n   a. 乙\n   b. 丙')).toBe('1. 甲\n   1. 乙\n   2. 丙')
    expect(decimalizeListMarkers('1. 甲\n   a. 乙\n      i. 丙')).toBe('1. 甲\n   1. 乙\n      1. 丙')
  })

  it('顶格的 a. 是句子，不动', () => {
    expect(decimalizeListMarkers('a. 这是正文')).toBe('a. 这是正文')
  })

  it('围栏里的代码不动', () => {
    const text = '```md\n1. 甲\n   a. 乙\n```\n\n1. 丙\n   a. 丁'
    expect(decimalizeListMarkers(text)).toBe('```md\n1. 甲\n   a. 乙\n```\n\n1. 丙\n   1. 丁')
  })

  it('保留分隔符和序号', () => {
    expect(decimalizeListMarkers('3) 甲\n   b) 乙')).toBe('3) 甲\n   2) 乙')
  })
})

describe('formatListMarkers', () => {
  it('无序标记按上一级循环 - → * → +', () => {
    expect(formatListMarkers('- 甲\n  - 乙\n    - 丙\n- 丁')).toBe('- 甲\n  * 乙\n    + 丙\n- 丁')
    expect(formatListMarkers('* 甲\n  * 乙')).toBe('- 甲\n  * 乙')
  })

  it('有序层级按有序上级的个数换档', () => {
    expect(formatListMarkers('1. 一\n   1. 二\n   2. 三\n2. 四')).toBe(
      '1. 一\n   a. 二\n   b. 三\n2. 四'
    )
    expect(formatListMarkers('1. 一\n   1. 二\n      1. 三\n      2. 四')).toBe(
      '1. 一\n   a. 二\n      i. 三\n      ii. 四'
    )
  })

  it('有序里的无序从 - 起；无序里的有序只数有序上级', () => {
    expect(formatListMarkers('1. 甲\n   - 乙')).toBe('1. 甲\n   - 乙')
    expect(formatListMarkers('- 甲\n  1. 乙')).toBe('- 甲\n  1. 乙')
    // 乙 只数到一条有序上级（甲是无序），所以它的下一级升到字母。
    expect(formatListMarkers('- 甲\n  1. 乙\n     1. 丙')).toBe('- 甲\n  1. 乙\n     a. 丙')
  })

  it('引用里的列表按引用分开算', () => {
    expect(formatListMarkers('> - 甲\n>   - 乙\n\n- 丙\n  - 丁')).toBe(
      '> - 甲\n>   * 乙\n\n- 丙\n  * 丁'
    )
  })

  it('任务项、分隔线、围栏不动', () => {
    expect(formatListMarkers('- [ ] 甲\n  - [x] 乙')).toBe('- [ ] 甲\n  - [x] 乙')
    expect(formatListMarkers('- - -')).toBe('- - -')
    expect(formatListMarkers('```md\n+ 甲\n```')).toBe('```md\n+ 甲\n```')
  })

  it('序列号从列表自己的起点算', () => {
    expect(formatListMarkers('3. 甲\n4. 乙')).toBe('3. 甲\n4. 乙')
  })
})

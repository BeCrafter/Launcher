import { describe, expect, it } from 'vitest'
import {
  SOURCE_SENTINEL,
  decodeSourceCell,
  encodeSourceCell,
  repairSourceSentinels
} from './source-sentinel'

const M = SOURCE_SENTINEL

describe('repairSourceSentinels', () => {
  it('完整占位按种类还原', () => {
    expect(repairSourceSentinels(`${M}m0${M}高亮${M}`)).toBe('==高亮==')
    expect(repairSourceSentinels(`${M}b0${M}2${M}`)).toBe('~2~')
    expect(repairSourceSentinels(`${M}p0${M}2${M}`)).toBe('^2^')
    expect(repairSourceSentinels(`${M}c0${M}[!TIP] ${M}`)).toBe('[!TIP] ')
  })

  it('格子占位解码回原文', () => {
    const payload = encodeSourceCell('```bash<br>ls<br>```')
    expect(payload).not.toBeNull()
    expect(repairSourceSentinels(`${M}t0${M}${payload}${M}`)).toBe('```bash<br>ls<br>```')
  })

  it('丢了开头哨兵的残片也能还原（旧版写进磁盘的形状）', () => {
    expect(repairSourceSentinels(`正文、m0${M}代码块${M}、图片${M}`)).toBe('正文、==代码块==、图片')
  })

  it('夹杂完整占位和残片时都还原，残余哨兵一律清掉', () => {
    const text = `${M}m0${M}甲${M} 和 m1${M}乙${M} 还有 ${M}`
    expect(repairSourceSentinels(text)).toBe('==甲== 和 ==乙== 还有 ')
  })

  it('没有哨兵的文本原样返回', () => {
    expect(repairSourceSentinels('普通 ==高亮== 文字')).toBe('普通 ==高亮== 文字')
  })

  it('还原的 raw 会反转义', () => {
    expect(repairSourceSentinels(`${M}m0${M}\\[a\\]${M}`)).toBe('==[a]==')
  })
})

describe('格子占位编码', () => {
  it('往返保持原样', () => {
    for (const raw of ['a | b', '`code`', '```js<br>let a = 1<br>```', '中文\n换行']) {
      const payload = encodeSourceCell(raw)
      expect(payload).not.toBeNull()
      expect(decodeSourceCell(payload!)).toBe(raw)
    }
  })

  it('空串和坏数据返回 null', () => {
    expect(decodeSourceCell('')).toBeNull()
    expect(decodeSourceCell('@@@')).toBeNull()
  })
})

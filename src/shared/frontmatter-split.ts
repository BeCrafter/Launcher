// 前言的结构切分。不解析键，不改一个字。
// main 与 renderer 都用它：渲染进程不能引主进程的 frontmatter.ts，
// 也不能引 node:*（shared 会被渲染进程打包）。

import { MAX_FRONTMATTER_BYTES } from './notes'

/** 围栏：行首 `---`（容忍尾随空白）；结束围栏也接受 YAML 的 `...` */
const FENCE_RE = /^---\s*$/
const END_FENCE_RE = /^(?:---|\.\.\.)\s*$/

export interface FrontmatterSplit {
  /** 有 `---` 围栏且闭合 */
  present: boolean
  /** 有 `---` 但没闭合 → 整份当正文，且**拒绝写 frontmatter**（否则会把块插进正文中间） */
  unclosed: boolean
  bom: boolean
  eol: '\n' | '\r\n'
  /** 围栏之间的行（不含两行 ---）；present=false 时为空 */
  lines: string[]
  /** 正文行（闭合围栏之后） */
  bodyLines: string[]
  /** frontmatter 区超过上限 → 不解析、不改写 */
  opaque: boolean
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length
}

/**
 * 切分：结构层面的事，不做键解析（键解析在 readFrontmatter）。
 * 全程按行处理，`\r` 由 eol 统一承担 —— 纯 LF / 纯 CRLF 的文件可逐字节往返，
 * 混用行尾的文件在写出时会被归一到占多数的那种（已记入文档）。
 */
export function splitFrontmatter(text: string): FrontmatterSplit {
  const bom = text.charCodeAt(0) === 0xfeff
  const body0 = bom ? text.slice(1) : text
  const eol: '\n' | '\r\n' = body0.includes('\r\n') ? '\r\n' : '\n'
  const all = body0.split(/\r?\n/)

  const base: Omit<FrontmatterSplit, 'present' | 'unclosed' | 'lines' | 'bodyLines'> = {
    bom,
    eol,
    opaque: false
  }

  if (!FENCE_RE.test(all[0] ?? '')) {
    return { ...base, present: false, unclosed: false, lines: [], bodyLines: all }
  }

  let close = -1
  for (let i = 1; i < all.length; i++) {
    if (END_FENCE_RE.test(all[i])) {
      close = i
      break
    }
  }

  if (close === -1) {
    // 开了没闭合：整份当正文。绝不在这里「补一个闭合围栏」—— 那会把 frontmatter 之后
    // 的正文整段吞进元数据，是这份文件里最危险的一种「顺手修好」。
    return { ...base, present: false, unclosed: true, lines: [], bodyLines: all }
  }

  const lines = all.slice(1, close)
  return {
    ...base,
    present: true,
    unclosed: false,
    lines,
    bodyLines: all.slice(close + 1),
    opaque: byteLength(lines.join(eol)) > MAX_FRONTMATTER_BYTES
  }
}

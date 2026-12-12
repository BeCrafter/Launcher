// 实时档只把正文交给 Milkdown。前言是笔记元数据，写回时按原字节接回去。
// 未闭合、超过上限的前言整段当正文，不切。

import { splitFrontmatter } from '@shared/frontmatter-split'

export interface NoteParts {
  /** 正文前面那段，含 BOM、两道围栏和原来的行尾。没有可切开的前言时是空串。 */
  prefix: string
  /** 交给编辑器的正文。 */
  body: string
}

/** 切开一篇笔记。Milkdown 只看见 body。 */
export function splitNote(text: string): NoteParts {
  const split = splitFrontmatter(text)
  if (!split.present || split.opaque) return { prefix: '', body: text }
  const eol = split.eol
  const bom = split.bom ? '﻿' : ''
  const rawLines = text.slice(bom.length).split(/\r?\n/)
  const close = rawLines[split.lines.length + 1] ?? '---'
  const prefix = `${bom}---${eol}${split.lines.join(eol)}${eol}${close}${eol}`
  return { prefix, body: split.bodyLines.join(eol) }
}

/** 把编辑器交回的正文接上原来的前言。 */
export function joinNote(prefix: string, body: string): string {
  return prefix + body
}

// 实时档把一块排好版的 DOM 写回成 Markdown。
// 标题的 `#` 和列表记号不在编辑面里,由调用方按原来的前缀拼回去。
// 这一块里被改到的记号归一成 `**`、`*`、`~~`、`` ` ``。

export interface LiveBlockPrefix {
  /** 每行正文前面的源码,`# ` / `- ` / `> ` 这一类。空串就是普通段落 */
  marker: string
}

const MARK: Record<string, [string, string]> = {
  STRONG: ['**', '**'],
  B: ['**', '**'],
  EM: ['*', '*'],
  I: ['*', '*'],
  DEL: ['~~', '~~'],
  S: ['~~', '~~'],
  CODE: ['`', '`'],
  SUB: ['~', '~'],
  SUP: ['^', '^'],
  MARK: ['==', '==']
}

/** 把一块编辑面的 DOM 变成这一块的源码。多行段落每行都带上同一个前缀 */
export function serializeLiveBlock(root: HTMLElement, prefix: LiveBlockPrefix): string {
  const body = serializeChildren(root).replace(/\n{3,}/g, '\n\n')
  if (prefix.marker === '') return body
  const lines = body === '' ? [''] : body.split('\n')
  return lines.map((line) => (line === '' ? prefix.marker.trimEnd() : prefix.marker + line)).join('\n')
}

/** 只替换从 `from` 到 `to`(含) 这几行,其余行不动 */
export function replaceLinesInBody(body: string, from: number, to: number, text: string): string {
  const lines = body.split('\n')
  const a = Math.max(0, Math.min(from, lines.length))
  const b = Math.max(a, Math.min(to + 1, lines.length))
  const insert = text === '' ? [] : text.split('\n')
  lines.splice(a, b - a, ...insert)
  return lines.join('\n')
}

function serializeChildren(node: Node): string {
  let out = ''
  for (const child of node.childNodes) out += serializeNode(child)
  return out
}

function serializeNode(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return escapeText((node.textContent ?? '').replaceAll('​', ''))
  if (node.nodeType !== Node.ELEMENT_NODE) return ''
  const el = node as HTMLElement
  const tag = el.tagName
  if (tag === 'BR') return '\n'
  // 链接后面那个外链小图标、以及正在改的地址框，都不是链接文字
  if (el.classList.contains('md-link-icon') || el.classList.contains('md-live-href')) return ''
  if (tag === 'A') {
    const href = el.getAttribute('href') ?? ''
    return `[${serializeChildren(el)}](${escapeUrl(href)})`
  }
  const mark = el.classList.contains('md-hl') ? MARK.MARK : MARK[tag]
  if (mark !== undefined) return mark[0] + serializeChildren(el) + mark[1]
  return serializeChildren(el)
}

/** 用户打出来的记号字符要转义,否则写回后会被预览当成真的加粗 */
function escapeText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/([*_`~\[\]])/g, '\\$1')
}

function escapeUrl(url: string): string {
  return url.replace(/[()\s]/g, (ch) => encodeURIComponent(ch))
}

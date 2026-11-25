// KaTeX 渲染 —— 全项目除 mermaid 之外,另一处把字符串当标记注入 DOM 的地方。
//
// 为什么躲不开:katex 的公开 API 只有「源码 → HTML 字符串」这一条路,
// 没有产 React 节点的入口。markdown.tsx 仍然不知道 katex 的存在,调用方拿到的
// 只是一个回调;HTML 注入关在这里,再走一遍 DOMPurify。
//
// 动态 import:不打开带公式的笔记,就永远不加载 katex。

import type { DOMPurify } from 'dompurify'

export interface MathResult {
  /** 已净化的 HTML;失败时为 null */
  html: string | null
  /** 失败时的人话错误;成功时为 null */
  error: string | null
}

let katexMod: typeof import('katex').default | null = null
let purify: DOMPurify | null = null

async function load(): Promise<{
  katex: typeof import('katex').default
  purify: DOMPurify
}> {
  if (katexMod === null || purify === null) {
    const [k, d] = await Promise.all([import('katex'), import('dompurify')])
    katexMod = k.default
    purify = d.default
  }
  return { katex: katexMod, purify }
}

/** 源码 + 是否块级 → 结果。同一个公式在预览里会因次重渲染,不能每次都重新解析 */
const CACHE_MAX = 64
const cache = new Map<string, MathResult>()

function cacheKey(tex: string, display: boolean): string {
  return `${display ? 'd' : 'i'}\u0000${tex}`
}

function cacheGet(key: string): MathResult | undefined {
  const hit = cache.get(key)
  if (hit === undefined) return undefined
  cache.delete(key)
  cache.set(key, hit)
  return hit
}

function cacheSet(key: string, value: MathResult): void {
  cache.set(key, value)
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string)
}

/** katex 失败时把错误写在 `title` 上:取出来给错误态,不把整段 HTML 当成功的公式注入 */
function errorOf(html: string): string | null {
  if (!html.includes('katex-error')) return null
  const title = html.match(/title="([^"]*)"/)
  if (title === null) return 'KaTeX parse error'
  return title[1]
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

/**
 * 把 TeX 渲染成已净化的 HTML。
 *
 * `trust: false` 禁掉 `\href` / `\htmlClass` 这类能把任意标记写进结果的命令;
 * `throwOnError: false` 让非法公式返回错误态而不是抛出去;
 * 净化再走一遍 DOMPurify —— katex 之外的第二层,防的是它某处漏掉。
 */
export async function renderMathHtml(tex: string, display: boolean): Promise<MathResult> {
  const key = cacheKey(tex, display)
  const hit = cacheGet(key)
  if (hit !== undefined) return hit

  const { katex, purify: purifier } = await load()
  const raw = katex.renderToString(tex, {
    displayMode: display,
    throwOnError: false,
    trust: false,
    strict: 'ignore',
    output: 'htmlAndMathml'
  })
  const error = errorOf(raw)
  const result: MathResult =
    error === null ? { html: purifier.sanitize(raw), error: null } : { html: null, error }
  cacheSet(key, result)
  return result
}

/**
 * 导出用:MathML 不依赖 KaTeX 的字体与 CSS,独立 HTML / PDF 打开就能看。
 * 非法公式退回转义后的原文 —— 导出文件里不该出现一块红字错误。
 */
export async function renderMathMl(tex: string, display: boolean): Promise<string | null> {
  const { katex } = await load()
  const raw = katex.renderToString(tex, {
    displayMode: display,
    throwOnError: false,
    trust: false,
    strict: 'ignore',
    output: 'mathml'
  })
  return raw.includes('katex-error') ? null : raw
}

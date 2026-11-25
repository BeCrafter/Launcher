// 预览里的公式。
//
// katex 只给 HTML 字符串,注入是躲不开的。这里用 ref + innerHTML,
// 而不是 React 的 dangerouslySetInnerHTML:React 全程不知道这棵子树存在,
// 净化在 lib/math-render.ts 里做。语法错了就把原文摆出来,不留一块空白。

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { renderMathHtml, type MathResult } from '../../lib/math-render'

export function MathBlock({
  tex,
  display
}: {
  tex: string
  /** true = 块级 `$$` / ```math;false = 行内 `$…$` */
  display: boolean
}): React.JSX.Element {
  const key = `${display ? 'd' : 'i'}\u0000${tex}`
  const [async_, setAsync] = useState<{ key: string; result: MathResult } | null>(null)
  const result = async_?.key === key ? async_.result : null

  const hostRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    let alive = true
    void renderMathHtml(tex, display).then((r) => {
      if (alive) setAsync({ key, result: r })
    })
    return () => {
      alive = false
    }
  }, [key, tex, display])

  const html = result?.html ?? null
  useLayoutEffect(() => {
    const host = hostRef.current
    if (host === null) return
    host.innerHTML = html ?? ''
    return () => {
      host.innerHTML = ''
    }
  }, [html])

  const source = useMemo(() => (display ? `$$${tex}$$` : `$${tex}$`), [tex, display])

  if (result !== null && result.error !== null) {
    return display ? (
      <div className="md-math-error" title={result.error}>
        <pre className="md-code">
          <code>{tex}</code>
        </pre>
      </div>
    ) : (
      <span className="md-math-error" title={result.error}>
        {source}
      </span>
    )
  }

  return display ? (
    <div className="md-math" ref={hostRef as React.RefObject<HTMLDivElement>} />
  ) : (
    <span className="md-math md-math-inline" ref={hostRef as React.RefObject<HTMLSpanElement>} />
  )
}
